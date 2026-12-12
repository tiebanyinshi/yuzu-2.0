// 员工食堂 · 柚子饭堂（docs/CANTEEN.md，店主 2026-11-06）：员工小程序、饭堂门口终端、管理后台与服务端共用的类型与规则。
//
// 8.2.47 柚子饭堂网页与饭堂账号停用（docs/V8247_CANTEEN_RETIRE.md）：饭卡是吃饭的身份，员工用 WCP 账号在员工小程序里用；
// 饭卡码在手机上离线生成：拿到自己的码钥匙，每 30 秒按时间段算一次签名；服务端按扫到的时间核对。

import { businessDateOf, HHMM, minuteOfDay } from './business-date';
import { hmacSha256 } from './hmac-sha256';
import type { PatrolApp } from './patrol';

// ── 角色 ──

export const CANTEEN_ROLES = ['staff', 'cook', 'manager'] as const;
/** 饭卡上旧的饭堂角色（库里的列照旧留着）：8.2.47 起不给任何职责，职责只看 canteenDutiesOf */
export type CanteenRole = (typeof CANTEEN_ROLES)[number];

/**
 * 按 WCP 账号的权限算柚子饭堂的职责（8.2.44，店主「食堂负责人还厨师的职责……全部去除，会由出品部的成员获得」）：
 * 改菜单（canteen.menu）、核餐（canteen.checkin）、柚子信箱（canteen.mailbox）只看这三项；岗位默认给出品部、人事。
 * 总裁（最高账号）有全部权限，自然也都有。饭卡上旧的饭堂角色不算（8.2.47）。
 */
export interface CanteenDuties {
  menu: boolean;
  checkin: boolean;
  mailbox: boolean;
}
export const canteenDutiesOf = (permissions: readonly string[]): CanteenDuties => ({
  menu: permissions.includes('canteen.menu'),
  checkin: permissions.includes('canteen.checkin'),
  mailbox: permissions.includes('canteen.mailbox'),
});

// ── 餐次与开饭时间（K2）──

export const MEALS = ['breakfast', 'lunch', 'dinner', 'supper'] as const;
export type Meal = (typeof MEALS)[number];
export const MEAL_LABELS: Record<Meal, string> = { breakfast: '早餐', lunch: '午餐', dinner: '晚餐', supper: '夜宵' };
export const MEAL_EMOJI: Record<Meal, string> = { breakfast: '🥣', lunch: '🍱', dinner: '🍲', supper: '🌙' };

export interface MealWindow {
  meal: Meal;
  enabled: boolean;
  /** 门店时区的 HH:MM；end 不晚于 start 表示到次日 */
  start: string;
  end: string;
}

export const DEFAULT_MEALS: readonly MealWindow[] = [
  { meal: 'breakfast', enabled: true, start: '07:00', end: '10:00' },
  { meal: 'lunch', enabled: true, start: '10:30', end: '14:30' },
  { meal: 'dinner', enabled: true, start: '16:30', end: '20:30' },
  { meal: 'supper', enabled: false, start: '22:00', end: '01:00' },
];

export interface CanteenSettings {
  /** 食堂部门（departments.id）：厨师、负责人必须在这个部门 */
  departmentId: number | null;
  meals: MealWindow[];
  /**
   * 员工入口地址，例如 https://staff.example.com：8.2.47 起只用来印巡场场所的二维码（https://staff…/#patrol=<码>，
   * 员工小程序「扫一扫」认这个样子；staff 域名本身只剩一张提示页）
   */
  portalUrl: string;
}

export const DEFAULT_CANTEEN_SETTINGS: CanteenSettings = { departmentId: null, meals: DEFAULT_MEALS.map((m) => ({ ...m })), portalUrl: '' };

const toMinute = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

export const validMealWindow = (w: MealWindow) => HHMM.test(w.start) && HHMM.test(w.end) && w.start !== w.end;

/** 开饭时间的文字，例如「午餐 10:30–14:30」；跨午夜的写「次日」 */
export const mealWindowText = (w: MealWindow) => `${MEAL_LABELS[w.meal]} ${w.start}–${w.end <= w.start ? '次日 ' : ''}${w.end}`;

/** 前一天（YYYY-MM-DD） */
export function previousDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * 这一刻是哪一餐、记在哪天：落在某个开着的开饭时间里（含开始、不含结束）；
 * 跨午夜的餐次（如夜宵 22:00–01:00）过了午夜的部分记在开始那天。不在任何开饭时间里返回 null。
 */
