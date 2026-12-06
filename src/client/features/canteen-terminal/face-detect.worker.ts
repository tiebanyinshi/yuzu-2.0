// 饭堂门口终端在浏览器里找脸的工人线程（8.4.x，docs/FACE_V2.md 第 11.2 节）：自动刷脸要知道「有没有人站到跟前」。
// 跑的是服务端同一个找脸模型（YuNet，约 230 KB，页面从门店系统取来交给它），解码也是同一份（@shared/face-detect）。
// 只找脸、不认人：画面不出这台终端，认人照旧交给门店系统。
// onnxruntime-web 的 WebAssembly 用 public/concierge/ocr/name-runtime/ 里那一份（本机 OCR 已经带着，同一个版本，
// tests/canteen-face-auto.test.ts 核对两边是同一份文件）；单线程，不要跨源隔离。

import * as ort from 'onnxruntime-web/wasm';
import { decodeDetections, DET_SIZE, detInput, type DetectedFace } from '@shared/face-detect';

export type DetectRequest = { type: 'init'; model: ArrayBuffer; runtime: string } | { type: 'detect'; id: number; width: number; height: number; data: ArrayBuffer };
export type DetectReply = { type: 'ready' } | { type: 'failed'; message: string } | { type: 'faces'; id: number; faces: DetectedFace[] } | { type: 'error'; id: number; message: string };

let session: ort.InferenceSession | null = null;
const reply = (r: DetectReply) => (self as unknown as { postMessage(m: DetectReply): void }).postMessage(r);
const text = (e: unknown) => (e instanceof Error ? e.message : String(e)).slice(0, 200);

self.onmessage = (e: MessageEvent<DetectRequest>) => {
  const msg = e.data;
  if (msg.type === 'init') {
    ort.env.logLevel = 'error';
    ort.env.wasm.numThreads = 1;
    ort.env.wasm.proxy = false;
    ort.env.wasm.wasmPaths = msg.runtime;
    ort.InferenceSession.create(new Uint8Array(msg.model), { executionProviders: ['wasm'] }).then(
      (s) => {
        session = s;
        reply({ type: 'ready' });
      },
      (err: unknown) => reply({ type: 'failed', message: text(err) }),
    );
    return;
  }
  const s = session;
  if (!s) {
    reply({ type: 'error', id: msg.id, message: '找脸模型还没加载' });
    return;
  }
  const input = detInput({ width: msg.width, height: msg.height, data: new Uint8ClampedArray(msg.data) });
  s.run({ [s.inputNames[0]!]: new ort.Tensor('float32', input.tensor, [1, 3, DET_SIZE, DET_SIZE]) }).then(
    (out) => reply({ type: 'faces', id: msg.id, faces: decodeDetections(out as never, input.scale) }),
    (err: unknown) => reply({ type: 'error', id: msg.id, message: text(err) }),
  );
};
