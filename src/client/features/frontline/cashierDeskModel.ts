/**
 * 收银台（CashierDeskPage）用到的纯数据和纯函数：类型、常量、次卡分配、风险手牌、速查、收款行的叫法。
 * 都不碰组件状态，要用的东西从参数传进来。
 */
import { CHECKOUT_METHOD_LABELS, type CheckoutMethod, type CheckoutPreview, type CheckoutSummary, type CouponPlatform } from '@shared/checkout';
import { allocateCountCards } from '@shared/count-cards';
import { tagBlockedText, TAG_SERVICE_LABELS, ZONE_LABELS, type BillLine, type BoardTag, type VisitDetail } from '@shared/frontdesk';
import type { VisitRemark } from '@shared/frontdesk-remarks';
import type { GiftMemberOption } from '@shared/gifts';
import type { TagDepositKind } from '@shared/tag-deposit';
import type { Permission } from '@shared/permissions';
import type { ServiceItem } from '@shared/types';
import { pinyinInitials } from '@shared/pinyin-initials';
import { ticketExtraOf } from '@shared/ticket-pick';

/**
 * 命令（照 demo 收银台的顺序与键位）：带 F 键的默认放在快捷栏上，其余在「更多」和「/」命令里。
 * 还没接上的（促销、附加费、审批中心、操作日志）藏起来了。F2 原来空着留给促销（CX59 G1），外出改版（店主 2026-12-13 AW5）起是「外出」，促销上线时另找键。
 * alias：改名以前的叫法（CX59 G4 统一成 同行 / 加入本单 / 移出同行），「/」敲旧名字或旧拼音首字母照样找得到。
 * XD8（店主 2026-12-20「把用不到的指令去掉」）：重复的并成一条，原来那条的名字留作 alias——打单并锁单、仅打单、锁单并进「打单」，
 * 撤下备注并进「备注」，外出记录并进「外出清单」；全组离场、全部不管左栏有按钮、Ctrl+A 也能切，不再占命令。
 */
/** need：要这个权限才列出来（没有的账号「/」敲不到、全部功能和快捷栏里也没有） */
export type Cmd = { id: string; name: string; key: string; alias?: readonly string[]; need?: Permission };
export const CMDS: readonly Cmd[] = [
  { id: 'member', name: '会员', key: 'F1' },
  // 外出改版（AW5–AW7）：F2 锁勾上的一张或几张外出、收预付走收款区；锁着的按 F2 就是回来解锁（cashierDeskAway.ts）。「几人一起外出」并进来了（AW6）
  { id: 'away', name: '外出', key: 'F2', alias: ['锁牌外出', '几人一起外出', '一起外出', '外出回来'] },
  { id: 'discount', name: '打折', key: 'F3' },
  { id: 'reduce', name: '减免', key: 'F4' },
  { id: 'comp', name: '赠送', key: 'F5' },
  { id: 'price', name: '改价', key: 'F6' },
  { id: 'proxy', name: '代付', key: 'F7' },
  { id: 'prepay', name: '预付当前消费', key: 'F8' },
  { id: 'print', name: '打单', key: 'F9', alias: ['打单并锁单', '仅打单', '锁单', '锁账', '预打单'] },
  { id: 'layout', name: '布局', key: 'F10' },
  { id: 'coupon', name: '团购券', key: 'F11' },
  { id: 'checkout', name: '结账', key: 'F12' },
  { id: 'single', name: '单独结账', key: '' },
  // CX85：原名「本人买单（团队先离场）」藏在「更多」里找不到；CX89 店主 12-13 团员就是正常买单离场：改叫「团员结账」（只勾上开着的这张，按回车收），
  // 旧名字照样敲得到；主手牌（负责人）先走、登记预授权也是它
  { id: 'leave', name: '团员结账', key: '', alias: ['本人买单（团队先离场）', '团队先离场', '团员先走', '负责人先走', '预授权'] },
  { id: 'void', name: '退项', key: 'Del' },
  { id: 'undo', name: '操作记录', key: '' }, // Ctrl+Z 去掉了（CX46）
  { id: 'keys', name: '快捷键表', key: '?' },
  { id: 'history', name: '历史账单', key: '' },
  { id: 'records', name: '结账记录', key: '' },
  { id: 'trial', name: '价目试算', key: '' },
  { id: 'checks', name: '自检', key: '' },
  { id: 'risk', name: '客人待处理', key: '', alias: ['风险手牌'] },
  { id: 'find', name: '找客人', key: '' },
  // 2026-12-31 试营业前排查：散桌、包厢的餐费在桌台结，收款岗位的侧栏没有「桌台」；在这里敲桌号回车也到那张桌
  { id: 'tables', name: '桌台收款', key: '', alias: ['桌台', '餐费', '结桌'] },
  // 店主 2026-12-20 整理命令表：「补录纸质单」名字和「补单」太像、平时用不到，挪出「加东西」，改叫「断网补录」；只有能补录的账号看得到，旧叫法照样敲得到
  { id: 'backfill', name: '断网补录', key: '', alias: ['补录纸质单', '补录', '纸质单'], need: 'frontdesk.backfill' },
  // 店主 2026-12-20：收银台分两个入口（取代 12-16 的「一律只记账」）——「下单」照常出单：菜进出品口、按摩进钟房；
  // 「补单」不出单：只记账，菜记成已上、选了技师的按摩记成已做完。原「买角」的叫法敲到下单（买角原来就出单）
  { id: 'order', name: '下单', key: '', alias: ['买角', '出单', '现做'] },
  { id: 'add', name: '补单', key: '', alias: ['加项目'] },
  { id: 'merge', name: '加入本单', key: '', alias: ['并单'] },
  { id: 'remove', name: '移出同行', key: '', alias: ['移除手牌'] },
  { id: 'note', name: '备注', key: '', alias: ['撤下备注', '撤备注'] },
  { id: 'swap', name: '换手牌', key: '' },
  { id: 'move', name: '转项', key: '' },
  { id: 'ticket', name: '改票种', key: '' },
  { id: 'deposit', name: '押金', key: '' },
  // 收银台改版 ⑤b（CX31、CX37）：外出清单、取消本次超时提醒（cashierDeskAway.ts）；外出改版 AW8 起外出清单在左栏，AW11 加外出记录
  { id: 'awayList', name: '外出清单', key: '', alias: ['外出记录'] },
  { id: 'overtime', name: '取消超时提醒', key: '' },
  { id: 'stay', name: '买单不离场', key: '⇧空格' },
  { id: 'benefit', name: '权益', key: '' },
  { id: 'gift', name: '发放签赠', key: '' },
  { id: 'complain', name: '客诉', key: '' },
  { id: 'care', name: '关照', key: '' },
  { id: 'refund', name: '退预付 / 退押金', key: '' },
  { id: 'round', name: '抹零', key: '' },
  { id: 'handover', name: '交班', key: '' },
  { id: 'unlock', name: '解锁', key: '' },
];

