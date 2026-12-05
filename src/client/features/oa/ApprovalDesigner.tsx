// 审批流程模板（8.3.61，docs/OA_APPROVAL_V2.md 第 2–5 节；店主 2026-12-05《OA审批流程管理系统开发需求文档》第四、五章）：
//   · 列表：全部模板（内置的与自建的），按功能区、状态看；每个模板能做什么由服务端判定好（can）。
//   · 新建：先选一个通用审批模型（或空白），带出表单字段、审批节点与抄送，再随意增删改；保存成草稿或直接发布。
//   · 设计器：基本信息（名称、功能区、图标、说明、可见部门、超时提醒）、表单字段（增删改、上下移）、
//     审批节点（指定人员 / 按职位 / 按岗位 / 发起人自选 / 本部门主管 / 上级部门主管 / 总经办，可加金额等条件）、抄送。
//     内置模板（请假等）只改基本信息；审批人在「模板设置」里改。
//   · 发布、停用、重新发布、删除；指定编辑人；版本记录。
// 新建带操作编号（对话框打开时生成），发以前把编号与原请求存进本机（approvalOps.tsx），没收到结果的在列表上方原样重提，确认以前不能新建；修改带版本号，别人先改过就重新载入。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, History, Plus, Trash2, Users } from 'lucide-react';
import {
  APPROVAL_TEMPLATE_STATUS_LABELS,
  APPROVAL_ZONES,
  checkTemplateDraft,
  CUSTOM_FIELD_TYPES,
  FIELD_TYPE_LABELS,
  NODE_APPROVER_LABELS,
  NODE_CONDITION_OP_LABELS,
  TEMPLATE_ACTION_LABELS,
  zoneName,
  type ApprovalField,
  type ApprovalNode,
  type ApprovalTemplateStatus,
  type ApprovalZone,
  type CcSpec2,
  type CustomFieldType,
  type ManagedTemplate,
  type NodeApprover,
  type NodeApproverKind,
  type NodeConditionOp,
  type TemplateDraft,
  type TemplateVersionItem,
} from '@shared/oa-approval';
import { APPROVAL_MODELS, BLANK_MODEL, type ApprovalModel } from '@shared/oa-approval-models';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, IconButton, Input, Select, Skeleton } from '../../components/ui';
import { APPROVAL_ICONS, ApprovalIcon } from './approvalIcons';
import { OaOpsPanel, TEMPLATE_CREATE_URL, useOaOp, useOaOps } from './approvalOps';

const KEY = ['oa', 'approval-designer'] as const;
const STATUS_TONE: Record<ApprovalTemplateStatus, 'yuzu' | 'pine' | 'clay' | 'neutral'> = { draft: 'yuzu', published: 'pine', disabled: 'clay', deleted: 'neutral' };

interface Options {
  staff: { id: number; name: string; department: string }[];
  positions: { key: string; label: string }[];
  jobTitles: { id: number; name: string }[];
  departments: { key: string; name: string }[];
  canCreate: boolean;
  isAdmin: boolean;
}

const BLANK: TemplateDraft = { ...BLANK_MODEL, name: '', zone: 'general', scope: [], timeoutHours: 24 };
const fromModel = (m: ApprovalModel): TemplateDraft => ({
  name: m.name,
  zone: m.zone,
  icon: m.icon,
  description: m.description,
  fields: m.fields,
  flow: m.flow,
  cc: m.cc,
  scope: [],
  timeoutHours: 24,
});
const fromTemplate = (t: ManagedTemplate): TemplateDraft => ({
  name: t.name,
  zone: t.zone,
  icon: t.icon,
  description: t.description,
  fields: t.fields,
  flow: t.flow ?? [],
  cc: (t.cc ?? []) as CcSpec2[],
  scope: t.scope,
  timeoutHours: t.timeoutHours,
});

