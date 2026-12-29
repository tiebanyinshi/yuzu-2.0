// 按摩礼遇（店主 2026-12-12 至 12-13，AY15，docs/CASHIER_GIFTS.md）：会员按摩每满 ¥1600、非会员每满 ¥1800 减对应时长的裸票一张。
// 裸票跟门票价走（店主 2026-12-13）：12 / 24 小时裸票各选一张门票（按门票编码存），减多少 = 那张票此刻的价；没选的自动取在用的不含餐票里最便宜的。
// 存在前台规则里（frontdesk_rules.massageGift），只改这一项（服务端在规则锁里合并、核对选的门票）。改了以后下一笔结账起按新的算。
import { useEffect, useState } from 'react';
import type { FrontdeskRules } from '@shared/frontdesk';
import { MAX_MASSAGE_GIFT_EVERY, massageGiftBareOf, massageGiftBareOptions, type MassageGiftRules } from '@shared/cashier-gifts';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { api } from '../../lib/api';
import { Button, Field, MoneyInput, Notice, Segmented, Select } from '../../components/ui';
import { LoadFailed } from '../../components/LoadFailed';
import { useTicketTypes } from '../frontdesk/queries';
import { useSaving } from './useSaving';

const EVERY = [
  { key: 'memberEvery', label: '会员每满', hint: '结账时这张手牌挂了会员' },
  { key: 'guestEvery', label: '非会员每满', hint: '结账时这张手牌没挂会员' },
] as const;
type EveryKey = (typeof EVERY)[number]['key'];

const BARE = [
  { hours: 12, key: 'bare12hCode', label: '12 小时裸票', hint: '12 小时档每张最多减这张票的价（夜间票、6 小时票也按它）' },
  { hours: 24, key: 'bare24hCode', label: '24 小时裸票', hint: '24 小时档每张最多减这张票的价' },
] as const;
type BareKey = (typeof BARE)[number]['key'];