/** 「/」敲的字配不配这个命令：名字里有，或者名字、旧叫法的拼音首字母以它开头，或者就是它的键 */
export function cmdHit(c: Cmd, raw: string, word: string): boolean {
  if (!raw) return true;
  if ([c.name, ...(c.alias ?? [])].some((n) => n.includes(raw) || (!!word && pinyinInitials(n).startsWith(word)))) return true;
  return !!word && c.key.toLowerCase() === word;
}

/** 这一单结账结果待确认时不能用的命令：都会再收（或退）客人的钱（CX47：先查回，不要再收钱） */
export const LOCKED_CMDS: ReadonlySet<string> = new Set(['deposit', 'prepay', 'stay', 'refund', 'away', 'single', 'leave']);

/** F9「打单」那一问（XD8 并成一条以后）：回车是第一项，同原来的 F9 打单并锁单 */
export const PRINT_CHOICES: readonly AskOpt[] = [
  { label: '打单并锁账', sub: '客人核对过，锁住以后不能再挂账、转单、退项、打折', value: 'both' },
  { label: '只打不锁', sub: '打给客人看，账还能改', value: 'print' },
  { label: '只锁不打', sub: '不打单，只把账锁住', value: 'lock' },
];

/**
 * 收款方式（照 demo 的顺序）：↑↓ 或 ⌥数字 换，回车收。扫码通道开着时只有前 7 种；
 * 没开时（需求方 2026-12-01「修」）「扫码支付」变灰不能选，后面加上微信、支付宝两种手动登记（照旧版：用收款机或扫码牌收，到账后登记）
 */
const PAY_METHODS = [
  { id: 'scan', label: '扫码支付' },
  { id: 'cash', label: '人民币现金' },
  { id: 'wallet', label: '会员卡' },
  { id: 'hkd', label: '港元' },
  { id: 'pos1', label: 'POS机' },
  { id: 'pos2', label: '第三方支付' },
  { id: 'account', label: '挂账' },
  { id: 'wechat', label: '微信' },
  { id: 'alipay', label: '支付宝' },
] as const;
export type PayMethod = (typeof PAY_METHODS)[number];
/** 扫码通道开着的店用前几种（不加微信、支付宝：付款码扫了自己认） */
const SCAN_ON_COUNT = 7;

/**
 * 这台店现在能用的收款方式，和每种不能用的原因（null = 能用）。
 * scan：通道开着是 'on'；没开 'off'；还在查 'loading'；没查到 'error'（后三种都不能扫码收）
 */
