// 人脸 2.0 的模型进程（docs/FACE_V2.md 第 3 节）：应用主进程按需起它（engine.ts），闲置一段时间就停掉，内存整份还给系统。
// 只做一件事：收一张 JPEG，找脸（YuNet）、量质量与姿态，要的话算主脸的特征（SFace，128 维），把结果发回去。
// 不连数据库、不读配置、不写盘、不记日志；照片只在内存里。模型文件路径由主进程在启动参数里给。
// 用 onnxruntime-web（WebAssembly）：Alpine 镜像（musl）与 Apple Silicon 都能跑，不用装原生库。
// 8.4.x 起多线程（最多 4 个，docs/FACE_V2.md 第 11.6 节）：算一次特征从约 0.35 秒降到约 0.1 秒；加载完先空算一次，第一个人不用多等。

import { availableParallelism } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import jpeg from 'jpeg-js';
import * as ort from 'onnxruntime-web';
import { decodeDetections, detInput, DET_SIZE, mainFaceFirst, type RgbaImage } from '@shared/face-detect';
import { alignFace, brightness, poseOf, REC_SIZE, sharpness, type FaceMeasure } from './math';

export const DET_MODEL = 'face_detection_yunet_2023mar.onnx';
export const REC_MODEL = 'face_recognition_sface_2021dec_int8.onnx';
/** 「任意尺寸」那一份找脸模型（权重同 DET_MODEL）：只给饭堂终端的浏览器用，服务端照旧用 DET_MODEL */
export const DET_MODEL_ANYSIZE = 'face_detection_yunet_2023mar_anysize.onnx';

/**
 * 模型进程用几个线程算（纯函数，用例里核对）：机器有几个核用几个，最多 4 个（再多快不了多少）。
 * 线程只在算的那零点几秒里忙，闲着不占；单核的机器照旧 1 个
 */
export function workerThreads(cores: number): number {
  return Math.max(1, Math.min(4, Math.floor(cores) || 1));
}

export interface WorkerRequest {
  id: number;
  image: Uint8Array;
  feature: boolean;
}
export type WorkerReply =
  | { id: number; ok: true; measure: FaceMeasure }
  | { id: number; ok: false; error: 'unsupported' | 'decode' | 'internal'; message: string }
  | { ready: true }
  | { fatal: string };

/** 解 JPEG（只认 JPEG：浏览器、小程序传上来的都压成 JPEG）；限制像素与内存，防止拿超大图撑爆进程 */
export function decodeJpeg(buf: Uint8Array): RgbaImage {
  if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw Object.assign(new Error('不是 JPEG'), { kind: 'unsupported' });
  const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 16, maxMemoryUsageInMB: 160 });
  return { width: img.width, height: img.height, data: img.data };
}

async function main() {
  const dir = process.argv[2];
  if (!dir || !process.send) {
    console.error('用法：face-worker <模型目录>（由应用主进程起）');
    process.exit(2);
  }
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = workerThreads(availableParallelism());
  let det: ort.InferenceSession;
  let rec: ort.InferenceSession;
  try {
    det = await ort.InferenceSession.create(await readFile(join(dir, DET_MODEL)));
    rec = await ort.InferenceSession.create(await readFile(join(dir, REC_MODEL)));
    // 空算一次：第一次运行要多花几百毫秒准备，放在加载里付掉
    await det.run({ [det.inputNames[0]!]: new ort.Tensor('float32', new Float32Array(3 * DET_SIZE * DET_SIZE), [1, 3, DET_SIZE, DET_SIZE]) });
    await rec.run({ [rec.inputNames[0]!]: new ort.Tensor('float32', new Float32Array(3 * REC_SIZE * REC_SIZE), [1, 3, REC_SIZE, REC_SIZE]) });
  } catch (e) {
    process.send({ fatal: e instanceof Error ? e.message : String(e) } satisfies WorkerReply);
    process.exit(1);
  }
  const send = (r: WorkerReply) => process.send!(r);

  async function measure(req: WorkerRequest): Promise<FaceMeasure> {
    const img = decodeJpeg(req.image);
    const input = detInput(img);
    const out = await det.run({ [det.inputNames[0]!]: new ort.Tensor('float32', input.tensor, [1, 3, DET_SIZE, DET_SIZE]) });
    // 主脸 = 最大的那张（离镜头最近的人），排第一；饭堂门口排队时后面的人也会被找到（docs/FACE_V2.md 第 11.2 节）
    const faces = mainFaceFirst(decodeDetections(out as never, input.scale));
    const result: FaceMeasure = { width: img.width, height: img.height, faces, main: null };
    const main = faces[0];
    if (!main) return result;
    const aligned = alignFace(img, main.landmarks);
    result.main = { sharpness: sharpness(aligned.gray), brightness: brightness(aligned.gray), pose: poseOf(main.landmarks) };
    if (req.feature) {
      const o = await rec.run({ [rec.inputNames[0]!]: new ort.Tensor('float32', aligned.tensor, [1, 3, REC_SIZE, REC_SIZE]) });
      result.feature = Array.from(o[rec.outputNames[0]!]!.data as Float32Array);
    }
    return result;
  }

  // 一次只算一张（主进程排队），算完回一条
  process.on('message', (msg: WorkerRequest) => {
    measure(msg).then(
      (m) => send({ id: msg.id, ok: true, measure: m }),
      (e: unknown) => {
        const kind = (e as { kind?: string })?.kind === 'unsupported' ? 'unsupported' : e instanceof Error && /jpeg|marker|SOI|huffman/i.test(e.message) ? 'decode' : 'internal';
        send({ id: msg.id, ok: false, error: kind, message: e instanceof Error ? e.message.slice(0, 200) : '出错' });
      },
    );
  });
  // 主进程没了（崩溃、被停）就跟着退
  process.on('disconnect', () => process.exit(0));
  send({ ready: true });
}

// 被 import（用例测 decodeJpeg）时不跑 main
if (process.argv[1] && /face[-/]worker\.(ts|js)$/.test(process.argv[1].replace(/\\/g, '/'))) void main();
