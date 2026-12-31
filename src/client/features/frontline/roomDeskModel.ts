/**
 * 前端线第二波：房态新版（RoomDeskPage）用到的、不带界面的小工具。
 * 规矩都是柚子现有的（看板字段见 src/shared/room-center.ts），这里只做页面上的挑选与写法。
 */
import { categoryIdOfKey, isBathVenueItem, itemFitsRoom, itemNotFitText, roomFitLevel, type ItemFit, type RoomWaitView } from '@shared/room-waits';
import { tierPrice, type PriceTier } from '@shared/catalog';
import { DEFAULT_CLOCKROOM_RULES, type BoardTechnician } from '@shared/clockroom';
import { TAG_CODE_PATTERN, normalizeTagCode } from '@shared/frontdesk';
import type { TagCardFound } from '@shared/frontdesk-risk';
import { formatYuan } from '@shared/money';
import type { Permission } from '@shared/permissions';
import {
  FEE_REVOKE_MINUTES,
  hostsTechnicians,
  isLobbyBusinessType,
  isPartyHostType,
  MAX_ROOM_NOTE,
  notHostText,
  partyHostsItems,
  partyNotOpenText,
  type RoomCard,
  type RoomCategoryView,
  type RoomGuestLookup,
  type RoomGuestView,
  type RoomSessionView,
} from '@shared/room-center';
import { spaceLabel } from '@shared/spaces';
import { usageOthers, usagePrimary } from '@shared/usages';
import { bookingInWay, canServe, gradeLabel, gradeTier, tierFor, tierLabelsOf, type TechnicianRules } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { errorMessage, OfflineError, UncertainError } from '../../lib/api';
import { serverNowMs } from '../../lib/serverClock';
import { formatDateTime, formatTime } from '../../lib/utils';
import { genderText } from './clockDeskModel';
import { SWIPE_SLOW_GAP_MS } from './deskCard';
import type { Ask, useAsk } from './deskKit';
import { noGuestReason } from './deskTagText';

/** 房态页的 F 键（照 demo 的键位）。st：ok 已接上；wait 还没有接口（暂未开放） */
export type DeskKey = { key: string; name: string; st: 'ok' | 'wait' };
export const ROOM_KEYS: DeskKey[] = [
  { key: 'F2', name: '加钟 / 选技师', st: 'ok' },
  { key: 'F3', name: '加项目', st: 'ok' },
  { key: 'F4', name: '换技师', st: 'ok' },
  { key: 'F5', name: '上钟 / 下钟', st: 'ok' },
  { key: 'F6', name: '退房', st: 'ok' },
  { key: 'F7', name: '换房', st: 'ok' },
  { key: 'F8', name: '同房加人', st: 'ok' },
  { key: 'F9', name: '排候排的技师', st: 'ok' },
  { key: 'F10', name: '标待清', st: 'ok' },
  { key: 'F11', name: '维修', st: 'ok' },
  { key: 'F12', name: '按状态筛', st: 'ok' },
];
/** 两个字母的命令（F 键用完了，照 demo；也认汉字） */
export type RoomCommand = 'jl' | 'pm' | 'dd' | 'cf' | 'ft' | 'ch' | 'fx' | 'zx' | 'bd' | 'ls' | 'dt' | 'dj' | 'cd' | 'wf' | 'hx' | 'tx' | 'xf' | 'dy' | 'qs' | 'cx' | 'jf' | 'cj' | 'kp';
export const ROOM_COMMANDS: Record<string, RoomCommand> = {
  jl: 'jl',
  记录: 'jl',
  // 第二份文档需求 6（店主 2026-12-09）：换项目也有个直接的入口（原来只在回车的客人菜单里）
  hx: 'hx',
  换项目: 'hx',
  pm: 'pm',
  平面图: 'pm',
  dd: 'dd',
  点单: 'dd',
  cf: 'cf',
  撤房: 'cf',
  ft: 'ft',
  房态: 'ft',
  ch: 'ch',
  撤回: 'ch',
  fx: 'fx',
  房型: 'fx',
  // 需求方 2026-12-01 第 7 条：柚子旧版房态有的几样搬进来
  zx: 'zx',
  零售: 'zx',
  杂项: 'zx',
  kp: 'kp',
  开瓶费: 'kp',
  bd: 'bd',
  补单: 'bd',
  ls: 'ls',
  历史: 'ls',
  // 需求方 2026-12-01 第 9 条选 A：柚子的「休息大厅开单」现在搬进来
  dt: 'dt',
  大厅: 'dt',
  大厅开单: 'dt',
  // 8.3.23：房内点单记录、逐行撤点单（照柚子旧版房态的点单记录）
  dj: 'dj',
  点单记录: 'dj',
  cd: 'cd',
  撤点单: 'cd',
  // 没有房间的钟（QM13，店主 2026-12-04 定 A）：选房间、上钟、下钟
  wf: 'wf',
  没房间: 'wf',
  无房: 'wf',
  // 房态优化 2026-12-11（roomDesk1211.tsx）：客人提醒、消费明细、打消费单、清扫指派（2026-12-14 起派给查房员；提成人 / 扩钟人已于 2026-12-19 下线）
  tx: 'tx',
  提醒: 'tx',
  叫醒: 'tx',
  xf: 'xf',
  消费: 'xf',
  消费明细: 'xf',
  dy: 'dy',
  打单: 'dy',
  打消费单: 'dy',
  qs: 'qs',
  清扫: 'qs',
  查房: 'qs',
  cx: 'cx',
  查记录: 'cx',
  房态记录: 'cx',
  记录查询: 'cx',
  // 第 3 批 3b（店主 2026-12-15）：新房费计价的开始计费、撤销计费
  jf: 'jf',
  计费: 'jf',
  开始计费: 'jf',
  cj: 'cj',
  撤销计费: 'cj',
};

/**
 * 第 3 批 3b（店主 2026-12-15）：门店打开「新房费计价」以后技师服务房的「开始计费」（jf）或「撤销计费」（cj），房态底栏、详情里列；
 * 没有房费卡片的房间不列。撤销超过 15 分钟要值班经理，到服务端再拦（页面在 roomDeskOps 里先说一句）。
 * `turnover`：钟房派钟或房间调度（店主 2026-12-16「计费也给康美部」，docs/CRM_ROOM_FLOW.md 第 64 节）
 */
export function feeActionsOf(r: Pick<RoomCard, 'fee'>, turnover: boolean, run: (cmd: 'jf' | 'cj') => void) {
  if (!r.fee) return [];
  return r.fee.status === 'off'
    ? [{ key: 'jf', name: '开始计费', on: turnover, why: FEE_WHY, run: () => run('jf') }]
    : [{ key: 'cj', name: '撤销计费', on: turnover, why: `${FEE_WHY}；开始计费超过 ${FEE_REVOKE_MINUTES} 分钟要值班经理（或当场授权）`, run: () => run('cj') }];
}
/** 开始计费、撤销计费要哪样权限（页面上灰着时写的） */
export const FEE_WHY = '要「钟房派钟」或「房间调度」权限';

/**
 * 店主 2026-12-18（`docs/CRM_ROOM_FLOW.md` 第 67 节，RF126；2026-12-19 第 74 节开放康美部通过 `room.session` 房内退项目）：
 * 详情里每一单下面「退项目」鼠标移上去的说法。规则照回车菜单里的退项目（`roomDeskOps.ts` 的 voidItem、服务端 `clockroom.ts` 的退钟）：
 * 没上钟的原因可以不写，上了钟的要写；要「房内项目操作」，或「钟房派钟」和「前台挂账」；别人挂的账、上钟超过本人更正时限的要值班经理及以上（「超时退技师」），由服务端拦
 */
