/**
 * 点单页（OrderDeskPage）与吧台点饮（barDeskOrder.ts）共用的几步：输入框里敲的手牌、桌号、房号对上了谁，读这位（这一桌）的点菜单与没上的菜，
 * 选做法的面板里做法、加料那几组。各自的不同（套餐换菜、称重时价、包房点单，一杯一行……）留在各自的文件里
 */
import type { DiningGuest, DiningReceipt, MenuDish, PendingDish, TableSessionDetail, TablesBoard } from '@shared/dining';
import { ORDER_SWITCH_LABELS, ORDER_SWITCHES, type OrderSwitch } from '@shared/room-orders';
import { MAX_OPEN_PRICE, parseWeight, weighedAmount, weightText } from '@shared/dish-price-mode';
import { formatYuan, parseYuan } from '@shared/money';
import { api, ApiError, errorMessage } from '../../lib/api';
import type { useToast } from '../../components/Toast';
import { openTableHint } from '../dining/diningTabs';
import { methodOptionsOf } from '../dining/DishOptionsDialog';
import { guestParams } from '../dining/OrderExtras';
import type { useAsk } from './deskKit';
import type { Target } from './orderDeskCart';
import type { Step } from './orderDeskPick';
import { orderNosOf } from './placedOrder';

type Toast = ReturnType<typeof useToast>;
/** 找到的人：手牌（或按房号找到的客人），或者一张已开台的桌。byTable：按桌号找到的那张手牌（平板刷手牌开的台） */
export type FoundTarget = { kind: 'guest'; g: DiningGuest; byTable?: true } | { kind: 'table'; sessionId: number; name: string; guests: number; label: string };

/** 按手牌（或房号）找在店的客人 */
export const guestAt = (tag: string | null, room: string | null) => api.get<DiningGuest>(`/api/dining/guest?${guestParams(tag, room)}`);

/** 滴卡来的只按手牌找；没找到弹一句 */
export async function guestByTag(code: string, toast: Toast): Promise<FoundTarget | null> {
  try {
    return { kind: 'guest', g: await guestAt(code, null) };
  } catch (e) {
    toast({ tone: 'error', title: `手牌 ${code} 没找到在店的客人`, body: errorMessage(e) });
    return null;
  }
}

/**
 * 平板刷手牌开的台（试营业前排查，2026-12-31）：桌台账单不记菜，敲桌号、从桌台页点「加菜」过来都点到开台的那张手牌上、送到这张桌。
 * 找到的要还是这一次开台的客人（离店了、牌发给了下一位的不算），不是的弹一句叫人先清台
 */
export async function guestAtTagTable(table: TablesBoard['tables'][number], toast: Toast): Promise<FoundTarget | null> {
  const s = table.session!;
  try {
    const g = s.tagCode && !s.tagLeft ? await guestAt(s.tagCode, null) : null;
    if (g?.table?.sessionId === s.id) return { kind: 'guest', g, byTable: true };
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) {
      toast({ tone: 'error', title: `桌 ${table.name} 的手牌没取到`, body: errorMessage(e) });
      return null;
    }
  }
  toast({ tone: 'error', title: `桌 ${table.name} 的客人已经结账离店`, body: '不能再点菜：到桌台页按 F9 清台，再给新来的客人开台' });
  return null;
}

/**
 * 一次开台（桌台结账的）在哪张桌上：桌上的主单，或拼台的另一张（各点各的、各结各的）。原来只认主单：拼台的那张从桌台页点「加菜」过来变成
 * 「这一桌已经不在用餐中了」，手敲桌号又只给主单，菜记到同桌别人的账上（试营业前排查，2026-12-31）。刷手牌开的台挂手牌点，不算
 */
export function tableBillOf(tables: TablesBoard['tables'], sid: number) {
  for (const t of tables) {
    const main = t.session?.id === sid ? t.session : null;
    const s = main ?? t.shared?.find((x) => x.id === sid);
    if (!s) continue;
    if (s.kind === 'tag') return null;
    return { bill: { sessionId: sid, name: t.name, guests: s.guests, label: main?.memberName || s.guestLabel }, area: t.area, buffet: s.kind === 'buffet' };
  }
  return null;
}

