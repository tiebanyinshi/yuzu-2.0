// OA-11 员工「办公 → 审批 → 发起审批」（docs/OA.md 第 14 节）：选模板，按模板字段填表（与服务端同一份核对，填错就地提示）。
//   · 没提交的表单记在本机（草稿，按账号 + 模板），下次打开接着填；提交成功清掉。
//   · 驳回以后「修改后重新提交」：带出原单的内容与附件（附件沿用原来那一份）。
//   · 提交带操作编号、先记在本机再发（sendErpOp）；没收到结果的在「审批」页上方查回、原样重提或作废，确认前不让再提交。
//   · 8.3.61（docs/OA_APPROVAL_V2.md 第 4 节）：选模板页按功能区（工单、维修单、行政、人事、财务、通用）分组，可以搜索；
//     「常用」在最上面：自己置顶的（星标）在前，再按自己用过的次数补满 6 个。自建模板里「发起人自选」的节点提交时选审批人。

import { useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronLeft, FileText, Paperclip, Search, Star, X } from 'lucide-react';
import {
  APPROVAL_ZONES,
  checkApprovalForm,
  nodeApplies,
  type ApprovalDetail,
  type ApprovalField,
  type ApprovalForm as Form,
  type ApprovalPage,
  type ApprovalPerson,
  type ApprovalSaved,
  type ApprovalTemplate,
  type HalfDay,
  type LaunchTemplate,
} from '@shared/oa-approval';
import type { LeaveType, MySchedule, OaAttachment } from '@shared/oa';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Button, Card, Field, Input, Notice, Select, Skeleton, Textarea } from '../../components/ui';
import { uploadFile } from './oaImage';
import { ApprovalIcon } from './approvalIcons';

/** 表单在页面上的样子：金额按元填（提交时换成分），附件留着名字好显示 */
type Values = Record<string, unknown>;

const draftKey = (staffId: number, code: string) => `oa-approval-draft:${staffId}:${code}`;
function readDraft(key: string): Values | null {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as Values) : null;
  } catch {
    return null;
  }
}
function writeDraft(key: string, v: Values | null) {
  try {
    if (v) localStorage.setItem(key, JSON.stringify(v));
    else localStorage.removeItem(key);
  } catch {
    /* 存不了草稿不影响提交 */
  }
}

const DATE_PARAM_RE = /^\d{4}-\d{2}-\d{2}$/;

/** 从「我的考勤」异常一键补卡带过来的预填参数（?date=YYYY-MM-DD&shiftId=123&kind=in|out|上班卡|下班卡） */
function makeupPrefillOf(template: ApprovalTemplate, params: URLSearchParams): Values | null {
  if (template.code !== 'makeup') return null;
  const out: Values = {};
  const date = params.get('date') ?? '';
  if (DATE_PARAM_RE.test(date)) out.date = date;
  const shiftId = params.get('shiftId') ?? '';
  if (/^\d+$/.test(shiftId) && Number(shiftId) > 0) out.shiftId = Number(shiftId);
  const rawKind = params.get('kind') ?? '';
  const mappedKind = rawKind === 'in' ? '上班卡' : rawKind === 'out' ? '下班卡' : rawKind;
  const kindField = template.fields.find((f) => f.key === 'kind');
  if (mappedKind && (!kindField?.options || kindField.options.includes(mappedKind))) out.kind = mappedKind;
  return Object.keys(out).length ? out : null;
}

/** 页面上的值 → 提交的表单 */
function toForm(fields: readonly ApprovalField[], v: Values): Form {
  const out: Form = {};
  for (const f of fields) {
    const x = v[f.key];
    if (f.type === 'money') out[f.key] = typeof x === 'string' && /^\d+(\.\d{1,2})?$/.test(x.trim()) ? Math.round(Number(x) * 100) : x === '' || x == null ? null : (x as never);
    else if (f.type === 'attachments') out[f.key] = Array.isArray(x) ? (x as OaAttachment[]).map((a) => a.id) : [];
    else out[f.key] = (x ?? null) as never;
  }
  return out;
}
/** 原单的表单 → 页面上的值（重新提交时带出） */
function fromForm(fields: readonly ApprovalField[], form: Form, attachments: OaAttachment[]): Values {
  const v: Values = {};
  for (const f of fields) {
    const x = form[f.key];
    if (f.type === 'money') v[f.key] = typeof x === 'number' ? (x / 100).toFixed(2) : '';
    else if (f.type === 'attachments') v[f.key] = attachments.filter((a) => Array.isArray(x) && (x as number[]).includes(a.id));
    else v[f.key] = x ?? '';
  }
  return v;
}

