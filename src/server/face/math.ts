// 人脸 2.0（docs/FACE_V2.md 第 3、4 节）：不依赖模型的纯计算——检测结果解码、对齐、质量、姿态、相似度、动作活体的判断。
// 模型只在子进程里跑（worker.ts）；这里的函数主进程与子进程都用，用例直接测（tests/face-math.test.ts）。
//
// 坐标约定：图片不镜像（摄像头原样的画面，像对面的人看你）。YuNet 的 5 个关键点按图上的位置排：
//   0 图上偏左的眼睛（本人的右眼）、1 图上偏右的眼睛（本人的左眼）、2 鼻尖、3 图上偏左的嘴角、4 图上偏右的嘴角。

import type { LivenessAction } from '@shared/oa-face';

export interface Point {
  x: number;
  y: number;
}
export interface DetectedFace {
  /** 框：左上角与宽高（原图像素） */
  box: { x: number; y: number; w: number; h: number };
  score: number;
  landmarks: Point[];
}

/** RGBA 像素（jpeg-js 解出来的样子） */
export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array | Buffer;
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

export function iou(a: DetectedFace['box'], b: DetectedFace['box']): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** SFace 对齐的标准 5 点（112×112，与 OpenCV FaceRecognizerSF 的 alignCrop 相同） */
const ALIGN_DST: Point[] = [
  { x: 38.2946, y: 51.6963 },
  { x: 73.5318, y: 51.5014 },
  { x: 56.0252, y: 71.7366 },
  { x: 41.5493, y: 92.3655 },
  { x: 70.7299, y: 92.2041 },
];
export const REC_SIZE = 112;

/** 最小二乘的相似变换（旋转 + 等比缩放 + 平移，不含镜像）：src → dst，返回 [a, -b, tx; b, a, ty] 的 a、b、tx、ty */
export function similarityTransform(src: Point[], dst: Point[]): { a: number; b: number; tx: number; ty: number } {
  const n = src.length;
  const ms = { x: 0, y: 0 };
  const md = { x: 0, y: 0 };
  for (let i = 0; i < n; i++) {
    ms.x += src[i]!.x / n;
    ms.y += src[i]!.y / n;
    md.x += dst[i]!.x / n;
    md.y += dst[i]!.y / n;
  }
  let numA = 0;
  let numB = 0;
  let den = 0;
  for (let i = 0; i < n; i++) {
    const sx = src[i]!.x - ms.x;
    const sy = src[i]!.y - ms.y;
    const dx = dst[i]!.x - md.x;
    const dy = dst[i]!.y - md.y;
    numA += sx * dx + sy * dy;
    numB += sx * dy - sy * dx;
    den += sx * sx + sy * sy;
  }
  const a = den > 0 ? numA / den : 1;
  const b = den > 0 ? numB / den : 0;
  return { a, b, tx: md.x - (a * ms.x - b * ms.y), ty: md.y - (b * ms.x + a * ms.y) };
}

/**
 * 按 5 个关键点把脸摆正、裁成 112×112（双线性），返回 RGB 三个平面（SFace 的输入：NCHW、RGB、0–255）与灰度（算清晰度、亮度）
 */
export function alignFace(img: RgbaImage, landmarks: Point[]): { tensor: Float32Array; gray: Float32Array } {
  const { a, b, tx, ty } = similarityTransform(landmarks, ALIGN_DST);
  // 逆变换：dst → src
  const det = a * a + b * b || 1;
  const ia = a / det;
  const ib = -b / det;
  const plane = REC_SIZE * REC_SIZE;
  const tensor = new Float32Array(3 * plane);
  const gray = new Float32Array(plane);
  for (let y = 0; y < REC_SIZE; y++) {
    for (let x = 0; x < REC_SIZE; x++) {
      const dx = x - tx;
      const dy = y - ty;
      const sx = ia * dx - ib * dy;
      const sy = ib * dx + ia * dy;
      const rgb = sample(img, sx, sy);
      const d = y * REC_SIZE + x;
      tensor[d] = rgb[0];
      tensor[plane + d] = rgb[1];
      tensor[2 * plane + d] = rgb[2];
      gray[d] = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
    }
  }
  return { tensor, gray };
}

function sample(img: RgbaImage, x: number, y: number): [number, number, number] {
  if (x < 0 || y < 0 || x > img.width - 1 || y > img.height - 1) return [0, 0, 0];
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(img.width - 1, x0 + 1);
  const y1 = Math.min(img.height - 1, y0 + 1);
  const fx = x - x0;
  const fy = y - y0;
  const out: [number, number, number] = [0, 0, 0];
  for (let c = 0; c < 3; c++) {
    const p00 = img.data[(y0 * img.width + x0) * 4 + c]!;
    const p10 = img.data[(y0 * img.width + x1) * 4 + c]!;
    const p01 = img.data[(y1 * img.width + x0) * 4 + c]!;
    const p11 = img.data[(y1 * img.width + x1) * 4 + c]!;
    out[c] = (p00 * (1 - fx) + p10 * fx) * (1 - fy) + (p01 * (1 - fx) + p11 * fx) * fy;
  }
  return out;
}