/** 手牌、桌号、房号各查了一遍，对上了谁：只对上一个直接用，对上几个就地问是哪个，都没对上弹一句；again 是没开台的桌开了台以后回来做什么 */
async function pickTarget(o: {
  kit: ReturnType<typeof useAsk>;
  toast: Toast;
  code: string;
  byTag: PromiseSettledResult<DiningGuest>;
  byRoom: PromiseSettledResult<DiningGuest>;
  table: TablesBoard['tables'][number] | undefined;
  again: string;
  /** 没对上时多说的一句 */
  also?: string;
}): Promise<FoundTarget | null> {
  const { code, byTag, byRoom, table } = o;
  const found: { label: string; sub: string; t: FoundTarget | (() => Promise<FoundTarget | null>) }[] = [];
  const take = async (f: (typeof found)[number] | undefined) => (typeof f?.t === 'function' ? f.t() : (f?.t ?? null));
  if (byTag.status === 'fulfilled') found.push({ label: `手牌 ${byTag.value.tagCode}`, sub: byTag.value.guest, t: { kind: 'guest', g: byTag.value } });
  // 平板刷手牌开的台：就是那张手牌（刚按手牌找到同一位的不再列一遍）
  if (table?.session?.kind === 'tag') {
    if (!(byTag.status === 'fulfilled' && byTag.value.table?.sessionId === table.session.id))
      found.push({ label: `桌 ${table.name}`, sub: `${table.session.guests} 位 · 平板开台，挂手牌 ${table.session.tagCode ?? ''}`, t: () => guestAtTagTable(table, o.toast) });
  } else if (table?.session)
    found.push({
      label: `桌 ${table.name}${table.shared?.length ? ` · ${table.session.memberName || table.session.guestLabel || '先开的单'}` : ''}`,
      sub: `${table.session.guests} 位 · 桌台结账${table.shared?.length ? ` · 单 ${table.session.sessionNo}` : ''}`,
      t: { kind: 'table', sessionId: table.session.id, name: table.name, guests: table.session.guests, label: table.session.memberName ?? table.session.guestLabel },
    });
  // 拼台的另外几张单：各点各的，问清楚是哪一张
  for (const x of table?.shared ?? [])
    found.push({
      label: `桌 ${table!.name} · ${x.guestLabel || '拼台'}`,
      sub: `拼台 · ${x.guests} 位 · 单 ${x.sessionNo}`,
      t: { kind: 'table', sessionId: x.id, name: table!.name, guests: x.guests, label: x.guestLabel },
    });
  if (byRoom.status === 'fulfilled' && !(byTag.status === 'fulfilled' && byTag.value.visitId === byRoom.value.visitId))
    found.push({ label: `房 ${code}`, sub: `${byRoom.value.guest} · 手牌 ${byRoom.value.tagCode}`, t: { kind: 'guest', g: byRoom.value } });
  if (found.length === 1) return take(found[0]);
  if (found.length > 1) {
    const pick = await o.kit.askFor({ title: '点给谁', prompt: `「${code}」对上 ${found.length} 个，是哪一个？`, options: found.map((f, i) => ({ label: f.label, sub: f.sub, value: String(i) })) });
    return pick === null ? null : take(found[Number(pick)]);
  }
  const also = o.also ? `；${o.also}` : '';
  if (table && !table.session) o.toast({ tone: 'error', title: `桌 ${table.name} 还没开台`, body: `${openTableHint(o.kit.session, o.again)}${also}` });
  else o.toast({ tone: 'error', title: `没找到「${code}」`, body: `${byTag.status === 'rejected' ? errorMessage(byTag.reason) : '手牌、桌号、房号都没对上'}${also}` });
  return null;
}

/** 按房号选的客人，那间房没开放点单的几处；sells 是这一页卖的（吧台只有水吧、果吧，餐饮没开不用管） */
export const closedIn = (g: Pick<DiningGuest, 'roomClosed'>, sells: readonly OrderSwitch[] = ORDER_SWITCHES) => (g.roomClosed ?? []).filter((x) => sells.includes(x.outlet));
/** 「水吧、果吧」 */
export const switchNames = (list: readonly { outlet: OrderSwitch }[]) => list.map((x) => ORDER_SWITCH_LABELS[x.outlet]).join('、');

