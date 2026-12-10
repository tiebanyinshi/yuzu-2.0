// 自动刷脸什么时候抓帧（8.4.x，docs/FACE_V2.md 第 11.2 节）：纯计算，用例直接测（tests/canteen-face-auto.test.ts）。
// 终端每隔一小会儿在浏览器里找一次脸，把结果一步一步喂进来（autoStep）：
//   · 有人站到跟前（脸够大）、站定了（不挪、脸也不再变大）→ 抓帧（fire），一个人只抓一次；
//     等站定的时候页面先拍好第一帧（primeKey），站定了只再拍一帧就交（第 11.6 节，店主 2026-12-10「人需要站在前面等5秒钟」）；
//   · 认出来了、或者没认出来又试过了 → 不再抓，等他走开（没有够大的脸一阵子）或换了下一个人；
//   · 换没换人（sameSubject）：排队时下一位常常沿同一个位置顶上来，画面里一直有脸、中心也没怎么挪。所以除了看中心挪没挪，
//     还看脸的大小有没有一下子变、出过结果以后有没有「先小后大」（后面的人往前走）；再加一条保底：出过结果的人还在跟前，
//     隔 rearmMs 悄悄再认一次。宁可多认：同一个人再认只回「已打过」、不播报；漏认下一位则他怎么站都没反应；
//   · 跟前并排两张差不多大的脸 → 不抓，提示一个一个来（站了一会儿还是两个人，念一次「请一个一个来」）；后面排队的小脸不算。
//   · 不在开饭时间（店主 2026-12-07 FV26）：照样找脸、不抓帧；有人站到跟前站定了，念一次「现在不是开饭时间」。
// 是不是本人、记不记都由门店系统判，这里只管「什么时候抓」。

import { CANTEEN_FACE, CANTEEN_FACE_AUTO } from '@shared/canteen-terminal';
import { frontFaces, type FaceBox } from '@shared/face-detect';

/** 一次找脸的结果（画面的宽高与找到的脸） */
export interface AutoFrame {
  width: number;
  height: number;
  faces: { box: FaceBox }[];
}

/** 这一刻要念的一句（每个人每样最多一次）：closed 不在开饭时间、many 不止一个人 */
export type AutoSay = 'closed' | 'many';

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
    /** 什么时候出的结果（不再抓了）；还没出过为 null。从这时起隔 rearmMs 再认一次 */
    settledAt: number | null;
    /** 出过结果以后见过的最小脸宽：后面的人顶上来时，脸会先变小再变大 */
    minW: number;
    /** 从什么时候起在跟前（不管动没动） */
    seenSince: number;
    /** 已经念过的（每个人每样一次） */
    said: { closed: boolean; many: boolean };
  } | null;
  /** 最近一次看到够大的脸 */
  lastSeenAt: number;
  seq: number;
}

export const autoStart = (): AutoState => ({ subject: null, lastSeenAt: 0, seq: 0 });

const center = (b: FaceBox) => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });

/**
 * 喂进一次找脸的结果。canFire：现在能不能交（上一笔还在认、出错后歇着时为 false）；open：是不是开饭时间（不是的话不抓，只念一次）。
 * 返回新状态、提示、要不要抓帧（fire 为这个人的编号，之后把结果交给 autoResult），以及要念的一句（say）
 */
export function autoStep(prev: AutoState, frame: AutoFrame, now: number, canFire = true, open = true): { state: AutoState; hint: AutoHint; fire: number | null; say: AutoSay | null } {
  const rule = CANTEEN_FACE_AUTO;
  const front = frontFaces(frame.faces, CANTEEN_FACE.sideFaceRatio);
  const main = front[0];
  const nearW = rule.minFaceRatio * frame.width;
  // 已经在跟前的人稍微退一点不算走开（门槛放宽两成），免得在边上来回跳
  if (!main || main.box.w < nearW * (prev.subject ? 0.8 : 1)) {
    // 没有够大的脸：走开一阵子才算走了（找脸偶尔漏一帧不算）
    const gone = !prev.subject || now - prev.lastSeenAt >= rule.leaveMs;
    const state: AutoState = gone ? { ...prev, subject: null } : prev;
    return { state, hint: main ? 'far' : state.subject ? hintOf(state.subject) : 'none', fire: null, say: null };
  }

  let subject = prev.subject;
  let seq = prev.seq;
  if (subject) {
    // 站定：中心没怎么挪，脸也没怎么变大变小（还在往前走的人中心不动、脸一直变大，那时拍的帧常常是糊的）
    const still = movedOf(subject.box, main.box) <= rule.steadyMove && Math.abs(main.box.w / subject.box.w - 1) <= rule.steadyGrow;
    if (!sameSubject(subject, main.box)) subject = null;
    else subject = { ...subject, box: main.box, steadySince: still ? subject.steadySince : now, minW: Math.min(subject.minW, main.box.w) };
  }
  if (!subject) {
    // 换了人、但新来的还不够近（放宽的门槛只给原来那位）：上一位算走了，新来的等他走近
    if (main.box.w < nearW) return { state: { ...prev, subject: null }, hint: 'far', fire: null, say: null };
    subject = {
      id: ++seq,
      box: main.box,
      steadySince: now,
      tries: 0,
      nextAt: now,
      waiting: false,
      settledAt: null,
      minW: main.box.w,
      seenSince: now,
      said: { closed: false, many: false },
    };
  }
  // 保底：出过结果的人还在跟前，隔一阵再认一次（换了人没看出来时，下一位不会一直没反应）
  if (subject.nextAt === null && !subject.waiting && subject.settledAt !== null && now - subject.settledAt >= rule.rearmMs) subject = { ...subject, nextAt: now, settledAt: null };

  if (front.length > 1) {
    // 跟前不止一个人：不抓，站定的计时重来；在跟前站了一会儿还是两个人（不是路过的）念一次：开饭时间里「请一个一个来」，不在开饭时间「现在不是开饭时间」
    const kind: AutoSay = open ? 'many' : 'closed';
    const say = !subject.waiting && !subject.said[kind] && now - subject.seenSince >= rule.steadyMs ? kind : null;
    const said = say ? { ...subject.said, [kind]: true } : subject.said;
    return { state: { subject: { ...subject, steadySince: now, said }, lastSeenAt: now, seq }, hint: subject.waiting ? 'busy' : 'many', fire: null, say };
  }
  if (!open) {
    // 不在开饭时间：不抓；站定了念一次「现在不是开饭时间」（路过的不念）
    const sayClosed = !subject.said.closed && now - subject.steadySince >= rule.steadyMs;
    if (sayClosed) subject = { ...subject, said: { ...subject.said, closed: true } };
    return { state: { subject, lastSeenAt: now, seq }, hint: hintOf(subject), fire: null, say: sayClosed ? 'closed' : null };
  }
  const ready = canFire && !subject.waiting && subject.nextAt !== null && now >= subject.nextAt && now - subject.steadySince >= rule.steadyMs;
  if (ready) subject = { ...subject, waiting: true, tries: subject.tries + 1 };
  return { state: { subject, lastSeenAt: now, seq }, hint: hintOf(subject), fire: ready ? subject.id : null, say: null };
}