export function NewApprovalPage({ code, fromId }: { code: string | null; fromId: number | null }) {
  const { search } = useLocation();
  const templates = useQuery({ queryKey: ['oa', 'approval-templates'], queryFn: () => api.get<LaunchTemplate[]>('/api/oa/approval/templates') });
  const template = templates.data?.find((t) => t.code === code) ?? null;
  return (
    <>
      <div className="max-md:hidden">
        <PageHeader dateMode="calendar" title={template ? `发起审批 · ${template.name}` : '发起审批'} subtitle="提交以后按模板逐级审批；没提交的内容记在这台设备上，下次接着填" />
      </div>
      <div className="mx-auto w-full max-w-2xl space-y-3 p-3 md:space-y-4 md:p-7">
        <div className="flex items-center justify-between gap-2 md:hidden">
          <h1 className="min-w-0 truncate text-[17px] font-bold text-ink">{template ? `发起审批 · ${template.name}` : '发起审批'}</h1>
          <Link to={code ? '/oa/approvals/new' : '/oa/approvals'} className="tap relative inline-flex shrink-0 items-center gap-0.5 text-[13px] font-semibold text-pine">
            <ChevronLeft className="size-4" />
            {code ? '换模板' : '审批列表'}
          </Link>
        </div>
        {templates.isPending ? (
          <Skeleton className="h-60" />
        ) : templates.isError && !templates.data ? (
          <LoadFailed title="审批模板没有取回来" onRetry={() => templates.refetch()} retrying={templates.isFetching} />
        ) : !code ? (
          <TemplatePicker templates={templates.data!} />
        ) : !template && code === 'expense' ? (
          <Notice tone="info" title="报销已统一到「业财法审批 → 报销」" action={<Link to="/oa/gov?box=expense">去发起</Link>}>
            以前在这里提的报销照旧在「审批」列表里查看。
          </Notice>
        ) : !template ? (
          <Notice tone="warning" title="这个模板不存在或已停用" action={<Link to="/oa/approvals/new">换一个</Link>} />
        ) : (
          <TemplateForm key={`${template.code}:${fromId ?? ''}:${search}`} template={template} fromId={fromId} />
        )}
      </div>
    </>
  );
}

const CARD = 'tap relative flex min-w-0 flex-col rounded-lg border border-line bg-card p-3.5 shadow-card hover:border-line-strong md:p-4';

