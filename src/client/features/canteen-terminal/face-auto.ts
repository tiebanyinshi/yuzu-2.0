// 自动刷脸什么时候抓帧（8.4.x，docs/FACE_V2.md 第 11.2 节）：纯计算，用例直接测（tests/canteen-face-auto.test.ts）。
// 终端每隔一小会儿在浏览器里找一次脸，把结果一步一步喂进来（autoStep）：
//   · 有人站到跟前（脸够大）、站定了 → 抓帧（fire），一个人只抓一次；
//   · 认出来了、或者没认出来又试过了 → 不再抓，等他走开（没有够大的脸一阵子）或换了下一个人（脸一下子挪了位置）；
//   · 跟前并排两张差不多大的脸 → 不抓，提示一个一个来；后面排队的小脸不算。
// 是不是本人、记不记都由门店系统判，这里只管「什么时候抓」。

import { CANTEEN_FACE, CANTEEN_FACE_AUTO } from '@shared/canteen-terminal';
import { frontFaces, type FaceBox } from '@shared/face-detect';

/** 一次找脸的结果（画面的宽高与找到的脸） */
export interface AutoFrame {
  width: number;
  height: number;
  faces: { box: FaceBox }[];
}

/** 这一刻该提示什么：none 没人、far 太远、many 不止一个人、hold 站定中、busy 正在认、done 这个人出过结果了（等他走开） */
export type AutoHint = 'none' | 'far' | 'many' | 'hold' | 'busy' | 'done';

/** 交上去以后的结果：recognized 认出来了（记上或已打过）、miss 没认出来、error 出错（连不上、忙不过来） */
export type AutoOutcome = 'recognized' | 'miss' | 'error';

export interface AutoState {
  /** 跟前这个人：换了人就换一个编号（交上去的结果只算给当时那个人） */
  subject: {
    id: number;
    box: FaceBox;
    /** 从什么时候起没怎么动 */
    steadySince: number;
    /** 抓过几次 */
    tries: number;
    /** 最早什么时候可以再抓；null = 不再抓，等他走开 */
    nextAt: number | null;
    /** 抓了、结果还没回来 */
    waiting: boolean;
  } | null;
  /** 最近一次看到够大的脸 */
  lastSeenAt: number;
  seq: number;
}

export const autoStart = (): AutoState => ({ subject: null, lastSeenAt: 0, seq: 0 });

const center = (b: FaceBox) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * 喂进一次找脸的结果。canFire：现在能不能交（上一笔还在认、不在开饭时间、出错后歇着时为 false）。
 * 返回新状态、提示，以及要不要抓帧（fire 为这个人的编号，之后把结果交给 autoResult）
 */
export function autoStep(prev: AutoState, frame: AutoFrame, now: number, canFire = true): { state: AutoState; hint: AutoHint; fire: number | null } {
  const rule = CANTEEN_FACE_AUTO;
  const front = frontFaces(frame.faces, CANTEEN_FACE.sideFaceRatio);
  const main = front[0];
  // 已经在跟前的人稍微退一点不算走开（门槛放宽两成），免得在边上来回跳
  const near = !!main && main.box.w >= rule.minFaceRatio * (prev.subject ? 0.8 : 1) * frame.width;
  if (!main || !near) {
    // 没有够大的脸：走开一阵子才算走了（找脸偶尔漏一帧不算）
    const gone = !prev.subject || now - prev.lastSeenAt >= rule.leaveMs;
    const state: AutoState = gone ? { ...prev, subject: null } : prev;
    return { state, hint: main ? 'far' : state.subject ? hintOf(state.subject) : 'none', fire: null };
  }

  let subject = prev.subject;
  let seq = prev.seq;
  const c = center(main.box);
  if (subject) {
    const p = center(subject.box);
    const moved = Math.hypot(c.x - p.x, c.y - p.y) / Math.max(main.box.w, subject.box.w);
    if (moved > rule.switchMove) subject = null;
    else subject = { ...subject, box: main.box, steadySince: moved > rule.steadyMove ? now : subject.steadySince };
  }
  if (!subject) subject = { id: ++seq, box: main.box, steadySince: now, tries: 0, nextAt: now, waiting: false };

  if (front.length > 1) {
    // 跟前不止一个人：不抓，站定的计时重来
    return { state: { subject: { ...subject, steadySince: now }, lastSeenAt: now, seq }, hint: subject.waiting ? 'busy' : 'many', fire: null };
  }
  const ready = canFire && !subject.waiting && subject.nextAt !== null && now >= subject.nextAt && now - subject.steadySince >= rule.steadyMs;
  if (ready) subject = { ...subject, waiting: true, tries: subject.tries + 1 };
  return { state: { subject, lastSeenAt: now, seq }, hint: hintOf(subject), fire: ready ? subject.id : null };
}

function hintOf(s: NonNullable<AutoState['subject']>): AutoHint {
  return s.waiting ? 'busy' : s.nextAt === null ? 'done' : 'hold';
}

/** 抓的那一次有结果了：认出来、出错都不再抓（等他走开）；没认出来的再试 retries 次 */
export function autoResult(prev: AutoState, subjectId: number, outcome: AutoOutcome, now: number): AutoState {
  const s = prev.subject;
  if (!s || s.id !== subjectId) return prev;
  const again = outcome === 'miss' && s.tries <= CANTEEN_FACE_AUTO.retries;
  // 再试之前要重新站定（steadySince 从现在算）：免得人已经转身走了还抓
  return { ...prev, subject: { ...s, waiting: false, steadySince: now, nextAt: again ? now + CANTEEN_FACE_AUTO.retryMs : null } };
}

/** 跟前这个人不再自动认（手动刷过了），等他走开 */
export function autoSettle(prev: AutoState): AutoState {
  return prev.subject ? { ...prev, subject: { ...prev.subject, waiting: false, nextAt: null } } : prev;
}
