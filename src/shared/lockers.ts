// 柜况（8.1.49，docs/LOCKERS_V8149.md）：前台、值班经理看全店手牌柜此刻的状态（空闲 / 在用 / 锁定 / 暂停 / 维修 / 停用），按区分组计数；
// 另预留智能柜锁的接口（采购清单里还没有柜锁控制器，PENDING_DECISIONS D8）：控制器到货前接「没配」，开发、测试接模拟的。
// 手牌 = 柜子的钥匙（一牌一柜，柜号就是牌号，附录 A 的 747 个），所以柜况直接读手牌板，不另建柜子表。

import { tagArea, TAG_KIND_LABELS, ZONE_LABELS, type BoardTag, type TagKind, type TagZone } from './frontdesk';
import type { MasterTagBrief } from './master-tags';

/** 一个柜子此刻的状态：按这个顺序判断（在用优先——锁定、维修中的柜子里也可能还有客人） */
export const LOCKER_STATES = ['in_use', 'locked', 'repair', 'paused', 'inactive', 'free'] as const;
export type LockerState = (typeof LOCKER_STATES)[number];
export const LOCKER_STATE_LABELS: Record<LockerState, string> = {
  in_use: '在用',
  locked: '锁定',
  repair: '维修中',
  paused: '暂停使用',
  inactive: '停用',
  free: '空闲',
};

export function lockerState(t: Pick<BoardTag, 'visit' | 'locked' | 'serviceStatus' | 'active'>): LockerState {
  if (t.visit) return 'in_use';
  if (t.locked) return 'locked';
  if (!t.active) return 'inactive';
  if (t.serviceStatus === 'repair') return 'repair';
  if (t.serviceStatus === 'paused') return 'paused';
  return 'free';
}

export interface LockerGroup {
  /** 分组键：男宾普通 A 区 = male:normal:A；VIP 按等级 = male:vip:3 */
  key: string;
  zone: TagZone;
  kind: TagKind;
  title: string;
  tags: BoardTag[];
  counts: Record<LockerState, number>;
}

const emptyCounts = (): Record<LockerState, number> => ({ in_use: 0, locked: 0, repair: 0, paused: 0, inactive: 0, free: 0 });

/** 按「男宾 / 女宾 × 普通柜按区 / VIP 柜按等级」分组；板上的顺序已经排好，组按第一次出现的顺序 */
export function groupLockers(tags: readonly BoardTag[]): { groups: LockerGroup[]; total: Record<LockerState, number> } {
  const groups = new Map<string, LockerGroup>();
  const total = emptyCounts();
  for (const t of tags) {
    const area = t.kind === 'vip' ? String(t.vipLevel ?? 0) : tagArea(t.code) || '—';
    const key = `${t.zone}:${t.kind}:${area}`;
    let g = groups.get(key);
    if (!g) {
      const zone = ZONE_LABELS[t.zone].title;
      const title = t.kind === 'vip' ? `${zone} VIP 第 ${t.vipLevel} 级` : `${zone}${TAG_KIND_LABELS.normal} ${area} 区`;
      g = { key, zone: t.zone, kind: t.kind, title, tags: [], counts: emptyCounts() };
      groups.set(key, g);
    }
    const s = lockerState(t);
    g.tags.push(t);
    g.counts[s] += 1;
    total[s] += 1;
  }
  return { groups: [...groups.values()], total };
}

// ───────────────────────── 智能柜锁（预留接口） ─────────────────────────

/** 接哪种控制器：none 没配（默认，开柜按钮不显示）；mock 模拟（开发、测试）；http 本机的柜锁桥（厂家协议由桥翻译，见文档第 3 节） */
export const LOCKER_DRIVERS = ['none', 'mock', 'http'] as const;
export type LockerDriverKind = (typeof LOCKER_DRIVERS)[number];

/** 控制器报上来的一个柜门的状态；控制器不支持查询时 doorOpen 为 null */
export interface LockerDoor {
  code: string;
  doorOpen: boolean | null;
  /** 控制器认不认得这个柜号（没接线、编号表里没有） */
  known: boolean;
}

