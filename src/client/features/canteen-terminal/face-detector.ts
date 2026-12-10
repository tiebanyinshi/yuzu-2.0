// 饭堂门口终端：浏览器里的找脸（8.4.x，docs/FACE_V2.md 第 11.2、11.6 节）。起工人线程（face-detect.worker.ts）、取找脸模型、
// 把摄像头画面缩到长边 256（模型不认小画面时 640）交给它，拿回这一刻画面里的脸。加载不了（老浏览器、取不到模型）就回 null：页面退回手动点「刷脸」。

import { DET_BROWSER_LONG, DET_SIZE, detInputSize } from '@shared/face-detect';
import type { AutoFrame } from './face-auto';
import type { DetectMode, DetectReply, DetectRequest } from './face-detect.worker';

/** onnxruntime-web 的 WebAssembly 放在哪（本机 OCR 带的那一份，见 face-detect.worker.ts） */
const RUNTIME_PATH = '/concierge/ocr/name-runtime/';
/**
 * 找脸模型：门店系统按设备钥匙给（GET，约 230 KB，浏览器缓存一天）。8.4.x 起给的是「任意尺寸」那一份；
 * 带上 ?anysize 换一个缓存，免得终端拿缓存里固定 640 的旧模型（拿到了也不怕：工人线程试算不过就退回 640×640）
 */
const MODEL_URL = '/api/canteen-terminal/face/detector?anysize';
/** 第一次要下 WebAssembly（约 15 MB），慢的网络也给够时间 */
const LOAD_TIMEOUT_MS = 90_000;
const DETECT_TIMEOUT_MS = 5000;

/** 这一帧画多大、喂给模型多大（纯函数，用例里核对）：小画面按 detInputSize；退回 640 的画成长边 640、补成 640×640 */
export function detectSizes(videoWidth: number, videoHeight: number, mode: DetectMode) {
  if (mode === 'small') return detInputSize(videoWidth, videoHeight, DET_BROWSER_LONG);
  return { draw: detInputSize(videoWidth, videoHeight, DET_SIZE).draw, input: { width: DET_SIZE, height: DET_SIZE } };
}

export interface FaceDetector {
  /** 找一次脸；画面还没出来、上一次还没回来、出错时回 null（这一轮跳过）。ms 是工人线程里算这一次用了多久 */
  detect(video: HTMLVideoElement): Promise<(AutoFrame & { ms: number }) | null>;
  /** small 在小画面上找；full 退回 640×640 */
  mode: DetectMode;
  stop(): void;
}

export async function startFaceDetector(): Promise<FaceDetector | null> {
  if (typeof Worker === 'undefined' || typeof WebAssembly === 'undefined') return null;
  let worker: Worker;
  let mode: DetectMode = 'small';
  try {
    const res = await fetch(MODEL_URL, { credentials: 'same-origin' });
    if (!res.ok) return null;
    const model = await res.arrayBuffer();
    worker = new Worker(new URL('./face-detect.worker.ts', import.meta.url), { type: 'module' });
    const ready = await new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), LOAD_TIMEOUT_MS);
      worker.onmessage = (e: MessageEvent<DetectReply>) => {
        window.clearTimeout(timer);
        if (e.data.type === 'ready') mode = e.data.mode;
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
  type Found = { faces: AutoFrame['faces']; ms: number };
  let pending: { id: number; resolve: (found: Found | null) => void } | null = null;
  worker.onmessage = (e: MessageEvent<DetectReply>) => {
    const msg = e.data;
    if (!pending || !('id' in msg) || msg.id !== pending.id) return;
    const p = pending;
    pending = null;
    p.resolve(msg.type === 'faces' ? { faces: msg.faces, ms: msg.ms } : null);
  };
  worker.onerror = () => {
    pending?.resolve(null);
    pending = null;
  };

  return {
    mode,
    async detect(video) {
      if (pending || !video.videoWidth || !video.videoHeight) return null;
      // 让浏览器直接把画面缩成小画面（比在工人线程里一个个像素挑快，也更清楚）
      const { draw, input } = detectSizes(video.videoWidth, video.videoHeight, mode);
      const { width, height } = draw;
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      ctx.drawImage(video, 0, 0, width, height);
      const data = ctx.getImageData(0, 0, width, height).data.buffer;
      const id = ++seq;
      const found = await new Promise<Found | null>((resolve) => {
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
        const req: DetectRequest = { type: 'detect', id, width, height, input, data };
        worker.postMessage(req, [data]);
      });
      return found ? { width, height, faces: found.faces, ms: found.ms } : null;
    },
    stop() {
      pending?.resolve(null);
      pending = null;
      worker.terminate();
    },
  };
}
