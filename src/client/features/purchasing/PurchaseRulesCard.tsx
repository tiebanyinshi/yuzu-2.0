// 采购规则（v0.7.29 ERP 采购五项，docs/ERP_PURCHASING.md；8.0.1 采购组整改，docs/PURCHASING_V801.md）：
// 8.0.1 起在「采购 → 采购规则」里改（从 ERP「模块设置」挪过来，CG01），要「维护采购规则」（默认只有店主）；有查看库存的只看。
//   · 采购途径固定三类（网购、自采、供应商，CG08），这里只显示；
//   · 询价门槛与最少报价家数（E5、E6）、补货触发与目标天数（E4）、常用天数（E11，自动识别一次性采购）、下单后几天没到货算超期（从费用报销规则挪过来）；
//   · 每日截单（03，CG03）、需求单转的采购单提交即确认（04，CG04）；
//     急采按金额分级审批（05，CG05）的设置区块店主 2026-12-09 移除（《ERP 供应链模块优化》需求 2，docs/ERP_SUPPLY_1209.md）：
//     页面不再显示、保存时不再提交这一项，服务端存着的分级与审批照旧（没改过的按默认）；
//   · 自购超过多少加一级店主复核（PS5，默认 2000 元）。
// 改动记审计，之后的单据按新规则，已有的不变。

import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { centsToInput, parseYuan } from '@shared/money';
import { DEPT_CONFIRM_RULE_LABELS, DEPT_CONFIRM_RULES, PURCHASE_CHANNELS, REPLENISH_LOOKBACK_DAYS, type DeptConfirmRule, type PurchaseRules } from '@shared/purchasing';
import { api, errorMessage } from '../../lib/api';
import { useCan } from '../../lib/session';
import { useToast } from '../../components/Toast';
import { Button, Card, Field, Input, MoneyInput, Notice, PendingBadge, Select, Skeleton } from '../../components/ui';
import { pk, usePurchaseRules } from './queries';

interface Draft {
  quoteThreshold: string;
  minQuotes: string;
  reorderDays: string;
  targetDays: string;
  regularUseDays: string;
  arrivalOverdueDays: string;
  flowStallDays: string;
  deptConfirm: DeptConfirmRule;
  cutoffEnabled: boolean;
  cutoffTime: string;
  requestPoDirect: boolean;
  /** 8.1.10：提需核库与时限、急采补合同金额与期限 */
  stockCheckEnabled: boolean;
  stockCheckHours: string;
  urgentContractMin: string;
  contractDueDays: string;
  /** 自购店主复核金额（PS5） */
  selfOwnerReview: string;
  priceAlert: string;
  /** 部门资产 E 线（DA6、DA7） */
  stockHoldEnabled: boolean;
  approvalFreeDays: string;
  holdRemindDays: string;
}

const toDraft = (r: PurchaseRules): Draft => ({
  quoteThreshold: centsToInput(r.quoteThresholdCents),
  minQuotes: String(r.minQuotes),
  reorderDays: String(r.reorderDays),
  targetDays: String(r.targetDays),
  regularUseDays: String(r.regularUseDays),
  arrivalOverdueDays: String(r.arrivalOverdueDays),
  flowStallDays: String(r.flowStallDays),
  deptConfirm: r.deptConfirm,
  cutoffEnabled: r.cutoffEnabled,
  cutoffTime: r.cutoffTime,
  requestPoDirect: r.requestPoDirect,
  stockCheckEnabled: r.stockCheckEnabled,
  stockCheckHours: String(r.stockCheckHours),
  urgentContractMin: centsToInput(r.urgentContractMinCents),
  contractDueDays: String(r.contractDueDays),
  selfOwnerReview: centsToInput(r.selfOwnerReviewCents),
  priceAlert: String(r.priceAlertPct),
  stockHoldEnabled: r.stockHoldEnabled,
  approvalFreeDays: String(r.approvalFreeDays),
  holdRemindDays: String(r.holdRemindDays),
});