/**
 * 控制器能做的事（LOCKER_CAPABILITIES，文档第 6、7、9 节）：open 远程开柜、doors 查柜门、card 发卡器（读、写、清 M1 手牌）、
 * select 自选柜（手机柜：列出谁占着哪个、远程开一个、释放）、sync 衣柜锁模式同步与对账（泰格 V4.0：进场解锁、离场关锁、查状态与芯片号）。
 * 单机电池锁开不了远程，只有前台的发卡器：配 card；泰格 V4.0 联网衣柜锁配 open,sync（有手机柜再加 select）。
 */
export const LOCKER_CAPABILITIES = ['open', 'doors', 'card', 'select', 'sync'] as const;
export type LockerCapability = (typeof LOCKER_CAPABILITIES)[number];

export interface LockerControllerInfo {
  driver: LockerDriverKind;
  /** 能不能远程开柜 */
  canOpen: boolean;
  /** 能不能查柜门开着没有 */
  canDoors: boolean;
  /** 有没有发卡器（读、写、清手牌） */
  canCard: boolean;
  /** 能不能看、开、释放自选柜（手机柜） */
  canSelect: boolean;
  /** 能不能与锁具后台双向同步衣柜开锁/关锁状态与芯片号（泰格 V4.0） */
  canSync: boolean;
}

/** 一张手牌能开的一把锁：衣物柜、手机柜、其他（鞋柜等）。手牌号 → 哪几把锁由柜锁桥的对照表定 */
export const LOCKER_LOCK_KINDS = ['clothes', 'phone', 'other'] as const;
export type LockerLockKind = (typeof LOCKER_LOCK_KINDS)[number];
export const LOCKER_LOCK_KIND_LABELS: Record<LockerLockKind, string> = { clothes: '衣物柜', phone: '手机柜', other: '其他' };

export interface LockerCardLock {
  kind: LockerLockKind;
  no: string;
}

/** 发卡器读到的卡 */
export interface LockerCardRead {
  /** 读到了没有（没放卡、读不出来为 false，原因在 message） */
  ok: boolean;
  /** M1 芯片号（去掉分隔符、转大写，与手牌绑的芯片号同一种写法） */
  uid: string | null;
  /** 卡里写的手牌号（空白卡为 null） */
  code: string | null;
  locks: LockerCardLock[];
  message: string;
}

/** 写卡、清卡的结果 */
export interface LockerCardResult {
  ok: boolean;
  /**
   * 结果待确认（Codex 审查 f8b2853）：柜锁桥没回答（超时、断线、5xx），读回核对也没对上——卡可能已经写了、清了，
   * 把卡放回发卡器读卡核对；没写成再写一次（写同一张卡没坏处）。不能当成「没写成」
   */
  uncertain: boolean;
  uid: string | null;
  message: string;
}

/** 读卡的回答：卡上的内容 + 这个芯片号绑的是哪张手牌（按 hand_tags.card_uid）或哪张万能卡 */
export interface LockerCardReadView extends LockerCardRead {
  tag: { id: number; code: string } | null;
  masterTag?: MasterTagBrief | null;
  /** 卡里写的柜号与芯片号绑的手牌对不上 */
  mismatch: boolean;
}

/** 写卡、清卡的原因（必填，记审计）；常用的几句 */
export const LOCKER_CARD_REASONS = ['补发手牌', '手牌失灵重写', '新手牌初始化', '退牌回收', '作废'] as const;

export interface LockerOpenResult {
  code: string;
  opened: boolean;
  /**
   * 结果待确认（Codex 审查 f8b2853）：柜锁桥没回答（超时、断线、5xx），能查柜门的也没查出来——柜门可能已经开了，
   * 要到柜前确认；不能当成「没开」
   */
  uncertain: boolean;
  /** 控制器的回话（失败时写原因） */
  message: string;
}

/** 远程开柜的原因（必填，记审计）；常用的几句 */
export const LOCKER_OPEN_REASONS = ['客人忘带手牌', '手牌失灵', '清洁、检修', '客人遗留物品'] as const;

