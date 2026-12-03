// 吧台新版（BarDeskPage）的撤饮品：制作屏上选中一单按 Del（撤哪一杯）、F8 点菜单里选一道按 Enter，都走这里。
// 一杯一行（需求方第 3 条 A）：水吧的饮品下单时已经一杯拆成一行，撤一杯就是退这一行；老单一行几杯的整行退。
// 按这一杯的状态分（需求方第 4 条 A，照原型 bVoid）：
//   · 排队中（还没开始做）：直接撤，写一句原因（柚子的退菜要原因，常用的按数字选）；
//   · 制作中：先选责任方，再写原因；
//   · 做好的、已取的：选责任方、写原因，再「经理在场授权」（柚子现成的当场授权，AuthorizeDialog）或「提交审批」（暂未开放）。
//     柚子的当场授权只给超过小额退菜上限（后台 voidFreeCents，默认 ¥50）的菜发：没超过的申请授权会被拒（GRANT_NOT_NEEDED），
//     所以不是经理、这一杯又没超过上限的，照柚子现在的规矩「小额直接撤」（按状态一律要经理授权要主线补，接口清单第 6 项）；
//     超过上限的照旧弹当场授权，自己是经理的直接撤。
// 接口照柚子的退菜：手牌 POST /api/frontdesk/lines/:id/void，桌台 POST /api/dining/tables/lines/:id/void（reason、blame、withAddons、grantId），
// 退菜权限按出品口（「退菜：水吧 / 果吧」，服务端 authorizeLineVoid 逐行核对；超过小额又不能自己退的要 VOID_NEEDS_GRANT 当场授权）。
// 撤饮品没有操作编号，接不上「结果待确认」：断网、超时时马上重新取一次看板，写清这一杯现在是什么样（退菜同一行不会退两次，ALREADY_VOIDED）。
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  isSmallDishVoid,
  type DiningGuest,
  type DiningOutlet,
  type DiningReceipt,
  type DiningRules,
  type KitchenBoard,
  type KitchenItem,
  type KitchenStatus,
  type PendingDish,
  type TableSessionDetail,
} from '@shared/dining';
import { VOID_BLAME_LABELS, VOID_BLAMES, type VoidBlame } from '@shared/dining-v8115';
import { voidBlockedText, voidOutletsOf } from '@shared/frontdesk-v8117';
import { formatYuan } from '@shared/money';
import { api, ApiError, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { useCan, useReasons } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { guestParams } from '../dining/OrderExtras';
import { kitchenKey } from '../dining/queries';
import { BAR_VOID_REASONS, CUP_STATE_LABELS, voidKind } from './barDeskModel';
import type { useAsk } from './deskKit';

/** 撤的是谁的：手牌客人（来访）或一桌（开台） */
export type VoidWho = { kind: 'guest'; visitId: number; tagCode: string } | { kind: 'table'; sessionId: number; name: string };
/** 撤一杯（一行）要的：明细编号、名字、状态、出品口、金额；kitchenId 是出品单（重新取看板时核对） */
export type VoidReq = {
  who: VoidWho;
  label: string;
  billLineId: number;
  name: string;
  quantity: number;
  amount: number;
  status: KitchenStatus;
  outlet: DiningOutlet | null;
  withAddons: boolean;
  kitchenId: number | null;
};
const SOON = '暂未开放';
type Pending = VoidReq & { blame?: VoidBlame; reason: string; how: string };
export type VoidSay = (r: { tone: 'ok' | 'err' | 'wait'; title: string; sub?: string }) => void;

const whoText = (w: VoidWho) => (w.kind === 'guest' ? `手牌 ${w.tagCode}` : `桌 ${w.name}`);

/**
 * 制作屏上的一杯对上账单的明细：出品单带着它的明细编号（billLineId，8.3.15）。没上的照「还没上的」取金额与小料；
 * 已取的到点菜单里按同一个明细编号找（不再按同名第几杯猜：看板只带最近 30 条已上的，较早的滚出去以后序号会错位，Codex 审查 ed038fe），
 * 找不到（已经退了、点菜单没有这一行）交回 null，页面请到点菜单里撤
 */
export async function lineOfCup(k: KitchenItem): Promise<{ billLineId: number; amount: number; withAddons: boolean } | null> {
  let pending: PendingDish[] = [];
  try {
    if (k.tableSessionId) pending = (await api.get<TableSessionDetail>(`/api/dining/tables/sessions/${k.tableSessionId}`)).pending;
    else if (k.tagCode) pending = (await api.get<DiningGuest>(`/api/dining/guest?${guestParams(k.tagCode, null)}`)).pending;
  } catch {
    pending = [];
  }
  const p = pending.find((x) => x.id === k.id);
  if (p) return { billLineId: p.billLineId, amount: p.amount, withAddons: !!p.addons?.length };
  const q = k.tableSessionId ? `session=${k.tableSessionId}` : k.visitId ? `visit=${k.visitId}` : null;
  if (!q) return null;
  const r = await api.get<DiningReceipt>(`/api/dining/receipt?${q}`);
  const line = r.orders.flatMap((o) => o.lines).find((l) => l.billLineId === k.billLineId && l.state !== 'voided');
  // 已取走的：点菜单不带「挂在哪一杯上」，照「还没上的」一样带上 withAddons（服务端只退挂在这一行上、还没退的小料，没有就不动；Codex 审查 849d2e8）
  return line ? { billLineId: line.billLineId, amount: line.amount, withAddons: true } : null;
}

/** 退菜规则里这一页要用的两样：小额退菜上限、首杯赠开没开（看板带的 rules） */
export type VoidRules = Pick<DiningRules, 'voidFreeCents' | 'firstCupFree'>;

export function useBarVoid(o: { kit: ReturnType<typeof useAsk>; say: VoidSay; busy: () => boolean; setBusy: (b: boolean) => void; rules: () => VoidRules | null; afterVoid?: () => void }) {
  const { kit, say } = o;
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const voidReasons = useReasons('voidReasons');
  /** 等经理当场授权的那一笔（AuthorizeDialog 开着） */
  const [auth, setAuth] = useState<Pending | null>(null);

  const reasons = [...new Set([...BAR_VOID_REASONS, ...voidReasons])].slice(0, 9);
  const askReason = async (title: string, prompt: string) => {
    const v = await kit.askFor({ title, prompt, options: reasons.map((r) => ({ label: r, value: r })), placeholder: '撤单原因（至少 2 个字）' });
    if (v === null) return null;
    if (v.trim().length < 2) {
      toast({ tone: 'error', title: '撤单原因至少写 2 个字', body: '这一杯没撤' });
      return null;
    }
    return v.trim().slice(0, 200);
  };
  const askBlame = async (title: string, prompt: string) => {
    const b = await kit.askFor({ title, prompt, options: VOID_BLAMES.map((x) => ({ label: VOID_BLAME_LABELS[x], value: x })) });
    return b && (VOID_BLAMES as readonly string[]).includes(b) ? (b as VoidBlame) : null;
  };

  /** 撤一杯：按状态问（第 4 条 A），问完提交 */
  const start = async (v: VoidReq) => {
    if (o.busy()) return toast({ tone: 'info', title: '上一笔正在提交', body: '等它回来再按' });
    const blocked = voidBlockedText(v.outlet, voidOutletsOf(can));
    if (blocked) return toast({ tone: 'error', title: `「${v.name}」你的岗位撤不了`, body: `${blocked}：请有这个出品口退菜权限的同事或店长来撤` });
    const kind = voidKind(v.status);
    if (!kind) return toast({ tone: 'info', title: `「${v.name}」已经撤了` });
    const title = `撤 ${v.label} · ${v.name}${v.quantity > 1 ? ` ×${v.quantity}` : ''}`;
    if (kind === 'direct') {
      const reason = await askReason(title, '还没开始做，撤掉不收这一杯的钱；按数字键选一句原因，或自己敲（柚子的退菜要写原因）');
      if (reason) await send({ ...v, reason, how: '没开始做直接撤' });
      return;
    }
    const blame = await askBlame(title, `${CUP_STATE_LABELS[v.status]}：是谁的原因？（记进退菜记录和台账）`);
    if (!blame) return;
    const reason = await askReason(`${title} · ${VOID_BLAME_LABELS[blame]}`, '写原因：按数字键选一句，或自己敲（至少 2 个字）');
    if (!reason) return;
    if (kind === 'blame') return send({ ...v, blame, reason, how: '制作中撤，选了责任方' });
    const manager = can('frontdesk.correct');
    const rules = o.rules();
    // 柚子的当场授权只给超过小额上限的菜发；没超过的不是经理也照柚子现在的规矩直接撤（按状态要授权暂未开放）
    const small = !manager && !!rules && isSmallDishVoid(rules, { source: 'dining', amount: v.amount });
    const done = v.status === 'done' ? '已经做好了' : '客人已经取走了';
    const gate = await kit.askFor({
      title: `${title} · ${formatYuan(v.amount)}`,
      prompt: small
        ? `${done}。没超过小额退菜上限 ${formatYuan(rules!.voidFreeCents)}，柚子现在直接退、不用授权（做好的、已取的一律要经理授权${SOON}）`
        : `${done}，要经理授权；经理不在场可以提交审批`,
      options: [
        small
          ? { label: '小额直接撤', sub: `${formatYuan(v.amount)} 没超过 ${formatYuan(rules!.voidFreeCents)}`, value: 'small' }
          : { label: '经理在场授权', sub: manager ? '你就是经理，直接撤' : '经理输自己的账号密码', value: 'grant' },
        { label: '提交审批', sub: SOON, value: 'approve' },
      ],
    });
    if (gate === null) return;
    if (gate === 'approve') return toast({ tone: 'info', title: `提交撤单审批${SOON}`, body: '现在请经理在场授权；经理不在就先别撤，记下取餐号和原因，等经理来' });
    if (gate === 'small') return send({ ...v, blame, reason, how: `小额直接撤（没超过 ${formatYuan(rules!.voidFreeCents)}）` });
    const p: Pending = { ...v, blame, reason, how: '经理授权' };
    if (manager) return send({ ...p, how: '经理撤的' });
    setAuth(p);
  };

  /** 提交退菜。VOID_NEEDS_GRANT（超过小额、又不是自己刚点的）照柚子请经理当场授权 */
  const send = async (p: Pending, grantId?: string) => {
    const url = p.who.kind === 'table' ? `/api/dining/tables/lines/${p.billLineId}/void` : `/api/frontdesk/lines/${p.billLineId}/void`;
    const what = `${p.label} ${p.name}${p.quantity > 1 ? ` ×${p.quantity}` : ''}`;
    o.setBusy(true);
    try {
      await api.post(url, { reason: p.reason, ...(p.blame ? { blame: p.blame } : {}), ...(p.withAddons ? { withAddons: true } : {}), ...(grantId ? { grantId } : {}) });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (e instanceof ApiError && e.code === 'VOID_NEEDS_GRANT') {
        o.setBusy(false);
        toast({ tone: 'info', title: '要经理当场授权', body: e.message });
        return setAuth({ ...p, how: '经理授权' });
      }
      if (!(e instanceof ApiError && e.code === 'ALREADY_VOIDED')) {
        o.setBusy(false);
        if (isRejected(e)) {
          say({ tone: 'err', title: `没撤「${what}」`, sub: e.message });
          toast({ tone: 'error', title: `没撤「${what}」`, body: e.message });
          void qc.invalidateQueries({ queryKey: kitchenKey });
          return;
        }
        let state = '现在什么样也没取到，制作屏每 5 秒自己刷新，看屏上这一杯还在不在';
        try {
          const b = await api.get<KitchenBoard>('/api/kitchen');
          qc.setQueryData(kitchenKey, b);
          const k = p.kitchenId ? b.items.find((x) => x.id === p.kitchenId) : null;
          if (k) state = k.status === 'cancelled' ? '刚重新取了一次，已经撤了（不用再撤）' : `刚重新取了一次，还是「${CUP_STATE_LABELS[k.status]}」，要撤再按一次`;
        } catch {
          // 取不到就照上面那句
        }
        say({ tone: 'wait', title: `撤「${what}」：撤了没有不确定`, sub: `${errorMessage(e)}；${state}` });
        return;
      }
    }
    // 撤掉以后先把制作屏的单取回来再放开按键：只发「重新取」不等它回来，紧接着按空格「已取」会照旧的单对已撤的那杯发请求
    // （服务端拒绝「这道菜已经退了，请刷新」；主线 8.3.19 修 CI 里吧台主流程用例的竞态）
    try {
      qc.setQueryData(kitchenKey, await api.get<KitchenBoard>('/api/kitchen'));
    } catch {
      // 取不到就照旧等屏 5 秒自己刷新
    }
    o.setBusy(false);
    void qc.invalidateQueries({ queryKey: ['dining'] });
    void qc.invalidateQueries({ queryKey: ['frontdesk'] });
    const tail = p.who.kind === 'guest' && p.outlet === 'water' && o.rules()?.firstCupFree ? '；要是这一杯是首杯赠的，这位客人同一小分类的下一杯算首杯' : '';
    say({
      tone: 'ok',
      title: `已撤 ${what} · ${whoText(p.who)}`,
      sub: `${p.who.kind === 'guest' ? '手牌上' : '桌台账单上'}不再收这${p.quantity > 1 ? '几' : '一'}杯的钱（${[p.how, p.blame ? VOID_BLAME_LABELS[p.blame] : '', p.reason].filter(Boolean).join(' · ')}）${tail}`,
    });
    o.afterVoid?.();
  };

  return { start, send, auth, setAuth };
}
