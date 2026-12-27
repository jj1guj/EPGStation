import 'reflect-metadata';

import { createRequire } from 'node:module';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(join(process.cwd(), 'package.json'));
const snapshot = process.env.EPGSTATION_SERVER_COMPILED_SNAPSHOT as string;
const loadModule = (path: string): any => require(join(snapshot, path));
const RecordedApiModel = loadModule('model/api/recorded/RecordedApiModel.js').default as new (...args: any[]) => any;
const RecordedItemUtil = loadModule('model/api/RecordedItemUtil.js').default as new () => any;

describe('recorded content directory specification', () => {
    it('[RC-2.7] returns the directory list in the order the database gives', async () => {
        const directories = [
            { directory: '落語', cnt: 2, latestStartAt: 3_000, thumbnailId: 9 },
            { directory: 'anime/a', cnt: 1, latestStartAt: 1_000 },
        ];
        const recordedDB = { findDirectoryList: vi.fn(async () => directories) };
        const model = new RecordedApiModel({}, recordedDB, {}, new RecordedItemUtil());

        await expect(model.getDirectoryList()).resolves.toEqual({ directories });
    });

    it('[RC-2.8] forwards the directory filter with the recording exclusion', async () => {
        const recordedDB = { findAll: vi.fn(async () => [[], 0]) };
        const model = new RecordedApiModel(
            {},
            recordedDB,
            { getRecordedIndex: vi.fn(() => ({})) },
            new RecordedItemUtil(),
        );

        await expect(model.gets({ isHalfWidth: false, directory: '落語' })).resolves.toEqual({ records: [], total: 0 });
        expect(recordedDB.findAll).toHaveBeenCalledWith(
            expect.objectContaining({ directory: '落語', isRecording: false }),
            expect.anything(),
        );
    });

    it.each([
        ['落語/a.ts', '落語'],
        ['/落語/a.ts', '落語'],
        ['anime/a/b.ts', 'anime/a'],
        ['anime//a/./b.ts', 'anime/a'],
        ['a.ts', null],
        ['/a.ts', null],
        ['./a.ts', null],
    ])('[RC-2.7] derives the directory of %j as %j', (filePath, expected) => {
        const { getRecordedDirectory } = loadModule('util/RecordedDirectoryUtil.js');

        expect(getRecordedDirectory(filePath)).toBe(expected);
    });

    it('[RC-2.7] joins the levels of a Windows path with a slash', async () => {
        const { getRecordedDirectory } = loadModule('util/RecordedDirectoryUtil.js');
        const { win32 } = await import('node:path');

        expect(getRecordedDirectory('\\anime\\a\\b.ts', win32)).toBe('anime/a');
    });
});