export type RoomGuest = Pick<DiningGuest, 'roomClosed' | 'deliverRoom' | 'tagCode'>;
/** 按房号选的客人、那间房没开放点单的几处：哪几处、怎么点得成（选人时弹的、点单页一直写着的、下单键上的都是这一句）；都开着为 null */
export function closedText(g: RoomGuest, sells: readonly OrderSwitch[] = ORDER_SWITCHES): { title: string; how: string; all: boolean } | null {
  const closed = closedIn(g, sells);
  if (!closed.length) return null;
  const byTag = closed.filter((x) => x.byTag);
  const byTable = closed.filter((x) => !x.byTag);
  return {
    title: `房 ${g.deliverRoom} 没有开放${switchNames(closed)}点单`,
    how: [byTag.length && `${switchNames(byTag)}改敲手牌 ${g.tagCode} 就能下`, byTable.length && `${switchNames(byTable)}的菜要选桌台点，酒水改敲手牌 ${g.tagCode} 就能下`].filter(Boolean).join('；'),
    all: closed.length === sells.length,
  };
}

/**
 * 点单页、吧台敲一个号找「点给谁」（pickTarget）。按房号找来的、那间房没开放点单的（休息床、按摩房这些默认都不开），选人这一刻就说、说怎么点得成
 * （试营业前排查，2026-12-31）：原来认得出客人、加得了菜，到下单才被拒（ROOM_ORDER_CLOSED）。人照样选中：看点菜单、催菜用得着
 */
export async function whichTarget({ sells = ORDER_SWITCHES, ...o }: Parameters<typeof pickTarget>[0] & { sells?: readonly OrderSwitch[] }): Promise<FoundTarget | null> {
  const t = await pickTarget(o);
  const c = t?.kind === 'guest' ? closedText(t.g, sells) : null;
  if (c) o.toast({ tone: c.all ? 'error' : 'info', title: c.title, body: c.how });
  return t;
}

/**
 * 现在点给的就是这张手牌（code 大写）：再滴一次只提示「本次已刷」。按房号选的、那间房没开放点单的不算（试营业前排查，2026-12-31）：
 * 上面叫他改用手牌，滴这张牌要换得过去
 */
export const onThisTag = (t: { kind: 'guest'; g: Pick<DiningGuest, 'tagCode' | 'roomClosed'> } | { kind: 'table' } | null, code: string, sells?: readonly OrderSwitch[]) =>
  t?.kind === 'guest' && !closedIn(t.g, sells).length && t.g.tagCode.toUpperCase() === code;

