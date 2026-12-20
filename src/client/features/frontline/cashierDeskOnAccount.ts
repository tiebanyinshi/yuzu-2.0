/**
 * 挂账在结账区就地问（店主 2026-12-17，SY 第二批，docs/CASHIER_REVAMP.md 第 21.6 节）：选了挂账按回车，结账区里先问挂到哪个协议单位
 * （数字键选，或敲单位编号回车），再问签单人，问完才记下这一笔、收齐了照旧先出核对清单。原来先记一笔空的挂账、展开中栏去选单位、填签单人。
 * 协议单位一个都没有、或要当场新建的，照旧记一笔、展开中栏（那里有「新建协议单位」，CX75）。额度服务端在锁里核对（checkout-payments.ts），
 * 这里用刚取回的数先说一句，免得结清时整笔被拒。
 */
import { useQuery } from '@tanstack/react-query';
import type { RefObject } from 'react';
import type { ArAccountOption } from '@shared/ar';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { useCan } from '../../lib/session';
import type { usePayRows } from '../frontdesk/payments';
import type { Ask, PayNote } from './cashierDeskModel';
import { STALE_NOTE, usePayScope } from './cashierDeskPayNote';

/** 与收款明细（payments.tsx）同一份协议单位：同一个 queryKey、同一个接口 */
const AR_ACCOUNTS_KEY = ['frontdesk', 'ar-accounts'] as const;
const NEW = 'new';
type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;

/** 这个协议单位还能挂多少；不限额是 null */
export function creditLeft(a: ArAccountOption): number | null {
  return a.creditLimitCents === null ? null : Math.max(0, a.creditLimitCents - a.outstandingCents);
}

/** 敲的字对上哪个协议单位：编号一样（不分大小写）优先；不然名称里含这几个字、只对上一个的 */
export function matchAccount(list: readonly ArAccountOption[], text: string): ArAccountOption | null {
  const t = text.trim().toUpperCase();
  if (!t) return null;
  const byCode = list.find((a) => a.code.toUpperCase() === t);
  if (byCode) return byCode;
  const byName = list.filter((a) => a.name.toUpperCase().includes(t));
  return byName.length === 1 ? byName[0]! : null;
}

/** 挂到哪个协议单位那一句：能新建的，「新建协议单位」排在第 9 个以内，数字键按得到 */
export function accountAsk(list: readonly ArAccountOption[], amount: number, canNew: boolean): Omit<Ask, 'resolve'> {
  const opts = list.map((a) => {
    const left = creditLeft(a);
    return { label: `${a.code} · ${a.name}`, sub: left === null ? `不限额 · 没结清 ${formatYuan(a.outstandingCents)}` : `还能挂 ${formatYuan(left)}`, value: String(a.id) };
  });
  const make = { label: '新建协议单位', sub: '在中间收款明细里新建，建好自动选上', value: NEW };
  return {
    title: `挂账 ${formatYuan(amount)}`,
    prompt: '挂到哪个协议单位',
    options: canNew ? [...opts.slice(0, 8), make, ...opts.slice(8)] : opts,
    placeholder: '数字键选，或敲单位编号回车',
    swipe: 'off', // 敲的是单位编号：敲得快的一长串别当成刷卡吞掉（同团购券码、POS 参考号那几问）
    live: (t) => {
      const a = matchAccount(list, t);
      return !t.trim() ? '' : a ? `对上：${a.code} · ${a.name}` : `没有编号是「${t.trim()}」的协议单位`;
    },
  };
}

export type OnAccountPick = { kind: 'row'; account: ArAccountOption; signer: string } | { kind: 'new' } | { kind: 'none'; note: PayNote } | { kind: 'stale' };

/**
 * 问完两句：挂到哪个协议单位、签单人；没选、没写、超额度都不记，写明为什么。
 * alive：问完一句先对一下还是不是这一次收款（usePayScope），不是了就不再问、不记（stale）
 */