export function DesignerTab() {
  const q = useQuery({ queryKey: [...KEY, 'list'], queryFn: () => api.get<ManagedTemplate[]>('/api/oa/approval/designer/templates') });
  const options = useQuery({ queryKey: [...KEY, 'options'], queryFn: () => api.get<Options>('/api/oa/approval/designer/options') });
  const [zone, setZone] = useState<'' | ApprovalZone>('');
  const [status, setStatus] = useState<'' | ApprovalTemplateStatus>('');
  const [picking, setPicking] = useState(false);
  const [editing, setEditing] = useState<{ template: ManagedTemplate | null; draft: TemplateDraft } | null>(null);
  const [versions, setVersions] = useState<ManagedTemplate | null>(null);
  const [editors, setEditors] = useState<ManagedTemplate | null>(null);
  const [acting, setActing] = useState<ManagedTemplate | null>(null);
  const unsettled = useOaOps(TEMPLATE_CREATE_URL).length > 0;
  if (q.isPending || options.isPending) return <Skeleton className="h-60" />;
  if (q.isError && !q.data) return <LoadFailed title="审批模板没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />;
  if (options.isError && !options.data) return <LoadFailed title="设计器的选项没有取回来" onRetry={() => options.refetch()} retrying={options.isFetching} />;
  const opt = options.data!;
  const rows = q.data!.filter((t) => (!zone || t.zone === zone) && (!status || t.status === status));
  const columns: DataColumn<ManagedTemplate>[] = [
    {
      key: 'name',
      header: '模板',
      cell: (t) => (
        <span className="flex min-w-0 items-center gap-2">
          <ApprovalIcon name={t.icon} code={t.code} className="size-4 shrink-0 text-pine" />
          <span className="truncate font-bold">{t.name}</span>
          {t.builtin && <Badge>内置</Badge>}
        </span>
      ),
    },
    { key: 'zone', header: '功能区', cell: (t) => zoneName(t.zone) },
    { key: 'status', header: '状态', cell: (t) => <Badge tone={STATUS_TONE[t.status]}>{APPROVAL_TEMPLATE_STATUS_LABELS[t.status]}</Badge> },
    {
      key: 'flow',
      header: '审批节点',
      className: 'max-lg:hidden',
      cell: (t) => (t.flow ? t.flow.map((n) => n.label).join(' → ') : '按「模板设置」'),
    },
    {
      key: 'owner',
      header: '创建人',
      className: 'max-md:hidden',
      cell: (t) => <Who name={t.createdByName ?? '系统内置'} at={t.createdAt} testId={`oad-created-${t.id}`} />,
    },
    {
      key: 'updated',
      header: '最近修改',
      cell: (t) => (t.updatedByName ? <Who name={t.updatedByName} at={t.updatedAt} testId={`oad-updated-${t.id}`} /> : <span className="text-ink-3">—</span>),
    },
    { key: 'editors', header: '编辑人', className: 'max-lg:hidden', cell: (t) => (t.editors.length ? t.editors.map((e) => e.name).join('、') : <span className="text-ink-3">—</span>) },
    { key: 'used', header: '用过', align: 'right', className: 'max-md:hidden', cell: (t) => <span className="num">{t.usedCount}</span> },
    {
      key: 'ops',
      header: '',
      align: 'right',
      cell: (t) => (
        <div className="flex justify-end gap-1">
          {t.can.edit && (
            <Button size="sm" variant="ghost" onClick={() => setEditing({ template: t, draft: fromTemplate(t) })} data-testid={`oad-edit-${t.id}`}>
              {t.builtin ? '基本信息' : '编辑'}
            </Button>
          )}
          {(t.can.status || t.can.delete || (t.can.edit && t.status === 'draft')) && (
            <Button size="sm" variant="ghost" onClick={() => setActing(t)} data-testid={`oad-status-${t.id}`}>
              {t.status === 'draft' ? '发布' : '状态'}
            </Button>
          )}
          {t.can.editors && (
            <IconButton label={`编辑人 · ${t.name}`} onClick={() => setEditors(t)} data-testid={`oad-editors-${t.id}`}>
              <Users className="size-4" />
            </IconButton>
          )}
          <IconButton label={`版本记录 · ${t.name}`} onClick={() => setVersions(t)} data-testid={`oad-versions-${t.id}`}>
            <History className="size-4" />
          </IconButton>
        </div>
      ),
    },
  ];
  return (
    <Card className="space-y-3 p-4 md:p-5" data-testid="oad">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={zone} onChange={(e) => setZone(e.target.value as ApprovalZone | '')} fullWidth={false} className="w-32" aria-label="功能区">
          <option value="">全部功能区</option>
          {APPROVAL_ZONES.map((z) => (
            <option key={z.key} value={z.key}>
              {z.name}
            </option>
          ))}
        </Select>
        <Select value={status} onChange={(e) => setStatus(e.target.value as ApprovalTemplateStatus | '')} fullWidth={false} className="w-28" aria-label="状态">
          <option value="">全部状态</option>
          {(['draft', 'published', 'disabled'] as const).map((s) => (
            <option key={s} value={s}>
              {APPROVAL_TEMPLATE_STATUS_LABELS[s]}
            </option>
          ))}
        </Select>
        {opt.canCreate && (
          <Button variant="primary" className="ml-auto" icon={<Plus className="size-4" />} disabled={unsettled} onClick={() => setPicking(true)} data-testid="oad-new">
            新建模板
          </Button>
        )}
      </div>
      <OaOpsPanel url={TEMPLATE_CREATE_URL} invalidate={[KEY]} />
      <p className="text-[12.5px] text-ink-3">草稿只有创建人、编辑人和管理员看得到；发布以后员工在「办公 → 审批」里按功能区找到它。改了只影响之后发起的单。</p>
      <DataTable columns={columns} rows={rows} rowKey={(t) => t.id} empty="没有符合条件的模板" testId="oad-list" />
      <ModelPicker
        open={picking}
        onClose={() => setPicking(false)}
        onPick={(draft) => {
          setPicking(false);
          setEditing({ template: null, draft });
        }}
      />
      <DesignerDialog state={editing} options={opt} onClose={() => setEditing(null)} />
      <VersionsDialog template={versions} onClose={() => setVersions(null)} />
      <EditorsDialog template={editors} options={opt} onClose={() => setEditors(null)} />
      <StatusDialog template={acting} onClose={() => setActing(null)} />
    </Card>
  );
}

