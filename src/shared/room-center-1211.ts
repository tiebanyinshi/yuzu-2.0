// 房态功能优化（店主 2026-12-11《房态功能优化需求开发文档》10 条，docs/CRM_ROOM_FLOW.md 第 32–36 节）：
// 页面与服务端共用的类型与纯计算——客人提醒（需求 2）、VIP 队列的先后（需求 6）、
// 待清房均匀分配（需求 7）、排房 / 下单 / 提醒 / 清扫记录（需求 9）。不连数据库，秒级用例 tests/room-desk-1211-unit.test.ts 核对。

import { calendarDateOf, zonedTime } from './business-date';
import { shiftDate } from './labels';

// ───────────────────────── 需求 2 客人提醒 ─────────────────────────

export const REMINDER_STATUSES = ['scheduled', 'notified', 'done', 'cancelled'] as const;
export type ReminderStatus = (typeof REMINDER_STATUSES)[number];
/** 记录里的写法：到点推送了还没人处理的就是「待处理」（文档：未触达标记待处理，便于补处理） */
export const REMINDER_STATUS_LABELS: Record<ReminderStatus, string> = { scheduled: '未到点', notified: '待处理', done: '已完成', cancelled: '已取消' };
export const MAX_REMINDER_CONTENT = 60;
/** 一位客人同时最多几条没结束的提醒 */
export const MAX_OPEN_REMINDERS = 6;
/** 最远能设到多久以后（小时）：叫醒一般是当晚或第二天早上 */
export const MAX_REMINDER_HOURS = 36;
/** 默认的提醒内容 */
export const DEFAULT_REMINDER_CONTENT = '叫醒服务';

export interface RoomReminderView {
  id: number;
  spaceId: number;
  /** 房号（品牌名不一样的跟着写），按设提醒时的房间 */
  room: string;
  visitId: number;
  tagCode: string;
  remindAt: string;
  content: string;
  status: ReminderStatus;
  notifiedAt: string | null;
  createdByName: string;
  createdAt: string;
  endedByName: string | null;
  endedAt: string | null;
  endNote: string;
}

/**
 * 敲的提醒时间 → 什么时刻（毫秒）。认三种写法：
 *   「7:30」「07:30」「0730」「7点30」「7点」：今天这个钟点，已经过了就是明天；
 *   「+30」「30分钟后」：从现在起多少分钟以后（1–600）。
 * 钟点按门店时区算（timeZone：页面传 displayTimeZone()；不按这台设备自己的时区，docs/CONVENTIONS.md 第 7 节）。看不懂、超出范围的给出原因
 */
export function parseRemindAt(raw: string, nowMs: number, timeZone: string): { at: number } | { error: string } {
  const s = raw.replace(/\s+/g, '').replace(/：/g, ':');
  if (!s) return { error: '写几点提醒，例如 7:30，或 +30（30 分钟以后）' };
  const rel = /^\+(\d{1,3})$/.exec(s) ?? /^(\d{1,3})分钟?后$/.exec(s);
  if (rel) {
    const m = Number(rel[1]);
    if (m < 1 || m > 600) return { error: '几分钟以后写 1–600' };
    return { at: Math.floor(nowMs / 60_000) * 60_000 + m * 60_000 };
  }
  const hm = /^(\d{1,2})(?::|点)(\d{1,2})?分?$/.exec(s) ?? /^(\d{2})(\d{2})$/.exec(s);
  if (!hm) return { error: `看不懂「${raw.trim()}」：写 7:30、0730、7点30，或 +30（30 分钟以后）` };
  const h = Number(hm[1]);
  const m = hm[2] === undefined ? 0 : Number(hm[2]);
  if (h > 23 || m > 59) return { error: '钟点写 0:00–23:59' };
  const today = calendarDateOf(nowMs, timeZone);
  const at = zonedTime(today, h, m, timeZone).getTime();
  return { at: at > nowMs ? at : zonedTime(shiftDate(today, 1), h, m, timeZone).getTime() };
}

