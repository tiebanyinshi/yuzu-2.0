/**
 * 前端线第三波：平板点餐与上菜新版对一桌菜的几个动作（就地问一句，不弹窗；页面在 TabletDeskPage.tsx）：
 *   · Enter 划菜：全部或哪几道，多份的问「上了几份」（POST /api/kitchen/items/:id/serve，带 quantity 与看到的已上份数）；
 *   · F7 撤回划菜：一次上齐的回到「已出餐」（POST /api/kitchen/items/:id/undo）；分次上了几份、还没上齐的，已上份数清零（2026-12-31 起服务员自己能撤）；
 *   · F3 起菜、F5 加急（POST /api/dining/items/flags，一次多道）、F4 催菜（POST /api/dining/items/:id/rush，整桌逐道调；需求方 4 A）；
 *   · F8 退菜：选哪一道（还没上的，和已经上桌的「记一笔退菜」）、责任岗位、原因；超过小额上限要经理当场授权（柚子的 AuthorizeDialog，
 *     页面给 grant），提交审批暂未开放。出品单不带账单明细编号：没上的读开台详情或按手牌读点过没上的（pending），
 *     已上桌的读点菜单（GET /api/dining/receipt，同点单页 F8）按出品单号、菜名、份数、口味备注对上「已上」的那一行；
 * 这几个接口不带操作编号（不是「结果待确认」那一类）：划菜、撤回带上看到的状态与已上份数，服务端核对（DISH_CHANGED），重按不会多上一份；
 * 退菜重按时服务端认得已经退掉的（ALREADY_VOIDED），不会重复冲减。
 */
import type { DiningGuest, DiningReceipt, KitchenBoard, KitchenItem, PendingDish, TableSessionDetail } from '@shared/dining';
import { VOID_BLAME_LABELS, VOID_BLAMES, type VoidBlame } from '@shared/dining-v8115';
import { voidBlockedText } from '@shared/frontdesk-v8117';
import type { LineVoidGrantRequest } from '@shared/grants';
import { formatYuan } from '@shared/money';
import type { Permission } from '@shared/permissions';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendRush } from './rushOps';
import { formatTime } from '../../lib/utils';
import type { useAsk } from './deskKit';
import { leftOf, looksLikeTag, parseServeQty, sortForDetail, stepText, type DeskRow } from './tabletDeskModel';

export interface DishCtx {
  kit: ReturnType<typeof useAsk>;
  can: (p: Permission) => boolean;
  /** 写「刚刚」（同时弹一句提示） */
  say: (title: string, body: string | undefined, row: DeskRow | null, tone?: 'ok' | 'warn' | 'error') => void;
  /** 只弹一句提示 */
  no: (title: string, body?: string) => void;
  /** 写操作回来的厨房看板先放进缓存 */
  setBoard: (b: KitchenBoard) => void;
  /** 重新取看板、桌台 */
  refresh: () => void;
  /** 正在做什么（认刷卡时提示「正在…，刷卡没有读」）；做完给 null */
  setBusy: (what: string | null) => void;
  reasons: readonly string[];
  /** 经办人（催菜没确认的那一次只由本人原样重提，rushOps.ts） */
  staffId: number;
}

/** 退菜要经理当场授权时页面打开授权框，返回授权编号（取消为 null） */
export type GrantAsk = (req: LineVoidGrantRequest, lines: string[]) => Promise<string | null>;

/** 一道菜的写操作没成：写给服务员看的一句 */
export function dishErr(e: unknown): string {
  if (e instanceof UncertainError) return '网络断了，没收到结果：先看这一桌刷新后的状态再决定（重按不会多上、多退，服务端会核对）';
  if (e instanceof ApiError && e.code === 'DISH_CHANGED') return '这道菜的状态刚刚变了（别的终端动过），看刷新后的再按';
  if (e instanceof ApiError && e.code === 'KITCHEN_ONLY') return '服务员只能撤回划菜；出餐、开始做请厨房在出品屏上撤回';
  return errorMessage(e);
}

const names = (list: readonly KitchenItem[]) => list.map((k) => k.name).join('、');

/** 做一步写操作：做的时候记着「正在做什么」，做完（成没成）都收掉、重新取一次；没成的「刚刚」写 failed 和原因 */
async function doing(c: DishCtx, r: DeskRow, what: string, failed: string, run: () => Promise<void>) {
  c.setBusy(what);
  try {
    await run();
  } catch (e) {
    c.say(`${r.label} ${failed}`, dishErr(e), r, 'error');
  } finally {
    c.setBusy(null);
    c.refresh();
  }
}

