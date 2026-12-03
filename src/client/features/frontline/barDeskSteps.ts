// 吧台新版（BarDeskPage）出品的写：空格推进、F5 直接做好、F4 撤回一步，饮品与套餐在水吧果吧做的子项单（餐饮第 1 步照旧版补的，
// docs/FRONTLINE_MERGE.md 第 3 节）。接口都是现成的：POST /api/kitchen/items/:id/(start|done|serve|undo)（带看到的状态 from，
// 撤回还带 servedQty）、POST /api/kitchen/parts/:id/(start|done|undo)（只给「厨房出品」）。
// 出品的写没有操作编号，接不上「结果待确认」：照后厨出品新版，被拒绝的写原因；断网、超时、服务器出错的马上重新取一次看板，
// 写清现在推上了没有（服务端按 from 核对，再按一次不会多走一步）。不画。
import { useQueryClient } from '@tanstack/react-query';
import type { KitchenBoard, KitchenStatus } from '@shared/dining';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { kitchenKey, tablesKey } from '../dining/queries';
import { currentOf } from './kitchenDeskModel';
import { ADVANCE_LABELS, CUP_STATE_LABELS, STATE_LABELS, stateAfter, TAB_OF, undoPlanOf, undoReached, type BarCard, type BarPart, type BarTab, type UndoCup } from './barDeskModel';
import type { useAsk } from './deskKit';

export const NEED_KITCHEN = '开始做、做好了要「厨房出品」权限';
const NEED_UNDO = '撤回开始做、做好了要「厨房出品」权限';

/** 一下写：发到哪、带什么；重新取看板时这一杯（子项单）怎样算推上了 */
export type KitchenCall = { url: string; body: Record<string, unknown>; kind: 'item' | 'part'; id: number; reached: (now: { status: KitchenStatus; servedQty?: number }) => boolean };
type Say = (r: { tone: 'ok' | 'err' | 'wait'; title: string; sub?: string }) => void;

export interface StepsCtx {
  kit: ReturnType<typeof useAsk>;
  canCook: boolean;
  trackServed: () => boolean;
  blocked: () => boolean;
  setBusy: (b: boolean) => void;
  say: Say;
  info: (title: string, body?: string) => void;
  deny: (title: string, body?: string) => void;
  labelOf: (c: BarCard) => string;
  /** 写完：选中这一张、换到它现在那一栏，叫号屏马上再取一次 */
  landed: (key: string, tab: BarTab) => void;
}

const reasonOf = (e: unknown) => (e instanceof UncertainError ? (e.reason === 'server' ? '服务器出了点问题' : e.message) : errorMessage(e));

