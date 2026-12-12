// 采购商城提交页的公共部分（从 ShopPage.tsx 拆出，8.2.32）：部门与交付字段（必填标记与缺失清单，R4）、提交前审批路由预览（FR-02，R7 的「去补齐」）。

import { useMemo, useState } from 'react';
import { Link } from 'react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown, ChevronUp, GitBranch } from 'lucide-react';
import { PAYMENT_INTENT_LABELS, PRIORITY_LABELS, REQUEST_PRIORITIES, type MallPaymentIntent, type RequestPriority } from '@shared/requests';
import { missingDeptText, type ShopCartLine, type ShopCatalog, type ShopMaterialCartLine, type ShopRoutePreview } from '@shared/shop';
import { api } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { Badge, Button, Card, Field, Input, Select, Skeleton, Textarea } from '../../components/ui';
import { PriorityDot } from '../requests/parts';

export interface HeaderForm {
  departmentId: string;
  entityId: string;
  contactName: string;
  budgetProject: string;
  needBy: string;
  deliveryAddress: string;
  paymentIntent: MallPaymentIntent;
  priority: RequestPriority;
  note: string;
  purpose: string;
}

const PRIORITY_HINT: Record<RequestPriority, string> = {
  urgent: '希望尽快采购（不跳过主管确认；正式的紧急采购仍按规定特批）',
  high: '有明确时间要求，请优先安排',
  normal: '按正常采购周期',
};

/**
 * 「② 部门与交付」的必填项（8.2.32 R4）：提交按钮的禁用条件、缺失清单、必填星号都从这一份来，不再各写一份。
 * id 是页面上那个输入框（点提交时滚到第一个缺的、高亮）。
 */
export const HEADER_REQUIRED = [
  { key: 'departmentId', label: '申请部门', id: 'shop-dept', missing: (f: HeaderForm) => !f.departmentId },
  { key: 'entityId', label: '费用承担主体', id: 'shop-entity', missing: (f: HeaderForm) => !f.entityId },
  { key: 'budgetProject', label: '预算项目', id: 'shop-budget', missing: (f: HeaderForm) => !f.budgetProject.trim() },
  { key: 'needBy', label: '期望到货日期', id: 'shop-needby', missing: (f: HeaderForm) => !f.needBy },
  { key: 'deliveryAddress', label: '收货地点', id: 'shop-address', missing: (f: HeaderForm) => !f.deliveryAddress.trim() },
] as const;
export type HeaderRequiredKey = (typeof HEADER_REQUIRED)[number]['key'];

/** 还缺哪几项（按页面上的先后） */
export const headerMissingFields = (f: HeaderForm) => HEADER_REQUIRED.filter((r) => r.missing(f));

/** 必填项的标签：红色星号 + 「必填」 */
function Req({ children }: { children: string }) {
  return (
    <>
      {children}
      <span className="ml-0.5 text-clay" aria-hidden>
        *
      </span>
      <span className="ml-1 text-[12px] font-normal text-clay">必填</span>
    </>
  );
}

/** 员工档案没有所属部门（8.2.32 R7）：说清是自己的档案，给「去补齐」直达自己的档案编辑，存好以后回到这一页 */
export function MissingDeptNotice({ testId = 'shop-missing-dept', pickable = false }: { testId?: string; pickable?: boolean }) {
  const session = useSession();
  const can = useCan();
  // 改员工档案要「员工管理」权限（店主、总经办）；没有的说清找谁
  const canFix = can('staff.manage');
  const back = typeof window === 'undefined' ? '' : `${window.location.pathname}${window.location.search}`;
  const text = pickable || canFix ? missingDeptText(pickable) : '你的员工档案还没有所属部门，请找店主在员工档案里补齐后再提交。';
  return (
    <span data-testid={testId}>
      {text}
      {canFix && (
        <Link to={`/admin/staff?edit=${session.staff.id}&back=${encodeURIComponent(back)}`} className="ml-1 font-semibold text-pine hover:underline" data-testid="shop-fix-dept-link">
          去补齐
        </Link>
      )}
    </span>
  );
}

