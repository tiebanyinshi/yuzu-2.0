// OA-01 后台「组织架构」（docs/OA.md 第 4 节）：部门上级与主管、员工档案（工号、手机号、入职 / 离职）、办理离职与复职。
// WCP RD-04（店主 2026-11-29，docs/V8232_WCP.md）：部门可以新建、改名、换上级（服务端防成环、不重名），没有子部门、没有在职成员、
// 没挂岗位的可以删；选主管改成按姓名 / 工号搜（服务端搜全公司，Q2），列表写姓名 + 工号 + 部门。岗位体系的 15 个部门照旧不能删。
// 部门主管没指定时按负责人岗位自动取（OA3）。
// 8.2.41（店主 2026-11-30）：新建的部门同时有「负责人」「员工」两个岗位（「员工账号」里能选，权限在「岗位权限 → 分部门岗位职权配置」里改）；
// 有账号用它的岗位（含停用的）就不能删。
// 8.3.64（docs/OA_APPROVAL_V2.md 第 7 节）：职位字典（OrgJobs.tsx）；员工档案加职位、职级；「导入覆盖」按手机号更新已有员工的信息。

import { useMemo, useState } from 'react';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Building2, FileUp, GripVertical, IndentDecrease, IndentIncrease, Move, Plus, QrCode as QrIcon, Search, UserPlus, X } from 'lucide-react';
import {
  EMPLOYMENT_STATUS_LABELS,
  flattenOrgTree,
  moveOrgDept,
  ORG_DEPT_NAME_MAX,
  orgLayoutOf,
  type OrgLayoutItem,
  type EmployeeProfile,
  type OrgDepartmentNode,
  type OrgOverview,
  type OrgStaffHit,
  type StaffImportResult,
} from '@shared/oa';
import { positionLabel, setCustomDepartmentNames } from '@shared/positions';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { useDebounced } from '../../lib/useDebounced';
import { cn, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';
import { AdminPage } from '../admin/AdminShell';
import { MobileEntryDialog } from './MobileEntryDialog';
import { ResultDialog, StaffImportDialog } from './StaffImportDialog';
import { JobTitlesCard, StaffOverwriteDialog, useJobTitles } from './OrgJobs';

const ORG_KEY = ['oa', 'org'] as const;
const ORG_PENDING_TYPES = ['oa_staff_import', 'oa_org_dept_create', 'oa_org_layout'] as const;
const localToday = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};

export function OrgSection() {
  const q = useQuery({ queryKey: ORG_KEY, queryFn: () => api.get<OrgOverview>('/api/oa/org') });
  const qc = useQueryClient();
  // 新建、改名以后岗位名马上跟着变（自建部门的名字记在 positions.ts，8.2.41）；登录信息里的那份等下次取会话再更新
  if (q.data) setCustomDepartmentNames(q.data.departments);
  // 结果待确认的批量开通按原内容重新提交、这一次才真的开通：回答里有临时密码，照样显示名单（Codex 审查 3568884）
  const [resent, setResent] = useState<StaffImportResult | null>(null);
  // 调整层级（2026-12-07）：占满整页宽度，部门名与每行的按钮都放得下
  const [arranging, setArranging] = useState(false);
  return (
    <AdminPage
      section="org"
      wide
      description="部门的新建、改名、上下级与主管，员工档案（工号、手机号、入职与离职）、批量开通账号。新建的部门自带「负责人」「员工」两个岗位；岗位体系里的部门不能删；办理离职会停用账号，考勤、审批等历史都保留。"
    >
      {/* OA-02 批量开通、WCP RD-04 新建部门没收到结果的：查回、按原内容重新提交或作废（Codex 审查 4acb976 的 P1） */}
      <ErpPendingPanel
        types={ORG_PENDING_TYPES}
        className="mb-4 space-y-2"
        onFound={(_op, ref) => {
          void qc.invalidateQueries({ queryKey: ORG_KEY });
          const r = ref.response as StaffImportResult | undefined;
          if (r?.accounts?.some((a) => a.temporaryPassword)) setResent(r);
        }}
      />
      {resent && <ResultDialog result={resent} onClose={() => setResent(null)} />}
      {q.isPending ? (
        <Skeleton className="h-64" />
      ) : q.isError && !q.data ? (
        <LoadFailed title="组织架构没有取回来" onRetry={() => q.refetch()} retrying={q.isFetching} />
      ) : arranging ? (
        <ArrangeTree org={q.data} onClose={() => setArranging(false)} />
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-5 xl:grid-cols-[minmax(0,360px)_minmax(0,1fr)]">
          <div className="space-y-5">
            <DepartmentTree org={q.data} onArrange={() => setArranging(true)} />
            <JobTitlesCard org={q.data} />
          </div>
          <EmployeeTable org={q.data} />
        </div>
      )}
    </AdminPage>
  );
}