export async function askOnAccount(o: { list: readonly ArAccountOption[] | undefined; canNew: boolean; amount: number; askFor: AskFor; alive?: () => boolean }): Promise<OnAccountPick> {
  const gone = () => !!o.alive && !o.alive();
  if (!o.list) return { kind: 'none', note: { tone: 'error', title: '协议单位没取到', body: '看一下网络，稍等再按回车' } };
  if (!o.list.length) return o.canNew ? { kind: 'new' } : { kind: 'none', note: { tone: 'error', title: '还没有协议单位', body: '请财务在 ERP「应收与挂账 → 协议单位」新增后再挂' } };
  const r = await o.askFor(accountAsk(o.list, o.amount, o.canNew));
  if (gone()) return { kind: 'stale' };
  if (r === null) return { kind: 'none', note: { tone: 'info', title: '没选协议单位，这一笔没挂' } };
  if (r === NEW) return { kind: 'new' };
  const account = o.list.find((a) => String(a.id) === r) ?? matchAccount(o.list, r);
  if (!account) return { kind: 'none', note: { tone: 'error', title: `没有编号是「${r}」的协议单位`, body: '按数字键选，或敲单位编号' } };
  const left = creditLeft(account);
  if (left !== null && o.amount > left)
    return { kind: 'none', note: { tone: 'error', title: `${account.name} 还能挂 ${formatYuan(left)}，这一笔 ${formatYuan(o.amount)} 超了`, body: '少挂一点（敲这一笔的金额），剩下的换别的方式收' } };
  const signer = await o.askFor({ title: `挂到 ${account.name}`, prompt: `挂 ${formatYuan(o.amount)}：写签单人（必填）`, placeholder: '签单人姓名，回车记下', fallback: '', swipe: 'off' }); // 空着回车也有答复：写明没挂
  if (gone()) return { kind: 'stale' };
  if (!signer?.trim()) return { kind: 'none', note: { tone: 'info', title: '没写签单人，这一笔没挂', body: '挂账要写签单人' } };
  return { kind: 'row', account, signer: signer.trim().slice(0, 20) };
}

/** 收银台收款里选了挂账按回车（CashierDeskPage 的 payGo）：问完记下这一笔；返回的函数照这一笔的金额、还差多少、按钮叫法 */
export function useOnAccountPay(o: {
  paying: boolean;
  askFor: AskFor;
  pay: Pick<ReturnType<typeof usePayRows>, 'rows' | 'addPreset'>;
  note: (n: PayNote) => void;
  setPayText: (t: string) => void;
  setShowRows: (x: boolean) => void;
  autoSubmit: RefObject<boolean>;
  teamKey: string;
}) {
  const can = useCan();
  const scope = usePayScope(o.paying, o.teamKey);
  const accounts = useQuery({
    queryKey: AR_ACCOUNTS_KEY,
    queryFn: () => api.get<ArAccountOption[]>('/api/ar-accounts/options'),
    enabled: o.paying && can('frontdesk.onAccount'),
    staleTime: 60_000,
  });
  return async (amount: number, remain: number, label: string) => {
    // 一张结账单只能挂一笔（payments.tsx 的校验同一句）
    if (o.pay.rows.some((r) => r.method === 'on_account')) return o.note({ tone: 'error', title: '这一单已经挂了一笔账', body: '一张结账单只能挂一笔：要改金额到中间收款明细里改' });
    const alive = scope(); // 等协议单位、问两句的时候退出了收款或换了一组：不再问、不记到别的单上（Codex #790 P1）
    const list = (await accounts.refetch()).data ?? accounts.data; // 额度按刚取回的算
    if (!alive()) return;
    const r = await askOnAccount({ list, canNew: can('ar.manage'), amount, askFor: o.askFor, alive });
    if (r.kind === 'stale' || !alive()) return o.note(STALE_NOTE);
    if (r.kind === 'none') return o.note(r.note);
    o.setPayText('');
    if (r.kind === 'new') {
      o.pay.addPreset('on_account', amount, { via: label, orig: amount });
      o.setShowRows(true);
      o.autoSubmit.current = false;
      return o.note({ tone: 'info', title: `记了一笔挂账 ${formatYuan(amount)}`, body: '在中间收款明细里新建协议单位、填签单人，填好回车结清' });
    }
    o.pay.addPreset('on_account', amount, { accountId: r.account.id, signer: r.signer, via: `${label} · ${r.account.name}`, orig: amount });
    o.autoSubmit.current = amount >= remain; // 收齐了照旧先出核对清单（CX41）
  };
}
