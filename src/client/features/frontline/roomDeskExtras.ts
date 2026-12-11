/**
 * 前端线第二波：新房态里补的几样柚子现有功能（需求方 2026-12-01 第 7 条）——零售 / 杂项、房间里点水吧果吧、补单。
 * 接口、规矩都照柚子旧版房态（RoomExtrasDialogs、RoomOrders、RoomFutianDialogs）；操作方式照 demo：右下就地问一句，不弹窗。
 * 房间历史是只读的，在 RoomDeskSide 里显示。
 */
import { MAX_DISH_NOTE, type MenuDish, type DiningMenu } from '@shared/dining';
import { MAX_ORDER_NOTE } from '@shared/dining-v8115';
import type { BoardTechnician, ClockroomBoard } from '@shared/clockroom';
import { formatYuan, parseYuan } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import type { Permission } from '@shared/permissions';
import { BACKFILL_WINDOW_HOURS as MAX_BACKFILL_HOURS, SLIP_NO_PATTERN } from '@shared/backfill';
import type { RoomCard as Room, RoomCenterBoard, RoomGuestLookup, RoomGuestView, RoomSellerLookup } from '@shared/room-center';
import { ROOM_ORDER_OUTLET_LABELS, roomOrderCategoryOf, type RoomOrderConfig, type RoomOrderOutlet } from '@shared/room-orders';
import { CALL_TYPE_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { normalizeTagCode } from '@shared/frontdesk';
import { api } from '../../lib/api';
import type { useFrontdeskOp } from '../frontdesk/pending';
import { roomOrderTarget } from './roomOutlets';
import type { useAsk } from './deskKit';
import { cartText, orderLinesOf, type CartLine as Line } from './roomDeskMerge';
import { askNote, askTag, askTier, byTechNo, canDo, cantServe, dispatchable, dualTierOf, priceFor, roomName, techLabel, tierAsked, tierLabel } from './roomDeskModel';

export interface ExtrasCtx {
  kit: ReturnType<typeof useAsk>;
  board: RoomCenterBoard | undefined;
  clock: ClockroomBoard | undefined;
  catalogItems: ServiceItem[];
  can: (p: Permission) => boolean;
  /** 这个账号能点的出品口（水吧、果吧；餐饮另走点单页） */
  outletsAllowed: RoomOrderOutlet[];
  seller: RoomSellerLookup | null;
  bill: ReturnType<typeof useFrontdeskOp<RoomCenterBoard | true>>;
  order: ReturnType<typeof useFrontdeskOp<unknown>>;
  say: (title: string, body: string | undefined, roomKey: string | null) => void;
  no: (title: string, body?: string) => void;
  fail: (title: string, e: unknown) => void;
  refresh: () => void;
  goDining: (r: Room) => void;
}

/** 敲「可乐 2」「kl*2」：名字或首字母，后面可以跟数量 */
function parsePick(raw: string): { q: string; qty: number } {
  const m = raw.trim().match(/^(.*?)[\s*×xX]+(\d{1,2})$/);
  return m ? { q: m[1]!.trim(), qty: Math.max(1, Number(m[2])) } : { q: raw.trim(), qty: 1 };
}

export function useRoomExtras(c: ExtrasCtx) {
  const { kit, no } = c;

  /** 点单写备注（8.3.23，照柚子旧版点单面板）：给哪一样写口味备注（少冰、去籽……印在出品单上）；空着回车 = 不写 */
  const lineNote = async (title: string, lines: Line[]) => {
    let l = lines[0];
    if (lines.length > 1) {
      const k = await kit.askFor({ title, prompt: '给哪一样写备注？', options: lines.slice(0, 9).map((x) => ({ label: `${x.name}×${x.qty}`, sub: x.note || '还没写', value: String(x.id) })) });
      l = lines.find((x) => String(x.id) === k);
    }
    if (!l) return;
    const v = await kit.askFor({
      title: `备注 · ${l.name}`,
      prompt: `少冰、去籽……印在出品单上，最多 ${MAX_DISH_NOTE} 个字；空着回车 = 不写${l.note ? `（现在：${l.note}）` : ''}`,
      placeholder: '备注',
      fallback: '',
    });
    if (v === null) return;
    if (v.trim().length > MAX_DISH_NOTE) return no(`备注最多 ${MAX_DISH_NOTE} 个字`, '写短一点再试');
    l.note = v.trim();
  };

  /**
   * 一样一样往里加：敲名字或首字母（可以跟数量），对上几个再选；回车空着 = 加完了。
   * notes：点单时每样能写备注、整单能写备注（照柚子旧版点单面板）；零售 / 杂项不写
   */
  const buildCart = async <T extends { id: number; name: string; price: number }>(
    title: string,
    pool: T[],
    more?: { extra?: { label: string; sub: string }; notes?: boolean },
  ): Promise<{ lines: Line[]; extra: boolean; orderNote: string } | null> => {
    const lines: Line[] = [];
    let orderNote = '';
    for (;;) {
      const sum = lines.reduce((a, l) => a + l.price * l.qty, 0);
      const notes = more?.notes && lines.length > 0;
      const v = await kit.askFor({
        title,
        prompt: lines.length
          ? `已选：${cartText(lines)}${orderNote ? `；整单备注：${orderNote}` : ''}，合计 ${formatYuan(sum)}。接着敲下一样，空着回车 = 选好了`
          : '敲名字或首字母，后面可以跟数量（如「可乐 2」）',
        options: [
          ...(lines.length ? [{ label: '选好了', sub: `合计 ${formatYuan(sum)}`, value: '__done' }] : []),
          ...(more?.extra ? [{ ...more.extra, value: '__extra' }] : []),
          ...(notes
            ? [
                { label: '写备注', sub: '每一样的口味：少冰、去籽……印在出品单上', value: '__note' },
                { label: '整单备注', sub: orderNote || '印在这一单每一样的出品单上', value: '__order_note' },
              ]
            : []),
        ],
        placeholder: '名字或首字母',
        fallback: lines.length ? '__done' : undefined,
      });
      if (v === null) return null;
      if (v === '__done') return { lines, extra: false, orderNote };
      if (v === '__extra') return { lines, extra: true, orderNote };
      if (v === '__note') {
        await lineNote(title, lines);
        continue;
      }
      if (v === '__order_note') {
        const t = await kit.askFor({ title: `整单备注 · ${title}`, prompt: `印在这一单每一样的出品单上，最多 ${MAX_ORDER_NOTE} 个字；空着回车 = 不写`, placeholder: '整单备注', fallback: '' });
        if (t !== null && t.trim().length > MAX_ORDER_NOTE) no(`整单备注最多 ${MAX_ORDER_NOTE} 个字`, '写短一点再试');
        else if (t !== null) orderNote = t.trim();
        continue;
      }
      const { q, qty } = parsePick(v);
      const hits = pool.filter((x) => matchesQuery(normalizeQuery(q), [x.name]));
      if (!hits.length) {
        no(`没有找到「${q}」`, '换个名字或首字母');
        continue;
      }
      let hit = hits[0]!;
      if (hits.length > 1) {
        const k = await kit.askFor({ title, prompt: `「${q}」对上 ${hits.length} 样`, options: hits.slice(0, 9).map((h) => ({ label: h.name, sub: formatYuan(h.price), value: String(h.id) })) });
        const got = hits.find((h) => String(h.id) === k);
        if (!got) continue;
        hit = got;
      }
      const same = lines.find((l) => l.id === hit.id);
      if (same) same.qty = Math.min(99, same.qty + qty);
      else lines.push({ id: hit.id, name: hit.name, price: hit.price, qty, note: '' });
    }
  };

  /** 几位客人时先问挂到哪位的手牌上 */
  const pickGuest = async (r: Room, title: string): Promise<RoomGuestView | null> => {
    if (r.guests.length <= 1) return r.guests[0] ?? null;
    const v = await kit.askFor({
      title: `${title} · ${roomName(r)}`,
      prompt: '挂到哪位客人的手牌上？',
      options: r.guests.map((g) => ({ label: `手牌 ${g.tagCode}`, sub: `${g.guest} · 账上 ${formatYuan(g.billAmount)}`, value: String(g.visitId) })),
    });
    return r.guests.find((g) => String(g.visitId) === v) ?? null;
  };

  /** 零售 / 杂项（输 zx）：香烟、清洁费这类直接挂到房里客人的手牌；能挂哪些分类后台设；手动金额要「手动输入消费金额」权限（照柚子） */
  const goods = async (r: Room) => {
    if (!c.can('frontdesk.operate')) return no('零售 / 杂项要「前台挂账」权限');
    if (r.status !== 'in_use' || !r.guests.length) return no(`${roomName(r)}里没有客人`, '零售 / 杂项挂在房里客人的手牌上');
    const cats = c.board?.goodsCategories ?? [];
    const pool = c.catalogItems.filter((i) => i.active && !i.technicianRequired && cats.includes(i.category));
    if (!pool.length && !c.can('consume.customAmount')) return no('后台还没设能挂的零售分类', '在后台「房态中心规则」里设');
    const g = await pickGuest(r, '零售 / 杂项');
    if (!g) return;
    const cart = await buildCart(`零售 / 杂项 · 手牌 ${g.tagCode}`, pool, c.can('consume.customAmount') ? { extra: { label: '手动金额的杂项', sub: '如清洁费按实际收' } } : undefined);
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
    const done = await c.bill.submit((key) => ({
      url: `/api/room-center/rooms/${r.spaceId}/goods`,
      body: { clientKey: key, visitId: g.visitId, lines: cart.lines.map((l) => ({ itemId: l.id, quantity: l.qty })), customLines: custom, expectedTotal: total },
      tagCodes: [g.tagCode],
      summary: `零售 / 杂项 ${roomName(r)}：${names.join('、')}`,
      amount: total,
      visitIds: [g.visitId],
    }));
    if (!done) return;
    c.refresh();
    c.say(`${names.join('、')} 挂到手牌 ${g.tagCode}`, `合计 ${formatYuan(total)}，离店时在收银台结`, r.key);
  };

  /** 点单（输 dd）：水吧、果吧在这里就地点（走房态点单，出品单送到对应出品口）；餐饮带着手牌、房号去新版点单页（照柚子 8.2.37：餐饮走点单页同一接口） */
  const roomOrder = async (r: Room) => {
    if (r.status !== 'in_use') return no(`${roomName(r)}里没有客人，没法点单`, '先选一间有客人的房');
    const target = roomOrderTarget(r);
    if (!target.visitId) return no(`${roomName(r)}里没有客人，没法点单`);
    const outlets: (RoomOrderOutlet | 'restaurant')[] = [
      ...c.outletsAllowed.filter((o) => r.orderOutlets.includes(o)),
      ...(r.orderOutlets.includes('restaurant') && c.can('dining.order') ? (['restaurant'] as const) : []),
    ];
    if (!outlets.length) return no(r.orderOutlets.length ? '你的岗位不能在这间房点单' : `${roomName(r)}没有开点单`, r.orderOutlets.length ? undefined : '店里后台「房态中心房型」可以开');
    let outlet = outlets[0]!;
    if (outlets.length > 1) {
      const v = await kit.askFor({
        title: `点单 · ${roomName(r)}`,
        prompt: `挂在手牌 ${target.tagCode} 上；点哪一处？`,
        options: outlets.map((o) => ({ label: o === 'restaurant' ? '餐饮' : ROOM_ORDER_OUTLET_LABELS[o], sub: o === 'restaurant' ? '去点单页（新版）' : '在这里就地点', value: o })),
      });
      const got = outlets.find((o) => o === v);
      if (!got) return;
      outlet = got;
    }
    if (outlet === 'restaurant') return c.goDining(r);
    let menu: DiningMenu;
    let config: RoomOrderConfig;
    try {
      [menu, config] = await Promise.all([api.get<DiningMenu>('/api/room-center/order-menu'), api.get<RoomOrderConfig>('/api/room-center/order-config')]);
    } catch (e) {
      return c.fail('菜单没取到', e);
    }
    const allowed = config.outlets[outlet].categories;
    const simple = (d: MenuDish) => !(d.prices && d.prices.length > 1) && !d.methodGroups?.some((g) => g.required) && !(d.combo ?? []).some((p) => p.swaps?.length) && !d.priceMode && !d.offSale;
    const pool = menu.dishes.filter((d) => d.outlet === outlet && (allowed === null || allowed.includes(roomOrderCategoryOf(d))) && d.remaining !== 0 && simple(d));
    if (!pool.length) return no(`${ROOM_ORDER_OUTLET_LABELS[outlet]}现在没有能点的`, '要选规格、做法的到「点单」页点（选水吧 / 果吧那一栏；要点单权限）');
    const cart = await buildCart(`${ROOM_ORDER_OUTLET_LABELS[outlet]} · ${roomName(r)} · 手牌 ${target.tagCode}`, pool, { notes: true });
    if (!cart || !cart.lines.length) return;
    const total = cart.lines.reduce((a, l) => a + l.price * l.qty, 0);
    const names = cartText(cart.lines);
    const { orderNote } = cart;
    const done = await c.order.submit((key) => ({
      url: `/api/room-center/rooms/${r.key}/orders`,
      body: { clientKey: key, outlet, lines: orderLinesOf(cart.lines), expectedTotal: total, ...(orderNote ? { orderNote } : {}) },
      tagCodes: [target.tagCode],
      summary: `${ROOM_ORDER_OUTLET_LABELS[outlet]} ${names}`,
      amount: total,
    }));
    if (!done) return;
    c.refresh();
    c.say(
      `已下单：${roomName(r)} · ${ROOM_ORDER_OUTLET_LABELS[outlet]}`,
      `${names}${orderNote ? `（整单备注：${orderNote}）` : ''}，${formatYuan(total)} 挂在手牌 ${target.tagCode}；出品单已送到${ROOM_ORDER_OUTLET_LABELS[outlet]}`,
      r.key,
    );
  };

  /**
   * 补单（输 bd）：事后补录漏开的单或手工单——填实际开始时间（48 小时以内）、手工单号；钟单直接记成已做完、不动排位、不占房。
   * 要「按实际时间补录纸质单」权限（照柚子 RoomFutianDialogs）
   */
  const backfill = async (r: Room) => {
    if (!c.can('frontdesk.backfill') || !c.can('technician.dispatch') || !c.can('frontdesk.operate')) return no('补单要「按实际时间补录纸质单」权限', '还要钟房派钟、前台挂账');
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
    const hits = items.filter((i) => matchesQuery(normalizeQuery(q), [i.name, i.catalogCode ?? '']));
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
    const tv = await kit.askFor({
      title: `补单 · ${item.name} · 哪位技师做的`,
      prompt: '按数字键选，或敲工号（补单不动排位）',
      options: techs
        .filter(canDo(item, rules, dualTier))
        .slice(0, 9)
        .map((t) => ({ label: techLabel(t), sub: dispatchable(t) ? '在牌上' : '不在牌上', value: String(t.id) })),
      placeholder: '工号',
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
    if (hm) {
      startedAt = new Date();
      startedAt.setHours(Number(hm[1]), Number(hm[2]), 0, 0);
      if (startedAt.getTime() > Date.now()) startedAt.setDate(startedAt.getDate() - 1);
    } else if (/^\d{1,4}$/.test(sv.trim())) startedAt = new Date(Date.now() - Number(sv.trim()) * 60_000);
    if (!startedAt || Date.now() - startedAt.getTime() > MAX_BACKFILL_HOURS * 3_600_000) return no('开始时间没看懂或太早', `输「14:30」或分钟数；只能补 ${MAX_BACKFILL_HOURS} 小时以内的`);
    // 手工单号选填（8.3.43 起；以前服务端不填时记「补单」被数据库拒，页面先要求填）：空着回车 = 柚子记 BD-月日-时分
    const slip = await kit.askFor({
      title: '补单 · 手工单号',
      prompt: '纸质手工单上的编号（字母、数字、短横线）；没有纸质单直接回车，柚子记成 BD-月日-时分',
      placeholder: '手工单号（选填）',
      fallback: '',
    });
    if (slip === null) return;
    if (slip.trim() && !SLIP_NO_PATTERN.test(slip.trim())) return no('手工单号只能是字母、数字或短横线，最多 32 位', '没有纸质单就空着回车');
    // 房态优化需求 3：提成人、扩钟人（选填，工号或技师号；跟着这一单存，之后在房态页输 tc 也能改，改的留痕）
    const credit = await kit.askFor({
      title: `补单 · 手牌 ${guest.tagCode} · 提成人 / 扩钟人`,
      prompt: '记给谁拿提成：写「提成人工号」，有扩钟人的空格再写「扩钟人工号」（例如 A08 A12）；没有直接回车',
      placeholder: '提成人 扩钟人（选填）',
      fallback: '',
    });
    if (credit === null) return;
    const [commissionNo = '', extendNo = ''] = credit
      .trim()
      .replace(/[#＃]/g, '')
      .split(/[\s,，、]+/)
      .filter(Boolean);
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
        ...(commissionNo ? { commissionNo } : {}),
        ...(extendNo ? { extendNo } : {}),
      },
      tagCodes: [guest.tagCode],
      summary: `补单 ${roomName(r)}：${item.name}（${techLabel(tech)} · ${CALL_TYPE_LABELS[call]}，${at.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 开始${commissionNo ? `，提成人 ${commissionNo}` : ''}${extendNo ? `，扩钟人 ${extendNo}` : ''}）`,
      amount: p.unit,
      visitIds: [guest.visitId],
    }));
    if (!done) return;
    c.refresh();
    c.say(`已补单：手牌 ${guest.tagCode} · ${item.name}`, `${techLabel(tech)}，记成已做完、不动排位、不占房；${formatYuan(p.unit)} 挂到手牌`, r.key);
  };

  return { goods, roomOrder, backfill };
}