/** 主管写成「姓名（工号 A001）」，没有工号只写姓名 */
const headText = (h: { name: string; empNo: string | null }) => (h.empNo ? `${h.name}（工号 ${h.empNo}）` : h.name);

function DepartmentTree({ org, onArrange }: { org: OrgOverview; onArrange: () => void }) {
  const [editing, setEditing] = useState<OrgDepartmentNode | 'new' | null>(null);
  const rows = useMemo(() => flattenOrgTree(org.departments), [org.departments]);
  return (
    <Card className="p-4" data-testid="org-tree">
      <h2 className="mb-3 flex flex-wrap items-center gap-2 text-[15px] font-semibold text-ink">
        <Building2 className="size-4 text-ink-3" />
        <span className="mr-auto">部门</span>
        <Button size="sm" variant="ghost" icon={<Move className="size-4" />} onClick={onArrange} data-testid="org-arrange">
          调整层级
        </Button>
        <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="org-dept-new">
          新建部门
        </Button>
      </h2>
      <ul className="space-y-1">
        {rows.map(({ dept: node, depth }) => (
          <li key={node.key} className="flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-paper" style={{ paddingLeft: 8 + depth * 18 }} data-testid={`org-dept-${node.key}`}>
            <div className="min-w-0 flex-1">
              <div className="truncate text-[14px] font-medium text-ink" data-testid={`org-dept-name-${node.key}`}>
                {node.name}
              </div>
              <div className="text-[12px] text-ink-3" data-testid={`org-dept-head-${node.key}`}>
                主管：{node.head ? headText(node.head) : '未设'}
                {node.head && !node.head.designated && <span>（按负责人岗位）</span>} · 在职 {node.memberCount} 人
              </div>
            </div>
            <Button size="sm" variant="ghost" onClick={() => setEditing(node)} data-testid={`org-dept-edit-${node.key}`}>
              编辑
            </Button>
          </li>
        ))}
      </ul>
      {editing && <DepartmentDialog dept={editing === 'new' ? null : editing} org={org} onClose={() => setEditing(null)} />}
    </Card>
  );
}

/**
 * 调整层级（店主 2026-12-07「需要支持在 WCP 模块进行手动分组更改，需要支持整组移动排布」）：
 * 拖一个部门放到另一个部门上 = 移到它下面（整组一起走）；每行还有上移、下移（同级排序）、升一级、降一级（放进上面那个同级部门）、「移到…」。
 * 改的是页面上的草稿，「保存」一次写整棵树（服务端核对上级存在、不成环、公司在最上面、岗位体系的部门要有上级，别人先改过就拒绝）
 */
