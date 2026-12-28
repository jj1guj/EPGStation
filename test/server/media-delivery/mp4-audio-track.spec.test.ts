import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Readable } from 'node:stream';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const require = createRequire(join(process.cwd(), 'package.json'));
const { loadMp4AudioTrack } = require(
    join(process.env.EPGSTATION_SERVER_COMPILED_SNAPSHOT as string, 'util', 'Mp4AudioTrack.js'),
) as {
    loadMp4AudioTrack(filePath: string): Promise<{
        size: number;
        createReadStream(start: number, end: number): Readable;
    } | null>;
};

const u32 = (...values: number[]): Buffer => {
    const buffer = Buffer.alloc(values.length * 4);
    values.forEach((value, index) => buffer.writeUInt32BE(value, index * 4));
    return buffer;
};
const box = (type: string, ...contents: Buffer[]): Buffer => {
    const body = Buffer.concat(contents);
    return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]);
};

interface Track {
    handler: 'soun' | 'vide';
    /** Sample sizes per chunk. */
    chunks: number[][];
    isWide?: boolean;
    fixedSize?: number;
}

const createTrak = ({ handler, chunks, isWide = false, fixedSize = 0 }: Track, offsets: number[]): Buffer => {
    const wide = Buffer.alloc(offsets.length * 8);
    offsets.forEach((offset, index) => wide.writeBigUInt64BE(BigInt(offset), index * 8));
    // One stsc entry per change of the number of samples in a chunk.
    const runs = chunks.flatMap((samples, index) =>
        index > 0 && chunks[index - 1].length === samples.length ? [] : [[index + 1, samples.length, 1]],
    );
    const sizes = chunks.flat();
    return box(
        'trak',
        box('tkhd', Buffer.from(handler)),
        box('tref', box('chap', u32(9))),
        box('edts', Buffer.from('edit-list')),
        box(
            'mdia',
            box('hdlr', u32(0, 0), Buffer.from(handler), Buffer.alloc(13)),
            box(
                'minf',
                box(
                    'stbl',
                    box('stsc', u32(0, runs.length, ...runs.flat())),
                    fixedSize > 0
                        ? box('stsz', u32(0, fixedSize, sizes.length))
                        : box('stsz', u32(0, 0, sizes.length, ...sizes)),
                    isWide ? box('co64', u32(0, offsets.length), wide) : box('stco', u32(0, offsets.length, ...offsets)),
                ),
            ),
        ),
    );
};

const ftyp = box('ftyp', Buffer.from('isom'), u32(512));

/** Interleaves the chunks of the tracks as an encoder does. The contents differ in every byte range. */
const createMp4 = (tracks: Track[], { gap = 0, moovLast = false, extra = [] as Buffer[], mvhd = u32(0, 0, 0, 1000, 0) } = {}) => {
    const layout = (base: number) => {
        let position = base;
        const offsets = tracks.map(() => [] as number[]);
        for (let index = 0; index < Math.max(...tracks.map(track => track.chunks.length)); index++) {
            tracks.forEach((track, trackIndex) => {
                const samples = track.chunks[index];
                if (samples === undefined) return;
                offsets[trackIndex].push(position);
                position += samples.reduce((total, size) => total + size, 0) + gap;
            });
        }
        return { offsets, length: position - base };
    };
    const createMoov = (base: number) =>
        box(
            'moov',
            box('mvhd', mvhd),
            ...tracks.map((track, index) => createTrak(track, layout(base).offsets[index])),
            box('udta', Buffer.from('metadata')),
            ...extra,
        );
    const base = ftyp.length + (moovLast ? 0 : createMoov(0).length) + 8;
    const { offsets, length } = layout(base);
    const data = Buffer.from(Array.from({ length }, (_, index) => (index * 31 + (index >> 8)) % 251));
    const file = Buffer.concat(
        moovLast ? [ftyp, box('mdat', data), createMoov(base)] : [ftyp, createMoov(base), box('mdat', data)],
    );
    const audio = tracks
        .flatMap((track, index) =>
            track.handler === 'soun'
                ? track.chunks.map((samples, chunk) => ({
                      offset: offsets[index][chunk],
                      size: samples.reduce((total, size) => total + size, 0),
                  }))
                : [],
        )
        .sort((a, b) => a.offset - b.offset)
        .map(({ offset, size }) => file.subarray(offset, offset + size));

    return { file, audio };
};