export function orderVoidTitle(status: 'waiting' | 'serving'): string {
  return status === 'waiting'
    ? '还没上钟、不做了：从手牌上去掉、不收费，原因可以不写，技师回排位；要「房内项目操作」，或「钟房派钟」和「前台挂账」，别人挂的账要值班经理及以上退'
    : '已经上钟：写原因，从手牌上去掉、不收费；要「房内项目操作」，或「钟房派钟」和「前台挂账」，别人挂的账、上钟超过更正时限的要值班经理及以上退';
}

/** 派了钟多久还没到房算超时（分钟）：跟钟房统一（店主 2026-11-28 给钟房定的 5 分钟；需求方 2026-11-30 同意按默认做） */
export const LATE_ARRIVE_MINUTES = 5;
/** 待清多久标红（分钟）：demo 的数，柚子后台没有这一项（RM-10 备注：可以补进柚子） */
export const DIRTY_LATE_MINUTES = 15;

export const roomName = (r: Pick<RoomCard, 'code' | 'name'>) => spaceLabel(r.code, r.name);
export const techLabel = (t: Pick<BoardTechnician, 'techNo' | 'name'>) => `${t.techNo} 号 ${t.name}`;
/** 选技师的选项、「轮到谁」：工号名字旁边写男 / 女（客人常指定男技师、女技师；试营业前排查，2026-12-31） */
export const techPick = (t: Pick<BoardTechnician, 'techNo' | 'name' | 'gender'>) => `${techLabel(t)} · ${genderText(t)}`;

/** 像不像手牌号（柚子的手牌：1～2 个字母加 1～5 位数字，src/shared/frontdesk.ts） */
export const tagLike = (s: string) => TAG_CODE_PATTERN.test(normalizeTagCode(s));

/** 技师服务的房间、休息大厅的床位（能在这里登记项目的空间）；虫洞位、电竞机位、娱乐室不算（店主 2026-12-15 需求 3，与服务端同一条 hostsTechnicians） */
export const isServiceRoom = (r: RoomCard) => r.spaceId !== null && hostsTechnicians(r.kind, r.businessType, !!r.wormhole);

/**
 * 技师房、床位的打扫与维修（改房态、维修、派清房员 / 查房员）：「客房打扫、维修」，或「房间调度」（店主 2026-12-16 给康美部
 * 「关于房间的行为都要拥有这些操作权限」，docs/CRM_ROOM_FLOW.md 第 61 节）；客房的改房态照旧只认「客房打扫、维修」（客房自己的接口）
 */
export const canKeepRooms = (can: (p: Permission) => boolean, r?: Pick<RoomCard, 'hotel'>) => can('room.housekeep') || (!r?.hotel && can('room.dispatch'));
/** 没有改房态的权限时的说法 */
export const KEEP_ROOMS_WHY = '要「客房打扫、维修」或「房间调度」权限';
/** 休息大厅的床位：看板上开单即占用的棋牌房、轰趴房 kind 也是 hall，不算；虫洞位也不算 */
export const isLobbyBed = (r: Pick<RoomCard, 'kind' | 'businessType'> & { wormhole?: unknown }) => r.kind === 'hall' && isLobbyBusinessType(r.businessType) && !r.wormhole;
/**
 * 不安排技师的位置（虫洞位、大厅电竞这类机位、娱乐室、派对房；店主 2026-12-15 需求 3「这里的开单流程就不应该显示康美养生那一套」）：
 * 加钟、加项目、换技师、换项目、上下钟、换房、同房加人 / 安排休息、排候排、提醒、补单这些不列，按了只说一句（docs/CRM_ROOM_FLOW.md 第 53 节）
 */
export const TECH_ONLY_KEYS: ReadonlySet<string> = new Set(['F2', 'F3', 'F4', 'hx', 'F5', 'F7', 'F8', 'F9', 'tx', 'bd']);
/**
 * 轰趴房（店主 2026-12-16「关于休闲娱乐板块只允许轰趴房可以安排康美养生的项目」，docs/CRM_ROOM_FLOW.md 第 59 节）：
 * 开单计时以后能给房里的客人安排康美项目（与服务端 partyHostsItems 同一条）；不参加自动排房、排队等房、项目安排
 */
export const isPartyHost = (r: Pick<RoomCard, 'spaceId' | 'kind' | 'businessType'> & { wormhole?: unknown }) => r.spaceId !== null && partyHostsItems(r.kind, r.businessType, !!r.wormhole);
/** 开着的轰趴房（使用单在计时）：这时才能给房里的客人安排项目。康美部的账户只看房态、usage 是 null，看 usageOpen（Codex 审查 #683） */
export const partyOpen = (r: Pick<RoomCard, 'spaceId' | 'kind' | 'businessType' | 'usage' | 'usageOpen'> & { wormhole?: unknown }) => isPartyHost(r) && (!!r.usage || r.usageOpen);
/** 轰趴房还没开单计时的那一句（与服务端 PARTY_NOT_OPEN 同一句） */
export const partyNotOpen = (r: Pick<RoomCard, 'code' | 'name'>) => partyNotOpenText(roomName(r));
/** 轰趴房上照旧不用的康美键：换房（只在技师房、休息大厅的床位之间换，服务端 MOVE_NOT_SERVICE）、补单（服务端拒绝，到发卡台补录） */
const PARTY_OFF_KEYS: ReadonlySet<string> = new Set(['F7', 'bd']);
/** 这间不安排技师、这个键是康美养生那一套（客房另有 hotelBlocks）；轰趴房只不列换房、补单 */
export const noHostBlocks = (r: RoomCard, key: string) => r.kind !== 'hotel' && TECH_ONLY_KEYS.has(key) && (isPartyHost(r) ? PARTY_OFF_KEYS.has(key) : !isServiceRoom(r));
/** 不安排技师的那一句；轰趴房说的是它不换房、不补单 */
export const noHostText = (r: RoomCard) =>
  isPartyHost(r) ? `${roomName(r)}是轰趴房：开单计时以后能给房里的客人安排康美项目，不换房、不补单（补单在发卡台）` : notHostText(roomName(r), r.businessType, !!r.wormhole);
/**
 * 跟台位一样开（店主 2026-12-16「虫洞和电竞房开台的流程还是跟台位那边的流程是一样的操作」）：
 * 虫洞位，与休闲娱乐里开单计时的电竞房（业态带「电竞」，RF110 店主 12-16 定）。刷手牌（或选中回车）→ 开哪一间 → 开上；再刷同一张手牌问结束。
 * 不安排康美项目；电竞房照使用单计时收费，虫洞照后台的虫洞费一次收（FT-18）。娱乐室、棋牌房这类照旧开单计时（问人数、备注）
 */
export const isEsportsType = (businessType: string): boolean => /电竞/.test(businessType) && !isPartyHostType(businessType);
export const opensLikeTable = (r: Pick<RoomCard, 'spaceId' | 'kind' | 'businessType' | 'department'> & { wormhole?: unknown }) =>
  r.spaceId !== null && (!!r.wormhole || (r.kind === 'party' && r.department === 'leisure' && isEsportsType(r.businessType)));