export function mealAt(windows: readonly MealWindow[], at: Date, timeZone: string): { meal: Meal; date: string } | null {
  const minute = minuteOfDay(at, timeZone);
  const today = businessDateOf(at, timeZone, 0);
  for (const w of windows) {
    if (!w.enabled || !validMealWindow(w)) continue;
    const s = toMinute(w.start);
    const e = toMinute(w.end);
    if (s < e) {
      if (minute >= s && minute < e) return { meal: w.meal, date: today };
    } else {
      if (minute >= s) return { meal: w.meal, date: today };
      if (minute < e) return { meal: w.meal, date: previousDate(today) };
    }
  }
  return null;
}

/** 两个开饭时间是否重叠（保存设置时拦下，免得一个时刻对上两餐） */
export function mealWindowsOverlap(a: MealWindow, b: MealWindow): boolean {
  const spans = (w: MealWindow): [number, number][] => {
    const s = toMinute(w.start);
    const e = toMinute(w.end);
    return s < e
      ? [[s, e]]
      : [
          [s, 1440],
          [0, e],
        ];
  };
  return spans(a).some(([s1, e1]) => spans(b).some(([s2, e2]) => s1 < e2 && s2 < e1));
}

// ── 菜单（K11）──

export const DISH_TAGS = ['spicy', 'veg', 'new', 'star'] as const;
export type DishTag = (typeof DISH_TAGS)[number];
export const DISH_TAG_LABELS: Record<DishTag, string> = { spicy: '辣', veg: '素', new: '新', star: '招牌' };
export const DISH_TAG_EMOJI: Record<DishTag, string> = { spicy: '🌶️', veg: '🥬', new: '✨', star: '⭐' };

export const MENU_LIMITS = { dishes: 30, name: 20, note: 100 } as const;
/** 菜的编号：同一份菜单里唯一，点赞按它记（改菜名不丢赞） */
export const DISH_ID = /^[a-z0-9]{1,12}$/;

export interface Dish {
  id: string;
  name: string;
  /** 一个表情；空串时按菜名自动带出 */
  emoji: string;
  tags: DishTag[];
}

/** 按菜名带出一个表情（厨师可以改）；对不上的用一碗饭 */
const EMOJI_RULES: [RegExp, string][] = [
  [/粥/, '🥣'],
  [/面包/, '🍞'],
  [/(炒饭|米饭|盖饭|拌饭|饭团)/, '🍚'],
  [/(包|饺|馄饨|云吞|烧卖)/, '🥟'],
  [/(面|粉|米线)/, '🍜'],
  [/(糍粑|汤圆|年糕|麻薯|团子)/, '🍡'],
  [/(蛋糕|布丁|甜品|双皮奶|冰|奶茶)/, '🍮'],
  [/饼/, '🫓'],
  [/(汤|煲|羹)/, '🍲'],
  [/(虾)/, '🍤'],
  [/(鱼|蟹|贝|鱿|海鲜)/, '🐟'],
  [/蛋/, '🥚'],
  [/(鸡|鸭|鹅)/, '🍗'],
  [/(牛|羊)/, '🥩'],
  [/(排骨|猪|肉|腊|叉烧|肠)/, '🍖'],
  [/豆/, '🫘'],
  [/(蔬|茄|椒|瓜|菜|笋|菇|蘑|藕|萝卜|土豆|白菜|西兰花|生菜|菠菜|豆角)/, '🥬'],
  [/(水果|苹果|橙|西瓜|香蕉|葡萄)/, '🍉'],
  [/(饭|米)/, '🍚'],
];
export function suggestDishEmoji(name: string): string {
  for (const [re, emoji] of EMOJI_RULES) if (re.test(name)) return emoji;
  return '🍚';
}

export interface CanteenMenu {
  id: number;
  date: string;
  meal: Meal;
  dishes: Dish[];
  note: string;
  published: boolean;
  version: number;
  updatedAt: string;
  updatedByName: string | null;
  /** 每道菜收到几个赞（按菜的编号） */
  likes: Record<string, number>;
  /** 我点过赞的菜（员工端） */
  myLikes: string[];
}

// ── 后台导入一周菜单（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）──

/** 后台导入能导哪几天：与手机上改菜单同一个范围（往前 7 天、往后 30 天，服务端 menus.ts 也照这两个数核对） */
export const MENU_EDIT_BACK_DAYS = 7;
export const MENU_EDIT_AHEAD_DAYS = 30;

