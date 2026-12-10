// 饭堂门口的扫码终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：门店系统上的终端专用扫码页，
// 设备钥匙登录、只能核餐。后台（应用工作台 → 柚子饭堂 → 门口终端）登记终端、给配对码，终端上输入配对码换设备钥匙。

import type { CanteenCheckinRow, CheckinResult, Meal, MealWindow } from './canteen';

/** 配对码：8 位，去掉容易看错的字符（0/O、1/I/L），15 分钟内有效、用一次 */
export const TERMINAL_PAIR_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
export const TERMINAL_PAIR_LENGTH = 8;
export const TERMINAL_PAIR_MINUTES = 15;
/** 终端页的地址（门店系统上，不用员工登录） */
export const TERMINAL_PATH = '/canteen-terminal';

/** 配对码写法：去掉空格与短横、转大写 */
export function normalizePairCode(raw: string): string {
  return raw.replace(/[\s-]+/g, '').toUpperCase();
}

/** 后台「门口终端」列表的一行 */
export interface CanteenTerminalRow {
  id: number;
  name: string;
  /** 配上了（有设备钥匙） */
  paired: boolean;
  pairedAt: string | null;
  lastSeenAt: string | null;
  /** 有没用掉的配对码时它的到期时间 */
  pairExpiresAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  createdByName: string;
  /** 今天在这台终端上记上的人次 */
  todayCount: number;
}

/** 新建、重新配对：配对码只在这一次的回复里出现 */
export interface CanteenTerminalPairCode {
  terminal: CanteenTerminalRow;
  pairCode: string;
  expiresAt: string;
}

/** 终端自己的状态（终端页一进来、每分钟刷新） */
export interface CanteenTerminalMe {
  terminal: { id: number; name: string };
  /** 正在开饭的那一餐；不在开饭时间为空 */
  current: { meal: Meal; date: string } | null;
  /** 开饭时间（不在开饭时间时页面上列出来） */
  meals: MealWindow[];
  /** 饭堂的「今天」（开饭那一餐的日子，或门店日期） */
  today: string;
  /** 各餐今天记上的人次（全部终端与负责人一起算） */
  counts: Record<Meal, number>;
  /** 这台终端今天记上的（最近的在前，最多 60 条）：页面一打开就有名单 */
  recent: CanteenCheckinRow[];
  /** 能不能刷脸（8.3.87）：门店系统配了人脸比对（FACE_DATA_KEY）才有；扫码照旧 */
  face: boolean;
}

/**
 * 门口终端刷脸核餐（8.3.87，店主 2026-12-05「先扫码打卡和人脸都有」，docs/FACE_V2.md 第 11 节，FV11–FV14）：
 * 不做转头（排队要快）；连续抓几帧、恰好一张脸、前后像同一个人；在同意了、录入已通过、对上了饭堂身份的员工里找最像的，
 * 分数要过门槛（比打卡严：取 minScore 与打卡门槛里大的那个），且第一名要比第二名高出 minMargin，不然当认不出、请扫饭卡码。
 * 画面不留（FV14）。
 */
export const CANTEEN_FACE = {
  /**
   * 交几帧、隔多久（店主 2026-12-10「人需要站在前面等5秒钟」，docs/FACE_V2.md 第 11.6 节）：原来隔 0.25 秒抓 3 帧（0.5 秒），中间那帧只用来看「一张脸、没跳」，
   * 开头结尾两帧才算特征。改成 2 帧：服务端少算一帧；自动刷脸的第一帧在站定的时候已经拍好，站定了只再拍一帧。手动点的隔 0.1 秒拍两帧
   */
  frames: 2,
  intervalMs: 100,
  minScore: 0.45,
  minMargin: 0.1,
  maxFrameBytes: 200_000,
  /**
   * 后面排队的人不算（8.4.x，FV21）：认的是最大的那张脸（离镜头最近的人）；别的脸的宽不到它的这个倍数，当成后面排队、路过的，不算。
   * 跟它差不多大的（并排站）还是「不止一个人」，请一个一个来
   */
  sideFaceRatio: 0.75,
} as const;

/**
 * 自动刷脸（8.4.x，店主 2026-12-06「能改成自动检测人脸自动打卡吗」，docs/FACE_V2.md 第 11.2 节，FV20–FV24）：
 * 终端的浏览器里跑找脸模型，有人站到摄像头前、站定了就自己抓帧交给门店系统，不用点「刷脸」。
 * 浏览器里只管「什么时候抓」：是不是本人、记不记照旧由门店系统判。
 */
