// 8.3.61 组织架构里的「职位字典」与「导入覆盖员工信息」（docs/OA_APPROVAL_V2.md 第 7 节；需求文档第七章）。
//   · 职位字典：类别（管理 / 服务 / 职能 / 其他）、上级职位（层级）、所属部门；新建、编辑、停用；没关联员工、没下级、没被审批模板引用的可以删。
//   · 导入覆盖：下载模板 → 选文件 → 预览（覆盖 / 没变 / 没匹配 / 有问题，改前改后）→ 执行 → 结果；可整批回滚；
//     没匹配到的行可以下载成「批量开通」的模板格式，直接去开通。
// 执行带操作编号（选好文件时生成），发以前把编号与原请求存进本机（approvalOps.tsx），没收到结果的在上方原样重提，确认以前不能执行新的；
// 导入记录里能看到每一批的结果。

import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileUp, Plus, Undo2 } from 'lucide-react';
import { STAFF_IMPORT_COLUMNS, type OrgOverview } from '@shared/oa';
import {
  JOB_CATEGORIES,
  jobCategoryName,
  OVERWRITE_FIELD_LABELS,
  STAFF_OVERWRITE_MAX_ROWS,
  type JobCategory,
  type JobTitle,
  type OverwriteBatch,
  type OverwriteDiff,
  type OverwritePreview,
  type OverwriteRow,
} from '@shared/oa-jobs';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { downloadCsvRows, formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Select, Skeleton } from '../../components/ui';
import { OaOpsPanel, STAFF_OVERWRITE_URL, useOaOp, useOaOps } from './approvalOps';

export const JOBS_KEY = ['oa', 'job-titles'] as const;
export const useJobTitles = () => useQuery({ queryKey: JOBS_KEY, queryFn: () => api.get<JobTitle[]>('/api/oa/job-titles') });

// ───────────────────────── 职位字典 ─────────────────────────