export function payMethodsOf(
  scan: 'on' | 'off' | 'loading' | 'error',
  canOnAccount = true,
  manual: { allowed: boolean; fault: string | null } = { allowed: false, fault: null },
  /**
   * 这一趟收不了的几种，灰着时写的原因：外出收预付（AWAY_PAY_OFF，AW4）。照常结账、团员结账（CX100 起几种都收）不传
   */
  off: Partial<Record<PayMethod['id'], string>> = {},
) {
  const accountOff = canOnAccount ? null : '挂账要「挂账」权限（店主、店总、值班经理），请他们来收';
  // 收银台改版 CX74：通道开着时不列微信、支付宝；通道出故障（或后台关了「不许手工登记」）时服务端放开，这里也列出来
  const list: readonly PayMethod[] = scan === 'on' && !manual.allowed ? PAY_METHODS.slice(0, SCAN_ON_COUNT) : PAY_METHODS;
  const faultNote = scan === 'on' && manual.fault ? `扫码通道${manual.fault}：客人付款码扫不了的，用收款机或扫码牌收，到账后选微信或支付宝登记（进日报）` : null;
  const scanOff =
    scan === 'on'
      ? null
      : scan === 'loading'
        ? '正在查扫码通道开没开，稍等；急的话用收款机或扫码牌收，到账后选微信或支付宝登记'
        : scan === 'error'
          ? '没查到扫码通道的状态：用收款机或扫码牌收，到账后选微信或支付宝登记'
          : '扫码通道没开：用收款机或扫码牌收，到账后选微信或支付宝登记';
  // 挂账没有「挂账」权限时灰着、写明找谁（收银台排查 2026-12-05：原来照样能选，提示成「还没有协议单位」，提交才被服务端拒）
  const offOf = (m: PayMethod) => off[m.id] ?? (m.id === 'scan' ? scanOff : m.id === 'account' ? accountOff : null);
  const first = Math.max(
    0,
    list.findIndex((m) => !offOf(m)),
  );
  return {
    list,
    offOf,
    scanOff,
    /** CX74：通道开着、但此刻有故障（自动放开了手工登记）时的提示；没有是 null */
    faultNote,
    /** 还在查扫码通道开没开：这时没自己选过方式就不收（查到是开着的，默认会变成扫码支付） */
    loading: scan === 'loading',
    /** 选着的那一种（null = 还没自己选，用默认的：能用的第一种）；选着的那种不能用了也回到默认 */
    resolve: (picked: number | null) => (picked !== null && list[picked] && !offOf(list[picked]) ? picked : first),
    /** ↑↓：跳过不能用的 */
    step: (cur: number, dir: 1 | -1) => {
      for (let i = 1; i <= list.length; i++) {
        const n = (cur + dir * i + list.length * 2) % list.length;
        if (!offOf(list[n]!)) return n;
      }
      return cur;
    },
  };
}
export type PayMethods = ReturnType<typeof payMethodsOf>;

/**
 * 扫码通道的状态变了以后（审稿 2026-12-01）：wasId / now = 变之前、之后实际用的那一种（默认选着的也算，不只看收银员自己选的）。
 * 收款中从扫码支付换成了别的：提示「还没有收」，之后第一次回车只提示、不收（confirm），免得「F12、回车、扫码」的习惯把整单记成现金结掉；
 * 别的变化（还在查 → 开着、开着以后微信 / 支付宝不在了）只提示换成了哪种。
 * 返回 dropStep = 作废还没发出去的「等待扫码」这一步；confirm：true 设上、false 清掉、undefined 不动；toast = 提示这一句
 */
export function payChannelShift(s: { wasId: PayMethod['id']; now: PayMethod; paying: boolean; scanOn: boolean; stepScan: boolean; scanWaiting: boolean; scanOff: string | null }) {
  const dropStep = !s.scanOn && s.stepScan && !s.scanWaiting;
  if (!s.paying || s.wasId === s.now.id) return { dropStep, confirm: undefined, toast: null };
  if (s.wasId === 'scan')
    return {
      dropStep,
      confirm: true,
      toast: {
        tone: 'error' as const,
        title: dropStep ? '扫码通道没开了，这一笔没有收' : s.stepScan && s.scanWaiting ? '扫码通道没开了：已经扫出去的这一笔照旧先查回' : '扫码通道没开了，还没有收',
        body: `收款方式换成了「${s.now.label}」：确认用它收就再按一次回车，不是就 ⌥数字 或 ↑↓ 换一种。${s.scanOff ?? ''}`,
      },
    };
  return {
    dropStep,
    confirm: false,
    toast: { tone: 'info' as const, title: `收款方式换成了「${s.now.label}」`, body: s.scanOn ? '扫码通道查到是开着的：回车进「等待扫码」' : (s.scanOff ?? undefined) },
  };
}