/** 开着的使用单按回车是不是直接结束（RF110 虫洞/非按人电竞房）；按人按小时（usage.people，JG8/JG43）回车进加人/移出/换付费人 */
export const enterEndsUsageDirectly = (r: Pick<RoomCard, 'spaceId' | 'kind' | 'businessType' | 'department' | 'usage'> & { wormhole?: unknown }) => !!r.usage && opensLikeTable(r) && !r.usage.people;
/** 换房时能否选同房型还有位置的在用房间：单换一位，或非并房的最后一位（JG50，选了在用房后走 move-guest） */
export const canMoveIntoOccupiedRoom = (r: { guests: readonly unknown[]; merged: readonly unknown[] }, singleGuest: boolean) => singleGuest || (r.guests.length === 1 && r.merged.length <= 1);
/** 这间空着、能开（空闲或已预订；待清、待查、维修的先收拾，与房态卡片开单一样拦） */
export const openable = (r: Pick<RoomCard, 'status'>) => r.status === 'free' || r.status === 'booked';
/**
 * 空着、能只开房的房（店主 2026-12-18「能跟客房一样做一个开房按钮吗」，docs/CRM_ROOM_FLOW.md 第 69 节）：右栏主按钮「开房」、选中回车都是只开房——
 * 刷手牌开上、不做项目，接着问开始计费还是暂不计费；要做项目刷客人的手牌安排，或按 F8 选「做项目」。
 * openOnly 是服务端算的（技师服务房、价格表按小时或只卖套餐、「新房费计价」开着），与 F8 那一问同一条
 */
export const opensRoomOnly = (r: Pick<RoomCard, 'spaceId' | 'status' | 'openOnly'>) => r.spaceId !== null && !!r.openOnly && openable(r);
/**
 * 空着、开单计时开的房（店主 2026-12-18「康美养生的棋牌房、休闲娱乐的轰趴房都要像客房那样有单独的开房按钮」，docs/CRM_ROOM_FLOW.md 第 71 节）：
 * 开单即占用的房（棋牌房、娱乐室、轰趴房），不算跟台位一样开的电竞房、虫洞。右栏主按钮「开房」与选中回车同一个开单计时（刷手牌、人数、备注）
 */
export const opensUsageRoom = (r: Pick<RoomCard, 'spaceId' | 'kind' | 'businessType' | 'department' | 'status'> & { wormhole?: unknown }) =>
  r.spaceId !== null && r.kind === 'party' && !opensLikeTable(r) && openable(r);
/**
 * 开着的轰趴房开房以后的两件事（第 71 节「轰趴房开房后能选技师项目，同时也能下单餐饮」）：右栏「操作」里这两项能做的，提到上面做成两个大按钮。
 * 已开房但房里还没有进行中项目的技师房 / 休息床位（店主 2026-12-19，第 73 节）：跟轰趴一样把「安排项目」提到上面做成大按钮。
 * 用不了的留在「操作」里，照旧写为什么
 */
const PARTY_LEAD_KEYS = ['F8', 'dd'] as const;
const ARRANGE_LEAD_KEY = 'arrange' as const;
type ArrangeRoom = Pick<RoomCard, 'spaceId' | 'kind' | 'businessType' | 'status' | 'guests'> & { wormhole?: unknown };
/**
 * 房里现在没有进行中项目、能再给安排的几位（登记过、不在候排）。几位客人同房时先做完、退了项目的也算：
 * 原来要等同房的人全做完才出「安排项目」，这位客人想接着做，右栏一个按钮都没有（试营业前排查，2026-12-31）
 */
export const idleGuestsOf = (r: ArrangeRoom) =>
  r.status === 'in_use' && r.spaceId !== null && hostsTechnicians(r.kind, r.businessType, !!r.wormhole)
    ? r.guests.filter((g) => g.registrationId !== null && !g.pending && g.sessions.every((s) => s.status === 'done'))
    : [];
export const needsArrangeInRoom = (r: ArrangeRoom) => idleGuestsOf(r).length > 0 && r.guests.every((g) => g.sessions.every((s) => s.status === 'done'));
export function partyLeadActs<A extends { key: string; on: boolean }>(r: Parameters<typeof partyOpen>[0] & Parameters<typeof needsArrangeInRoom>[0], acts: readonly A[]): { lead: A[]; rest: A[] } {
  const keys: readonly string[] = partyOpen(r) ? PARTY_LEAD_KEYS : needsArrangeInRoom(r) ? [ARRANGE_LEAD_KEY] : [];
  if (!keys.length) return { lead: [], rest: [...acts] };
  const lead = keys.flatMap((k) => acts.filter((a) => a.key === k && a.on));
  return { lead, rest: acts.filter((a) => !lead.includes(a)) };
}
/**
 * 业态像开房计时的房（棋牌、麻将、轰趴、派对、娱乐、K 歌、桌游、拼豆）：开不了房多半是这个业态还没加进「开单即占用」。
 * 价格表导入新建的房间类型业态先写房间类型名（JG30），「棋牌房」「轰趴房」不在默认的开单即占用里（派对房、宠物轰趴房、娱乐室）
 */
const USAGE_LIKE_TYPE = /棋牌|麻将|轰趴|派对|娱乐|KTV|K歌|桌游|拼豆/i;
/**
 * 空着、业态门店认不出的房（不是技师服务类、不在开单即占用里，也不是休息大厅、虫洞）开不了房，说去哪改（第 69 节；第 71 节把像开房计时的另说）。
 * 像开房计时的：去「房间 → 规则」的开单即占用里加上这个业态；别的：去「房间 → 价格表」改这一组的业态
 */
export const cannotOpenText = (businessType: string): string =>
  USAGE_LIKE_TYPE.test(businessType)
    ? `开不了房：业态「${businessType}」还没加进开单即占用，请店长在后台「房间 → 规则 → 派对房等：开单即占用」里加上「${businessType}」`
    : `开不了房：业态「${businessType}」不是技师服务类、也不在开单即占用里，请店长在后台「房间 → 价格表」改这一组的业态`;
/** 这张手牌在这一页开着的那一间（使用单的主手牌——没换过是开单的那位，店主 2026-12-20；虫洞位上的客人）；没有为 null */
export const tagOpenAt = <R extends Pick<RoomCard, 'usage' | 'wormhole'>>(rooms: readonly R[], tag: string): R | null =>
  rooms.find((r) => (r.usage && usagePrimary(r.usage).tagCode === tag) || r.wormhole?.stay?.tagCode === tag) ?? null;
/**
 * 房里能挂账的客人（点餐、零售、开瓶费问挂到谁）：开着使用单的房主手牌排第一、再是房里登记着的客人（店主 2026-12-20：棋牌房、轰趴房费用挂主手牌，
 * 别的客人登记了也能自己点），在住客房，然后是做项目的客人；同一位只列一次
 */
export function roomChargeTargets(r: Pick<RoomCard, 'usage' | 'guests' | 'hotel'>, subOf: (g: RoomGuestView) => string): { visitId: number; tagCode: string; sub: string }[] {
  const out: { visitId: number; tagCode: string; sub: string }[] = [];
  const add = (visitId: number, tagCode: string, sub: string) => void (out.some((x) => x.visitId === visitId) || out.push({ visitId, tagCode, sub }));
  if (r.usage) {
    const p = usagePrimary(r.usage);
    add(p.visitId, p.tagCode, r.usage.perPerson ? '付费人' : '主手牌（房费挂这张）');
    for (const g of usageOthers(r.usage)) add(g.visitId, g.tagCode, '登记在房里');
  }
  if (r.hotel?.stay) add(r.hotel.stay.visitId, r.hotel.stay.tagCode, '在住客房');
  for (const g of r.guests) add(g.visitId, g.tagCode, subOf(g));
  return out;
}
/**
 * 零售 / 杂项、开瓶费能不能点：房里得有客人。开着使用单的房（棋牌房、轰趴房）客人写在使用单上、不在 guests 里（店主 2026-12-20 定能挂主手牌，
 * 服务端早就收），只看 guests 的话按钮一直是灰的（试营业前排查，2026-12-31）
 */