export function useBarSteps(ctx: StepsCtx) {
  const qc = useQueryClient();
  const { kit, canCook, blocked, setBusy, say, info, deny, labelOf, landed } = ctx;

  /**
   * 一下一下发（一杯一下）：都成了返回 true；被拒绝的写原因；结果不确定的重新取一次看板，写清几杯推上了、要不要再按 again。
   * 饮品的写照旧版刷新客人的单、桌台
   */
  const run = async (calls: readonly KitchenCall[], o: { label: string; what: string; again: string; unit: string }): Promise<boolean> => {
    setBusy(true);
    try {
      let b: KitchenBoard | null = null;
      for (const c of calls) b = await api.post<KitchenBoard>(c.url, c.body);
      if (b) qc.setQueryData(kitchenKey, b);
      if (calls.some((c) => c.kind === 'item')) {
        void qc.invalidateQueries({ queryKey: ['dining', 'guest'] });
        void qc.invalidateQueries({ queryKey: tablesKey });
      }
      return true;
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        say({ tone: 'err', title: `${o.label} 没${o.what}上`, sub: e.message });
        deny(`${o.label} 没${o.what}上`, e.message);
        void qc.invalidateQueries({ queryKey: kitchenKey });
        return false;
      }
      let state = '现在什么样也没取到，屏每 5 秒自己刷新一次，看屏上的';
      try {
        const b = await api.get<KitchenBoard>('/api/kitchen');
        qc.setQueryData(kitchenKey, b);
        const got = calls.filter((c) => {
          const now = currentOf(b, c.kind, c.id);
          return !!now && c.reached(now);
        }).length;
        state =
          got === calls.length
            ? `刚重新取了一次，已经${o.what}了（不用再按）`
            : got
              ? `刚重新取了一次，${got} ${o.unit}已经${o.what}，还有 ${calls.length - got} ${o.unit}没有，要${o.what}再按${o.again}`
              : `刚重新取了一次，还没${o.what}，要${o.what}再按${o.again}`;
      } catch {
        // 取不到就照上面那句
      }
      say({ tone: 'wait', title: `${o.label}：${o.what}了没有不确定`, sub: `${reasonOf(e)}；${state}` });
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** 子项单的空格（待做 → 开始做，制作中 → 做好了）、F5（直接做好）：只给「厨房出品」（接口只给厨房）；上菜在套餐那一张上点 */
  const partStep = async (x: BarPart, want?: 'done') => {
    const { p } = x;
    const label = labelOf(x);
    if (p.status === 'done') return info(`${label} 做好了`, '随套餐上、不叫号：上菜在套餐那一张上点（上菜页 / 后厨传菜口）');
    if (!canCook) return deny(NEED_KITCHEN, '套餐里的一样由吧台员在这块屏上按');
    if (p.hold) return info(`${label} 这份套餐在等叫`, '客人叫了再做：点单的同事起做套餐那一张');
    if (blocked()) return;
    const action = want === 'done' || p.status === 'cooking' ? 'done' : 'start';
    const what = ADVANCE_LABELS[action];
    const ok = await run(
      [{ url: `/api/kitchen/parts/${p.id}/${action}`, body: { from: p.status }, kind: 'part', id: p.id, reached: (n) => n.status === 'done' || (action === 'start' && n.status === 'cooking') }],
      { label, what, again: want ? ' F5' : '空格', unit: '份' },
    );
    if (!ok) return;
    say({ tone: 'ok', title: `${label} ${p.name} ${what}`, sub: action === 'done' ? '随套餐上、不叫号；上菜在套餐那一张上点' : '做好了再按空格（或 F5）' });
    landed(x.key, action === 'done' ? 'ready' : 'make');
  };

  /** 子项单 F4 撤回一步：制作中 → 待做；做好了 → 制作中（没开始过的回待做） */
  const partUndo = async (x: BarPart) => {
    const { p } = x;
    const label = labelOf(x);
    if (!canCook) return deny(NEED_UNDO, '套餐里的一样由吧台员在这块屏上撤回');
    if (p.status === 'queued') return info(`${label} 还没开始做，没有可以撤回的`);
    if (blocked()) return;
    const to: KitchenStatus = p.status === 'done' && p.startedAt ? 'cooking' : 'queued';
    const ok = await run([{ url: `/api/kitchen/parts/${p.id}/undo`, body: { from: p.status }, kind: 'part', id: p.id, reached: (n) => n.status === to }], {
      label,
      what: '撤回',
      again: ' F4',
      unit: '份',
    });
    if (!ok) return;
    say({ tone: 'ok', title: `${label} ${p.name} 撤回了一步`, sub: `回到${CUP_STATE_LABELS[to]}；再按 F4 再撤一步` });
    landed(x.key, 'make');
  };

  /**
   * F4 撤回一步（照旧版每道菜的「撤回」「撤回上菜」）：几杯能撤的先问撤哪一杯（默认这一单自己那一步的几杯一起撤）；
   * 撤回已取（回到待取餐）只要「餐饮点单」，撤回开始做、做好了要「厨房出品」（服务端同样核对）
   */
  const undo = async (c: BarCard | null) => {
    if (!c) return info('先选中一单再按 F4', '↑↓ 选单，或点一下');
    if (c.kind === 'part') return partUndo(c);
    const label = labelOf(c);
    const plan = undoPlanOf(c, ctx.trackServed());
    if ('reason' in plan) return info(`${label} ${plan.reason}`);
    const mayAll = canCook ? plan.all : plan.all.filter((x) => x.from === 'served');
    if (!mayAll.length) return deny(NEED_UNDO, '你能撤回「已取」（回到待取餐）；开始做、做好了由吧台员撤回');
    const group = canCook ? plan.group : mayAll;
    if (blocked()) return;
    let cups: UndoCup[] = group;
    if (mayAll.length > 1) {
      const v = await kit.askFor({
        title: `${label} 撤回一步`,
        prompt: '在做 → 待制作，做好了 → 在做，已取 → 待取餐；没选的不动',
        options: [
          ...(group.length > 1 ? [{ label: `这一单 ${group.length} 杯都撤回到${CUP_STATE_LABELS[group[0]!.to]}`, sub: group.map((x) => x.k.name).join('、'), value: 'group' }] : []),
          ...mayAll.slice(0, 8).map((x) => ({ label: `${x.seq} ${x.k.name}`, sub: `${CUP_STATE_LABELS[x.from]} → ${CUP_STATE_LABELS[x.to]}`, value: String(x.k.id) })),
        ],
      });
      if (v === null) return;
      cups = v === 'group' ? group : mayAll.filter((x) => String(x.k.id) === v);
      if (!cups.length || blocked()) return;
    }
    const ok = await run(
      cups.map((x) => ({ url: `/api/kitchen/items/${x.k.id}/undo`, body: { from: x.from, servedQty: x.servedQty }, kind: 'item', id: x.k.id, reached: (n) => undoReached(x, n) })),
      { label, what: '撤回', again: ' F4', unit: '杯' },
    );
    if (!ok) return;
    const next = stateAfter(c, cups);
    say({ tone: 'ok', title: `${label} 撤回了一步`, sub: `${cups.map((x) => x.k.name).join('、')} 回到${STATE_LABELS[next]}；再按 F4 再撤一步` });
    landed(c.key, TAB_OF[next]);
  };

  return { run, partStep, undo };
}
