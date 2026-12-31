// 收银台按「结清」被拒的原因写在结账区按钮正上方（试营业前排查，2026-12-31，front3-4）：原来只写在中栏收款明细的最下面，
// 1280×720 上被裁在滚动区外，按「结清」像没反应
import { expect, test } from 'vitest';
import { retryFromBackfill, settleRefusedNote } from '../src/client/features/frontline/cashierDeskPayNote';

test('被拒的每一种都写出来；补录时间不对的另写去哪改；没被拒、结果待确认的不写（那几种各有自己的提示）', () => {
  expect(settleRefusedNote({ phase: 'error', message: '应收变了，请重新核对', code: 'PRICE_CHANGED' })).toEqual({ tone: 'error', title: '没结成', body: '应收变了，请重新核对' });
  expect(settleRefusedNote({ phase: 'error', message: '本机存不下待确认记录，这笔没有提交' })?.body).toBe('本机存不下待确认记录，这笔没有提交');
  expect(settleRefusedNote({ phase: 'error', message: '补录的结账时间早于接待（01/01 03:29），请核对纸质单', code: 'BACKFILL_ORDER' })?.body).toBe(
    '补录的结账时间早于接待（01/01 03:29），请核对纸质单。在页面顶上的补录条里改好时间，再按回车',
  );
  // 补录不能用储值：改收款方式，不是改时间
  expect(settleRefusedNote({ phase: 'error', message: '补录的结账不能用会员储值', code: 'BACKFILL_NO_WALLET' })?.body).toBe('补录的结账不能用会员储值');
  expect(settleRefusedNote({ phase: 'idle' })).toBeNull();
  expect(settleRefusedNote({ phase: 'busy' })).toBeNull();
  expect(settleRefusedNote({ phase: 'uncertain', message: '网络中断' })).toBeNull();
  expect(settleRefusedNote({ phase: 'not_found' })).toBeNull();
});

test('「改好时间，再按回车」：光标还停在补录条里，这一下回车就是再结一次；没有这句提示的时候，补录条里按回车不收款（cash4-1）', () => {
  const press = (key: string, inBar: boolean) => ({ key, target: { closest: (sel: string) => (inBar && sel === '[data-testid="cashier-backfill"]' ? {} : null) } }) as unknown as KeyboardEvent;
  const tooEarly = { phase: 'error', message: '补录的结账时间早于接待', code: 'BACKFILL_ORDER' } as const;
  expect(retryFromBackfill(press('Enter', true), tooEarly)).toBe(true);
  expect(retryFromBackfill(press('5', true), tooEarly)).toBe(false); // 改时间敲的数字
  expect(retryFromBackfill(press('Enter', false), tooEarly)).toBe(false); // 别的输入框
  expect(retryFromBackfill(press('Enter', true), { phase: 'idle' })).toBe(false); // 刚打开补录条，还在填
  expect(retryFromBackfill(press('Enter', true), { phase: 'error', message: '应收变了，请重新核对', code: 'PRICE_CHANGED' })).toBe(false);
});
