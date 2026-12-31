/**
 * 收银台结账流程（店主 2026-12-17，SY1、SY2、SY6、`docs/CASHIER_REVAMP.md` 第 21 节）：收款时要收银员看一眼的那一句写在结账区按钮正上方，
 * 不弹到屏幕顶上；⌥0「更多方式」就地问一句、加一笔。从 CashierDeskPage 拆出来（那个文件不超过 1500 行）。
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react';
import { formatYuan } from '@shared/money';
import { autoFocusField } from '../../lib/keysMode';
import type { OpState } from '../frontdesk/pending';
import type { usePayRows } from '../frontdesk/payments';
import { morePayOptions, type Ask, type PayNote } from './cashierDeskModel';

/**
 * 收款时选着的方式（null = 默认：能用的第一种）、输入框里敲的、按钮上方那一句。换方式、改输入框都清掉那一句；
 * 同一下里先清再写的（会员卡不够时换了方式、再写还差多少）留着后写的那句
 */
export function usePayEntry(paying: boolean) {
  const [payM, setPayMRaw] = useState<number | null>(null);
  const [payText, setPayTextRaw] = useState('');
  const [payNote, setPayNote] = useState<PayNote | null>(null);
  const setPayM = useCallback((x: SetStateAction<number | null>) => {
    setPayMRaw(x);
    setPayNote(null);
  }, []);
  const setPayText = useCallback((x: SetStateAction<string>) => {
    setPayTextRaw(x);
    setPayNote(null);
  }, []);
  useEffect(() => {
    if (!paying) setPayNote(null);
  }, [paying]);
  return { payM, setPayM, payText, setPayText, payNote, setPayNote };
}

/**
 * 按「结清」被拒的原因（front3-4，试营业前排查 2026-12-31）：写在结账区按钮正上方，哪种屏都看得到。原来只写在中栏收款明细的最下面，
 * 1280×720 上被裁在滚动区外，按「结清」像没反应。补录的（时间、纸质单号不对）另写去哪改
 */
const BACKFILL_FIXABLE = new Set(['BACKFILL_ORDER', 'BACKFILL_FUTURE', 'BACKFILL_WINDOW']);
export function settleRefusedNote(state: OpState): PayNote | null {
  if (state.phase !== 'error') return null;
  return { tone: 'error', title: '没结成', body: `${state.message}${BACKFILL_FIXABLE.has(state.code ?? '') ? '。在页面顶上的补录条里改好时间，再按回车' : ''}` };
}

/**
 * 「改好时间，再按回车」：改完光标还停在补录条里，这一下回车就是再结一次（cash4-1，试营业前排查 2026-12-31；原来要先点别处，
 * 照提示按没反应）。没有这句提示的时候，补录条里按回车照旧什么都不收
 */
export const retryFromBackfill = (e: KeyboardEvent, state: OpState) =>
  e.key === 'Enter' && state.phase === 'error' && BACKFILL_FIXABLE.has(state.code ?? '') && !!(e.target as Element | null)?.closest('[data-testid="cashier-backfill"]');

/** 按「结清」的那一下账正在重取（改完补录时间马上按、30 秒一次的核对）：没结，写明再按一次；原来不出声，像没反应 */
export const RECOUNT_NOTE: PayNote = { tone: 'info', title: '刚才账在重新算，还没结', body: '看一眼金额，再按一次回车' };

/**
 * 这一次收款的记号（同一组、同一次 F12）：等过网络、问过一句以后先对一下，退出了收款或换了一组就不再往收款里记
 * （Codex #790 P1：原来接着记到正在收的那一单上，串单；同 CashierDeskPage 加别组手牌时的 teamKeyRef）。
 * 用法：开头 const alive = scope()；每次 await 之后 if (!alive()) return
 */
export function usePayScope(paying: boolean, teamKey: string) {
  const gen = useRef(0);
  useLayoutEffect(() => {
    gen.current += 1;
  }, [paying, teamKey]);
  return () => {
    const at = gen.current;
    return () => gen.current === at;
  };
}