export const chargeableRoom = (r: Pick<RoomCard, 'status' | 'usage' | 'guests'>): boolean => r.status === 'in_use' && (r.guests.length > 0 || !!r.usage);
/**
 * 休息大厅分区（第几排）那一行数的床位（店主 2026-12-11「只显示在康美养生里的休息大厅模块」，docs/CRM_ROOM_FLOW.md 第 31 节）：
 * 只在选了一个房型页签（allTabs = 「全部」页签时没有）、里面有休息大厅床位时有；没有床位的页签不出分区那一行、不按分区筛
 */
export const zoneBedsOf = <R extends Pick<RoomCard, 'kind' | 'businessType'>>(inTab: readonly R[], allTabs: boolean): R[] => (allTabs ? [] : inTab.filter(isLobbyBed));
/**
 * 客房暂时不安排项目（店主 2026-12-12「暂时我们客房是不允许安排项目的」，docs/CRM_ROOM_FLOW.md 第 40 节）：
 * 选中客房时只列、只认这几个键——退房（F6）、标待清（F10）、维修（F11）、改 / 撤回房态、消费明细、打消费单、点单、点单记录、撤点单、零售杂项、客房详情、房态记录；
 * 加钟、加项目、换技师、换项目、上下钟、换房、同房加人、候排、补单、撤房这些不列，按了也只说一句（服务端本来就不让往客房排项目）
 */
export const HOTEL_ACTION_KEYS: ReadonlySet<string> = new Set(['F6', 'F10', 'F11', 'ft', 'ch', 'xf', 'dy', 'dd', 'dj', 'cd', 'zx', 'ls', 'cx']);
/** 这间是客房、这个键在客房上不用 */
export const hotelBlocks = (r: Pick<RoomCard, 'kind'>, key: string) => r.kind === 'hotel' && !HOTEL_ACTION_KEYS.has(key);
export const HOTEL_NO_ITEMS = '客房暂时不能安排项目';
export const HOTEL_KEYS_HINT = '客房能办：回车入住，F6 退房，F10 标待清，F11 维修，dd 点单';

/** 能安排项目、而且现在空着的（已预订的也能排，照柚子现在的规矩）。自动派房只挑这些（占用、维修的不挑） */
export const canHost = (r: RoomCard) => isServiceRoom(r) && (r.status === 'free' || r.status === 'booked');
/** 维修期间客人走了、还没清洁或查房（店主 2026-12-18）：要先清洁完成、查房完成；没有为 null */
export const maintenancePending = (r: Pick<RoomCard, 'status' | 'maintenance'>) => (r.status === 'maintenance' ? (r.maintenance?.pending ?? null) : null);
/** 维修、还能手动派进去的（不在维修、维修期间还没收拾好的都不算） */
export const byHandOnly = (r: RoomCard) => isServiceRoom(r) && r.status === 'maintenance' && !maintenancePending(r);
/**
 * 能手动派进去的（店主 2026-12-18，docs/CRM_ROOM_FLOW.md 第 70 节）：空着的（canHost），加上维修的——维修只是不参与自动派房，
 * 手动选、敲房号、F8 指定照常派；维修期间客人走了还没清洁、查房的不行。占用的不行（取消占用以后才能用）
 */
export const canHostByHand = (r: RoomCard) => canHost(r) || byHandOnly(r);
/** 占用的房间为什么不能用（店主 2026-12-18） */
export const blockedText = (r: Pick<RoomCard, 'blocked'>) => `占用中${r.blocked?.reason ? `（${r.blocked.reason}）` : ''}：取消占用以后才能用`;

type FitRoom = Pick<RoomCard, 'spaceId' | 'categoryKey' | 'itemCategories'> & Partial<Pick<RoomCard, 'preferredCategories' | 'itemCategoryIds' | 'preferredCategoryIds' | 'businessType'>>;
const slotOf = (r: FitRoom & { spaceId: number }) => ({
  spaceId: r.spaceId,
  businessType: r.businessType,
  categoryId: categoryIdOfKey(r.categoryKey),
  itemCategoryIds: r.itemCategoryIds,
  preferredCategoryIds: r.preferredCategoryIds,
  itemCategories: r.itemCategories ?? null,
  preferredCategories: r.preferredCategories ?? [],
});

/** 店主 2026-12-15（FJ35）：这间房的房型把这个项目设成了「首选」（「房间 → 项目与房间」）；没选项目、不能做的为 false */
export const prefersItem = (item: ItemFit | null, r: FitRoom) => !!item && r.spaceId !== null && roomFitLevel(item, slotOf({ ...r, spaceId: r.spaceId })) === 'preferred';

/**
 * 这个项目能不能在这间房做（与服务端同一个判断，MC2 / MC4 排房单一闸门）：
 * 1) 浴区项目一律不可进房；2) 人工单项白名单；3) 门店「房间 → 项目与房间」矩阵（按唯一分类 ID 优先）
 */
export const fitsItem = (item: ItemFit | null, r: FitRoom) => !item || r.spaceId === null || itemFitsRoom(item, slotOf({ ...r, spaceId: r.spaceId }));
/** 先选了房间：项目列表只列这间能做的（需求 4：不能安排的项目不出现） */
export const itemsForRoom = <T extends ItemFit>(items: readonly T[], r: FitRoom | null): T[] => (r ? items.filter((i) => fitsItem(i, r)) : [...items]);
/** 这个项目不在这间做时说的那一句（MC2：不再读价目表支持房型；可附本店矩阵允许房型列表） */
export const notFitText = (
  item: ItemFit & { name: string },
  r: Pick<RoomCard, 'code' | 'name'> & Partial<Pick<RoomCard, 'businessType' | 'itemCategories' | 'itemCategoryIds' | 'categoryKey'>>,
  allowedRoomNames?: readonly string[],
) =>
  itemNotFitText(
    item,
    roomName(r),
    {
      businessType: r.businessType,
      itemCategories: r.itemCategories ?? null,
      itemCategoryIds: r.itemCategoryIds,
      // 没归到房型的说归进房型那一句（categoryKey 不是 c<编号>）
      categoryId: r.categoryKey === undefined ? undefined : categoryIdOfKey(r.categoryKey),
    },
    allowedRoomNames,
  );
/**
 * 「排队等房」页列的房型：康美养生的、里面有能安排技师的房间的（试营业前排查，2026-12-31）。照房间认，不照房型的种类认——
 * 按小时收的足浴包房在价格表里的种类是开单即占用（party），房间照样做足浴，原来按种类只列技师服务房、休息大厅，这一类排不了；
 * 轰趴房、棋牌房不安排技师，不列（与服务端 createWait 同一条 hostsTechnicians）。有人排着的照列：房间停用了也看得到、取消得了
 */
