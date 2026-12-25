// 人脸 2.0（docs/FACE_V2.md 第 3、4 节）：不依赖模型的纯计算——检测结果解码、对齐、质量、姿态、相似度、动作活体的判断。
// 模型只在子进程里跑（worker.ts）；这里的函数主进程与子进程都用，用例直接测（tests/face-math.test.ts）。
//
// 找脸（YuNet）的输入排版与结果解码前后端共用，在 src/shared/face-detect.ts（饭堂门口终端的浏览器里也跑找脸，8.4.x）。

import type { LivenessAction } from '@shared/oa-face';
import { frontFaces, type DetectedFace, type Point, type RgbaImage } from '@shared/face-detect';

export type { Point } from '@shared/face-detect';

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
  minFaceRatio: 0.14,
  /** 主脸的检测分数（正脸 / 侧脸：转头侧脸 YuNet 分数略低，单独给 0.72 免得误杀） */
  minScore: 0.8,
  minTurnScore: 0.72,
  /** 对齐后 112×112 的拉普拉斯方差（兼容安卓前置美颜与压缩，明显虚焦仍拦下） */
  minSharpness: 14,
  /** 脸部亮度（兼容门店偏暖偏暗灯光与顶光） */
  minBrightness: 38,
  maxBrightness: 232,
  /** 正面：鼻尖横向偏离正中不超过（约 16°，手持自拍自然偏差内不误杀） */
  frontalMaxDu: 0.15,
  /** 稍向左 / 稍向右：偏离正中至少、至多（约 11°–40°）；挑帧优先靠拢 turnIdealDu（约 22°） */
  turnMinDu: 0.1,
  turnIdealDu: 0.22,
  turnMaxDu: 0.45,
  /** 三张录入照片两两的相似度至少（同一个人；SFace 推荐比对门槛 0.363，左右侧脸间允许到 0.35） */
  sameEnrollMin: 0.35,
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

/** 横着存的画面要按哪个 EXIF 方向转才正：6 顺时针 90°、8 逆时针 90° */
export type FaceTurn = 6 | 8;

/** 一张图上的检测与测量结果（子进程算好交回来）；宽高、框、姿态都按转正以后的画面 */
export interface FaceMeasure {
  width: number;
  height: number;
  /** 画面是横着存的、按这个方向转正以后才量的（docs/FACE_V2.md 第 10.7 节）；没转就没有 */
  turned?: FaceTurn;
  /** 转正以后重新存的 JPEG（只有转了才有）：要留给人事看、提交时再量的用这一份 */
  upright?: Uint8Array;
  faces: DetectedFace[];
  /** 主脸（最大的那张，排在 faces 第一个；只有一张时就是它）的测量；没有脸就没有 */
  main: { sharpness: number; brightness: number; pose: { u: number; v: number } } | null;
  /** 要了特征才有（128 维） */
  feature?: number[];
}

export interface QualityOptions {
  /** 过滤远景小脸（宽不到主脸该比例的当背后路人，不算多人；默认不过滤） */
  frontFaceRatio?: number;
}

