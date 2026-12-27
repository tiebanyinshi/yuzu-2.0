// 人脸模型的文件与算的线程数：主进程（engine.ts）、模型进程（worker.ts）、饭堂终端取模型（canteen/face.ts）共用。
// 不引 onnxruntime-web：主进程不加载推理库，只有模型进程加载。

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const DET_MODEL = 'face_detection_yunet_2023mar.onnx';
export const REC_MODEL = 'face_recognition_sface_2021dec_int8.onnx';
/** 「任意尺寸」那一份找脸模型（权重同 DET_MODEL）：只给饭堂终端的浏览器用，服务端用 DET_MODEL */
export const DET_MODEL_ANYSIZE = 'face_detection_yunet_2023mar_anysize.onnx';

/** 模型目录：打包后是 dist/server/face-models，开发与测试是 src/server/face/models */
export function modelDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  const built = join(here, 'face-models');
  return existsSync(built) ? built : join(here, 'models');
}

/**
 * 模型进程用几个线程算（纯函数，用例里核对）：机器有几个核用几个，最多 4 个（再多快不了多少）。
 * 线程只在算的那零点几秒里忙，闲着不占；单核的机器 1 个
 */
export function workerThreads(cores: number): number {
  return Math.max(1, Math.min(4, Math.floor(cores) || 1));
}
