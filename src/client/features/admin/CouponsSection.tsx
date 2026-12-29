// 后台「券」的页签和默认页「发券规则」（docs/COUPONS.md）。已有规则只能停用后另加。

import { useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Ban } from 'lucide-react';
import { COUPON_RULE_KIND_LABELS, COUPON_RULE_KINDS, MAX_MANUAL_COUPONS, type CouponMeta, type CouponRule, type CouponRuleKind, type CouponTemplate } from '@shared/coupons';
import { formatYuan } from '@shared/money';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, PendingBadge, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { couponKeys, templateExpired, templateValidityText, useCouponMeta, useCouponRules, useCouponTemplates, useInvalidateCoupons } from '../coupons/queries';
import { AdminPage } from './AdminShell';
import { CouponUsageCard } from './CouponUsageCard';
import { CouponLedgerCard } from './CouponLedgerCard';
import { useActiveSubTab } from '../../components/SubNav';
import { AddButton, DialogActions, optionList } from './formParts';
import { useSaving } from './useSaving';
import { pendingToast, levelLabel, levelsText, digits, IdSelect, templateOptions } from './couponFormParts';
import { CouponTemplatesCard } from './CouponTemplatesCard';
import { CouponStatsCard } from './CouponStatsCard';

// 门店会员工作台沿用这个入口引入无记名券。
export { BatchesCard } from './CouponBatchesCard';

type Tab = 'templates' | 'rules' | 'stats' | 'usage' | 'ledger';
// 二级页签（8.0.17）：写进地址（/admin/coupons/rules）；顺序与别的分区一样——规则在前，再是清单、统计。
// 8.0.19（IA4）：批量发券、无记名券是当班会做的事，挪到门店会员工作台的「发券」（features/coupons/CouponIssuePage）；
// 这里只留规则、模板、统计，旧地址 /admin/coupons/campaigns、/admin/coupons/batches 跳过去
const TABS: { value: Tab; label: string }[] = [
  { value: 'rules', label: '发券规则' },
  { value: 'templates', label: '券模板' },
  { value: 'stats', label: '统计' },
  // 权益使用率看板（8.0.4 需求表 08）：按发放的一批券看领取率、核销率
  { value: 'usage', label: '使用率' },
  // 8.1.40：一张一张券查（发放、核销、时长、充值发的）
  { value: 'ledger', label: '发放台账' },
];

/** 后台页面上方列出的「结果待确认」：后台的三种，另加发券给会员（店主在这里也能处理） */
const COUPON_PENDING_TYPES = ['coupon_template', 'coupon_rule', 'coupon_batch', 'coupon_issue', 'coupon_campaign'] as const;

const COUPON_BASE = '/admin/coupons';
/** 8.0.19 挪到门店「发券」的两个页签 */
const MOVED_TABS = ['campaigns', 'batches'] as const;
const COUPON_ISSUE_PATH = '/crm/coupon-issue';
const COUPON_TABS = TABS.map((t) => ({ key: t.value, label: <span data-testid={`coupon-tab-${t.value}`}>{t.label}</span> }));

export function CouponsSection() {
  // 旧地址 /admin/coupons?tab=usage（8.0.16 及以前别的页面这样链过来）：跳到页签自己的地址
  const [params] = useSearchParams();
  const legacy = TABS.find((t) => t.value === params.get('tab'))?.value;
  const invalidateCoupons = useInvalidateCoupons();
  const { tab: tabInUrl } = useParams();
  const moved = MOVED_TABS.find((t) => t === tabInUrl || t === params.get('tab'));
  if (moved) return <Navigate to={moved === 'campaigns' ? COUPON_ISSUE_PATH : `${COUPON_ISSUE_PATH}/${moved}`} replace />;
  if (legacy) return <Navigate to={legacy === TABS[0]!.value ? COUPON_BASE : `${COUPON_BASE}/${legacy}`} replace />;
  return (
    <AdminPage
      section="coupons"
      tabs={COUPON_TABS}
      actions={
        <Link
          to={COUPON_ISSUE_PATH}
          className="tap relative flex h-9 items-center rounded-md border border-line-strong bg-card px-3.5 text-[13.5px] font-bold text-ink-2 hover:border-ink-3"
          data-testid="coupon-issue-link"
        >
          去发券（批量发券、无记名券）
        </Link>
      }
      description="券模板（代金券、折扣券、兑换券、买一赠一券）、自动发券的规则（开卡礼、升级礼、生日礼、充值赠券）、统计与使用率。批量发券、无记名纸质券 8.0.19 起在门店会员工作台的「发券」。会员的券在会员详情里看、发、作废；结账时在收款里用券。"
    >
      <div className="space-y-4" data-testid="coupon-admin">
        {/* 新建模板、加规则、生成无记名券、发券时断网：关掉对话框、刷新、重新登录后在这里查回、按原内容重新提交或作废（Codex 复审 6c3765c） */}
        <ErpPendingPanel types={COUPON_PENDING_TYPES} className="space-y-2" onFound={() => void invalidateCoupons()} />
        <CouponTabBody />
      </div>
    </AdminPage>
  );
}