export function HeaderFields({ c, f, set, invalid = [] }: { c: ShopCatalog; f: HeaderForm; set: (f: HeaderForm) => void; invalid?: readonly HeaderRequiredKey[] }) {
  const session = useSession();
  const bad = (k: HeaderRequiredKey) => invalid.includes(k) || undefined;
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {c.me.canPickDepartment ? (
        <Field label={<Req>申请部门</Req>} htmlFor="shop-dept" hint={c.me.departmentId || f.departmentId ? undefined : <MissingDeptNotice testId="shop-dept-hint" pickable />}>
          <Select id="shop-dept" aria-required aria-invalid={bad('departmentId')} value={f.departmentId} onChange={(e) => set({ ...f, departmentId: e.target.value })}>
            <option value="">请选择</option>
            {c.departments.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
      ) : (
        <Field label={<Req>申请部门</Req>} htmlFor="shop-dept" hint={c.me.departmentId ? undefined : <MissingDeptNotice testId="shop-dept-hint" />}>
          <Input id="shop-dept" aria-required invalid={bad('departmentId')} value={c.me.departmentName ?? '（员工档案里还没填所属部门）'} disabled />
        </Field>
      )}
      <Field label="经办人" htmlFor="shop-contact" hint="部门共用账号时写实际经办的人">
        <Input id="shop-contact" value={f.contactName} maxLength={40} onChange={(e) => set({ ...f, contactName: e.target.value })} placeholder={session.staff.displayName} />
      </Field>
      <Field label={<Req>费用承担主体</Req>} htmlFor="shop-entity">
        <Select id="shop-entity" aria-required aria-invalid={bad('entityId')} value={f.entityId} onChange={(e) => set({ ...f, entityId: e.target.value })}>
          <option value="">请选择</option>
          {c.entities.map((e) => (
            <option key={e.id} value={e.id}>
              {e.name}
            </option>
          ))}
        </Select>
      </Field>
      <Field label={<Req>预算项目 / 费用归属</Req>} htmlFor="shop-budget">
        <Input
          id="shop-budget"
          aria-required
          invalid={bad('budgetProject')}
          value={f.budgetProject}
          maxLength={80}
          onChange={(e) => set({ ...f, budgetProject: e.target.value })}
          placeholder="例如：布草消耗预算"
        />
      </Field>
      <Field label={<Req>期望到货日期</Req>} htmlFor="shop-needby">
        <Input id="shop-needby" aria-required invalid={bad('needBy')} type="date" min={c.today} value={f.needBy} onChange={(e) => set({ ...f, needBy: e.target.value })} />
      </Field>
      <Field label={<Req>收货地点</Req>} htmlFor="shop-address">
        <Input
          id="shop-address"
          aria-required
          invalid={bad('deliveryAddress')}
          value={f.deliveryAddress}
          maxLength={120}
          onChange={(e) => set({ ...f, deliveryAddress: e.target.value })}
          placeholder="例如：本店布草仓"
        />
      </Field>
      <Field label="用途" htmlFor="shop-purpose">
        <Select id="shop-purpose" value={f.purpose} onChange={(e) => set({ ...f, purpose: e.target.value })}>
          {c.purposes.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="拟定支付方式" htmlFor="shop-pay">
        <Select id="shop-pay" value={f.paymentIntent} onChange={(e) => set({ ...f, paymentIntent: e.target.value as MallPaymentIntent })}>
          {(Object.keys(PAYMENT_INTENT_LABELS) as MallPaymentIntent[]).map((k) => (
            <option key={k} value={k}>
              {PAYMENT_INTENT_LABELS[k]}
            </option>
          ))}
        </Select>
      </Field>
      <Field label="紧急程度" hint={PRIORITY_HINT[f.priority]} className="sm:col-span-2">
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="紧急程度">
          {REQUEST_PRIORITIES.map((p) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={f.priority === p}
              title={PRIORITY_HINT[p]}
              onClick={() => set({ ...f, priority: p })}
              className={cn(
                'tap relative inline-flex h-10 items-center gap-2 rounded-lg border bg-card px-3.5 text-[13px] font-semibold transition-colors',
                f.priority === p ? 'border-ink text-ink ring-2 ring-ink/15' : 'border-line text-ink-2 hover:border-ink-3 hover:text-ink',
              )}
              data-testid={`shop-priority-${p}`}
            >
              <PriorityDot priority={p} />
              {PRIORITY_LABELS[p]}
            </button>
          ))}
        </div>
      </Field>
      <Field label="用途与补充说明" htmlFor="shop-note" className="sm:col-span-2">
        <Textarea id="shop-note" rows={2} maxLength={500} value={f.note} onChange={(e) => set({ ...f, note: e.target.value })} />
      </Field>
    </div>
  );
}