/** Enter 划菜：只有一道一份的直接划；别的问哪些放到桌上了（第一项「全部」），多份的再问上了几份 */
export async function serveFlow(c: DishCtx, r: DeskRow) {
  if (!r.ready.length) {
    if (r.open.length) return c.no(`${r.label} 还没有出餐的菜`, r.open.map((k) => `${k.name}（${stepText(k)}）`).join('、'));
    return c.no(`${r.label} 的菜都上齐了`, r.kind === 'table' ? '客人走了请到桌台页清台（这一页清台暂未开放）' : undefined);
  }
  let pick: { k: KitchenItem; qty: number }[];
  const only = r.ready[0]!;
  if (r.ready.length === 1 && leftOf(only) === 1) pick = [{ k: only, qty: 1 }];
  else {
    const opts = [
      ...(r.ready.length > 1 ? [{ label: `全部 ${r.ready.length} 道`, sub: r.ready.map((k) => `${k.name} ×${leftOf(k)}`).join('、'), value: 'all' }] : []),
      ...r.ready.slice(0, 8).map((k) => ({
        label: `${k.name} ×${leftOf(k)}${(k.servedQty ?? 0) > 0 ? `（已上 ${k.servedQty}）` : ''}`,
        sub: leftOf(k) > 1 ? '多份：接着问上了几份，一次输完' : k.stationName,
        value: `#${k.id}`,
      })),
    ];
    const v = await c.kit.askFor({ title: `划菜 · ${r.label}`, prompt: '哪些已经放到桌上了？回车是第一项', options: opts });
    if (v === null) return;
    if (v === 'all') pick = r.ready.map((k) => ({ k, qty: leftOf(k) }));
    else {
      const k = r.ready.find((x) => `#${x.id}` === v);
      if (!k) return c.no(`没看懂「${v}」`, '按数字键选，或 ↑↓ 再回车');
      let qty = leftOf(k);
      if (qty > 1) {
        const n = await c.kit.askFor({
          title: `上了几份 · ${r.label} ${k.name}`,
          prompt: `还有 ${qty} 份没上；输 1–${qty}，空着回车就是全部`,
          placeholder: `上了几份（1–${qty}）`,
          fallback: '',
        });
        if (n === null) return;
        const q = parseServeQty(n, qty);
        if (q === null) return c.no(`输 1 到 ${qty} 的份数`, '没有划菜，再按 Enter 重来');
        qty = q;
      }
      pick = [{ k, qty }];
    }
  }
  c.setBusy(`给 ${r.label} 划菜`);
  const ok: string[] = [];
  const bad: string[] = [];
  try {
    for (const { k, qty } of pick) {
      const left = leftOf(k);
      try {
        c.setBoard(await api.post<KitchenBoard>(`/api/kitchen/items/${k.id}/serve`, { from: 'done', servedQty: k.servedQty ?? 0, ...(qty < left ? { quantity: qty } : {}) }));
        ok.push(`${k.name} ${qty} 份${qty < left ? `（还差 ${left - qty} 份）` : ''}`);
      } catch (e) {
        bad.push(`${k.name}：${dishErr(e)}`);
      }
    }
  } finally {
    c.setBusy(null);
    c.refresh();
  }
  const left = r.open.length - pick.filter((p) => p.qty === leftOf(p.k)).length + bad.length;
  if (!ok.length) return c.say(`${r.label} 没划上`, bad.join('\n'), r, 'error');
  c.say(`${r.label} 划菜：${ok.join('、')} 已上`, [`还差 ${Math.max(0, left)} 道；划错了按 F7 撤回`, ...bad.map((b) => `没划上 ${b}`)].join('\n'), r, bad.length ? 'warn' : 'ok');
}