/**
 * 写卡、清卡结果待确认时页面记下的那一次（Codex 审查 34a7c87，docs/LOCKERS_V8149.md 第 6.4 节）：
 * 桥没回答、浏览器没收到门店系统的回话（超时、断网、5xx，包括写审计出错）都可能已经写了、清了，
 * 发请求以前记在本机，没有结论就留着，读卡核对出结论才去掉；不能当成没做。
 */
export type LockerCardPending =
  /** 写卡：写之前读到的那张卡的芯片号 + 要写成的柜（Codex 审查 307b2f4：要认准是哪一张卡） */
  | { id: string; op: 'write'; code: string; uid: string; storeId: number; at: string }
  /** 清卡：清之前读到的那张卡的芯片号 */
  | { id: string; op: 'clear'; uid: string; storeId: number; at: string };

/** 读卡核对出「确实做成了」的那一条（只认做成了的证据：读回没变不能断定没做——桥可能还在做，Codex 审查 b446d09） */
export interface LockerCardCheck {
  id: string;
  text: string;
}

/**
 * 读到一张卡以后，哪些待核对的确定做成了（都要是同一张芯片号：别的卡早就写成同一个柜也不算，Codex 审查 307b2f4）：
 *   · 写卡：读到的就是那张卡、卡里写的就是那个柜 → 写成了；
 *   · 清卡：读到的就是那张卡、是空白 → 清成了。
 * 别的都不下结论、记录留着：卡里还是原样，可能原来那次还在桥里没做完（之后会生效），也可能放的不是刚才那张卡；
 * 核对过了（比如已经重写、重清成功，或卡找不到了）由人点「已核对」去掉。
 */
export function settleLockerCardPending(list: readonly LockerPending[], read: Pick<LockerCardRead, 'ok' | 'uid' | 'code'>): LockerCardCheck[] {
  if (!read.ok) return [];
  const out: LockerCardCheck[] = [];
  for (const p of list) {
    if (!p.uid || read.uid !== p.uid) continue;
    if (p.op === 'write') {
      if (read.code === p.code) out.push({ id: p.id, text: `核对：芯片号 ${p.uid} 的卡里是柜 ${p.code}，写成了` });
    } else if (p.op === 'clear' && read.code === null) {
      out.push({ id: p.id, text: `核对：芯片号 ${p.uid} 已清成空白` });
    }
  }
  return out;
}

// ───────────────────────── 自选柜（手机柜，店主 2026-11-27，文档第 7 节） ─────────────────────────

/**
 * 一个自选柜（手机柜）此刻的样子，柜锁桥经锁的网络报上来（POST /select/list）。客人自己挑空柜、刷手牌锁上；
 * 一张手牌只能占一个，别的柜都开不了——这条由锁的网络自己拦（GK2），门店系统负责看得见、标异常、释放。
 */
export interface LockerSelectSlot {
  /** 柜号（如 P012） */
  no: string;
  /** 占着它的手牌的芯片号；空闲为 null */
  uid: string | null;
  /** 柜门开着没有；锁报不了为 null */
  doorOpen: boolean | null;
  /** 从什么时候占着（锁报不了为 null） */
  since: string | null;
}

/** 桥报了芯片号却不像芯片号：记成这个（占着、不认得），释放时不带芯片号 */
export const LOCKER_UID_UNREADABLE = '无法识别';

/**
 * 要人处理的情况：
 *   · multi：同一张手牌占了两个以上（违反一牌一柜：锁的网络没拦住，或者有柜没释放）；
 *   · returned：占着它的手牌已经退了（没有在店的来访单）：要释放，不然下一位拿到这张牌的客人能开；
 *   · unknown：芯片号没绑本店的手牌（外来的卡、还没绑芯片号的牌）。
 */
export const LOCKER_SELECT_ISSUES = ['multi', 'returned', 'unknown'] as const;
export type LockerSelectIssue = (typeof LOCKER_SELECT_ISSUES)[number];
export const LOCKER_SELECT_ISSUE_LABELS: Record<LockerSelectIssue, string> = { multi: '一牌多柜', returned: '已退牌还占着', unknown: '不认得的卡' };