/** 提醒在页面上怎么标：还没到点 / 快到了（10 分钟内）/ 到点了还没人处理（待处理，标红） */
export function reminderPhase(r: Pick<RoomReminderView, 'status' | 'remindAt'>, nowMs: number): 'later' | 'soon' | 'due' | 'closed' {
  if (r.status === 'done' || r.status === 'cancelled') return 'closed';
  const left = new Date(r.remindAt).getTime() - nowMs;
  if (r.status === 'notified' || left <= 0) return 'due';
  return left <= 10 * 60_000 ? 'soon' : 'later';
}

// ───────────────────────── 需求 6 VIP 队列 ─────────────────────────

/** 候排的客人（还没排技师）按什么先后补排：VIP 在前；同是 VIP 的先比等级（开着「按等级」时，高的在前），再比登记先后 */
export function awaitOrder<T extends { vip: boolean; vipLevel: number; since: string }>(list: readonly T[], o: { enabled: boolean; byGrade: boolean }): T[] {
  return [...list].sort((a, b) => {
    if (o.enabled && a.vip !== b.vip) return a.vip ? -1 : 1;
    if (o.enabled && o.byGrade && a.vip && b.vip && a.vipLevel !== b.vipLevel) return b.vipLevel - a.vipLevel;
    return new Date(a.since).getTime() - new Date(b.since).getTime();
  });
}

/** VIP 标识：「VIP」，等级大于 0 的跟着写「L3」 */
export const vipText = (g: { vip: boolean; vipLevel: number }) => (g.vip ? (g.vipLevel > 0 ? `VIP · L${g.vipLevel}` : 'VIP') : '');

// ───────────────────────── 需求 7 待清房指排 ─────────────────────────

export const CLEAN_TASK_STATUSES = ['assigned', 'done', 'replaced', 'dropped'] as const;
export type CleanTaskStatus = (typeof CLEAN_TASK_STATUSES)[number];
export const CLEAN_TASK_STATUS_LABELS: Record<CleanTaskStatus, string> = { assigned: '查房中', done: '已完成', replaced: '已改派', dropped: '没打扫就结束' };
export const CLEAN_MODE_LABELS: Record<'auto' | 'manual', string> = { auto: '一键分配', manual: '手动指派' };

// ───────────── 清房员与查房员两套（店主 2026-12-14 第二次，docs/CRM_ROOM_FLOW.md 第 50 节） ─────────────
// 待清 →（清洁完成）→ 待查 →（查房完成）→ 空闲：待清的派给当天的清房员，待查的派给当天的查房员；两套一样的逻辑（名单、手动指派、一键按床位均分）

export const CLEAN_DUTIES = ['clean', 'inspect'] as const;
/** clean 清房员（管待清的房）/ inspect 查房员（管待查的房） */
export type CleanDuty = (typeof CLEAN_DUTIES)[number];
export const CLEAN_DUTY_STAFF: Record<CleanDuty, string> = { clean: '清房员', inspect: '查房员' };
/** 这一套管的房态 */
export const CLEAN_DUTY_STATUS = { clean: 'dirty', inspect: 'inspect' } as const satisfies Record<CleanDuty, string>;
/** 做完点的那个动作 */
export const CLEAN_DUTY_DONE: Record<CleanDuty, string> = { clean: '清洁完成', inspect: '查房完成' };
/** 房态对应哪一套（待清 → 清房员、待查 → 查房员，别的没有） */
export const dutyOfStatus = (status: string): CleanDuty | null => (status === 'dirty' ? 'clean' : status === 'inspect' ? 'inspect' : null);
/** 指派这一条的状态怎么写：在做的写「清房中 / 查房中」，没打扫就结束的查房写「没查就结束」 */
export function cleanTaskStatusText(status: CleanTaskStatus, kind: CleanDuty): string {
  if (status === 'assigned') return kind === 'clean' ? '清房中' : '查房中';
  if (status === 'dropped') return kind === 'clean' ? '没打扫就结束' : '没查就结束';
  return CLEAN_TASK_STATUS_LABELS[status];
}

/** 待清、待查的房间上挂着的指派（看板卡片、详情用）：kind 是打扫（清房员）还是查房（查房员） */
export interface RoomCleanTaskView {
  id: number;
  kind: CleanDuty;
  assigneeId: number;
  assigneeName: string;
  mode: 'auto' | 'manual';
  assignedAt: string;
  assignedByName: string;
}

