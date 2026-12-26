// 后台「门店基本规则」里的退款设置（docs/WALLET_LOTS.md 第 5 节，CZT5、CZT6、CZT9、CZT18）：只有店主能改，整份保存、留记录。
// 只管按每笔充值退的新规则；没启用以前可以先设好。
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { LOT_REFUND_REASON_KIND_LABELS, MAX_LOT_REFUND_REASONS, type LotRefundPolicy, type LotRefundReasonKind } from '@shared/lot-refunds';
import { PAYMENT_METHOD_LABELS, PAYMENT_METHODS } from '@shared/labels';
import { centsToInput, parseYuan } from '@shared/money';
import { api, errorMessage } from '../../lib/api';
import { qk, useSettings } from '../../lib/queries';
import { useSession } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Button, Card, Field, Input, MoneyInput, Notice, PendingBadge, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';

const KINDS: LotRefundReasonKind[] = ['customer', 'store'];
/** 天数：空 = null */
const days = (text: string) => (text.trim() === '' ? null : Number(text));
const dayText = (n: number | null | undefined) => (n === null || n === undefined ? '' : String(n));

export function LotRefundPolicyCard() {
  const settings = useSettings();
  const isOwner = useSession().staff.role === 'owner';
  const qc = useQueryClient();
  const toast = useToast();
  const [draft, setDraft] = useState<LotRefundPolicy | null>(null);
  const [limitText, setLimitText] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!settings.data) return <Skeleton className="h-64" />;
  const saved = settings.data.walletRefundPolicy;
  const p = draft ?? saved;
  const set = (patch: Partial<LotRefundPolicy>) => setDraft({ ...p, ...patch });
  const locked = !isOwner || saving;
  const names = p.reasons.map((r) => r.name.trim());
  const problem = names.some((n) => n.length < 2) ? '退款原因至少 2 个字' : new Set(names).size !== names.length ? '退款原因不能重复' : null;

  const parsedLimit = limitText === null ? p.approvalLimit : parseYuan(limitText);
  const limitError = parsedLimit === null ? '请填金额，0 就是每一笔都要审批' : null;
  const daysError = p.approvalDays < 1 || p.approvalDays > 366 ? '填 1 到 366 天' : null;
  const changeLimit = (text: string) => {
    setLimitText(text);
    const v = parseYuan(text);
    set(v === null ? {} : { approvalLimit: v });
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      await api.put('/api/settings', { walletRefundPolicy: { ...p, reasons: p.reasons.map((r) => ({ ...r, name: r.name.trim() })) } });
      await qc.invalidateQueries({ queryKey: qk.settings });
      setDraft(null);
      setLimitText(null);
      toast({ tone: 'success', title: '退款设置已保存', body: '只影响之后的退款；已经提交审批的照提交时的设置算。' });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setSaving(false);
    }
  };
  const choice = <T extends string>(label: string, value: T, options: { value: T; label: string }[], onChange: (v: T) => void) => (
    <Field key={label} label={label}>
      <Segmented ariaLabel={label} value={value} onChange={(v) => !locked && onChange(v as T)} options={options} />
    </Field>
  );

  return (
    <Card className="p-5" data-testid="lot-refund-policy-card">
      <SectionTitle aside={<PendingBadge title="CZT18：退款设置的默认值待店主确认" />}>退款设置（按每笔充值退）</SectionTitle>
      <p className="mt-1 text-[12.5px] text-ink-3">新的退款规则启用以后按这里算；没启用以前可以先设好。{isOwner ? '' : '只有店主能改。'}</p>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        {KINDS.map((k) =>
          choice(
            `${LOT_REFUND_REASON_KIND_LABELS[k]}：花掉的赠金`,
            p.bonusUsed[k],
            [
              { value: 'deduct', label: '从退款里扣' },
              { value: 'ignore', label: '不扣' },
            ],
            (v) => set({ bonusUsed: { ...p.bonusUsed, [k]: v } }),
          ),
        )}
        {KINDS.map((k) =>
          choice(
            `${LOT_REFUND_REASON_KIND_LABELS[k]}：没用完的赠金`,
            p.bonusLeft[k],
            [
              { value: 'void', label: '作废' },
              { value: 'keep', label: '保留' },
            ],
            (v) => set({ bonusLeft: { ...p.bonusLeft, [k]: v } }),
          ),
        )}
        {choice(
          '随充值送的、没用的券',
          p.coupons,
          [
            { value: 'void', label: '作废' },
            { value: 'keep', label: '保留' },
          ],
          (v) => set({ coupons: v }),
        )}
        {choice(
          '开过发票、还没红冲',
          p.invoice,
          [
            { value: 'hold', label: '先暂缓' },
            { value: 'warn', label: '只提醒' },
          ],
          (v) => set({ invoice: v }),
        )}
        <Field label="充值后多少天内退的，扣回已享受的折扣" htmlFor="refund-clawback" hint="只对客人原因；留空就是不扣。法务确认以后再开">
          <Input
            id="refund-clawback"
            inputMode="numeric"
            className="num"
            maxLength={4}
            placeholder="不扣"
            disabled={locked}
            value={dayText(p.clawbackDays)}
            onChange={(e) => set({ clawbackDays: days(e.target.value.replace(/\D/g, '')) })}
          />
        </Field>
      </div>

      <p className="mt-5 text-[13px] font-bold text-ink-2">退多少要走审批</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">同一位会员这些天里退的加起来（含这一次）超过界限，要财务核对、店主批准。界限填 0 就是每一笔都要审批。</p>
      <div className="mt-2 grid gap-4 md:grid-cols-2">
        <Field label="金额界限" htmlFor="refund-limit" error={limitError}>
          <MoneyInput id="refund-limit" disabled={locked} value={limitText ?? centsToInput(p.approvalLimit)} onChange={(e) => changeLimit(e.target.value)} data-testid="refund-approval-limit" />
        </Field>
        <Field label="累计多少天" htmlFor="refund-days" error={daysError} hint="含当天，按营业日算">
          <Input
            id="refund-days"
            inputMode="numeric"
            className="num"
            maxLength={3}
            disabled={locked}
            value={p.approvalDays === 0 ? '' : String(p.approvalDays)}
            onChange={(e) => set({ approvalDays: Number(e.target.value.replace(/\D/g, '')) })}
            data-testid="refund-approval-days"
          />
        </Field>
      </div>

      <p className="mt-5 text-[13px] font-bold text-ink-2">付了多少天以内能原路退</p>
      <p className="mt-0.5 text-[12.5px] text-ink-3">留空就是不限；超过的不能原路退，要走审批、由公司转账。</p>
      <div className="mt-2 grid grid-cols-2 gap-3 md:grid-cols-5">
        {PAYMENT_METHODS.map((m) => (
          <Field key={m} label={PAYMENT_METHOD_LABELS[m]} htmlFor={`refund-route-${m}`}>
            <Input
              id={`refund-route-${m}`}
              inputMode="numeric"
              className="num"
              maxLength={4}
              placeholder="不限"
              disabled={locked}
              value={dayText(p.routeDays[m])}
              onChange={(e) => set({ routeDays: { ...p.routeDays, [m]: days(e.target.value.replace(/\D/g, '')) } })}
            />
          </Field>
        ))}
      </div>

      <div className="mt-5 flex items-center justify-between">
        <p className="text-[13px] font-bold text-ink-2">退款原因</p>
        <Button
          size="sm"
          variant="secondary"
          icon={<Plus className="size-4" />}
          disabled={locked || p.reasons.length >= MAX_LOT_REFUND_REASONS}
          onClick={() => set({ reasons: [...p.reasons, { name: '', kind: 'customer' }] })}
        >
          加一个原因
        </Button>
      </div>
      <ul className="mt-2 space-y-2">
        {p.reasons.map((r, i) => (
          <li key={i} className="flex items-center gap-2">
            <Input
              aria-label={`退款原因 ${i + 1}`}
              value={r.name}
              maxLength={20}
              disabled={locked}
              onChange={(e) => set({ reasons: p.reasons.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)) })}
            />
            <Select
              aria-label={`${r.name || '这个原因'}归谁`}
              fullWidth={false}
              value={r.kind}
              disabled={locked}
              onChange={(e) => set({ reasons: p.reasons.map((x, j) => (j === i ? { ...x, kind: e.target.value as LotRefundReasonKind } : x)) })}
            >
              {KINDS.map((k) => (
                <option key={k} value={k}>
                  {LOT_REFUND_REASON_KIND_LABELS[k]}
                </option>
              ))}
            </Select>
            <Button
              size="sm"
              variant="ghost"
              aria-label={`删掉「${r.name}」`}
              icon={<X className="size-4" />}
              disabled={locked || p.reasons.length === 1}
              onClick={() => set({ reasons: p.reasons.filter((_, j) => j !== i) })}
            />
          </li>
        ))}
      </ul>
      {problem && <Notice className="mt-3" tone="error" title={problem} />}
      {error && <Notice className="mt-3" tone="error" title={error} />}
      {isOwner && (
        <div className="mt-4 flex justify-end gap-2">
          {draft && (
            <Button
              variant="ghost"
              disabled={saving}
              onClick={() => {
                setDraft(null);
                setLimitText(null);
              }}
            >
              不改了
            </Button>
          )}
          <Button variant="primary" loading={saving} disabled={!draft || problem !== null || limitError !== null || daysError !== null} onClick={save} data-testid="lot-refund-policy-save">
            保存退款设置
          </Button>
        </div>
      )}
    </Card>
  );
}
