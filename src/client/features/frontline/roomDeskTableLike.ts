/**
 * 店主 2026-12-16（docs/CRM_ROOM_FLOW.md 第 59 节）：休闲娱乐「房间」页上——
 *   · 「关于休闲娱乐板块只允许轰趴房可以安排康美养生的项目」：刷手牌开「这一单」（项目、技师）只在开着的轰趴房里，不往康美养生的房间排；
 *   · 「虫洞和电竞房开台的流程还是跟台位那边的流程是一样的操作」：刷手牌 → 开哪一间（回车开选中的、或第一间空的）→ 开上；
 *     再刷同一张手牌问要不要结束。电竞房这类开单计时的照台位记使用单（1 位、问备注），虫洞照 FT-18 的虫洞单（性别、虫洞费一次收）。
 * 这里是不碰页面状态的几样：刷到手牌以后做什么、「开哪一间」列什么、虫洞下单与离开。
 */
import { normalizeTagCode } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import type { RoomCard as Room, RoomCenterBoard, RoomGuestLookup } from '@shared/room-center';
import type { useAsk } from './deskKit';
import type { useRoomAction } from './roomQueries';
import { roomUrl } from './roomQueries';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { askTag, openable, opensLikeTable, partyOpen, roomName, tagLike, tagOpenAt } from './roomDeskModel';

/**
 * 休闲娱乐「房间」页刷到（敲了）一张手牌、没在安排时做什么：
 *   end = 这张手牌开着的电竞房、虫洞（跟台位一样：再刷就是问结束）；
 *   opener = 这张手牌开着的轰趴房（问给他安排康美项目还是结束计时）；
 *   items = 选中的是开着的轰趴房：给这位客人在这间安排康美项目；
 *   open = 选中的是空着、跟台位一样开的：开这一间；
 *   party = 选中的是空着的别的开单计时的房间（轰趴房、娱乐室、棋牌房）：用这张手牌开单计时（照旧问人数、备注）；
 *   choose = 别的：照台位问「开哪一间」
 */
export type LeisureTagRoute =
  | { kind: 'end'; room: Room }
  | { kind: 'opener'; room: Room }
  | { kind: 'items'; room: Room }
  | { kind: 'open'; room: Room }
  | { kind: 'party'; room: Room }
  | { kind: 'choose' };

export function leisureTagRoute(rooms: readonly Room[], sel: Room | null, tag: string): LeisureTagRoute {
  const mine = tagOpenAt(rooms, tag);
  if (mine && partyOpen(mine)) return { kind: 'opener', room: mine };
  // 这张手牌开着的别的（电竞房、虫洞，与娱乐室这类开单计时的）：再刷就是问结束（结束那一问再确认一次）
  if (mine && mine.spaceId !== null) return { kind: 'end', room: mine };
  if (sel && partyOpen(sel)) return { kind: 'items', room: sel };
  if (sel && opensLikeTable(sel) && openable(sel)) return { kind: 'open', room: sel };
  if (sel && sel.kind === 'party' && sel.spaceId !== null && openable(sel)) return { kind: 'party', room: sel };
  return { kind: 'choose' };
}

/** 「开哪一间」的选项：先列空着、跟台位一样开的（选中的那一间排第一，回车就开它），再列开着的轰趴房（给这位客人安排康美项目）；最多 9 项 */
export function leisureChoices(shown: readonly Room[], sel: Room | null): { room: Room; act: 'open' | 'items' }[] {
  const free = shown.filter((r) => opensLikeTable(r) && openable(r));
  const first = sel && free.includes(sel) ? [sel, ...free.filter((r) => r !== sel)] : free;
  const parties = shown.filter(partyOpen);
  return [...first.map((room) => ({ room, act: 'open' as const })), ...parties.map((room) => ({ room, act: 'items' as const }))].slice(0, 9);
}

/** 虫洞的性别：按入场的区（男宾、女宾）带上；儿童区、没查到客人的问 */
export const wormholeGenderOf = (zone: RoomGuestLookup['zone'] | null | undefined): 'male' | 'female' | null => (zone === 'male' || zone === 'female' ? zone : null);

