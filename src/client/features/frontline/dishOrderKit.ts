/**
 * 点单页（OrderDeskPage）与吧台点饮（barDeskOrder.ts）共用的几步：输入框里敲的手牌、桌号、房号对上了谁，读这位（这一桌）的点菜单与没上的菜，
 * 选做法的面板里做法、加料那几组。各自的不同（套餐换菜、称重时价、包房点单，一杯一行……）留在各自的文件里
 */
import type { DiningGuest, DiningReceipt, MenuDish, PendingDish, TableSessionDetail, TablesBoard } from '@shared/dining';
import { formatYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import type { useToast } from '../../components/Toast';
import { openTableHint } from '../dining/diningTabs';
import { methodOptionsOf } from '../dining/DishOptionsDialog';
import { guestParams } from '../dining/OrderExtras';
import type { useAsk } from './deskKit';
import type { Target } from './orderDeskCart';
import type { Step } from './orderDeskPick';
import { orderNosOf } from './placedOrder';

type Toast = ReturnType<typeof useToast>;
/** 找到的人：手牌（或按房号找到的客人），或者一张已开台的桌 */
export type FoundTarget = { kind: 'guest'; g: DiningGuest } | { kind: 'table'; sessionId: number; name: string; guests: number; label: string };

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

/** 手牌、桌号、房号各查了一遍，对上了谁：只对上一个直接用，对上几个就地问是哪个，都没对上弹一句；again 是没开台的桌开了台以后回来做什么 */
export async function whichTarget(o: {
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
  const found: { label: string; sub: string; t: FoundTarget }[] = [];
  if (byTag.status === 'fulfilled') found.push({ label: `手牌 ${byTag.value.tagCode}`, sub: byTag.value.guest, t: { kind: 'guest', g: byTag.value } });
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
    const pick = await o.kit.askFor({ title: '点给谁', prompt: `「${code}」对上 ${found.length} 个，是哪一个？`, options: found.map((f, i) => ({ label: f.label, sub: f.sub, value: String(i) })) });
    return pick === null ? null : (found[Number(pick)]?.t ?? null);
  }
  const also = o.also ? `；${o.also}` : '';
  if (table && !table.session) o.toast({ tone: 'error', title: `桌 ${table.name} 还没开台`, body: `${openTableHint(o.kit.session, o.again)}${also}` });
  else o.toast({ tone: 'error', title: `没找到「${code}」`, body: `${byTag.status === 'rejected' ? errorMessage(byTag.reason) : '手牌、桌号、房号都没对上'}${also}` });
  return null;
}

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