const read = async (stream: Readable): Promise<Buffer> => {
    const parts: Buffer[] = [];
    for await (const part of stream) parts.push(part as Buffer);
    return Buffer.concat(parts);
};

/** Follows the sample tables of the generated file, as a player does. */
const parse = (file: Buffer, start = 0, end = file.length): { type: string; body: Buffer }[] => {
    const boxes: { type: string; body: Buffer }[] = [];
    let position = start;
    while (position < end) {
        const isWide = file.readUInt32BE(position) === 1;
        const size = isWide ? Number(file.readBigUInt64BE(position + 8)) : file.readUInt32BE(position);
        boxes.push({
            type: file.toString('latin1', position + 4, position + 8),
            body: file.subarray(position + (isWide ? 16 : 8), position + size),
        });
        position += size;
    }
    expect(position).toBe(end);
    return boxes;
};
const child = (parent: Buffer, ...path: string[]): Buffer =>
    path.reduce((body, type) => parse(body).find(item => item.type === type)!.body, parent);

let directory = '';
let fileCount = 0;
const save = async (file: Buffer): Promise<string> => {
    const filePath = join(directory, `${++fileCount}.mp4`);
    await writeFile(filePath, file);
    return filePath;
};

beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'epgstation-mp4-audio-'));
});

afterAll(async () => {
    await rm(directory, { force: true, recursive: true });
});

const video: Track = { handler: 'vide', chunks: [[900], [700, 20], [1100]] };
const audio: Track = { handler: 'soun', chunks: [[10, 11], [12, 13], [14]] };