/**
 * 收款时按 ⌥ / Alt + 数字、⌥N 怎么办（需求方 2026-12-01「修」：收款收到一半按 ⌥数字 被全局快捷键切走）。
 * 收款时一律不切走（已收的几笔还没结账，切走就没了；扫码已经扣了钱的那笔会变成「收了钱没入账」）：
 * ⌥1–⌥9 选第几种收款方式（同旧版买单对话框里的肌肉记忆；编号按新版收款方式的顺序）；⌥N（系统通知页）只提示。
 * 收银台结账流程（店主 2026-12-17，SY2）：⌥ 数字只对应底部那一排，中栏收款明细展开着也一样（原来展开时照明细按钮加第几种，
 * 底部按钮上写的「2 人民币现金」就成了「加一笔支付宝」）；⌥0 是底部那一排没有的「更多方式」（团购券、券抵扣、优惠、公司承担、其他），收款时不打开全部功能。
 * 收齐了正在核对（reviewing）时不换方式：已记的几笔照样结清，要改先 Esc 回去。
 * 返回 pick = 选这一种；more = 打开更多方式；text = 不切也不选，提示这一句
 */
export function payAltKey(
  k: string,
  s: { methods: PayMethods; payStep: PayStep | null; busy: boolean; locked: boolean; asking: string | null; reviewing?: boolean },
): { pick: number } | { more: true } | { text: string; body?: string } {
  const stay = '正在收款，没有切走：已收的几笔还没结账，切走就没了';
  if (k === 'N') return { text: '正在收款：⌥N 先不去系统通知', body: `${stay}。先结清，或按 Esc 退回账单再按` };
  if (s.busy) return { text: '正在结账，稍等', body: stay };
  if (s.locked) return { text: '这一笔结账结果待确认', body: '先点结账区的「查回结果」，或在中栏「结果待确认」里处理，再换收款方式' };
  if (s.asking) return { text: `正在「${s.asking}」`, body: '先回车或 Esc 结束这一步，再换收款方式' };
  if (s.payStep) return { text: s.payStep.kind === 'scan' ? '正在等扫码，没有换方式' : `正在等 ${s.payStep.label} 收款，没有换方式`, body: '先收完这一笔，或按 Esc 改金额再换' };
  if (s.reviewing) return { text: '已经收齐，正在核对，没有换方式', body: '回车按已记的几笔结清；要改收款先按 Esc 回去' };
  if (k === '0') return { more: true };
  const i = Number(k) - 1;
  const m = s.methods.list[i];
  if (!m) return { text: `收款方式只有 ${s.methods.list.length} 种`, body: `⌥1–⌥${s.methods.list.length} 选第几种；${stay}` };
  const off = s.methods.offOf(m);
  if (off) return { text: `「${m.label}」现在不能用，没有换`, body: off };
  return { pick: i };
}

/**
 * 没在收款、就地正问着一句时按 ⌥ / Alt + 数字、⌥N：不跳页，提示先答完；没问着返回 null，照全局的规矩跳。
 * F8 问「怎么收」时按 Alt+2（收款时那是现金），原来页面跳走、手里的单放下，问句还留着（试营业前排查，2026-12-31）
 */
export const askAltKey = (ask: { title: string; options?: readonly unknown[] } | null): { title: string; body: string } | null =>
  ask && {
    title: `正在问「${ask.title}」，没有换页`,
    body: `${ask.options?.length ? '选第几项直接按数字，不用按 ⌥ / Alt' : '先答完按回车'}；不办了按 Esc，再换页`,
  };