export const CANTEEN_FACE_AUTO = {
  /**
   * 多久找一次脸（毫秒）；一直没人时放慢。8.4.x（第 11.6 节）找脸改在 256×192 的小画面上，一次只要原来的一成，所以找得勤一点：
   * 原来 0.2 秒、闲着 0.5 秒，慢的终端（找一次近 1 秒）实际 2 秒多才找一次
   */
  detectMs: 100,
  idleDetectMs: 300,
  /** 没人多久算闲着（放慢找脸）；画面里有脸（远的也算）就不算闲着 */
  idleAfterMs: 10_000,
  /** 脸的宽至少占画面宽的多少才算「站到跟前了」（约 70 厘米以内）；更远的只提示「请靠近一点」 */
  minFaceRatio: 0.16,
  /**
   * 站定：主脸连续这么久没怎么动才抓帧（相邻两次找脸，脸的中心挪动不超过脸宽的 steadyMove、脸的宽变化不超过 steadyGrow——还在往前走的不算站定）。
   * 原来 0.4 秒，8.4.x 改 0.2 秒（第 11.6 节）
   */
  steadyMs: 200,
  steadyMove: 0.25,
  steadyGrow: 0.15,
  /**
   * 换人（排队的下一位顶上来）：相邻两次找脸，脸的中心挪了超过脸宽的 switchMove，或脸的宽一下子变了 sizeJump 倍（上一位走开、露出后面小一号的脸），
   * 或出过结果以后脸又比这期间最小的时候大了 sizeJump 倍（后面的人往前走），都当成换了一个人。宁可多认一次：同一个人再认只会回「已打过」，不播报；
   * 把下一位当成上一位则他怎么站都不认（Codex 审查 #264）
   */
  switchMove: 0.6,
  sizeJump: 1.25,
  /** 保底：出过结果的人还在跟前，过这么久悄悄再认一次（上面几条都没看出来换了人时，下一位最多等这么久） */
  rearmMs: 10_000,
  /** 人走了：这么久没有够大的脸 */
  leaveMs: 1200,
  /** 同一个人没认出来再认几次、隔多久；还认不出就等他走开（请扫饭卡码），不一直试 */
  retries: 1,
  retryMs: 600,
  /** 刷脸出错（门店系统连不上、模型忙不过来）以后歇多久再自动试 */
  errorPauseMs: 30_000,
  /** 同一个人刚在这台终端出过结果（扫码或刷脸），这么久之内自动刷到「已打过」不再播报、不进名单 */
  quietMs: 60_000,
  /**
   * 叫门店系统先把认人的模型备好（8.4.x，第 11.6 节）：模型闲 10 分钟会放掉，再用要先花 1 秒多加载。开饭时间里画面有脸（远的也算）就叫一声，
   * 隔这么久最多叫一次；人走到跟前时模型已经好了
   */
  warmEveryMs: 60_000,
} as const;

/** 认不出的原因 */
export type CanteenFaceMiss = 'no_face' | 'many_faces' | 'unsteady' | 'unreadable' | 'no_match' | 'ambiguous';
export const CANTEEN_FACE_MISS_LABELS: Record<CanteenFaceMiss, string> = {
  no_face: '没看清脸：请正对镜头、摘下口罩',
  many_faces: '画面里不止一个人：请一个一个来',
  unsteady: '画面晃了：请站稳别动',
  unreadable: '画面读不出来：请再刷一次',
  // 门店系统分不出「没录脸」和「认不出」（只拿录了脸、同意了的人比），所以一起提示（店主 2026-12-07 FV25）
  no_match: '没认出来：没录脸的请扫饭卡码',
  ambiguous: '没认准：请扫饭卡码',
};

/** 刷脸核餐的结果：认出来就和扫码一样（记上了 / 这一餐已经打过）；认不出不记 */
export type CanteenFaceResult = (CheckinResult & { score: number }) | { status: 'unrecognized'; reason: CanteenFaceMiss; message: string };

/** 结果待确认的刷脸核餐「确认作废」：已经记上的回那一笔（recorded，不作废）；还没记的作废（abandoned，之后原请求也不会写） */
export type CanteenFaceAbandon = { status: 'recorded'; checkin: CanteenCheckinRow } | { status: 'abandoned'; checkin: null };