/** 脸的中心挪了多少个脸宽 */
function movedOf(a: FaceBox, b: FaceBox): number {
  const p = center(a);
  const c = center(b);
  return Math.hypot(c.x - p.x, c.y - p.y) / Math.max(a.w, b.w);
}

/** 这一刻跟前的脸还是不是原来那位（见文件开头「换没换人」） */
function sameSubject(s: NonNullable<AutoState['subject']>, box: FaceBox): boolean {
  const rule = CANTEEN_FACE_AUTO;
  if (movedOf(s.box, box) > rule.switchMove) return false;
  const size = box.w / s.box.w;
  if (size > rule.sizeJump || size < 1 / rule.sizeJump) return false;
  // 出过结果以后：脸比这期间最小的时候大了一截，是后面的人走上前来了
  const settled = s.nextAt === null && !s.waiting;
  return !(settled && box.w >= s.minW * rule.sizeJump);
}

function hintOf(s: NonNullable<AutoState['subject']>): AutoHint {
  return s.waiting ? 'busy' : s.nextAt === null ? 'done' : 'hold';
}

/** 抓的那一次有结果了：认出来、出错都不再抓（等他走开、换人，或隔 rearmMs 保底再认）；没认出来的再试 retries 次 */
export function autoResult(prev: AutoState, subjectId: number, outcome: AutoOutcome, now: number): AutoState {
  const s = prev.subject;
  if (!s || s.id !== subjectId) return prev;
  const again = outcome === 'miss' && s.tries <= CANTEEN_FACE_AUTO.retries;
  // 再试之前要重新站定（steadySince 从现在算）：免得人已经转身走了还抓
  if (again) return { ...prev, subject: { ...s, waiting: false, steadySince: now, nextAt: now + CANTEEN_FACE_AUTO.retryMs } };
  return { ...prev, subject: { ...s, waiting: false, steadySince: now, nextAt: null, settledAt: now, minW: s.box.w } };
}

/** 交上去的那个人这次没认出来以后，还会不会再认一次（会的话先提醒一句，不叫他去扫码） */
export function autoRetrying(state: AutoState, subjectId: number): boolean {
  return state.subject?.id === subjectId && state.subject.nextAt !== null;
}

/**
 * 先拍好的第一帧算哪一刻的（8.4.x，第 11.6 节）：跟前这个人还会被抓帧时回「编号:从哪一刻起没动」，不会再抓（出过结果）、没人时回 null。
 * 页面在提示「请看镜头」（hold）、这个值变了的时候拍一张（只画到画布上，不压 JPEG）；抓帧那一刻（fire 之后的状态）这个值还是那一个，
 * 说明拍那一张以后人没动过，就拿它当第一帧、只再拍一帧——站定的那 0.2 秒同时用来拍第一帧，不用站定以后再隔一会儿拍两帧
 */
export function primeKey(state: AutoState): string | null {
  const s = state.subject;
  return s && s.nextAt !== null ? `${s.id}:${s.steadySince}` : null;
}

/** 跟前这个人不再自动认（手动刷过了），等他走开 */
export function autoSettle(prev: AutoState, now: number): AutoState {
  const s = prev.subject;
  return s ? { ...prev, subject: { ...s, waiting: false, nextAt: null, settledAt: now, minW: s.box.w } } : prev;
}