export type MidTab = 'lines' | 'trail' | 'hist';
export const TRAIL_LABELS: Record<string, string> = {
  checkin: '开牌',
  swap: '换牌',
  join: '加入同行',
  leave: '退出同行',
  post: '加单',
  void: '退项',
  close: '结账',
  ticket: '票种',
  reopen: '反结账',
  incident: '异常',
  discount: '打折',
  deposit: '押金',
  guest: '客人',
  refund: '退款',
  request: '申请',
  lock: '锁',
  adjust: '整单调整',
};
export type Mate = {
  visitId: number;
  tagCode: string;
  label: string;
  amountCents: number;
  lineCount: number;
  merged?: boolean;
  /** 团队的主手牌（CX79）；不是团队的为空 */
  master?: boolean;
  /** 已办团员离场、等团队一起结账的（CX79） */
  teamLeft?: boolean;
};
/** 消费明细里门票那一行的「行号」（门票不是明细，没有真的行号；照 demo 能用 ↑↓ 选中） */
export const TICKET_LINE = -1;
/** 在门票那一行上按退项时的提示（照 demo；8.3.32 起打折、赠送、改价走门票那一问） */
export const TICKET_GUARD = '门票按票种和在店时长算，不能退项';
/** 就地问一句（照 demo）：在命令栏上面出一块，选一项或敲一句，回车确定，Esc 取消 */
type AskOpt = { label: string; sub?: string; value: string };
export type Ask = {
  title: string;
  prompt: string;
  options?: AskOpt[];
  placeholder?: string;
  /** 什么都没敲就回车时用的值 */
  fallback?: string;
  /**
   * 这一句里滴卡（读卡器、本机桥）怎么办（需求方 2026-12-01「敲手牌号的地方都认刷卡」）：
   * tag = 问的是牌号（换牌的新牌、转项、并单），滴到的牌号直接当敲的牌号回车；
   * option = 选项就是几张手牌（代付、没收回的是哪张），滴到的牌选上那一项；
   * off = 这一句可能要扫别的码（会员卡号、团购券码），读卡器打的字照常进框，不认刷卡；
   * 不写 = 问的是金额、原因、备注，滴卡不读、卡号不进框，只提示先结束这一步
   */
  swipe?: 'tag' | 'option' | 'off';
  /** 问的那一句下面跟着敲的字变的一行（前台体验 07：F4 减免敲了金额当场写减免后的应收）；不写就没有这一行 */
  live?: (text: string) => string;
  /** 同 deskKit 的 Ask.tooShort：敲的字不够 2 个时留在这一问、提示这一句 */
  tooShort?: string;
  resolve: (v: string | null) => void;
};

/**
 * 数字键选一项要等多久再选（毫秒）。读卡器打卡号时有字会先进页面（见 deskCard.ts「漏进页面的字」：快的读卡器前三个字，
 * 慢的读卡器整串），卡号里的 1–9 不能当成「选第几项」：按了数字先等一下，这段时间里又来了别的键就不选（那是读卡器在打），
 * 人按的回车马上选；读卡器的回车被 deskCard 拦下、页面 restore 时作废。
 * 要比 deskCard 认慢读卡器的字间隔（SWIPE_SLOW_GAP_MS，120 毫秒）长出一截：慢读卡器最后一个字是数字时，
 * 它后面那次回车最晚 120 毫秒到，得赶在「选上」之前。人按一个数字等 0.2 秒感觉不出来
 */
export const PICK_DELAY_MS = 200;

/** 数字键选一项：等 PICK_DELAY_MS 再选；又来了别的键 cancel，回车 flush（马上选） */
export function createDeferredPick(delayMs = PICK_DELAY_MS) {
  let pending: { id: ReturnType<typeof setTimeout>; run: () => void } | null = null;
  const cancel = () => {
    if (pending) clearTimeout(pending.id);
    pending = null;
  };
  return {
    schedule(run: () => void) {
      cancel();
      const go = () => {
        pending = null;
        run();
      };
      pending = { id: setTimeout(go, delayMs), run: go };
    },
    cancel,
    /** 有等着的就马上选，返回 true；没有返回 false */
    flush(): boolean {
      const p = pending;
      if (!p) return false;
      clearTimeout(p.id);
      p.run();
      return true;
    },
  };
}
export type DeferredPick = ReturnType<typeof createDeferredPick>;

/**
 * 这时候滴卡读不读：返回一句话就是不读（卡号不进框、读卡器的回车不跑，只提示这句话）；null 照常读。
 * 收款、单项操作、补单台、就地问金额 / 原因时都不读，免得卡号打进金额框、回车把这一步确认掉
 */
export function swipePausedText(s: { ask: Ask | null; paying: boolean; lineOp: boolean; supplement: boolean }): string | null {
  if (s.ask) return s.ask.swipe === 'tag' || s.ask.swipe === 'option' ? null : `正在「${s.ask.title}」：这一步不认刷卡，卡号没有打进框里；先回车或 Esc 结束这一步再刷`;
  if (s.paying) return '正在收款：刷卡没有读，卡号也没有打进金额框；要加手牌先按 Esc 退回账单再刷';
  if (s.lineOp) return '正在做单项操作：刷卡没有读；先回车或 Esc 结束这一步再刷';
  if (s.supplement) return '补单台开着：刷卡没有读；先按 Esc 关掉补单台再刷';
  return null;
}

