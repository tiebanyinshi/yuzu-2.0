import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { registryOf } from '@shared/device-registry';
import { DEVICE_CONNECTION_LABELS, DEVICE_ERROR_LABELS, DEVICE_KIND_LABELS, isWebUsbPrinter, NETWORK_CONNECTIONS, type Device } from '@shared/devices';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, Select } from '../../components/ui';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { StatusBadge } from '../devices/DevicesPage';
import { optionList } from './formParts';

function item(d: Device) {
  const r = registryOf(d);
  const department = r?.department || '未填部门';
  const category = r?.category || (r?.only ? d.name : DEVICE_KIND_LABELS[d.kind]);
  const state = r?.pending ? 'pending' : d.enabled ? 'active' : 'disabled';
  return { d, r, department, category, state };
}
type Entry = ReturnType<typeof item>;
const distinct = (values: string[]) => [...new Set(values)].sort((a, b) => a.localeCompare(b, 'zh'));
const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');
const secondary = (text?: string | null) => (text ? <div className="mt-0.5 text-[12px] text-ink-3">{text}</div> : null);

export function DeviceRegister({ devices, onEdit, onChange }: { devices: Device[]; onEdit: (d: Device) => void; onChange: () => void }) {
  const toast = useToast();
  const [query, setQuery] = useState('');
  const [dept, setDept] = useState('');
  const [category, setCategory] = useState('');
  const [status, setStatus] = useState('');
  const [trash, setTrash] = useState(false);
  const [target, setTarget] = useState<Device | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const removed = devices.filter((d) => d.options.archived);
  const entries = devices.filter((d) => !d.options.archived).map(item);
  const visible = entries.filter((x) => (status ? x.state === status : x.state !== 'disabled'));
  const keyword = normalize(query);
  const rows = visible.filter(({ d, r, department, category: kind }) => {
    if ((dept && department !== dept) || (category && kind !== category)) return false;
    return (
      !keyword ||
      [d.code, d.name, d.brand, d.model, department, kind, d.area, d.note, d.host, r?.location, r?.userDepartment, r?.purpose, r?.source?.model, r?.source?.brand].some(
        (v) => v && normalize(v).includes(keyword),
      )
    );
  });
  rows.sort((a, b) => a.department.localeCompare(b.department, 'zh') || a.d.code.localeCompare(b.d.code, 'en', { numeric: true }));
  const ask = (d: Device) => {
    setTarget(d);
    setError('');
  };
  const restore = !!target?.options.archived;
  const confirm = async () => {
    if (!target || busy) return;
    setBusy(true);
    setError('');
    try {
      await api.post(`/api/devices/${target.id}/enabled`, { action: restore ? 'restore' : 'remove', enabled: restore, expectedVersion: target.version });
      toast({ tone: 'success', title: `已${restore ? '恢复' : '删除'}设备 ${target.code}` });
      setTarget(null);
      if (restore && removed.length === 1) setTrash(false);
      onChange();
    } catch (e) {
      setError(e instanceof UncertainError ? '结果待确认，请关闭后刷新登记表核对。' : errorMessage(e));
      onChange();
    } finally {
      setBusy(false);
    }
  };

  const columns: DataColumn<Entry>[] = [
    {
      key: 'code',
      header: '设备编号 / 名称',
      className: 'min-w-36',
      cell: ({ d }) => (
        <>
          <b className="font-mono text-pine">{d.code}</b>
          <div className="mt-0.5">{d.name}</div>
        </>
      ),
    },
    {
      key: 'department',
      header: '归属部门 / 使用部门',
      className: 'min-w-36',
      cell: ({ department, r }) => (
        <>
          <b>{department}</b>
          {secondary(r?.userDepartment && r.userDepartment !== department ? `使用 · ${r.userDepartment}` : null)}
        </>
      ),
    },
    {
      key: 'model',
      header: '类别 / 品牌型号',
      className: 'min-w-32',
      cell: ({ d, category }) => (
        <>
          {category}
          {secondary([d.brand, d.model].filter(Boolean).join(' '))}
        </>
      ),
    },
    {
      key: 'location',
      header: '存放位置 / 用途',
      className: 'min-w-32',
      cell: ({ r }) => (
        <>
          {r?.location || '—'}
          {secondary(r?.purpose)}
        </>
      ),
    },
    {
      key: 'connection',
      header: '区域 / 接法',
      className: 'min-w-28',
      cell: ({ d, r }) => (
        <>
          {d.area}
          {!r?.only &&
            secondary(
              [
                isWebUsbPrinter(d) ? '浏览器 USB 直连' : DEVICE_CONNECTION_LABELS[d.connection],
                NETWORK_CONNECTIONS.includes(d.connection) ? (d.host ? `${d.host}:${d.port}` : '没填 IP') : d.hostDeviceCode,
                d.bridgeKey,
              ]
                .filter(Boolean)
                .join(' · '),
            )}
        </>
      ),
    },
    {
      key: 'state',
      header: '状态',
      className: 'min-w-24',
      cell: ({ d, r }) =>
        r?.pending ? (
          <Badge tone="clay">{r.pending}</Badge>
        ) : r?.only && d.enabled ? (
          <Badge tone="neutral">仅登记</Badge>
        ) : (
          <>
            <StatusBadge device={d} />
            {d.enabled && d.statusCode && secondary(DEVICE_ERROR_LABELS[d.statusCode])}
          </>
        ),
    },
    {
      key: 'manage',
      header: '操作',
      align: 'right',
      className: 'w-36',
      cell: ({ d }) => (
        <div className="flex items-center justify-end gap-2">
          <Button size="sm" variant="ghost" icon={<Pencil className="size-4" />} onClick={() => onEdit(d)} data-testid={`device-edit-${d.code}`}>
            修改
          </Button>
          <Button size="sm" variant="ghost" className="text-clay" onClick={() => ask(d)} data-testid={`device-remove-${d.code}`}>
            删除
          </Button>
        </div>
      ),
    },
  ];

  return (
    <Card className="@container min-w-0 space-y-3 p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="查找设备"
          placeholder="编号、名称、品牌型号、部门或位置"
          className="min-w-0 flex-1 basis-64"
          data-testid="device-search"
        />
        <Select
          fullWidth={false}
          className="min-w-0 max-w-full flex-1 basis-32"
          value={dept}
          onChange={(e) => setDept(e.target.value)}
          aria-label="按归属部门筛选"
          data-testid="device-department-filter"
        >
          <option value="">全部部门</option>
          {optionList(distinct([...entries.map((x) => x.department), dept].filter(Boolean)), (v) => [v, `${v}（${visible.filter((x) => x.department === v).length}）`])}
        </Select>
        <Select fullWidth={false} className="min-w-0 max-w-full flex-1 basis-32" value={category} onChange={(e) => setCategory(e.target.value)} aria-label="按设备类别筛选">
          <option value="">全部类别</option>
          {distinct([...entries.map((x) => x.category), category].filter(Boolean)).map((v) => (
            <option key={v}>{v}</option>
          ))}
        </Select>
        <Select
          fullWidth={false}
          className="min-w-0 max-w-full flex-1 basis-32"
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label="按登记状态筛选"
          data-testid="device-status-filter"
        >
          <option value="">在册（{entries.filter((x) => x.state !== 'disabled').length}）</option>
          <option value="active">已启用（{entries.filter((x) => x.state === 'active').length}）</option>
          <option value="pending">待确认（{entries.filter((x) => x.state === 'pending').length}）</option>
          <option value="disabled">已停用（{entries.filter((x) => x.state === 'disabled').length}）</option>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-3">
        <b className="text-ink" data-testid="device-filter-count">
          {dept || '全部部门'} · {rows.length} 台
        </b>
        {rows.some((x) => x.r?.pending) && <span>含 {rows.filter((x) => x.r?.pending).length} 台待确认</span>}
        {(query || category || dept || status) && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              setQuery('');
              setDept('');
              setCategory('');
              setStatus('');
            }}
          >
            清除筛选
          </Button>
        )}
      </div>
      <DataTable
        columns={columns}
        rows={rows}
        rowKey={(x) => x.d.id}
        onRowClick={(x) => onEdit(x.d)}
        rowTestId={(x) => `device-row-${x.d.code}`}
        testId="device-table"
        caption="设备登记表"
        empty={devices.length ? '没有符合条件的设备' : '还没有设备，可逐台登记或从表格导入'}
        stickyHeader
        className="max-h-[65dvh] overflow-y-auto overscroll-contain [overflow-wrap:anywhere]"
        tableClassName="@max-4xl:block @max-4xl:[&_thead]:hidden @max-4xl:[&_tbody]:block @max-4xl:[&_tr]:grid @max-4xl:[&_tr]:grid-cols-2 @max-4xl:[&_td]:min-w-0 @max-4xl:[&_td]:w-auto @max-4xl:[&_td:last-child]:col-span-2 @max-4xl:[&_td]:py-1.5 @max-4xl:[&_tr]:py-2"
      />
      {!!removed.length && (
        <Button size="sm" variant="ghost" onClick={() => setTrash(true)}>
          已删除的设备（{removed.length}）
        </Button>
      )}
      <Dialog open={trash && !target} onClose={() => setTrash(false)} title="已删除的设备">
        {removed.map((d) => (
          <div key={d.id} className="flex items-center justify-between gap-3 border-b border-line py-2 text-[13px]">
            <div>
              {d.code} · {d.name}
              {secondary(registryOf(d)?.department)}
            </div>
            <Button size="sm" onClick={() => ask(d)} data-testid={`device-restore-${d.code}`}>
              恢复
            </Button>
          </div>
        ))}
      </Dialog>
      <Dialog
        open={!!target}
        onClose={() => {
          if (!busy) setTarget(null);
        }}
        title={restore ? '恢复设备？' : '删除设备？'}
        width="max-w-md"
        footer={
          <>
            <Button variant="ghost" disabled={busy} onClick={() => setTarget(null)}>
              取消
            </Button>
            <Button variant={restore ? 'primary' : 'danger'} loading={busy} onClick={() => void confirm()} data-testid="device-confirm-change">
              {restore ? '确认恢复' : '确认删除'}
            </Button>
          </>
        }
      >
        {target && (
          <p className="font-semibold">
            {target.code} · {target.name} · {registryOf(target)?.department || target.area}
          </p>
        )}
        <p className="mt-2 text-[13px] text-ink-2">{restore ? '按删除前的状态恢复，沿用原编号。' : '从登记表移除并停用，保留编号和历史。可在表底的已删除设备中恢复。'}</p>
        {target && !restore && (target.kind === 'printer' || target.kind === 'label_printer') && <Notice tone="warning">这台打印机排队中或等待恢复的任务会失败。</Notice>}
        {error && <Notice tone="error">{error}</Notice>}
      </Dialog>
    </Card>
  );
}