/** F7 撤回划菜：一次上齐的（已上菜）回到「已出餐」，最近上的排第一，回车就是它；分次上了几份的排后面，已上份数清零 */
export async function undoFlow(c: DishCtx, r: DeskRow) {
  const served = r.items.filter((k) => k.status === 'served').sort((a, b) => (b.servedAt ?? '').localeCompare(a.servedAt ?? ''));
  const partial = r.items.filter((k) => k.status === 'done' && (k.servedQty ?? 0) > 0);
  if (!served.length && !partial.length) return c.no(`${r.label} 没有可以撤回的划菜`);
  const v = await c.kit.askFor({
    title: `撤回划菜 · ${r.label}`,
    prompt: `撤回哪一道？回车是${served.length ? '最近上的那一道' : '第一道'}。撤回以后回到「已出餐」，已上份数清零`,
    options: [
      ...served.slice(0, 8).map((k) => ({ label: `${k.name} ×${k.quantity}`, sub: `${k.servedAt ? formatTime(k.servedAt) : ''} 上的 · 回到「已出餐」`, value: `#${k.id}` })),
      ...partial
        .slice(0, Math.max(0, 9 - Math.min(8, served.length)))
        .map((k) => ({ label: `${k.name} 已上 ${k.servedQty}/${k.quantity}`, sub: '还没上齐 · 已上份数清零，送到桌上再重新划', value: `#${k.id}` })),
    ],
  });
  if (v === null) return;
  const k = [...served, ...partial].find((x) => `#${x.id}` === v);
  if (!k) return c.no(`没看懂「${v}」`, '按数字键选，或 ↑↓ 再回车');
  const all = k.status === 'served';
  await doing(c, r, `撤回 ${r.label} 的划菜`, `撤回没成：${k.name}`, async () => {
    c.setBoard(await api.post<KitchenBoard>(`/api/kitchen/items/${k.id}/undo`, { from: k.status, servedQty: k.servedQty ?? (all ? k.quantity : 0) }));
    c.say(
      all ? `${r.label} 撤回了划菜：${k.name} ×${k.quantity} 回到「已出餐」` : `${r.label} 撤回了划菜：${k.name} 上过的 ${k.servedQty} 份清零，还差 ${k.quantity} 份`,
      '送到桌上以后再按 Enter 划掉',
      r,
    );
  });
}

/** F3 起菜：这一桌等叫的一起进厨房 */
export async function fireFlow(c: DishCtx, r: DeskRow) {
  const list = r.hold;
  if (!list.length) return c.no(`${r.label} 没有等叫的菜`);
  await doing(c, r, `给 ${r.label} 起菜`, '起菜没成', async () => {
    await api.post('/api/dining/items/flags', { ids: list.map((k) => k.id), hold: false });
    c.say(`${r.label} 起菜：${names(list)} 进厨房了`, '厨房屏上不再标「等叫」', r);
  });
}

/** F4 催菜（需求方 4 A：整桌一起）：还在等厨房的（待做、制作中，不含等叫）逐道调催单；厨房屏停用时餐厅的菜出了单还没上的也催（打「催单」，SM22） */
export async function rushFlow(c: DishCtx, r: DeskRow) {
  const list = r.open.filter((k) => (k.status === 'queued' && !k.hold) || k.status === 'cooking' || (k.paper && k.status === 'done'));
  if (!list.length) return c.no(`${r.label} 没有在等厨房的菜`, r.hold.length ? `等叫的 ${r.hold.length} 道先按 F3 起菜` : undefined);
  c.setBusy(`给 ${r.label} 催菜`);
  const ok: KitchenItem[] = [];
  const bad: string[] = [];
  try {
    for (const k of list) {
      try {
        await sendRush(k.id, c.staffId);
        ok.push(k);
      } catch (e) {
        bad.push(`${k.name}：${dishErr(e)}`);
      }
    }
  } finally {
    c.setBusy(null);
    c.refresh();
  }
  if (!ok.length) return c.say(`${r.label} 催菜没成`, bad.join('\n'), r, 'error');
  const how = ok.every((k) => k.paper) ? '档口打了「催单」' : ok.some((k) => k.paper) ? '餐厅的在档口打了「催单」，水吧、果吧的屏上标出催了几次' : '厨房屏上标出催了几次；按加急、被催排到前面暂未开放';
  c.say(`${r.label} 催菜：${names(ok)}`, [how, ...bad.map((b) => `没催上 ${b}`)].join('\n'), r, bad.length ? 'warn' : 'ok');
}

/** F5 加急（整桌）：还没出餐的（待做、等叫、制作中）一次标上 */
export async function urgentFlow(c: DishCtx, r: DeskRow) {
  const wait = r.open.filter((k) => k.status === 'queued' || k.status === 'cooking');
  const list = wait.filter((k) => !k.urgent);
  if (!wait.length) return c.no(`${r.label} 没有在等厨房的菜`);
  if (!list.length) return c.no(`${r.label} 在等厨房的菜都已经加急了`);
  await doing(c, r, `给 ${r.label} 加急`, '加急没成', async () => {
    await api.post('/api/dining/items/flags', { ids: list.map((k) => k.id), urgent: true });
    c.say(`${r.label} 加急：${names(list)}`, '厨房屏上标「加急」；按加急排到前面暂未开放', r);
  });
}