// ───────────── 查房员（店主 2026-12-14，docs/CRM_ROOM_FLOW.md 第 49 节） ─────────────
// 待清的技师房、床位不再派给「能打扫的服务员」，改派给主管当天点的查房员（当天在班的康美部员工）；
// 手动指派只在查房员里选，一键分配按床位均匀分给当天的查房员。

/** 一张名单最多几位（清房员、查房员各一张） */
export const MAX_INSPECTORS = 30;

/** 一间房算几张床：房间容量（人），没填或填 0 的按 1 张算 */
export const bedsOf = (capacity: number | null | undefined): number => Math.max(1, Math.floor(capacity ?? 1));

/** 康美部的一位员工（设清房员 / 查房员、选人用）；名单上的带着今天这一套的工作量 */
export interface InspectorStaff {
  id: number;
  name: string;
  username: string;
  /** OA 考勤：最近 16 小时里最后一张是上班卡；门店没用考勤的都算在班 */
  onDuty: boolean;
  /** 今天（营业日）这一套名单上的（清房员或查房员，看 InspectorBoard.duty） */
  inspector: boolean;
  /** 今天做完的：间数、床位数（这一套派给他、点了「清洁完成」/「查房完成」的） */
  doneRooms: number;
  doneBeds: number;
  /** 手上还没查完的：间数、床位数 */
  openRooms: number;
  openBeds: number;
}

export interface InspectorBoard {
  /** 哪一套名单：清房员 / 查房员 */
  duty: CleanDuty;
  /** 哪个营业日 */
  date: string;
  /** 这家店最近有没有考勤数据（没有的话康美部的都算在班） */
  attendance: boolean;
  /** 本店康美部的员工（今天的查房员排前面，再按在班、工号先后）；今天的查房员后来调出康美部的也列着 */
  staff: InspectorStaff[];
}

/** 工作量一句话：查房员「今天查完 3 间（5 床）· 手上 1 间（2 床）」，清房员「今天清完 …」 */
export function inspectorLoadText(s: Pick<InspectorStaff, 'doneRooms' | 'doneBeds' | 'openRooms' | 'openBeds'>, duty: CleanDuty = 'inspect'): string {
  const part = (rooms: number, beds: number) => `${rooms} 间${rooms ? `（${beds} 床）` : ''}`;
  return `今天${duty === 'clean' ? '清' : '查'}完 ${part(s.doneRooms, s.doneBeds)} · 手上 ${part(s.openRooms, s.openBeds)}`;
}

/**
 * 一键分配（店主 2026-12-14：按床位、公平、每人每天差不多；清房员、查房员一样算）：每位的工作量 = 今天做完的床位 + 手上没做完的床位；
 * 床位多的房先分（大的先放，最后几间小的用来找平），每一间给工作量最少的那位（床位一样少的给间数少的，再一样按名单先后），分了就加上这间的床位。
 * 已经有人在查的房间不动（手动指派覆盖自动分配，这里不改手动的结果）
 */
export function planInspectAssign(
  rooms: readonly { spaceId: number; dirtySince: string; beds: number }[],
  staff: readonly { id: number; beds: number; rooms: number }[],
): { spaceId: number; staffId: number }[] {
  if (!staff.length) return [];
  const load = staff.map((s, i) => ({ id: s.id, beds: s.beds, rooms: s.rooms, i }));
  const lighter = (a: (typeof load)[number], b: (typeof load)[number]) => a.beds - b.beds || a.rooms - b.rooms || a.i - b.i;
  return [...rooms]
    .sort((a, b) => b.beds - a.beds || new Date(a.dirtySince).getTime() - new Date(b.dirtySince).getTime() || a.spaceId - b.spaceId)
    .map((r) => {
      const pick = load.reduce((best, s) => (lighter(s, best) < 0 ? s : best));
      pick.beds += r.beds;
      pick.rooms += 1;
      return { spaceId: r.spaceId, staffId: pick.id };
    });
}

// ───────────────────────── 需求 9 记录查询 ─────────────────────────

