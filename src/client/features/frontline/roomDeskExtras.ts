/**
 * 前端线第二波：新房态里补的几样柚子现有功能（需求方 2026-12-01 第 7 条）——零售 / 杂项、房间里点水吧果吧、补单；
 * 第 3 批 3d-3 加开瓶费（FJ26：房型「能挂开瓶费」的房，选酒种与支数挂到手牌，走零售 / 杂项同一个接口）。
 * 接口、规矩都照柚子旧版房态（RoomExtrasDialogs、RoomOrders、RoomFutianDialogs）；操作方式照 demo：右下就地问一句，不弹窗——
 * 点单、零售 / 杂项选东西除外：店主 2026-12-15 起弹出点选窗口（roomCartPicker.tsx），问一句只问挂到哪位、点哪一处。
 * 房间历史是只读的，在 RoomDeskSide 里显示。
 */
import { useEffect, useState } from 'react';
import type { MenuDish, DiningMenu } from '@shared/dining';
import { orderDrinksOnly, orderOutletsOf } from '@shared/dining-v8115';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { formatYuan, parseYuan } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import type { Permission } from '@shared/permissions';
import { BACKFILL_WINDOW_HOURS as MAX_BACKFILL_HOURS, SLIP_NO_PATTERN } from '@shared/backfill';
import type { RoomCard as Room, RoomCenterBoard, RoomGuestLookup, RoomSellerLookup } from '@shared/room-center';
import { ROOM_ORDER_OUTLET_LABELS, type RoomOrderOutlet, type RoomOrderResult } from '@shared/room-orders';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { normalizeTagCode } from '@shared/frontdesk';
import { CORKAGE_CATEGORY } from '@shared/room-fees';
import { usagePrimary } from '@shared/usages';
import { shiftDate } from '@shared/labels';
import { api } from '../../lib/api';
import { serverNowMs } from '../../lib/serverClock';
import { storeTimeAt, storeToday } from '../../lib/storeTime';
import { formatTime } from '../../lib/utils';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { stillUnplaced } from '../frontdesk/unplaced';
import { roomOrderTarget } from './roomOutlets';
import { cartText, orderLinesOf, roomOrderPaid } from './roomDeskMerge';
import type { CartPickReq, CartPickResult } from './roomCartPicker';
import {
  askNote,
  askTag,
  askTier,
  byTechNo,
  canDo,
  cantServe,
  chargeableRoom,
  dispatchable,
  dualTierOf,
  itemsForRoom,
  notFitText,
  priceFor,
  roomChargeTargets,
  roomName,
  techLabel,
  techPick,
  tierAsked,
  tierLabel,
  type RoomTalk,
} from './roomDeskModel';

export interface ExtrasCtx extends RoomTalk {
  board: RoomCenterBoard | undefined;
  clock: ClockroomBoard | undefined;
  catalogItems: ServiceItem[];
  can: (p: Permission) => boolean;
  /** 这个账号能点的出品口（水吧、果吧；餐饮另走点单页） */
  outletsAllowed: RoomOrderOutlet[];
  seller: RoomSellerLookup | null;
  bill: ReturnType<typeof useFrontdeskOp<RoomCenterBoard | true>>;
  order: ReturnType<typeof useFrontdeskOp<unknown>>;
  refresh: () => void;
  /** asRoom：房间点单整个去点单页（店主 2026-12-15：康美部照餐饮部在桌台点菜一样点，「桌号」是这间房） */
  goDining: (r: Room, asRoom?: boolean) => void;
  /** 康美部（只看房态的账户）在房里点单都去点单页（店主 2026-12-15，orderDeskRoom.ts）；别的岗位水吧、果吧照旧在这里就地点 */
  orderPage: boolean;
  /** 弹出点选窗口挑东西（roomCartPicker.tsx 的 useCartPicker） */
  pickCart: (req: CartPickReq) => Promise<CartPickResult | null>;
}

/** 顶上「没加上的单」的「去处理」（frontdesk/UnplacedBanner，BK16）只带房间：选中那一间，在那里重新加；地址由筛选写回时去掉 */
export function useRoomFromUrl(params: URLSearchParams, board: RoomCenterBoard | undefined, open: (r: Room | undefined) => void) {
  const rk = params.get('resume') ? null : params.get('rk');
  const [key, setKey] = useState<string | null>(null);
  useEffect(() => {
    if (rk) setKey(rk);
  }, [rk]);
  useEffect(() => {
    if (!key || !board) return;
    setKey(null);
    open(board.rooms.find((r) => r.key === key));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, board]);
}

