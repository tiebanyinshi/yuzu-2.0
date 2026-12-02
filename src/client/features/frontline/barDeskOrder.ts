// 吧台新版（BarDeskPage）的「点饮」：刷手牌 / 输桌号开始点，首字母找饮品（「bqcz 2」写杯数），杯型温度糖度小料一屏选，
// 单里 ↑↓ 选行、+ − 改杯数、Delete 去掉，F2 等叫、F3 加急、F4 打包、F5 口味备注、F7 整单等叫、F9 整单备注，空着回车下单。
// 照新版点单页（OrderDeskPage.tsx）的做法和接口，只列水吧、果吧（需求方第 7 条 B：Tab 换）；接口都是现成的：
//   · 找客人 GET /api/dining/guest（手牌、房号），桌号按桌台看板（GET /api/dining/tables）；
//   · 菜单 GET /api/dining/menu（能卖的才列，不在售卖时段、沽清的收起，搜名字看得到原因）；
//   · 下单 POST /api/dining/orders（手牌）/ POST /api/dining/tables/sessions/:id/orders（桌台），走柚子的「结果待确认」（useFrontdeskOp）；
//     水吧的饮品下单时一杯拆成一行（需求方第 3 条 A，同新版点单页），以后撤一杯只撤这一杯；
//   · 等叫、加急、打包下单带不了，下单成功后紧跟着 POST /api/dining/items/flags 补标（同新版点单页）。
// 称重、时价、套餐换菜水吧果吧用不到，遇到了提示去点单页下。临时项目（F6）暂未开放（同新版点单页）。
import { useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { defaultTier, PRICE_TIER_LABELS, type PriceTier } from '@shared/catalog';
import { MAX_DISH_NOTE, type DiningGuest, type DiningReceipt, type MenuDish, type PendingDish, type TableSessionDetail } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { MAX_ORDER_NOTE, outletBlockedText } from '@shared/dining-v8115';
import { windowsText } from '@shared/dining-v8139';
import { methodChoiceProblem, methodsExtra, pickedMethods } from '@shared/dishes';
import { formatYuan } from '@shared/money';
import { matchesQuery, normalizeQuery, pinyinInitials } from '@shared/pinyin-initials';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { useFrontdeskOp } from '../frontdesk/pending';
import { methodOptionsOf, swappableOf, tierPriceOf } from '../dining/DishOptionsDialog';
import { guestParams, orderExtras, useOrderOutlets } from '../dining/OrderExtras';
import { useDiningMenu, useTablesBoard } from '../dining/queries';
import { addonsForCups, BAR_NOTE_WORDS, BAR_OUTLET_LABELS, BAR_OUTLETS, isBarOutlet, type BarOutlet } from './barDeskModel';
import type { useAsk } from './deskKit';
import { useSubmitLatch } from './submitLatch';

/** 点给谁：手牌（或按房号找到的客人），或者一张已开台的桌 */
export type BarTarget = { kind: 'guest'; g: DiningGuest } | { kind: 'table'; sessionId: number; name: string; guests: number; label: string };
export type Flag = 'hold' | 'urgent' | 'takeaway';
export const FLAG_LABELS: Record<Flag, string> = { hold: '等叫', urgent: '加急', takeaway: '打包' };
export const FLAGS: readonly Flag[] = ['hold', 'urgent', 'takeaway'];
/** 单里的一行（字段同点单页）：规格、做法、加料挂在哪一行 */
export type CartLine = { key: string; dishId: number; quantity: number; note: string; tier?: PriceTier; methods?: string[]; addonOf?: string } & Partial<Record<Flag, boolean>>;
/** 选规格的面板：一组一步（规格、做法组、不分组的做法、加料） */
export type PickStep = { kind: 'tier' | 'group' | 'loose' | 'addon'; name: string; required: boolean; multi: boolean; opts: { label: string; sub?: string; value: string; off?: string }[] };
export type Picking = { dish: MenuDish; qty: number; steps: PickStep[]; at: number; chosen: string[][] };
/** 下单成了：页面切到这一单（出品口、制作栏），「刚刚」写取餐号 */
export type Placed = { who: string; outlets: BarOutlet[]; orderNo: string | null; pickupNo: number | null; cups: number; amount: number; marks: string };

export const whoOf = (t: BarTarget) => (t.kind === 'guest' ? `手牌 ${t.g.tagCode}` : `桌 ${t.name}`);
const codeLike = (s: string) => /^[A-Za-z]{0,2}\d{2,5}$/.test(s.trim());
const doneOnFound = () => true as const;
const ALL = '';

/** 一行的单价（同服务端算）：这一档的价 + 做法加价 */
export const unitOf = (l: CartLine, d: MenuDish | null) => (d ? tierPriceOf(d, l.tier) + methodsExtra(methodOptionsOf(d), l.methods ?? []) : 0);

export function useBarOrder(o: { kit: ReturnType<typeof useAsk>; outlet: BarOutlet; setOutlet: (x: BarOutlet) => void; text: string; setText: (v: string) => void; onPlaced: (p: Placed) => void }) {
  const { kit, outlet, text, setText } = o;
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const menu = useDiningMenu(session.dining);
  const allowedAll = useOrderOutlets();
  /** 这个岗位能在这一页下单的出品口（水吧、果吧里有「点单」权限的） */
  const allowed = useMemo(() => allowedAll.filter(isBarOutlet), [allowedAll]);
  const tablesOn = !!menu.data?.rules.tablesEnabled;
  const board = useTablesBoard(session.dining && tablesOn);

  const [target, setTarget] = useState<BarTarget | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [cur, setCur] = useState(0);
  const [hitCur, setHitCur] = useState(0);
  const [group, setGroup] = useState(ALL);
  const [orderNote, setOrderNote] = useState('');
  const [armed, setArmed] = useState(false);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [finding, setFinding] = useState(false);
  const cartNow = useRef(cart);
  const latch = useSubmitLatch(); // 同步的「正在提交」锁：防连按下两单（submitLatch.ts）
  cartNow.current = cart;

  const dishes = useMemo(() => menu.data?.dishes ?? [], [menu.data]);
  const dishOf = (id: number) => dishes.find((d) => d.id === id) ?? null;
  const unsellable = (d: MenuDish) => {
    if (d.offSale) return `不在售卖时段${d.saleWindows?.length ? `（${windowsText(d.saleWindows)}供应）` : ''}`;
    if (d.remaining === 0) return '已沽清';
    return null;
  };

  // ── 输入框里的字：像牌号 / 桌号的回车去找人；其余是找饮品（「bqcz 2」= 2 杯） ──
  const parts = text.trim().match(/^(.*?)(?:\s*[*×xX]\s*|\s+)(\d{1,2})$/) ?? [text.trim(), text.trim(), undefined];
  const word = normalizeQuery(parts[1] ?? '');
  const qty = Math.max(1, Math.min(99, Number(parts[2] ?? 1) || 1));
  // 桌台看板上有这个桌名（A1、1、包1……桌名随门店起，不一定像牌号）也按找桌（Codex 审查 849d2e8）
  const typedTable = tablesOn && !!text.trim() && (board.data?.tables ?? []).some((x) => x.name.toUpperCase() === text.trim().toUpperCase());
  const asCode = codeLike(text) || typedTable;
  const searching = !!word && !asCode;
  const inOutlet = useMemo(() => dishes.filter((d) => d.outlet === outlet), [dishes, outlet]);
  const groups = useMemo(() => [...new Set(inOutlet.map((d) => d.group).filter(Boolean))], [inOutlet]);
  const atGroup = group && groups.includes(group) ? group : ALL;
  const hits = useMemo(() => {
    if (!searching) return [];
    const head = (d: MenuDish) => pinyinInitials(d.name).startsWith(word) || normalizeQuery(d.name).startsWith(word);
    return dishes
      .filter((d) => isBarOutlet(d.outlet) && matchesQuery(word, [d.name]))
      .sort((a, b) => Number(a.outlet !== outlet) - Number(b.outlet !== outlet) || Number(!!unsellable(a)) - Number(!!unsellable(b)) || Number(!head(a)) - Number(!head(b)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dishes, searching, word, outlet]);
  const shown = searching ? hits : inOutlet.filter((d) => (atGroup === ALL || d.group === atGroup) && !unsellable(d));
  const hidden = searching ? [] : inOutlet.filter((d) => (atGroup === ALL || d.group === atGroup) && unsellable(d));
  const hit = searching ? (hits[Math.min(hitCur, hits.length - 1)] ?? null) : null;

  const lines = cart.map((l) => ({ ...l, dish: dishOf(l.dishId) }));
  const total = lines.reduce((sum, l) => sum + unitOf(l, l.dish) * l.quantity, 0);
  const count = cart.reduce((sum, l) => sum + l.quantity, 0);

  const op = useFrontdeskOp<DiningGuest | TableSessionDetail | true>({
    type: target?.kind === 'table' ? 'table_post' : 'bill_post',
    visitId: target?.kind === 'guest' ? target.g.visitId : null,
    sessionId: target?.kind === 'table' ? target.sessionId : null,
    staffName: session.staff.displayName,
    pick: doneOnFound,
  });

  const info = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const bad = (title: string, body?: string) => toast({ tone: 'error', title, body });

  /** 找人（同点单页）：手牌（没对上再按房号）、桌号；只对上一个直接用，对上几个就地问；刷卡来的（tagOnly）只按手牌找 */
  const find = async (raw: string, tagOnly = false): Promise<BarTarget | null> => {
    const code = raw.trim().toUpperCase();
    if (!code) return null;
    setFinding(true);
    if (tagOnly) {
      try {
        return { kind: 'guest', g: await api.get<DiningGuest>(`/api/dining/guest?${guestParams(code, null)}`) };
      } catch (e) {
        bad(`手牌 ${code} 没找到在店的客人`, errorMessage(e));
        return null;
      } finally {
        setFinding(false);
      }
    }
    // 先按手牌找；对上了就不再按房号找（吧台多半是刷手牌，省一次查询）
    const [byTag] = await Promise.allSettled([api.get<DiningGuest>(`/api/dining/guest?${guestParams(code, null)}`)]);
    const [byRoom] = byTag.status === 'fulfilled' ? [{ status: 'rejected' as const, reason: null }] : await Promise.allSettled([api.get<DiningGuest>(`/api/dining/guest?${guestParams(null, code)}`)]);
    setFinding(false);
    const found: { label: string; sub: string; t: BarTarget }[] = [];
    if (byTag.status === 'fulfilled') found.push({ label: `手牌 ${byTag.value.tagCode}`, sub: byTag.value.guest, t: { kind: 'guest', g: byTag.value } });
    const table = tablesOn ? (board.data?.tables ?? []).find((x) => x.name.toUpperCase() === code) : undefined;
    if (table?.session)
      found.push({
        label: `桌 ${table.name}`,
        sub: `${table.session.guests} 位 · 桌台结账`,
        t: { kind: 'table', sessionId: table.session.id, name: table.name, guests: table.session.guests, label: table.session.memberName ?? table.session.guestLabel },
      });
    if (byRoom.status === 'fulfilled' && !(byTag.status === 'fulfilled' && byTag.value.visitId === byRoom.value.visitId))
      found.push({ label: `房 ${code}`, sub: `${byRoom.value.guest} · 手牌 ${byRoom.value.tagCode}`, t: { kind: 'guest', g: byRoom.value } });
    if (found.length === 1) return found[0]!.t;
    if (found.length > 1) {
      const pick = await kit.askFor({ title: '点给谁', prompt: `「${code}」对上 ${found.length} 个，是哪一个？`, options: found.map((f, i) => ({ label: f.label, sub: f.sub, value: String(i) })) });
      return pick === null ? null : (found[Number(pick)]?.t ?? null);
    }
    if (table && !table.session) bad(`桌 ${table.name} 还没开台`, '先到桌台页开台，再回来点');
    else bad(`没找到「${code}」`, byTag.status === 'rejected' ? errorMessage(byTag.reason) : '手牌、桌号、房号都没对上');
    return null;
  };

  /** 开始给这个人点 / 换人：单里有没下单的先问保留还是清空（照原型「换人」）。keepText：刷卡换的人，框里正在敲的留着 */
  const switchTo = async (next: BarTarget, keepText = false): Promise<boolean> => {
    const same =
      target &&
      ((next.kind === 'guest' && target.kind === 'guest' && next.g.visitId === target.g.visitId) || (next.kind === 'table' && target.kind === 'table' && next.sessionId === target.sessionId));
    if (target && cart.length && !same) {
      const pick = await kit.askFor({
        title: '换人',
        prompt: `单里还有 ${count} 杯没下单，现在点给的是${whoOf(target)}。换成${whoOf(next)}？`,
        options: [
          { label: '保留并换人', sub: `这 ${count} 杯改点给${whoOf(next)}`, value: 'keep' },
          { label: '清空菜篮', sub: `不要这 ${count} 杯了，给${whoOf(next)}重新点`, value: 'empty' },
          { label: '不换', sub: `还是点给${whoOf(target)}`, value: 'stay' },
        ],
      });
      if (!pick || pick === 'stay') {
        if (!keepText) setText('');
        return false;
      }
      if (pick === 'empty') setCart([]);
    }
    setTarget(next);
    if (!keepText) setText('');
    setArmed(false);
    setGroup(ALL);
    return true;
  };
  const choose = async (raw: string) => {
    const next = await find(raw);
    if (next) await switchTo(next);
    return next;
  };

  /** 加一杯：还没选客人先问「挂到哪张手牌」，答完照样加上；有规格的进选规格面板 */
  /** given：刚选好的客人（页面先换人再加，这一下 target 还没更新） */
  const add = async (d: MenuDish, n = 1, given?: BarTarget) => {
    const why = unsellable(d);
    if (why) return bad(`「${d.name}」现在不卖：${why}`);
    if (!allowed.includes(d.outlet as BarOutlet)) return bad(`「${d.name}」你的岗位不能下单`, outletBlockedText(d.outlet, allowed) ?? undefined);
    if (d.priceMode || swappableOf(d).length) return info(`「${d.name}」要填价、称重或换套餐里的菜`, '这一页只点水吧、果吧的饮品；请到点单页下这一道');
    let t = given ?? target;
    if (!t) {
      const raw = await kit.askFor({ title: '挂到哪张手牌', prompt: `「${d.name}」点给谁？感应手牌，或敲手牌号、桌号再回车`, placeholder: '手牌号 / 桌号' });
      if (!raw) return;
      t = await find(raw);
      if (!t) return;
      setTarget(t);
    }
    setText('');
    if (isBarOutlet(d.outlet) && d.outlet !== outlet) o.setOutlet(d.outlet);
    if ((d.prices && d.prices.length > 1) || d.methods?.length || d.addons?.length) return setPicking(startPick(d, n));
    push(d, { quantity: n }, []);
  };
  /** 放进单里：限量的不超过还剩的；和单里一模一样的一行合成一行；加料跟在主饮品下面 */
  const push = (d: MenuDish, main: Pick<CartLine, 'quantity' | 'tier' | 'methods'>, addons: { dishId: number; quantity: number }[]) => {
    const list = cartNow.current;
    const left = d.remaining;
    const had = list.filter((l) => l.dishId === d.id).reduce((sum, l) => sum + l.quantity, 0);
    const n = main.quantity;
    const fit = left === null ? n : Math.max(0, Math.min(n, left - had));
    if (fit < n) info(`「${d.name}」只剩 ${left} 份`, fit ? `先加了 ${fit} 杯` : '单里已经点满了');
    if (fit <= 0) return;
    const plain = !main.tier && !main.methods?.length && !addons.length;
    const i = plain ? list.findIndex((l) => l.dishId === d.id && !l.note && !l.tier && !l.methods?.length && !l.addonOf && !FLAGS.some((f) => l[f]) && !list.some((x) => x.addonOf === l.key)) : -1;
    if (i >= 0) {
      setCur(i);
      setCart(list.map((l, k) => (k === i ? { ...l, quantity: Math.min(99, l.quantity + fit) } : l)));
    } else {
      const key = uuid();
      setCur(list.length);
      const extra = addonsForCups(addons, n, fit);
      setCart([...list, { ...main, key, dishId: d.id, quantity: fit, note: '' }, ...extra.map((x) => ({ key: uuid(), dishId: x.dishId, quantity: x.quantity, note: '', addonOf: key }))]);
    }
    setText('');
    setArmed(false);
  };
  /** 选规格的几步（同点单页）：必选的组默认带上排第一的那个；可不选的组默认不选 */
  const startPick = (d: MenuDish, n: number): Picking => {
    const options = methodOptionsOf(d);
    const groupsOf = d.methodGroups ?? [];
    const steps: PickStep[] = [];
    if (d.prices && d.prices.length > 1)
      steps.push({ kind: 'tier', name: '规格', required: true, multi: false, opts: d.prices.map((p) => ({ label: PRICE_TIER_LABELS[p.tier], sub: formatYuan(p.price), value: p.tier })) });
    for (const g of groupsOf) {
      const opts = options.filter((x) => x.group === g.name).map((x) => ({ label: x.name, sub: x.price ? `+${formatYuan(x.price)}` : undefined, value: x.name }));
      if (opts.length) steps.push({ kind: 'group', name: g.name, required: g.required, multi: false, opts });
    }
    const loose = options.filter((x) => !x.group || !groupsOf.some((g) => g.name === x.group));
    if (loose.length)
      steps.push({ kind: 'loose', name: '做法', required: false, multi: true, opts: loose.map((x) => ({ label: x.name, sub: x.price ? `+${formatYuan(x.price)}` : undefined, value: x.name })) });
    if (d.addons?.length)
      steps.push({
        kind: 'addon',
        name: '小料',
        required: false,
        multi: true,
        opts: d.addons.map((x) => ({ label: x.name, sub: `+${formatYuan(x.price)}`, value: String(x.id), off: outletBlockedText(dishOf(x.id)?.outlet, allowedAll) ?? undefined })),
      });
    const chosen = steps.map((st) => (st.kind === 'tier' ? [defaultTier(d.prices ?? []) ?? st.opts[0]!.value] : st.kind === 'group' && st.required ? [st.opts[0]!.value] : []));
    return { dish: d, qty: n, steps, at: 0, chosen };
  };
  /** 面板里选一个（数字键或点）：单选的换成这一个、选完跳到下一组；多选的选上 / 去掉；小料按一次加一份 */
  /** g：点的是哪一组（触屏点别的组里的选项时带上，换组与选中在同一次更新里；数字键不带 = 当前这一组） */
  const pickOpt = (i: number, g?: number) => {
    if (!picking) return;
    const k0 = g ?? picking.at;
    const st = picking.steps[k0];
    if (!st) return;
    const x = st.opts[i];
    if (!x) return info(`「${st.name}」只有 ${st.opts.length} 个选项`);
    if (x.off) return info(`「${x.label}」${x.off}`);
    const was = picking.chosen[k0]!;
    const next =
      st.kind === 'addon' ? [...was, x.value] : st.multi ? (was.includes(x.value) ? was.filter((v) => v !== x.value) : [...was, x.value]) : was.includes(x.value) && !st.required ? [] : [x.value];
    const at = !st.multi && k0 < picking.steps.length - 1 ? k0 + 1 : k0;
    setPicking({ ...picking, at, chosen: picking.chosen.map((c, k) => (k === k0 ? next : c)) });
  };
  const pickMove = (delta: number) => picking && setPicking({ ...picking, at: Math.max(0, Math.min(picking.steps.length - 1, picking.at + delta)) });
  const pickClear = () => picking && setPicking({ ...picking, chosen: picking.chosen.map((c, k) => (k === picking.at && !picking.steps[k]!.required ? [] : c)) });
  const pickCancel = () => {
    if (!picking) return;
    setPicking(null);
    info(`「${picking.dish.name}」没有加`);
  };
  /** 面板回车：到下一组；最后一组（或点「加入」）是加入 */
  const pickNext = (finish = false) => {
    if (!picking) return;
    const { dish: d, steps, at, chosen, qty: n } = picking;
    if (!finish && at < steps.length - 1) {
      if (steps[at]!.required && !chosen[at]!.length) return info(`先选「${steps[at]!.name}」`);
      return setPicking({ ...picking, at: at + 1 });
    }
    const pickOf = (kind: PickStep['kind']) => steps.flatMap((st, k) => (st.kind === kind ? chosen[k]! : []));
    const tier = pickOf('tier')[0] as PriceTier | undefined;
    const options = methodOptionsOf(d);
    const methods = pickedMethods(options, [...pickOf('group'), ...pickOf('loose')]).map((m) => m.name);
    const problem = methodChoiceProblem(d.name, options, d.methodGroups ?? [], methods, { requireAll: true });
    if (problem) {
      const k = steps.findIndex((st) => st.kind === 'group' && st.name === problem.group);
      if (k >= 0) setPicking({ ...picking, at: k });
      return bad(problem.message);
    }
    const addonIds = pickOf('addon');
    const addons = [...new Set(addonIds)].map((id) => ({ dishId: Number(id), quantity: addonIds.filter((x) => x === id).length * n }));
    setPicking(null);
    push(d, { quantity: n, ...(tier ? { tier } : {}), ...(methods.length ? { methods } : {}) }, addons);
  };

  const bump = (delta: number) => {
    const l = cart[cur];
    if (!l) return info('先选中单里的一行', '↑ ↓ 或点一下');
    const d = dishOf(l.dishId);
    const left = d?.remaining ?? null;
    const had = cart.filter((x) => x.dishId === l.dishId).reduce((sum, x) => sum + x.quantity, 0);
    if (delta > 0 && left !== null && had >= left) return info(`「${d?.name ?? ''}」只剩 ${left} 份`);
    const q = l.quantity + delta;
    if (q <= 0) return remove();
    setCart(cart.map((x, i) => (i === cur ? { ...x, quantity: Math.min(99, q) } : x)));
  };
  const remove = () => {
    const gone = cart[cur];
    if (!gone) return info('先选中单里的一行', '↑ ↓ 或点一下，再按 Delete');
    setCart(cart.filter((x, i) => i !== cur && x.addonOf !== gone.key));
    setCur(Math.max(0, cur - 1));
    info(`从单里去掉了「${dishOf(gone.dishId)?.name ?? ''}」`);
  };
  /** F2 等叫、F3 加急、F4 打包：标在选中的这一行（再按一次取消）；下单后紧跟着补标 */
  const flag = (f: Flag) => {
    const l = cart[cur];
    if (!l) return info('先选中单里的一行', `↑ ↓ 或点一下，再按键标${FLAG_LABELS[f]}`);
    if (l.addonOf) return info('小料跟着饮品走', `选中上面那杯再标${FLAG_LABELS[f]}`);
    const on = !l[f];
    setCart(cart.map((x) => (x.key === l.key ? { ...x, [f]: on } : x)));
    const name = dishOf(l.dishId)?.name ?? '';
    info(on ? (f === 'hold' ? `「${name}」等叫：下单后先不做，客人叫了再做` : `「${name}」标上${FLAG_LABELS[f]}`) : `「${name}」不${FLAG_LABELS[f]}了`);
  };
  /** F7 整单等叫（照原型 fbWaitAll）：饮品不等叫，只标单里果吧的那几行；再按一次取消 */
  const holdAll = () => {
    const mains = cart.filter((l) => !l.addonOf);
    if (!mains.length) return info('单里还没有东西', '先敲首字母找饮品');
    const fruit = mains.filter((l) => dishOf(l.dishId)?.outlet === 'fruit');
    if (!fruit.length) return info('饮品不用等叫，下单后吧台直接做');
    const on = !fruit.every((l) => l.hold);
    setCart(cart.map((l) => (fruit.some((x) => x.key === l.key) ? { ...l, hold: on } : l)));
    info(on ? `整单等叫：果吧的 ${fruit.length} 行下单后先不做，客人叫了再做${fruit.length < mains.length ? '（饮品照常做）' : ''}` : '整单等叫取消了，下单后直接做');
  };
  /** F5 口味备注：常用的几句按数字选（再选一句是接着加），或自己敲；会印在杯贴上 */
  const lineNote = async () => {
    const l = cart[cur];
    if (!l) return info('先选中单里的一行', '↑ ↓ 或点一下，再按 F5');
    const name = dishOf(l.dishId)?.name ?? '';
    const v = await kit.askFor({
      title: '口味备注',
      prompt: `「${name}」${l.note ? `现在：${l.note}。` : ''}按数字键选一句，或自己敲（最多 ${MAX_DISH_NOTE} 个字）回车；会印在杯贴上`,
      options: [...BAR_NOTE_WORDS.map((w) => ({ label: w, value: `+${w}` })), ...(l.note ? [{ label: '清掉备注', sub: l.note, value: '-' }] : [])],
      placeholder: '例如 少冰、不要吸管',
    });
    if (v === null) return;
    const note = v === '-' ? '' : v.startsWith('+') ? (l.note.split('、').includes(v.slice(1)) ? l.note : [l.note, v.slice(1)].filter(Boolean).join('、')) : v.trim();
    setCart((list) => list.map((x) => (x.key === l.key ? { ...x, note: note.slice(0, MAX_DISH_NOTE) } : x)));
    info(note ? `「${name}」备注：${note.slice(0, MAX_DISH_NOTE)}` : `「${name}」备注清掉了`);
  };
  /** F9 整单备注：写进这一单每杯的出品单 */
  const wholeNote = async () => {
    const v = await kit.askFor({
      title: '整单备注',
      prompt: `写进这一单每杯的出品单（最多 ${MAX_ORDER_NOTE} 个字），例如「客人在泡池，好了送过去」；空着回车 = ${orderNote ? '清掉' : '不写'}`,
      placeholder: '整单备注',
      fallback: '',
    });
    if (v === null) return;
    setOrderNote(v.trim().slice(0, MAX_ORDER_NOTE));
    info(v.trim() ? `整单备注：${v.trim().slice(0, MAX_ORDER_NOTE)}` : '没有整单备注');
  };

  const pendingOf = async (t: BarTarget): Promise<PendingDish[]> =>
    t.kind === 'table'
      ? (await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${t.sessionId}`)).pending
      : (await api.get<DiningGuest>(`/api/dining/guest?${guestParams(t.g.tagCode, null)}`)).pending;
  /** 下单成功后补标（同点单页）：找出这次新下的出品单，按「同一杯、同样份数」对上标过的行 */
  const applyFlags = async (t: BarTarget, before: Set<number> | null, sent: CartLine[]): Promise<string> => {
    const marked = sent.filter((l) => !l.addonOf && FLAGS.some((f) => l[f]));
    if (!marked.length) return '';
    if (!before) return '等叫 / 加急 / 打包没标上（下单前没取到出品单），请按 F8 看点菜单';
    let fresh: PendingDish[];
    try {
      fresh = (await pendingOf(t)).filter((p) => !before.has(p.id) && !p.addonOf).sort((a, b) => a.id - b.id);
    } catch {
      return '等叫 / 加急 / 打包没标上（没取到出品单），请在制作屏上核对';
    }
    const used = new Set<number>();
    const ids: Record<Flag, number[]> = { hold: [], urgent: [], takeaway: [] };
    const lost: string[] = [];
    for (const l of sent.filter((x) => !x.addonOf)) {
      const p = fresh.find((x) => !used.has(x.id) && x.itemId === l.dishId && x.quantity === l.quantity);
      if (p) used.add(p.id);
      if (!FLAGS.some((f) => l[f])) continue;
      if (!p) lost.push(dishOf(l.dishId)?.name ?? '一杯');
      else for (const f of FLAGS) if (l[f]) ids[f].push(p.id);
    }
    const said: string[] = [];
    for (const f of FLAGS) {
      if (!ids[f].length) continue;
      try {
        await api.post('/api/dining/items/flags', { ids: ids[f], [f]: true });
        said.push(`${FLAG_LABELS[f]} ${ids[f].length} 杯已标上`);
      } catch (e) {
        said.push(`${FLAG_LABELS[f]}没标上：${errorMessage(e)}`);
      }
    }
    if (lost.length) said.push(`「${lost.join('、')}」没对上出品单，标记没标上`);
    return said.join('；');
  };

  const badLine = lines.find((l) => !l.dish || unsellable(l.dish) || !allowed.includes(l.dish.outlet as BarOutlet));
  const lineProblem = !badLine
    ? null
    : !badLine.dish
      ? '单里有一杯已经下架，请去掉'
      : unsellable(badLine.dish)
        ? `「${badLine.dish.name}」${unsellable(badLine.dish)}，请去掉`
        : `「${badLine.dish.name}」你的岗位不能下单，请去掉`;
  const problem = picking ? `先选完「${picking.dish.name}」的规格` : !target ? '先感应手牌' : !cart.length ? '单里还没有东西' : kit.ask ? '先完成右下这一步' : lineProblem;

  const submit = async () => {
    if (latch.held()) return info('正在下单');
    if (op.locked) return info(op.pending ? '这位客人上一单结果待确认' : '正在下单', op.pending ? '先在右栏处理「结果待确认」' : undefined);
    await latch.run(submitNow);
  };
  const submitNow = async () => {
    if (problem) return info(problem, !target ? '感应手牌，或敲手牌号、桌号再回车' : !cart.length ? '敲首字母找饮品（bqcz），回车加入' : undefined);
    const t = target!;
    // 一杯一行（需求方第 3 条 A，同新版点单页）：水吧的饮品几杯就拆成几行，以后撤一杯只撤这一杯；带小料的不拆
    const sent: CartLine[] = cart.flatMap((l) => {
      const d = dishOf(l.dishId);
      const split = d?.outlet === 'water' && !l.addonOf && l.quantity > 1 && !cart.some((x) => x.addonOf === l.key);
      return split ? Array.from({ length: l.quantity }, (_, i) => ({ ...l, key: `${l.key}#${i}`, quantity: 1 })) : [l];
    });
    if (sent.length > 30) return bad('这一单太长了', `一杯算一行，现在有 ${sent.length} 行，一次最多 30 行；分两次下单`);
    const orderLines = sent.map((l) => ({
      itemId: l.dishId,
      quantity: l.quantity,
      ...(l.tier ? { tier: l.tier } : {}),
      ...(l.methods?.length ? { methods: l.methods } : {}),
      ...(l.addonOf ? { addonOf: sent.findIndex((x) => x.key === l.addonOf) } : {}),
      ...(l.note ? { note: l.note } : {}),
    }));
    let before: Set<number> | null = null;
    if (sent.some((l) => FLAGS.some((f) => l[f]))) {
      try {
        before = new Set((await pendingOf(t)).map((p) => p.id));
      } catch {
        before = null;
      }
    }
    const cups = cart.filter((l) => !l.addonOf).reduce((n, l) => n + l.quantity, 0);
    const done = await op.submit((key) =>
      t.kind === 'table'
        ? {
            url: `/api/dining/tables/sessions/${t.sessionId}/orders`,
            body: { clientKey: key, lines: orderLines, expectedTotal: total, ...(orderNote ? { orderNote } : {}) },
            tagCodes: [`桌 ${t.name}`],
            summary: `吧台点饮 ${cups} 杯（桌 ${t.name}）`,
            amount: total,
          }
        : {
            url: '/api/dining/orders',
            body: { clientKey: key, visitId: t.g.visitId, lines: orderLines, expectedTotal: total, ...orderExtras(t.g, orderNote) },
            tagCodes: [t.g.tagCode],
            summary: `吧台点饮 ${cups} 杯（手牌 ${t.g.tagCode}）`,
            amount: total,
          },
    );
    if (!done) return void qc.invalidateQueries({ queryKey: ['dining', 'menu'] });
    await after(t, await applyFlags(t, before, sent));
  };
  /** 下单成了（或「结果待确认」查回是成了）：取这一单的取餐号，清空等下一位 */
  const after = async (t: BarTarget, marks = '') => {
    const outlets = BAR_OUTLETS.filter((x) => cart.some((l) => dishOf(l.dishId)?.outlet === x));
    const cups = cart.filter((l) => !l.addonOf).reduce((n, l) => n + l.quantity, 0);
    let orderNo: string | null = null;
    let pickupNo: number | null = null;
    try {
      const r = await api.get<DiningReceipt>(`/api/dining/receipt?${t.kind === 'table' ? `session=${t.sessionId}` : `visit=${t.g.visitId}`}`);
      const last = r.orders[r.orders.length - 1];
      orderNo = last?.orderNo ?? null;
      pickupNo = last?.pickup?.no ?? null;
    } catch {
      // 小票没取到不影响下单，只是少一句取餐号
    }
    o.onPlaced({ who: whoOf(t), outlets, orderNo, pickupNo, cups, amount: total, marks });
    setCart([]);
    setOrderNote('');
    setTarget(null);
    setText('');
    setCur(0);
    setArmed(false);
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
  };
  const resolvedText = cart.some((l) => FLAGS.some((f) => l[f])) ? '等叫 / 加急 / 打包没标上（这一单是事后确认成功的），请在制作屏上核对' : '';

  /** Esc（照原型）：先清框里的字；单里有东西的按两次清空；空的不点了 */
  const escape = (): string | null => {
    if (text) {
      setText('');
      return null;
    }
    if (cart.length && !armed) {
      setArmed(true);
      return `单里还有 ${count} 杯没下单，再按一次 Esc 清空；要换人直接刷新的手牌`;
    }
    const who = target ? whoOf(target) : '';
    setCart([]);
    setOrderNote('');
    setArmed(false);
    setTarget(null);
    return cart.length ? `清空了给${who}点的单，没有下单` : `不给${who}点了`;
  };
  const turnGroup = (delta: number) => {
    const all = [ALL, ...groups];
    setGroup(all[(all.indexOf(atGroup) + delta + all.length) % all.length]!);
  };
  const reset = () => {
    setCart([]);
    setOrderNote('');
    setArmed(false);
    setTarget(null);
    setPicking(null);
  };

  return {
    menu,
    allowed,
    allowedAll,
    target,
    setTarget,
    cart,
    lines,
    cur,
    setCur,
    total,
    count,
    orderNote,
    armed,
    picking,
    setPicking,
    finding,
    op,
    group: atGroup,
    setGroup,
    groups,
    shown,
    hidden,
    hits,
    hit,
    hitCur,
    setHitCur,
    searching,
    asCode,
    qty,
    word,
    problem,
    dishOf,
    unsellable,
    find,
    choose,
    switchTo,
    add,
    pickOpt,
    pickMove,
    pickClear,
    pickCancel,
    pickNext,
    bump,
    remove,
    flag,
    holdAll,
    lineNote,
    wholeNote,
    submit,
    after,
    resolvedText,
    escape,
    turnGroup,
    reset,
    outletLabel: BAR_OUTLET_LABELS[outlet],
    pickupLabel,
  };
}
export type BarOrder = ReturnType<typeof useBarOrder>;