export function PurchaseRulesCard() {
  const qc = useQueryClient();
  const toast = useToast();
  const can = useCan();
  const editable = can('purchase.rules');
  const rules = usePurchaseRules();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (rules.data && !draft) setDraft(toDraft(rules.data));
  }, [rules.data, draft]);

  if (!draft) return rules.error ? <Notice tone="error" title={errorMessage(rules.error)} /> : <Skeleton className="h-48" />;

  const save = async () => {
    const quoteThresholdCents = draft.quoteThreshold.trim() === '' ? 0 : parseYuan(draft.quoteThreshold);
    const ints = {
      minQuotes: Number(draft.minQuotes),
      reorderDays: Number(draft.reorderDays),
      targetDays: Number(draft.targetDays),
      regularUseDays: Number(draft.regularUseDays),
      arrivalOverdueDays: Number(draft.arrivalOverdueDays),
      flowStallDays: Number(draft.flowStallDays),
      stockCheckHours: Number(draft.stockCheckHours),
      contractDueDays: Number(draft.contractDueDays),
      priceAlertPct: Number(draft.priceAlert),
      approvalFreeDays: Number(draft.approvalFreeDays),
      holdRemindDays: Number(draft.holdRemindDays),
    };
    const urgentContractMinCents = draft.urgentContractMin.trim() === '' ? 0 : parseYuan(draft.urgentContractMin);
    if (quoteThresholdCents === null) return setError('询价门槛的金额格式不正确');
    if (urgentContractMinCents === null) return setError('急采补合同金额的格式不正确');
    const selfOwnerReviewCents = draft.selfOwnerReview.trim() === '' ? 0 : parseYuan(draft.selfOwnerReview);
    if (selfOwnerReviewCents === null) return setError('自购店主复核金额的格式不正确');
    if (Object.values(ints).some((n) => !Number.isInteger(n))) return setError('报价家数与天数要填整数');
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(draft.cutoffTime)) return setError('截单时间要写成 17:00 这样（24 小时制）');
    setBusy(true);
    setError(null);
    try {
      const next = await api.put<PurchaseRules>('/api/inventory/purchase-rules', {
        quoteThresholdCents,
        ...ints,
        cutoffEnabled: draft.cutoffEnabled,
        cutoffTime: draft.cutoffTime,
        requestPoDirect: draft.requestPoDirect,
        deptConfirm: draft.deptConfirm,
        stockCheckEnabled: draft.stockCheckEnabled,
        stockHoldEnabled: draft.stockHoldEnabled,
        urgentContractMinCents,
        selfOwnerReviewCents,
      });
      qc.setQueryData(pk.purchaseRules, next);
      setDraft(toDraft(next));
      toast({ tone: 'success', title: '采购规则已保存' });
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = (label: string, checked: boolean, onChange: (v: boolean) => void, testId: string) => (
    <label className="flex items-center gap-2 text-[13.5px] font-semibold text-ink-2">
      <input type="checkbox" className="size-4 accent-[var(--color-pine)]" checked={checked} disabled={!editable} onChange={(e) => onChange(e.target.checked)} data-testid={testId} />
      {label}
    </label>
  );

  return (
    <Card className="space-y-5 p-5" data-testid="purchase-rules">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[15px] font-bold">采购规则</h2>
        <PendingBadge title="默认做法待店主确认（见 PENDING_DECISIONS「ERP 采购五项」与「采购组整改 CG01–CG11」）" />
        <span className="text-[12.5px] text-ink-3">{editable ? '改了之后新的单据按新规则，已有的不变' : '只能看：改采购规则要「维护采购规则」（默认只有店主）'}</span>
        {editable && (
          <Button variant="primary" size="sm" className="ml-auto" loading={busy} onClick={() => void save()} data-testid="purchase-rules-save">
            保存规则
          </Button>
        )}
      </div>

      <section>
        <p className="mb-1.5 text-[13px] font-semibold text-ink-2">采购途径（固定三类，采购单、报销单、需求单记在哪买的）</p>
        <ul className="flex flex-wrap gap-2" data-testid="pr-channels">
          {PURCHASE_CHANNELS.map((c) => (
            <li key={c.key} className="flex items-center gap-1.5 rounded-full border border-line-strong bg-card px-3 py-1 text-[13px] font-semibold">
              {c.label}
              {c.needsNote && <span className="text-[12px] font-medium text-ink-3">要写在哪买</span>}
            </li>
          ))}
        </ul>
      </section>

      <section className="space-y-3 rounded-lg border border-line p-4">
        <p className="text-[13.5px] font-bold">需求单与审核</p>
        <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
          {toggle('每日截单', draft.cutoffEnabled, (v) => setDraft({ ...draft, cutoffEnabled: v }), 'pr-cutoff')}
          <Field label="截单时间" htmlFor="pr-cutoff-time" hint="截单以后提交的需求单照常提交，当天不能审核通过（第二天起可以）" className="min-w-[220px]">
            <Input
              id="pr-cutoff-time"
              type="time"
              value={draft.cutoffTime}
              disabled={!editable || !draft.cutoffEnabled}
              onChange={(e) => setDraft({ ...draft, cutoffTime: e.target.value })}
              className="h-10 w-36"
              data-testid="pr-cutoff-time"
            />
          </Field>
        </div>
        {toggle('需求单转的采购单提交即确认（部门 → 供应链审核 → 可以采购，不用再等负责人确认）', draft.requestPoDirect, (v) => setDraft({ ...draft, requestPoDirect: v }), 'pr-request-direct')}
      </section>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="采购单合计到多少要先询价比价" htmlFor="pr-quote" hint="默认 1000 元（8.0.17 起，原来 5000）；填 0 不要求。补单、自购、挂了合同的、已确认后的改版不拦">
          <MoneyInput
            id="pr-quote"
            value={draft.quoteThreshold}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, quoteThreshold: e.target.value })}
            className="h-10"
            data-testid="pr-quote"
          />
        </Field>
        <Field
          label="自购合计超过多少加店主复核"
          htmlFor="pr-self-owner"
          hint="自购的采购单都要负责人审批，合计超过这个金额的再加一级店主（PS5）。默认 2000 元，填 0 = 每张自购都加店主；改了只管以后提交的，已在审的按提交时的级数走完。审批中心给采购单配了规则的按规则"
        >
          <MoneyInput
            id="pr-self-owner"
            value={draft.selfOwnerReview}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, selfOwnerReview: e.target.value })}
            className="h-10"
            data-testid="pr-self-owner"
          />
        </Field>
        <Field label="入库价贵多少（%）提醒" htmlFor="pr-price-alert" hint="收货时比上次进价贵到这个数，提醒采购和财务；默认 10，填 0 不提醒">
          <Input
            id="pr-price-alert"
            inputMode="numeric"
            value={draft.priceAlert}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, priceAlert: e.target.value })}
            className="h-10"
            data-testid="pr-price-alert"
          />
        </Field>
        <Field label="定标至少要几家报价" htmlFor="pr-min" hint="默认 2 家；不够的标单一来源、由负责人定标">
          <Input id="pr-min" inputMode="numeric" value={draft.minQuotes} disabled={!editable} onChange={(e) => setDraft({ ...draft, minQuotes: e.target.value })} className="h-10" />
        </Field>
        <Field label="可用天数少于几天建议补货" htmlFor="pr-reorder" hint="物料设了提醒天数的按物料的；默认 7 天">
          <Input id="pr-reorder" inputMode="numeric" value={draft.reorderDays} disabled={!editable} onChange={(e) => setDraft({ ...draft, reorderDays: e.target.value })} className="h-10" />
        </Field>
        <Field label="建议补到能用几天" htmlFor="pr-target" hint="默认 14 天，要比触发天数长">
          <Input id="pr-target" inputMode="numeric" value={draft.targetDays} disabled={!editable} onChange={(e) => setDraft({ ...draft, targetDays: e.target.value })} className="h-10" />
        </Field>
        <Field
          label="领用几天以上才算常用（自动识别）"
          htmlFor="pr-regular"
          hint={`补货方式是「自动识别」、没设提醒、也不是台面日耗品这类消耗品的物料：近 ${REPLENISH_LOOKBACK_DAYS} 天里有领用的天数不到这个数的，看作一次性采购、不提补货（手机这类领一次就完的）。默认 2 天，填 1 = 领过一次就算。单个物料在物料档案里可以直接定成「常备」或「按需采购」`}
        >
          <Input
            id="pr-regular"
            inputMode="numeric"
            value={draft.regularUseDays}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, regularUseDays: e.target.value })}
            className="h-10"
            data-testid="pr-regular"
          />
        </Field>
        <Field label="下单后几天没到货算超期" htmlFor="pr-arrival" hint="采购单没填预计到货日时用（账目自检第 9 条），默认 7 天；8.0.1 从费用报销规则挪过来">
          <Input
            id="pr-arrival"
            inputMode="numeric"
            value={draft.arrivalOverdueDays}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, arrivalOverdueDays: e.target.value })}
            className="h-10"
            data-testid="pr-arrival"
          />
        </Field>
        <Field
          label="哪些需求单要部门主管先确认"
          htmlFor="pr-dept-confirm"
          hint="8.0.17：主管确认以后采购才能审核通过。估价 = 各行参考价 × 数量（没填参考价的行不算）；主管在「信息管理 → 部门档案」里设，没设主管的部门不拦。采购商城下的单不看这一项，有主管就要确认；询价门槛填了 0，选「估价达到询价门槛的」等于都不要"
        >
          <Select
            id="pr-dept-confirm"
            value={draft.deptConfirm}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, deptConfirm: e.target.value as DeptConfirmRule })}
            className="h-10"
            data-testid="pr-dept-confirm"
          >
            {DEPT_CONFIRM_RULES.map((v) => (
              <option key={v} value={v}>
                {DEPT_CONFIRM_RULE_LABELS[v]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          label="流程图里一个环节等了几天标红"
          htmlFor="pr-stall"
          hint="采购 → 流程进度（8.0.17）：待审核、询价、定标、待审批、待下单、待入库等了这么多天就标红；默认 2 天，0 = 不标。到货按预计到货日，另算"
        >
          <Input
            id="pr-stall"
            inputMode="numeric"
            value={draft.flowStallDays}
            disabled={!editable}
            onChange={(e) => setDraft({ ...draft, flowStallDays: e.target.value })}
            className="h-10"
            data-testid="pr-stall"
          />
        </Field>
      </div>

      <section className="space-y-3 border-t border-line pt-4" data-testid="pr-request-route">
        <h3 className="text-[13.5px] font-bold">部门申购：免审批与留货</h3>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="多少天的用量以内不用审批"
            htmlFor="pr-free-days"
            hint="部门现有的、在路上的和这次要的加起来，按近 28 天的用量算。没超过就不用主管确认、不用采购审核；超过的写原因，由总经办批。新东西照旧审批。默认 30 天，填 0 = 都照旧审批；改了只管以后的申购"
          >
            <Input
              id="pr-free-days"
              inputMode="numeric"
              value={draft.approvalFreeDays}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, approvalFreeDays: e.target.value })}
              className="h-10"
              data-testid="pr-free-days"
            />
          </Field>
          <Field label="备好几天没来领就提醒" htmlFor="pr-remind-days" hint="提醒一次以后，库管可以把留的货放给别的部门。默认 3 天">
            <Input
              id="pr-remind-days"
              inputMode="numeric"
              value={draft.holdRemindDays}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, holdRemindDays: e.target.value })}
              className="h-10"
            />
          </Field>
        </div>
        {toggle('先提交先留货：申购一提交就按先后留总仓的货，别的部门领不走；关掉以后留着的都放出来', draft.stockHoldEnabled, (v) => setDraft({ ...draft, stockHoldEnabled: v }), 'pr-stock-hold')}
      </section>

      <section className="space-y-3 border-t border-line pt-4" data-testid="pr-8110">
        <h3 className="text-[13.5px] font-bold">提需核库与急采补合同（8.1.10）</h3>
        {toggle(
          '提需核库：选了物料、总仓有结存的需求单先由库管核库，有货的转领用，再进采购审核（标了「急」的、手填的新品不核库）',
          draft.stockCheckEnabled,
          (v) => setDraft({ ...draft, stockCheckEnabled: v }),
          'pr-stock-check',
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="核库时限（小时）" htmlFor="pr-stock-hours" hint="进「待核库」超过这么久没核完的自动转采购；部门没回替代提议的也按它。默认 24 小时（1–168）">
            <Input
              id="pr-stock-hours"
              inputMode="numeric"
              value={draft.stockCheckHours}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, stockCheckHours: e.target.value })}
              className="h-10"
              data-testid="pr-stock-hours"
            />
          </Field>
          <Field
            label="急采合计到多少要补合同"
            htmlFor="pr-urgent-contract"
            hint="急采生效时达到这个金额的，要在补单采购单上补合同，补上之前不能付款。默认 20000 元（会上暂定的 2 万），填 0 不要求；改了只管以后生效的急采"
          >
            <MoneyInput
              id="pr-urgent-contract"
              value={draft.urgentContractMin}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, urgentContractMin: e.target.value })}
              className="h-10"
              data-testid="pr-urgent-contract"
            />
          </Field>
          <Field label="补合同期限（天）" htmlFor="pr-contract-days" hint="从急采生效那天算，超期的在「急采 → 待补合同」里标红，照样能补。默认 15 天（1–90）">
            <Input
              id="pr-contract-days"
              inputMode="numeric"
              value={draft.contractDueDays}
              disabled={!editable}
              onChange={(e) => setDraft({ ...draft, contractDueDays: e.target.value })}
              className="h-10"
              data-testid="pr-contract-days"
            />
          </Field>
        </div>
      </section>
      {error && <Notice tone="error" title={error} />}
    </Card>
  );
}
