// 饭卡名单：员工在员工小程序里开通的、人事对上 WCP 账号的、后台单个加、粘贴一批加；修改（工号、姓名、部门）与停用。
// 8.2.47 柚子饭堂网页与饭堂账号停用：不再有开通码、开通卡片、重新开通，也不再安排厨师、负责人（职责只看 WCP 岗位权限）。
// 写操作都是「原样重试不会重复」：结果不确定时刷新名单核对，或者原样再点一次（同一个工号、同一个版本号）。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Pencil, Plus, Search, UsersRound } from 'lucide-react';
import { displayPhone, type BatchPreviewRow, type CanteenEmployeeRow } from '@shared/canteen';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { relativeTime } from '../../lib/utils';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { DataTable } from '../../components/DataTable';
import { Badge, Button, Field, Input, Notice, Segmented, Select, Textarea } from '../../components/ui';
import { useToast } from '../../components/Toast';

type Filter = 'all' | 'linked' | 'unlinked' | 'inactive';
const uncertainHint = '结果不确定：刷新名单看看加上没有；原样再点一次也不会重复';

const useDepartments = () => useQuery({ queryKey: ['canteen', 'departments'], queryFn: () => api.get<{ id: number; name: string }[]>('/api/erp/canteen/departments') });

export function RosterTab() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: ['canteen', 'employees'], queryFn: () => api.get<CanteenEmployeeRow[]>('/api/erp/canteen/employees') });
  const [q, setQ] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [editing, setEditing] = useState<CanteenEmployeeRow | 'new' | null>(null);
  const [batch, setBatch] = useState(false);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['canteen'] });
  };
  const rows = useMemo(() => {
    const kw = q.trim().toUpperCase();
    return (list.data ?? []).filter((e) => {
      if (kw && !e.empNo.includes(kw) && !e.name.toUpperCase().includes(kw) && !(e.username ?? '').toUpperCase().includes(kw) && !(e.phone ?? '').includes(kw)) return false;
      if (filter === 'linked') return e.active && !!e.linkedStaff;
      if (filter === 'unlinked') return e.active && !e.linkedStaff;
      if (filter === 'inactive') return !e.active;
      return true;
    });
  }, [list.data, q, filter]);

  return (
    <div className="space-y-4" data-testid="canteen-roster">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-[200px] flex-1">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" />
          <Input className="pl-9" placeholder="搜工号、姓名、用户名或手机号" value={q} onChange={(e) => setQ(e.target.value)} aria-label="搜工号或姓名" />
        </div>
        <Segmented<Filter>
          size="sm"
          value={filter}
          onChange={setFilter}
          ariaLabel="筛选"
          options={[
            { value: 'all', label: '全部' },
            { value: 'linked', label: '对上 WCP 账号的' },
            { value: 'unlinked', label: '没对上的' },
            { value: 'inactive', label: '已停用' },
          ]}
        />
        <Button icon={<Plus className="size-4" />} onClick={() => setEditing('new')} data-testid="canteen-add">
          加一位
        </Button>
        <Button variant="secondary" icon={<UsersRound className="size-4" />} onClick={() => setBatch(true)} data-testid="canteen-batch">
          粘贴一批
        </Button>
      </div>

      <DataTable
        onPage
        tableClassName="min-w-[760px]"
        rows={list.isLoading ? undefined : rows}
        rowKey={(e) => e.id}
        rowClassName={(e) => (e.active ? undefined : 'text-ink-3')}
        rowTestId={(e) => `canteen-row-${e.empNo}`}
        empty={list.data?.length ? '没有符合条件的饭卡' : '名单还是空的'}
        emptyDescription="员工在员工小程序 → 工作台 → 柚子饭堂里「开通饭卡」就会出现在这里；也可以在这里单个加，或者把「工号 姓名 部门」一行一位粘贴进来（再请人事在「WCP 设置 → 员工小程序」里对上 WCP 账号）。"
        columns={[
          {
            key: 'employee',
            header: '员工',
            cell: (e) => (
              <div className="flex items-center gap-2.5">
                <span className="text-[22px]">{e.avatar}</span>
                <div>
                  <p className="flex items-center gap-1.5 font-semibold">
                    {e.name}
                    {e.source === 'self' && <Badge tone="lake">自己登记</Badge>}
                  </p>
                  <p className="num text-[12px] text-ink-3">
                    {e.empNo}
                    {e.username && e.username !== e.name && ` · 用户名 ${e.username}`}
                    {e.phone && ` · ${displayPhone(e.phone)}`}
                  </p>
                </div>
              </div>
            ),
          },
          { key: 'department', header: '部门', cell: (e) => e.department || <span className="text-ink-4">—</span> },
          {
            key: 'linked',
            header: 'WCP 账号',
            cell: (e) => (!e.active ? <Badge tone="neutral">已停用</Badge> : e.linkedStaff ? <Badge tone="pine">{e.linkedStaff}</Badge> : <Badge tone="clay">没对上</Badge>),
          },
          { key: 'lastSeen', header: '最近用过', cellClassName: 'text-ink-3', cell: (e) => (e.lastSeenAt ? relativeTime(e.lastSeenAt) : '—') },
          {
            key: 'actions',
            header: '操作',
            align: 'right',
            cell: (e) => (
              <div className="flex justify-end gap-1">
                <Button size="sm" variant="ghost" icon={<Pencil className="size-3.5" />} onClick={() => setEditing(e)} data-testid={`canteen-edit-${e.empNo}`}>
                  修改
                </Button>
              </div>
            ),
          },
        ]}
      />

      <EmployeeDialog
        open={editing !== null}
        row={editing === 'new' ? null : editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          setEditing(null);
          refresh();
        }}
      />
      <BatchDialog open={batch} onClose={() => setBatch(false)} onDone={refresh} />
    </div>
  );
}