/** 问的是几张手牌（ask.swipe = option）时，滴到的牌对上哪一项（选项的 label 是牌号） */
export const swipeOption = (ask: Ask, code: string) => ask.options?.find((o) => o.label === code) ?? null;
/** 登记在账单上的团购券（8.3.34 I19，cashierDeskGroupBuy.tsx）：amount 是此刻抵的（服务端按账单算），problem 有值的要先撤掉才能结账 */
export type StagedCoupon = {
  holdId: number;
  visitId: number;
  tagCode: string;
  platform: CouponPlatform;
  code: string;
  dealName: string;
  amount: number;
  faceCents: number;
  coverText: string;
  problem: string | null;
  /** 在平台验过券、核销了的 */
  verified: boolean;
  /** CX100：团员离场时抵过、等团队一起结账的，不能撤 */
  fixed?: boolean;
  /** CX100：正在按团员结账显示：这次收的已经减掉它，不在收款里另带一笔 */
  leaving?: boolean;
};
/** 整单减免：先记在这一单上，收款时变成一笔「优惠 / 免单」（要授权） */
/** 整单调整（8.3.30 I17）：服务端记好的那一条（记的时候已授权），收款时自动带成一笔优惠 */
export type StagedReduce = { key: string; amount: number; reason: string; adjustmentId: number; approverName: string };
/** 收款时等扫码或等 POS 的那一步 */
/**
 * refRequired：交易号 / 参考号必填。第三方支付 1205-16（店主 2026-12-05）起必填；收银台改版 CX73（店主 2026-12-07）起 POS 机的参考号、
 * 手工登记的微信 / 支付宝的单号也必填（每天导出对账）。method：这一步记成哪种收款（POS 机、第三方支付记银行卡；微信、支付宝照原样）
 */
/** push：「POS机」这一步能推单到通联 POS（cashierDeskPos.tsx，docs/ALLINPAY.md 第 7 节）：空着回车推金额，输了参考号照旧手工登记 */
export type PayStep = { kind: 'scan' | 'pos'; label: string; amount: number; refRequired?: boolean; method?: 'bank_card' | 'wechat' | 'alipay'; push?: boolean };

/**
 * 收款时要收银员看一眼的那一句（店主 2026-12-17，SY1 / SY2：照注意力就地写）：写在结账区按钮正上方，不弹到屏幕顶上。
 * confirm = 再按一次回车才收（按钮上也写「确认用「X」收」）；action = 旁边给一个「去办」（会员卡不够时的「去充值」）。
 * 离开收款、换收款方式、改输入框、下一次回车都会清掉
 */
export type PayNote = { tone: 'confirm' | 'info' | 'error'; title: string; body?: string; action?: { label: string; run: () => void } };

/** 次卡这次抵多少：权益里选的每张卡各抵几次，按柚子同一个算法分好；一张都没选上是 null */
export function countCardOf(p: CheckoutPreview | undefined, activeUses: Record<number, number>) {
  const picked = (p?.countCards ?? []).filter((c) => c.coverable > 0 && (activeUses[c.cardId] ?? 0) > 0);
  if (!picked.length) return null;
  const alloc = allocateCountCards(
    picked.map((c) => ({ cardId: c.cardId, itemIds: c.itemIds, ticketTypeIds: c.ticketTypeIds, uses: activeUses[c.cardId]! })),
    p?.countCardLines ?? [],
  );
  const short = alloc.find((a) => a.units.length < (activeUses[a.cardId] ?? 0));
  return {
    amount: alloc.reduce((sum, a) => sum + a.amount, 0),
    payments: alloc.map((a) => ({ method: 'count_card' as const, cardId: a.cardId, uses: activeUses[a.cardId]!, amount: a.amount })),
    problem: short ? `${picked.find((c) => c.cardId === short.cardId)?.name ?? '次卡'}这次只能抵 ${short.units.length} 次（别的卡已经抵了同样的项目）` : null,
    names: picked.map((c) => `${c.name} × ${activeUses[c.cardId]}`).join('、'),
  };
}
export type CountCardPick = ReturnType<typeof countCardOf>;

/** 命令栏直接加项目：只有不用选技师、只有一个价格档的项目能直接加；别的进补单台 */
export const itemDirect = (i: ServiceItem) => !i.technicianRequired && i.prices.length <= 1;

/** 收款行在小票和结账区里怎么叫：押着的钱抵的那一笔（带押金单号，不看备注写了什么，#537）押金写「押金抵扣」、预付写「预付抵扣」，港元写「港元」 */
export const rowLabel = (r: { method: CheckoutMethod; hkd: boolean; deposit?: string; depositKind?: TagDepositKind }) =>
  r.deposit ? `${(r.depositKind ?? 'deposit') === 'deposit' ? '押金' : '预付'}抵扣（${CHECKOUT_METHOD_LABELS[r.method]}）` : r.method === 'cash' && r.hkd ? '港元' : CHECKOUT_METHOD_LABELS[r.method];

/**
 * 收银台结账区（分笔清单、核对清单）里一笔怎么叫（店主 2026-12-17，SY3）：照收款时按的那个按钮（via：人民币现金、POS机、第三方支付、会员卡……），
 * 记账类别和按钮不一样的（POS机、第三方支付记银行卡）后面写一句「记银行卡」；扫码到账的写「扫码 · 微信」。押金抵扣、港元、自动带上的几笔照 rowLabel。
 * 打印的小票、右边预结小票、日报都还照 rowLabel（记账的叫法）
 */