describe('the audio of a recorded MP4 [MD-2.13]', () => {
    it.each([
        ['moov first', [video, audio], {}],
        ['moov last', [video, audio], { moovLast: true }],
        ['64-bit chunk offsets', [video, { ...audio, isWide: true }], {}],
        ['chunks further apart than one read', [video, audio], { gap: 700_000 }],
        ['samples of one size', [video, { handler: 'soun', chunks: [[8, 8], [8, 8], [8]], fixedSize: 8 }], {}],
        ['two audio tracks', [video, audio, { handler: 'soun', chunks: [[5], [6], [7, 8]] }], {}],
    ] as [string, Track[], object][])(
        '[PRIMARY R2.13] holds the audio tracks only, with chunk offsets into its own data: %s',
        async (_name, tracks, options) => {
            const { file, audio: expected } = createMp4(tracks, options);
            const track = (await loadMp4AudioTrack(await save(file)))!;
            const result = await read(track.createReadStream(0, track.size - 1));

            expect(result.length).toBe(track.size);
            const boxes = parse(result);
            expect(boxes.map(item => item.type)).toEqual(['ftyp', 'moov', 'mdat']);
            expect(boxes[2].body.equals(Buffer.concat(expected))).toBe(true);

            const moov = parse(boxes[1].body);
            const kept = tracks.filter(item => item.handler === 'soun');
            expect(moov.map(item => item.type)).toEqual(['mvhd', ...kept.map(() => 'trak')]);
            const source = parse(parse(file).find(item => item.type === 'moov')!.body).filter(
                item => item.type === 'trak' && child(item.body, 'tkhd').toString() === 'soun',
            );
            moov.slice(1).forEach(({ body }, index) => {
                // Times come from these boxes; only the reference to a dropped track goes away.
                expect(parse(body).map(item => item.type)).toEqual(['tkhd', 'edts', 'mdia']);
                expect(child(body, 'edts').toString()).toBe('edit-list');
                const table = (from: Buffer) => {
                    const stbl = child(from, 'mdia', 'minf', 'stbl');
                    const wide = parse(stbl).find(item => item.type === 'co64')?.body;
                    const offsets = wide ?? child(stbl, 'stco');
                    return kept[index].chunks.map((_, chunk) =>
                        wide === undefined
                            ? offsets.readUInt32BE(8 + chunk * 4)
                            : Number(offsets.readBigUInt64BE(8 + chunk * 8)),
                    );
                };
                const original = table(source[index].body);
                table(body).forEach((offset, chunk) => {
                    const size = kept[index].chunks[chunk].reduce((total, item) => total + item, 0);
                    expect(result.subarray(offset, offset + size)).toEqual(
                        file.subarray(original[chunk], original[chunk] + size),
                    );
                });
            });
        },
    );

    it('returns any range of it', async () => {
        const { file } = createMp4([video, audio], { gap: 700_000 });
        const track = (await loadMp4AudioTrack(await save(file)))!;
        const whole = await read(track.createReadStream(0, track.size - 1));
        for (let start = track.size - 70; start < track.size; start += 3) {
            for (const end of [start, start + 1, start + 17, track.size - 1]) {
                if (end >= track.size) continue;
                expect(await read(track.createReadStream(start, end))).toEqual(whole.subarray(start, end + 1));
            }
        }
        expect(await read(track.createReadStream(0, 1))).toEqual(whole.subarray(0, 2));
    });

    it.each([
        ['32-bit', u32(0, 0, 0, 1000, 100_000)],
        ['64-bit', u32(1 << 24, 0, 0, 0, 0, 1000, 0, 100_000)],
    ])('sends 20 seconds at once and the rest at four times the playback speed (%s length)', async (_name, mvhd) => {
        // 100 seconds of 100 bytes each; the gap keeps every chunk in a read of its own.
        const chunks = Array.from({ length: 10 }, () => [1000]);
        const { file } = createMp4([{ handler: 'soun', chunks }], { gap: 1_100_000, mvhd });
        const track = (await loadMp4AudioTrack(await save(file)))!;
        const startedAt = performance.now();
        const stream = track.createReadStream(0, track.size - 1);
        let received = 0;
        for await (const part of stream) {
            received += (part as Buffer).length;
            if (received >= track.size - 10_000 + 4000) break;
        }
        const seconds = (performance.now() - startedAt) / 1000;
        // 4000 bytes: 2000 at once, one chunk that overdraws, and 1000 bytes at 400 bytes per second.
        expect(seconds).toBeGreaterThan(2);
        expect(seconds).toBeLessThan(5);
    });

    it('notices that a file was replaced', async () => {
        const filePath = await save(createMp4([video, audio]).file);
        const first = await loadMp4AudioTrack(filePath);
        expect(await loadMp4AudioTrack(filePath)).toBe(first);
        await writeFile(filePath, createMp4([video, { ...audio, chunks: [[10]] }]).file);
        expect((await loadMp4AudioTrack(filePath))!.size).not.toBe(first!.size);
    });

    it.each([
        ['without audio', createMp4([video]).file],
        ['that is fragmented', createMp4([video, audio], { extra: [box('mvex')] }).file],
        ['without moov', Buffer.concat([ftyp, box('mdat', Buffer.alloc(9))])],
        ['that is cut off', createMp4([video, audio], { moovLast: true }).file.subarray(0, -5)],
        ['with a broken box', Buffer.concat([ftyp, box('moov', u32(4000), Buffer.from('trak'))])],
        [
            'with a table shorter than it claims',
            Buffer.concat([
                ftyp,
                box(
                    'moov',
                    box(
                        'trak',
                        box(
                            'mdia',
                            box('hdlr', u32(0, 0), Buffer.from('soun')),
                            box(
                                'minf',
                                box('stbl', box('stsc', u32(0, 1, 1, 1, 1)), box('stsz', u32(0, 1, 9)), box('stco', u32(0, 99))),
                            ),
                        ),
                    ),
                ),
            ]),
        ],
        ['that is not an MP4', Buffer.from('synthetic-video-file')],
    ])('has none in a file %s', async (_name, file) => {
        expect(await loadMp4AudioTrack(await save(file))).toBeNull();
    });

    it('reports a file that cannot be opened', async () => {
        await expect(loadMp4AudioTrack(join(directory, 'none.mp4'))).rejects.toThrow('ENOENT');
    });
});