/** 质量问题（没有就是空数组）；pose：要的角度（front 正面、turn 稍侧，不管左右）；不传不看角度 */
export function qualityIssues(m: FaceMeasure, pose?: 'front' | 'turn', opts: QualityOptions = {}): QualityIssue[] {
  const faces = opts.frontFaceRatio ? frontFaces(m.faces, opts.frontFaceRatio) : m.faces;
  if (faces.length === 0 || !m.main) return ['no_face'];
  const issues: QualityIssue[] = [];
  if (faces.length > 1) issues.push('many_faces');
  const face = faces[0]!;
  if (face.box.w < QUALITY.minFacePx || face.box.w < QUALITY.minFaceRatio * Math.min(m.width, m.height)) issues.push('small');
  const minScore = pose === 'turn' ? QUALITY.minTurnScore : QUALITY.minScore;
  if (face.score < minScore) issues.push('low_score');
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
  /** 开头、结尾两帧正脸之间也要像同一个人（高于 SFace 推荐门槛 0.363，避免轻微角度/光线差误杀） */
  sameSessionMin: 0.38,
  /** 相邻两帧脸框中心移动不超过框宽的多少（兼容手持转头时的自然位移，换人仍会超出） */
  maxJump: 0.9,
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
export type LivenessFailureReason = 'no_face' | 'many_faces' | 'action_no_face' | 'action_small' | 'action_reversed';
export const LIVENESS_FAILURE_LABELS: Record<LivenessFailure, string> = {
  frames: '画面不全',
  face: '有的画面里没找到脸或不止一张脸',
  jump: '画面里的人换了',
  action: '没看到要求的转头动作',
  identity: '前后不像同一个人',
};

export interface LivenessOptions {
  /** 允许整体水平镜像（部分安卓机型忽略 selfieMirror=false 时，两步均朝反方向清晰转出立体位移，仍判定为真人并标 mirrored） */
  allowMirror?: boolean;
  /** 过滤远景背景路人（脸宽不到主脸该比例的不算多人） */
  frontFaceRatio?: number;
  /** 允许同一动作的多帧中局部丢脸（例如转到最大角度那一帧漏检），只要该动作至少有 1 帧清晰检出主脸且转头达标即可 */
  allowPartialActionDrop?: boolean;
}

export interface LivenessVerdict {
  ok: boolean;
  failure?: LivenessFailure;
  /** 更细的失败原因，便于前端给员工明确的操作建议 */
  reason?: LivenessFailureReason;
  turns: number[];
  /** 是否因整体水平镜像而按反向动作通过 */
  mirrored?: boolean;
}

/**
 * 判断动作活体（不看是不是本人，那一步在外面拿开头 / 结尾两帧的特征比）：
 *   · 开头、结尾帧恰好一张主脸（可选过滤远景小脸）；相邻有效帧的脸框中心不能跳太远；
 *   · 每个动作的几帧里，鼻尖横向坐标相对开头正脸的变化取最大的那一帧，方向对、幅度够（开启 allowMirror 时接受整体双侧镜像转头）；
 *   · 开头、结尾两帧的特征要像同一个人。
 */
export function judgeLiveness(actions: LivenessAction[], frames: LivenessFrame[], opts: LivenessOptions = {}): LivenessVerdict {
  const facesOf = (m: FaceMeasure) => (opts.frontFaceRatio ? frontFaces(m.faces, opts.frontFaceRatio) : m.faces);
  const starts = frames.filter((f) => f.step === 'start');
  const ends = frames.filter((f) => f.step === 'end');
  if (!starts.length || !ends.length || actions.some((_, i) => !frames.some((f) => f.step === i))) return { ok: false, failure: 'frames', turns: [] };

  // 先检查多人（近景并排站两人无论哪一帧都不能过）
  if (frames.some((f) => facesOf(f.measure).length > 1)) return { ok: false, failure: 'face', reason: 'many_faces', turns: [] };

  const validStarts = starts.filter((f) => facesOf(f.measure).length === 1 && !!f.measure.main);
  const validEnds = ends.filter((f) => facesOf(f.measure).length === 1 && !!f.measure.main);
  const start = opts.allowPartialActionDrop ? validStarts[0] : starts.length === validStarts.length ? starts[0] : undefined;
  const end = opts.allowPartialActionDrop ? validEnds[validEnds.length - 1] : ends.length === validEnds.length ? ends[0] : undefined;
  if (!start || !end) return { ok: false, failure: 'face', reason: 'no_face', turns: [] };

  const actionFrames: LivenessFrame[][] = [];
  for (let i = 0; i < actions.length; i++) {
    const stepFrames = frames.filter((f) => f.step === i);
    const valid = stepFrames.filter((f) => facesOf(f.measure).length === 1 && !!f.measure.main);
    if (!opts.allowPartialActionDrop && valid.length !== stepFrames.length) {
      return { ok: false, failure: 'face', reason: 'no_face', turns: [] };
    }
    if (valid.length === 0) return { ok: false, failure: 'face', reason: 'action_no_face', turns: [] };
    actionFrames.push(valid);
  }

  const validSequence = frames.filter((f) => facesOf(f.measure).length === 1 && !!f.measure.main);
  for (let i = 1; i < validSequence.length; i++) {
    const p = facesOf(validSequence[i - 1]!.measure)[0]!.box;
    const q = facesOf(validSequence[i]!.measure)[0]!.box;
    const jump = Math.hypot(p.x + p.w / 2 - (q.x + q.w / 2), p.y + p.h / 2 - (q.y + q.h / 2));
    if (jump > LIVENESS.maxJump * Math.max(p.w, q.w)) return { ok: false, failure: 'jump', turns: [] };
  }

  const base = start.measure.main!.pose.u;
  const evalTurns = (flip: number) =>
    actions.map((action, i) => {
      const sign = (action === 'left' ? 1 : -1) * flip;
      return Math.max(...actionFrames[i]!.map((f) => sign * (f.measure.main!.pose.u - base)));
    });

  const normalTurns = evalTurns(1);
  let turns = normalTurns;
  let mirrored = false;
  if (normalTurns.some((t) => t < LIVENESS.minTurnDu)) {
    const mirroredTurns = evalTurns(-1);
    const mirroredOk = actions.length > 0 && mirroredTurns.every((t) => t >= LIVENESS.minTurnDu);
    if (opts.allowMirror && mirroredOk) {
      turns = mirroredTurns;
      mirrored = true;
    } else {
      return { ok: false, failure: 'action', reason: mirroredOk ? 'action_reversed' : 'action_small', turns: normalTurns };
    }
  }
  if (start.measure.feature && end.measure.feature && cosine(start.measure.feature, end.measure.feature) < LIVENESS.sameSessionMin) {
    return { ok: false, failure: 'identity', turns, mirrored };
  }
  return { ok: true, turns, mirrored };
}