/** 占着自选柜的那张手牌（按 hand_tags.card_uid 找）与它此刻的来访单 */
export interface LockerSelectHolder {
  tagId: number;
  /** 手牌号（就是衣物柜号） */
  code: string;
  /** 在店的来访单；退了牌为 null */
  visitNo: string | null;
}

export interface LockerSelectView extends LockerSelectSlot {
  holder: LockerSelectHolder | null;
  issue: LockerSelectIssue | null;
}

/** 给每个自选柜配上占着它的手牌、标出要处理的情况（顺序照桥报的） */
export function analyzeSelectSlots(slots: readonly LockerSelectSlot[], holders: ReadonlyMap<string, LockerSelectHolder>): LockerSelectView[] {
  const held = new Map<string, number>();
  for (const s of slots) if (s.uid) held.set(s.uid, (held.get(s.uid) ?? 0) + 1);
  return slots.map((s) => {
    if (!s.uid) return { ...s, holder: null, issue: null };
    const holder = holders.get(s.uid) ?? null;
    const issue: LockerSelectIssue | null = (held.get(s.uid) ?? 0) > 1 ? 'multi' : !holder ? 'unknown' : !holder.visitNo ? 'returned' : null;
    return { ...s, holder, issue };
  });
}

/** 远程开自选柜、释放自选柜的结果；uncertain 同发卡器：桥没回答、再列一次也没看出来，不能当成没做 */
export interface LockerSelectResult {
  no: string;
  ok: boolean;
  uncertain: boolean;
  message: string;
}

/** 释放手机柜结果待确认时页面记下的那一次（同 LockerCardPending：发请求以前记在本机，列表核对出结论才去掉） */
export interface LockerSelectPending {
  id: string;
  op: 'release';
  no: string;
  /** 释放的是哪张手牌占着的；页面没看到芯片号为 null */
  uid: string | null;
  storeId: number;
  at: string;
}

/** 本机记着的待核对的柜锁操作：发卡器写卡、清卡与释放手机柜 */
export type LockerPending = LockerCardPending | LockerSelectPending;

/**
 * 列出手机柜以后，哪些「释放」确定做成了（只看在这次释放之后才发出的查询：askedAt 晚于记下的时间，两个都是本机的钟）：
 * 柜子空了、换成别的手牌占着 → 释放了。还是那张手牌占着的不下结论、记录留着（原来那次可能还在桥里没做完，同 settleLockerCardPending）；
 * 没记芯片号、柜子又被占着的也不下结论。
 */
export function settleLockerSelectPending(list: readonly LockerPending[], slots: readonly LockerSelectSlot[], askedAt: string): LockerCardCheck[] {
  const out: LockerCardCheck[] = [];
  for (const p of list) {
    if (p.op !== 'release' || Date.parse(askedAt) <= Date.parse(p.at)) continue;
    const slot = slots.find((x) => x.no === p.no);
    if (!slot) continue;
    if (slot.uid === null || (p.uid && isOtherHolder(slot.uid, p.uid))) out.push({ id: p.id, text: `核对：手机柜 ${p.no} 已经释放了` });
  }
  return out;
}

/**
 * 柜子现在被「另一张」手牌占着（原来那张一定放掉了）：要是认得出的、不同的芯片号才算；
 * 桥报的认不出（LOCKER_UID_UNREADABLE）可能还是原来那张，不能当证据（Codex 审查 38bdb98）
 */
export function isOtherHolder(now: string, before: string): boolean {
  return now !== before && now !== LOCKER_UID_UNREADABLE;
}

/**
 * 释放前核对（Codex 审查 38bdb98）：点「释放」那一刻看到的是谁占着（snapshot），点确认时列表刷新过了，还得是同一张才放；
 * 换了人、空了、柜子找不到都不放，请人重新看一眼。放的时候带这张芯片号，桥那边再核一道；
 * 芯片号认不出的不远程放：前后两张认不出的卡分不清，请人到柜前用管理卡处理。
 */