/**
 * 房里点单、零售被明确拒绝（客人刚被别处结了账、价格变了……）的那一单（防并发 BK17）：窗口一确认就关了，再给同一位客人点的时候放回来，不用重新挑。
 * 只记在这一页的内存里；结果待确认的不记（可能已经入账，放回来会再点一遍）
 */
const refusedCarts = new Map<string, { op: string; cart: CartPickResult }>();

export function useRoomExtras(c: ExtrasCtx) {
  const { kit, no } = c;
  const pickCart = async (key: string, req: CartPickReq) => {
    const kept = refusedCarts.get(key);
    // 在顶上点了「不用加了」、在别的页面加上了的不放回来
    const picked = await c.pickCart({ ...req, ...(kept && stillUnplaced(kept.op) ? { again: kept.cart } : {}) });
    if (picked) refusedCarts.delete(key);
    return picked;
  };
  const keepRefused = (key: string, cart: CartPickResult, op: { lastRefused: () => string | null }) => {
    const refused = op.lastRefused();
    if (refused) refusedCarts.set(key, { op: refused, cart });
  };

  /** 几位客人时先问挂到哪位的手牌上 */
  /** 挂到哪位：开着使用单的房（棋牌房、轰趴房）主手牌排第一、再是房里登记着的客人（店主 2026-12-20），然后是做项目的客人 */
  const pickGuest = async (r: Room, title: string): Promise<{ visitId: number; tagCode: string } | null> => {
    const who = roomChargeTargets(r, (g) => `${g.guest} · 账上 ${formatYuan(g.billAmount)}`);
    if (who.length <= 1) return who[0] ?? null;
    const v = await kit.askFor({
      title: `${title} · ${roomName(r)}`,
      prompt: '挂到哪位客人的手牌上？',
      options: who.map((g) => ({ label: `手牌 ${g.tagCode}`, sub: g.sub, value: String(g.visitId) })),
    });
    return who.find((g) => String(g.visitId) === v) ?? null;
  };
  const noGuests = (r: Room) => !chargeableRoom(r);
  /** 选好的挂到这位客人的手牌（零售 / 杂项、开瓶费走同一个接口）；被拒绝的把选好的留着，下一次接着用 */
  const postGoods = async (
    what: string,
    r: Room,
    g: { visitId: number; tagCode: string },
    again: string,
    cart: CartPickResult,
    names: string[],
    total: number,
    customLines: { name: string; amount: number }[] = [],
  ) => {
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/rooms/${r.spaceId}/goods`,
      body: { clientKey: key, visitId: g.visitId, lines: cart.lines.map((l) => ({ itemId: l.id, quantity: l.qty })), customLines: customLines, expectedTotal: total },
      tagCodes: [g.tagCode],
      summary: `${what} ${roomName(r)}：${names.join('、')}`,
      amount: total,
      visitIds: [g.visitId],
    }));
    if (!done) return keepRefused(again, cart, c.bill);
    c.refresh();
    c.say(`${names.join('、')} 挂到手牌 ${g.tagCode}`, `合计 ${formatYuan(total)}，离店时在收银台结`, r.key);
  };

  /** 零售 / 杂项（输 zx）：香烟、清洁费这类直接挂到房里客人的手牌；能挂哪些分类后台设；手动金额要「手动输入消费金额」权限（照柚子） */
  const goods = async (r: Room) => {
    if (!c.can('frontdesk.operate') && !c.can('room.session') && !c.can('room.dispatch')) return no('零售 / 杂项要「前台挂账」「房内项目操作」或「房间调度」权限');
    if (noGuests(r)) return no(`${roomName(r)}里没有客人`, '零售 / 杂项挂在房里客人的手牌上');
    const cats = c.board?.goodsCategories ?? [];
    const pool = c.catalogItems.filter((i) => i.active && !i.technicianRequired && cats.includes(i.category));
    if (!pool.length && !c.can('consume.customAmount')) return no('后台还没设能挂的零售分类', '在后台「房态中心规则」里设');
    const g = await pickGuest(r, '零售 / 杂项');
    if (!g) return;
    const again = `goods:${g.visitId}`;
    const cart = await pickCart(again, {
      title: `零售 / 杂项 · ${roomName(r)} · 手牌 ${g.tagCode}`,
      pool: pool.map((i) => ({ id: i.id, name: i.name, price: i.price, group: i.category })),
      confirm: '挂到手牌',
      ...(c.can('consume.customAmount') ? { extra: { label: '手动金额的杂项', sub: '如清洁费按实际收' } } : {}),
    });
    if (!cart) return;
    const custom: { name: string; amount: number }[] = [];
    if (cart.extra) {
      const name = await kit.askFor({ title: '手动金额的杂项', prompt: '写杂项名称（如 清洁费）', placeholder: '名称' });
      if (!name?.trim()) return;
      const a = await kit.askFor({ title: `杂项 · ${name.trim()}`, prompt: '收多少钱？', placeholder: '金额，如 50' });
      const amount = a ? parseYuan(a) : null;
      if (!amount || amount <= 0) return no('金额没看懂', '只输数字，例如 50');
      custom.push({ name: name.trim().slice(0, 32), amount });
    }
    if (!cart.lines.length && !custom.length) return;
    const total = cart.lines.reduce((a, l) => a + l.price * l.qty, 0) + custom.reduce((a, l) => a + l.amount, 0);
    const names = [...cart.lines.map((l) => `${l.name}×${l.qty}`), ...custom.map((x) => `${x.name} ${formatYuan(x.amount)}`)];
    await postGoods('零售 / 杂项', r, g, again, cart, names, total, custom);
  };

  /**
   * 开瓶费（输 kp，3d-3，FJ26）：房型「能挂开瓶费」的房（轰趴房），从「开瓶费」分类里选酒种与支数，挂到手牌（走零售 / 杂项同一个接口，
   * 服务端核对房型）。计费中的房先问付费人那张（排在第一位），轰趴房先问主手牌（店主 2026-12-20）；开瓶费勾了「不收服务费」的，结账不算服务费
   */
  const corkage = async (r: Room) => {
    if (!c.can('frontdesk.operate') && !c.can('room.session') && !c.can('room.dispatch')) return no('开瓶费要「前台挂账」「房内项目操作」或「房间调度」权限');
    if (!r.corkage) return no(`${roomName(r)}的房型不能挂开瓶费`, '店主在后台「房间 → 房型与房价」的收费里勾「能挂开瓶费」');
    if (noGuests(r)) return no(`${roomName(r)}里没有客人`, '开瓶费挂在房里客人的手牌上');
    const pool = c.catalogItems.filter((i) => i.active && !i.technicianRequired && i.category === CORKAGE_CATEGORY);
    if (!pool.length) return no('后台还没建开瓶费', `在「价目与套餐 → 消费项目」建分类为「${CORKAGE_CATEGORY}」的项目（白酒、洋酒、红酒），勾「不收服务费」`);
    // 计费中的技师服务房付费人排第一；开着使用单的房主手牌本来就排第一（roomChargeTargets）
    const payer = r.fee?.payerVisitId ?? (r.usage ? usagePrimary(r.usage).visitId : null);
    const ordered = payer === null ? r : { ...r, guests: [...r.guests].sort((a, b) => Number(b.visitId === payer) - Number(a.visitId === payer)) };
    const g = await pickGuest(ordered, '开瓶费');
    if (!g) return;
    const again = `corkage:${g.visitId}`;
    const cart = await pickCart(again, {
      title: `开瓶费 · ${roomName(r)} · 手牌 ${g.tagCode}${g.visitId === payer ? (r.usage ? '（主手牌）' : '（房费付费人）') : ''}`,
      pool: pool.map((i) => ({ id: i.id, name: i.name, price: i.price, group: i.category })),
      confirm: '挂到手牌',
    });
    if (!cart?.lines.length) return;
    const total = cart.lines.reduce((a, l) => a + l.price * l.qty, 0);
    const names = cart.lines.map((l) => `${l.name}×${l.qty}`);
    await postGoods('开瓶费', r, g, again, cart, names, total);
  };

  /**
   * 点单（输 dd）：水吧、果吧在这里就地点（走房态点单，出品单送到对应出品口）；餐饮带着手牌、房号去新版点单页（照柚子 8.2.37：餐饮走点单页同一接口）。
   * 在餐厅只能点酒水的岗位（娱乐部，店主 2026-12-31），那一项写「酒水」
   */
  const roomOrder = async (r: Room) => {
    if (r.status !== 'in_use') return no(`${roomName(r)}里没有客人，没法点单`, '先选一间有客人的房');
    const target = roomOrderTarget(r);
    if (!target.visitId) return no(`${roomName(r)}里没有客人，没法点单`);
    const outlets: (RoomOrderOutlet | 'restaurant')[] = [
      ...c.outletsAllowed.filter((o) => r.orderOutlets.includes(o)),
      ...(r.orderOutlets.includes('restaurant') && c.can('dining.order') && orderOutletsOf(c.can).includes('restaurant') ? (['restaurant'] as const) : []),
    ];
    if (!outlets.length) return no(r.orderOutlets.length ? '你的岗位不能在这间房点单' : `${roomName(r)}没有开点单`, r.orderOutlets.length ? undefined : '店里后台「房态中心房型」可以开');
    if (c.orderPage) return c.goDining(r, true);
    let outlet = outlets[0]!;
    if (outlets.length > 1) {
      const kitchen = orderDrinksOnly(c.can) ? { label: '酒水', sub: '餐饮酒水 · 去点单页' } : { label: '餐饮', sub: '去点单页（新版）' };
      const v = await kit.askFor({
        title: `点单 · ${roomName(r)}`,
        prompt: `挂在手牌 ${target.tagCode} 上；点哪一处？`,
        options: outlets.map((o) => ({ ...(o === 'restaurant' ? kitchen : { label: ROOM_ORDER_OUTLET_LABELS[o], sub: '在这里就地点' }), value: o })),
      });
      const got = outlets.find((o) => o === v);
      if (!got) return;
      outlet = got;
    }
    if (outlet === 'restaurant') return c.goDining(r);
    // 能点哪些菜由服务端的房态点单菜单定（菜品 SKU 表第 2 批起看菜品表「其他包房」那一列），这里不再另按分类筛
    let menu: DiningMenu;
    try {
      menu = await api.get<DiningMenu>('/api/room-center/order-menu');
    } catch (e) {
      return c.fail('菜单没取到', e);
    }
    const simple = (d: MenuDish) => !d.methodGroups?.some((g) => g.required) && !(d.combo ?? []).some((p) => p.swaps?.length) && !d.priceMode && !d.offSale;
    const here = menu.dishes.filter((d) => d.outlet === outlet && d.remaining !== 0 && !d.offSale);
    const pool = here.filter(simple);
    const freeFruit = Boolean(menu.rules.fruitFree) && outlet === 'fruit';
    if (!pool.length) return no(`${ROOM_ORDER_OUTLET_LABELS[outlet]}现在没有能点的`, '要选规格、做法的到「点单」页点（选水吧 / 果吧那一栏；要点单权限）');
    const again = `${outlet}:${target.visitId}`;
    const cart = await pickCart(again, {
      title: `${ROOM_ORDER_OUTLET_LABELS[outlet]} · ${roomName(r)} · 手牌 ${target.tagCode}`,
      pool: pool.map((d) => ({ id: d.id, name: d.name, price: d.price, group: d.group, remaining: d.remaining })),
      confirm: '下单',
      notes: true,
      elsewhere: { names: here.filter((d) => !simple(d)).map((d) => d.name), where: '要选做法、换菜或称重，请到「点单」页点（要点单权限）' },
      ...(freeFruit ? { freeText: '免费' } : {}),
      // 赠不赠、赠哪一杯由服务端按这位客人算：窗口里写的是菜单价，先说一声（同吧台页「每 N 小时赠一杯」）
      ...(outlet === 'water' && menu.rules.firstCupFree ? { totalNote: `菜单价；每 ${menu.rules.waterGiftHours ?? 2} 小时赠一杯，赠的不收，下完单写实际收多少` } : {}),
    });
    if (!cart || !cart.lines.length) return;
    const total = cart.lines.reduce((a, l) => a + l.price * l.qty, 0);
    const names = cartText(cart.lines);
    const { orderNote } = cart;
    const done = await c.order.submit((key) => ({
      url: `/api/room-center/rooms/${r.key}/orders`,
      // 挂给窗口标题写的那一位：不带的话服务端挂给提交那一刻的第一位，挑饮品的时候换了人就串到别人账上（内测复盘，2027-01-01）
      body: { clientKey: key, outlet, lines: orderLinesOf(cart.lines, outlet), expectedTotal: total, visitId: target.visitId, ...(orderNote ? { orderNote } : {}) },
      tagCodes: [target.tagCode],
      summary: `${ROOM_ORDER_OUTLET_LABELS[outlet]} ${names}`,
      amount: total,
    }));
    if (!done) return keepRefused(again, cart, c.order);
    // 下单成功回来的就是这一单；重提被拒、查回来才知道生效了的只有一个「是」，没有这一单
    const placed = (done as Partial<RoomOrderResult>).order ?? null;
    c.refresh();
    c.say(
      `已下单：${roomName(r)} · ${ROOM_ORDER_OUTLET_LABELS[outlet]}`,
      `${names}${orderNote ? `（整单备注：${orderNote}）` : ''}，${roomOrderPaid(placed, target.tagCode, freeFruit ? 0 : total)}；出品单已送到${ROOM_ORDER_OUTLET_LABELS[outlet]}`,
      r.key,
    );
  };

  /**
   * 补单（输 bd）：事后补录漏开的单或手工单——填实际开始时间（48 小时以内）、手工单号；钟单直接记成已做完、不动排位、不占房。
   * 要「按实际时间补录纸质单」权限（照柚子 RoomFutianDialogs）
   */
  const backfill = async (r: Room) => {
    if (!c.can('room.session') && (!c.can('frontdesk.backfill') || !c.can('technician.dispatch') || !c.can('frontdesk.operate'))) {
      return no('补单要「房内项目操作」，或同时有「按实际时间补录纸质单」「钟房派钟」「前台挂账」权限');
    }
    if (!c.seller) return no('出单员的工号没核对上', '稍等一下再试');
    const rules = c.clock?.techRules;
    const tagRaw = await askTag(kit, { title: `补单 · ${roomName(r)}`, prompt: '补的是哪张手牌？（客人要还在店）', placeholder: '手牌号', fallback: r.guests[0]?.tagCode });
    if (!tagRaw?.trim()) return;
    let guest: RoomGuestLookup;
    try {
      guest = await api.get<RoomGuestLookup>(`/api/room-center/guest?tag=${encodeURIComponent(normalizeTagCode(tagRaw))}`);
    } catch (e) {
      return c.fail(`手牌 ${normalizeTagCode(tagRaw)}`, e);
    }
    const items = c.catalogItems.filter((i) => i.active && i.technicianRequired && (!i.gender || i.gender === guest.zone));
    const q = await kit.askFor({ title: `补单 · 手牌 ${guest.tagCode}`, prompt: '做的什么项目？敲名字或首字母', placeholder: '项目' });
    if (!q?.trim()) return;
    const found = items.filter((i) => matchesQuery(normalizeQuery(q), [i.name, i.catalogCode ?? '']));
    // 店主 2026-12-15 需求 4：这间房的房型不做的项目不列（敲到了说清楚）
    const hits = itemsForRoom(found, r);
    if (!hits.length && found.length) return no(notFitText(found[0]!, r), '补的单请补到客人做项目的那间房');
    let item = hits[0];
    if (hits.length > 1) {
      const k = await kit.askFor({
        title: '补单 · 选项目',
        prompt: `「${q.trim()}」对上 ${hits.length} 个`,
        options: hits.slice(0, 9).map((i) => ({ label: i.name, sub: formatYuan(i.price), value: String(i.id) })),
      });
      item = hits.find((i) => String(i.id) === k);
    }
    if (!item) return no(`没有找到项目「${q.trim()}」`);
    // 双价项目专业价 / 资深价二选一，别的多档项目价格不跟技师等级时选一档（照旧版补单框，R-9）
    const picked = tierAsked(item, rules) ? await askTier(kit, item, `补单 · ${item.name}`) : null;
    if (tierAsked(item, rules) && !picked) return;
    const dualTier = dualTierOf(item, picked);
    const techs = (c.clock?.technicians ?? []).filter((t) => t.active).sort(byTechNo);
    // 数字键就是选那一项：工号前面要带 #（以前只写「敲工号」，敲 12 号第一下就选成了第 1 位，记到别人头上；试营业前排查，2026-12-31）
    const able = techs.filter(canDo(item, rules, dualTier));
    const tv = await kit.askFor({
      title: `补单 · ${item.name} · 哪位技师做的`,
      prompt: `按数字键选，或敲 #工号（补单不动排位）${able.length > 9 ? `；还有 ${able.length - 9} 位没列，敲 #工号 一样能选` : ''}`,
      options: able.slice(0, 9).map((t) => ({ label: techPick(t), sub: dispatchable(t) ? '在牌上' : '不在牌上', value: String(t.id) })),
      placeholder: '#工号',
    });
    if (!tv) return;
    const tech: BoardTechnician | undefined = techs.find((t) => String(t.id) === tv) ?? techs.find((t) => t.techNo.toUpperCase() === tv.replace(/^[#＃jJ]/, '').toUpperCase());
    if (!tech) return no(`没有 ${tv} 号技师`);
    const why = cantServe(tech, item, rules, dualTier);
    if (why) return no(`${tech.techNo} 号${why}`);
    const cv = await kit.askFor({
      title: `补单 · ${techLabel(tech)}`,
      prompt: '当时是轮钟还是点钟？',
      options: (['rotation', 'designated'] as CallType[]).map((x) => ({ label: CALL_TYPE_LABELS[x], value: x })),
    });
    const call = cv === 'rotation' || cv === 'designated' ? cv : null;
    if (!call) return;
    const sv = await kit.askFor({ title: '补单 · 实际几点开始的', prompt: `今天的时刻如「14:30」，或「90」= 90 分钟前；最多补 ${MAX_BACKFILL_HOURS} 小时以内的`, placeholder: '14:30 或 90' });
    if (!sv?.trim()) return;
    let startedAt: Date | null = null;
    const hm = sv.trim().match(/^(\d{1,2})[:：](\d{2})$/);
    // 门店系统的钟、门店时区（服务端按门店系统的钟核对补单窗口；前台电脑的钟、时区不准不影响，docs/CONVENTIONS.md 第 7 节）
    const nowMs = serverNowMs();
    if (hm) {
      const today = storeToday();
      startedAt = storeTimeAt(today, Number(hm[1]), Number(hm[2]));
      if (startedAt.getTime() > nowMs) startedAt = storeTimeAt(shiftDate(today, -1), Number(hm[1]), Number(hm[2]));
    } else if (/^\d{1,4}$/.test(sv.trim())) startedAt = new Date(nowMs - Number(sv.trim()) * 60_000);
    if (!startedAt || nowMs - startedAt.getTime() > MAX_BACKFILL_HOURS * 3_600_000) return no('开始时间没看懂或太早', `输「14:30」或分钟数；只能补 ${MAX_BACKFILL_HOURS} 小时以内的`);
    // 手工单号选填（8.3.43 起；以前服务端不填时记「补单」被数据库拒，页面先要求填）：空着回车 = 柚子记 BD-月日-时分
    const slip = await kit.askFor({
      title: '补单 · 手工单号',
      prompt: '纸质手工单上的编号（字母、数字、短横线）；没有纸质单直接回车，柚子记成 BD-月日-时分',
      placeholder: '手工单号（选填）',
      fallback: '',
    });
    if (slip === null) return;
    if (slip.trim() && !SLIP_NO_PATTERN.test(slip.trim())) return no('手工单号只能是字母、数字或短横线，最多 32 位', '没有纸质单就空着回车');
    // 选填的备注（照旧版补单框，R-8）
    const note = await askNote(kit, `补单 · 手牌 ${guest.tagCode} · ${item.name}`, '备注，例如漏开的原因');
    if (note === null) return;
    const p = priceFor(item, tech, rules, picked);
    if (p.unit === null) return no(`${item.name}没有${tierLabel(item, p.tier)}这一档价格`);
    const at = startedAt;
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/rooms/${r.spaceId}/backfill`,
      body: {
        clientKey: key,
        tagCode: guest.tagCode,
        itemId: item.id,
        tier: p.sendTier,
        quantity: 1,
        technicianId: tech.id,
        callType: call,
        sellerNo: c.seller!.no,
        slipNo: slip.trim(),
        startedAt: at.toISOString(),
        note,
        expectedTotal: p.unit!,
      },
      tagCodes: [guest.tagCode],
      summary: `补单 ${roomName(r)}：${item.name}（${techLabel(tech)} · ${CALL_TYPE_LABELS[call]}，${formatTime(at)} 开始）`,
      amount: p.unit,
      visitIds: [guest.visitId],
    }));
    if (!done) return;
    c.refresh();
    c.say(`已补单：手牌 ${guest.tagCode} · ${item.name}`, `${techLabel(tech)}，记成已做完、不动排位、不占房；${formatYuan(p.unit)} 挂到手牌`, r.key);
  };

  return { goods, corkage, roomOrder, backfill };
}
