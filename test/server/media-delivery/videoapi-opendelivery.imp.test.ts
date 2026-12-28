import 'reflect-metadata';

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const snapshot = process.env.EPGSTATION_SERVER_COMPILED_SNAPSHOT as string;

/*
 * `file-type` は ESM のみで、compiled の VideoApiModel.js は静的 import するため、
 * `vi.doMock` + `vi.resetModules` + 動的 `import()` で束縛を差し替える
 * （videoapi-mimetypeerror.imp.test.ts と同じ手順）。
 */
const fileTypeFromFileDispatch = vi.fn<(...args: unknown[]) => Promise<unknown>>(async () => undefined);

let VideoApiModel: new (...args: unknown[]) => {
    openDelivery(
        videoFileId: number,
        isActive?: () => boolean,
    ): Promise<{
        isTail: boolean;
        mime: string;
        path: string;
        reader: unknown;
        release(): Promise<void>;
    } | null>;
    openAudioDelivery(videoFileId: number): Promise<{ release(): Promise<void>; track: { size: number } } | null>;
};

beforeAll(async () => {
    vi.doMock('file-type', () => ({ fileTypeFromFile: (...args: unknown[]) => fileTypeFromFileDispatch(...args) }));
    try {
        vi.resetModules();
        VideoApiModel = ((await import(join(snapshot, 'model', 'api', 'video', 'VideoApiModel.js'))) as any).default;
    } finally {
        vi.doUnmock('file-type');
    }
});

afterEach(() => {
    vi.resetAllMocks();
});

const reader = { readable: { synthetic: 'readable' } };

const makeSubject = (source: Record<string, unknown>) => {
    const deliveryRelease = vi.fn().mockResolvedValue(undefined);
    const acquireRecordedDelivery = vi.fn().mockResolvedValue({ release: deliveryRelease, source });
    const model = new VideoApiModel({}, {}, {}, {}, {}, {}, { acquireRecordedDelivery });
    return { acquireRecordedDelivery, deliveryRelease, model };
};

/**
 * VideoApiModel.openDelivery が、貸し出された再生元を配信用の形へ組み立てる分岐。
 * file-type が判定できればその mime、読み取り reader は encode 済み直接配信では持たず、
 * 組み立てに失敗したときは貸し出しを返してから失敗を伝える。
 */
describe('VideoApiModel.openDelivery delivery assembly (unittest/imp)', () => {
    it('[MD-10.2] uses the detected mime and exposes the tail reader for a recording-tail source', async () => {
        fileTypeFromFileDispatch.mockResolvedValue({ mime: 'video/mp4' });
        const { acquireRecordedDelivery, deliveryRelease, model } = makeSubject({
            inputPath: '/synthetic/recording.ts',
            kind: 'recording-tail-reader',
            reader,
        });

        const delivery = await model.openDelivery(51);

        expect(acquireRecordedDelivery).toHaveBeenCalledExactlyOnceWith(51, 0, expect.any(Function));
        expect(delivery).toMatchObject({
            isTail: true,
            mime: 'video/mp4',
            path: '/synthetic/recording.ts',
            reader,
        });
        expect(deliveryRelease).not.toHaveBeenCalled();
        await delivery!.release();
        expect(deliveryRelease).toHaveBeenCalledOnce();
    });

    it('[MD-10.2] gives an encoded-direct source no reader and no tail flag', async () => {
        fileTypeFromFileDispatch.mockResolvedValue({ mime: 'video/webm' });
        const { model } = makeSubject({ inputPath: '/synthetic/encoded.webm', kind: 'encoded-direct' });

        const delivery = await model.openDelivery(52);

        expect(delivery).toMatchObject({ isTail: false, mime: 'video/webm', path: '/synthetic/encoded.webm' });
        expect(delivery!.reader).toBeUndefined();
    });

    it('[MD-10.2] releases the lease and rejects RecordedDeliveryStopped when the request became inactive', async () => {
        fileTypeFromFileDispatch.mockResolvedValue({ mime: 'video/mp2t' });
        const { deliveryRelease, model } = makeSubject({
            inputPath: '/synthetic/completed.ts',
            kind: 'completed-file-reader',
            reader,
        });

        await expect(model.openDelivery(53, () => false)).rejects.toThrow('RecordedDeliveryStopped');

        expect(deliveryRelease).toHaveBeenCalledOnce();
    });

    it('[MD-10.2] releases the lease and rethrows when the mime cannot be determined', async () => {
        fileTypeFromFileDispatch.mockResolvedValue(undefined);
        const { deliveryRelease, model } = makeSubject({
            inputPath: '/synthetic/unknown.mp4',
            kind: 'completed-file-reader',
            reader,
        });

        await expect(model.openDelivery(54)).rejects.toThrow('MimeTypeError');

        expect(deliveryRelease).toHaveBeenCalledOnce();
    });
});