export function releaseTargetFor(snapshot: { no: string; uid: string | null }, current: Pick<LockerSelectSlot, 'no' | 'uid'> | null): { ok: true; uid: string } | { ok: false; reason: string } {
  if (!snapshot.uid) return { ok: false, reason: `手机柜 ${snapshot.no} 是空的，不用释放` };
  if (snapshot.uid === LOCKER_UID_UNREADABLE) return { ok: false, reason: `手机柜 ${snapshot.no} 上的芯片号认不出，门店系统核对不了是谁占着，请到柜前用管理卡处理` };
  if (!current || current.no !== snapshot.no) return { ok: false, reason: `列表里找不到手机柜 ${snapshot.no} 了` };
  if (current.uid !== snapshot.uid) return { ok: false, reason: current.uid ? `手机柜 ${snapshot.no} 现在换成芯片号 ${current.uid} 占着了` : `手机柜 ${snapshot.no} 已经空出来了` };
  return { ok: true, uid: snapshot.uid };
}

/**
 * 退牌后自动释放手机柜时给手牌标的预留（docs/LOCKERS_V8149.md 第 7.4 节）：「暂停使用」+ 说明以这几个字开头。
 * 预留着的手牌发不出去（暂停），也不许改芯片号、删除（Codex 审查 a116c5f）：不然芯片号挪到别的牌上发出去，
 * 还没核对清楚的那次释放可能放掉新客人的柜
 */
export const LOCKER_RELEASE_RESERVE_PREFIX = '正在自动释放手机柜';
export const isLockerReleaseReserved = (t: { serviceStatus: string; serviceNote: string | null }) => t.serviceStatus === 'paused' && !!t.serviceNote?.startsWith(`${LOCKER_RELEASE_RESERVE_PREFIX} `);

/** 远程开、释放自选柜的原因（必填，记审计）；常用的几句 */
export const LOCKER_SELECT_REASONS = ['客人忘带手牌', '客人已退牌', '手牌失灵', '一牌多柜', '清洁、检修'] as const;

// ───────────────────────── 泰格 V4.0 衣柜锁同步与对账（店主 2026-12-27，文档第 9 节） ─────────────────────────

/** 下发给泰格衣柜锁的目标模式：in 进场（手牌随时可开柜）；free 空闲（手牌不可开柜）；consumption 消费禁开（风控/催结账临时锁柜，手牌暂不可开） */
export const LOCKER_CLOTHES_MODES = ['in', 'free', 'consumption'] as const;
export type LockerClothesMode = (typeof LOCKER_CLOTHES_MODES)[number];
export const LOCKER_CLOTHES_MODE_LABELS: Record<LockerClothesMode, string> = {
  in: '进场（手牌可开）',
  free: '空闲（手牌关锁）',
  consumption: '消费禁开（暂锁）',
};

/** 下发同步状态 */
export const LOCKER_SYNC_STATUSES = ['idle', 'pending', 'synced', 'failed', 'uncertain'] as const;
export type LockerSyncStatus = (typeof LOCKER_SYNC_STATUSES)[number];
export const LOCKER_SYNC_STATUS_LABELS: Record<LockerSyncStatus, string> = {
  idle: '未同步',
  pending: '待同步',
  synced: '已同步',
  failed: '同步失败',
  uncertain: '结果待确认',
};

/** 泰格衣柜锁远端运行模式（runMode）：0 空闲 / 1 进场 / 2 消费 / 3 离场 */
export const LOCKER_REMOTE_MODES = ['free', 'in', 'consumption', 'out'] as const;
export type LockerRemoteMode = (typeof LOCKER_REMOTE_MODES)[number];
export const LOCKER_REMOTE_MODE_LABELS: Record<LockerRemoteMode, string> = {
  free: '空闲（关锁）',
  in: '进场（可开）',
  consumption: '消费锁定',
  out: '离场模式',
};

/** 泰格衣柜锁远端硬件运行状态（runStatus）：0 正常 / 1 通讯故障 / 2 锁具异常 */
export const LOCKER_REMOTE_RUN_STATUSES = ['ok', 'comm_fault', 'lock_fault'] as const;
export type LockerRemoteRunStatus = (typeof LOCKER_REMOTE_RUN_STATUSES)[number];
export const LOCKER_REMOTE_RUN_LABELS: Record<LockerRemoteRunStatus, string> = {
  ok: '正常',
  comm_fault: '通讯故障',
  lock_fault: '锁具异常',
};
/**
 * 泰格柜况几分钟以内报的才算数（试营业前排查，2026-12-31）：桥通着时每 5 分钟拉一次，三次都没报上就当不知道。
 * 网关掉线、桥拆掉以后库里还留着最后一次的「离线」，照它算的话整店的柜一直发不出去
 */
