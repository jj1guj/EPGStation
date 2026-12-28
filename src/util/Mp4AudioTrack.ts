import { FileHandle, open } from 'fs/promises';
import { Readable } from 'stream';
import { setTimeout as sleep } from 'timers/promises';

/** Upper limit of the `moov` box read into memory. */
const MAX_MOOV_SIZE = 128 * 1024 * 1024;
/** Audio chunks lie scattered between the video; this much of the file is read at a time. */
const READ_SPAN = 1024 * 1024;
const MAX_CACHED_TRACKS = 4;
/** Audio sent at once, in seconds of playback. */
const BURST_SECONDS = 20;
/** Speed after that, as a multiple of the playback speed. */
const PACE = 4;

interface Box {
    type: string;
    /** Position of the box in the buffer. */
    start: number;
    /** Position of the contents. */
    body: number;
    end: number;
}

interface AudioChunk {
    source: number;
    size: number;
    /** Position in the generated file. */
    position: number;
}

/** 録画ファイルの音声トラックだけを持つ、実体のない MP4。 */
export interface Mp4AudioTrack {
    readonly size: number;
    /** `start` から `end`（その位置を含む）までの中身。 */
    createReadStream(start: number, end: number): Readable;
}

/** 音声を取り出せない構造。 */
class UnsupportedMp4Error extends Error {}

const readBoxes = (buffer: Buffer, start: number, end: number): Box[] => {
    const boxes: Box[] = [];
    let position = start;
    while (position + 8 <= end) {
        let size = buffer.readUInt32BE(position);
        let body = position + 8;
        if (size === 1) {
            if (position + 16 > end) throw new UnsupportedMp4Error('TruncatedBox');
            size = Number(buffer.readBigUInt64BE(position + 8));
            body = position + 16;
        } else if (size === 0) {
            size = end - position;
        }
        if (size < body - position || position + size > end) throw new UnsupportedMp4Error('InvalidBoxSize');
        boxes.push({
            type: buffer.toString('latin1', position + 4, position + 8),
            start: position,
            body,
            end: position + size,
        });
        position += size;
    }

    return boxes;
};

const findBox = (buffer: Buffer, parent: Box, ...path: string[]): Box => {
    let box = parent;
    for (const type of path) {
        const child = readBoxes(buffer, box.body, box.end).find(item => item.type === type);
        if (child === undefined) throw new UnsupportedMp4Error(`${type}IsNotFound`);
        box = child;
    }

    return box;
};

const createBox = (type: string, ...contents: Buffer[]): Buffer => {
    const header = Buffer.alloc(8);
    header.writeUInt32BE(8 + contents.reduce((total, item) => total + item.length, 0), 0);
    header.write(type, 4, 'latin1');

    return Buffer.concat([header, ...contents]);
};

/** chunk ごとの元ファイル上の位置と大きさ、および位置の書き込み先。 */
const readChunks = (moov: Buffer, trak: Box): { source: number; size: number; write: (offset: number) => void }[] => {
    const stbl = findBox(moov, trak, 'mdia', 'minf', 'stbl');
    const tables = readBoxes(moov, stbl.body, stbl.end);
    const find = (type: string): Box | undefined => tables.find(item => item.type === type);
    const offsets = find('stco') ?? find('co64');
    const stsc = find('stsc');
    const stsz = find('stsz');
    if (offsets === undefined || stsc === undefined || stsz === undefined) {
        throw new UnsupportedMp4Error('SampleTableIsNotFound');
    }

    // The three tables start with version and flags (4 bytes).
    const isWide = offsets.type === 'co64';
    const chunkCount = moov.readUInt32BE(offsets.body + 4);
    const sampleSize = moov.readUInt32BE(stsz.body + 4);
    const runCount = moov.readUInt32BE(stsc.body + 4);
    const chunks: ReturnType<typeof readChunks> = [];
    let sample = 0;
    let run = 0;
    for (let index = 0; index < chunkCount; index++) {
        while (run + 1 < runCount && moov.readUInt32BE(stsc.body + 8 + (run + 1) * 12) <= index + 1) run++;
        const samples = moov.readUInt32BE(stsc.body + 8 + run * 12 + 4);
        let size = sampleSize * samples;
        if (sampleSize === 0) {
            for (let item = 0; item < samples; item++) size += moov.readUInt32BE(stsz.body + 12 + (sample + item) * 4);
        }
        sample += samples;
        const entry = offsets.body + 8 + index * (isWide ? 8 : 4);
        chunks.push({
            source: isWide ? Number(moov.readBigUInt64BE(entry)) : moov.readUInt32BE(entry),
            size,
            write: offset => {
                if (isWide) moov.writeBigUInt64BE(BigInt(offset), entry);
                else moov.writeUInt32BE(offset, entry);
            },
        });
    }

    return chunks;
};