function EmployeeDialog({ open, row, onClose, onSaved }: { open: boolean; row: CanteenEmployeeRow | null; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const departments = useDepartments();
  const [form, setForm] = useState({ empNo: '', name: '', departmentId: '' as string, active: true });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useResetOnOpen(open, () => {
    setError('');
    setForm(row ? { empNo: row.empNo, name: row.name, departmentId: row.departmentId ? String(row.departmentId) : '', active: row.active } : { empNo: '', name: '', departmentId: '', active: true });
  }, [row?.id]);

  const save = async () => {
    setBusy(true);
    setError('');
    const body = { empNo: form.empNo, name: form.name, departmentId: form.departmentId ? Number(form.departmentId) : null };
    try {
      if (row) {
        await api.put(`/api/erp/canteen/employees/${row.id}`, { ...body, active: form.active, version: row.version });
        toast({ tone: 'success', title: `${form.name} 改好了` });
        onSaved();
      } else {
        const r = await api.post<{ employee: CanteenEmployeeRow; created: boolean }>('/api/erp/canteen/employees', body);
        toast({ tone: 'success', title: r.created ? `加上了 ${r.employee.name}` : `${r.employee.name} 已经在名单里了` });
        onSaved();
      }
    } catch (e) {
      setError(e instanceof UncertainError ? uncertainHint : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={row ? `修改 ${row.name}` : '加一张饭卡'}
      description="饭卡是吃饭的身份，没有登录账号：员工用 WCP 账号在员工小程序里用它，请人事在「WCP 设置 → 员工小程序」里对上。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button onClick={() => void save()} loading={busy} disabled={!form.empNo.trim() || !form.name.trim()} data-testid="canteen-save-employee">
            {row ? '保存' : '加上'}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="工号" hint="字母、数字和短横线，例如 A012">
          <Input value={form.empNo} onChange={(e) => setForm({ ...form, empNo: e.target.value.toUpperCase() })} maxLength={16} data-autofocus aria-label="工号" />
        </Field>
        <Field label="姓名">
          <Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} maxLength={16} aria-label="姓名" />
        </Field>
        <Field label="部门" className="sm:col-span-2">
          <Select value={form.departmentId} onChange={(e) => setForm({ ...form, departmentId: e.target.value })} aria-label="部门">
            <option value="">（不填）</option>
            {departments.data?.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
        {row && (
          <Field label="状态" className="sm:col-span-2" hint={form.active ? undefined : '停用后马上失效：他手机上的饭卡码不能用了'}>
            <Segmented<'on' | 'off'>
              value={form.active ? 'on' : 'off'}
              onChange={(v) => setForm({ ...form, active: v === 'on' })}
              ariaLabel="状态"
              options={[
                { value: 'on', label: '在用' },
                { value: 'off', label: '停用' },
              ]}
            />
          </Field>
        )}
      </div>
      {error && (
        <Notice tone="error" className="mt-4">
          {error}
        </Notice>
      )}
    </Dialog>
  );
}

function BatchDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const [text, setText] = useState('');
  const [rows, setRows] = useState<BatchPreviewRow[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (apply: boolean) => {
    setBusy(true);
    setError('');
    try {
      const r = await api.post<{ rows: BatchPreviewRow[]; created: number }>('/api/erp/canteen/employees/batch', { text, apply });
      setRows(r.rows);
      if (apply) {
        toast({ tone: 'success', title: `加上了 ${r.created} 位`, body: '请人事在「WCP 设置 → 员工小程序」里对上 WCP 账号' });
        onDone();
        setText('');
        setRows(null);
        onClose();
      }
    } catch (e) {
      setError(e instanceof UncertainError ? uncertainHint : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const fresh = rows?.filter((r) => r.status === 'new').length ?? 0;
  const bad = rows?.filter((r) => r.status === 'error').length ?? 0;
  return (
    <Dialog
      open={open}
      onClose={onClose}
      width="max-w-2xl"
      title="粘贴一批员工"
      description="一行一位：工号 姓名 部门（用空格、Tab 或逗号隔开；部门可以不写，要和已有的部门同名）。都加成普通员工。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button variant="secondary" onClick={() => void run(false)} loading={busy && !rows} disabled={!text.trim()} data-testid="canteen-batch-preview">
            预览
          </Button>
          <Button onClick={() => void run(true)} loading={busy && !!rows} disabled={!rows || bad > 0 || fresh === 0} data-testid="canteen-batch-apply">
            加进名单（{fresh} 位）
          </Button>
        </>
      }
    >
      <Textarea
        rows={7}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          setRows(null);
        }}
        placeholder={'A001 小林 前厅\nA002 小周 后厨\nB013 阿美'}
        className="font-mono text-[13px]"
        aria-label="名单"
      />
      {error && (
        <Notice tone="error" className="mt-3">
          {error}
        </Notice>
      )}
      {rows && (
        <DataTable
          hideHeader
          className="mt-3 max-h-64 overflow-y-auto"
          rows={rows}
          rowKey={(r) => r.line}
          rowClassName={(r) => (r.status === 'error' ? 'bg-clay-soft/40' : undefined)}
          columns={[
            { key: 'line', header: '行', className: 'w-10', cellClassName: 'num text-ink-3', cell: (r) => r.line },
            { key: 'empNo', header: '工号', cellClassName: 'num font-semibold', cell: (r) => r.empNo },
            { key: 'name', header: '姓名', cell: (r) => r.name },
            { key: 'department', header: '部门', cellClassName: 'text-ink-3', cell: (r) => r.department },
            {
              key: 'status',
              header: '结果',
              align: 'right',
              cell: (r) =>
                r.status === 'new' ? (
                  <Badge tone="pine">新加</Badge>
                ) : r.status === 'same' ? (
                  <Badge tone="neutral">已有，跳过</Badge>
                ) : (
                  <span className="text-[12.5px] font-semibold text-clay">{r.message}</span>
                ),
            },
          ]}
        />
      )}
    </Dialog>
  );
}