export const ROOM_RECORD_KINDS = ['arrange', 'order', 'remind', 'clean'] as const;
export type RoomRecordKind = (typeof ROOM_RECORD_KINDS)[number];
export const ROOM_RECORD_KIND_LABELS: Record<RoomRecordKind, string> = { arrange: '排房记录', order: '下单记录', remind: '提醒记录', clean: '房态与清扫' };
/** 只看一间房时每行前面写的类别 */
export const ROOM_RECORD_SHORT_LABELS: Record<RoomRecordKind, string> = { arrange: '排房', order: '下单', remind: '提醒', clean: '房态/清扫' };
/**
 * 四类合在一起（店主 2026-12-13，docs/CRM_ROOM_FLOW.md 第 48 节）：只给「只看一间房」用——一间房一天没几条，合起来按时间看这间房发生了什么；
 * 全店不合（量大，各类要看的也不一样）
 */
export const ROOM_RECORD_ALL = 'all';
export type RoomRecordScope = RoomRecordKind | typeof ROOM_RECORD_ALL;
/** 一次最多查几天（营业日）、最多列几行 */
export const MAX_RECORD_DAYS = 31;
export const MAX_RECORD_ROWS = 1000;

/** 单条记录在房间/台位使用周期中的角色（用于按「开房/开台 → 清台/清洁完成」清晰分段） */
export type RoomRecordCycleRole = 'open' | 'join' | 'mid' | 'close' | 'revoke' | 'clean' | 'clean_done' | 'standalone';

/** 记录的一行：时间、做了什么、哪间房、哪张手牌、谁做的、结果；detail 是详情里一项一项列的 */
export interface RoomRecordRow {
  key: string;
  /** 哪一类（四类合在一起看时每行写出来） */
  kind: RoomRecordKind;
  at: string;
  /** 「登记（自动排房）」「换房」「退项」「叫醒服务」…… */
  action: string;
  room: string;
  tags: string[];
  operator: string;
  /** 一句话说清楚做了什么 */
  text: string;
  /** 结果：成功 / 已完成 / 待处理 / 已取消…… */
  result: string;
  detail: { label: string; value: string }[];
  /** 使用周期分段角色（单间/单台视图用） */
  cycleRole?: RoomRecordCycleRole;
}

export type RoomCycleStatus = 'active' | 'dirty' | 'done' | 'revoked';

export interface RoomRecordCycleBlock {
  type: 'cycle';
  id: string;
  round: number;
  status: RoomCycleStatus;
  tags: string[];
  startedAt: string;
  endedAt: string | null;
  cleanedAt: string | null;
  rows: RoomRecordRow[];
}

export interface RoomRecordStandaloneBlock {
  type: 'standalone';
  id: string;
  rows: RoomRecordRow[];
}

export type RoomRecordSegment = RoomRecordCycleBlock | RoomRecordStandaloneBlock;

const ROLE_RANK: Record<RoomRecordCycleRole, number> = {
  open: 0,
  join: 1,
  mid: 2,
  close: 3,
  revoke: 3,
  clean: 4,
  clean_done: 5,
  standalone: 6,
};

/**
 * 将单间/单台的房态记录按「开房/开台 → 服务/加单/退房 → 清洁/查房完成（清台）」切分为清晰的轮次块；
 * 轮次之外独立发生的维修、占用、空房改房态单独成块，不混入客人轮次。返回顺序：最新轮次在上。
 */