/** 这位客人（这一桌）的点菜单 */
export const receiptOf = (t: Target) => api.get<DiningReceipt>(`/api/dining/receipt?${t.kind === 'table' ? `session=${t.sessionId}` : `visit=${t.g.visitId}`}`);
/** 还没上的菜（带出品单编号） */
export const pendingOf = async (t: Target): Promise<PendingDish[]> =>
  t.kind === 'table' ? (await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${t.sessionId}`)).pending : (await guestAt(t.g.tagCode, null)).pending;

/** 选做法的面板里做法那几组：后台分了组的一组一步，没分组的合成一步 */
export function methodSteps(d: MenuDish): Step[] {
  const options = methodOptionsOf(d);
  const groups = d.methodGroups ?? [];
  const opt = (x: (typeof options)[number]) => ({ label: x.name, sub: x.price ? `+${formatYuan(x.price)}` : undefined, value: x.name });
  const steps: Step[] = [];
  for (const g of groups) {
    const opts = options.filter((x) => x.group === g.name).map(opt);
    if (opts.length) steps.push({ kind: 'group', name: g.name, required: g.required, multi: false, opts });
  }
  const loose = options.filter((x) => !x.group || !groups.some((g) => g.name === x.group));
  if (loose.length) steps.push({ kind: 'loose', name: '做法', required: false, multi: true, opts: loose.map(opt) });
  return steps;
}

/** 加料那一步（没有加料的菜没有这一步）；off 说这一样为什么不能加 */
export const addonSteps = (d: MenuDish, name: string, off: (dishId: number) => string | null): Step[] =>
  d.addons?.length
    ? [{ kind: 'addon', name, required: false, multi: true, opts: d.addons.map((x) => ({ label: x.name, sub: `+${formatYuan(x.price)}`, value: String(x.id), off: off(x.id) ?? undefined })) }]
    : [];

/** 面板里按一下以后这一组选了什么：加料按一次加一份；多选的选上 / 去掉；单选的换成这一个，可不选的再按一次是不选 */
export const toggleOpt = (st: Step, was: string[], value: string): string[] => {
  if (st.kind === 'addon') return [...was, value];
  if (st.multi) return was.includes(value) ? was.filter((v) => v !== value) : [...was, value];
  return was.includes(value) && !st.required ? [] : [value];
};

/**
 * 下单发出去的行：饮品一杯一行（需求方 2026-11-30 定，页面下单时自己拆）——水吧的饮品几杯就拆成几行，以后撤一杯只撤这一杯。带加料的、称重的不拆
 */
export const splitDrinks = <L extends { key: string; dishId: number; quantity: number; addonOf?: string; weight?: number }>(
  cart: readonly L[],
  dishOf: (id: number) => MenuDish | null | undefined,
): L[] =>
  cart.flatMap((l) => {
    const split = dishOf(l.dishId)?.outlet === 'water' && !l.addonOf && !l.weight && l.quantity > 1 && !cart.some((x) => x.addonOf === l.key);
    return split ? Array.from({ length: l.quantity }, (_, i) => ({ ...l, key: `${l.key}#${i}`, quantity: 1 })) : [l];
  });

/** 下单前已有的出品单号：下单后认出这一次的那一张（补标记、报取餐号），不认别的终端同时下的（placedOrder.ts）；没取到为 null */
export const orderNosBefore = (t: Target) =>
  receiptOf(t)
    .then(orderNosOf)
    .catch(() => null);

/** 称重、时价（就地问，不弹窗）：时价问今天的价；称重先问几斤，再问每斤单价（空着回车 = 价目上的价） */
export async function askPrice(d: MenuDish, kit: ReturnType<typeof useAsk>, toast: Toast): Promise<{ customPrice?: number; weight?: number } | null> {
  if (d.priceMode === 'open') {
    const v = await kit.askFor({ title: '时价', prompt: `「${d.name}」今天每份多少钱？`, placeholder: '例如 128' });
    if (v === null) return null;
    const cents = parseYuan(v);
    if (!cents || cents <= 0 || cents > MAX_OPEN_PRICE) return (toast({ tone: 'error', title: '没看懂这个价', body: '敲一个大于 0 的金额，例如 128 或 128.5' }), null);
    return { customPrice: cents };
  }
  const w = await kit.askFor({ title: '称重', prompt: `「${d.name}」几斤？（最多两位小数）`, placeholder: '例如 1.35' });
  if (w === null) return null;
  const weight = parseWeight(w);
  if (weight === null) return (toast({ tone: 'error', title: '没看懂几斤', body: '敲斤数，最多两位小数，例如 1.35' }), null);
  const base = d.price;
  const p = await kit.askFor({
    title: '称重',
    prompt: `「${d.name}」${weightText(weight)}：每斤 ${formatYuan(base)}，合 ${formatYuan(weighedAmount(base, weight))}。空着回车 = 就按这个价；今天的价不一样就敲每斤单价`,
    placeholder: '每斤单价（可以空着）',
    fallback: '',
  });
  if (p === null) return null;
  if (!p.trim()) return { weight };
  const cents = parseYuan(p);
  if (!cents || cents <= 0 || cents > MAX_OPEN_PRICE) return (toast({ tone: 'error', title: '没看懂每斤单价', body: '这道菜没有加上，重新点一次' }), null);
  return { weight, ...(cents !== base ? { customPrice: cents } : {}) };
}