function ArrangeTree({ org, onClose }: { org: OrgOverview; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  // 打开时的层级与版本一起定格（Codex 审查 #295 P1）：页面后台刷新拿到别人保存后的版本，也不能拿来配这份旧草稿提交，
  // 否则版本核对通过、把别人的调整整棵覆盖掉；用打开时的版本，别人先改过服务端就拒绝
  const [snapshot] = useState(() => ({
    initial: orgLayoutOf(org.departments),
    versions: Object.fromEntries(org.departments.map((d) => [d.key, d.version])) as Record<string, number>,
  }));
  const initial = snapshot.initial;
  const [draft, setDraft] = useState<OrgLayoutItem[]>(initial);
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const byKey = useMemo(() => new Map(org.departments.map((d) => [d.key, d])), [org.departments]);
  const rows = useMemo(() => flattenOrgTree(draft.map((d) => ({ ...d, name: byKey.get(d.key)?.name ?? d.key }))), [draft, byKey]);
  const parentBefore = new Map(initial.map((d) => [d.key, d.parentKey]));
  const moved = draft.filter((d) => parentBefore.get(d.key) !== d.parentKey);
  const dirty = draft.some((d, i) => d.key !== initial[i]?.key || d.parentKey !== initial[i]?.parentKey);
  const apply = (key: string, how: Parameters<typeof moveOrgDept>[2]) => {
    // 保存请求在路上时草稿锁住，不改（R37）
    if (saving) return;
    const r = moveOrgDept(draft, key, how);
    if (typeof r === 'string') setError(r);
    else {
      setError(null);
      setDraft(r);
    }
  };
  const session = useSession();
  // 上一次保存结果待确认时先不能再存（页面上方查回、按原内容重新提交或作废）
  const pending = useErpPending(['oa_org_layout']);
  const save = async () => {
    if (pending.length) return setError('上一次调整层级结果待确认：请先在页面上方查回、按原内容重新提交或作废');
    setSaving(true);
    setError(null);
    // 带操作编号（Codex 审查 #295 P1）：先存本机并读回核对（存不了就不发），没收到结果时记在页面上方，查回、原样重提或确认作废
    const clientKey = uuid();
    try {
      const next = await sendErpOp<OrgOverview>({
        key: clientKey,
        type: 'oa_org_layout',
        url: '/api/oa/org/layout',
        method: 'PUT',
        body: {
          clientKey,
          items: flattenOrgTree(draft.map((d) => ({ ...d, name: '' }))).map(({ dept }) => ({ key: dept.key, parentKey: dept.parentKey })),
          versions: snapshot.versions,
        },
        summary: moved.length ? `调整组织架构层级：移动 ${moved.map((d) => `「${byKey.get(d.key)?.name ?? d.key}」`).join('、')}` : '调整组织架构的部门顺序',
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      qc.setQueryData(ORG_KEY, next);
      toast({ tone: 'success', title: moved.length ? `已调整层级：移动了 ${moved.length} 个部门` : '已保存部门顺序' });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        // 原请求记在本机：页面上方查回、按原内容重新提交或确认作废；草稿不再留着改（免得和在途的那次冲突）
        toast({ tone: 'info', title: '调整层级结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，先不要再调整' });
        onClose();
      } else setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card className="mx-auto max-w-3xl p-4" data-testid="org-arrange-tree">
      <h2 className="mb-1 flex flex-wrap items-center gap-2 text-[15px] font-semibold text-ink">
        <Move className="size-4 text-ink-3" />
        <span className="mr-auto">调整层级</span>
        <Button size="sm" variant="ghost" disabled={saving} onClick={onClose} data-testid="org-arrange-cancel">
          放弃
        </Button>
        <Button size="sm" variant="primary" loading={saving} disabled={!dirty || pending.length > 0} onClick={save} data-testid="org-arrange-save">
          保存
        </Button>
      </h2>
      <p className="mb-3 text-[12.5px] text-ink-3">
        把一个部门拖到另一个部门上，就整组移到它下面；也可以用每行的按钮上移、下移、升一级、降一级，或「移到…」。保存以后通讯录、审批找主管都按新的层级。
        {moved.length > 0 && <span className="ml-1 font-semibold text-ink-2">已移动 {moved.length} 个部门</span>}
      </p>
      {pending.length > 0 && <Notice tone="warning" title="上一次调整层级结果待确认：请先在页面上方处理，再保存新的调整" className="mb-3" />}
      {error && <Notice tone="error" title={error} className="mb-3" />}
      <ul className="space-y-1">
        {rows.map(({ dept: node, depth }) => {
          const company = node.key === 'company';
          const changed = parentBefore.get(node.key) !== node.parentKey;
          return (
            <li
              key={node.key}
              draggable={!company && !saving}
              onDragStart={(e) => {
                setDragging(node.key);
                e.dataTransfer.effectAllowed = 'move';
                e.dataTransfer.setData('text/plain', node.key);
              }}
              onDragEnd={() => {
                setDragging(null);
                setOver(null);
              }}
              onDragOver={(e) => {
                if (!dragging || dragging === node.key) return;
                e.preventDefault();
                setOver(node.key);
              }}
              onDragLeave={() => setOver((o) => (o === node.key ? null : o))}
              onDrop={(e) => {
                e.preventDefault();
                const key = dragging ?? e.dataTransfer.getData('text/plain');
                setDragging(null);
                setOver(null);
                if (key && key !== node.key) apply(key, { into: node.key });
              }}
              className={cn(
                'flex flex-wrap items-center gap-x-1.5 gap-y-1 rounded-md border px-2 py-1.5',
                over === node.key ? 'border-pine bg-pine-tint' : changed ? 'border-yuzu/50 bg-yuzu-soft/40' : 'border-transparent hover:bg-paper',
                dragging === node.key && 'opacity-50',
              )}
              style={{ marginLeft: depth * 18 }}
              data-testid={`org-arrange-${node.key}`}
            >
              <GripVertical className={cn('size-4 shrink-0', company ? 'text-ink-4' : 'cursor-grab text-ink-3')} aria-hidden />
              <span className="min-w-[8em] flex-1 truncate text-[14px] font-medium text-ink" data-testid={`org-arrange-name-${node.key}`}>
                {node.name}
              </span>
              {changed && <Badge tone="yuzu">已移动</Badge>}
              {!company && (
                <div className="flex items-center gap-1">
                  <IconBtn label={`上移「${node.name}」`} disabled={saving} onClick={() => apply(node.key, 'up')} testId={`org-arrange-up-${node.key}`}>
                    <ArrowUp className="size-4" />
                  </IconBtn>
                  <IconBtn label={`下移「${node.name}」`} disabled={saving} onClick={() => apply(node.key, 'down')} testId={`org-arrange-down-${node.key}`}>
                    <ArrowDown className="size-4" />
                  </IconBtn>
                  <IconBtn label={`「${node.name}」升一级`} disabled={saving} onClick={() => apply(node.key, 'outdent')} testId={`org-arrange-out-${node.key}`}>
                    <IndentDecrease className="size-4" />
                  </IconBtn>
                  <IconBtn label={`「${node.name}」降一级（放进上面那个部门）`} disabled={saving} onClick={() => apply(node.key, 'indent')} testId={`org-arrange-in-${node.key}`}>
                    <IndentIncrease className="size-4" />
                  </IconBtn>
                  <Select
                    value=""
                    disabled={saving}
                    fullWidth={false}
                    className="h-8 w-24 text-[12.5px]"
                    aria-label={`把「${node.name}」移到…`}
                    onChange={(e) => e.target.value && apply(node.key, { into: e.target.value })}
                    data-testid={`org-arrange-move-${node.key}`}
                  >
                    <option value="">移到…</option>
                    {rows
                      .filter(({ dept: d }) => d.key !== node.key && d.key !== node.parentKey)
                      .map(({ dept: d, depth: dd }) => (
                        <option key={d.key} value={d.key}>
                          {'　'.repeat(dd)}
                          {d.name}
                        </option>
                      ))}
                  </Select>
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

function IconBtn({ label, onClick, testId, children, disabled }: { label: string; onClick: () => void; testId: string; children: React.ReactNode; disabled?: boolean }) {
  return (
    <button
      type="button"
      disabled={disabled}
      title={label}
      aria-label={label}
      onClick={onClick}
      className="tap relative flex size-8 items-center justify-center rounded-md text-ink-3 hover:bg-paper-2 hover:text-ink disabled:opacity-40"
      data-testid={testId}
    >
      {children}
    </button>
  );
}

/** 新建（dept 为空）或编辑一个部门：名称、上级部门、指定主管；新建的部门可以删 */
function DepartmentDialog({ dept, org, onClose }: { dept: OrgDepartmentNode | null; org: OrgOverview; onClose: () => void }) {
  const [name, setName] = useState(dept?.name ?? '');
  const [parentKey, setParentKey] = useState<string>(dept ? (dept.parentKey ?? '') : 'company');
  const initialHead = dept?.headStaffId ? org.employees.find((e) => e.staffId === dept.headStaffId) : undefined;
  const [head, setHead] = useState<{ staffId: number; name: string; empNo: string | null } | null>(
    dept?.headStaffId ? { staffId: dept.headStaffId, name: initialHead?.name ?? dept.head?.name ?? `#${dept.headStaffId}`, empNo: initialHead?.empNo ?? null } : null,
  );
  const [confirmDelete, setConfirmDelete] = useState(false);
  const { saving, run } = useOrgWrite(onClose);
  const session = useSession();
  // 上一次新建部门结果待确认：先在页面上方查回、按原内容重新提交或作废，再新建（AGENTS.md「结果待确认」）
  const pendingCreate = useErpPending(['oa_org_dept_create']);
  const createBlocked = !dept && pendingCreate.length > 0;
  // 上级部门的候选：按树排、缩进；编辑时去掉自己和自己下面的部门（服务端照样拦成环）
  const tree = useMemo(() => flattenOrgTree(org.departments), [org.departments]);
  const below = useMemo(() => {
    const out = new Set<string>();
    if (!dept) return out;
    out.add(dept.key);
    let grew = true;
    while (grew) {
      grew = false;
      for (const d of org.departments) {
        if (d.parentKey && out.has(d.parentKey) && !out.has(d.key)) {
          out.add(d.key);
          grew = true;
        }
      }
    }
    return out;
  }, [dept, org.departments]);
  const company = dept?.key === 'company';
  // 岗位体系的部门（公司除外）照旧要有上级；新建的部门可以是顶级
  const mayBeTop = !dept || !dept.builtin || company;
  const trimmed = name.trim();
  const save = () =>
    run(
      async () => {
        const body = { name: trimmed, parentKey: parentKey || null, headStaffId: head?.staffId ?? null };
        if (dept) return api.put<OrgOverview>(`/api/oa/org/departments/${dept.key}`, { ...body, version: dept.version });
        // 新建带操作编号（Codex 审查 4acb976 的 P1）：先存本机并读回核对（存不了就不发），没收到结果时记在页面上方，
        // 查回、按原内容重新提交（同一编号只建一个）或确认作废；每点一次「新建」是一个新编号
        const clientKey = uuid();
        const r = await sendErpOp<{ key: string | null; org: OrgOverview }>({
          key: clientKey,
          type: 'oa_org_dept_create',
          url: '/api/oa/org/departments',
          body: { ...body, clientKey },
          summary: `新建部门「${trimmed}」`,
          staffName: session.staff.displayName,
          staffId: session.staff.id,
        });
        return r.org;
      },
      dept ? `已保存「${trimmed}」` : `已新建「${trimmed}」`,
      dept ? undefined : { title: '新建部门结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，不要另建一个同样的部门' },
    );
  const remove = () => dept && run(() => api.post<OrgOverview>(`/api/oa/org/departments/${dept.key}/delete`, { version: dept.version }), `已删除「${dept.name}」`);
  return (
    <Dialog
      open
      onClose={onClose}
      title={dept ? `编辑部门：${dept.name}` : '新建部门'}
      footer={
        <>
          {dept && !dept.builtin && (
            <Button variant="ghost" className="mr-auto text-clay" onClick={() => setConfirmDelete(true)} disabled={saving} data-testid="org-dept-delete">
              删除部门
            </Button>
          )}
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} disabled={!trimmed || createBlocked} onClick={save} data-testid="org-dept-save">
            {dept ? '保存' : '新建'}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {createBlocked && (
          <Notice tone="warning" title="上一次新建部门结果待确认" data-testid="org-dept-create-blocked">
            请先关掉这个窗口，在页面上方查回、按原内容重新提交或作废，再新建。
          </Notice>
        )}
        <Field label="部门名称" htmlFor="org-dept-name" hint="必填，不能和别的部门重名">
          <Input id="org-dept-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={ORG_DEPT_NAME_MAX} data-autofocus data-testid="org-dept-name" />
        </Field>
        <Field label="上级部门" htmlFor="org-parent" hint={company ? '公司在最上面，没有上级' : '不能选自己或自己下面的部门'}>
          <Select id="org-parent" value={parentKey} disabled={company} onChange={(e) => setParentKey(e.target.value)} data-testid="org-dept-parent">
            {mayBeTop && <option value="">（无，作为顶级部门）</option>}
            {tree
              .filter(({ dept: d }) => !below.has(d.key))
              .map(({ dept: d, depth }) => (
                <option key={d.key} value={d.key}>
                  {'　'.repeat(depth)}
                  {d.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="指定主管" hint="不指定时按本部门在职的负责人岗位自动取；审批的「本部门主管」从这里取">
          <HeadPicker value={head} onChange={setHead} />
        </Field>
        {dept?.builtin && <p className="text-[12px] text-ink-3">这是岗位体系里的部门（下设岗位，员工按岗位归属），可以改名、换上级，不能删。</p>}
        {!dept?.builtin && (
          <p className="text-[12px] text-ink-3" data-testid="org-dept-positions-hint">
            {dept ? '这个部门' : '新建的部门'}下设「{name.trim() || '部门'}负责人」「{name.trim() || '部门'}员工」两个岗位：在「员工账号」里选部门、岗位给人开账号；岗位的权限在「岗位权限 →
            分部门岗位职权配置」里改。
          </p>
        )}
        {confirmDelete && dept && (
          <Notice tone="error" title={`删除「${dept.name}」？`} data-testid="org-dept-delete-confirm">
            <p>只有没有子部门、没有账号用它的岗位（含停用的）的部门能删；两个岗位与它们的权限一起删，不能恢复。</p>
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="secondary" onClick={() => setConfirmDelete(false)}>
                不删了
              </Button>
              <Button size="sm" variant="danger" loading={saving} onClick={remove} data-testid="org-dept-delete-go">
                确认删除
              </Button>
            </div>
          </Notice>
        )}
      </div>
    </Dialog>
  );
}

/** 选主管（WCP RD-04）：按姓名 / 工号 / 账号在服务端搜（停 300 毫秒才搜），单选；选错了重选或清空 */
function HeadPicker({
  value,
  onChange,
}: {
  value: { staffId: number; name: string; empNo: string | null } | null;
  onChange: (v: { staffId: number; name: string; empNo: string | null } | null) => void;
}) {
  const [text, setText] = useState('');
  const q = useDebounced(text.trim(), 300);
  const hits = useQuery({
    queryKey: [...ORG_KEY, 'staff-search', q],
    queryFn: () => api.get<OrgStaffHit[]>(`/api/oa/org/staff-search?${new URLSearchParams({ q }).toString()}`),
    placeholderData: keepPreviousData,
  });
  return (
    <div className="space-y-2" data-testid="org-head-picker">
      <div className="flex flex-wrap items-center gap-2 rounded-md border border-line bg-paper px-3 py-2 text-[13px]" data-testid="org-head-current">
        {value ? (
          <>
            <span className="font-semibold text-ink">{headText(value)}</span>
            <Button size="sm" variant="ghost" icon={<X className="size-4" />} onClick={() => onChange(null)} data-testid="org-head-clear">
              清空
            </Button>
          </>
        ) : (
          <span className="text-ink-3">按负责人岗位自动取</span>
        )}
      </div>
      <div className="relative">
        <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
        <Input value={text} onChange={(e) => setText(e.target.value)} placeholder="搜姓名或工号" className="pl-9" maxLength={40} aria-label="搜主管：姓名或工号" data-testid="org-head-search" />
      </div>
      <ul className="max-h-52 divide-y divide-line/70 overflow-y-auto rounded-md border border-line" data-testid="org-head-options">
        {hits.isPending ? (
          <li className="px-3 py-2 text-[13px] text-ink-3">正在搜…</li>
        ) : hits.isError && !hits.data ? (
          <li className="px-3 py-2 text-[13px] text-clay">没有取回来：{errorMessage(hits.error)}</li>
        ) : hits.data?.length === 0 ? (
          <li className="px-3 py-2 text-[13px] text-ink-3">没有找到在职员工</li>
        ) : (
          hits.data?.map((h) => (
            <li key={h.staffId}>
              <button
                type="button"
                className={cn('tap relative flex w-full flex-wrap items-baseline gap-x-2 px-3 py-2 text-left text-[13px] hover:bg-paper-2', value?.staffId === h.staffId && 'bg-pine-soft')}
                onClick={() => onChange({ staffId: h.staffId, name: h.name, empNo: h.empNo })}
                data-testid={`org-head-option-${h.staffId}`}
              >
                <span className="font-semibold text-ink">{h.name}</span>
                <span className="text-ink-3">工号 {h.empNo ?? '—'}</span>
                <span className="text-ink-3">{[h.departmentName, h.positionTitle].filter(Boolean).join(' · ') || '未分部门'}</span>
              </button>
            </li>
          ))
        )}
      </ul>
    </div>
  );
}

type StatusFilter = 'active' | 'left' | 'all';

function EmployeeTable({ org }: { org: OrgOverview }) {
  const [status, setStatus] = useState<StatusFilter>('active');
  const [dept, setDept] = useState<string>('');
  const [keyword, setKeyword] = useState('');
  const [editing, setEditing] = useState<EmployeeProfile | null>(null);
  const [leaving, setLeaving] = useState<EmployeeProfile | null>(null);
  const [rehiring, setRehiring] = useState<EmployeeProfile | null>(null);
  const [importing, setImporting] = useState(false);
  const [overwriting, setOverwriting] = useState(false);
  const [entry, setEntry] = useState(false);
  const kw = keyword.trim().toLowerCase();
  const rows = org.employees.filter(
    (e) =>
      (status === 'all' || e.status === status) &&
      (!dept || e.department === dept) &&
      (!kw || e.name.toLowerCase().includes(kw) || e.username.includes(kw) || (e.empNo ?? '').toLowerCase().includes(kw) || (e.phone ?? '').includes(kw)),
  );
  const columns: DataColumn<EmployeeProfile>[] = [
    {
      key: 'name',
      header: '姓名',
      cell: (e) => (
        <div>
          <div className="font-medium text-ink">{e.name}</div>
          <div className="text-[12px] text-ink-3">{e.username}</div>
        </div>
      ),
    },
    { key: 'dept', header: '部门 / 岗位', cell: (e) => <span>{e.position ? positionLabel(e.position) : (org.departments.find((d) => d.key === e.department)?.name ?? '未分部门')}</span> },
    { key: 'job', header: '职位 / 职级', cell: (e) => [e.jobTitleName, e.grade].filter(Boolean).join(' · ') || '—' },
    { key: 'empNo', header: '工号', cell: (e) => e.empNo ?? '—' },
    { key: 'phone', header: '手机号', cell: (e) => e.phone ?? '—' },
    { key: 'hire', header: '入职日期', cell: (e) => e.hireDate ?? '—' },
    {
      key: 'status',
      header: '状态',
      cell: (e) => (
        <div className="flex flex-wrap gap-1">
          <Badge tone={e.status === 'active' ? 'pine' : 'ember'}>{EMPLOYMENT_STATUS_LABELS[e.status]}</Badge>
          {e.status === 'left' && e.leaveDate && <span className="text-[12px] text-ink-3">{e.leaveDate}</span>}
          {e.status === 'active' && !e.active && <Badge tone="neutral">账号停用</Badge>}
        </div>
      ),
    },
    {
      key: 'ops',
      header: '',
      align: 'right',
      cell: (e) => (
        <div className="flex justify-end gap-1">
          <Button size="sm" variant="secondary" onClick={() => setEditing(e)} data-testid={`org-emp-edit-${e.username}`}>
            编辑档案
          </Button>
          {e.status === 'active' ? (
            <Button size="sm" variant="ghost" onClick={() => setLeaving(e)} data-testid={`org-emp-leave-${e.username}`}>
              办理离职
            </Button>
          ) : (
            <Button size="sm" variant="ghost" onClick={() => setRehiring(e)} data-testid={`org-emp-rehire-${e.username}`}>
              办理复职
            </Button>
          )}
        </div>
      ),
    },
  ];
  return (
    <Card className="p-4">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-auto text-[15px] font-semibold text-ink">员工档案</h2>
        <Button size="sm" variant="secondary" icon={<QrIcon className="size-4" />} onClick={() => setEntry(true)} data-testid="org-mobile-entry">
          手机端入口
        </Button>
        <Button size="sm" variant="secondary" icon={<UserPlus className="size-4" />} onClick={() => setImporting(true)} data-testid="org-import">
          批量开通
        </Button>
        <Button size="sm" variant="secondary" icon={<FileUp className="size-4" />} onClick={() => setOverwriting(true)} data-testid="org-overwrite">
          导入覆盖
        </Button>
        <Segmented<StatusFilter>
          value={status}
          onChange={setStatus}
          size="sm"
          ariaLabel="在职状态"
          options={[
            { value: 'active', label: '在职' },
            { value: 'left', label: '离职' },
            { value: 'all', label: '全部' },
          ]}
        />
        <Select value={dept} onChange={(e) => setDept(e.target.value)} fullWidth={false} aria-label="部门" data-testid="org-emp-dept">
          <option value="">全部部门</option>
          {flattenOrgTree(org.departments).map(({ dept: d, depth }) => (
            <option key={d.key} value={d.key}>
              {'　'.repeat(depth)}
              {d.name}
            </option>
          ))}
        </Select>
        <div className="relative w-full sm:w-56">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
          <Input value={keyword} onChange={(e) => setKeyword(e.target.value)} placeholder="姓名、工号、手机号" className="pl-9" aria-label="搜索员工" data-testid="org-emp-search" />
        </div>
      </div>
      <DataTable columns={columns} rows={rows} rowKey={(e) => e.staffId} variant="plain" empty="没有符合条件的员工" testId="org-employees" />
      {editing && <ProfileDialog emp={editing} onClose={() => setEditing(null)} />}
      {leaving && <LeaveDialog emp={leaving} onClose={() => setLeaving(null)} />}
      {rehiring && <RehireDialog emp={rehiring} onClose={() => setRehiring(null)} />}
      {importing && <StaffImportDialog onClose={() => setImporting(false)} />}
      {overwriting && (
        <StaffOverwriteDialog
          onClose={() => setOverwriting(false)}
          onOpenImport={() => {
            setOverwriting(false);
            setImporting(true);
          }}
        />
      )}
      {entry && <MobileEntryDialog onClose={() => setEntry(false)} />}
    </Card>
  );
}

/**
 * 改部门、改档案、办离职、办复职共用：带着版本提交，成功后用返回的整份组织架构刷新。
 * 这几样都是改已有的记录、带版本（与巡场场所、券、设备的编辑同一个做法）：
 *   · 结果不明（超时、断网、服务器出错，可能已经改上了）：不当失败处理——关掉对话框、重新载入，提示核对后再改；
 *     原样再提交也不会改两遍（版本已经变了会被拒），所以不需要另记操作编号；
 *   · 别人先改过（版本对不上）：同样关掉、载入最新的；
 *   · 其余被明确拒绝的（工号重复等）：对话框留着，改了再提交。
 * 新建部门不是改已有的记录（重提会再建一个）：带操作编号走「结果待确认」（sendErpOp，Codex 审查 4acb976 的 P1），
 * 结果不明时提示到页面上方处理（uncertain 给提示文字）；本机存不了记录（ErpPendingStoreError）时没发请求，对话框留着。
 */
function useOrgWrite(onDone: () => void) {
  const qc = useQueryClient();
  const toast = useToast();
  const [saving, setSaving] = useState(false);
  const run = async (send: () => Promise<OrgOverview>, ok: string, uncertain?: { title: string; body: string }) => {
    setSaving(true);
    try {
      qc.setQueryData(ORG_KEY, await send());
      toast({ tone: 'success', title: ok });
      onDone();
    } catch (err) {
      if (err instanceof UncertainError) {
        toast(uncertain ? { tone: 'info', ...uncertain } : { tone: 'info', title: `${err.message}，不确定有没有保存上`, body: '已重新载入，请核对这一行是不是已经改好，没改上再重新办理' });
        onDone();
      } else if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') {
        toast({ tone: 'info', title: errorMessage(err), body: '已载入最新内容，请核对后再改' });
        onDone();
      } else toast({ tone: 'error', title: errorMessage(err) });
      void qc.invalidateQueries({ queryKey: ORG_KEY });
    } finally {
      setSaving(false);
    }
  };
  return { saving, run };
}

function ProfileDialog({ emp, onClose }: { emp: EmployeeProfile; onClose: () => void }) {
  const [empNo, setEmpNo] = useState(emp.empNo ?? '');
  const [phone, setPhone] = useState(emp.phone ?? '');
  const [hireDate, setHireDate] = useState(emp.hireDate ?? '');
  const [jobTitleId, setJobTitleId] = useState(emp.jobTitleId ? String(emp.jobTitleId) : '');
  const [grade, setGrade] = useState(emp.grade ?? '');
  const jobs = useJobTitles();
  const { saving, run } = useOrgWrite(onClose);
  const save = () =>
    run(
      () =>
        api.put<OrgOverview>(`/api/oa/employees/${emp.staffId}/profile`, {
          empNo: empNo.trim() || null,
          phone: phone.trim() || null,
          hireDate: hireDate || null,
          // 职位字典没取回来时不动原来的职位
          ...(jobs.data ? { jobTitleId: jobTitleId ? Number(jobTitleId) : null } : {}),
          grade: grade.trim(),
          version: emp.version,
        }),
      `已保存 ${emp.name} 的档案`,
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title={`员工档案：${emp.name}`}
      description="部门与岗位在「员工账号」里改。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={save} data-testid="org-profile-save">
            保存
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="工号" htmlFor="org-empno" hint="字母、数字、- 或 _，全店不重复">
          <Input id="org-empno" value={empNo} onChange={(e) => setEmpNo(e.target.value)} maxLength={20} data-testid="org-profile-empno" />
        </Field>
        <Field label="手机号" htmlFor="org-phone" hint="11 位">
          <Input id="org-phone" value={phone} onChange={(e) => setPhone(e.target.value)} inputMode="numeric" maxLength={11} data-testid="org-profile-phone" />
        </Field>
        <Field label="入职日期" htmlFor="org-hire">
          <Input id="org-hire" type="date" value={hireDate} onChange={(e) => setHireDate(e.target.value)} data-testid="org-profile-hire" />
        </Field>
        <Field label="职位" htmlFor="org-job" hint={jobs.isError ? '职位字典没取回来，可以先不改' : '在左边「职位字典」里加'}>
          <Select id="org-job" value={jobTitleId} onChange={(e) => setJobTitleId(e.target.value)} disabled={!jobs.data} data-testid="org-profile-job">
            <option value="">未设</option>
            {(jobs.data ?? [])
              .filter((j) => j.active || String(j.id) === jobTitleId)
              .map((j) => (
                <option key={j.id} value={j.id}>
                  {j.name}
                </option>
              ))}
          </Select>
        </Field>
        <Field label="职级" htmlFor="org-grade" hint="如 P3、主管级，可不填">
          <Input id="org-grade" value={grade} onChange={(e) => setGrade(e.target.value)} maxLength={20} data-testid="org-profile-grade" />
        </Field>
      </div>
    </Dialog>
  );
}

function LeaveDialog({ emp, onClose }: { emp: EmployeeProfile; onClose: () => void }) {
  const [leaveDate, setLeaveDate] = useState(localToday());
  const { saving, run } = useOrgWrite(onClose);
  const save = () => run(() => api.post<OrgOverview>(`/api/oa/employees/${emp.staffId}/leave`, { leaveDate, version: emp.version }), `已为 ${emp.name} 办理离职`);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`办理离职：${emp.name}`}
      description="账号会立即停用并退出登录；考勤、审批、工资条等历史都保留，可以随时办理复职。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="danger" loading={saving} onClick={save} data-testid="org-leave-confirm">
            确认离职
          </Button>
        </>
      }
    >
      <Field label="离职日期" htmlFor="org-leave-date">
        <Input id="org-leave-date" type="date" value={leaveDate} onChange={(e) => setLeaveDate(e.target.value)} data-testid="org-leave-date" />
      </Field>
    </Dialog>
  );
}

function RehireDialog({ emp, onClose }: { emp: EmployeeProfile; onClose: () => void }) {
  const { saving, run } = useOrgWrite(onClose);
  const save = () => run(() => api.post<OrgOverview>(`/api/oa/employees/${emp.staffId}/rehire`, { version: emp.version }), `已为 ${emp.name} 办理复职`);
  return (
    <Dialog
      open
      onClose={onClose}
      title={`办理复职：${emp.name}`}
      description="档案改回在职、清掉离职日期、账号重新启用（密码不变；忘了的在「员工账号」里重置）。"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" loading={saving} onClick={save} data-testid="org-rehire-confirm">
            确认复职
          </Button>
        </>
      }
    >
      <p className="text-[14px] text-ink-2">离职日期：{emp.leaveDate ?? '—'}</p>
    </Dialog>
  );
}
