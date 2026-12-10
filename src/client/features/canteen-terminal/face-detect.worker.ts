// 饭堂门口终端在浏览器里找脸的工人线程（8.4.x，docs/FACE_V2.md 第 11.2、11.6 节）：自动刷脸要知道「有没有人站到跟前」。
// 跑的是服务端同一个找脸模型（YuNet）的「任意尺寸」那一份（约 230 KB，权重一样，页面从门店系统取来交给它），解码也是同一份（@shared/face-detect）。
// 在 256×192 的小画面上找（比 640×640 少算九成）：加载后先试算一次，模型不认小画面（拿到的是固定 640 的旧模型）就退回 640×640。
// 只找脸、不认人：画面不出这台终端，认人照旧交给门店系统。
// onnxruntime-web 的 WebAssembly 用 public/concierge/ocr/name-runtime/ 里那一份（本机 OCR 已经带着，同一个版本，
// tests/canteen-face-auto.test.ts 核对两边是同一份文件）；单线程，不要跨源隔离。

import * as ort from 'onnxruntime-web/wasm';
import { decodeDetections, DET_BROWSER_LONG, DET_SIZE, detInput, detInputSize, type DetectedFace, type DetInputSize } from '@shared/face-detect';

/** 页面画多大、喂给模型多大：small 是小画面（长边 DET_BROWSER_LONG），full 是退回的 640×640 */
export type DetectMode = 'small' | 'full';
export type DetectRequest = { type: 'init'; model: ArrayBuffer; runtime: string } | { type: 'detect'; id: number; width: number; height: number; input: DetInputSize; data: ArrayBuffer };
export type DetectReply =
  | { type: 'ready'; mode: DetectMode }
  | { type: 'failed'; message: string }
  | { type: 'faces'; id: number; faces: DetectedFace[]; ms: number }
  | { type: 'error'; id: number; message: string };

let session: ort.InferenceSession | null = null;
const reply = (r: DetectReply) => (self as unknown as { postMessage(m: DetectReply): void }).postMessage(r);
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);
const run = (s: ort.InferenceSession, tensor: Float32Array, size: DetInputSize) => s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', tensor, [1, 3, size.height, size.width]) });

/** 小画面能不能跑：拿 4:3 的小画面试算一次（顺带把第一次运行的开销付掉） */
async function probe(s: ort.InferenceSession): Promise<DetectMode> {
  const { input } = detInputSize(640, 480, DET_BROWSER_LONG);
  try {
    await run(s, new Float32Array(3 * input.width * input.height), input);
    return 'small';
  } catch {
    await run(s, new Float32Array(3 * DET_SIZE * DET_SIZE), { width: DET_SIZE, height: DET_SIZE }).catch(() => undefined);
    return 'full';
  }
}

self.onmessage = (e: MessageEvent<DetectRequest>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    ort.env.logLevel = 'error';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = msg.runtime;
    ort.InferenceSession.create(new Uint8Array(msg.model), { executionProviders: ['wasm'] })
      .then(async (s) => {
        const mode = await probe(s);
        session = s;
        reply({ type: 'ready', mode });
      })
      .catch((err: unknown) => reply({ type: 'failed', message: text(err) }));
    return;
  }
  const s = session;
  if (!s) {
    reply({ type: 'error', id: msg.id, message: '找脸模型还没加载' });
    return;
  }
  const t0 = performance.now();
  const input = detInput({ width: msg.width, height: msg.height, data: new Uint8ClampedArray(msg.data) }, msg.input);
  run(s, input.tensor, msg.input).then(
    (out) => reply({ type: 'faces', id: msg.id, faces: decodeDetections(out as never, input.scale, undefined, msg.input), ms: Math.round(performance.now() - t0) }),
    (err: unknown) => reply({ type: 'error', id: msg.id, message: text(err) }),
  );
};
