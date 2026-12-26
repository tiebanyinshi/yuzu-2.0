// 价格总览的「试算房费」（店主 2026-12-15 第 3 批 3a，docs/ROOM_BILLING_1215.md 第 4.5 节）：选一个定了价的房型、填从开始计费用了多久
// （只卖套餐选一档，客房选过夜或钟点），照新房费计价的算法（@shared/room-fee-calc，以后结账同一份）算收多少、怎么算的。
// 只算不记；结账暂时照旧，门店打开「新房费计价」以后才按这里收。
import { useState } from 'react';
import type { RoomCategory } from '@shared/room-center';
import { feeChoicesOf, feeQuoteText } from '@shared/room-fee-calc';
import { feeYuan, type RoomFeePlanView } from '@shared/room-fees';
import { Dialog } from '../../components/Overlay';
import { Button, Field, Input, Notice, Select } from '../../components/ui';
import { tryFee } from './roomFeePlanDraft';
import { optionList } from './formParts';

export function FeeTryDialog({ categories, plans, onClose }: { categories: RoomCategory[]; plans: Map<number, RoomFeePlanView>; onClose: () => void }) {
  const priced = categories.filter((c) => plans.has(c.id));
  const [id, setId] = useState<number | null>(priced[0]?.id ?? null);
  const [hours, setHours] = useState('3');
  const [minutes, setMinutes] = useState('15');
  const [choiceValue, setChoiceValue] = useState('');
  const category = priced.find((c) => c.id === id) ?? null;
  const plan = category ? plans.get(category.id)! : null;
  const options = plan ? feeChoicesOf(plan) : [];
  const value = options.some((o) => o.value === choiceValue) ? choiceValue : (options[0]?.value ?? '');
  const quote = category && plan ? tryFee(category, plan, hours, minutes, value) : null;
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-xl"
      title="试算房费"
      description="照新房费计价的算法算：每个整点后几分钟内不加收、起开、满额转套餐、只卖套餐超时升档、客房钟点超时转过夜。只算不记，结账暂时照旧。"
      footer={
        <Button variant="primary" onClick={onClose} data-testid="fee-try-close">
          关闭
        </Button>
      }
    >
      <div className="space-y-4" data-testid="fee-try-dialog">
        {priced.length === 0 ? (
          <Notice tone="info">还没有定了价的房型：先在价格总览里「改收费」。</Notice>
        ) : (
          <>
            <Field label="房型" htmlFor="fee-try-category">
              <Select id="fee-try-category" value={id ?? ''} onChange={(e) => setId(Number(e.target.value))} data-testid="fee-try-category">
                {optionList(priced, (c) => [c.id, c.name])}
              </Select>
            </Field>
            <div className="grid gap-4 sm:grid-cols-3">
              <Field label="用了几小时" htmlFor="fee-try-hours">
                <Input id="fee-try-hours" inputMode="numeric" value={hours} onChange={(e) => setHours(e.target.value)} data-testid="fee-try-hours" />
              </Field>
              <Field label="几分" htmlFor="fee-try-minutes">
                <Input id="fee-try-minutes" inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} data-testid="fee-try-minutes" />
              </Field>
              {options.length > 0 && (
                <Field label={plan?.mode === 'hotel' ? '过夜还是钟点' : '开房选的档'} htmlFor="fee-try-choice">
                  <Select id="fee-try-choice" value={value} onChange={(e) => setChoiceValue(e.target.value)} data-testid="fee-try-choice">
                    {optionList(options, (o) => [o.value, o.label])}
                  </Select>
                </Field>
              )}
            </div>
            {typeof quote === 'string' ? (
              <p className="text-[13px] font-semibold text-clay" data-testid="fee-try-problem">
                {quote}
              </p>
            ) : (
              quote && (
                <div className="rounded-xl bg-paper-2 px-4 py-3" aria-live="polite">
                  <p className="text-[22px] font-semibold tabular-nums text-ink" data-testid="fee-try-amount">
                    {feeYuan(quote.amount)}
                  </p>
                  <p className="text-[14px] text-ink-2" data-testid="fee-try-text">
                    {feeQuoteText(quote)}
                  </p>
                </div>
              )
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