/** 现在这个页签的那一块 */
function CouponTabBody() {
  const tab = (useActiveSubTab() ?? TABS[0]!.value) as Tab;
  return tab === 'templates' ? <CouponTemplatesCard /> : tab === 'rules' ? <RulesCard /> : tab === 'stats' ? <CouponStatsCard /> : tab === 'ledger' ? <CouponLedgerCard /> : <CouponUsageCard />;
}

// ───────────────────────── 发券规则 ─────────────────────────

const RULE_HINTS: Record<CouponRuleKind, string> = {
  open_card: '会员建档时发（期初导入的会员不发）',
  level_up: '某次充值让会员升到这一档时发（连跳几档的每一档都发）；每位会员每条规则只发一次（降档后再升不再发），上线定档、期初导入不发',
  birthday: '会员生日当月发，每年每条规则一次，按发券时的档级；没填生日的不发',
  recharge: '用这个套餐充值时在同一笔里发，与赠金并存、互不替代；充值页选套餐时显示「另赠」',
};
const needsLevel = (kind: CouponRuleKind) => kind === 'level_up' || kind === 'birthday';

function RulesCard() {
  const rules = useCouponRules();
  const meta = useCouponMeta();
  const templates = useCouponTemplates();
  // 上一次加规则的结果待确认时先处理那一笔：再加一条可能多出一条规则、重复发券
  const pendingAdd = useErpPending(['coupon_rule']).length > 0;
  const [adding, setAdding] = useState(false);
  const [stopping, setStopping] = useState<CouponRule | null>(null);
  const [showInactive, setShowInactive] = useState(false);
  const failed = rules.error ?? meta.error ?? templates.error;
  if (failed) return <Notice tone="error" title={errorMessage(failed)} />;
  if (!rules.data || !meta.data || !templates.data) return <Skeleton className="h-64" />;
  const levels = meta.data.levels;
  const all = rules.data;
  const inactiveCount = all.filter((r) => !r.active).length;
  const targetText = (r: CouponRule) => (needsLevel(r.kind) ? levelLabel(levels, r.level ?? 0) : r.kind === 'recharge' ? (r.planName ?? '充值套餐') : null);
  // 同一种类里：升级礼、生日礼按档级，充值赠券按套餐排在一起；启用的在前
  const order = (a: CouponRule, b: CouponRule) => (a.level ?? 0) - (b.level ?? 0) || (a.planId ?? 0) - (b.planId ?? 0) || Number(b.active) - Number(a.active) || a.id - b.id;
  return (
    <Card className="space-y-4 p-5" data-testid="coupon-rules">
      <div>
        <SectionTitle
          aside={
            <AddButton
              label="加一条规则"
              disabled={pendingAdd}
              title={pendingAdd ? '上一次加规则的结果待确认：先在页面上方查回、重提或作废' : undefined}
              onClick={() => setAdding(true)}
              data-testid="coupon-rule-new"
            />
          }
        >
          <span className="inline-flex items-center gap-2">
            发券规则 <PendingBadge title="开卡礼、升级礼、生日礼的时点与充值赠券按常见的会员营销做法定，待店主确认" />
          </span>
        </SectionTitle>
        <p className="mt-1 text-[12.5px] leading-relaxed text-ink-3">
          一条规则 = 种类 + 档级（或充值套餐）+ 券 + 张数，同一档级可以配几条。<b className="font-semibold text-ink-2">规则不能改</b>
          ：要换券或张数，先停用这条，再加一条新的（以发券时的规则为准）。模板停用或固定有效期已过时自动跳过；限定了档级的模板只发给对应档级的会员；新开卡的会员都是 L0，开卡礼要选不限档级或含 L0
          的券，不然发不出去。
        </p>
      </div>
      {COUPON_RULE_KINDS.map((kind) => {
        const list = all.filter((r) => r.kind === kind && (showInactive || r.active)).sort(order);
        return (
          <section key={kind} className="overflow-hidden rounded-lg border border-line" data-testid={`coupon-rule-group-${kind}`}>
            <header className="border-b border-line/70 bg-paper-2/60 px-3 py-2">
              <p className="text-[13.5px] font-bold text-ink">{COUPON_RULE_KIND_LABELS[kind]}</p>
              <p className="text-[12px] text-ink-3">{RULE_HINTS[kind]}</p>
            </header>
            {list.length === 0 ? (
              <p className="px-3 py-3 text-[13px] text-ink-3">还没有{COUPON_RULE_KIND_LABELS[kind]}规则</p>
            ) : (
              <ul className="divide-y divide-line/70">
                {list.map((r) => (
                  <RuleRow key={r.id} r={r} target={targetText(r)} onStop={() => setStopping(r)} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {inactiveCount > 0 && (
        <button type="button" className="text-[12.5px] font-semibold text-pine hover:underline" onClick={() => setShowInactive(!showInactive)} data-testid="coupon-rule-show-inactive">
          {showInactive ? '收起已停用的规则' : `显示已停用的 ${inactiveCount} 条规则`}
        </button>
      )}
      <RuleDialog open={adding} meta={meta.data} templates={templates.data} rules={all} onClose={() => setAdding(false)} />
      <StopRuleDialog rule={stopping} target={stopping ? targetText(stopping) : null} onClose={() => setStopping(null)} />
    </Card>
  );
}

function RuleRow({ r, target, onStop }: { r: CouponRule; target: string | null; onStop: () => void }) {
  return (
    <li className={cn('flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2.5', !r.active && 'bg-paper-2/50 text-ink-3')} data-testid={`coupon-rule-${r.id}`}>
      {target && <span className="min-w-[96px] text-[13px] font-semibold text-ink-2">{target}</span>}
      <span className="min-w-0 flex-1 basis-[160px] text-[13.5px]">
        <b className={cn('font-semibold', r.active ? 'text-ink' : 'text-ink-3')}>{r.templateName}</b> × {r.quantity} 张
        {r.active && !r.templateActive && (
          <Badge tone="ember" className="ml-1.5">
            模板已停用，暂不发
          </Badge>
        )}
      </span>
      <span className="text-[12px] whitespace-nowrap text-ink-3">已发 {r.issuedTimes} 次</span>
      {r.active ? (
        <Button size="sm" variant="ghost" icon={<Ban className="size-3.5" />} onClick={onStop} data-testid={`coupon-rule-stop-${r.id}`}>
          停用
        </Button>
      ) : (
        <span className="text-[12px] text-ink-3">已停用{r.deactivatedAt ? ` · ${r.deactivatedByName ?? ''} ${formatDateTime(r.deactivatedAt)}` : ''}</span>
      )}
    </li>
  );
}

function RuleDialog({ open, meta, templates, rules, onClose }: { open: boolean; meta: CouponMeta; templates: CouponTemplate[]; rules: CouponRule[]; onClose: () => void }) {
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateCoupons();
  const [kind, setKind] = useState<CouponRuleKind>('open_card');
  const [level, setLevel] = useState<number | null>(null);
  const [planId, setPlanId] = useState<number | null>(null);
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [quantity, setQuantity] = useState('1');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setKind('open_card');
    setLevel(null);
    setPlanId(null);
    setTemplateId(null);
    setQuantity('1');
    setError(null);
  });
  const leveled = needsLevel(kind);
  /** 这张模板为什么不能配：限定的档级里没有选的这一档、固定有效期已过 */
  const blocked = (t: CouponTemplate) =>
    leveled && level !== null && t.levels.length > 0 && !t.levels.includes(level) ? `只发给 ${t.levels.map((l) => `L${l}`).join('、')}` : templateExpired(t, session.today) ? '有效期已过' : null;
  const choices = templates.filter((t) => t.active);
  const template = choices.find((t) => t.id === templateId) ?? null;
  const n = Number(quantity);
  const same = rules.filter((r) => r.active && r.kind === kind && (leveled ? r.level === level : kind === 'recharge' ? r.planId === planId : true));
  const problem =
    leveled && level === null
      ? '请选择会员档级'
      : kind === 'recharge' && planId === null
        ? '请选择充值套餐'
        : !template
          ? '请选择券'
          : blocked(template)
            ? `「${template.name}」${blocked(template)}，不能配在这里`
            : !Number.isInteger(n) || n < 1 || n > MAX_MANUAL_COUPONS
              ? `张数请填 1 到 ${MAX_MANUAL_COUPONS}`
              : null;

  const save = async () => {
    if (problem || !template) return;
    setBusy(true);
    setError(null);
    // 发出前把操作编号与原请求存在本机并读回核对（存不了就不发）：没收到结果时关掉对话框、刷新、重新登录后，
    // 在页面上方查回、按原内容重新提交（同一编号，不会多出一条规则、重复发券）或确认作废（Codex 复审 6c3765c）
    const key = uuid();
    const target = leveled ? levelLabel(meta.levels, level ?? 0) : kind === 'recharge' ? (meta.plans.find((p) => p.id === planId)?.name ?? '充值套餐') : '';
    try {
      const next = await sendErpOp<{ ruleId: number; rules: CouponRule[] }>({
        key,
        type: 'coupon_rule',
        url: '/api/coupons/rules',
        body: { clientKey: key, kind, level: leveled ? level : null, planId: kind === 'recharge' ? planId : null, templateId: template.id, quantity: n },
        summary: `${COUPON_RULE_KIND_LABELS[kind]}${target ? ` · ${target}` : ''}：${template.name} × ${n}`,
        staffName: session.staff.displayName,
      });
      qc.setQueryData(couponKeys.rules, next.rules);
      void invalidate();
      toast({ tone: 'success', title: `已加上${COUPON_RULE_KIND_LABELS[kind]}：${template.name} × ${n}` });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast(pendingToast('加发券规则'));
        onClose();
      } else {
        setError(errorMessage(e));
      }
      void qc.invalidateQueries({ queryKey: couponKeys.rules });
      if (e instanceof ApiError && ['TEMPLATE_INACTIVE', 'COUPON_LEVEL'].includes(e.code)) void qc.invalidateQueries({ queryKey: couponKeys.templates });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title="加一条发券规则"
      description="规则加上以后不能改，只能停用后另加"
      footer={
        <DialogActions busy={busy} onCancel={onClose} onConfirm={save} label="加上" disabled={!!problem} testId="coupon-rule-save">
          {problem && <span className="mr-auto self-center text-[12.5px] text-ink-3">{problem}</span>}
        </DialogActions>
      }
    >
      <div className="space-y-4" data-testid="coupon-rule-dialog">
        <Field label="种类" hint={RULE_HINTS[kind]}>
          <Segmented<CouponRuleKind>
            ariaLabel="规则的种类"
            value={kind}
            onChange={(k) => {
              setKind(k);
              setTemplateId(null);
            }}
            className="max-w-full flex-wrap"
            options={COUPON_RULE_KINDS.map((k) => ({ value: k, label: <span data-testid={`coupon-rule-kind-${k}`}>{COUPON_RULE_KIND_LABELS[k]}</span>, disabled: busy }))}
          />
        </Field>
        {leveled && (
          <Field label="会员档级" htmlFor="coupon-rule-level" hint={kind === 'level_up' ? '充值升到这一档时发（连跳几档的每一档都发）' : '生日当月按会员当时的档级发'}>
            <IdSelect id="coupon-rule-level" value={level} onChange={setLevel} placeholder="选择档级" disabled={busy} testId="coupon-rule-level">
              {optionList(
                meta.levels.filter((l) => kind !== 'level_up' || l.level > 0),
                (l) => [l.level, levelLabel(meta.levels, l.level)],
              )}
            </IdSelect>
          </Field>
        )}
        {kind === 'recharge' && (
          <Field label="充值套餐" htmlFor="coupon-rule-plan" hint="自定义金额的充值不发；套餐在「价目与套餐」里维护">
            <IdSelect id="coupon-rule-plan" value={planId} onChange={setPlanId} placeholder="选择充值套餐" disabled={busy} testId="coupon-rule-plan">
              {meta.plans.map((p) => (
                <option key={p.id} value={p.id} disabled={!p.active}>
                  {p.name} · 实收 {formatYuan(p.payAmount)}
                  {p.active ? '' : '（已停用）'}
                </option>
              ))}
            </IdSelect>
          </Field>
        )}
        <Field label="发哪张券" htmlFor="coupon-rule-template" hint={choices.length === 0 ? '还没有启用的券模板，先在「券模板」里建一个' : undefined}>
          <IdSelect id="coupon-rule-template" value={templateId} onChange={setTemplateId} placeholder="选择券模板" disabled={busy} testId="coupon-rule-template">
            {templateOptions(choices, blocked)}
          </IdSelect>
        </Field>
        {template && (
          <p className="rounded-md bg-paper-2 px-3 py-2 text-[12.5px] text-ink-2">
            {template.summary} · {templateValidityText(template)} · {levelsText(meta.levels, template.levels)}
          </p>
        )}
        <Field label="张数" htmlFor="coupon-rule-quantity" hint={`每次发几张，1–${MAX_MANUAL_COUPONS}`}>
          <Input
            id="coupon-rule-quantity"
            fullWidth={false}
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_MANUAL_COUPONS}
            value={quantity}
            onChange={(e) => setQuantity(digits(e.target.value))}
            disabled={busy}
            className="num w-28"
            data-testid="coupon-rule-quantity"
          />
        </Field>
        {same.length > 0 && (
          <p className="text-[12.5px] text-ink-3" data-testid="coupon-rule-existing">
            这里已有：{same.map((r) => `${r.templateName} × ${r.quantity}`).join('、')}（加上后一起发）
          </p>
        )}
        {error && <Notice tone="error" title={error} />}
      </div>
    </Dialog>
  );
}

function StopRuleDialog({ rule, target, onClose }: { rule: CouponRule | null; target: string | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const invalidate = useInvalidateCoupons();
  const { busy, error, setError, run } = useSaving((e) => {
    void qc.invalidateQueries({ queryKey: couponKeys.rules });
    return errorMessage(e);
  });
  useResetOnOpen(!!rule, () => setError(null));
  const stop = async () => {
    if (!rule) return;
    await run(async () => {
      const next = await api.post<CouponRule[]>(`/api/coupons/rules/${rule.id}/deactivate`, {});
      qc.setQueryData(couponKeys.rules, next);
      void invalidate();
      toast({ tone: 'success', title: '发券规则已停用', body: '已经发出的券照常可用' });
      onClose();
    });
  };
  return (
    <Dialog
      open={!!rule}
      onClose={busy ? () => {} : onClose}
      title="停用这条发券规则？"
      footer={<DialogActions busy={busy} onCancel={onClose} onConfirm={stop} label="停用" danger testId="coupon-rule-stop-confirm" />}
    >
      {rule && (
        <div className="space-y-3 text-[13.5px]">
          <p className="rounded-md bg-paper-2 px-3 py-2">
            <b>{COUPON_RULE_KIND_LABELS[rule.kind]}</b>
            {target ? ` · ${target}` : ''} · {rule.templateName} × {rule.quantity} 张
          </p>
          <p className="text-ink-2">停用后不再自动发；已经发出的券照常可用。规则停用后不能再启用，要恢复请另加一条。</p>
          {error && <Notice tone="error" title={error} />}
        </div>
      )}
    </Dialog>
  );
}
