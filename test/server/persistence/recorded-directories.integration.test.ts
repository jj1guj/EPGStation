import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cleanupInOrder } from './harness';
import {
    MYSQL_FIXTURE_LIFECYCLE_TIMEOUT_MS,
    provisionMariaDb,
    provisionMySql,
    type MySqlRuntime,
} from './mysql-runtime';
import { createRepositoryPersistence, type RepositoryPersistence } from './repository-harness';

/*
 * RecordedDB の保存先内ディレクトリの一覧と絞り込みを、実 DB の SQLite・MySQL 9.7・MariaDB 12.3 で確かめる。
 */

let mysqlRuntime: MySqlRuntime | undefined;
let mariaDbRuntime: MySqlRuntime | undefined;

beforeAll(async () => {
    [mysqlRuntime, mariaDbRuntime] = await Promise.all([provisionMySql(), provisionMariaDb()]);
}, MYSQL_FIXTURE_LIFECYCLE_TIMEOUT_MS);

afterAll(async () => {
    await cleanupInOrder([async () => mysqlRuntime?.cleanup(), async () => mariaDbRuntime?.cleanup()]);
});

const withDialects = async (run: (fixture: RepositoryPersistence) => Promise<void>) => {
    const targets = [
        { label: 'sqlite', dialect: 'sqlite', runtime: undefined },
        { label: 'mysql', dialect: 'mysql', runtime: mysqlRuntime },
        { label: 'mariadb', dialect: 'mysql', runtime: mariaDbRuntime },
    ] as const;
    for (const { label, dialect, runtime } of targets) {
        const fixture = await createRepositoryPersistence(dialect, runtime);
        try {
            await run(fixture);
        } catch (error) {
            if (error instanceof Error) {
                error.message = `[${label}] ${error.message}`;
            }
            throw error;
        } finally {
            await fixture.cleanup();
        }
    }
};

const recorded = (startAt: number, extra: Record<string, unknown> = {}) => ({
    reserveId: null,
    ruleId: null,
    programId: null,
    channelId: 10,
    isProtected: false,
    startAt,
    endAt: startAt + 1_000,
    duration: 1_000,
    name: `synthetic-${startAt}`,
    halfWidthName: `synthetic-${startAt}`,
    description: null,
    halfWidthDescription: null,
    extended: null,
    halfWidthExtended: null,
    rawExtended: null,
    rawHalfWidthExtended: null,
    genre1: null,
    subGenre1: null,
    genre2: null,
    subGenre2: null,
    genre3: null,
    subGenre3: null,
    videoType: null,
    videoResolution: null,
    videoStreamContent: null,
    videoComponentType: null,
    audioSamplingRate: null,
    audioComponentType: null,
    isRecording: false,
    dropLogFileId: null,
    ...extra,
});

const relations = { isNeedVideoFiles: true, isNeedThumbnails: true, isNeedsDropLog: true, isNeedTags: false };

describe('RecordedDB groups recorded programs by their directory through real drivers', () => {
    it('[PERSIST-RC-2.7] [PERSIST-RC-2.8] lists the directories and filters by one of them', async () => {
        await withDialects(async ({ db }) => {
            const recordedDB = db.RecordedDB as any;
            const add = async (startAt: number, files: string[], extra: Record<string, unknown> = {}) => {
                const recordedId = Number(await recordedDB.insertOnce(recorded(startAt, extra)));
                for (const filePath of files) {
                    await db.VideoFileDB.insertOnce({
                        parentDirectoryName: 'synthetic',
                        filePath,
                        type: filePath.endsWith('.mp4') ? 'encoded' : 'ts',
                        name: 'synthetic',
                        size: 1,
                        recordedId,
                    });
                }
                return recordedId;
            };
            const thumbnail = async (recordedId: number) =>
                Number(await db.ThumbnailDB.insertOnce({ filePath: `thumbnail-${recordedId}`, recordedId }));

            // 同じ番組の複数ファイルは、同じディレクトリなら 1 件、別なら両方に 1 件ずつ数える。
            const first = await add(1_800_000_000_000, ['落語/1.ts', '落語/1.mp4', 'エンコード/1.mp4']);
            const second = await add(1_800_000_100_000, ['落語/2.ts']);
            const third = await add(1_800_000_200_000, ['落語/3.ts']);
            const nested = await add(1_800_000_050_000, ['落語/選/4.ts']);
            // 濁点・大文字小文字だけが違う名前は、MySQL の照合順序では同じになり得る。
            const voiced = await add(1_800_000_010_000, ['ハン/5.ts']);
            const plain = await add(1_800_000_020_000, ['バン/6.ts']);
            const lower = await add(1_800_000_030_000, ['a_b/7.ts']);
            await add(1_800_000_040_000, ['A_B/8.ts']);
            await add(1_800_000_300_000, ['9.ts']);
            await add(1_800_000_400_000, ['落語/10.ts'], { isRecording: true });
            await add(1_800_000_500_000, []);
            await thumbnail(first);
            const secondThumbnail = await thumbnail(second);

            await expect(recordedDB.findDirectoryList()).resolves.toEqual([
                { directory: '落語', cnt: 3, latestStartAt: 1_800_000_200_000, thumbnailId: secondThumbnail },
                { directory: '落語/選', cnt: 1, latestStartAt: 1_800_000_050_000 },
                { directory: 'A_B', cnt: 1, latestStartAt: 1_800_000_040_000 },
                { directory: 'a_b', cnt: 1, latestStartAt: 1_800_000_030_000 },
                { directory: 'バン', cnt: 1, latestStartAt: 1_800_000_020_000 },
                { directory: 'ハン', cnt: 1, latestStartAt: 1_800_000_010_000 },
                { directory: 'エンコード', cnt: 1, latestStartAt: 1_800_000_000_000, thumbnailId: expect.any(Number) },
            ]);

            const find = async (option: Record<string, unknown>) => {
                const [rows, total] = await recordedDB.findAll({ isRecording: false, ...option }, relations);
                return [rows.map((row: { id: number }) => Number(row.id)), total];
            };
            expect(await find({ directory: '落語' })).toEqual([[third, second, first], 3]);
            expect(await find({ directory: '落語', isReverse: true })).toEqual([[first, second, third], 3]);
            expect(await find({ directory: '落語', isReverse: true, limit: 1, offset: 1 })).toEqual([[second], 3]);
            expect(await find({ directory: '落語/選' })).toEqual([[nested], 1]);
            expect(await find({ directory: 'ハン' })).toEqual([[voiced], 1]);
            expect(await find({ directory: 'バン' })).toEqual([[plain], 1]);
            expect(await find({ directory: 'a_b' })).toEqual([[lower], 1]);
            expect(await find({ directory: '落語', hasOriginalFile: true })).toEqual([[third, second, first], 3]);
            expect(await find({ directory: '存在しない' })).toEqual([[], 0]);

            // 絞り込みで、同じ番組の別ディレクトリのファイルが欠けない。
            const [[item]] = await recordedDB.findAll({ directory: 'エンコード' }, relations);
            expect(item.videoFiles).toHaveLength(3);
        });
    });
});
