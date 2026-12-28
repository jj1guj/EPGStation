import { Operation } from 'express-openapi';
import IVideoApiModel from '../../../../api/video/IVideoApiModel.js';
import container from '../../../../ModelContainer.js';
import * as api from '../../../api.js';

/**
 * `GET /videos/{videoFileId}/audio` ハンドラ。`IVideoApiModel#openAudioDelivery` で、MP4 の
 * ビデオファイルから音声だけを取り出して返す。対象がない、または取り出せない場合（`null`）は404。
 */
export const get: Operation = async (req, res) => {
    const videoFileApiModel = container.get<IVideoApiModel>('IVideoApiModel');

    try {
        const delivery = await videoFileApiModel.openAudioDelivery(parseInt(api.pathParam(req, 'videoFileId'), 10));

        if (delivery === null) {
            api.responseError(res, {
                code: 404,
                message: 'audio track is not found',
            });
        } else {
            api.responseAudioTrack(req, res, delivery.track, () => delivery.release());
        }
    } catch (err: any) {
        api.responseServerError(res, err.message);
    }
};

get.apiDoc = {
    summary: 'ビデオファイルの音声',
    tags: ['videos'],
    description: 'MP4 のビデオファイルから音声だけを取り出したファイルを取得する',
    parameters: [
        {
            $ref: '#/components/parameters/PathVideoFileId',
        },
    ],
    responses: {
        200: {
            description: 'ビデオファイルの音声を取得しました',
            content: {
                'audio/mp4': {},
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