export const emptyHeader = (c: ShopCatalog): HeaderForm => ({
  departmentId: c.me.departmentId ? String(c.me.departmentId) : '',
  entityId: String(c.stores.find((s) => s.id === c.storeId)?.entityId ?? ''),
  contactName: '',
  budgetProject: '',
  needBy: '',
  deliveryAddress: '',
  paymentIntent: 'company_direct',
  priority: 'normal',
  note: '',
  purpose: c.purposes.includes('其他') ? '其他' : (c.purposes[0] ?? ''),
});

export function headerBody(c: ShopCatalog, f: HeaderForm, fallbackName: string) {
  return {
    storeId: c.storeId,
    departmentId: f.departmentId ? Number(f.departmentId) : null,
    entityId: Number(f.entityId),
    contactName: f.contactName.trim() || fallbackName,
    budgetProject: f.budgetProject.trim(),
    needBy: f.needBy,
    deliveryAddress: f.deliveryAddress.trim(),
    paymentIntent: f.paymentIntent,
    priority: f.priority,
    note: f.note.trim(),
    purpose: f.purpose,
  };
}

const ROUTE_STATUS_BADGE: Record<ShopRoutePreview['nodes'][number]['status'], { label: string; tone: 'pine' | 'ember' | 'clay' | 'neutral' }> = {
  active: { label: '需流转', tone: 'pine' },
  auto: { label: '自动确认', tone: 'pine' },
  skipped: { label: '跳过', tone: 'neutral' },
  blocked: { label: '需补全', tone: 'clay' },
};