export function segmentRoomRecords(rows: readonly RoomRecordRow[], chronologicalInside = true): RoomRecordSegment[] {
  const roleOf = (r: RoomRecordRow): RoomRecordCycleRole => r.cycleRole ?? (r.kind === 'clean' ? 'clean' : 'mid');
  const asc = [...rows].sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime() || ROLE_RANK[roleOf(a)] - ROLE_RANK[roleOf(b)] || a.key.localeCompare(b.key));
  const out: RoomRecordSegment[] = [];
  const state: { cur: RoomRecordCycleBlock | null; solo: RoomRecordStandaloneBlock | null } = { cur: null, solo: null };
  let round = 0;

  const flushSolo = () => {
    if (state.solo) {
      out.push(state.solo);
      state.solo = null;
    }
  };
  const flushCycle = () => {
    if (state.cur) {
      out.push(state.cur);
      state.cur = null;
    }
  };
  const addTags = (c: RoomRecordCycleBlock, tags: readonly string[]) => {
    for (const t of tags) if (t && !c.tags.includes(t)) c.tags.push(t);
  };
  const pushSolo = (row: RoomRecordRow) => {
    if (!state.solo) state.solo = { type: 'standalone', id: `solo-${row.key}`, rows: [] };
    state.solo.rows.push(row);
  };
  const startCycle = (row: RoomRecordRow): RoomRecordCycleBlock => {
    flushSolo();
    flushCycle();
    round += 1;
    const next: RoomRecordCycleBlock = {
      type: 'cycle',
      id: `cycle-${round}-${row.key}`,
      round,
      status: 'active',
      tags: [...new Set(row.tags.filter(Boolean))],
      startedAt: row.at,
      endedAt: null,
      cleanedAt: null,
      rows: [row],
    };
    state.cur = next;
    return next;
  };

  for (const row of asc) {
    const role: RoomRecordCycleRole = row.cycleRole ?? (row.kind === 'clean' ? 'clean' : 'mid');
    const cur = state.cur;
    if (role === 'open') {
      startCycle(row);
      continue;
    }
    if (role === 'join') {
      if (cur && cur.status === 'active') {
        cur.rows.push(row);
        addTags(cur, row.tags);
      } else {
        startCycle(row);
      }
      continue;
    }
    if (role === 'revoke') {
      const target = !cur || cur.status === 'done' ? startCycle(row) : (cur.rows.push(row), addTags(cur, row.tags), cur);
      target.status = 'revoked';
      target.endedAt = row.at;
      flushCycle();
      continue;
    }
    if (role === 'close') {
      const target = !cur || cur.status === 'done' ? startCycle(row) : (cur.rows.push(row), addTags(cur, row.tags), cur);
      target.status = 'dirty';
      target.endedAt = row.at;
      continue;
    }
    if (role === 'clean') {
      if (cur && (cur.status === 'dirty' || cur.status === 'active')) {
        cur.rows.push(row);
        if (cur.status === 'active') {
          cur.status = 'dirty';
          cur.endedAt = cur.endedAt ?? row.at;
        }
      } else {
        flushCycle();
        pushSolo(row);
      }
      continue;
    }
    if (role === 'clean_done') {
      if (cur && (cur.status === 'dirty' || cur.status === 'active')) {
        cur.rows.push(row);
        cur.status = 'done';
        cur.cleanedAt = row.at;
        cur.endedAt = cur.endedAt ?? row.at;
        flushCycle();
      } else {
        flushCycle();
        pushSolo(row);
      }
      continue;
    }
    if (role === 'standalone') {
      if (cur && cur.status === 'active') {
        cur.rows.push(row);
        addTags(cur, row.tags);
      } else {
        flushCycle();
        pushSolo(row);
      }
      continue;
    }
    // mid
    if (cur && cur.status !== 'done' && cur.status !== 'revoked') {
      cur.rows.push(row);
      addTags(cur, row.tags);
    } else {
      startCycle(row);
    }
  }
  flushSolo();
  flushCycle();

  return out.reverse().map((block) => ({
    ...block,
    rows: chronologicalInside ? block.rows : [...block.rows].reverse(),
  }));
}

export interface RoomRecordsResult {
  kind: RoomRecordScope;
  /** 只看这一间房（空间编号）；没有就是全店 */
  space: number | null;
  from: string;
  to: string;
  rows: RoomRecordRow[];
  /** 超过上限没列全 */
  truncated: boolean;
}

/** 记录的筛选：营业日起止（含）、房号、手牌、操作人（姓名或登录名），包含就算 */
export interface RoomRecordsFilter {
  room: string;
  tag: string;
  operator: string;
}

/** 一行记录对不对得上筛选（房号、手牌、操作人都是「包含」、不分大小写） */
export function recordMatches(r: Pick<RoomRecordRow, 'room' | 'tags' | 'operator'>, f: RoomRecordsFilter): boolean {
  const has = (s: string, k: string) => !k.trim() || s.toLowerCase().includes(k.trim().toLowerCase());
  return has(r.room, f.room) && (!f.tag.trim() || r.tags.some((t) => has(t, f.tag))) && has(r.operator, f.operator);
}