export const waitableCategories = <C extends Pick<RoomCategoryView, 'id' | 'key' | 'department'>>(
  cats: readonly C[],
  rooms: readonly RoomCard[],
  waits: readonly Partial<Pick<RoomWaitView, 'targetCategoryId'>>[],
): (C & { id: number })[] =>
  cats.filter(
    (c): c is C & { id: number } => c.id !== null && c.department === 'kangmei' && (rooms.some((r) => r.categoryKey === c.key && isServiceRoom(r)) || waits.some((w) => w.targetCategoryId === c.id)),
  );
/** 排队等房的「结果待确认」查回到了（1206-05）：只说排上了，看板上读得到排在第几位 */
export const waitFound = () => true as const;
/** 这间房留给了哪位排队等房的客人（1206-05）；没留为 null */
export const heldFor = (waits: readonly RoomWaitView[] | undefined, r: Pick<RoomCard, 'spaceId'>) =>
  r.spaceId === null ? null : (waits?.find((w) => w.status === 'held' && w.heldSpaceId === r.spaceId) ?? null);

/** 房里的钟单，带是哪位客人的 */
export type GuestSession = { g: RoomGuestView; s: RoomSessionView };
export const sessionsOf = (r: RoomCard): GuestSession[] => r.guests.flatMap((g) => g.sessions.map((s) => ({ g, s })));
/** 还没做完的（待上钟、在钟上） */
export const openSessionsOf = (r: RoomCard): GuestSession[] => sessionsOf(r).filter((x) => x.s.status !== 'done');
/** 候排的客人（先开房、还没排技师） */
export const awaitingOf = (r: RoomCard) => r.guests.filter((g) => !!g.pending && g.registrationId !== null);
/**
 * F9「排候排的技师」排哪一位：选中的房里有候排客人的先排这间（现在排不上也停在这间，能当场点钟；不跳去别的房间，试营业前排查，2026-12-31）；
 * 没选中候排的照全店的先后（ordered：VIP 优先服务）挑第一位现在排得上的，都排不上为 null
 */
export function pickAwaiting<T extends { r: RoomCard }>(ordered: readonly T[], selKey: string | undefined, ready: (x: T) => boolean): T | null {
  const here = ordered.filter((x) => x.r.key === selKey);
  return here.find(ready) ?? here[0] ?? ordered.find(ready) ?? null;
}

/** 已经过了几分钟 */
export const minutesSince = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));

/** 一张钟单的写法（照 demo：「07 号 · 剩 25 分钟」「07 号 · 下钟超时 5 分钟」「已派 07 号，3 分钟还没上钟」） */
export function sessionText(s: Pick<RoomSessionView, 'status' | 'plannedEnd' | 'techNo' | 'needsTagCheck'>, now: number, dispatchedAt: string | null): { text: string; late: boolean } {
  if (s.status === 'done') return { text: `${s.techNo} 号 · 已下钟`, late: false };
  if (s.status === 'serving') {
    if (!s.plannedEnd) return { text: `${s.techNo} 号 · 在钟上`, late: false };
    const left = Math.round((new Date(s.plannedEnd).getTime() - now) / 60_000);
    return left >= 0 ? { text: `${s.techNo} 号 · 剩 ${left} 分钟`, late: false } : { text: `${s.techNo} 号 · 下钟超时 ${-left} 分钟`, late: true };
  }
  const waited = dispatchedAt ? minutesSince(dispatchedAt, now) : null;
  const what = s.needsTagCheck ? '还没到房核对' : '还没上钟';
  return { text: waited === null ? `已派 ${s.techNo} 号，${what}` : `已派 ${s.techNo} 号，${waited} 分钟${what}`, late: waited !== null && waited >= LATE_ARRIVE_MINUTES };
}

/** 卡片要不要标「下钟超时」：服务中的钟过了计划下钟时刻 */
export const overdueOf = (r: RoomCard, now: number) => openSessionsOf(r).some(({ s }) => s.status === 'serving' && !!s.plannedEnd && new Date(s.plannedEnd).getTime() < now);

/** 输入框里的一样东西，按空格、逗号拆开；全角转半角由各查询自己做 */
export const splitTokens = (raw: string) =>
  raw
    .trim()
    .split(/[\s,，]+/)
    .filter(Boolean);

// ── 技师与价钱：算法照柚子的登记框（room-center/RegisterDialog.tsx、AwaitDialogs.tsx），后端还会再核一遍 ──

/** 能派的技师：在用、挂了牌（1205-10）、没停牌、在牌上或暂离（点钟能点在钟上的，要等钟） */
export const dispatchable = (t: BoardTechnician) => t.active && t.listed && !t.suspendedAt && (t.state === 'on' || t.state === 'rest');
export const byTechNo = (a: BoardTechnician, b: BoardTechnician) => Number(a.techNo) - Number(b.techNo) || a.techNo.localeCompare(b.techNo);

/** 双价项目（价目表上只有专业价、资深价两档） */
export const isDual = (item: ServiceItem) => !!item.catalogCategory && item.prices.length === 2 && item.prices.every((p) => p.tier === 'professional' || p.tier === 'premium');

/**
 * 这位技师做不了的原因；做得了为 null。dualTier：这一钟已经定了做哪一档（双价项目选了档的、换技师与补派时明细上挂好价的），没定的传 null
 */
export function cantServe(t: BoardTechnician, item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null): string | null {
  if (!item || !rules) return null;
  const why = canServe(t, item, rules.tierByGrade);
  if (why) return why;
  // 定了档：专业、优选技师只做自己那一档（gradeTier 严格对档位，与服务端同一个算法；标准技师在上面 canServe 就拦了，1206-04）。
  // 分档的项目都这样（换技师、补派不改价，服务端 checkTechnicianForLine 不只核对双价项目）
  const tiers = item.prices.map((p) => p.tier);
  const own = gradeTier(t.grade, tiers);
  return rules.tierByGrade && item.prices.length > 1 && dualTier && own !== dualTier ? `是${gradeLabel(t.grade)}，做不了这一档` : null;
}

/** 选技师的列表只列做得了这个项目的（1206-04「等级不对的不列」）；敲 #工号 点到做不了的照旧说明为什么 */
export const canDo = (item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null) => (t: BoardTechnician) => !cantServe(t, item, rules, dualTier);

/** 现在派他做这个项目，会不会撞上他接下来的预约（服务端派钟同一个算法；项目没写时长的按 60 分钟） */
const bookedOver = (t: BoardTechnician, item: ServiceItem | null, nowMs: number) => bookingInWay(t.booking, nowMs, item?.durationMinutes ?? DEFAULT_CLOCKROOM_RULES.defaultMinutes);

/**
 * 轮钟的队：在牌上、空闲、能做这个项目的，按排位；第一位就是该派的。
 * 技师板块第 4 批（JF1）：按全店总排位排（兼做的也算）——以前按各工种自己的号排，几个工种的号混在一起比不出先后。
 * 这一钟会撞上他接下来预约的跳过：服务端派给他会拒绝、算「该派给谁」时也不算他（试营业前排查，2026-12-31）
 */
export const rotationQueue = (techs: BoardTechnician[], item: ServiceItem | null, rules: TechnicianRules | undefined, dualTier: PriceTier | null, nowMs = serverNowMs()) =>
  techs
    .filter((t) => t.state === 'on' && t.listed && !t.busy && !t.suspendedAt && !bookedOver(t, item, nowMs) && !cantServe(t, item, rules, dualTier))
    .sort((a, b) => (a.totalPosition ?? a.position!) - (b.totalPosition ?? b.position!));