export const LOCKER_REMOTE_FRESH_MINUTES = 15;

export type LockerHealth = LockerRemoteRunStatus | 'missing' | 'stale' | 'disabled';
export type LockerReport = Pick<LockerSyncItemView, 'remoteRunStatus' | 'remoteReportedAt'>;

/** 只有这家店接了桥、且锁在有效期内明确报过好坏才算数。指令结果、模式、芯片号都不能代替回报。 */
export function lockerHealth(enabled: boolean, report: LockerReport | undefined, now: number): LockerHealth {
  if (!enabled) return 'disabled';
  const at = Date.parse(report?.remoteReportedAt ?? '');
  if (!Number.isFinite(at)) return 'missing';
  if (now - at >= LOCKER_REMOTE_FRESH_MINUTES * 60_000) return 'stale';
  return report?.remoteRunStatus ?? 'missing';
}

export function liveLockerStatus(health: LockerHealth): LockerRemoteRunStatus | null {
  return health === 'ok' || health === 'comm_fault' || health === 'lock_fault' ? health : null;
}

/**
 * 因为锁离线、锁具异常标「维修中」时的说明，都以这几句开头（柜况页红牌清池、发卡台、收银台离场收牌三处写，都从这里拿）。
 * 锁报正常了，只有这样标的才算「已修好待上架」；门坏、漏水报修的锁一直在线，不能跟着放回去（试营业前排查，2026-12-31）
 */
export const LOCKER_FAULT_NOTES = { triage: '红牌清池：泰格锁', issue: '发卡台检测到泰格锁', cashier: '收银台离场收牌检测到泰格锁' } as const;
export const lockerFaultNote = (from: keyof typeof LOCKER_FAULT_NOTES, fault: Exclude<LockerRemoteRunStatus, 'ok'>, done: string): string =>
  `${LOCKER_FAULT_NOTES[from]}${fault === 'comm_fault' ? '离线' : '具异常'}，${done}`;
export const isLockerFaultNote = (note: string | null | undefined): boolean => !!note && Object.values(LOCKER_FAULT_NOTES).some((prefix) => note.startsWith(prefix));

/** 泰格衣柜锁远端售卖状态（sellStatus）：1 未售卖 / 2 已售卖 / 3 禁用 */
export const LOCKER_REMOTE_SELL_STATUSES = ['unsold', 'sold', 'forbidden'] as const;
export type LockerRemoteSellStatus = (typeof LOCKER_REMOTE_SELL_STATUSES)[number];

/** 泰格衣柜锁远端手牌状态（handStatus）：0 无手牌 / 1 有手牌 */
export const LOCKER_REMOTE_HAND_STATUSES = ['absent', 'present'] as const;
export type LockerRemoteHandStatus = (typeof LOCKER_REMOTE_HAND_STATUSES)[number];

/** 触发衣柜同步或前台清洁标记的业务来源 */
export const LOCKER_SYNC_SOURCES = ['checkin', 'swap_in', 'swap_out', 'checkout', 'team_leave', 'pay_by_leave', 'cancel', 'manual', 'cleaned', 'dirty'] as const;
export type LockerSyncSource = (typeof LOCKER_SYNC_SOURCES)[number];
export const LOCKER_SYNC_SOURCE_LABELS: Record<LockerSyncSource, string> = {
  checkin: '前台开牌',
  swap_in: '换牌新柜',
  swap_out: '换牌旧柜',
  checkout: '结账离场',
  team_leave: '团员先走收牌',
  pay_by_leave: '代付离场收牌',
  cancel: '撤销来访',
  manual: '手动同步',
  cleaned: '前台已打扫',
  dirty: '待打扫',
};