/**
 * 全店查询的起止日期对不对（含两头）：对的给 null；开始晚于结束、超过一次能查的天数给一句短话，
 * 写在「到」那一格的标题旁边（店主 2026-12-14：平时不写「一次最多 31 天」，选超了再提示）。服务端照样核对（room-records.ts 的 rangeOf）
 */
export function recordRangeProblem(from: string, to: string): string | null {
  if (!from || !to) return null;
  if (from > to) return '不能早于开始';
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000 + 1;
  return days > MAX_RECORD_DAYS ? `最多 ${MAX_RECORD_DAYS} 天` : null;
}

/** 只看一间房时的「今天 / 近 7 天 / 近 31 天」 */
export const RECORD_RANGE_DAYS = [1, 7, MAX_RECORD_DAYS] as const;

/**
 * 到今天为止的 N 天（含两头，N 不超过一次能查的天数）。记录按门店的自然日查，零点到营业日切换之间营业日还是昨天：
 * 「今天」从营业日那天起、到自然日的今天止（那几个小时是两个自然日），不然后半夜刚做的事查不到；更长的范围从自然日的今天往前数
 */
export function recentRecordRange(businessToday: string, calendarToday: string, days: number): { from: string; to: string } {
  const to = calendarToday >= businessToday ? calendarToday : businessToday;
  const n = Math.min(Math.max(1, Math.floor(days)), MAX_RECORD_DAYS);
  if (n === 1) return { from: businessToday, to };
  return { from: new Date(Date.parse(`${to}T00:00:00Z`) - (n - 1) * 86_400_000).toISOString().slice(0, 10), to };
}

// ───────────────────────── 店主 2026-12-11 追加三条：退房按规则结房费、按导入的房间价格算 ─────────────────────────

/** 价目表「房间价格」里一类房间的价（例如「足浴房 399/2H起开，超时 199/H，封顶 999」） */
export interface CatalogRoomPrice {
  entryId: number;
  /** 价目表上的名字（足浴房、SPA 房……） */
  name: string;
  /** 起步价（分） */
  priceCents: number;
  /** 起步价含多少分钟；没写的是一口价（不按时间） */
  durationMinutes: number | null;
  /** 超时每多少分钟加多少（分）；没写的按起步价一段一段加 */
  extraPriceCents: number | null;
  extraMinutes: number | null;
  /** 封顶（分）；没写不封顶 */
  capCents: number | null;
}

export interface CatalogRoomFee {
  amount: number;
  /** 用了多少分钟（不足 1 分钟按 1 分钟） */
  usedMinutes: number;
  /** 起步价含多少分钟（一口价为 null） */
  includedMinutes: number | null;
  /** 超出规定时间多少分钟（扣掉宽限以后；没超为 0） */
  overMinutes: number;
  /** 超时加了几段 */
  extraUnits: number;
  capped: boolean;
}

const yuanText = (cents: number) => `¥${(cents / 100).toFixed(cents % 100 === 0 ? 0 : 2)}`;
const minutesText = (m: number) => (m % 60 === 0 ? `${m / 60} 小时` : `${m} 分钟`);

/** 价怎么写给人看：「¥399 / 2 小时起，超时 ¥199 / 1 小时，封顶 ¥999」 */
export function catalogPriceText(p: CatalogRoomPrice): string {
  const parts = [p.durationMinutes ? `${yuanText(p.priceCents)} / ${minutesText(p.durationMinutes)}起` : `${yuanText(p.priceCents)} 一口价`];
  if (p.durationMinutes && p.extraPriceCents !== null && p.extraMinutes) parts.push(`超时 ${yuanText(p.extraPriceCents)} / ${minutesText(p.extraMinutes)}`);
  else if (p.durationMinutes) parts.push(`超时按 ${minutesText(p.durationMinutes)}一段加收`);
  if (p.capCents !== null) parts.push(`封顶 ${yuanText(p.capCents)}`);
  return parts.join('，');
}