/** 预览里一份菜单要怎么处理：新建、换成表里的、和表里一样不用动、不导（超出能改的日子） */
export type MenuImportStatus = 'create' | 'update' | 'same' | 'skip';

export interface MenuImportItem {
  date: string;
  meal: Meal;
  /** 表里这一餐的菜（category：表里左边写的类别，如「大荤」「汤」，只给预览看，不存） */
  dishes: { name: string; category: string }[];
  status: MenuImportStatus;
  /** 原来的那一份（没有为 null）；lostLikes：要换掉的菜（表里没有同名的）上原来有几个赞，同名的菜留着编号、赞不丢 */
  before: { dishes: string[]; note: string; published: boolean; updatedByName: string | null; lostLikes: number } | null;
  /** 不导的原因（status 为 skip） */
  reason: string | null;
}

export interface MenuImportIssue {
  /** 表里第几行（从 1 起）；整张表的问题为 null */
  row: number | null;
  message: string;
}

export interface MenuImportPreview {
  /** 表里第一天的日子，与这一天是怎么认出来的：页面上选的、表头的日子、标题、文件名 */
  firstDate: string;
  dateSource: 'input' | 'header' | 'title' | 'file';
  /** 表里的几天（按列的先后） */
  days: string[];
  meals: Meal[];
  /** 整张表的备注（写进每一份菜单的备注） */
  note: string;
  publish: boolean;
  items: MenuImportItem[];
  /** 读表时跳过的格子、截短的备注……（不挡导入，预览上列出来） */
  issues: MenuImportIssue[];
  counts: Record<MenuImportStatus, number>;
  /** 预览算出的摘要：导入时带回来，预览以后菜单被改过、换了文件就对不上，拒绝（IMPORT_CHANGED） */
  planHash: string;
}

export interface MenuImportResult {
  firstDate: string;
  counts: Record<MenuImportStatus, number>;
  /** 这一次没有要改的：之前那一次已经生效（原样重提）或者本来就和表里一样 */
  nothingToDo: boolean;
}

// ── 头像 ──

export const AVATARS = ['🍊', '🍋', '🍑', '🍓', '🍉', '🍇', '🥝', '🍒', '🍍', '🥑', '🐱', '🐶', '🐼', '🐰', '🦊', '🐻', '🐨', '🐯', '🐸', '🐧', '🐥', '🦄', '🌻', '🍀'] as const;
/** 新员工的默认头像：按编号轮着给，饭堂里不会一片都一样 */
export const defaultAvatar = (id: number) => AVATARS[id % 10]!;

// ── 饭卡码（K4）──

export const CODE_STEP_SECONDS = 30;
/** 扫到时往前认 3 个时间段（90 秒）、往后认 1 个（30 秒，手机时钟快一点也认） */
export const CODE_ACCEPT_PAST_STEPS = 3;
export const CODE_ACCEPT_FUTURE_STEPS = 1;
export const CODE_PREFIX = 'YZC1';
export const CODE_MAC_LENGTH = 8;

export const codeStepOf = (ms: number) => Math.floor(ms / (CODE_STEP_SECONDS * 1000));
/** 码钥匙签的内容 */
export const codeMessage = (step: number) => `canteen-code:v1:${step}`;

const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
/** 取签名的前几个字节转成 base32（全大写，二维码用字母数字模式，码更小） */
export function base32(bytes: Uint8Array, length: number): string {
  let out = '';
  let buffer = 0;
  let bits = 0;
  for (const b of bytes) {
    buffer = (buffer << 8) | b;
    bits += 8;
    while (bits >= 5 && out.length < length) {
      out += BASE32[(buffer >> (bits - 5)) & 31];
      bits -= 5;
    }
    if (out.length >= length) break;
  }
  return out;
}

/** 饭卡码：YZC1:<员工编号>:<时间段>:<签名>，编号与时间段用大写 36 进制 */
export const formatCanteenCode = (employeeId: number, step: number, mac: string) => `${CODE_PREFIX}:${employeeId.toString(36).toUpperCase()}:${step.toString(36).toUpperCase()}:${mac}`;

/** base64url（不带 =）解成字节：码钥匙是这样交给手机的 */
export function fromBase64Url(text: string): Uint8Array {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';
  const out: number[] = [];
  let buffer = 0;
  let bits = 0;
  for (const ch of text.replace(/=+$/, '')) {
    const v = alphabet.indexOf(ch === '+' ? '-' : ch === '/' ? '_' : ch);
    if (v < 0) throw new Error('码钥匙不对');
    buffer = ((buffer << 6) | v) & 0xffffff;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push((buffer >> bits) & 0xff);
    }
  }
  return Uint8Array.from(out);
}

