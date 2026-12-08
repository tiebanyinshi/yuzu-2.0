/**
 * 收银台改版第 2 批（CX40、CX44）的两处防误操作，从 CashierDeskPage 拆出来（那一页到了 1500 行的上限）：
 * · 补录条每结完一单自动关；开着时换了一组手牌问一句还补不补（回车 = 退出）。忘了关，后面的客人都按纸质单的旧时间入账
 * · 结账中滴到别组的牌：先问一句再加入本单（误滴了会一起结，串单）
 */
import { useEffect, useRef } from 'react';
import type { CheckoutDetail } from '@shared/checkout';
import type { useToast } from '../../components/Toast';
import type { useBackfill } from '../frontdesk/backfill';
import type { Ask } from './cashierDeskModel';

type AskFor = (a: Omit<Ask, 'resolve'>) => Promise<string | null>;
const OFF = { active: false, slipNo: '', at: '' };

export function useBackfillGuard(o: { backfill: ReturnType<typeof useBackfill>; teamKey: string; result: CheckoutDetail | null; askFor: AskFor; toast: ReturnType<typeof useToast> }) {
  const { backfill, teamKey, result, askFor, toast } = o;
  const seen = useRef('');
  useEffect(() => {
    if (!backfill.state.active) return void (seen.current = '');
    const prev = seen.current;
    if (!teamKey || prev === teamKey) return;
    seen.current = teamKey;
    if (!prev) return;
    const what = backfill.state.mode === 'supplement' ? '补单' : '补录纸质单';
    void askFor({
      title: `还在${what}`,
      prompt: `换了一组手牌，接着按${what}的时间登记？`,
      options: [
        { label: `退出${what}`, sub: '这一组照此刻登记', value: 'exit' },
        { label: `继续${what}`, sub: '先在顶上改单号和实际时间', value: 'keep' },
      ],
    }).then((r) => {
      if (r === 'exit') backfill.setState(OFF);
      else toast({ tone: 'info', title: `${what}还开着`, body: '顶上橙色的条，用完点「退出」' });
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [teamKey, backfill.state.active]);
  useEffect(() => {
    if (!result || !backfill.state.active || backfill.state.mode === 'supplement') return;
    backfill.setState(OFF);
    toast({ tone: 'info', title: '补录条关了', body: '每结完一单自动关；下一张纸质单再按「补录纸质单」打开' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result]);
}

/** 滴到别组的牌：问一句加不加（回车 = 加入本单，Esc = 不加）；codes 是要加进来的几张 */
export async function confirmMerge(askFor: AskFor, codes: readonly string[], body: string): Promise<boolean> {
  const r = await askFor({
    title: `${codes.join('、')} 是别组的手牌`,
    prompt: `${body}。加入这次结账？`,
    options: [
      { label: '加入本单', sub: '左栏标橙色「加入本单」', value: 'add' },
      { label: '不加', value: 'no' },
    ],
  });
  return r === 'add';
}