/**
 * 按导入的房间价格算房费（店主 2026-12-11 追加第 3 条，PENDING_DECISIONS RF45 已定）：从开房到结束一共用了多少分钟，
 * 起步价含的时间以内收起步价；超出规定时间（过了宽限）的按超时价一段一段加（没写超时价的按起步价一段一段加），有封顶的不超过封顶。
 * 一口价（没写含多少时间）的只收一次
 */
export function catalogRoomFee(p: CatalogRoomPrice, usedMs: number, graceMinutes: number): CatalogRoomFee {
  const usedMinutes = Math.max(1, Math.ceil(usedMs / 60_000));
  if (!p.durationMinutes) return { amount: p.priceCents, usedMinutes, includedMinutes: null, overMinutes: 0, extraUnits: 0, capped: false };
  const over = Math.max(0, usedMinutes - p.durationMinutes - Math.max(0, graceMinutes));
  const unitMinutes = p.extraPriceCents !== null && p.extraMinutes ? p.extraMinutes : p.durationMinutes;
  const unitPrice = p.extraPriceCents !== null && p.extraMinutes ? p.extraPriceCents : p.priceCents;
  const extraUnits = over > 0 ? Math.ceil(over / unitMinutes) : 0;
  const raw = p.priceCents + extraUnits * unitPrice;
  const capped = p.capCents !== null && raw > p.capCents;
  return { amount: capped ? p.capCents! : raw, usedMinutes, includedMinutes: p.durationMinutes, overMinutes: over, extraUnits, capped };
}

/**
 * 退房框、详情里房费那一句：「房费 ¥598（¥399 / 2 小时起，超时 ¥199 / 1 小时；用了 185 分钟，已超过规定时间 55 分钟），记到手牌 A012」；
 * 同房先结账的客人收过这一段的：「…；同房先结账的已收 ¥598，这次补差），记到手牌 A013」；照计费单算的（mode = plan）写怎么算的
 */
export function roomFeeText(f: {
  amount: number;
  minutes: number;
  chargedMinutes: number;
  tagCode: string;
  mode?: 'catalog' | 'rule' | 'plan';
  priceText?: string;
  planText?: string;
  overMinutes?: number;
  alreadyCharged?: number;
}): string {
  const yuan = yuanText(f.amount);
  // 第 3 批 3b：照计费单算的——「房费 ¥176（4 小时 ¥352；用了 195 分钟；开始计费时已挂 ¥176，这次补差），记到手牌 A012」
  if (f.mode === 'plan') {
    const charged = f.alreadyCharged ? `；开始计费以来已挂 ${yuanText(f.alreadyCharged)}，这次补差` : '';
    return `房费 ${yuan}（${f.planText ?? f.priceText ?? '按房型收费'}；用了 ${f.minutes} 分钟${charged}），记到手牌 ${f.tagCode}`;
  }
  const paid = f.alreadyCharged ? `；同房先结账的已收 ${yuanText(f.alreadyCharged)}，这次补差` : '';
  if (f.mode === 'catalog') {
    const over = f.overMinutes ? `，已超过规定时间 ${f.overMinutes} 分钟` : '';
    return `房费 ${yuan}（${f.priceText ?? '按价目表'}；用了 ${f.minutes} 分钟${over}${paid}），记到手牌 ${f.tagCode}`;
  }
  return `房费 ${yuan}（下钟后计 ${f.chargedMinutes} 分钟${paid}），记到手牌 ${f.tagCode}`;
}

/**
 * 候排的客人等太久了没有（房态页标红）：VIP 队列里的按 VIP 的提醒分钟（后台「VIP 候排提醒」，0 不按它），
 * 其余的、以及 VIP 那一项是 0 的按平常的候排提醒分钟（0 不提醒）
 */
export function awaitIsLate(g: { vip?: boolean; since: string }, nowMs: number, b: { awaitTechAlertMinutes: number; vipQueue?: { enabled: boolean; alertMinutes: number } }): boolean {
  const waited = nowMs - new Date(g.since).getTime();
  const vipMin = g.vip && b.vipQueue?.enabled ? b.vipQueue.alertMinutes : 0;
  const min = vipMin > 0 ? vipMin : b.awaitTechAlertMinutes;
  return min > 0 && waited >= min * 60_000;
}