/** FR-02 提交前审批路由预览（可折叠，服务端实时计算，接口异常时降级静态说明且永不阻塞提交） */
export function RoutePreviewCard({
  storeId,
  departmentId,
  paymentIntent,
  priority,
  kind,
  lines,
  materialLines = [],
  pickable = false,
}: {
  pickable?: boolean;
  storeId: number;
  departmentId: string;
  paymentIntent: MallPaymentIntent;
  priority: RequestPriority;
  kind: 'catalog' | 'custom';
  lines: readonly ShopCartLine[];
  /** 按物品下单的行（ES38）：预览的核库节点按它们算 */
  materialLines?: readonly ShopMaterialCartLine[];
}) {
  const [open, setOpen] = useState(true);
  const lineParam = useMemo(() => (kind === 'catalog' ? lines.map((l) => `${l.skuId}:${l.qtyMilli}`).join(',') : ''), [kind, lines]);
  const materialParam = useMemo(() => (kind === 'catalog' ? materialLines.map((l) => `${l.materialId}:${l.qtyMilli}`).join(',') : ''), [kind, materialLines]);
  const url = useMemo(() => {
    const qs = new URLSearchParams({
      storeId: String(storeId),
      paymentIntent,
      priority,
      kind,
    });
    if (departmentId && /^[1-9]\d*$/.test(departmentId)) qs.set('departmentId', departmentId);
    if (lineParam) qs.set('lines', lineParam);
    if (materialParam) qs.set('materials', materialParam);
    return `/api/erp/shop/route-preview?${qs.toString()}`;
  }, [storeId, departmentId, paymentIntent, priority, kind, lineParam, materialParam]);

  const q = useQuery({
    queryKey: ['shop', 'route-preview', url],
    queryFn: () => api.get<ShopRoutePreview>(url),
    retry: false,
  });

  return (
    <Card className="p-4" data-testid="shop-route-preview">
      <button type="button" onClick={() => setOpen((v) => !v)} aria-expanded={open} className="flex w-full items-center justify-between gap-2 text-left" data-testid="shop-route-preview-toggle">
        <span className="inline-flex items-center gap-1.5 text-[14px] font-bold text-ink">
          <GitBranch className="size-4 text-pine" aria-hidden />
          审批路由预览（预计流转，以 ERP 实际核验为准）
        </span>
        <span className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-ink-3">
          {open ? '收起' : '展开'}
          {open ? <ChevronUp className="size-4" /> : <ChevronDown className="size-4" />}
        </span>
      </button>

      {open && (
        <div className="mt-3 space-y-3">
          {q.isPending ? (
            <div className="space-y-2">
              <Skeleton className="h-10 w-full" />
              <Skeleton className="h-8 w-3/4" />
            </div>
          ) : q.error || !q.data ? (
            <div className="space-y-2 rounded-lg border border-line bg-paper-2/50 p-3 text-[12.5px] text-ink-2" data-testid="shop-route-preview-fallback">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-semibold text-ink">路由预览暂未取回（不影响直接提交）</span>
                <Button size="sm" variant="ghost" onClick={() => void q.refetch()}>
                  重试
                </Button>
              </div>
              <p>预计流转：部门主管确认 → 核库 → 采购审核 → 下单 → 到货。</p>
              <p className="text-ink-3">同日同供应商累计由 ERP 核验；拟用部门备用金的按业财法部门零星采购日额度（默认每天 1 万元）核对，超了不能提交；紧急程度仅用于排序，不构成紧急特批。</p>
            </div>
          ) : (
            <>
              <ol className="grid gap-2 sm:grid-cols-5" aria-label="预计审批节点" data-testid="shop-route-preview-nodes">
                {q.data.nodes.map((node, idx) => {
                  const st = ROUTE_STATUS_BADGE[node.status];
                  return (
                    <li
                      key={node.key}
                      data-testid={`shop-route-node-${node.key}`}
                      className={cn(
                        'rounded-lg border px-2.5 py-2 text-[12.5px]',
                        node.status === 'skipped' ? 'border-line bg-paper-2/40 text-ink-3' : node.status === 'blocked' ? 'border-clay/50 bg-clay-soft/20' : 'border-pine/30 bg-card',
                      )}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-ink">
                          {idx + 1}. {node.label}
                        </span>
                        <Badge tone={st.tone}>{st.label}</Badge>
                      </div>
                      <p className="mt-1 truncate text-ink-2" title={node.role}>
                        {node.role}
                      </p>
                    </li>
                  );
                })}
              </ol>

              {q.data.hasUnpriced && (
                <div className="rounded-lg border border-line bg-paper-2/60 px-3 py-2 text-[12.5px] font-semibold text-ink" data-testid="shop-route-unpriced">
                  待寻源，金额待定
                </div>
              )}

              <ul className="space-y-1 text-[12.5px]" data-testid="shop-route-preview-hints">
                {q.data.hints.map((h) => (
                  <li key={`${h.code}-${h.text.slice(0, 12)}`} className={cn('flex items-start gap-1.5', h.tone === 'warning' ? 'font-semibold text-clay' : 'text-ink-2')}>
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-current" aria-hidden />
                    <span>{h.code === 'missing_department' ? <MissingDeptNotice testId="shop-route-missing-dept" pickable={pickable} /> : h.text}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </Card>
  );
}