/** 清晰度：对齐后脸部灰度的拉普拉斯方差（越大越清楚） */
export function sharpness(gray: Float32Array, size = REC_SIZE): number {
  let sum = 0;
  let sum2 = 0;
  let n = 0;
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const v = gray[i - size]! + gray[i + size]! + gray[i - 1]! + gray[i + 1]! - 4 * gray[i]!;
      sum += v;
      sum2 += v * v;
      n++;
    }
  }
  const mean = sum / n;
  return sum2 / n - mean * mean;
}

/** 亮度：脸部灰度均值（0–255） */
export function brightness(gray: Float32Array): number {
  let s = 0;
  for (const v of gray) s += v;
  return s / gray.length;
}

/**
 * 姿态：鼻尖相对「两眼中点」的仿射坐标 (u, v)：鼻尖 = 眼中点 + u·(眼1 − 眼0) + v·(嘴中点 − 眼中点)。
 * 正脸 u≈0；本人向左转头（画面不镜像）u 变大、向右变小，转 20° 左右 |u|≈0.18。v 是上下（抬头低头），正脸约 0.5–0.6。
 * 关键：平面上的东西（照片、屏幕）怎么斜着拿，仿射坐标几乎不变；真人转头鼻子是凸出来的，u 才会明显变。动作活体就看它。
 */
export function poseOf(landmarks: Point[]): { u: number; v: number } {
  const [e0, e1, nose, m0, m1] = landmarks as [Point, Point, Point, Point, Point];
  const eye = { x: (e0.x + e1.x) / 2, y: (e0.y + e1.y) / 2 };
  const mouth = { x: (m0.x + m1.x) / 2, y: (m0.y + m1.y) / 2 };
  const ax = e1.x - e0.x;
  const ay = e1.y - e0.y;
  const bx = mouth.x - eye.x;
  const by = mouth.y - eye.y;
  const px = nose.x - eye.x;
  const py = nose.y - eye.y;
  const det = ax * by - ay * bx;
  if (Math.abs(det) < 1e-6) return { u: 0, v: 0.5 };
  return { u: (px * by - py * bx) / det, v: (ax * py - ay * px) / det };
}

/** 余弦相似度 */
export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na > 0 && nb > 0 ? dot / Math.sqrt(na * nb) : 0;
}

// ───────── 质量与姿态的门槛（docs/FACE_V2.md 第 3 节；试运行期间按真实数据再调） ─────────

export const QUALITY = {
  /** 脸框的宽至少多少像素，且至少占图片短边的多少 */
  minFacePx: 64,
  minFaceRatio: 0.15,
  /** 主脸的检测分数 */
  minScore: 0.8,
  /** 对齐后 112×112 的拉普拉斯方差 */
  minSharpness: 20,
  /** 脸部亮度 */
  minBrightness: 45,
  maxBrightness: 225,
  /** 正面：鼻尖横向偏离正中不超过（约 11°） */
  frontalMaxDu: 0.1,
  /** 稍向左 / 稍向右：偏离正中至少、至多（约 11°–40°） */
  turnMinDu: 0.1,
  turnMaxDu: 0.45,
  /** 三张录入照片两两的相似度至少（同一个人） */
  sameEnrollMin: 0.4,
} as const;

export type QualityIssue = 'no_face' | 'many_faces' | 'small' | 'low_score' | 'blurry' | 'dark' | 'bright' | 'pose';
export const QUALITY_ISSUE_LABELS: Record<QualityIssue, string> = {
  no_face: '没找到脸',
  many_faces: '画面里不止一张脸',
  small: '脸太小，靠近一点',
  low_score: '脸不清楚，请正对镜头',
  blurry: '照片糊了，拿稳再拍',
  dark: '太暗了，到亮一点的地方',
  bright: '太亮了，避开强光',
  pose: '角度不对',
};

/** 一张图上的检测与测量结果（子进程算好交回来） */
export interface FaceMeasure {
  width: number;
  height: number;
  faces: DetectedFace[];
  /** 主脸（分数最高）的测量；没有脸就没有 */
  main: { sharpness: number; brightness: number; pose: { u: number; v: number } } | null;
  /** 要了特征才有（128 维） */
  feature?: number[];
}

