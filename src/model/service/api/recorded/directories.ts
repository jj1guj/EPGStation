import { Operation } from 'express-openapi';
import IRecordedApiModel from '../../../api/recorded/IRecordedApiModel.js';
import container from '../../../ModelContainer.js';
import * as api from '../../api.js';

/** `GET /recorded/directories` ハンドラ。`IRecordedApiModel#getDirectoryList` で保存先内ディレクトリの一覧を返す。 */
export const get: Operation = async (_req, res) => {
    const recordedApiModel = container.get<IRecordedApiModel>('IRecordedApiModel');

    try {
        api.responseJSON(res, 200, await recordedApiModel.getDirectoryList());
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

get.apiDoc = {
    summary: '録画の保存先内ディレクトリ一覧を取得',
    tags: ['recorded'],
    description: '録画ファイルが置かれている保存先内ディレクトリの一覧を取得する',
    responses: {
        200: {
            description: '保存先内ディレクトリの一覧を取得しました',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/RecordedDirectories',
                    },
                },
            },
        },
        default: {
            description: '予期しないエラー',
            content: {
                'application/json': {
                    schema: {
                        $ref: '#/components/schemas/Error',
                    },
                },
            },
        },
    },
};
