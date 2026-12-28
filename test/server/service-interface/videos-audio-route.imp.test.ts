import express from 'express';
import type { Server } from 'node:http';
import { PassThrough, Readable } from 'node:stream';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { close, compiled, listen, modelContainer, require } from './_harness';

const route = require(compiled('model', 'service', 'api', 'videos', '{videoFileId}', 'audio.js')) as {
    get: (request: any, response: any) => Promise<void>;
};
const contents = Buffer.from('synthetic-audio');

let origin = '';
let server: Server;

beforeAll(async () => {
    const app = express();
    app.all('/probe', async (request, response) => {
        Object.defineProperty(request, 'params', { configurable: true, value: { videoFileId: '31' } });
        await route.get(request, response);
    });
    server = app.listen(0, '127.0.0.1');
    origin = await listen(server);
});

afterEach(() => vi.restoreAllMocks());
afterAll(() => close(server));

const provide = (createReadStream = (start: number, end: number) => Readable.from([contents.subarray(start, end + 1)])) => {
    const release = vi.fn().mockResolvedValue(undefined);
    const openAudioDelivery = vi
        .fn()
        .mockResolvedValue({ release, track: { size: contents.length, createReadStream } });
    vi.spyOn(modelContainer, 'get').mockReturnValue({ openAudioDelivery });
    return { openAudioDelivery, release };
};

describe('GET /videos/{videoFileId}/audio (unittest/imp)', () => {
    it.each([
        [undefined, 200, null, 'synthetic-audio'],
        ['bytes=0-1', 206, 'bytes 0-1/15', 'sy'],
        ['bytes=10-', 206, 'bytes 10-14/15', 'audio'],
        ['bytes=-5', 206, 'bytes 10-14/15', 'audio'],
        ['bytes=10-99', 206, 'bytes 10-14/15', 'audio'],
        ['bytes=15-', 416, 'bytes */15', ''],
    ])('[MD-2.13] answers the range %s and releases the recording once', async (range, status, contentRange, body) => {
        const { openAudioDelivery, release } = provide();
        const response = await fetch(`${origin}/probe`, { headers: range === undefined ? {} : { range } });

        expect(response.status).toBe(status);
        expect(response.headers.get('content-range')).toBe(contentRange);
        expect(response.headers.get('content-type')).toBe('audio/mp4');
        expect(response.headers.get('accept-ranges')).toBe('bytes');
        expect(response.headers.get('content-length')).toBe(String(body.length));
        expect(await response.text()).toBe(body);
        await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
        expect(openAudioDelivery).toHaveBeenCalledExactlyOnceWith(31);
    });

    it('[MD-2.13] answers HEAD without reading the file', async () => {
        const createReadStream = vi.fn();
        const { release } = provide(createReadStream);
        const response = await fetch(`${origin}/probe`, { method: 'HEAD' });
        expect(response.headers.get('content-length')).toBe('15');
        expect(createReadStream).not.toHaveBeenCalled();
        await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    });

    it('[MD-2.13] stops reading and releases the recording when the client disconnects', async () => {
        const readable = new PassThrough();
        readable.write('synth');
        const { release } = provide(() => readable);
        const controller = new AbortController();
        const response = await fetch(`${origin}/probe`, { signal: controller.signal });
        expect(response.status).toBe(200);
        expect(release).not.toHaveBeenCalled();
        controller.abort();
        await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
        expect(readable.destroyed).toBe(true);
    });

    it('[MD-2.13] keeps the answer when the release fails', async () => {
        const { release } = provide();
        release.mockRejectedValue(new Error('synthetic-release-failure'));
        expect(await (await fetch(`${origin}/probe`)).text()).toBe('synthetic-audio');
        await vi.waitFor(() => expect(release).toHaveBeenCalledOnce());
    });

    it('[MD-2.13] answers 404 without an audio track and 500 for a failure', async () => {
        const openAudioDelivery = vi.fn().mockResolvedValueOnce(null).mockRejectedValueOnce(new Error('synthetic'));
        vi.spyOn(modelContainer, 'get').mockReturnValue({ openAudioDelivery });
        const missing = await fetch(`${origin}/probe`);
        expect(missing.status).toBe(404);
        expect(await missing.json()).toEqual({ code: 404, message: 'audio track is not found' });
        expect((await fetch(`${origin}/probe`)).status).toBe(500);
    });
});
