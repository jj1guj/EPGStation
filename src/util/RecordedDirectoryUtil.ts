import * as path from 'path';
import { stripLeadingSeparators } from './SubDirectoryUtil.js';

/**
 * 録画ファイルの相対パスから、保存先内ディレクトリを求める。階層の区切りは platform によらず `/` にする。
 * @param filePath 保存先からの相対パス（`VideoFile.filePath`）
 * @param platformPath パスの解釈に使うplatform（既定は実行中のplatform）
 * @returns 保存先内ディレクトリ。保存先の直下にあるファイルは `null`
 */
export const getRecordedDirectory = (
    filePath: string,
    platformPath: Pick<path.PlatformPath, 'sep' | 'dirname' | 'normalize'> = path,
): string | null => {
    const directory = platformPath.dirname(platformPath.normalize(stripLeadingSeparators(filePath, platformPath)));

    return directory === '.' ? null : directory.split(platformPath.sep).join('/');
};