export function JobTitlesCard({ org }: { org: OrgOverview }) {
  const q = useJobTitles();
  const [editing, setEditing] = useState<JobTitle | 'new' | null>(null);
  return (
    <Card className="p-4" data-testid="org-jobs">
      <div className="mb-3 flex items-center gap-2">
        <h2 className="mr-auto text-[15px] font-semibold text-ink">职位字典</h2>
        <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="org-job-new">
          新建职位
        </Button>
      </div>
      <p className="mb-2 text-[12.5px] text-ink-3">职位是员工的称谓与层级（如店长、服务顾问），审批节点可以按职位指定审批人；权限仍按「员工账号」里的岗位。</p>
      {q.isPending ? (
        <Skeleton className="h-24" />
      ) : q.isError && !q.data ? (
        <LoadFailed title="职位字典没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : !q.data.length ? (
        <p className="py-4 text-center text-[13px] text-ink-3">还没有职位</p>
      ) : (
        <ul className="divide-y divide-line" data-testid="org-job-list">
          {q.data.map((j) => (
            <li key={j.id} className="flex items-center gap-2 py-2">
              <span className="min-w-0 flex-1">
                <span className={`font-medium ${j.active ? 'text-ink' : 'text-ink-3 line-through'}`}>{j.name}</span>
                <span className="ml-2 text-[12px] text-ink-3">
                  {jobCategoryName(j.category)}
                  {j.parentId ? ` · 上级 ${q.data.find((x) => x.id === j.parentId)?.name ?? ''}` : ''}
                  {j.department ? ` · ${org.departments.find((d) => d.key === j.department)?.name ?? ''}` : ''} · {j.staffCount} 人
                </span>
              </span>
              {!j.active && <Badge>停用</Badge>}
              <Button size="sm" variant="ghost" onClick={() => setEditing(j)} data-testid={`org-job-edit-${j.id}`}>
                编辑
              </Button>
            </li>
          ))}
        </ul>
      )}
      {editing && <JobDialog job={editing === 'new' ? null : editing} jobs={q.data ?? []} org={org} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function JobDialog({ job, jobs, org, onClose }: { job: JobTitle | null; jobs: JobTitle[]; org: OrgOverview; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [name, setName] = useState(job?.name ?? '');
  const [category, setCategory] = useState<JobCategory>(job?.category ?? 'service');
  const [parentId, setParentId] = useState(job?.parentId ? String(job.parentId) : '');
  const [department, setDepartment] = useState(job?.department ?? '');
  const [active, setActive] = useState(job?.active ?? true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const done = (list: JobTitle[], ok: string) => {
    qc.setQueryData(JOBS_KEY, list);
    toast({ tone: 'success', title: ok });
    onClose();
  };
  const fail = (e: unknown) => {
    if (e instanceof UncertainError || (e instanceof ApiError && e.code === 'VERSION_CONFLICT')) {
      toast({ tone: 'info', title: errorMessage(e), body: '已重新载入，请核对后再改' });
      onClose();
    } else setError(errorMessage(e));
    void qc.invalidateQueries({ queryKey: JOBS_KEY });
  };
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { name: name.trim(), category, parentId: parentId ? Number(parentId) : null, department: department || null };
    try {
      if (job) done(await api.put<JobTitle[]>(`/api/oa/job-titles/${job.id}`, { ...body, active, sort: job.sort, version: job.version }), `已保存「${body.name}」`);
      else done(await api.post<JobTitle[]>('/api/oa/job-titles', body), `已新建「${body.name}」`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!job) return;
    setBusy(true);
    try {
      done(await api.post<JobTitle[]>(`/api/oa/job-titles/${job.id}/delete`, {}), `已删除「${job.name}」`);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={onClose}
      title={job ? `编辑职位 · ${job.name}` : '新建职位'}
      footer={
        <>
          {error && <span className="mr-auto self-center text-[13px] text-clay">{error}</span>}
          {job && (
            <Button variant="ghost" disabled={busy} onClick={() => void remove()} data-testid="org-job-delete">
              删除
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void save()} data-testid="org-job-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="职位名称">
          <Input value={name} maxLength={20} onChange={(e) => setName(e.target.value)} data-testid="org-job-name" />
        </Field>
        <Field label="类别" hint={JOB_CATEGORIES.find((c) => c.key === category)?.hint}>
          <Select value={category} onChange={(e) => setCategory(e.target.value as JobCategory)} data-testid="org-job-category">
            {JOB_CATEGORIES.map((c) => (
              <option key={c.key} value={c.key}>
                {c.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="上级职位">
          <Select value={parentId} onChange={(e) => setParentId(e.target.value)}>
            <option value="">无</option>
            {jobs
              .filter((j) => j.active && j.id !== job?.id)
              .map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="所属部门">
          <Select value={department} onChange={(e) => setDepartment(e.target.value)}>
            <option value="">不限</option>
            {org.departments.map((d) => (
              <option key={d.key} value={d.key}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
        {job && (
          <label className="flex items-center gap-2 text-[14px] sm:col-span-2">
            <input type="checkbox" className="size-4 accent-pine" checked={active} onChange={(e) => setActive(e.target.checked)} />
            在用（停用后不能再选，已关联的员工保留）
          </label>
        )}
      </div>
    </Dialog>
  );
}

// ───────────────────────── 导入覆盖员工信息 ─────────────────────────

const KIND: Record<OverwriteRow['kind'], { label: string; tone: 'pine' | 'neutral' | 'yuzu' | 'clay' }> = {
  update: { label: '覆盖', tone: 'pine' },
  same: { label: '没变', tone: 'neutral' },
  unmatched: { label: '没匹配到', tone: 'yuzu' },
  error: { label: '有问题', tone: 'clay' },
};
const diffText = (d: OverwriteDiff) => (Object.keys(d) as (keyof OverwriteDiff)[]).map((k) => `${OVERWRITE_FIELD_LABELS[k]}：${d[k]![0] ?? '空'} → ${d[k]![1] ?? '空'}`).join('；');
const BATCHES_KEY = ['oa', 'staff-overwrites'] as const;

export function StaffOverwriteDialog({ onClose, onOpenImport }: { onClose: () => void; onOpenImport: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [clientKey, setClientKey] = useState('');
  const [preview, setPreview] = useState<OverwritePreview | null>(null);
  const [result, setResult] = useState<OverwriteBatch | null>(null);
  const [busy, setBusy] = useState<'read' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [filter, setFilter] = useState<'' | OverwriteRow['kind']>('');
  const sendOp = useOaOp();
  const unsettled = useOaOps(STAFF_OVERWRITE_URL).length > 0;
  const batches = useQuery({ queryKey: BATCHES_KEY, queryFn: () => api.get<OverwriteBatch[]>('/api/oa/staff-overwrites') });

  const choose = async (f: File | undefined) => {
    if (!f || busy === 'apply') return;
    setPreview(null);
    setResult(null);
    setError(null);
    setBusy('read');
    try {
      const loaded = await loadTableFile(f);
      setFile(loaded);
      setClientKey(uuid());
      setPreview(await api.post<OverwritePreview>('/api/oa/staff-overwrites/preview', { fileName: loaded.fileName, csv: loaded.csv, xlsxBase64: loaded.xlsxBase64 }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
      if (input.current) input.current.value = '';
    }
  };
  const apply = async () => {
    if (!file || !preview) return;
    setBusy('apply');
    setError(null);
    try {
      const r = await sendOp<{ batch: OverwriteBatch; replayed: boolean }>(STAFF_OVERWRITE_URL, clientKey, { fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64, clientKey });
      setResult(r.batch);
      toast({ tone: 'success', title: r.replayed ? '这一批之前已经覆盖好了' : `已覆盖 ${r.batch.counts.update} 位员工的信息` });
    } catch (e) {
      setError(e instanceof UncertainError ? '没收到结果：已记在这台电脑上，请在上方「原样重提」，确认以后再导入新的' : errorMessage(e));
    } finally {
      setBusy(null);
      void qc.invalidateQueries({ queryKey: ['oa', 'org'] });
      void qc.invalidateQueries({ queryKey: BATCHES_KEY });
    }
  };
  const rollback = async (b: OverwriteBatch) => {
    try {
      await api.post(`/api/oa/staff-overwrites/${b.id}/rollback`, {});
      toast({ tone: 'success', title: `已回滚「${b.fileName}」这一批` });
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      void qc.invalidateQueries({ queryKey: ['oa', 'org'] });
      void qc.invalidateQueries({ queryKey: BATCHES_KEY });
    }
  };
  const unmatched = preview?.rows.filter((r) => r.kind === 'unmatched') ?? [];
  const toImport = () => {
    // 批量开通模板的列：姓名、手机号、工号、部门、岗位、入职日期
    downloadCsvRows(
      [[...STAFF_IMPORT_COLUMNS], ...unmatched.map((r) => [r.raw?.name ?? r.name, r.phone, r.raw?.empNo ?? '', r.raw?.department ?? '', '', r.raw?.hireDate ?? ''])],
      '没匹配到的员工-批量开通.csv',
    );
    onOpenImport();
  };
  const columns: DataColumn<OverwriteRow>[] = [
    { key: 'row', header: '行', cell: (r) => r.row },
    { key: 'who', header: '员工', cell: (r) => `${r.name || '—'} ${r.phone}` },
    { key: 'kind', header: '结果', cell: (r) => <Badge tone={KIND[r.kind].tone}>{KIND[r.kind].label}</Badge> },
    {
      key: 'detail',
      header: '改前 → 改后 / 原因',
      cell: (r) => (
        <span className="block min-w-56 text-[12.5px] break-words whitespace-normal">
          {r.kind !== 'error' && Object.keys(r.diff).length > 0 && <span className="block text-ink">{diffText(r.diff)}</span>}
          {r.errors.length > 0 && <span className="block text-clay">{r.errors.join('；')}</span>}
          {r.notes.length > 0 && <span className="block text-ink-3">{r.notes.join('；')}</span>}
        </span>
      ),
    },
  ];
  const rows = (preview?.rows ?? []).filter((r) => !filter || r.kind === filter);
  return (
    <Dialog
      open
      onClose={onClose}
      width="max-w-4xl"
      dismissible={busy !== 'apply'}
      title="导入覆盖员工信息"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy === 'apply'}>
            关闭
          </Button>
          {!result && (
            <Button variant="primary" loading={busy === 'apply'} disabled={!preview || !preview.counts.update || busy !== null || unsettled} onClick={() => void apply()} data-testid="org-ow-apply">
              {preview ? `执行覆盖（${preview.counts.update} 人）` : '执行覆盖'}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3" data-testid="org-ow">
        <p className="text-[13px] text-ink-2">
          按手机号匹配已有的在职员工，只覆盖表里填了的：姓名、职位、职级、工号、入职日期（空的保留原值）。部门、所属门店、在职状态与现在不一样的只提醒，不改（牵涉岗位权限与离职手续，到「员工账号」「办理离职」里改）。一次最多{' '}
          {STAFF_OVERWRITE_MAX_ROWS} 行。
        </p>
        <div className="flex flex-wrap gap-2">
          <a href="/api/oa/staff-overwrites/template" download data-testid="org-ow-template">
            <Button variant="secondary" icon={<Download className="size-4" />}>
              下载模板
            </Button>
          </a>
          <Button variant="secondary" icon={<FileUp className="size-4" />} loading={busy === 'read'} disabled={busy === 'apply'} onClick={() => input.current?.click()} data-testid="org-ow-choose">
            {file ? '换一个文件' : '选择文件'}
          </Button>
          <input ref={input} type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => void choose(e.target.files?.[0])} data-testid="org-ow-file" />
        </div>
        <OaOpsPanel url={STAFF_OVERWRITE_URL} invalidate={[['oa', 'org'], BATCHES_KEY]} />
        {error && (
          <Notice tone="error" title="没有覆盖">
            {error}
          </Notice>
        )}
        {result && (
          <Notice tone="success" title={`已覆盖 ${result.counts.update} 人`} data-testid="org-ow-result">
            没变 {result.counts.same} 行，没匹配到 {result.counts.unmatched} 行，有问题 {result.counts.error} 行（这些行没有改）。改错了可以在下方导入记录里整批回滚。
          </Notice>
        )}
        {preview && (
          <>
            <div className="flex flex-wrap items-center gap-2 text-[13px]">
              {(Object.keys(KIND) as OverwriteRow['kind'][]).map((k) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => setFilter(filter === k ? '' : k)}
                  aria-pressed={filter === k}
                  className={`tap relative rounded-full border px-2.5 py-1 ${filter === k ? 'border-pine bg-pine/10 text-pine' : 'border-line text-ink-2'}`}
                  data-testid={`org-ow-count-${k}`}
                >
                  {KIND[k].label} {preview.counts[k]}
                </button>
              ))}
              {unmatched.length > 0 && (
                <Button size="sm" variant="ghost" className="ml-auto" onClick={toImport} data-testid="org-ow-to-import">
                  没匹配到的 {unmatched.length} 人去批量开通
                </Button>
              )}
            </div>
            <DataTable columns={columns} rows={rows} rowKey={(r) => r.row} variant="plain" testId="org-ow-preview" />
          </>
        )}
        <section>
          <h3 className="mb-1.5 text-[13px] font-bold text-ink-2">导入记录</h3>
          {batches.isError && !batches.data ? (
            <LoadFailed title="导入记录没有取回来" onRetry={() => batches.refetch()} retrying={batches.isFetching} />
          ) : !batches.data?.length ? (
            <p className="text-[12.5px] text-ink-3">还没有导入过</p>
          ) : (
            <ul className="divide-y divide-line text-[13px]" data-testid="org-ow-batches">
              {batches.data.map((b) => (
                <li key={b.id} className="flex flex-wrap items-center gap-2 py-1.5">
                  <span className="min-w-0 flex-1 truncate">
                    {b.fileName} · {b.createdByName} · <span className="num">{formatDateTime(b.createdAt)}</span> · 覆盖 {b.counts.update}、没匹配 {b.counts.unmatched}、有问题 {b.counts.error}
                  </span>
                  {b.rolledBackAt ? (
                    <Badge>已回滚（{b.rolledBackByName}）</Badge>
                  ) : (
                    <Button size="sm" variant="ghost" icon={<Undo2 className="size-4" />} onClick={() => void rollback(b)} data-testid={`org-ow-rollback-${b.id}`}>
                      回滚
                    </Button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Dialog>
  );
}