/** 客人实际用过衣柜离场或前台巡场标脏后进入「待打扫」（不依赖泰格实体清洁卡，前台可自主刷新） */
export const LOCKER_DIRTY_SOURCES = ['checkout', 'team_leave', 'pay_by_leave', 'swap_out', 'dirty'] as const;

/**
 * 「待打扫」和「最近一次是谁动的锁」记在同一个字段（locker_sync_states.desired_source）：上一位走了还没打扫，又手动同步、又发出去再撤销，
 * 来源换成新的那一样，后面跟上这个记号，「待打扫」才不会被抹掉（试营业前排查，2026-12-31；不加列）。
 * 只有「已打扫」把它去掉；读来源一律走 parseLockerSource，接口里给的来源不带记号
 */
export const LOCKER_DIRTY_CARRY = ':dirty';
/** 写这几样来源时，原来还没打扫的要留着记号（别的来源要么本身就是待打扫，要么就是「已打扫」） */
export const LOCKER_CARRY_SOURCES = ['checkin', 'swap_in', 'cancel', 'manual'] as const satisfies readonly LockerSyncSource[];

export function parseLockerSource(raw: string | null | undefined): { source: LockerSyncSource | null; dirty: boolean } {
  if (!raw) return { source: null, dirty: false };
  const carried = raw.endsWith(LOCKER_DIRTY_CARRY);
  const source = (carried ? raw.slice(0, -LOCKER_DIRTY_CARRY.length) : raw) as LockerSyncSource;
  return { source, dirty: carried || (LOCKER_DIRTY_SOURCES as readonly string[]).includes(source) };
}

export function isLockerNeedsCleaning(input: { inStore: boolean; desiredSource: string | null }): boolean {
  return !input.inStore && parseLockerSource(input.desiredSource).dirty;
}

/** 传给柜锁桥的衣柜元数据（用于泰格 V4.0 拆分区号、四位编号、性别与可选 qrCode 卡号） */
export interface LockerClothesMeta {
  code: string;
  zone: TagZone;
  kind: TagKind;
  vipLevel?: number | null;
  cardUid?: string | null;
}

/** 柜锁桥设置衣柜进场/空闲模式的结果 */
export interface LockerModeResult {
  code: string;
  mode: LockerClothesMode;
  ok: boolean;
  uncertain: boolean;
  message: string;
}

/** 柜锁桥查询或泰格主动回调的单个衣柜远端状态 */
export interface LockerRemoteStatus {
  code: string;
  known: boolean;
  runMode: LockerRemoteMode | null;
  runStatus: LockerRemoteRunStatus | null;
  sellStatus: LockerRemoteSellStatus | null;
  handStatus: LockerRemoteHandStatus | null;
  cardUid: string | null;
  message?: string;
}

/** 衣柜同步异常类别：hardware_fault 锁具硬件离线或异常 / sync_error 下发失败或待确认 / mode_mismatch 泰格模式与在店状态不一致（泰格与柚子读卡器字节序不同且按柜号控制，不报芯片号差异） */
export type LockerSyncIssue = 'hardware_fault' | 'sync_error' | 'mode_mismatch';
export const LOCKER_SYNC_ISSUE_LABELS: Record<LockerSyncIssue, string> = {
  hardware_fault: '锁具故障',
  sync_error: '同步失败',
  mode_mismatch: '锁态不一致',
};

/** 柜况页展示的一张衣柜实时同步与待打扫视图 */
export interface LockerSyncItemView {
  tagId: number;
  code: string;
  inStore: boolean;
  needsCleaning: boolean;
  /** 补录早于此柜上次离场，接桥后须人工核对的来访，供页面核对仍是同一位客人。 */
  manualEntryVisitId?: number | null;
  expectedMode: LockerClothesMode;
  desiredMode: LockerClothesMode | null;
  desiredSeq: number;
  desiredSource: LockerSyncSource | null;
  desiredReason: string | null;
  desiredAt: string | null;
  appliedMode: LockerClothesMode | null;
  syncStatus: LockerSyncStatus;
  lastAttemptAt: string | null;
  syncedAt: string | null;
  lastError: string | null;
  retryCount: number;
  nextRetryAt: string | null;
  remoteMode: LockerRemoteMode | null;
  remoteRunStatus: LockerRemoteRunStatus | null;
  remoteSellStatus: LockerRemoteSellStatus | null;
  remoteHandStatus: LockerRemoteHandStatus | null;
  remoteCardUid: string | null;
  remoteReportedAt: string | null;
  localCardUid: string | null;
  issues: LockerSyncIssue[];
}