/** VideoApiModel.openAudioDelivery は、音声を取り出せないときに貸し出しを返してから null を返す。 */
describe('VideoApiModel.openAudioDelivery (unittest/imp)', () => {
    const subject = async (mime: string, contents: Buffer, kind = 'encoded-direct') => {
        const directory = await mkdtemp(join(tmpdir(), 'epgstation-audio-delivery-'));
        const inputPath = join(directory, 'recorded.mp4');
        await writeFile(inputPath, contents);
        fileTypeFromFileDispatch.mockResolvedValue({ mime });
        const made = makeSubject({ inputPath, kind, reader });
        return { ...made, clean: () => rm(directory, { force: true, recursive: true }) };
    };
    const box = (type: string, ...contents: Buffer[]): Buffer => {
        const body = Buffer.concat(contents);
        const size = Buffer.alloc(4);
        size.writeUInt32BE(body.length + 8);
        return Buffer.concat([size, Buffer.from(type), body]);
    };
    const table = (...values: number[]) => Buffer.from(values.flatMap(value => [0, 0, 0, value]));
    const mp4 = Buffer.concat([
        box('ftyp', Buffer.from('isom')),
        box(
            'moov',
            box(
                'trak',
                box(
                    'mdia',
                    box('hdlr', table(0, 0), Buffer.from('soun')),
                    box('minf', box('stbl', box('stsc', table(0, 1, 1, 1, 1)), box('stsz', table(0, 4, 1)), box('stco', table(0, 1, 4)))),
                ),
            ),
        ),
    ]);

    it('[MD-2.13] keeps the lease until the delivery is released', async () => {
        const { acquireRecordedDelivery, clean, deliveryRelease, model } = await subject('video/mp4', mp4);
        try {
            const delivery = await model.openAudioDelivery(61);
            expect(acquireRecordedDelivery).toHaveBeenCalledExactlyOnceWith(61, 0, expect.any(Function));
            expect(delivery!.track.size).toBeGreaterThan(0);
            expect(deliveryRelease).not.toHaveBeenCalled();
            await delivery!.release();
            expect(deliveryRelease).toHaveBeenCalledOnce();
        } finally {
            await clean();
        }
    });

    it.each([
        ['another format', 'video/mp2t', mp4, 'encoded-direct'],
        ['a recording in progress', 'video/mp4', mp4, 'recording-tail-reader'],
        ['a file without audio', 'video/mp4', Buffer.from('synthetic'), 'encoded-direct'],
    ])('[MD-2.13] releases the lease and returns null for %s', async (_name, mime, contents, kind) => {
        const { clean, deliveryRelease, model } = await subject(mime, contents, kind);
        try {
            expect(await model.openAudioDelivery(62)).toBeNull();
            expect(deliveryRelease).toHaveBeenCalledOnce();
        } finally {
            await clean();
        }
    });

    it('[MD-2.13] returns null when there is no recording, and releases the lease when reading fails', async () => {
        const { clean, deliveryRelease, model } = await subject('video/mp4', mp4);
        await clean();
        await expect(model.openAudioDelivery(63)).rejects.toThrow('ENOENT');
        expect(deliveryRelease).toHaveBeenCalledOnce();

        const missing = makeSubject({});
        missing.acquireRecordedDelivery.mockRejectedValue(new Error('VideoIsNull'));
        missing.model.openDelivery = vi.fn().mockResolvedValue(null);
        expect(await missing.model.openAudioDelivery(64)).toBeNull();
    });
});