/** 选模板：搜索、常用、按功能区分组；星标置顶 */
function TemplatePicker({ templates }: { templates: LaunchTemplate[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const term = q.trim().toLowerCase();
  const hit = (t: LaunchTemplate) => !term || t.name.toLowerCase().includes(term) || t.description.toLowerCase().includes(term);
  const common = useMemo(
    () =>
      [...templates.filter((t) => t.favorite), ...templates.filter((t) => !t.favorite && t.usedByMe > 0).sort((a, b) => b.usedByMe - a.usedByMe)].slice(
        0,
        Math.max(6, templates.filter((t) => t.favorite).length),
      ),
    [templates],
  );
  const star = async (t: LaunchTemplate) => {
    const favorite = !t.favorite;
    qc.setQueryData<LaunchTemplate[]>(['oa', 'approval-templates'], (old) => old?.map((x) => (x.id === t.id ? { ...x, favorite } : x)));
    try {
      await api.put(`/api/oa/approval/templates/${t.id}/favorite`, { favorite });
    } catch (e) {
      toast({ tone: 'error', title: favorite ? '没有置顶' : '没有取消置顶', body: errorMessage(e) });
      void qc.invalidateQueries({ queryKey: ['oa', 'approval-templates'] });
    }
  };
  const card = (t: LaunchTemplate) => (
    <div key={t.id} className="relative min-w-0">
      <Link to={`/oa/approvals/new/${t.code}`} className={CARD} data-testid={`oa-approval-tpl-${t.code}`}>
        <ApprovalIcon name={t.icon} code={t.code} className="size-6 text-pine" />
        <p className="mt-2.5 truncate pr-6 text-[15px] font-bold text-ink md:mt-3">{t.name}</p>
        <p className="mt-0.5 line-clamp-2 text-[12.5px] text-ink-3">{t.description}</p>
      </Link>
      <button
        type="button"
        onClick={() => void star(t)}
        aria-label={t.favorite ? `取消置顶 ${t.name}` : `置顶 ${t.name}`}
        aria-pressed={t.favorite}
        className="tap absolute top-1.5 right-1.5 grid size-9 place-items-center rounded-md text-ink-3 hover:text-yuzu-deep"
        data-testid={`oa-approval-star-${t.code}`}
      >
        <Star className={`size-4 ${t.favorite ? 'fill-yuzu text-yuzu-deep' : ''}`} />
      </button>
    </div>
  );
  const grid = 'grid grid-cols-2 gap-2.5 md:grid-cols-3 md:gap-3';
  const shown = templates.filter(hit);
  return (
    <div className="space-y-4" data-testid="oa-approval-templates">
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜模板名称，如 用车、报修、请假" className="pl-9" aria-label="搜索审批模板" data-testid="oa-approval-search" />
      </div>
      {!term && common.length > 0 && (
        <section>
          <h2 className="mb-2 text-[13px] font-bold text-ink-2">常用</h2>
          <div className={grid} data-testid="oa-approval-common">
            {common.map(card)}
          </div>
        </section>
      )}
      {APPROVAL_ZONES.map((z) => {
        const list = shown.filter((t) => t.zone === z.key);
        if (!list.length) return null;
        return (
          <section key={z.key} data-testid={`oa-approval-zone-${z.key}`}>
            <h2 className="mb-2 text-[13px] font-bold text-ink-2">
              {z.name}
              <span className="ml-2 font-normal text-ink-3">{z.hint}</span>
            </h2>
            <div className={grid}>{list.map(card)}</div>
          </section>
        );
      })}
      {/* 报销统一到业财法（8.2.17，WB11）：这里是发起入口，审批规则与执行在业财法 */}
      {!templates.some((t) => t.code === 'expense') && (!term || '报销'.includes(term)) && (
        <section>
          <h2 className="mb-2 text-[13px] font-bold text-ink-2">财务 · 报销</h2>
          <div className={grid}>
            <Link to="/oa/gov?box=expense" className={CARD} data-testid="oa-approval-tpl-expense-gov">
              <FileText className="size-6 text-pine" />
              <p className="mt-2.5 text-[15px] font-bold text-ink md:mt-3">报销</p>
              <p className="mt-0.5 text-[12.5px] text-ink-3">在「业财法审批 → 报销」发起、查看；审批按业财法的规则走</p>
            </Link>
          </div>
        </section>
      )}
      {term && !shown.length && <p className="py-6 text-center text-[13px] text-ink-3">没有名称里带「{q.trim()}」的模板</p>}
    </div>
  );
}

/** 自建模板里「发起人自选」的节点：提交时选审批人 */
function PicksInput({ template, picks, onChange }: { template: ApprovalTemplate; picks: Record<string, number>; onChange: (p: Record<string, number>) => void }) {
  const nodes = (template.flow ?? []).filter((n) => n.approver.kind === 'self_select');
  const people = useQuery({ queryKey: ['oa', 'approval-people'], queryFn: () => api.get<ApprovalPerson[]>('/api/oa/approval/people'), enabled: nodes.length > 0 });
  const me = useSession().staff.id;
  if (!nodes.length) return null;
  if (people.isError && !people.data) return <OptionsFailed label="审批人" onRetry={() => people.refetch()} retrying={people.isFetching} />;
  return (
    <div className="space-y-3 rounded-md bg-paper-2 p-3" data-testid="oa-approval-picks">
      <p className="text-[13px] font-bold text-ink-2">选审批人</p>
      {nodes.map((n) => (
        <Field key={n.id} label={n.label} hint={people.isPending ? '正在取在职员工…' : n.when ? '满足条件时才会走到这一级' : undefined}>
          <Select value={picks[n.id] ?? ''} onChange={(e) => onChange({ ...picks, [n.id]: Number(e.target.value) })} data-testid={`oa-pick-${n.id}`}>
            <option value="">请选择</option>
            {(people.data ?? [])
              .filter((p) => p.id !== me)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.department ? `（${p.department}）` : ''}
                </option>
              ))}
          </Select>
        </Field>
      ))}
    </div>
  );
}