export interface LockerSyncSummary {
  total: number;
  synced: number;
  pending: number;
  failed: number;
  ok: number;
  missing: number;
  stale: number;
  fault: number;
  commFault: number;
  lockFault: number;
  modeMismatch: number;
  needsCleaning: number;
  consumptionLocked: number;
}

/** 一次批量补发的结果（每分钟任务、柜况页「一键重试」）：bridgeUnavailable 试到桥不回话就停了；remaining 这次没轮到的 */
export interface LockerRetryResult {
  attempted: number;
  succeeded: number;
  failed: number;
  bridgeUnavailable: boolean;
  remaining: number;
}

export interface LockerSyncOverview {
  enabled: boolean;
  summary: LockerSyncSummary;
  items: LockerSyncItemView[];
}

/** 从逐柜快照重算。指令与硬件各数一次，缺报、过期、没有接桥都不能靠相减推断正常。 */
export function summarizeLockerSync(items: readonly LockerSyncItemView[], enabled: boolean, now: number): LockerSyncSummary {
  const s: LockerSyncSummary = {
    total: items.length,
    synced: 0,
    pending: 0,
    failed: 0,
    ok: 0,
    missing: 0,
    stale: 0,
    commFault: 0,
    lockFault: 0,
    fault: 0,
    modeMismatch: 0,
    needsCleaning: 0,
    consumptionLocked: 0,
  };
  for (const item of items) {
    if (item.needsCleaning) s.needsCleaning++;
    if (!enabled) continue;
    if (item.syncStatus === 'synced') s.synced++;
    else if (item.syncStatus === 'pending') s.pending++;
    else if (item.syncStatus === 'failed' || item.syncStatus === 'uncertain') s.failed++;
    const health = lockerHealth(enabled, item, now);
    if (health === 'comm_fault') s.commFault++;
    else if (health === 'lock_fault') s.lockFault++;
    else if (health !== 'disabled') s[health]++;
    if (item.issues.includes('mode_mismatch')) s.modeMismatch++;
    if (item.inStore && (item.desiredMode === 'consumption' || item.remoteMode === 'consumption')) s.consumptionLocked++;
  }
  s.fault = s.commFault + s.lockFault;
  return s;
}

/** 计算单柜存在的同步异常（用于柜况页告警与对账汇总；不比对芯片号字节序差异） */
export function computeLockerSyncIssues(input: {
  inStore: boolean;
  syncStatus: LockerSyncStatus;
  desiredMode?: LockerClothesMode | null;
  remoteMode: LockerRemoteMode | null;
  remoteRunStatus: LockerRemoteRunStatus | null;
  remoteCardUid?: string | null;
  localCardUid?: string | null;
}): LockerSyncIssue[] {
  const issues: LockerSyncIssue[] = [];
  if (input.remoteRunStatus && input.remoteRunStatus !== 'ok') issues.push('hardware_fault');
  if (input.syncStatus === 'failed' || input.syncStatus === 'uncertain') issues.push('sync_error');
  const expected: LockerClothesMode = input.inStore ? (input.desiredMode === 'consumption' ? 'consumption' : 'in') : 'free';
  if (input.remoteMode && input.remoteMode !== expected) issues.push('mode_mismatch');
  return issues;
}

/** 柜况页手动同步衣柜解锁/关锁的常用原因 */
export const LOCKER_MANUAL_SYNC_REASONS = ['反结账恢复解锁', '补录进场核对解锁', '解除消费禁开', '异常状态校准', '锁具断网补同步', '前台应急关锁'] as const;
/** 柜况页设为消费禁开（临时锁柜）的常用原因 */
export const LOCKER_CONSUMPTION_REASONS = ['风控暂禁', '催结账暂锁', '异常待核实'] as const;