/** 问的时候已经退出收款或换了一单：这一笔不记，写明（写在正在收的那一单的按钮上方） */
export const STALE_NOTE: PayNote = { tone: 'info', title: '刚才那一笔没记', body: '问的时候已经退出收款或换了一单；要记的回到那一单重新选' };

/**
 * ⌥0「更多方式」（SY2）：底部那一排没有的团购券、券抵扣、优惠 / 免单、公司承担、其他。选了加一笔、展开中栏收款明细，
 * 光标落到这一笔上去填券码、原因、授权（原来在中栏那排按钮上，编号和底部那一排对不上）。外出收预付、团员结账不用这几种
 */
export function usePayMore(o: {
  paying: boolean;
  away: boolean;
  leave: boolean;
  due: number | null;
  pay: ReturnType<typeof usePayRows>;
  askFor: (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
  setShowRows: (x: boolean) => void;
  note: (n: PayNote) => void;
  teamKey: string;
}) {
  const ok = o.paying && !o.away && !o.leave;
  const scope = usePayScope(o.paying, o.teamKey);
  const open = async () => {
    if (!ok) return;
    const { pay } = o;
    const alive = scope();
    const opts = morePayOptions({ ready: o.due !== null });
    // SY5：优惠 / 免单、团购券、券只留一个入口，不在这里加；按了那几个命令会先退回账单（cashierDeskPerks.ts）
    const m = await o.askFor({
      title: '更多方式',
      prompt: '选一种加一笔，金额默认还差的，到中间收款明细里写原因、授权。优惠、免单按 F4，团购券按 F11，会员的券和券码在「权益」',
      options: opts.map((x) => ({ value: x.method, label: x.label, sub: x.off ?? x.sub })),
    });
    const picked = opts.find((x) => x.method === m);
    if (!picked) return;
    if (!alive()) return o.note(STALE_NOTE);
    if (picked.off) return o.note({ tone: 'error', title: `「${picked.label}」现在加不了`, body: picked.off });
    pay.addRow(picked.method);
    o.setShowRows(true);
    o.note({ tone: 'info', title: `加了一笔「${picked.label}」`, body: '在中间收款明细里填好这一笔；要授权的收齐了按回车请值班经理授权，不要了在那里删掉' });
    requestAnimationFrame(() => autoFocusField(document.querySelector<HTMLInputElement>('[data-testid="pay-extra"] ul > li:last-child input')));
  };
  /** ⌥0：能用就打开；外出收预付、团员结账只说一句 */
  const onKey = () => {
    if (ok) void open();
    else o.note({ tone: 'info', title: '这一笔只能用底部这几种方式', body: o.away ? '外出收预付不用券、优惠' : '团员结账只收自己付的，不用券、优惠' });
  };
  return { ok, open, onKey };
}

/**
 * 会员卡不够（SY6）：写扣了多少、还差多少、剩下的换成了哪种；能充值的旁边给「去充值」（同中栏会员条）。
 * 外出收预付（AW19）他自己那张付够了、差的是别人的：说清只付自己那张，不叫他去充值
 */
export function walletShortNote(w: { amount: number; short: number; capped: boolean }, nextLabel: string | undefined, recharge: (() => void) | null): PayNote {
  if (w.capped) {
    return {
      tone: 'info',
      title: `会员卡付 ${formatYuan(w.amount)}，还差 ${formatYuan(w.short)}`,
      body: `会员卡只付会员自己那张手牌的；剩下的换一种方式收（已换成「${nextLabel ?? '别的方式'}」，⌥数字 或 ↑↓ 可以再换）`,
    };
  }
  return {
    tone: 'info',
    title: `会员卡先扣 ${formatYuan(w.amount)}，还差 ${formatYuan(w.short)}`,
    body: `剩下的换一种方式收（已换成「${nextLabel ?? '别的方式'}」，⌥数字 或 ↑↓ 可以再换），或者先给会员充值`,
    ...(recharge ? { action: { label: '去充值', run: recharge } } : {}),
  };
}