export function MassageGiftCard({ rules, onSaved }: { rules: FrontdeskRules | undefined; onSaved: () => void }) {
  const tickets = useTicketTypes();
  const [enabled, setEnabled] = useState<'on' | 'off'>('on');
  const [text, setText] = useState<Record<EveryKey, string>>({ memberEvery: '', guestEvery: '' });
  const [codes, setCodes] = useState<Record<BareKey, string>>({ bare12hCode: '', bare24hCode: '' });
  const { busy, error, run } = useSaving();
  const g = rules?.massageGift;
  useEffect(() => {
    if (!g) return;
    setEnabled(g.enabled ? 'on' : 'off');
    setText({ memberEvery: centsToInput(g.memberEvery), guestEvery: centsToInput(g.guestEvery) });
    setCodes({ bare12hCode: g.bare12hCode ?? '', bare24hCode: g.bare24hCode ?? '' });
  }, [g]);

  const values = Object.fromEntries(EVERY.map((f) => [f.key, parseYuan(text[f.key])])) as Record<EveryKey, number | null>;
  const bad = EVERY.find((f) => {
    const v = values[f.key];
    return v === null || v < 100 || v > MAX_MASSAGE_GIFT_EVERY;
  });
  const problem = bad ? `${bad.label}填 ¥1–¥${(MAX_MASSAGE_GIFT_EVERY / 100).toLocaleString('en-US')} 之间的金额` : null;
  const draft: Pick<MassageGiftRules, 'bare12hCode' | 'bare24hCode'> = { bare12hCode: codes.bare12hCode || null, bare24hCode: codes.bare24hCode || null };
  const list = tickets.data ?? [];

  const save = () =>
    run(async () => {
      await api.put('/api/frontdesk/rules', { massageGift: { enabled: enabled === 'on', ...values, ...draft } });
      onSaved();
    });

  const dirty = g && ((enabled === 'on') !== g.enabled || EVERY.some((f) => values[f.key] !== g[f.key]) || BARE.some((f) => draft[f.key] !== (g[f.key] ?? null)));
  return (
    <details className="rounded-lg border border-line bg-card px-5 open:pb-5" data-testid="massage-gift-rules">
      <summary className="cursor-pointer py-4 font-semibold text-ink">
        按摩礼遇 <span className="text-[13px] text-ink-3">{g && (g.enabled ? '已开启' : '已关闭')}</span>
        <span className="ml-2 text-[13px] text-clay">{busy ? '保存中' : error || tickets.isError || (g && problem) ? '请核对设置' : dirty ? '未保存' : ''}</span>
      </summary>
      <p className="mt-1 text-[12.5px] text-ink-3">
        结账时每张手牌的按摩（价目表「按摩及助浴」，按打完折的金额；次卡、券、团队套餐抵的不算）每满一档，减一张对应时长的裸票：先减自己的，多的减同一张结账单里同行的，抵不完的作废。含餐票只减裸票那部分，餐费照收；免票、团队套餐里的票、已经打过折的票不减。
      </p>
      <div className="mt-3">
        <Segmented
          ariaLabel="按摩礼遇"
          value={enabled}
          onChange={setEnabled}
          options={[
            { value: 'on', label: '送礼遇' },
            { value: 'off', label: '不送' },
          ]}
        />
      </div>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        {EVERY.map((f) => (
          <Field key={f.key} label={`${f.label}（元）`} hint={f.hint}>
            <MoneyInput
              value={text[f.key]}
              onChange={(e) => setText((t) => ({ ...t, [f.key]: e.target.value }))}
              invalid={values[f.key] === null}
              disabled={enabled === 'off'}
              aria-label={f.label}
              data-testid={`massage-gift-${f.key}`}
            />
          </Field>
        ))}
        {BARE.map((f) => {
          const now = massageGiftBareOf(draft, list, f.hours);
          const options = massageGiftBareOptions(list, f.hours);
          const auto = massageGiftBareOf({ bare12hCode: null, bare24hCode: null }, list, f.hours);
          return (
            <Field
              key={f.key}
              label={f.label}
              hint={
                tickets.isLoading
                  ? '正在读门票…'
                  : now.ticket
                    ? `现在每张最多减 ${formatYuan(now.price)}（「${now.ticket.name}」此刻的价，门票改价自动跟着变）`
                    : `没有能当 ${f.hours} 小时裸票的门票（在用、不含餐、不是夜间票），这一档减不了`
              }
            >
              <Select
                value={codes[f.key]}
                onChange={(e) => setCodes((c) => ({ ...c, [f.key]: e.target.value }))}
                disabled={enabled === 'off' || tickets.isLoading}
                aria-label={f.label}
                data-testid={`massage-gift-${f.key}`}
              >
                <option value="">自动{auto.ticket ? `（现在是「${auto.ticket.name}」${formatYuan(auto.price)}）` : ''}</option>
                {options.map((t) => (
                  <option key={t.id} value={t.itemCode ?? ''} disabled={!t.itemCode}>
                    {t.name} · {t.itemCode ?? '还没有编码'} · {formatYuan(f.hours === 12 ? t.price12h : t.price24h)}
                  </option>
                ))}
                {now.stale && <option value={codes[f.key]}>{codes[f.key]}（已停用或不再是不含餐票）</option>}
              </Select>
              {now.stale && <p className="mt-1 text-[12.5px] text-clay">选的门票 {codes[f.key]} 已停用或不再是不含餐票，现在按自动取的减；请重新选一张</p>}
            </Field>
          );
        })}
      </div>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <Button variant="primary" disabled={!rules || !!problem} loading={busy} onClick={save} data-testid="massage-gift-save">
          保存按摩礼遇
        </Button>
        {problem && <span className="text-[13px] text-clay">{problem}</span>}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {tickets.isError && !tickets.data && (
        <LoadFailed title="门票读不出来" onRetry={() => void tickets.refetch()} retrying={tickets.isFetching} className="mt-3" testId="massage-gift-tickets-failed">
          裸票的下拉要读门票；读回来以前先别改裸票
        </LoadFailed>
      )}
    </details>
  );
}
