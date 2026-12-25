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
import { decodeDetections, detInput, DET_SIZE, mainFaceFirst, type DetectedFace, type RgbaImage } from '@shared/face-detect';
import { alignFace, brightness, poseOf, REC_SIZE, sharpness, type FaceMeasure, type FaceTurn } from './math';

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
  /** 横着存的画面怎么转正：auto 自己认、6 / 8 照这个方向转；不给就不转。竖着的画面一律不转 */
  turn?: 'auto' | FaceTurn;
}
export type WorkerReply =
  | { id: number; ok: true; measure: FaceMeasure }
  | { id: number; ok: false; error: 'unsupported' | 'decode' | 'internal'; message: string }
  | { ready: true }
  | { fatal: string };

/**
 * 读 JPEG 的 EXIF 方向标记（Orientation，0x0112，1–8；找不到或格式异常回 1）。
 * 部分安卓机前置摄像头传感器横向安装，拍出的照片靠 EXIF Orientation=6/8 旋转显示，
 * 而 jpeg-js 只解原始像素、不管 EXIF，不旋正会导致 YuNet 看到横着的人脸直接漏检。
 */
export function readJpegOrientation(buf: Uint8Array): number {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8) return 1;
  let offset = 2;
  while (offset + 4 <= buf.length) {
    if (buf[offset] !== 0xff) break;
    while (offset < buf.length && buf[offset] === 0xff) offset++;
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset++;
    // SOS（图像数据开始）或 EOI：后面不再有 APP1
    if (marker === 0xda || marker === 0xd9) break;
    // 无长度字段的独立标记（TEM / RST0–7）
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) continue;
    if (offset + 2 > buf.length) break;
    const len = (buf[offset]! << 8) | buf[offset + 1]!;
    if (len < 2 || offset + len > buf.length) break;
    const segStart = offset + 2;
    const segEnd = offset + len;
    if (
      marker === 0xe1 &&
      segEnd - segStart >= 14 &&
      buf[segStart] === 0x45 &&
      buf[segStart + 1] === 0x78 &&
      buf[segStart + 2] === 0x69 &&
      buf[segStart + 3] === 0x66 &&
      buf[segStart + 4] === 0x00 &&
      buf[segStart + 5] === 0x00
    ) {
      const tiff = segStart + 6;
      const le = buf[tiff] === 0x49 && buf[tiff + 1] === 0x49;
      const be = buf[tiff] === 0x4d && buf[tiff + 1] === 0x4d;
      if (!le && !be) return 1;
      const u16 = (p: number) => (le ? buf[p]! | (buf[p + 1]! << 8) : (buf[p]! << 8) | buf[p + 1]!);
      const u32 = (p: number) =>
        le ? (buf[p]! | (buf[p + 1]! << 8) | (buf[p + 2]! << 16) | (buf[p + 3]! << 24)) >>> 0 : ((buf[p]! << 24) | (buf[p + 1]! << 16) | (buf[p + 2]! << 8) | buf[p + 3]!) >>> 0;
      if (u16(tiff + 2) !== 42) return 1;
      const ifd = tiff + u32(tiff + 4);
      if (ifd + 2 > segEnd) return 1;
      const count = u16(ifd);
      for (let i = 0; i < count; i++) {
        const entry = ifd + 2 + i * 12;
        if (entry + 12 > segEnd) break;
        if (u16(entry) === 0x0112) {
          const val = u16(entry + 8);
          return val >= 1 && val <= 8 ? val : 1;
        }
      }
      return 1;
    }
    offset = segEnd;
  }
  return 1;
}