export function payRowName(r: { method: CheckoutMethod; hkd: boolean; deposit?: string; depositKind?: TagDepositKind; via?: string; payTx?: unknown }): { name: string; books: string | null } {
  if (r.deposit || (r.method === 'cash' && r.hkd)) return { name: rowLabel(r), books: null };
  if (r.payTx) return { name: r.method === 'bank_card' ? 'POS 刷卡' : `扫码 · ${CHECKOUT_METHOD_LABELS[r.method]}`, books: null };
  const name = r.via ?? CHECKOUT_METHOD_LABELS[r.method];
  return { name, books: r.method === 'bank_card' && name !== CHECKOUT_METHOD_LABELS.bank_card ? `记${CHECKOUT_METHOD_LABELS.bank_card}` : null };
}

/**
 * 底部收款方式那一排没有的（SY2）：「⌥0 更多方式」里选，加一笔以后到中栏收款明细里填原因、授权。应收还没取到不能加。
 * 优惠 / 免单、团购券、券只留一个入口（店主 2026-12-17，SY5「照推荐只留一个入口」）：F4 减免（整单免掉也在 F4）、F11 团购券、
 * 「权益」里的会员券和敲的券码，收款时不再从这里加（cashierDeskPerks.ts）
 */
export const MORE_PAY_METHODS = ['company', 'other'] as const satisfies readonly CheckoutMethod[];
export function morePayOptions(s: { ready: boolean }) {
  const sub: Record<(typeof MORE_PAY_METHODS)[number], string> = {
    company: '公司内部承担，值班经理当场授权',
    other: '别的收款方式，要写备注',
  };
  return MORE_PAY_METHODS.map((m) => ({ method: m, label: CHECKOUT_METHOD_LABELS[m], sub: sub[m], off: s.ready ? null : '应收还没取到，稍等' }));
}

/** 速查：敲的牌号不在店里时，这张牌现在怎样（空着、锁着、今天结过哪几单） */
export function lookupInfoOf(lookup: string | null, tags: BoardTag[], histRows: CheckoutSummary[]) {
  const t = lookup ? tags.find((y) => y.code === lookup) : undefined;
  const blocked = t ? tagBlockedText(t) : null;
  return {
    status: !t ? '库里没有这张牌' : t.visit ? '在店' : t.locked ? '锁着' : t.serviceStatus !== 'normal' ? TAG_SERVICE_LABELS[t.serviceStatus] : !t.active ? '停用' : '空着，可以发',
    facts: t
      ? ([
          ['哪个区', ZONE_LABELS[t.zone].title],
          ['柜型', t.kind === 'vip' ? `VIP 柜（${t.vipLevel ?? ''} 级）` : '普通柜'],
          ['现在能不能发', blocked ?? (t.visit ? '在店里用着' : '能发')],
          ['今天结过几单', `${histRows.filter((h) => lookup !== null && h.tagCodes.includes(lookup)).length} 单`],
        ] as [string, string][])
      : [],
    bills: histRows.filter((h) => lookup !== null && h.tagCodes.includes(lookup)),
  };
}
export type LookupInfo = ReturnType<typeof lookupInfoOf>;

/**
 * 发放签赠（同旧版收银台账单上的「发放签赠」）：发给这张手牌上的会员，签赠框里不用再找人、也换不了人。
 * 散客是 null；冻结的会员照样列出来，签赠框里写明不能发（usable = false）
 */
export function giftMemberOf(v: Pick<VisitDetail, 'member' | 'memberGrade'>): GiftMemberOption | null {
  const m = v.member;
  if (!m) return null;
  return { id: m.id, memberNo: m.memberNo, name: m.name, phone: m.phone, grade: v.memberGrade?.grade ?? 0, usable: m.status === 'active' };
}

/** 签赠券的来历（同旧版收银台权益里那一行）：渠道 · 发放人 · 授权人 · 事由；缺的那一项不出空段 */
export const giftOriginText = (g: { channel: string; issuerName?: string | null; authorizerName?: string | null; reason?: string | null }) =>
  [g.channel, g.issuerName ? `发放 ${g.issuerName}` : '', g.authorizerName ? `授权 ${g.authorizerName}` : '', g.reason ?? ''].filter(Boolean).join(' · ');

/**
 * 这一行明细这个账号此刻能不能作废、转走（规矩同旧版的作废与转单，以服务端为准）：
 * 有「前台更正」的随时可以；别的只能动自己在规定分钟内挂的（按服务器时间）
 */
export function lineFixable(line: Pick<BillLine, 'postedById' | 'postedAt'>, o: { staffId: number; now: number; selfMinutes: number; canCorrect: boolean }): boolean {
  if (o.canCorrect) return true;
  return line.postedById === o.staffId && (o.now - Date.parse(line.postedAt)) / 60_000 <= o.selfMinutes;
}