/**
 * 手机上生成饭卡码（与服务端 src/server/modules/canteen/code.ts 同一个算法）：用纯 JS 的 HMAC-SHA256，
 * 不靠 WebCrypto——店里局域网用 http 打开时浏览器不给 WebCrypto，饭卡码也要亮得出来。
 */
export function signCanteenCode(codeKey: string, employeeId: number, atMs: number): { text: string; step: number } {
  const step = codeStepOf(atMs);
  const mac = hmacSha256(fromBase64Url(codeKey), new TextEncoder().encode(codeMessage(step)));
  return { text: formatCanteenCode(employeeId, step, base32(mac, CODE_MAC_LENGTH)), step };
}

const CODE_RE = /^YZC1:([0-9A-Z]{1,10}):([0-9A-Z]{1,10}):([A-Z2-7]{8})$/;
export function parseCanteenCode(text: string): { employeeId: number; step: number; mac: string } | null {
  const m = CODE_RE.exec(text.trim().toUpperCase());
  if (!m) return null;
  const employeeId = parseInt(m[1]!, 36);
  const step = parseInt(m[2]!, 36);
  if (!Number.isSafeInteger(employeeId) || employeeId <= 0 || !Number.isSafeInteger(step)) return null;
  return { employeeId, step, mac: m[3]! };
}

// ── 工号与密码 ──

/** 工号：大写字母、数字与短横线，1–16 位（保存时转大写） */
export const EMP_NO = /^[A-Z0-9][A-Z0-9-]{0,15}$/;
export const normalizeEmpNo = (raw: string) => raw.trim().toUpperCase();

// ── 以前自己登记的（第二期，docs/CANTEEN.md 第 14 节；8.2.47 停用）──

/** admin：管理员在后台加的（含员工小程序里开通的）；self：以前员工自己在柚子饭堂网页登记的 */
export type EmployeeSource = 'admin' | 'self';

/** 名单里给人看的手机号：138 0013 8000 */
export const displayPhone = (phone: string) => `${phone.slice(0, 3)} ${phone.slice(3, 7)} ${phone.slice(7)}`;

/**
 * 店里局域网的地址（K18）：本机、192.168.x.x、10.x.x.x、172.16–31.x.x、100.64–127.x.x（Tailscale 的地址），
 * 或 .local / .lan / .home.arpa / .internal 结尾的名字。员工入口地址用 http 时只能是这样的地址（公网地址要 https）。
 */
export function isLanHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  if (host === 'localhost' || /\.(local|lan|home\.arpa|internal)$/.test(host)) return true;
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!m) return false;
  const [a, b] = [Number(m[1]), Number(m[2])];
  if ([a, b, Number(m[3]), Number(m[4])].some((n) => n > 255)) return false;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
}

// ── 跟柚子说（第二期，docs/CANTEEN.md 第 16 节，K16）──

export const FEEDBACK_KINDS = ['wish', 'chat'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];
export const FEEDBACK_KIND_LABELS: Record<FeedbackKind, string> = { wish: '想要柚子做的', chat: '碎碎念' };
export const FEEDBACK_LIMITS = { content: 500, reply: 300, perDay: 20 } as const;

/** 员工自己说过的 */
export interface MyFeedbackRow {
  id: number;
  kind: FeedbackKind;
  content: string;
  createdAt: string;
  /** 柚子（管理员）看过了 */
  read: boolean;
  reply: string | null;
  repliedAt: string | null;
}

/** 管理后台「柚子信箱」的一条 */
export interface CanteenFeedbackRow {
  id: number;
  employeeId: number;
  name: string;
  empNo: string;
  avatar: string;
  kind: FeedbackKind;
  content: string;
  createdAt: string;
  readAt: string | null;
  readByName: string | null;
  reply: string | null;
  repliedAt: string | null;
  repliedByName: string | null;
}

export interface CanteenFeedbackList {
  rows: CanteenFeedbackRow[];
  /** 按同样筛选的合计 */
  total: number;
  /** 全部还没看的 */
  unread: number;
}

// ── 接口的数据 ──

