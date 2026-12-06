// 找脸（YuNet）的输入排版与结果解码：前后端共用的纯计算（8.4.x 从 src/server/face/math.ts 搬来）。
//   · 服务端的人脸模型进程（src/server/face/worker.ts）用它判每一帧；
//   · 饭堂门口终端的浏览器里也跑同一个找脸模型（docs/FACE_V2.md 第 11.2 节）：有人站到摄像头前就自动抓帧，不用点「刷脸」。
//     浏览器里只管「什么时候抓」，是不是本人照旧由服务端判。
//
// 坐标约定：图片不镜像（摄像头原样的画面，像对面的人看你）。YuNet 的 5 个关键点按图上的位置排：
//   0 图上偏左的眼睛（本人的右眼）、1 图上偏右的眼睛（本人的左眼）、2 鼻尖、3 图上偏左的嘴角、4 图上偏右的嘴角。

export interface Point {
  x: number;
  y: number;
}
export interface FaceBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface DetectedFace {
  /** 框：左上角与宽高（原图像素） */
  box: FaceBox;
  score: number;
  landmarks: Point[];
}

/** RGBA 像素（jpeg-js 解出来的样子；浏览器里是 canvas 的 ImageData） */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array | Uint8ClampedArray;
}

/** YuNet 的输入边长（2023mar 的模型固定 640×640） */
export const DET_SIZE = 640;
/** 当成「有一张脸」的分数 */
export const DET_FACE_SCORE = 0.7;
const DET_NMS_IOU = 0.3;
const STRIDES = [8, 16, 32] as const;

/**
 * 把图片缩放进 640×640（保持比例、左上对齐、其余补 0），排成 YuNet 要的 NCHW、BGR、0–255。
 * 返回缩放比例（原图坐标 = 输入坐标 / scale）
 */
export function detInput(img: RgbaImage): { tensor: Float32Array; scale: number } {
  const scale = Math.min(DET_SIZE / img.width, DET_SIZE / img.height);
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const plane = DET_SIZE * DET_SIZE;
  const out = new Float32Array(3 * plane);
  for (let y = 0; y < h; y++) {
    const sy = Math.min(img.height - 1, Math.floor((y + 0.5) / scale));
    for (let x = 0; x < w; x++) {
      const sx = Math.min(img.width - 1, Math.floor((x + 0.5) / scale));
      const s = (sy * img.width + sx) * 4;
      const d = y * DET_SIZE + x;
      out[d] = img.data[s + 2]!; // B
      out[plane + d] = img.data[s + 1]!; // G
      out[2 * plane + d] = img.data[s]!; // R
    }
  }
  return { tensor: out, scale };
}

export type DetOutputs = Record<string, { data: Float32Array | ArrayLike<number> }>;

/** 解码 YuNet 的 12 个输出（cls/obj/bbox/kps × 三个步长），做非极大值抑制，坐标换回原图 */
export function decodeDetections(out: DetOutputs, scale: number, minScore = DET_FACE_SCORE): DetectedFace[] {
  const faces: DetectedFace[] = [];
  for (const stride of STRIDES) {
    const cols = DET_SIZE / stride;
    const rows = DET_SIZE / stride;
    const cls = out[`cls_${stride}`]!.data;
    const obj = out[`obj_${stride}`]!.data;
    const bbox = out[`bbox_${stride}`]!.data;
    const kps = out[`kps_${stride}`]!.data;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const i = r * cols + c;
        const score = Math.sqrt(clamp01(cls[i]!) * clamp01(obj[i]!));
        if (score < minScore) continue;
        const cx = (c + bbox[i * 4]!) * stride;
        const cy = (r + bbox[i * 4 + 1]!) * stride;
        const w = Math.exp(bbox[i * 4 + 2]!) * stride;
        const h = Math.exp(bbox[i * 4 + 3]!) * stride;
        const landmarks: Point[] = [];
        for (let n = 0; n < 5; n++) landmarks.push({ x: ((kps[i * 10 + 2 * n]! + c) * stride) / scale, y: ((kps[i * 10 + 2 * n + 1]! + r) * stride) / scale });
        faces.push({ box: { x: (cx - w / 2) / scale, y: (cy - h / 2) / scale, w: w / scale, h: h / scale }, score, landmarks });
      }
    }
  }
  faces.sort((a, b) => b.score - a.score);
  const kept: DetectedFace[] = [];
  for (const f of faces) if (kept.every((k) => iou(k.box, f.box) <= DET_NMS_IOU)) kept.push(f);
  return kept;
}

function clamp01(v: number) {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

export function iou(a: FaceBox, b: FaceBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * 主脸排第一：最大的那张（离镜头最近的人），其余照原来的顺序。只有一张脸时不变。
 * 模型进程按它定「主脸」（量质量、算特征的那张）；录入、打卡本来就要求恰好一张脸，不受影响。
 */
export function mainFaceFirst<T extends { box: FaceBox }>(faces: T[]): T[] {
  if (faces.length < 2) return faces;
  let main = 0;
  for (let i = 1; i < faces.length; i++) if (faces[i]!.box.w * faces[i]!.box.h > faces[main]!.box.w * faces[main]!.box.h) main = i;
  return main === 0 ? faces : [faces[main]!, ...faces.slice(0, main), ...faces.slice(main + 1)];
}

/**
 * 站在跟前的脸：主脸（最大的）与跟它差不多大的；宽不到主脸 ratio 倍的当成后面排队、路过的人，不算。
 * 返回的第一张是主脸；长度大于 1 说明跟前不止一个人
 */
export function frontFaces<T extends { box: FaceBox }>(faces: T[], ratio: number): T[] {
  const sorted = mainFaceFirst(faces);
  const main = sorted[0];
  return main ? sorted.filter((f, i) => i === 0 || f.box.w >= main.box.w * ratio) : sorted;
}