/** 转项转哪几行：选中的这一行，加上挂在它上面、还没退的加料（加料跟着主菜走，不能单独转） */
export const moveSetOf = (line: BillLine, lines: readonly BillLine[]): BillLine[] => [line, ...lines.filter((l) => l.status === 'active' && l.addonOf === line.id)];

/** 撤下备注：这个账号能撤哪几条（同旧版：没撤下的、自己写的，或有「前台更正」） */
export const removableRemarks = (remarks: readonly VisitRemark[], staffId: number, canCorrect: boolean): VisitRemark[] =>
  remarks.filter((r) => !r.removed && (canCorrect || r.createdById === staffId));

/**
 * 备注的操作编号（同旧版备注板）：没收到结果时原样再记一次（同一张牌、同范围、同标签、同内容）沿用上次的编号，服务端只记一条；
 * 内容变了就换新编号。记成功以后由调用方清掉
 */
export function remarkKeyFor(prev: { sig: string; key: string } | null, sig: string, fresh: () => string): { sig: string; key: string } {
  return prev && prev.sig === sig ? prev : { sig, key: fresh() };
}

/**
 * 收、退押金之前先说明为什么办不了（同旧版押金框：要「前台挂账」权限，店里要求先开班时要先开班）；能办是 null。
 * 只是事先说明，服务端照样核对。what：外出（锁牌收预付）也走这一道，说的是「办外出」，不提押金（试营业前排查，2026-12-31）
 */
export function depositBlock(
  canOperate: boolean,
  shift: { required: boolean; loading: boolean; ready: boolean; mayOpen?: boolean; checkMessage?: string | null },
  what = '收、退押金',
): { title: string; body?: string } | null {
  if (!canOperate) return { title: `这个账号不能${what}`, body: '要有「前台挂账」权限的同事办' };
  if (!shift.required || shift.ready) return null;
  if (shift.mayOpen === false) return { title: `这个账号不能${what}`, body: '要当班收银的同事办：请客人带手牌到收银台' };
  if (shift.loading) return { title: `正在查班次，稍等再${what}` };
  if (shift.checkMessage) return { title: shift.checkMessage, body: '请到交班页重试' };
  return { title: '还没开班', body: `${what}要先开班：按 F12 进收款时在中间开班，或敲 /交班 去交班页开班` };
}

/**
 * 单项操作这一项此刻能不能做（同旧版账单行上的「作废」「打折」按钮：灰着并写明原因）；能做是 null。
 * 退项：餐饮的菜照退菜的规矩（小额直接退，超过的服务端回 VOID_NEEDS_GRANT 再当场授权，不在这里拦）；别的要「前台更正」，或是自己在规定分钟内挂的（见 lineFixable）。
 * 赠送、打折、改价、恢复原价：要有结账权限。只是事先说明，服务端照样核对
 */
export function lineOpBlock(kind: 'free' | 'rate' | 'price' | 'void' | 'restore' | 'waive', o: { dining: boolean; fixable: boolean; canDiscount: boolean; selfMinutes: number }): string | null {
  if (kind === 'void') return o.dining || o.fixable ? null : `超过 ${o.selfMinutes} 分钟或不是你登记的：要有「前台更正」权限的值班经理退`;
  if (o.canDiscount) return null;
  return kind === 'waive' ? '这个账号没有结账权限，不能免房费：请值班经理处理' : '这个账号没有结账权限，不能赠送、打折、改价：请值班经理处理';
}

/** 这个账号能用的命令（命令表里带 need 的要有那个权限） */
export const cmdsFor = (can: (p: Permission) => boolean): readonly Cmd[] => CMDS.filter((c) => !c.need || can(c.need));

type TicketedVisit = Pick<VisitDetail, 'status' | 'ticket'> & { bill: Pick<VisitDetail['bill'], 'amountCents' | 'discountCents'> };
/**
 * 账单上要另画的那一行预估门票：只有在店的手牌才画。结过账的，门票已经记在明细里了——原来照画，同一张门票两行、小计翻倍
 * （两台收银台开着同一张牌，另一台先结了；直接打开结过账的牌也一样。试营业前排查 2026-12-31）
 */
export const billTicketOf = (v: TicketedVisit): VisitDetail['ticket'] => (v.status === 'open' ? v.ticket : null);

/** 这张手牌的小计：明细 + 预估的门票与随票另收的餐费、娱乐费 − 门票折扣 − 单项折扣 */
export function billSubtotalOf(v: TicketedVisit): number {
  const t = billTicketOf(v);
  return v.bill.amountCents + (t ? t.amount + ticketExtraOf(t) - (t.discount?.discount ?? 0) : 0) - (v.bill.discountCents ?? 0);
}