/** 质量问题（没有就是空数组）；pose：要的角度（front 正面、turn 稍侧，不管左右）；不传不看角度 */
export function qualityIssues(m: FaceMeasure, pose?: 'front' | 'turn'): QualityIssue[] {
  if (m.faces.length === 0 || !m.main) return ['no_face'];
  const issues: QualityIssue[] = [];
  if (m.faces.length > 1) issues.push('many_faces');
  const face = m.faces[0]!;
  if (face.box.w < QUALITY.minFacePx || face.box.w < QUALITY.minFaceRatio * Math.min(m.width, m.height)) issues.push('small');
  if (face.score < QUALITY.minScore) issues.push('low_score');
  if (m.main.sharpness < QUALITY.minSharpness) issues.push('blurry');
  if (m.main.brightness < QUALITY.minBrightness) issues.push('dark');
  if (m.main.brightness > QUALITY.maxBrightness) issues.push('bright');
  if (pose) {
    const du = Math.abs(m.main.pose.u);
    if (pose === 'front' ? du > QUALITY.frontalMaxDu : du < QUALITY.turnMinDu || du > QUALITY.turnMaxDu) issues.push('pose');
  }
  return issues;
}

// ───────── 动作活体（第 4 节） ─────────

export type { LivenessAction };
export const LIVENESS = {
  /** 转头时鼻尖横向坐标至少要变多少（约 13°；平面照片怎么斜拿都几乎不变） */
  minTurnDu: 0.12,
  /** 开头、结尾两帧正脸与本人录入的特征都要过比对门槛；两帧之间也要像同一个人 */
  sameSessionMin: 0.45,
  /** 相邻两帧脸框中心移动不超过框宽的多少（中途换成别的照片） */
  maxJump: 0.6,
} as const;

/** 随机出 2–3 个动作，相邻不重复（左右交替），开头随机 */
export function randomActions(rand: () => number = Math.random): LivenessAction[] {
  const first: LivenessAction = rand() < 0.5 ? 'left' : 'right';
  const n = rand() < 0.5 ? 2 : 3;
  const out: LivenessAction[] = [first];
  while (out.length < n) out.push(out[out.length - 1] === 'left' ? 'right' : 'left');
  return out;
}

/** 一帧：属于哪一步（start 开头正脸、某个动作、end 结尾正脸）与测量结果 */
export interface LivenessFrame {
  step: 'start' | 'end' | number;
  measure: FaceMeasure;
}

export type LivenessFailure = 'frames' | 'face' | 'jump' | 'action' | 'identity';
export const LIVENESS_FAILURE_LABELS: Record<LivenessFailure, string> = {
  frames: '画面不全',
  face: '有的画面里没找到脸或不止一张脸',
  jump: '画面里的人换了',
  action: '没看到要求的转头动作',
  identity: '前后不像同一个人',
};

/**
 * 判断动作活体（不看是不是本人，那一步在外面拿开头 / 结尾两帧的特征比）：
 *   · 每帧恰好一张脸；相邻帧的脸框中心不能跳太远；
 *   · 每个动作的几帧里，鼻尖横向坐标相对开头正脸的变化取最大的那一帧，方向对、幅度够；
 *   · 开头、结尾两帧的特征要像同一个人。
 */
export function judgeLiveness(actions: LivenessAction[], frames: LivenessFrame[]): { ok: boolean; failure?: LivenessFailure; turns: number[] } {
  const start = frames.find((f) => f.step === 'start');
  const end = frames.find((f) => f.step === 'end');
  if (!start || !end || actions.some((_, i) => !frames.some((f) => f.step === i))) return { ok: false, failure: 'frames', turns: [] };
  if (frames.some((f) => f.measure.faces.length !== 1 || !f.measure.main)) return { ok: false, failure: 'face', turns: [] };
  for (let i = 1; i < frames.length; i++) {
    const p = frames[i - 1]!.measure.faces[0]!.box;
    const q = frames[i]!.measure.faces[0]!.box;
    const jump = Math.hypot(p.x + p.w / 2 - (q.x + q.w / 2), p.y + p.h / 2 - (q.y + q.h / 2));
    if (jump > LIVENESS.maxJump * Math.max(p.w, q.w)) return { ok: false, failure: 'jump', turns: [] };
  }
  const base = start.measure.main!.pose.u;
  const turns = actions.map((action, i) => {
    const sign = action === 'left' ? 1 : -1;
    return Math.max(...frames.filter((f) => f.step === i).map((f) => sign * (f.measure.main!.pose.u - base)));
  });
  if (turns.some((t) => t < LIVENESS.minTurnDu)) return { ok: false, failure: 'action', turns };
  if (start.measure.feature && end.measure.feature && cosine(start.measure.feature, end.measure.feature) < LIVENESS.sameSessionMin) {
    return { ok: false, failure: 'identity', turns };
  }
  return { ok: true, turns };
}