/** 员工小程序：我的饭卡、码钥匙、开饭时间 */
export interface CanteenMe {
  employee: {
    id: number;
    empNo: string;
    name: string;
    department: string;
    role: CanteenRole;
    avatar: string;
    /** 自己登记的用户名（后台加的人没有） */
    username: string | null;
    source: EmployeeSource;
  };
  /** 码钥匙（base64url）：只在这台手机上用来生成饭卡码 */
  codeKey: string;
  codeEpoch: number;
  /** 服务器此刻（手机按它修正时钟） */
  serverTime: string;
  today: string;
  meals: MealWindow[];
  /** 这个月在饭堂吃了几顿 */
  mealsThisMonth: number;
  /**
   * 工作台里巡场相关的应用（8.0.9，docs/PATROL_V809.md）：巡场部门的人有 patrol，后台指定的人有 patrolLog；
   * 安保巡场模块关着时没有。旧版本门店系统、手机上缓存的旧数据没有这一项（当作没有）
   */
  apps?: PatrolApp[];
}

export type CheckinStatus = 'ok' | 'already';

export type CheckinMethod = 'scan' | 'manual' | 'face';
export const CHECKIN_METHOD_LABELS: Record<CheckinMethod, string> = { scan: '扫码', manual: '手动', face: '刷脸' };

export interface CanteenCheckinRow {
  id: number;
  employeeId: number;
  empNo: string;
  name: string;
  department: string;
  avatar: string;
  date: string;
  meal: Meal;
  /** scan 扫饭卡码、manual 负责人手动登记、face 门口终端刷脸（8.3.87） */
  method: CheckinMethod;
  /** 刷脸的比对分数（余弦相似度）；别的方式为空 */
  faceScore: number | null;
  note: string;
  scannedAt: string;
  recordedAt: string;
  recorderName: string;
  voidedAt: string | null;
  voidReason: string | null;
  voidedByName: string | null;
}

export interface CheckinResult {
  status: CheckinStatus;
  /** ok：这次记下的；already：这一餐之前那一条 */
  checkin: CanteenCheckinRow;
  /** 这一餐（同一天）已经打卡的人数 */
  mealCount: number;
}

/** 管理后台的用餐记录：页面一次最多列 rows 这么多条；total、valid 是按同样筛选的合计（导出表格不截断） */
export interface CanteenCheckinList {
  rows: CanteenCheckinRow[];
  total: number;
  valid: number;
  /** 列不下了（合计比列出来的多） */
  truncated: boolean;
}

export interface CanteenToday {
  today: string;
  /** 现在是哪一餐（不在开饭时间为 null） */
  current: { meal: Meal; date: string } | null;
  meals: MealWindow[];
  counts: Record<Meal, number>;
  recent: CanteenCheckinRow[];
}

export interface CanteenPerson {
  id: number;
  empNo: string;
  name: string;
  department: string;
  avatar: string;
  /** 现在这一餐打过卡没有 */
  checkedIn: boolean;
}

// ── 管理后台 ──

export interface CanteenEmployeeRow {
  id: number;
  empNo: string;
  name: string;
  /** 自己登记的用户名、手机号（后台加的人没有） */
  username: string | null;
  phone: string | null;
  source: EmployeeSource;
  departmentId: number | null;
  department: string;
  role: CanteenRole;
  avatar: string;
  active: boolean;
  lastSeenAt: string | null;
  /** 对上的 WCP 账号（员工小程序里开通或人事在后台对上的）；没对上为空 */
  linkedStaff: string | null;
  version: number;
  createdAt: string;
}

export interface BatchPreviewRow {
  line: number;
  empNo: string;
  name: string;
  department: string;
  departmentId: number | null;
  /** new 新加；same 已经有了、一样（跳过）；error 有问题 */
  status: 'new' | 'same' | 'error';
  message: string;
}

export interface CanteenOverview {
  enabled: boolean;
  settings: CanteenSettings;
  departmentName: string | null;
  today: CanteenToday;
  /** 饭卡：全部、启用着的、对上了 WCP 账号的（启用着的里面） */
  people: { total: number; active: number; linked: number };
  /** 最近 14 天每天各餐人数（从早到晚） */
  days: { date: string; counts: Record<Meal, number> }[];
  /** 这周最受欢迎的菜（按赞数） */
  topDishes: { date: string; meal: Meal; name: string; emoji: string; likes: number }[];
  /** 门店系统配了饭卡码的密钥没有（CANTEEN_CODE_SECRET；没配员工小程序亮不出饭卡码） */
  codeReady: boolean;
  /** 柚子信箱里还没看的 */
  feedbackUnread: number;
}