function TemplateForm({ template, fromId }: { template: ApprovalTemplate; fromId: number | null }) {
  const session = useSession();
  const toast = useToast();
  const navigate = useNavigate();
  const key = draftKey(session.staff.id, template.code);
  const from = useQuery({ queryKey: ['oa', 'approval', fromId], queryFn: () => api.get<ApprovalDetail>(`/api/oa/approvals/${fromId}`), enabled: !!fromId });
  const [params] = useSearchParams();
  const makeupPrefill = !fromId ? makeupPrefillOf(template, params) : null;
  // 从别的页带过来的预填：工资条异议（OA-18）与从考勤异常一键补卡（员工办公 v1.1 第 3 批）
  const [values, setValues] = useState<Values | null>(() => {
    if (fromId) return null;
    const draft = readDraft(key);
    if (makeupPrefill) {
      // 只有本机草稿刚好是同一天同一班同一张卡时才沿用已填事由，避免把别的日子的漏卡原因串进来
      const sameSlot =
        !!draft &&
        (!makeupPrefill.date || draft.date === makeupPrefill.date) &&
        (!makeupPrefill.shiftId || Number(draft.shiftId) === Number(makeupPrefill.shiftId)) &&
        (!makeupPrefill.kind || draft.kind === makeupPrefill.kind);
      return { ...(sameSlot ? draft : {}), ...makeupPrefill };
    }
    if (template.code !== 'payslip_objection') return draft;
    const prefill = Object.fromEntries(
      template.fields
        .filter((f) => f.type === 'text' || f.type === 'textarea')
        .map((f) => [f.key, params.get(`f.${f.key}`)?.slice(0, f.max ?? 200) ?? ''] as const)
        .filter(([, v]) => v),
    );
    return { ...draft, ...prefill };
  });
  useEffect(() => {
    if (fromId && from.data && values === null) setValues(fromForm(template.fields, from.data.form, from.data.attachments));
  }, [fromId, from.data, values, template.fields]);
  const mine = (op: { staffId?: number }) => op.staffId === session.staff.id;
  const pending = useErpRecorded(['oa_approval_submit']).filter(mine);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [picks, setPicks] = useState<Record<string, number>>({});
  // 还在上传的附件个数：传完才能提交（新附件传完才进表单，Codex 审查 128b492）
  const [uploading, setUploading] = useState(0);
  if (fromId && !values) return from.isError ? <LoadFailed title="原来的单没有取回来" onRetry={() => from.refetch()} retrying={from.isFetching} /> : <Skeleton className="h-60" />;
  const v = values ?? {};
  // 按最新的状态合并（附件上传完成时调用的是上传开始那一刻的回调，不能拿那时的表单整个盖回去，Codex 审查 03e17aa）
  const set = (k: string, x: unknown) =>
    setValues((prev) => {
      const next: Values = { ...prev, [k]: x };
      // 补卡换了日期时清掉之前选的班次，避免提交旧日期的班次编号
      if (template.code === 'makeup' && k === 'date' && prev?.date !== x) next.shiftId = '';
      if (!fromId) writeDraft(key, next);
      return next;
    });
  const form = toForm(template.fields, v);
  const checked = checkApprovalForm(template.fields, form);
  const badMoney = template.fields.find((f) => f.type === 'money' && typeof v[f.key] === 'string' && (v[f.key] as string).trim() !== '' && typeof form[f.key] !== 'number');
  const unpicked = (template.flow ?? []).find((n) => n.approver.kind === 'self_select' && nodeApplies(n.when, form) && !picks[n.id]);
  const problem = badMoney ? `${badMoney.label}按元填，最多两位小数` : 'error' in checked ? checked.error : unpicked ? `请选「${unpicked.label}」的审批人` : null;

  const submit = async () => {
    setTouched(true);
    if (problem || uploading > 0) return;
    if (pending.length > 0) {
      setError('上一次提交结果待确认：请先到「审批」页上方查回、按原内容重新提交或作废');
      return;
    }
    const clientKey = uuid();
    setSaving(true);
    setError(null);
    try {
      const r = await sendErpOp<ApprovalSaved>({
        key: clientKey,
        type: 'oa_approval_submit',
        url: '/api/oa/approvals',
        body: { clientKey, templateId: template.id, form, previousId: fromId, ...(Object.keys(picks).length ? { picks } : {}) },
        summary: `${template.name}${typeof form.title === 'string' ? ` · ${form.title}` : ''}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      writeDraft(key, null);
      toast({ tone: 'success', title: `已提交：${r.approval.title}` });
      navigate(`/oa/approvals/${r.approval.id}`, { replace: true });
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '提交结果待确认', body: '已记在本机：请在「审批」页上方查回、按原内容重新提交或作废，确认前不要再提交一份。' });
        navigate('/oa/approvals?box=mine', { replace: true });
      } else if (e instanceof ErpPendingStoreError) setError(e.message);
      else setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="space-y-4 p-3.5 md:p-5" data-testid="oa-approval-form">
      {fromId && <Notice tone="info" title="修改后重新提交：会生成新的一张，原来那张留着" />}
      {makeupPrefill && <Notice tone="info" title="已带入考勤异常信息，请核对后填写漏卡原因" data-testid="oa-makeup-prefill-notice" />}
      {template.fields.map((f) => (
        <FieldInput key={f.key} field={f} value={v[f.key]} values={v} onChange={(x) => set(f.key, x)} onBusy={(d) => setUploading((n) => n + d)} />
      ))}
      <PicksInput template={template} picks={picks} onChange={setPicks} />
      {(error || (touched && problem)) && (
        <p className="text-[13px] text-clay" data-testid="oa-approval-problem">
          {error ?? problem}
        </p>
      )}
      <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
        {!fromId && Object.keys(v).length > 0 && uploading === 0 && (
          <Button
            variant="ghost"
            onClick={() => {
              writeDraft(key, null);
              setValues({});
            }}
          >
            清空
          </Button>
        )}
        <Button variant="primary" size="lg" loading={saving} disabled={uploading > 0} onClick={() => void submit()} className="min-w-28 max-sm:flex-1" data-testid="oa-approval-submit">
          {uploading > 0 ? '附件上传中…' : '提交'}
        </Button>
      </div>
    </Card>
  );
}

const testId = (f: ApprovalField) => `oa-field-${f.key}`;

function FieldInput({
  field: f,
  value,
  values,
  onChange,
  onBusy,
}: {
  field: ApprovalField;
  value: unknown;
  values: Values;
  onChange: (v: unknown) => void;
  /** 附件开始上传 +1、传完 −1 */
  onBusy: (delta: number) => void;
}) {
  const label = `${f.label}${f.required ? '' : '（可不填）'}`;
  const str = typeof value === 'string' || typeof value === 'number' ? String(value) : '';
  switch (f.type) {
    case 'text':
      return (
        <Field label={label} hint={f.hint}>
          <Input value={str} maxLength={f.max} onChange={(e) => onChange(e.target.value)} data-testid={testId(f)} />
        </Field>
      );
    case 'textarea':
      return (
        <Field label={label} hint={f.hint}>
          <Textarea value={str} maxLength={f.max} onChange={(e) => onChange(e.target.value)} className="min-h-24" data-testid={testId(f)} />
        </Field>
      );
    case 'number':
      return (
        <Field label={label} hint={f.hint}>
          <Input value={str} inputMode="numeric" onChange={(e) => onChange(e.target.value.replace(/\D/g, '') === '' ? '' : Number(e.target.value.replace(/\D/g, '')))} data-testid={testId(f)} />
        </Field>
      );
    case 'money':
      return (
        <Field label={`${label}（元）`} hint={f.hint}>
          <Input value={str} inputMode="decimal" placeholder="0.00" onChange={(e) => onChange(e.target.value)} data-testid={testId(f)} />
        </Field>
      );
    case 'date':
      return (
        <Field label={label} hint={f.hint}>
          <Input type="date" value={str} onChange={(e) => onChange(e.target.value)} data-testid={testId(f)} />
        </Field>
      );
    case 'datetime':
      return (
        <Field label={label} hint={f.hint}>
          <Input type="datetime-local" value={str} onChange={(e) => onChange(e.target.value)} data-testid={testId(f)} />
        </Field>
      );
    case 'halfday': {
      const h = (value && typeof value === 'object' ? value : { date: '', half: 'am' }) as HalfDay;
      return (
        <Field label={label} hint={f.hint}>
          <div className="flex gap-2">
            <Input type="date" value={h.date} onChange={(e) => onChange({ ...h, date: e.target.value })} className="min-w-0 flex-1" data-testid={`${testId(f)}-date`} />
            <Select value={h.half} onChange={(e) => onChange({ ...h, half: e.target.value })} fullWidth={false} className="w-24 shrink-0 sm:w-28" data-testid={`${testId(f)}-half`}>
              <option value="am">上午</option>
              <option value="pm">下午</option>
            </Select>
          </div>
        </Field>
      );
    }
    case 'select':
      return (
        <Field label={label} hint={f.hint}>
          <Select value={str} onChange={(e) => onChange(e.target.value)} data-testid={testId(f)}>
            <option value="">请选择</option>
            {(f.options ?? []).map((o) => (
              <option key={o} value={o}>
                {o}
              </option>
            ))}
          </Select>
        </Field>
      );
    case 'leave_type':
      return <LeaveTypeInput field={f} label={label} value={str} onChange={onChange} />;
    case 'shift':
      return <ShiftInput field={f} label={label} value={str} date={typeof values.date === 'string' ? values.date : ''} onChange={onChange} />;
    case 'ref':
      return <RefInput field={f} label={label} value={str} onChange={onChange} />;
    case 'attachments':
      return <AttachmentsInput field={f} label={label} value={Array.isArray(value) ? (value as OaAttachment[]) : []} onChange={onChange} onBusy={onBusy} />;
  }
}

function LeaveTypeInput({ field: f, label, value, onChange }: { field: ApprovalField; label: string; value: string; onChange: (v: unknown) => void }) {
  const types = useQuery({ queryKey: ['oa', 'leave-types'], queryFn: () => api.get<LeaveType[]>('/api/oa/leave/types') });
  const t = types.data?.find((x) => String(x.id) === value);
  if (types.isError && !types.data) return <OptionsFailed label={f.label} onRetry={() => types.refetch()} retrying={types.isFetching} />;
  return (
    <Field label={label} hint={t ? `${t.paid ? '带薪' : '不带薪'}${t.proofRequired ? '，要上传证明附件' : ''}${t.hasBalance ? '，按余额（在「假期余额」看还剩几天）' : ''}` : f.hint}>
      <Select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')} data-testid={testId(f)}>
        <option value="">请选择</option>
        {(types.data ?? [])
          .filter((x) => x.active)
          .map((x) => (
            <option key={x.id} value={x.id}>
              {x.name}
            </option>
          ))}
      </Select>
    </Field>
  );
}

function ShiftInput({ field: f, label, value, date, onChange }: { field: ApprovalField; label: string; value: string; date: string; onChange: (v: unknown) => void }) {
  const month = date.slice(0, 7);
  const q = useQuery({ queryKey: ['oa', 'my-schedule', month], queryFn: () => api.get<MySchedule>(`/api/oa/me/schedule?month=${month}`), enabled: !!month });
  const items = q.data?.days.find((d) => d.date === date)?.items ?? [];
  if (q.isError && !q.data) return <OptionsFailed label={f.label} onRetry={() => q.refetch()} retrying={q.isFetching} />;
  const missingSelected = !!value && !q.isPending && items.length > 0 && !items.some((s) => String(s.shiftId) === value);
  const hint = !date ? '先选日期' : q.isPending ? '正在取那天的排班…' : !items.length ? '那天没有排班' : missingSelected ? '那天没有排原选班次，请重新选择' : f.hint;
  return (
    <Field label={label} hint={hint}>
      <Select value={missingSelected ? '' : value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')} disabled={!items.length} data-testid={testId(f)}>
        <option value="">请选择</option>
        {items.map((s) => (
          <option key={s.shiftId} value={s.shiftId}>
            {s.name}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function RefInput({ field: f, label, value, onChange }: { field: ApprovalField; label: string; value: string; onChange: (v: unknown) => void }) {
  // 自己已通过的那个模板的单：按模板在服务端筛，一页一页取完（一般就几张）
  const q = useQuery({
    queryKey: ['oa', 'approvals', 'ref', f.refTemplate],
    queryFn: async () => {
      const all: ApprovalPage['items'] = [];
      let before: number | null = null;
      for (let i = 0; i < 20; i += 1) {
        const page: ApprovalPage = await api.get<ApprovalPage>(`/api/oa/approvals?box=mine&status=approved&template=${f.refTemplate ?? ''}${before ? `&before=${before}` : ''}`);
        all.push(...page.items);
        if (!page.next) break;
        before = page.next;
      }
      return all;
    },
  });
  const items = q.data ?? [];
  if (q.isError && !q.data) return <OptionsFailed label={f.label} onRetry={() => q.refetch()} retrying={q.isFetching} />;
  return (
    <Field label={label} hint={q.isPending ? '正在取可以关联的单…' : f.hint}>
      <Select value={value} onChange={(e) => onChange(e.target.value ? Number(e.target.value) : '')} data-testid={testId(f)}>
        <option value="">不关联</option>
        {items.map((x) => (
          <option key={x.id} value={x.id}>
            {x.title}（{x.submittedAt.slice(0, 10)}）
          </option>
        ))}
      </Select>
    </Field>
  );
}

function AttachmentsInput({
  field: f,
  label,
  value,
  onChange,
  onBusy,
}: {
  field: ApprovalField;
  label: string;
  value: OaAttachment[];
  onChange: (v: unknown) => void;
  onBusy: (delta: number) => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const max = f.max ?? 9;
  const add = async (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    onBusy(1);
    const next = [...value];
    try {
      for (const file of [...files].slice(0, max - value.length)) next.push(await uploadFile(file));
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
      onChange(next);
      onBusy(-1);
    }
  };
  return (
    <Field label={`${label}（最多 ${max} 个）`} hint={f.hint}>
      <div className="space-y-2" data-testid={testId(f)}>
        {value.map((a) => (
          <div key={a.id} className="flex items-center gap-2 rounded-md border border-line px-3 py-2 text-[13px]">
            <Paperclip className="size-4 text-ink-3" />
            <span className="min-w-0 flex-1 truncate">{a.fileName}</span>
            {/* 上传期间不能去掉已有的：传完时按上传开始那一刻的列表加上新的，去掉的会被加回来（Codex 审查 1715764） */}
            <Button size="sm" variant="ghost" icon={<X className="size-4" />} aria-label={`去掉 ${a.fileName}`} disabled={busy} onClick={() => onChange(value.filter((x) => x.id !== a.id))} />
          </div>
        ))}
        {value.length < max && (
          <label className="tap relative flex h-11 cursor-pointer items-center justify-center gap-2 rounded-md border border-dashed border-line-strong text-[14px] text-ink-2">
            <Paperclip className="size-4" />
            {busy ? '正在上传…' : '添加附件（照片、PDF、Office 文档）'}
            <input
              type="file"
              multiple
              className="sr-only"
              accept="image/*,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.zip"
              disabled={busy}
              onChange={(e) => {
                void add(e.target.files);
                e.target.value = '';
              }}
              data-testid={`${testId(f)}-input`}
            />
          </label>
        )}
      </div>
    </Field>
  );
}

/** 选项没有取回来：明说加载失败、给重试，不当成「没有可选的」（docs/CONVENTIONS.md 第 4 节，Codex 审查 03e17aa） */
export function OptionsFailed({ label, onRetry, retrying }: { label: string; onRetry: () => void; retrying: boolean }) {
  return <LoadFailed title={`${label}的选项没有取回来`} onRetry={onRetry} retrying={retrying} />;
}
