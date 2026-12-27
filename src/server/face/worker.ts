// 人脸 2.0 的模型进程（docs/FACE_V2.md 第 3 节）：主进程用到才起它（engine.ts），闲一段时间就停，内存整份还给系统。
// 只做一件事：收一张 JPEG，找脸（YuNet）、量质量与姿态，要的话算主脸的特征（SFace，128 维），把结果发回去。
// 不连数据库、不读配置、不写盘、不记日志；照片只在内存里。模型目录由主进程在启动参数里给。
// 用 onnxruntime-web（WebAssembly）：Alpine 镜像（musl）与 Apple Silicon 都能跑，不用装原生库。
// 多线程（最多 4 个，docs/FACE_V2.md 第 11.6 节）；备好以前先空算一次，第一个人不用多等。

import { availableParallelism } from 'node:os';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as ort from 'onnxruntime-web';
import { decodeDetections, detInput, DET_SIZE, mainFaceFirst, type DetectedFace, type RgbaImage } from '@shared/face-detect';
import { serveWorker } from '../lib/worker-process';
import { applyExifOrientation, decodeJpeg, encodeJpeg, imageProblem, turnCandidates, type TurnOption } from './image';
import { alignFace, brightness, poseOf, REC_SIZE, sharpness, type FaceMeasure, type FaceTurn } from './math';
import { DET_MODEL, REC_MODEL, workerThreads } from './model';

export interface WorkerRequest {
  image: Uint8Array;
  feature: boolean;
  /** 不给就不转；竖着的画面一律不转 */
  turn?: TurnOption;
}
export type WorkerReply = { ok: true; measure: FaceMeasure } | { ok: false; reason: 'unsupported' | 'decode'; message: string };

const run = async (session: ort.InferenceSession, tensor: Float32Array, size: number) => session.run({ [session.inputNames[0]!]: new ort.Tensor('float32', tensor, [1, 3, size, size]) });

async function load(file: string, size: number): Promise<ort.InferenceSession> {
  const session = await ort.InferenceSession.create(await readFile(join(process.argv[2]!, file)));
  // 空算一次：第一次运行要多花几百毫秒准备，放在加载里付掉
  await run(session, new Float32Array(3 * size * size), size);
  return session;
}

serveWorker<WorkerRequest, WorkerReply>(async () => {
  ort.env.logLevel = 'error';
  ort.env.wasm.numThreads = workerThreads(availableParallelism());
  const det = await load(DET_MODEL, DET_SIZE);
  const rec = await load(REC_MODEL, REC_SIZE);

  async function measure(req: WorkerRequest): Promise<FaceMeasure> {
    const stored = decodeJpeg(req.image);
    let best: { img: RgbaImage; turned: FaceTurn | null; found: DetectedFace[] } | null = null;
    for (const turned of turnCandidates(stored, req.turn)) {
      const img = turned ? applyExifOrientation(stored, turned) : stored;
      const input = detInput(img);
      // 找到的脸按分数从高到低排；一样高的留先认的（原样优先）
      const found = decodeDetections((await run(det, input.tensor, DET_SIZE)) as never, input.scale);
      if (!best || (found[0]?.score ?? 0) > (best.found[0]?.score ?? 0)) best = { img, turned, found };
    }
    const { img, turned, found } = best!;
    // 主脸 = 最大的那张（离镜头最近的人），排第一；饭堂门口排队时后面的人也会被找到（docs/FACE_V2.md 第 11.2 节）
    const faces = mainFaceFirst(found);
    const result: FaceMeasure = { width: img.width, height: img.height, faces, main: null };
    if (turned) Object.assign(result, { turned, upright: encodeJpeg(img) } satisfies Partial<FaceMeasure>);
    const main = faces[0];
    if (!main) return result;
    const aligned = alignFace(img, main.landmarks);
    result.main = { sharpness: sharpness(aligned.gray), brightness: brightness(aligned.gray), pose: poseOf(main.landmarks) };
    if (req.feature) result.feature = Array.from((await run(rec, aligned.tensor, REC_SIZE))[rec.outputNames[0]!]!.data as Float32Array);
    return result;
  }

  return async (req) => {
    try {
      return { ok: true, measure: await measure(req) };
    } catch (e) {
      const reason = imageProblem(e);
      if (!reason) throw e;
      return { ok: false, reason, message: (e as Error).message.slice(0, 200) };
    }
  };
});