/** 选技师那一行小字：在钟上、派了还没到房（busyTail 接在后面，例如「，点钟要等钟」）、暂离、空闲；今天接下来有预约的写几点 */
export function techNowText(t: Pick<BoardTechnician, 'busy' | 'state' | 'booking'>, busyTail = ''): string {
  if (t.busy) return `${t.busy.status === 'serving' ? '在钟上' : '派了还没到房'}${busyTail}`;
  const at = t.booking ? formatTime(t.booking.startsAt) : '';
  if (t.booking?.locked) return `${at} 有预约，已锁给预约的客人`;
  return `${t.state === 'rest' ? '暂离' : '空闲'}${at ? ` · ${at} 有预约` : ''}`;
}

/**
 * 选技师的弹窗一次列得下 max 位（数字键只有 1～9）：都列得下就照工号；列不下的先列现在能派的（空闲、不撞预约），再列暂离的，
 * 有约、在钟上的排最后，另外写一句还有几位——以前只列工号最小的 8 位，后面空着的看不见，也没说（试营业前排查，2026-12-31）
 */
export function techChoices(list: BoardTechnician[], item: ServiceItem | null, max: number, nowMs = serverNowMs()): { shown: BoardTechnician[]; more: string } {
  if (list.length <= max) return { shown: [...list].sort(byTechNo), more: '' };
  const rank = (t: BoardTechnician) => (t.busy ? 3 : bookedOver(t, item, nowMs) ? 2 : t.state === 'rest' ? 1 : 0);
  return { shown: [...list].sort((a, b) => rank(a) - rank(b) || byTechNo(a, b)).slice(0, max), more: `；还有 ${list.length - max} 位没列，敲 #工号 一样能选` };
}

/** 这一钟按哪一档、单价多少（分）；价格跟技师等级时档次由技师定，提交时不带档次 */
export function priceFor(item: ServiceItem, tech: BoardTechnician | null, rules: TechnicianRules | undefined, picked: PriceTier | null) {
  const dual = isDual(item);
  const byGrade = !!rules?.tierByGrade && item.prices.length > 1;
  const base = picked ?? (dual ? 'professional' : item.prices[0]!.tier);
  const tier: PriceTier = dual ? base : tech && rules ? tierFor(tech, item, base, rules.tierByGrade) : base;
  return { tier, unit: tierPrice(item.prices, tier), sendTier: byGrade && !dual ? undefined : tier };
}

/** 能在房间里登记的项目（MC2）：要技师、在用、合这位客人的性别，且场所属性为 room（排除泡池助浴与浴区护理） */
export const roomItemsFor = (items: readonly ServiceItem[], zone: RoomGuestLookup['zone'] | null) =>
  items.filter((i) => i.active && i.technicianRequired && (!i.gender || !zone || i.gender === zone) && !isBathVenueItem(i));

/** 价目表来的项目各档的叫法（照柚子登记框的 DUAL_LABELS：专业价、资深价）；别的项目照收银项目的档次名 */
export const TIER_PRICE_LABELS: Record<PriceTier, string> = { standard: '标准价', professional: '专业价', premium: '资深价' };
export const tierLabel = (item: Pick<ServiceItem, 'catalogCategory' | 'technicianRequired'>, tier: PriceTier) => (item.catalogCategory ? TIER_PRICE_LABELS[tier] : tierLabelsOf(item)[tier]);
/** 双价项目这一钟按哪一档派技师（价格跟技师等级时只派这一档的）；不是双价为 null */
export const dualTierOf = (item: ServiceItem | null, picked: PriceTier | null): PriceTier | null => (item && isDual(item) ? (picked ?? 'professional') : null);
/** 双价项目按哪一档派：选了档按选的；没选的点了技师按他的等级，轮钟按专业价（与房态中心登记的默认一样） */
export function dualTierFor(item: ServiceItem, tech: BoardTechnician | null, picked: PriceTier | null = null): PriceTier | null {
  if (!isDual(item)) return null;
  if (picked && item.prices.some((p) => p.tier === picked)) return picked;
  return (
    (tech &&
      gradeTier(
        tech.grade,
        item.prices.map((p) => p.tier),
      )) ??
    'professional'
  );
}
/**
 * 套用技师预约时按哪一档：预约写了的照预约；没写的（「预约」页、小程序约的）双价项目按约的这位技师的等级（价格跟技师等级时），别的为 null。
 * 以前没写的当成专业价：约了资深技师的套上去写「做不了这一档」（试营业前排查，2026-12-31）
 */
export function bookedTierOf(item: ServiceItem | null, tier: PriceTier | null, tech: BoardTechnician | null, rules: TechnicianRules | undefined): PriceTier | null {
  if (item && tier && item.prices.some((p) => p.tier === tier)) return tier;
  return item && tech && rules?.tierByGrade ? dualTierFor(item, tech) : null;
}
/**
 * 换项目换成双价项目时按哪一档（页面不问，docs/CRM_ROOM_FLOW.md 第 16 节「原技师做得了接着做，做不了按轮钟另派」）：
 * 接着做的（stays）跟他的等级；另派的照客人原来那一档，原来没有这一档的按专业价。价格不跟技师等级的照旧（null）。
 * 以前一律按专业价提交：资深技师手上的钟换成双价项目服务端必拒（TECHNICIAN_TIER），试营业前排查，2026-12-31
 */
export const changeTierOf = (item: ServiceItem, stays: BoardTechnician | null, was: PriceTier | null | undefined, rules: TechnicianRules | undefined): PriceTier | null =>
  rules?.tierByGrade ? dualTierFor(item, stays, stays ? null : (was ?? null)) : null;
/**
 * 选了项目要不要问做哪一档（照柚子登记框、大厅开单、加项目、补单）：双价项目专业价 / 资深价二选一；
 * 别的多档项目价格不跟技师等级走时选一档（跟等级走的由技师定，不问）
 */
export const tierAsked = (item: ServiceItem, rules: Pick<TechnicianRules, 'tierByGrade'> | undefined) => isDual(item) || (item.prices.length > 1 && !rules?.tierByGrade);

/** 问做哪一档：回车 = 双价的专业价、别的第一档；Esc 为 null（不做了） */
export async function askTier(kit: ReturnType<typeof useAsk>, item: ServiceItem, title: string): Promise<PriceTier | null> {
  const dual = isDual(item);
  const prices = dual ? [...item.prices].sort((a, b) => Number(b.tier === 'professional') - Number(a.tier === 'professional')) : item.prices;
  const v = await kit.askFor({
    title: `${title} · ${dual ? '专业价 / 资深价' : '哪一档'}`,
    prompt: dual ? '二选一，按所选计费；回车 = 专业价' : '回车用第一档',
    options: prices.map((p) => ({ label: tierLabel(item, p.tier), sub: formatYuan(p.price), value: p.tier })),
  });
  if (v === null) return null;
  return prices.find((p) => p.tier === v)?.tier ?? prices[0]!.tier;
}

/** 维修预计多久修好的五档（照 demo；房态与休闲娱乐的台位共用） */
const REPAIR_CHOICES: readonly { label: string; hours: number }[] = [
  { label: '1 小时', hours: 1 },
  { label: '2 小时', hours: 2 },
  { label: '4 小时', hours: 4 },
  { label: '明天这个时候', hours: 24 },
  { label: '3 天', hours: 72 },
];

/** 房态页各组操作说话的几样：就地问一句；做成了写「刚刚」（roomKey 是点它跳到的那间），提示一句，没做成写原因 */
export interface RoomTalk {
  kit: ReturnType<typeof useAsk>;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  /** act 是刚才那一下叫什么（上钟、下钟）：没收到回话的写不确定，不写没做成（failText） */
  fail: (title: string, e: unknown, act?: string) => void;
}