/** Seconds, or 0 when the file does not tell. */
const readDuration = (moov: Buffer, mvhd: Box | undefined): number => {
    if (mvhd === undefined || mvhd.end - mvhd.body < (moov[mvhd.body] === 1 ? 32 : 20)) return 0;
    const isWide = moov[mvhd.body] === 1;
    const timescale = moov.readUInt32BE(mvhd.body + (isWide ? 20 : 12));
    const duration = isWide ? Number(moov.readBigUInt64BE(mvhd.body + 24)) : moov.readUInt32BE(mvhd.body + 16);

    return timescale === 0 ? 0 : duration / timescale;
};

const createTrack = (filePath: string, ftyp: Buffer, source: Buffer): Mp4AudioTrack => {
    const root = readBoxes(source, 0, source.length)[0];
    const children = readBoxes(source, root.body, root.end);
    if (children.some(item => item.type === 'mvex')) throw new UnsupportedMp4Error('FragmentedMp4');

    const parts: Buffer[] = [];
    let trackCount = 0;
    for (const child of children) {
        if (child.type === 'mvhd') {
            parts.push(source.subarray(child.start, child.end));
        } else if (child.type === 'trak') {
            const hdlr = findBox(source, child, 'mdia', 'hdlr');
            if (source.toString('latin1', hdlr.body + 8, hdlr.body + 12) !== 'soun') continue;
            trackCount++;
            // `tref` refers to tracks that are not kept, such as chapters.
            parts.push(
                createBox(
                    'trak',
                    ...readBoxes(source, child.body, child.end)
                        .filter(item => item.type !== 'tref')
                        .map(item => source.subarray(item.start, item.end)),
                ),
            );
        }
    }
    if (trackCount === 0) throw new UnsupportedMp4Error('AudioTrackIsNotFound');

    const moov = createBox('moov', ...parts);
    const entries = readBoxes(moov, 8, moov.length)
        .filter(item => item.type === 'trak')
        .flatMap(trak => readChunks(moov, trak))
        .sort((a, b) => a.source - b.source);

    // The 64-bit form of the size keeps the header length independent of the contents.
    const mdat = Buffer.alloc(16);
    mdat.writeUInt32BE(1, 0);
    mdat.write('mdat', 4, 'latin1');
    let position = ftyp.length + moov.length + mdat.length;
    const chunks: AudioChunk[] = [];
    for (const { source: from, size, write } of entries) {
        write(position);
        if (size > 0) chunks.push({ source: from, size, position });
        position += size;
    }
    mdat.writeBigUInt64BE(BigInt(position - ftyp.length - moov.length), 8);
    const header = Buffer.concat([ftyp, moov, mdat]);
    const duration = readDuration(
        source,
        children.find(item => item.type === 'mvhd'),
    );
    const bytesPerSecond = duration > 0 ? (position - header.length) / duration : Infinity;

    return {
        size: position,
        createReadStream: (start, end) =>
            Readable.from(
                pace(readRange(filePath, header, chunks, start, end + 1), {
                    freeBytes: Math.max(0, header.length - start),
                    bytesPerSecond,
                }),
                { objectMode: false },
            ),
    };
};

const readExactly = async (file: FileHandle, position: number, length: number): Promise<Buffer> => {
    const buffer = Buffer.allocUnsafe(length);
    let filled = 0;
    while (filled < length) {
        const { bytesRead } = await file.read(buffer, filled, length - filled, position + filled);
        if (bytesRead === 0) throw new UnsupportedMp4Error('UnexpectedEndOfFile');
        filled += bytesRead;
    }

    return buffer;
};

const findFirstChunk = (chunks: AudioChunk[], position: number): number => {
    let low = 0;
    let high = chunks.length;
    while (low < high) {
        const middle = (low + high) >> 1;
        if (chunks[middle].position + chunks[middle].size <= position) low = middle + 1;
        else high = middle;
    }

    return low;
};