type BillOp = ReturnType<typeof useFrontdeskOp<RoomCenterBoard | true>>;
export interface WormholeCtx {
  kit: ReturnType<typeof useAsk>;
  /** 虫洞下单要「前台操作」（服务端 /rooms/:id/wormhole 的门槛）；离开有「前台操作」或「钟房派钟」其一 */
  canOpen: boolean;
  canLeave: boolean;
  fee: RoomCenterBoard['wormholeFee'];
  /** 下单挂虫洞费：按挂账认「结果待确认」（服务端编号记在 bill_post） */
  bill: BillOp;
  /** 离开：按房间认（space_dispatch），选中的就是这一间 */
  moves: ReturnType<typeof useRoomAction>;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  refresh: (b?: RoomCenterBoard | null) => void;
}

/** 虫洞下单（FT-18 的三步：手牌、性别、哪一个）：已经刷了手牌的不再问；性别按入场的区带上，问的时候写清虫洞费 */
export async function openWormhole(c: WormholeCtx, r: Room, preset: { tag?: string; zone?: RoomGuestLookup['zone'] | null } = {}) {
  if (!c.canOpen) return c.no('虫洞下单要「前台操作」或房态权限', '请前台、康美部或值班经理开');
  if (r.spaceId === null) return;
  const raw = preset.tag ?? (await askTag(c.kit, { title: `开台 · ${roomName(r)}`, prompt: '刷客人的手牌，或输牌号', placeholder: '手牌号' }));
  if (!raw?.trim()) return;
  const tag = normalizeTagCode(raw);
  if (!tagLike(tag)) return c.no('牌号格式不对', '例如 A023、1088');
  const feeText = c.fee ? `虫洞费 ${c.fee.name} ${formatYuan(c.fee.price)} 挂到手牌 ${tag}（一次收）` : '后台没设虫洞费，不收费';
  const known = wormholeGenderOf(preset.zone);
  const order = known === 'female' ? (['female', 'male'] as const) : (['male', 'female'] as const);
  const v = await c.kit.askFor({
    title: `开台 · ${roomName(r)} · 手牌 ${tag}`,
    prompt: `${known ? `按入场的区是${known === 'male' ? '男宾' : '女宾'}，回车开上` : '男宾还是女宾？'}；${feeText}`,
    options: order.map((g) => ({ label: g === 'male' ? '男宾' : '女宾', sub: g === known ? '按入场的区' : undefined, value: g })),
  });
  if (v !== 'male' && v !== 'female') return;
  const fee = c.fee?.price ?? 0;
  const done = await c.bill.submit((key) => ({
    url: roomUrl(r.spaceId!, 'wormhole'),
    body: { clientKey: key, tagCode: tag, gender: v, expectedFee: fee },
    tagCodes: [tag],
    summary: `虫洞入住 ${r.code}（手牌 ${tag}）`,
    amount: fee || null,
  }));
  if (!done) return;
  c.refresh(done === true ? null : done);
  c.say(`${roomName(r)}开上了，手牌 ${tag}`, `${c.fee ? `${feeText}；` : ''}客人走了再刷这张手牌或按 F6「离开」；结账离店时自动空出来`, r.key);
}

/** 虫洞离开（再刷同一张手牌、F6）：结束这张虫洞单，费用照收；清洁时段里转待清 */
export async function leaveWormhole(c: WormholeCtx, r: Room) {
  const stay = r.wormhole?.stay;
  if (!stay) return c.no(`${roomName(r)}现在没人`);
  if (!c.canLeave) return c.no('虫洞离开要「前台操作」「钟房派钟」或房态权限');
  const v = await c.kit.askFor({
    title: `结束 · ${roomName(r)} · 手牌 ${stay.tagCode}`,
    prompt: `客人离开虫洞；${stay.fee > 0 ? `虫洞费 ${formatYuan(stay.fee)} 开的时候已挂到手牌，照收` : '没收虫洞费'}`,
    options: [{ label: '确认离开', value: 'ok' }],
  });
  if (v !== 'ok') return;
  if (!(await c.moves.run('wormhole-leave', { expectedVersion: r.version }, `虫洞离开 ${r.code}（手牌 ${stay.tagCode}）`))) return;
  c.say(`${roomName(r)}空出来了`, `手牌 ${stay.tagCode} 离开；清洁时段里的先转待清`, r.key);
}