/**
 * 没做成写哪一句。上钟、下钟这样的动作（act）网断了没收到回话的，多半已经生效：写「没上钟」，照原来的键再按一遍就反过来下了钟
 * （试营业前排查，2026-12-31；钟房页上牌、下牌同一条）。根本没发出去的（OfflineError）照旧写没做成
 */
export const failText = (title: string, e: unknown, act?: string): { title: string; body: string } =>
  act && e instanceof UncertainError && !(e instanceof OfflineError)
    ? { title: `没收到回话，不确定${act}了没有`, body: '先看这间房现在的样子：已经是要的就不用再按，没变再按一次' }
    : { title, body: errorMessage(e) };

/** 设维修：问预计多久修好（选一档，或输小时数、天数）。Esc、看不懂的（用 no 提示一句）为 null */
export async function askRepairUntil(kit: ReturnType<typeof useAsk>, what: string, now: () => number, no: (title: string) => void): Promise<Date | null> {
  const v = await kit.askFor({
    title: `预计多久修好 · ${what}`,
    prompt: '按数字选一档，或输小时数（12）、天数（2天）',
    options: REPAIR_CHOICES.map((x) => ({ label: x.label, sub: `预计 ${formatDateTime(now() + x.hours * 3_600_000)}`, value: String(x.hours) })),
    placeholder: '12 或 2天',
  });
  const m = v?.trim().match(/^(\d+(?:\.\d+)?)\s*(天|d)?$/i);
  const hours = m ? Number(m[1]) * (m[2] ? 24 : 1) : 0;
  if (hours > 0 && hours <= 365 * 24) return new Date(now() + hours * 3_600_000);
  if (v !== null) no(m ? '预计时间要比现在晚、一年以内' : '输小时数（12）或天数（2天），或按数字选一档');
  return null;
}

/**
 * 选填的一句说明、备注（照柚子旧版对话框里选填的「说明」「备注」框，最多 MAX_ROOM_NOTE 个字）：空着回车 = 不写；Esc 为 null（不做了）。
 * 写长了再问一遍（旧版的框打不进去更多的字）
 */
export async function askNote(kit: ReturnType<typeof useAsk>, title: string, hint: string): Promise<string | null> {
  for (let long = 0; ; ) {
    const v = await kit.askFor({
      title,
      prompt: `${long ? `刚才写了 ${long} 个字，最多 ${MAX_ROOM_NOTE} 个，写短一点。` : ''}${hint}；选填，空着回车 = 不写`,
      placeholder: '选填',
      fallback: '',
    });
    if (v === null) return null;
    const t = v.trim();
    if (t.length <= MAX_ROOM_NOTE) return t;
    long = t.length;
  }
}

// ── 认刷卡（需求方 2026-12-01：敲手牌号的地方都认刷卡，共用部件 deskCard.ts） ──

/**
 * 就地问的是手牌号（大厅开单的一行、包房开单、客房入住、补单、到房核对）：问的时候记在这里，页面的认刷卡看到它就把滴到的牌号填进去。
 * used：这一次里前面已经用了的手牌（大厅开单前面几行），再滴不读，只提示「本次已刷」。
 * 一个页面同时只问一句，记一份就够；对上标题、说明才算（问句被别的问句顶掉时不会认错）
 */
export type TagAsk = { title: string; prompt: string; used: readonly string[] };
export const roomTagAsk: { current: TagAsk | null } = { current: null };

/** 问一句手牌号（同 kit.askFor；另记下「问的是手牌」，滴卡时填进去） */
export async function askTag(kit: ReturnType<typeof useAsk>, a: Omit<Ask, 'resolve'>, used: readonly string[] = []): Promise<string | null> {
  const mark: TagAsk = { title: a.title, prompt: a.prompt, used };
  roomTagAsk.current = mark;
  try {
    return await kit.askFor(a);
  } finally {
    if (roomTagAsk.current === mark) roomTagAsk.current = null;
  }
}

/** 现在问的是不是手牌号 */
export const tagAskOf = (ask: Pick<Ask, 'title' | 'prompt'> | null): TagAsk | null => {
  const t = roomTagAsk.current;
  return ask && t && ask.title === t.title && ask.prompt === t.prompt ? t : null;
};

/**
 * 选项里列的是几位客人 / 几个钟（label 以「手牌 牌号」开头：几位客人先问是哪一位、几个钟先问是哪一个；
 * 输入框里敲的对上几样时 label 是「手牌 · 手牌 牌号」）时，滴到的牌对上哪几项；不是这种问句为 undefined。
 * 一张牌对上几项（同一位客人的几个钟）由页面让人按数字键选
 */
export function tagOptionsOf(ask: Pick<Ask, 'options'> | null, code: string): { value: string }[] | undefined {
  const opts = ask?.options ?? [];
  const tagged = opts.map((o) => ({ o, tag: /^(?:手牌 · )?手牌 (\S+)/.exec(o.label)?.[1] ?? null })).filter((x) => x.tag !== null && x.tag !== '·');
  if (!tagged.length) return undefined;
  return tagged.filter((x) => x.tag === code).map((x) => x.o);
}

/** 按芯片号查到的牌在房态能不能用：要有在店的客人（房态只给在店的客人安排、挂账）；能用为 null */
export const roomCardProblem = (f: TagCardFound) => (f.visit ? null : noGuestReason(f));

/**
 * 数字键选项先等一下再选：键盘式读卡器打卡号时前三个字（慢的读卡器整串）会先进页面，就地问一句有选项时 1–9 是选哪一项——
 * 卡号以 1–9 开头就会把选项按下去。等这么久里又来了字（读卡器的下一个字、读卡器的回车）这一下就不算；人按一个数字键只是晚一点点才选。
 * 要比 deskCard 认慢读卡器的字间隔（SWIPE_SLOW_GAP_MS，120 毫秒；房态页用的就是它）长出一截：认得出的读卡器下一个字一定在这之前到。
 * 比它还慢的读卡器整串都不算刷卡（同人手敲），第一个数字照样选中那一项
 */
export const DIGIT_HOLD_MS = SWIPE_SLOW_GAP_MS + 30;
export function createDigitHold(ms = DIGIT_HOLD_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let run: (() => void) | null = null;
  const take = () => {
    clearTimeout(timer);
    timer = undefined;
    const r = run;
    run = null;
    return r;
  };
  return {
    /** 等 ms 再做 fn（替掉还没做的那一下） */
    defer(fn: () => void) {
      take();
      run = fn;
      timer = setTimeout(() => take()?.(), ms);
    },
    /** 不做了（是读卡器的字） */
    cancel() {
      take();
    },
    /** 马上做（人接着按了回车） */
    flush() {
      take()?.();
    },
    pending: () => run !== null,
  };
}

