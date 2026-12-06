// 饭堂门口终端：浏览器里的找脸（8.4.x，docs/FACE_V2.md 第 11.2 节）。起工人线程（face-detect.worker.ts）、取找脸模型、
// 把摄像头画面缩到长边 640 交给它，拿回这一刻画面里的脸。加载不了（老浏览器、取不到模型）就回 null：页面退回手动点「刷脸」。

import type { AutoFrame } from './face-auto';
import type { DetectReply, DetectRequest } from './face-detect.worker';

/** onnxruntime-web 的 WebAssembly 放在哪（本机 OCR 带的那一份，见 face-detect.worker.ts） */
const RUNTIME_PATH = '/concierge/ocr/name-runtime/';
/** 找脸模型：门店系统按设备钥匙给（GET，约 230 KB，浏览器会缓存） */
const MODEL_URL = '/api/canteen-terminal/face/detector';
/** 第一次要下 WebAssembly（约 15 MB），慢的网络也给够时间 */
const LOAD_TIMEOUT_MS = 90_000;
const DETECT_TIMEOUT_MS = 5000;
const FRAME_LONG_SIDE = 640;

export interface FaceDetector {
  /** 找一次脸；画面还没出来、上一次还没回来、出错时回 null（这一轮跳过） */
  detect(video: HTMLVideoElement): Promise<AutoFrame | null>;
  stop(): void;
}

export async function startFaceDetector(): Promise<FaceDetector | null> {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return null;
  let worker: Worker;
  try {
    const res = await fetch(MODEL_URL, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const model = await res.arrayBuffer();
    worker = new Worker(new URL('./face-detect.worker.ts', import.meta.url), { type: 'module' });
    const ready = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), LOAD_TIMEOUT_MS);
      worker.onmessage = (e: MessageEvent<DetectReply>) => {
        window.clearTimeout(timer);
        resolve(e.data.type === 'ready');
      };
      worker.onerror = () => {
        window.clearTimeout(timer);
        resolve(false);
      };
      const init: DetectRequest = { type: 'init', model, runtime: new URL(RUNTIME_PATH, window.location.origin).href };
      worker.postMessage(init, [model]);
    });
    if (!ready) {
      worker.terminate();
      return null;
    }
  } catch {
    return null;
  }

  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) {
    worker.terminate();
    return null;
  }
  let seq = 0;
  let pending: { id: number; resolve: (faces: AutoFrame['faces'] | null) => void } | null = null;
  worker.onmessage = (e: MessageEvent<DetectReply>) => {
    const msg = e.data;
    if (!pending || !('id' in msg) || msg.id !== pending.id) return;
    const p = pending;
    pending = null;
    p.resolve(msg.type === 'faces' ? msg.faces : null);
  };
  worker.onerror = () => {
    pending?.resolve(null);
    pending = null;
  };

  return {
    async detect(video) {
      if (pending || !video.videoWidth || !video.videoHeight) return null;
      const scale = Math.min(1, FRAME_LONG_SIDE / Math.max(video.videoWidth, video.videoHeight));
      const width = Math.max(1, Math.round(video.videoWidth * scale));
      const height = Math.max(1, Math.round(video.videoHeight * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      ctx.drawImage(video, 0, 0, width, height);
      const data = ctx.getImageData(0, 0, width, height).data.buffer;
      const id = ++seq;
      const faces = await new Promise<AutoFrame['faces'] | null>((resolve) => {
        pending = { id, resolve };
        const timer = window.setTimeout(() => {
          if (pending?.id === id) pending = null;
          resolve(null);
        }, DETECT_TIMEOUT_MS);
        const done = resolve;
        pending.resolve = (f) => {
          window.clearTimeout(timer);
          done(f);
        };
        const req: DetectRequest = { type: 'detect', id, width, height, data };
        worker.postMessage(req, [data]);
      });
      return faces ? { width, height, faces } : null;
    },
    stop() {
      pending?.resolve(null);
      pending = null;
      worker.terminate();
    },
  };
}