/** 按 EXIF 方向（1–8）把 RGBA 像素旋正；方向为 1 时零拷贝直接返回 */
export function applyExifOrientation(img: RgbaImage, orientation: number): RgbaImage {
  if (orientation <= 1 || orientation > 8) return img;
  const { width: w, height: h, data: src } = img;
  const swap = orientation >= 5;
  const nw = swap ? h : w;
  const nh = swap ? w : h;
  const dst = new Uint8Array(nw * nh * 4);
  for (let sy = 0; sy < h; sy++) {
    for (let sx = 0; sx < w; sx++) {
      let dx = sx;
      let dy = sy;
      if (orientation === 2) {
        dx = w - 1 - sx;
      } else if (orientation === 3) {
        dx = w - 1 - sx;
        dy = h - 1 - sy;
      } else if (orientation === 4) {
        dy = h - 1 - sy;
      } else if (orientation === 5) {
        dx = sy;
        dy = sx;
      } else if (orientation === 6) {
        dx = h - 1 - sy;
        dy = sx;
      } else if (orientation === 7) {
        dx = h - 1 - sy;
        dy = w - 1 - sx;
      } else if (orientation === 8) {
        dx = sy;
        dy = w - 1 - sx;
      }
      const s = (sy * w + sx) * 4;
      const d = (dy * nw + dx) * 4;
      dst[d] = src[s]!;
      dst[d + 1] = src[s + 1]!;
      dst[d + 2] = src[s + 2]!;
      dst[d + 3] = src[s + 3]!;
    }
  }
  return { width: nw, height: nh, data: dst };
}

/** 解 JPEG（只认 JPEG：浏览器、小程序传上来的都压成 JPEG）；自动按 EXIF 方向旋正，限制像素与内存，防止拿超大图撑爆进程 */
export function decodeJpeg(buf: Uint8Array): RgbaImage {
  if (!(buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff)) throw Object.assign(new Error('不是 JPEG'), { kind: 'unsupported' });
  const orientation = readJpegOrientation(buf);
  const img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: 16, maxMemoryUsageInMB: 160 });
  return applyExifOrientation({ width: img.width, height: img.height, data: img.data }, orientation);
}

/** 转正以后重新存 JPEG 的质量 */
const UPRIGHT_QUALITY = 90;

/**
 * 要认哪几个方向：竖着的画面只认原样；横着的（宽大于高）在 auto 时原样、顺时针 90°、逆时针 90° 都认，分数最高的算正的。
 * 手机竖着拿，小程序拍的照片应该是竖的；横着的多半是方向标记在压缩时丢了（或已经转正却还带着标记），见 docs/FACE_V2.md 第 10.7 节。
 * 不能只在「找不到脸」时才转：横着的脸偶尔会被认成一张分数不低的假正脸
 */
export function turnCandidates(img: { width: number; height: number }, turn: WorkerRequest['turn']): (FaceTurn | null)[] {
  if (!turn || img.width <= img.height) return [null];
  return turn === 'auto' ? [null, 6, 8] : [turn];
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
    const stored = decodeJpeg(req.image);
    let best: { img: RgbaImage; turned: FaceTurn | null; found: DetectedFace[] } | null = null;
    for (const turned of turnCandidates(stored, req.turn)) {
      const turnedImg = turned ? applyExifOrientation(stored, turned) : stored;
      const input = detInput(turnedImg);
      const out = await det.run({ [det.inputNames[0]!]: new ort.Tensor('float32', input.tensor, [1, 3, DET_SIZE, DET_SIZE]) });
      // 找到的脸按分数从高到低排；一样高的留先认的（原样优先）
      const found = decodeDetections(out as never, input.scale);
      if (!best || (found[0]?.score ?? 0) > (best.found[0]?.score ?? 0)) best = { img: turnedImg, turned, found };
    }
    const { img, turned, found } = best!;
    // 主脸 = 最大的那张（离镜头最近的人），排第一；饭堂门口排队时后面的人也会被找到（docs/FACE_V2.md 第 11.2 节）
    const faces = mainFaceFirst(found);
    const result: FaceMeasure = { width: img.width, height: img.height, faces, main: null };
    if (turned) {
      result.turned = turned;
      result.upright = new Uint8Array(jpeg.encode({ width: img.width, height: img.height, data: img.data as Uint8Array }, UPRIGHT_QUALITY).data);
    }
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