/** 这道菜在账单上的那一行（出品单不带明细编号）：桌台的读开台详情，手牌的按手牌读点过、还没上的 */
async function pendingOf(k: KitchenItem): Promise<PendingDish | null> {
  const list = k.tableSessionId
    ? (await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${k.tableSessionId}`)).pending
    : k.tagCode
      ? (await api.get<DiningGuest>(`/api/dining/guest?tag=${encodeURIComponent(k.tagCode)}`)).pending
      : [];
  return list.find((p) => p.id === k.id) ?? null;
}

/** 退菜要的那一行：明细编号、金额、带没带加料 */
type VoidLine = { billLineId: number; amount: number; withAddons: boolean };

/**
 * 已经上桌的那一道在账单上是哪一行（pending 不含已上的）：读这一桌（开台）或这位客人（来访）的点菜单，
 * 在同一张出品单里按菜名、份数、口味备注找「已上」的有效明细，对上唯一一行才算（对不上返回原因）
 */
export async function servedLineOf(k: KitchenItem): Promise<VoidLine | string> {
  const q = k.tableSessionId ? `session=${k.tableSessionId}` : k.visitId ? `visit=${k.visitId}` : null;
  if (!q) return '这道菜没挂在桌台或手牌上';
  const r = await api.get<DiningReceipt>(`/api/dining/receipt?${q}`);
  const hits = r.orders
    .filter((o) => o.orderNo === k.orderNo)
    .flatMap((o) => o.lines)
    .filter((l) => l.kitchenStatus === 'served' && l.state !== 'voided' && l.name === k.name && l.quantity === k.quantity && (l.note ?? '') === (k.note ?? ''));
  if (hits.length === 1) return { billLineId: hits[0]!.billLineId, amount: hits[0]!.amount, withAddons: false };
  return hits.length ? `同一单里有 ${hits.length} 行一样的「${k.name}」，分不出是哪一行` : `点菜单里没对上「${k.name}」这一行（可能刚刚退了或撤回了上菜）`;
}

/** 退菜原因像不像读卡器打进来的（牌号或芯片号：只有字母数字） */
const looksLikeScan = (s: string) => /^[0-9A-Za-z:\-\s]+$/.test(s.trim()) && (looksLikeTag(s) || /^[0-9A-Fa-f]{8,}$/.test(s.trim()));

/** 这一桌能退的：还没上的在前（等叫、待做、制作中、已出餐），已经上桌的在后（「记一笔退菜」） */
export const voidableOf = (r: DeskRow) => [...sortForDetail(r.open), ...r.items.filter((k) => k.status === 'served').sort((a, b) => (b.servedAt ?? '').localeCompare(a.servedAt ?? ''))];

/** F8 退菜：还没上的（读 pending 的明细编号），已经上桌的记一笔退菜（读点菜单对上明细编号） */
export async function voidFlow(c: DishCtx, r: DeskRow, grant: GrantAsk) {
  const list = voidableOf(r);
  if (!list.length) return c.no(`${r.label} 没有能退的菜`);
  const v = await c.kit.askFor({
    title: `退菜 · ${r.label}`,
    prompt: '退哪一道？选了以后问是谁的原因、写原因；小额直接退，超过的要经理',
    options: list.slice(0, 9).map((k) => ({
      label: `${k.name} ×${k.quantity}`,
      sub: k.status === 'served' ? `已上桌${k.servedAt ? `（${formatTime(k.servedAt)}）` : ''} · 记一笔退菜 · 要写原因` : `${stepText(k)}${k.status === 'queued' ? '' : ' · 已经开始做了'} · 要写原因`,
      value: `#${k.id}`,
    })),
  });
  if (v === null) return;
  const k = list.find((x) => `#${x.id}` === v);
  if (!k) return c.no(`没看懂「${v}」`, '按数字键选，或 ↑↓ 再回车');
  const blocked = voidBlockedText({ outlet: k.outlet }, c.can);
  if (blocked) return c.no(`「${k.name}」你的岗位退不了`, blocked);
  const served = k.status === 'served';
  let pd: VoidLine;
  try {
    if (served) {
      const hit = await servedLineOf(k);
      if (typeof hit === 'string') return c.no(`「${k.name}」对不上账单上的那一行`, `${hit}；请到点单页（F8 点菜单）退这一道`);
      pd = hit;
    } else {
      const p = await pendingOf(k);
      if (!p) return c.no(`「${k.name}」现在不在没上的菜里`, '可能刚刚上了或退了，看刷新后的再按 F8');
      pd = { billLineId: p.billLineId, amount: p.amount, withAddons: !!p.addons?.length };
    }
  } catch (e) {
    return c.no(`「${k.name}」的账单明细没取到`, errorMessage(e));
  }
  const blame = await c.kit.askFor({
    title: `退菜 · ${r.label} ${k.name}`,
    prompt: `${formatYuan(pd.amount)}${served ? '（已经上桌）' : ''}；是谁的原因？（记进退菜记录）`,
    options: VOID_BLAMES.map((b) => ({ label: VOID_BLAME_LABELS[b], value: b })),
  });
  if (!blame || !(VOID_BLAMES as readonly string[]).includes(blame)) return;
  const reason = await c.kit.askFor({
    title: `退菜原因 · ${r.label} ${k.name}`,
    prompt: '按数字键选，或自己敲一句（至少 2 个字）',
    options: c.reasons.slice(0, 9).map((x) => ({ label: x, value: x })),
    placeholder: '退菜原因',
    tooShort: '退菜原因至少写 2 个字',
  });
  if (reason === null) return;
  const why = reason.trim();
  if (why.length < 2) return c.no('退菜原因至少写 2 个字', '没有退，再按 F8 重来');
  if (looksLikeScan(why)) return c.no('这像是刷到的卡号，不是退菜原因', '没有退。要退再按 F8，用字写原因');
  const url = k.tableSessionId ? `/api/dining/tables/lines/${pd.billLineId}/void` : `/api/frontdesk/lines/${pd.billLineId}/void`;
  const send = async (grantId?: string): Promise<void> => {
    c.setBusy(`退 ${r.label} 的${k.name}`);
    try {
      await api.post(url, { reason: why, blame: blame as VoidBlame, ...(pd.withAddons ? { withAddons: true } : {}), ...(grantId ? { grantId } : {}) });
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VOID_NEEDS_GRANT') {
        c.setBusy(null);
        const how = await c.kit.askFor({
          title: `退菜 · ${k.name} ${formatYuan(pd.amount)} 要经理处理`,
          prompt: e.message,
          options: [
            { label: '经理在场授权', sub: '值班经理及以上当场输账号密码', value: 'grant' },
            { label: '经理不在，提交审批', sub: '暂未开放', value: 'apply' },
          ],
        });
        if (how === 'apply') return c.no('提交退菜审批暂未开放', '请经理到场授权，或先不退');
        if (how !== 'grant') return;
        const g = await grant({ purpose: 'line_void', scope: { lineId: pd.billLineId, amount: pd.amount, name: k.name, reason: why } }, [
          `退菜「${k.name}」× ${k.quantity} · ${formatYuan(pd.amount)}${served ? ' · 已上桌' : ''}`,
          `${r.label} · 责任：${VOID_BLAME_LABELS[blame as VoidBlame]} · 原因：${why}`,
        ]);
        if (g) return send(g);
        return c.no('没有授权，这道菜没退');
      }
      if (!(e instanceof ApiError && e.code === 'ALREADY_VOIDED')) {
        c.setBusy(null);
        c.refresh();
        if (e instanceof UncertainError)
          return c.say(`退菜没收到结果：${r.label} ${k.name}`, '这道菜可能已经退了。先看这一桌刷新后的：这道不见了（或标了已退）就是已经退了；还在的再按 F8 退，服务端会核对，不会重复冲减', r, 'warn');
        return c.say(`${r.label} 的${k.name}没退成`, dishErr(e), r, 'error');
      }
    }
    c.setBusy(null);
    c.refresh();
    c.say(
      `${r.label} 退了 ${k.name} ×${k.quantity}（${VOID_BLAME_LABELS[blame as VoidBlame]} · ${why}）`,
      `${formatYuan(pd.amount)} 不收了；${
        served ? '已经上桌的记了一笔退菜' : k.status === 'queued' ? '还没开始做，厨房屏上撤下了' : k.status === 'cooking' ? '厨房屏上标了「已退」' : '做好的那一份请收回'
      }`,
      r,
    );
  };
  await send();
}