/** 谁、什么时候（创建人、最近修改人） */
function Who({ name, at, testId }: { name: string; at: string | null; testId: string }) {
  return (
    <span className="block leading-tight" data-testid={testId}>
      <span className="block text-ink">{name}</span>
      {at && <span className="num block text-[12px] text-ink-3">{formatDateTime(at)}</span>}
    </span>
  );
}

// ───────────────────────── 选模型 ─────────────────────────

function ModelPicker({ open, onClose, onPick }: { open: boolean; onClose: () => void; onPick: (d: TemplateDraft) => void }) {
  return (
    <Dialog open={open} onClose={onClose} width="max-w-3xl" title="新建审批模板" description="选一个通用审批模型带出表单和流程，之后可以随意增删改；也可以从空白开始">
      <div className="space-y-4" data-testid="oad-models">
        <button
          type="button"
          onClick={() => onPick(BLANK)}
          className="tap relative flex w-full items-center gap-3 rounded-lg border border-dashed border-line-strong p-3 text-left hover:border-pine"
          data-testid="oad-model-blank"
        >
          <Plus className="size-5 text-pine" />
          <span>
            <span className="block font-bold text-ink">空白模板</span>
            <span className="text-[12.5px] text-ink-3">只带「标题」「内容」两个字段与一级部门主管审批</span>
          </span>
        </button>
        {APPROVAL_ZONES.map((z) => {
          const list = APPROVAL_MODELS.filter((m) => m.zone === z.key);
          if (!list.length) return null;
          return (
            <section key={z.key}>
              <h3 className="mb-2 text-[13px] font-bold text-ink-2">{z.name}</h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 md:grid-cols-3">
                {list.map((m) => (
                  <button
                    key={m.key}
                    type="button"
                    onClick={() => onPick(fromModel(m))}
                    className="tap relative flex min-w-0 items-start gap-2.5 rounded-lg border border-line bg-card p-3 text-left hover:border-pine"
                    data-testid={`oad-model-${m.key}`}
                  >
                    <ApprovalIcon name={m.icon} className="mt-0.5 size-5 shrink-0 text-pine" />
                    <span className="min-w-0">
                      <span className="block font-bold text-ink">{m.name}</span>
                      <span className="line-clamp-2 text-[12px] text-ink-3">{m.description}</span>
                      <span className="mt-1 block truncate text-[12px] text-ink-3">
                        {m.fields.length} 个字段 · {m.flow.map((n) => n.label).join(' → ')}
                      </span>
                    </span>
                  </button>
                ))}
              </div>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 设计器 ─────────────────────────

const nextKey = (prefix: string, used: string[]) => {
  for (let i = 1; ; i += 1) if (!used.includes(`${prefix}${i}`)) return `${prefix}${i}`;
};
const move = <T,>(list: T[], i: number, d: -1 | 1) => {
  const j = i + d;
  if (j < 0 || j >= list.length) return list;
  const next = [...list];
  [next[i], next[j]] = [next[j]!, next[i]!];
  return next;
};
const splitOptions = (s: string) =>
  s
    .split(/[,，、;；\n]/)
    .map((x) => x.trim())
    .filter(Boolean);

function DesignerDialog({ state, options, onClose }: { state: { template: ManagedTemplate | null; draft: TemplateDraft } | null; options: Options; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [d, setD] = useState<TemplateDraft>(BLANK);
  const [clientKey, setClientKey] = useState('');
  const [optionText, setOptionText] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const template = state?.template ?? null;
  const sendOp = useOaOp();
  const builtin = !!template?.builtin;
  useResetOnOpen(
    !!state,
    () => {
      setD(state?.draft ?? BLANK);
      setClientKey(uuid());
      setOptionText(Object.fromEntries((state?.draft.fields ?? []).filter((f) => f.type === 'select').map((f) => [f.key, (f.options ?? []).join('、')])));
      setError(null);
    },
    [state],
  );
  const set = (patch: Partial<TemplateDraft>) => setD((x) => ({ ...x, ...patch }));
  const setField = (i: number, patch: Partial<ApprovalField>) => set({ fields: d.fields.map((f, j) => (j === i ? { ...f, ...patch } : f)) });
  const setNode = (i: number, patch: Partial<ApprovalNode>) => set({ flow: d.flow.map((n, j) => (j === i ? { ...n, ...patch } : n)) });
  const problem = builtin
    ? null
    : (checkTemplateDraft(d) ??
      (d.flow.some((n) => (n.approver.kind === 'staff' && !n.approver.staffId) || (n.approver.kind === 'job' && !n.approver.jobTitleId) || (n.approver.kind === 'position' && !n.approver.position))
        ? '审批节点要选好具体的人、职位或岗位'
        : null) ??
      (d.cc.some((c) => (c.kind === 'staff' && !c.staffId) || (c.kind === 'job' && !c.jobTitleId) || (c.kind === 'position' && !c.position)) ? '抄送要选好具体的人、职位或岗位' : null));
  const condFields = d.fields.filter((f) => f.type === 'number' || f.type === 'money' || f.type === 'select');

  const save = async (publish: boolean) => {
    if (problem) return;
    setSaving(true);
    setError(null);
    try {
      if (!template) {
        await sendOp(TEMPLATE_CREATE_URL, clientKey, { clientKey, draft: d, publish });
        toast({ tone: 'success', title: publish ? `已发布「${d.name}」` : `已存成草稿「${d.name}」` });
      } else if (builtin) {
        await api.put(`/api/oa/approval/designer/templates/${template.id}/basics`, {
          version: template.version,
          zone: d.zone,
          icon: d.icon,
          description: d.description,
          scope: d.scope,
          timeoutHours: d.timeoutHours,
        });
        toast({ tone: 'success', title: `「${template.name}」已保存` });
      } else {
        await api.put(`/api/oa/approval/designer/templates/${template.id}`, { version: template.version, draft: d });
        toast({ tone: 'success', title: `「${d.name}」已保存` });
      }
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'VERSION_CONFLICT') {
        toast({ tone: 'info', title: errorMessage(e), body: '已重新载入，请核对后再改' });
        onClose();
      } else if (e instanceof UncertainError) {
        // 新建：已记在本机，列表上方原样重提；修改带版本号，原样再改会被版本拦下，关掉重新载入核对
        toast({ tone: 'info', title: '没收到结果', body: template ? '已重新载入，请核对改上了没有' : '已记在这台电脑上：请在列表上方「原样重提」，确认以后再新建' });
        onClose();
      } else setError(errorMessage(e));
    } finally {
      setSaving(false);
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };

  return (
    <Dialog
      open={!!state}
      onClose={onClose}
      width="max-w-4xl"
      dismissible={false}
      title={template ? `${builtin ? '内置模板' : '编辑模板'} · ${template.name}` : '新建审批模板'}
      description={builtin ? '内置模板的表单与审批人由系统维护（审批人在「模板设置」里改），这里改功能区、图标、说明、可见部门与超时提醒' : '审批人在员工提交时定下来，改了只影响之后发起的单'}
      footer={
        <>
          {(error || problem) && (
            <span className="mr-auto self-center text-[13px] text-clay" data-testid="oad-problem">
              {error ?? problem}
            </span>
          )}
          <Button variant="secondary" size="lg" onClick={onClose}>
            取消
          </Button>
          {!template ? (
            <>
              <Button variant="secondary" size="lg" loading={saving} disabled={!!problem} onClick={() => void save(false)} data-testid="oad-save-draft">
                存草稿
              </Button>
              <Button variant="primary" size="lg" loading={saving} disabled={!!problem} onClick={() => void save(true)} data-testid="oad-publish">
                发布
              </Button>
            </>
          ) : (
            <Button variant="primary" size="lg" loading={saving} disabled={!!problem} onClick={() => void save(false)} data-testid="oad-save">
              保存
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-5" data-testid="oad-designer">
        <section className="grid gap-3 sm:grid-cols-2">
          <Field label="模板名称">
            <Input value={d.name} maxLength={20} disabled={builtin} onChange={(e) => set({ name: e.target.value })} data-testid="oad-name" />
          </Field>
          <Field label="所属功能区">
            <Select value={d.zone} onChange={(e) => set({ zone: e.target.value as ApprovalZone })} data-testid="oad-zone">
              {APPROVAL_ZONES.map((z) => (
                <option key={z.key} value={z.key}>
                  {z.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="说明" className="sm:col-span-2">
            <Input value={d.description} maxLength={200} onChange={(e) => set({ description: e.target.value })} />
          </Field>
          <Field label="图标">
            <div className="flex flex-wrap gap-1">
              {Object.keys(APPROVAL_ICONS).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => set({ icon: k })}
                  aria-label={`图标 ${k}`}
                  aria-pressed={d.icon === k}
                  className={`tap grid size-9 place-items-center rounded-md border ${d.icon === k ? 'border-pine bg-pine/10 text-pine' : 'border-line text-ink-3 hover:border-line-strong'}`}
                >
                  <ApprovalIcon name={k} className="size-4" />
                </button>
              ))}
            </div>
          </Field>
          <Field label="节点超时提醒（小时）" hint="当前这一级等了这么久还没处理，提醒审批人一次">
            <Input value={String(d.timeoutHours)} inputMode="numeric" onChange={(e) => set({ timeoutHours: Number(e.target.value.replace(/\D/g, '')) || 0 })} data-testid="oad-timeout" />
          </Field>
          <Field label="可见部门" hint="都不勾 = 全员可见可发起" className="sm:col-span-2">
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {options.departments.map((dep) => (
                <label key={dep.key} className="flex items-center gap-1.5 text-[13.5px]">
                  <input
                    type="checkbox"
                    className="size-4 accent-pine"
                    checked={d.scope.includes(dep.key)}
                    onChange={(e) => set({ scope: e.target.checked ? [...d.scope, dep.key] : d.scope.filter((x) => x !== dep.key) })}
                  />
                  {dep.name}
                </label>
              ))}
            </div>
          </Field>
        </section>

        {!builtin && (
          <>
            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[14px] font-bold text-ink">表单字段</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Plus className="size-4" />}
                  onClick={() =>
                    set({
                      fields: [
                        ...d.fields,
                        {
                          key: nextKey(
                            'f',
                            d.fields.map((f) => f.key),
                          ),
                          label: '',
                          type: 'text',
                          max: 100,
                        },
                      ],
                    })
                  }
                  data-testid="oad-field-add"
                >
                  加字段
                </Button>
              </div>
              <ul className="space-y-2">
                {d.fields.map((f, i) => (
                  <li key={f.key} className="flex flex-wrap items-center gap-2 rounded-md border border-line p-2" data-testid={`oad-field-${i}`}>
                    <Input
                      value={f.label}
                      maxLength={20}
                      placeholder="字段名称"
                      onChange={(e) => setField(i, { label: e.target.value })}
                      className="min-w-28 flex-1"
                      fullWidth={false}
                      data-testid={`oad-field-${i}-label`}
                    />
                    <Select
                      value={f.type}
                      onChange={(e) => {
                        const type = e.target.value as CustomFieldType;
                        setField(i, {
                          type,
                          options: type === 'select' ? splitOptions(optionText[f.key] ?? '') : undefined,
                          max: type === 'attachments' ? 9 : type === 'text' ? 100 : type === 'textarea' ? 1000 : undefined,
                        });
                      }}
                      fullWidth={false}
                      className="w-28"
                      aria-label="字段类型"
                    >
                      {CUSTOM_FIELD_TYPES.map((t) => (
                        <option key={t} value={t}>
                          {FIELD_TYPE_LABELS[t]}
                        </option>
                      ))}
                    </Select>
                    {f.type === 'select' && (
                      <Input
                        value={optionText[f.key] ?? ''}
                        placeholder="选项，用顿号隔开"
                        onChange={(e) => {
                          setOptionText({ ...optionText, [f.key]: e.target.value });
                          setField(i, { options: splitOptions(e.target.value) });
                        }}
                        className="min-w-40 flex-[2]"
                        fullWidth={false}
                        aria-label="下拉选项"
                      />
                    )}
                    <label className="flex items-center gap-1 text-[13px] text-ink-2">
                      <input type="checkbox" className="size-4 accent-pine" checked={!!f.required} onChange={(e) => setField(i, { required: e.target.checked })} />
                      必填
                    </label>
                    <span className="ml-auto flex">
                      <IconButton label="上移" disabled={i === 0} onClick={() => set({ fields: move(d.fields, i, -1) })}>
                        <ArrowUp className="size-4" />
                      </IconButton>
                      <IconButton label="下移" disabled={i === d.fields.length - 1} onClick={() => set({ fields: move(d.fields, i, 1) })}>
                        <ArrowDown className="size-4" />
                      </IconButton>
                      <IconButton
                        label={`删除字段 ${f.label}`}
                        onClick={() => set({ fields: d.fields.filter((_, j) => j !== i), flow: d.flow.map((n) => (n.when?.field === f.key ? { ...n, when: null } : n)) })}
                        data-testid={`oad-field-${i}-del`}
                      >
                        <Trash2 className="size-4" />
                      </IconButton>
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[14px] font-bold text-ink">审批节点（依次审批）</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Plus className="size-4" />}
                  disabled={d.flow.length >= 10}
                  onClick={() =>
                    set({
                      flow: [
                        ...d.flow,
                        {
                          id: nextKey(
                            'n',
                            d.flow.map((n) => n.id),
                          ),
                          label: `第 ${d.flow.length + 1} 级审批`,
                          approver: { kind: 'dept_head' },
                        },
                      ],
                    })
                  }
                  data-testid="oad-node-add"
                >
                  加节点
                </Button>
              </div>
              <ol className="space-y-2">
                {d.flow.map((n, i) => (
                  <li key={n.id} className="space-y-2 rounded-md border border-line p-2" data-testid={`oad-node-${i}`}>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="num grid size-6 shrink-0 place-items-center rounded-full bg-pine/10 text-[12px] font-bold text-pine">{i + 1}</span>
                      <Input
                        value={n.label}
                        maxLength={20}
                        placeholder="节点名称"
                        onChange={(e) => setNode(i, { label: e.target.value })}
                        className="min-w-28 flex-1"
                        fullWidth={false}
                        data-testid={`oad-node-${i}-label`}
                      />
                      <ApproverInput value={n.approver} options={options} onChange={(approver) => setNode(i, { approver })} testId={`oad-node-${i}`} />
                      <span className="ml-auto flex">
                        <IconButton label="上移" disabled={i === 0} onClick={() => set({ flow: move(d.flow, i, -1) })}>
                          <ArrowUp className="size-4" />
                        </IconButton>
                        <IconButton label="下移" disabled={i === d.flow.length - 1} onClick={() => set({ flow: move(d.flow, i, 1) })}>
                          <ArrowDown className="size-4" />
                        </IconButton>
                        <IconButton label={`删除节点 ${n.label}`} onClick={() => set({ flow: d.flow.filter((_, j) => j !== i) })} data-testid={`oad-node-${i}-del`}>
                          <Trash2 className="size-4" />
                        </IconButton>
                      </span>
                    </div>
                    <ConditionInput node={n} fields={condFields} onChange={(when) => setNode(i, { when })} testId={`oad-node-${i}`} />
                  </li>
                ))}
              </ol>
            </section>

            <section>
              <div className="mb-2 flex items-center justify-between">
                <h3 className="text-[14px] font-bold text-ink">抄送</h3>
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Plus className="size-4" />}
                  disabled={d.cc.length >= 10}
                  onClick={() => set({ cc: [...d.cc, { kind: 'dept_head' }] })}
                  data-testid="oad-cc-add"
                >
                  加抄送
                </Button>
              </div>
              {d.cc.length === 0 ? (
                <p className="text-[13px] text-ink-3">不抄送</p>
              ) : (
                <ul className="flex flex-wrap gap-2">
                  {d.cc.map((c, i) => (
                    <li key={i} className="flex items-center gap-1 rounded-md border border-line p-1.5">
                      <ApproverInput value={c} cc options={options} onChange={(v) => set({ cc: d.cc.map((x, j) => (j === i ? (v as CcSpec2) : x)) })} testId={`oad-cc-${i}`} />
                      <IconButton label="去掉这个抄送" onClick={() => set({ cc: d.cc.filter((_, j) => j !== i) })}>
                        <Trash2 className="size-4" />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </div>
    </Dialog>
  );
}

const CC_KINDS = ['staff', 'dept_head', 'job', 'position'] as const;

/** 审批人（或抄送）的取法 + 具体的人、职位、岗位 */
function ApproverInput({ value, options, onChange, cc, testId }: { value: NodeApprover; options: Options; onChange: (v: NodeApprover) => void; cc?: boolean; testId: string }) {
  const kinds = (cc ? CC_KINDS : (Object.keys(NODE_APPROVER_LABELS) as NodeApproverKind[])) as readonly NodeApproverKind[];
  const pick = (k: NodeApproverKind): NodeApprover =>
    k === 'staff' ? { kind: 'staff', staffId: 0 } : k === 'job' ? { kind: 'job', jobTitleId: 0 } : k === 'position' ? { kind: 'position', position: '' } : ({ kind: k } as NodeApprover);
  return (
    <span className="flex flex-wrap items-center gap-2">
      <Select
        value={value.kind}
        onChange={(e) => onChange(pick(e.target.value as NodeApproverKind))}
        fullWidth={false}
        className="w-32"
        aria-label={cc ? '抄送给' : '审批人'}
        data-testid={`${testId}-kind`}
      >
        {kinds.map((k) => (
          <option key={k} value={k}>
            {NODE_APPROVER_LABELS[k]}
          </option>
        ))}
      </Select>
      {value.kind === 'staff' && (
        <Select
          value={value.staffId || ''}
          onChange={(e) => onChange({ kind: 'staff', staffId: Number(e.target.value) })}
          fullWidth={false}
          className="w-40"
          aria-label="员工"
          data-testid={`${testId}-staff`}
        >
          <option value="">选员工</option>
          {options.staff.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.department ? `（${p.department}）` : ''}
            </option>
          ))}
        </Select>
      )}
      {value.kind === 'job' && (
        <Select value={value.jobTitleId || ''} onChange={(e) => onChange({ kind: 'job', jobTitleId: Number(e.target.value) })} fullWidth={false} className="w-36" aria-label="职位">
          <option value="">{options.jobTitles.length ? '选职位' : '先在职位字典里加'}</option>
          {options.jobTitles.map((j) => (
            <option key={j.id} value={j.id}>
              {j.name}
            </option>
          ))}
        </Select>
      )}
      {value.kind === 'position' && (
        <Select value={value.position} onChange={(e) => onChange({ kind: 'position', position: e.target.value })} fullWidth={false} className="w-44" aria-label="岗位">
          <option value="">选岗位</option>
          {options.positions.map((p) => (
            <option key={p.key} value={p.key}>
              {p.label}
            </option>
          ))}
        </Select>
      )}
    </span>
  );
}

/** 条件：满足才走这一级（数字、金额、下拉字段） */
function ConditionInput({ node, fields, onChange, testId }: { node: ApprovalNode; fields: ApprovalField[]; onChange: (w: ApprovalNode['when']) => void; testId: string }) {
  const w = node.when ?? null;
  const f = w ? fields.find((x) => x.key === w.field) : undefined;
  if (!fields.length && !w) return <p className="pl-8 text-[12px] text-ink-3">加了数字、金额或下拉字段以后，可以设「满足条件才走这一级」（如金额大于 5000 才要总经办批）</p>;
  const ops: NodeConditionOp[] = f?.type === 'select' ? ['eq', 'ne'] : ['gt', 'gte', 'lt', 'lte', 'eq', 'ne'];
  const defaultFor = (x: ApprovalField): NonNullable<ApprovalNode['when']> => (x.type === 'select' ? { field: x.key, op: 'eq', value: x.options?.[0] ?? '' } : { field: x.key, op: 'gt', value: 0 });
  return (
    <div className="flex flex-wrap items-center gap-2 pl-8 text-[13px]">
      <label className="flex items-center gap-1 text-ink-2">
        <input type="checkbox" className="size-4 accent-pine" checked={!!w} onChange={(e) => onChange(e.target.checked && fields[0] ? defaultFor(fields[0]) : null)} data-testid={`${testId}-cond`} />
        满足条件才走这一级
      </label>
      {w && (
        <>
          <Select
            value={w.field}
            onChange={(e) => {
              const x = fields.find((y) => y.key === e.target.value);
              if (x) onChange(defaultFor(x));
            }}
            fullWidth={false}
            className="w-32"
            aria-label="条件字段"
          >
            {fields.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label || '（未命名）'}
              </option>
            ))}
          </Select>
          <Select value={w.op} onChange={(e) => onChange({ ...w, op: e.target.value as NodeConditionOp })} fullWidth={false} className="w-28" aria-label="比较">
            {ops.map((o) => (
              <option key={o} value={o}>
                {NODE_CONDITION_OP_LABELS[o]}
              </option>
            ))}
          </Select>
          {f?.type === 'select' ? (
            <Select value={String(w.value)} onChange={(e) => onChange({ ...w, value: e.target.value })} fullWidth={false} className="w-32" aria-label="选项">
              {(f.options ?? []).map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
            </Select>
          ) : (
            <span className="flex items-center gap-1">
              <Input
                value={f?.type === 'money' ? String(Number(w.value) / 100) : String(w.value)}
                inputMode="decimal"
                onChange={(e) => {
                  const n = Number(e.target.value.replace(/[^\d.]/g, '')) || 0;
                  onChange({ ...w, value: f?.type === 'money' ? Math.round(n * 100) : Math.round(n) });
                }}
                fullWidth={false}
                className="w-28"
                aria-label="阈值"
                data-testid={`${testId}-cond-value`}
              />
              {f?.type === 'money' && <span className="text-ink-3">元</span>}
            </span>
          )}
        </>
      )}
    </div>
  );
}

// ───────────────────────── 状态、编辑人、版本 ─────────────────────────

function StatusDialog({ template, onClose }: { template: ManagedTemplate | null; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const go = async (status: 'published' | 'disabled' | 'deleted', ok: string) => {
    if (!template) return;
    setBusy(true);
    try {
      await api.post(`/api/oa/approval/designer/templates/${template.id}/status`, { version: template.version, status });
      toast({ tone: 'success', title: `${ok}「${template.name}」` });
      onClose();
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };
  const t = template;
  return (
    <Dialog
      open={!!t}
      onClose={onClose}
      title={`模板状态 · ${t?.name ?? ''}`}
      description={t ? `现在是「${APPROVAL_TEMPLATE_STATUS_LABELS[t.status]}」。停用后员工看不到、发不了，已经发起的单照常审批；删除后不再显示，历史单据照旧能查。` : undefined}
    >
      {t && (
        <div className="flex flex-wrap gap-2" data-testid="oad-status-actions">
          {t.status !== 'published' && (t.status === 'draft' ? t.can.edit : t.can.status) && (
            <Button variant="primary" loading={busy} onClick={() => void go('published', t.status === 'draft' ? '已发布' : '已重新发布')} data-testid="oad-do-publish">
              {t.status === 'draft' ? '发布' : '重新发布'}
            </Button>
          )}
          {t.status === 'published' && t.can.status && (
            <Button variant="secondary" loading={busy} onClick={() => void go('disabled', '已停用')} data-testid="oad-do-disable">
              停用
            </Button>
          )}
          {t.can.delete && (
            <Button variant="danger" loading={busy} disabled={t.usedCount > 0} onClick={() => void go('deleted', '已删除')} data-testid="oad-do-delete">
              {t.usedCount > 0 ? `删除（已有 ${t.usedCount} 张单，只能停用）` : '删除'}
            </Button>
          )}
          {!t.can.status && !t.can.delete && t.status !== 'draft' && <p className="text-[13px] text-ink-3">停用、删除只有管理员能做</p>}
        </div>
      )}
    </Dialog>
  );
}

function EditorsDialog({ template, options, onClose }: { template: ManagedTemplate | null; options: Options; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [ids, setIds] = useState<number[]>([]);
  const [q, setQ] = useState('');
  const [busy, setBusy] = useState(false);
  useResetOnOpen(
    !!template,
    () => {
      setIds(template?.editors.map((e) => e.id) ?? []);
      setQ('');
    },
    [template],
  );
  const list = useMemo(() => options.staff.filter((s) => s.id !== template?.createdBy && (!q.trim() || s.name.includes(q.trim()) || s.department.includes(q.trim()))), [options.staff, q, template]);
  const save = async () => {
    if (!template) return;
    setBusy(true);
    try {
      await api.put(`/api/oa/approval/designer/templates/${template.id}/editors`, { version: template.version, staffIds: ids });
      toast({ tone: 'success', title: '编辑人已更新' });
      onClose();
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(false);
      void qc.invalidateQueries({ queryKey: KEY });
    }
  };
  return (
    <Dialog
      open={!!template}
      onClose={onClose}
      title={`指定编辑人 · ${template?.name ?? ''}`}
      description="被指定的人可以改这个模板（不能停用、删除）；即时生效"
      footer={
        <>
          <Button variant="secondary" size="lg" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" size="lg" loading={busy} onClick={() => void save()} data-testid="oad-editors-save">
            保存（{ids.length} 位）
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="按姓名、部门找" aria-label="找员工" />
        <ul className="scroll-thin max-h-72 space-y-1 overflow-y-auto">
          {list.map((s) => (
            <li key={s.id}>
              <label className="flex items-center gap-2 rounded px-1 py-1.5 text-[14px] hover:bg-paper-2">
                <input type="checkbox" className="size-4 accent-pine" checked={ids.includes(s.id)} onChange={(e) => setIds(e.target.checked ? [...ids, s.id] : ids.filter((x) => x !== s.id))} />
                {s.name}
                <span className="text-[12px] text-ink-3">{s.department}</span>
              </label>
            </li>
          ))}
        </ul>
      </div>
    </Dialog>
  );
}

function VersionsDialog({ template, onClose }: { template: ManagedTemplate | null; onClose: () => void }) {
  const q = useQuery({
    queryKey: [...KEY, 'versions', template?.id],
    queryFn: () => api.get<TemplateVersionItem[]>(`/api/oa/approval/designer/templates/${template!.id}/versions`),
    enabled: !!template,
  });
  return (
    <Dialog open={!!template} onClose={onClose} title={`版本记录 · ${template?.name ?? ''}`} description="每次新建、修改、发布、停用、删除、改编辑人都记一行（含当时的完整内容）">
      {q.isPending ? (
        <Skeleton className="h-40" />
      ) : q.isError && !q.data ? (
        <LoadFailed title="版本记录没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : !q.data!.length ? (
        <p className="text-[13px] text-ink-3">内置模板在 8.3.61 之前的改动不在这里（在操作审计里）</p>
      ) : (
        <ol className="space-y-2" data-testid="oad-version-list">
          {q.data!.map((v) => (
            <li key={v.id} className="flex flex-wrap items-baseline gap-x-2 text-[13.5px]">
              <span className="num w-10 text-ink-3">v{v.version}</span>
              <Badge>{TEMPLATE_ACTION_LABELS[v.action]}</Badge>
              <span className="font-semibold text-ink">{v.staffName}</span>
              <span className="num text-[12px] text-ink-3">{formatDateTime(v.createdAt)}</span>
              {v.note && <span className="w-full pl-12 text-[12.5px] text-ink-2">{v.note}</span>}
            </li>
          ))}
        </ol>
      )}
    </Dialog>
  );
}