/** 这间房的状态用不上这个键时，说一句能用哪几个（房间页的 F 键、命令按了不管用时） */
export const stateHintOf = (r: RoomCard): string =>
  r.kind === 'hotel'
    ? r.status === 'in_use'
      ? '退房按 F6，点单输 dd'
      : HOTEL_KEYS_HINT
    : (r.status === 'free' || r.status === 'booked') && !isServiceRoom(r)
      ? // 店主 2026-12-15 需求 3：虫洞位、电竞机位、娱乐室不安排技师，不写康美养生那一套；2026-12-16 第 59 节：虫洞、电竞房跟台位一样开，轰趴房先开房
        // 店主 2026-12-18（第 69 节）：剩下的是业态不在技师服务类、也不是开单即占用、休息大厅的房（价格表导入时业态写成了房间类型名，如「足浴包房」），开不了房，说去哪改
        // 店主 2026-12-18（第 71 节）：开单计时的房也说「开房」（右栏有「开房」按钮）；业态像开房计时的（棋牌房、轰趴房）说去「开单即占用」里加
        `${opensLikeTable(r) ? '刷手牌或回车开台，' : isPartyHost(r) ? '回车开房（登记开房的手牌），开了再给客人安排康美项目、点单，' : r.kind === 'party' ? '回车开房（开单计时），' : `${cannotOpenText(r.businessType)}；`}F10 标待清，F11 维修`
      : r.status === 'free' || r.status === 'booked'
        ? `${opensRoomOnly(r) ? '回车开房（不做项目），' : ''}刷手牌安排项目，F8 ${r.kind === 'hall' ? '安排休息' : '指定这间'}，F10 标待清，F11 维修`
        : r.status === 'dirty'
          ? '回车清洁完成，F11 报修'
          : r.status === 'inspect'
            ? '回车查房完成，F10 标回待清，F11 报修'
            : r.status === 'maintenance'
              ? maintenancePending(r)
                ? `维修期间客人走了还没${maintenancePending(r) === 'dirty' ? '清洁' : '查房'}：ft 改房态里先${maintenancePending(r) === 'dirty' ? '清洁完成' : '查房完成'}；回车恢复使用`
                : `回车恢复使用，F11 改维修信息；不参与自动派房，${r.kind === 'hall' ? 'F8 安排休息' : 'F8 指定这间、敲房号'}照常能派`
              : r.status === 'blocked'
                ? '占用中：回车取消占用（取消以后才能用），ft 改占用原因'
                : !isServiceRoom(r)
                  ? r.wormhole?.stay
                    ? '再刷这张手牌、回车或按 F6 离开'
                    : r.usage?.people
                      ? '回车加人、移出或换付费人；结束计费按 F6，开错了输 cf 撤单'
                      : r.usage && opensLikeTable(r)
                        ? '再刷开台的手牌、回车或按 F6 结束；开错了输 cf 撤单'
                        : partyOpen(r)
                          ? 'F8 或刷客人的手牌安排康美项目，dd 点单，F6 结束计费，开错了输 cf 撤单'
                          : r.usage
                            ? '结束计费按 F6，开错了输 cf 撤单'
                            : '有客人在用'
                  : '回车打开客人的操作；钟都做完了按 F10 马上转待清';

/**
 * 房内操作的功能键与点击入口共用（店主 2026-12-19，docs/CRM_ROOM_FLOW.md 第 73 节）：
 * 加钟、加项目、换技师、换项目、上下钟均须基于房内已有进行中项目（加钟还须已上钟）；
 * 已开房但尚无进行中项目的技师房 / 休息床位，跟轰趴一样出「安排项目」大按钮（partyLeadActs 提到上面）。
 */
export function projectRoomActions(
  sel: RoomCard,
  roomActions: boolean,
  canArrange: boolean,
  handlers: (() => void) | { changeItem: (r: RoomCard) => unknown; arrangeRoomItem?: (r: RoomCard) => unknown },
  arrangeInRoom?: () => void,
  /** 「客房入住、退房」权限：结束计费、客房退房要它。不给就不看（只看技师房的用例） */
  canOperate = true,
) {
  const change = typeof handlers === 'function' ? handlers : () => void handlers.changeItem(sel);
  const arrange = arrangeInRoom ?? (typeof handlers === 'function' || !handlers.arrangeRoomItem ? undefined : () => void handlers.arrangeRoomItem!(sel));
  const open = openSessionsOf(sel);
  const hasOpen = open.length > 0;
  const hasServing = open.some((x) => x.s.status === 'serving');
  const hasAddable = open.some((x) => x.g.registrationId !== null && !x.g.pending);
  const permWhy = '要「房内项目操作」或「钟房派钟」权限';
  const idle = idleGuestsOf(sel).map((g) => g.tagCode);
  // 同房还有人在做的：写明是给先做完的哪一位
  const idleName = hasOpen ? `给 ${idle[0]}${idle.length > 1 ? ` 等 ${idle.length} 位` : ''} 安排项目` : '安排项目';
  return [
    ...(idle.length ? [{ key: 'arrange', name: idleName, on: roomActions, why: permWhy, run: arrange, noKbd: true }] : []),
    {
      key: 'F2',
      name: '加钟',
      on: roomActions && hasServing,
      why: !roomActions ? permWhy : hasOpen ? '还没上钟，上钟开始服务后才能加钟' : '房里没有正在服务的项目，请先安排项目并上钟',
    },
    {
      key: 'F3',
      name: '加项目',
      on: roomActions && hasAddable,
      why: !roomActions
        ? permWhy
        : sel.status !== 'in_use'
          ? '空房请先开房或刷手牌安排项目'
          : !hasOpen
            ? awaitingOf(sel).length > 0
              ? '房里的客人还在候排，请先排技师'
              : isPartyHost(sel)
                ? '房里还没有进行中的项目，请先点「安排康美项目」'
                : '房里还没有进行中的项目，请先点「安排项目」'
            : '这间的钟不是在房态登记的，请按 F8 同房加人',
    },
    { key: 'F4', name: '换技师', on: roomActions && hasOpen, why: !roomActions ? permWhy : '房里没有待上钟、在钟上的项目' },
    { key: 'hx', name: '换项目', on: roomActions && hasOpen, why: !roomActions ? permWhy : '房里没有待上钟、在钟上的项目', run: change },
    { key: 'F5', name: '上钟 / 下钟', on: roomActions && hasOpen, why: !roomActions ? permWhy : '房里没有待上钟、在钟上的项目' },
    {
      key: 'F6',
      name: sel.usage ? '结束计费' : sel.wormhole ? '离开' : '退房',
      on: sel.status === 'in_use' && (sel.usage || sel.hotel?.stay ? canOperate : !!sel.wormhole?.stay || (isServiceRoom(sel) && !hasOpen)),
      why: sel.usage || sel.hotel?.stay ? `${sel.usage ? '结束计费' : '退房'}要「客房入住、退房」权限，请前台或娱乐部来做` : '房里的项目都下钟了才能退房；没上钟、不做了的点那一单下面的「退项目」',
    },
    { key: 'F7', name: '换房', on: sel.status === 'in_use' && isServiceRoom(sel), why: '有客人的技师房或休息大厅床位才能换房' },
    isPartyHost(sel)
      ? { key: 'F8', name: '安排康美项目', on: partyOpen(sel) && canArrange, why: '轰趴房开单计时（登记开房的手牌）以后才能安排；要「钟房派钟」或「项目安排」权限' }
      : sel.kind === 'hall'
        ? { key: 'F8', name: '安排休息', on: canHostByHand(sel), why: '空着的大厅床位才能安排休息（维修的照常能安排，占用的先取消占用）' }
        : { key: 'F8', name: '同房加人', on: isServiceRoom(sel) && (sel.status === 'in_use' || canHostByHand(sel)), why: '有位置的技师房才能加人（维修的照常能派，占用的先取消占用）' },
    { key: 'F9', name: '排候排的技师', on: awaitingOf(sel).length > 0, why: '这间没有候排的客人' },
  ];
}