/**
 * Browsers read minutes of audio ahead. On a slow connection that takes the bandwidth away from the
 * video of the same recording, which then stops for lack of data.
 */
async function* pace(
    source: AsyncIterable<Buffer>,
    { freeBytes, bytesPerSecond }: { freeBytes: number; bytesPerSecond: number },
): AsyncGenerator<Buffer> {
    const burst = bytesPerSecond * BURST_SECONDS;
    const rate = bytesPerSecond * PACE;
    let available = burst + freeBytes;
    let updatedAt = performance.now();
    for await (const chunk of source) {
        if (available < 0) await sleep((-available / rate) * 1000);
        yield chunk;
        const now = performance.now();
        available = Math.min(Math.max(burst, available), available + ((now - updatedAt) / 1000) * rate) - chunk.length;
        updatedAt = now;
    }
}

async function* readRange(
    filePath: string,
    header: Buffer,
    chunks: AudioChunk[],
    start: number,
    end: number,
): AsyncGenerator<Buffer> {
    if (start < header.length) yield header.subarray(start, Math.min(end, header.length));
    if (end <= header.length) return;

    const file = await open(filePath, 'r');
    try {
        let index = findFirstChunk(chunks, start);
        while (index < chunks.length && chunks[index].position < end) {
            const first = index;
            const from = chunks[first].source;
            let to = from + chunks[first].size;
            index++;
            while (index < chunks.length && chunks[index].position < end) {
                const next = chunks[index].source + chunks[index].size;
                if (next - from > READ_SPAN) break;
                to = Math.max(to, next);
                index++;
            }
            const span = await readExactly(file, from, to - from);
            yield Buffer.concat(
                chunks.slice(first, index).map(({ source, size, position }) => {
                    const offset = source - from;

                    return span.subarray(
                        offset + Math.max(0, start - position),
                        offset + Math.min(size, end - position),
                    );
                }),
            );
        }
    } finally {
        await file.close();
    }
}

const readTopLevel = async (file: FileHandle, fileSize: number): Promise<{ ftyp: Buffer; moov: Buffer }> => {
    let ftyp: Buffer | undefined;
    let moov: Buffer | undefined;
    let position = 0;
    while (position + 8 <= fileSize && (ftyp === undefined || moov === undefined)) {
        const head = await readExactly(file, position, Math.min(16, fileSize - position));
        let size = head.readUInt32BE(0);
        if (size === 1 && head.length === 16) size = Number(head.readBigUInt64BE(8));
        else if (size === 0) size = fileSize - position;
        if (size < 8 || position + size > fileSize) throw new UnsupportedMp4Error('InvalidBoxSize');
        const type = head.toString('latin1', 4, 8);
        if (type === 'ftyp' || type === 'moov') {
            if (size > MAX_MOOV_SIZE) throw new UnsupportedMp4Error('BoxIsTooLarge');
            const box = await readExactly(file, position, size);
            if (type === 'ftyp') ftyp = box;
            else moov = box;
        }
        position += size;
    }
    if (ftyp === undefined || moov === undefined) throw new UnsupportedMp4Error('MoovIsNotFound');

    return { ftyp, moov };
};

const cache = new Map<string, Promise<Mp4AudioTrack | null>>();

/**
 * MP4 ファイルの音声トラックだけを、変換せずに取り出す。
 * @param filePath 録画ファイルの path
 * @returns 音声を取り出せない構造なら null
 */
export const loadMp4AudioTrack = async (filePath: string): Promise<Mp4AudioTrack | null> => {
    const file = await open(filePath, 'r');
    try {
        const stat = await file.stat();
        const key = `${filePath}\n${stat.mtimeMs}\n${stat.size}`;
        const cached = cache.get(key);
        cache.delete(key);
        const track =
            cached ??
            readTopLevel(file, stat.size)
                .then(({ ftyp, moov }) => createTrack(filePath, ftyp, moov))
                .catch((error: unknown) => {
                    // A RangeError comes from a table that is shorter than it claims.
                    if (error instanceof UnsupportedMp4Error || error instanceof RangeError) return null;
                    cache.delete(key);
                    throw error;
                });
        cache.set(key, track);
        for (const oldest of cache.keys()) {
            if (cache.size <= MAX_CACHED_TRACKS) break;
            cache.delete(oldest);
        }

        return await track;
    } finally {
        await file.close();
    }
};
