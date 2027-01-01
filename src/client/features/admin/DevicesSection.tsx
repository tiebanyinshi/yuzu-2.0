// 后台「设备」（飞书需求 RQ-001，v0.7.21，docs/HARDWARE.md 第 4、5 节）：设备登记（新建、修改、停用）、按表格导入（店主 2026-12-16）、
// 出单机配置表的模板与导入（店主 2026-12-19，第 4.2 节）、按采购清单导入、最近的打印任务与设备事件。新建走「结果待确认」（同 ERP 一套）；修改带版本号，没收到结果再保存会因版本号对不上被拒绝，不会改两次。

import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FileSpreadsheet, Plus, Upload } from 'lucide-react';
import {
  DEFAULT_PRINTER_PORT,
  DEVICE_AREAS,
  DEVICE_CONNECTION_LABELS,
  DEVICE_ERROR_LABELS,
  DEVICE_JOB_KIND_LABELS,
  DEVICE_JOB_STATUS_LABELS,
  DEVICE_KIND_CONNECTIONS,
  DEVICE_KIND_LABELS,
  DEVICE_KINDS,
  DEVICE_MODEL_PRESETS,
  LABEL_CUT_MODE_LABELS,
  LABEL_CUT_MODES,
  NETWORK_CONNECTIONS,
  type Device,
  type DeviceConnection,
  type DeviceEvent,
  type DeviceImportPreview,
  type DeviceJob,
  type DeviceKind,
  type LabelCutMode,
} from '@shared/devices';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, Card, Field, Input, Notice, Select, Skeleton } from '../../components/ui';
import { DeviceRegister } from './DeviceRegister';
import { LoadFailed } from '../../components/LoadFailed';
import { emptyRegistry, registryOf } from '@shared/device-registry';
import { ADMIN_SECTIONS } from '@shared/admin';
import { AdminPage } from './AdminShell';
import { DeviceSheetImportDialog } from './DeviceSheetImportDialog';
import { PrinterConfigImportDialog, PrinterConfigTemplateLink } from './PrinterConfigImportDialog';
import { SubPane, useGoSubTab } from '../../components/SubNav';
import { DialogActions, optionList } from './formParts';

const keys = { list: ['devices', 'admin'] as const, jobs: ['devices', 'jobs'] as const, events: ['devices', 'events'] as const, preview: ['devices', 'import'] as const };

/** 二级页签（8.0.17）：清单 → 记录 → 导入（2026-12-16 起按表格导入、按采购清单导入都在这一页） */
const DEVICE_TABS = [
  { key: 'list', label: '设备登记表' },
  { key: 'jobs', label: '打印任务与设备事件' },
  { key: 'import', label: '导入' },
];

export function DevicesSection() {
  const qc = useQueryClient();
  const list = useQuery({ queryKey: keys.list, queryFn: () => api.get<Device[]>('/api/devices') });
  const go = useGoSubTab(DEVICE_TABS, ADMIN_SECTIONS.devices.path);
  const [revision, setRevision] = useState(0);
  const showList = () => {
    void invalidate();
    setRevision((v) => v + 1);
    go('list');
  };
  const [target, setTarget] = useState<{ mode: 'new' } | { mode: 'edit'; device: Device } | null>(null);
  const pendingNew = useErpPending(['device_create', 'device_config']).length > 0;
  const invalidate = () => qc.invalidateQueries({ queryKey: ['devices'] });
  return (
    <AdminPage
      section="devices"
      wide
      description="实时连接状态见门店「设备」。"
      actions={
        <Button variant="primary" icon={<Plus className="size-4" />} disabled={pendingNew} onClick={() => setTarget({ mode: 'new' })} data-testid="device-new">
          登记设备
        </Button>
      }
      tabs={DEVICE_TABS}
    >
      {/* 结果待确认的登记：在哪个页签都要看得到 */}
      <ErpPendingPanel types={['device_create', 'device_config']} className="mb-4 space-y-2" onFound={() => void invalidate()} />
      <SubPane tab="import">
        <div className="space-y-3">
          <SheetImportCard disabled={pendingNew} onDone={showList} />
          <PrinterConfigCard disabled={pendingNew} onDone={showList} />
          <ImportCard onDone={() => void invalidate()} />
        </div>
      </SubPane>
      <SubPane tab="list">
        {list.isPending ? (
          <Skeleton className="m-4 h-40" />
        ) : list.isError && !list.data ? (
          <LoadFailed title="设备登记表加载失败" onRetry={() => void list.refetch()} retrying={list.isFetching} />
        ) : (
          <DeviceRegister key={revision} devices={list.data ?? []} onEdit={(device) => setTarget({ mode: 'edit', device })} onChange={() => void invalidate()} />
        )}
      </SubPane>
      <SubPane tab="jobs">
        <JobsAndEvents />
      </SubPane>
      <DeviceDialog target={target} devices={list.data ?? []} onClose={() => setTarget(null)} onSaved={() => (target?.mode === 'new' ? showList() : void invalidate())} />
    </AdminPage>
  );
}

/** 按表格导入（店主 2026-12-16）：门店的《电子设备统计表》，预览以后一次登记 */
function SheetImportCard({ disabled, onDone }: { disabled: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4" data-testid="device-sheet-card">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold">按表格导入</p>
        <p className="text-[12.5px] text-ink-3">
          按《电子设备统计表》逐台编号。电脑、电视等也可登记，未到货的单独标记。导入后可逐台修改归属、位置或删除。
          {disabled && ' 上一次登记结果待确认，先在上方处理。'}
        </p>
      </div>
      <Button icon={<FileSpreadsheet className="size-4" />} disabled={disabled} onClick={() => setOpen(true)} data-testid="device-sheet-open">
        选表格导入
      </Button>
      <DeviceSheetImportDialog open={open} onClose={() => setOpen(false)} onDone={onDone} />
    </Card>
  );
}

/** 出单机配置表（店主 2026-12-19，#874）：下载模板填好，批量填 IP、端口、MAC、纸宽，绑好出品档口 */
function PrinterConfigCard({ disabled, onDone }: { disabled: boolean; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4" data-testid="printer-config-card">
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-[14px] font-semibold">出单机配置表</p>
        <p className="text-[12.5px] text-ink-3">
          批量填小票打印机的 IP、端口、MAC、纸宽，并绑定出品档口。已有编号的更新，没有的新登记。
          {disabled && ' 上一次登记或导入结果待确认，先在上方处理。'}
        </p>
      </div>
      <PrinterConfigTemplateLink testId="printer-config-template" />
      <Button className="min-h-11" icon={<FileSpreadsheet className="size-4" />} disabled={disabled} onClick={() => setOpen(true)} data-testid="printer-config-open">
        选表格导入
      </Button>
      <PrinterConfigImportDialog open={open} onClose={() => setOpen(false)} onDone={onDone} />
    </Card>
  );
}

function ImportCard({ onDone }: { onDone: () => void }) {
  const toast = useToast();
  const preview = useQuery({ queryKey: keys.preview, queryFn: () => api.get<DeviceImportPreview>('/api/devices/import') });
  const [busy, setBusy] = useState(false);
  const p = preview.data;
  if (!p) return null;
  const run = async () => {
    setBusy(true);
    try {
      // 编号已有的跳过：没收到结果再点也只会补上缺的
      const r = await api.post<{ created: number; skipped: number }>('/api/devices/import');
      toast({ tone: 'success', title: `已按采购清单登记 ${r.created} 台`, body: r.skipped ? `编号已有、跳过 ${r.skipped} 台` : undefined });
      onDone();
    } catch (e) {
      toast({
        tone: e instanceof UncertainError ? 'info' : 'error',
        title: e instanceof UncertainError ? '导入没收到结果' : '导入没成功',
        body: e instanceof UncertainError ? '刷新后看设备列表；再点导入只会补上缺的，不会重复' : errorMessage(e),
      });
      onDone();
    } finally {
      setBusy(false);
      void preview.refetch();
    }
  };
  return (
    <Card className="flex flex-wrap items-center gap-3 p-4" data-testid="device-import">
      <div className="min-w-0 flex-1">
        <p className="text-[14px] font-semibold">按采购清单导入（{p.total} 台）</p>
        <p className="text-[12.5px] text-ink-3">
          {p.create.length > 0 ? `会新建 ${p.create.length} 台` : '清单里的设备都登记了'}
          {p.skipped.length > 0 && `，编号已有、跳过 ${p.skipped.length} 台`}。导入后 IP、端口、所属终端由现场在这里填。
        </p>
      </div>
      {p.create.length > 0 && (
        <Button icon={<Upload className="size-4" />} loading={busy} onClick={() => void run()} data-testid="device-import-run">
          导入 {p.create.length} 台
        </Button>
      )}
    </Card>
  );
}

interface Draft {
  registry: ReturnType<typeof emptyRegistry>;
  code: string;
  name: string;
  kind: DeviceKind;
  brand: string;
  model: string;
  area: string;
  connection: DeviceConnection;
  host: string;
  port: string;
  hostDeviceCode: string;
  bridgeKey: string;
  touchill: boolean;
  paperWidth: '58' | '80';
  labelLanguage: 'tspl' | 'escpos';
  labelWidthMm: string;
  labelHeightMm: string;
  labelCut: LabelCutMode;
  labelLeftMarginMm: string;
  labelGapMm: string;
  /** 网卡 MAC（选填，只登记）：原样发给服务端，空着是清掉 */
  mac: string;
  note: string;
}

const draftOf = (d: Device | null): Draft => ({
  registry: d ? (registryOf(d) ?? emptyRegistry()) : emptyRegistry(),
  code: d?.code ?? '',
  name: d?.name ?? '',
  kind: d?.kind ?? 'printer',
  brand: d?.brand ?? '',
  model: d?.model ?? '',
  area: d?.area ?? '收银',
  connection: d?.connection ?? 'network',
  host: d?.host ?? '',
  port: d?.port ? String(d.port) : '',
  hostDeviceCode: d?.hostDeviceCode ?? '',
  bridgeKey: d?.bridgeKey ?? '',
  touchill: !!d?.options.touchill,
  paperWidth: d?.options.paperWidth === 58 ? '58' : '80',
  labelLanguage: d?.options.labelLanguage ?? 'tspl',
  labelWidthMm: String(d?.options.labelWidthMm ?? 40),
  labelHeightMm: String(d?.options.labelHeightMm ?? 30),
  labelCut: d?.options.labelCut ?? 'none',
  labelLeftMarginMm: String(d?.options.labelLeftMarginMm ?? 0),
  labelGapMm: String(d?.options.labelGapMm ?? 0),
  mac: d?.options.mac ?? '',
  note: d?.note ?? '',
});

function DeviceDialog({ target, devices, onClose, onSaved }: { target: { mode: 'new' } | { mode: 'edit'; device: Device } | null; devices: Device[]; onClose: () => void; onSaved: () => void }) {
  const toast = useToast();
  const session = useSession();
  const editing = target?.mode === 'edit' ? target.device : null;
  const [draft, setDraft] = useState<Draft>(draftOf(null));
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 打开时按目标重置（新建为空、修改为那台设备）
  const key = target ? (editing ? `edit-${editing.id}-${editing.version}` : 'new') : null;
  if (key !== openKey) {
    setOpenKey(key);
    setDraft(draftOf(editing));
    setError(null);
  }
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));
  const registry = draft.registry;
  const setRegistry = (patch: Partial<Draft['registry']>) => set({ registry: { ...registry, ...patch } });
  const network = NETWORK_CONNECTIONS.includes(draft.connection);
  const hosts = useMemo(
    () => devices.filter((d) => d.enabled && !d.options.registry?.only && d.id !== editing?.id && (draft.connection === 'print_server' ? d.kind === 'print_server' : d.kind === 'terminal')),
    [devices, editing, draft.connection],
  );
  const body = () => ({
    registry,
    name: draft.name,
    kind: draft.kind,
    brand: draft.brand,
    model: draft.model,
    area: draft.area,
    connection: draft.connection,
    host: network ? draft.host || null : null,
    port: network && draft.port ? Number(draft.port) : null,
    hostDeviceCode: draft.connection === 'bridge' || draft.connection === 'keyboard' || draft.connection === 'print_server' ? draft.hostDeviceCode || null : null,
    bridgeKey: draft.connection === 'bridge' ? draft.bridgeKey || null : null,
    options:
      draft.kind === 'printer'
        ? { ...(draft.touchill ? { touchill: true } : {}), paperWidth: Number(draft.paperWidth), mac: draft.mac }
        : draft.kind === 'label_printer'
          ? {
              ...(draft.touchill ? { touchill: true } : {}),
              labelLanguage: draft.labelLanguage,
              labelWidthMm: Number(draft.labelWidthMm),
              labelHeightMm: Number(draft.labelHeightMm),
              ...(draft.labelLanguage === 'escpos'
                ? {
                    labelCut: draft.labelCut,
                    labelLeftMarginMm: Number(draft.labelLeftMarginMm || 0),
                    labelGapMm: draft.labelCut === 'cut' ? Number(draft.labelGapMm || 0) : 0,
                  }
                : {}),
              mac: draft.mac,
            }
          : {},
    note: draft.note,
  });
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      if (editing) {
        await api.put<Device>(`/api/devices/${editing.id}`, { ...body(), expectedVersion: editing.version });
        toast({ tone: 'success', title: `已保存「${draft.name}」` });
      } else {
        const k = uuid();
        const created = await sendErpOp<Device>({
          key: k,
          type: 'device_create',
          url: '/api/devices',
          body: { ...body(), code: draft.code, clientKey: k },
          summary: `设备 ${draft.code.toUpperCase()}「${draft.name}」`,
          staffName: session.staff.displayName,
        });
        toast({ tone: 'success', title: `已登记「${created.name}」（${created.code}）` });
      }
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof UncertainError && !editing) {
        toast({ tone: 'info', title: '登记设备：没收到结果', body: '记录留在本机，到页面上方查回、按原内容重新提交或确认作废' });
        onSaved();
        onClose();
      } else setError(e instanceof UncertainError ? `${e.message}，不确定有没有保存上：刷新后核对再改` : errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const toggle = async () => {
    if (!editing) return;
    setBusy(true);
    try {
      await api.post<Device>(`/api/devices/${editing.id}/enabled`, { enabled: !editing.enabled, expectedVersion: editing.version, action: registry.pending ? 'arrive' : undefined });
      toast({ tone: 'success', title: editing.enabled ? `已停用「${editing.name}」` : `已启用「${editing.name}」` });
      onSaved();
      onClose();
    } catch (e) {
      setError(e instanceof UncertainError ? '结果待确认，请刷新后核对设备状态。' : errorMessage(e));
      onSaved();
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={!!target}
      onClose={busy ? () => {} : onClose}
      width="max-w-2xl"
      title={editing ? `修改设备 ${editing.code}` : '登记设备'}
      description={registry.only ? '仅登记设备资料，不参与联网或打印。' : '归属部门和实际使用部门可以不同。区域用于设备连接和分组。'}
      footer={
        <DialogActions busy={busy} onCancel={onClose} onConfirm={save} disabled={!draft.name.trim() || (!editing && !draft.code.trim())} testId="device-save">
          {editing && (
            <Button variant={editing.enabled ? 'danger' : 'secondary'} disabled={busy} onClick={() => void toggle()} data-testid="device-toggle" className="mr-auto">
              {registry.pending ? '确认到货' : editing.enabled ? '停用' : '启用'}
            </Button>
          )}
        </DialogActions>
      }
    >
      <div className="grid gap-3 sm:grid-cols-2">
        {registry.source && (
          <div className="rounded-md bg-paper-2 px-3 py-2 text-[13px] text-ink-2 sm:col-span-2" data-testid="device-source">
            原表 · {registry.source.sheet} 第 {registry.source.row} 行{registry.source.sequence && `（序号 ${registry.source.sequence}）`}
            {registry.source.unit > 0 && ` · 第 ${registry.source.unit} 台 / 共 ${registry.source.quantity} 台`}
            {registry.source.model && ` · ${registry.source.brand} ${registry.source.model}`}
            {registry.pending && ` · ${registry.pending}`}
          </div>
        )}
        {!editing && !registry.only && (
          // 按型号填（店主 2026-12-10）：门店在用的爱普生 TM-T83III、得力 GE231 与采购清单里的打印机，填好种类、品牌、型号与纸宽 / 标签设置
          <Field label="按型号填（可选）" hint="选了帮你填种类、品牌、型号与纸宽 / 标签设置，填完照常能改" className="sm:col-span-2">
            <Select
              value=""
              onChange={(e) => {
                const p = DEVICE_MODEL_PRESETS.find((x) => x.key === e.target.value);
                if (!p) return;
                set({
                  kind: p.kind,
                  brand: p.brand,
                  model: p.model,
                  connection: p.connection,
                  paperWidth: p.options.paperWidth === 58 ? '58' : '80',
                  labelLanguage: p.options.labelLanguage ?? 'tspl',
                  labelWidthMm: String(p.options.labelWidthMm ?? 40),
                  labelHeightMm: String(p.options.labelHeightMm ?? 30),
                  labelCut: p.options.labelCut ?? 'none',
                  labelLeftMarginMm: String(p.options.labelLeftMarginMm ?? 0),
                  labelGapMm: String(p.options.labelGapMm ?? 0),
                  note: draft.note || p.note,
                });
              }}
              data-testid="device-preset"
            >
              <option value="">选型号…</option>
              {optionList(DEVICE_MODEL_PRESETS, (p) => [p.key, p.label])}
            </Select>
          </Field>
        )}
        <Field label="编号" hint={editing ? '编号登记后不能改' : '大写字母、数字与「-」，如 PRN-SY-05'}>
          <Input value={draft.code} disabled={!!editing} onChange={(e) => set({ code: e.target.value.toUpperCase() })} data-testid="device-code" />
        </Field>
        <Field label="名称">
          <Input value={draft.name} onChange={(e) => set({ name: e.target.value })} data-testid="device-name" />
        </Field>
        <Field label="种类" hint={editing ? '种类登记后不能改' : undefined}>
          <Select
            value={registry.only ? 'only' : draft.kind}
            disabled={!!editing}
            onChange={(e) => {
              const only = e.target.value === 'only';
              const kind = only ? 'terminal' : (e.target.value as DeviceKind);
              set({ kind, registry: { ...registry, only }, connection: DEVICE_KIND_CONNECTIONS[kind][0]! });
            }}
            data-testid="device-kind"
          >
            <option value="only">仅登记（电视、电脑等）</option>
            {optionList(DEVICE_KINDS, (k) => [k, DEVICE_KIND_LABELS[k]])}
          </Select>
        </Field>
        <Field label="区域">
          <Select value={draft.area} onChange={(e) => set({ area: e.target.value })} data-testid="device-area">
            {optionList([...DEVICE_AREAS.map((a) => a.name), ...(DEVICE_AREAS.some((a) => a.name === draft.area) ? [] : [draft.area])], (a) => [a, a])}
          </Select>
        </Field>
        <Field label="品牌">
          <Input value={draft.brand} onChange={(e) => set({ brand: e.target.value })} />
        </Field>
        <Field label="型号">
          <Input value={draft.model} onChange={(e) => set({ model: e.target.value })} />
        </Field>
        {(
          [
            ['department', '归属部门'],
            ['userDepartment', '使用部门'],
            ['category', '设备类别'],
            ['location', '存放位置'],
            ['purpose', '用途'],
          ] as const
        ).map(([k, label]) => (
          <Field key={k} label={label} htmlFor={`device-${k}`}>
            <Input
              id={`device-${k}`}
              value={registry[k]}
              onChange={(e) => setRegistry({ [k]: e.target.value })}
              maxLength={k === 'location' || k === 'purpose' ? 200 : 40}
              data-testid={`device-${k}`}
            />
          </Field>
        ))}
        {!registry.only && (
          <Field label="接法">
            <Select value={draft.connection} onChange={(e) => set({ connection: e.target.value as DeviceConnection })} data-testid="device-connection">
              {optionList(DEVICE_KIND_CONNECTIONS[draft.kind], (c) => [c, DEVICE_CONNECTION_LABELS[c]])}
            </Select>
          </Field>
        )}
        {(draft.connection === 'bridge' || draft.connection === 'keyboard' || draft.connection === 'print_server') && (
          <Field label={draft.connection === 'print_server' ? '所在打印服务器' : '所在终端'}>
            <Select value={draft.hostDeviceCode} onChange={(e) => set({ hostDeviceCode: e.target.value })} data-testid="device-host-device">
              <option value="">还没定</option>
              {optionList(hosts, (h) => [h.code, `${h.area} · ${h.name}（${h.code}）`])}
            </Select>
          </Field>
        )}
        {network && (
          <>
            {draft.connection === 'print_server' && (draft.kind === 'printer' || draft.kind === 'label_printer') && (
              // USB 打印中继（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：USB 线接在电脑上的打印机，那台电脑就是它的「打印服务器」
              <p className="text-[12.5px] text-ink-3 sm:col-span-2" data-testid="device-usb-relay-hint">
                USB 线接在电脑上的打印机：在那台电脑上开「USB 打印中继」（Windows 版{' '}
                <a className="font-semibold text-pine underline" href="/tools/usb-print-relay.ps1" download data-testid="device-usb-relay-download">
                  usb-print-relay.ps1
                </a>
                ；Mac PyUSB 直连版{' '}
                <a className="font-semibold text-pine underline" href="/tools/mac-usb-receipt-printer.py" download data-testid="device-mac-usb-relay-download">
                  mac-usb-receipt-printer.py
                </a>
                ，加 <code className="font-mono">--relay-port 9101</code> 即可不走 CUPS），下面 IP 填那台电脑的局域网 IP、端口填中继给这台打印机的端口（如 9101）；华科 G4 这类打印服务器照旧填它的 IP
                与端口。
              </p>
            )}
            <Field label="IP 或主机名" hint={draft.connection === 'print_server' ? '打印服务器（或开着 USB 打印中继的电脑）的固定 IP' : '每台网口打印机要固定 IP（由门店 IT 在路由器上分配）'}>
              <Input value={draft.host} onChange={(e) => set({ host: e.target.value.trim() })} placeholder="192.168.1.50" data-testid="device-host" />
            </Field>
            <Field label="端口" hint={`不填按 ${DEFAULT_PRINTER_PORT}；经打印服务器的填它给这台打印机的端口`}>
              <Input value={draft.port} inputMode="numeric" onChange={(e) => set({ port: e.target.value.replace(/\D/g, '') })} placeholder={String(DEFAULT_PRINTER_PORT)} data-testid="device-port" />
            </Field>
            {(draft.kind === 'printer' || draft.kind === 'label_printer') && (
              <Field label="MAC 地址（选填）" hint="打印机自检页上有，换了 IP 靠它认是哪台；只登记，不影响打印">
                <Input value={draft.mac} onChange={(e) => set({ mac: e.target.value })} placeholder="AA-BB-CC-DD-EE-01" maxLength={40} data-testid="device-mac" />
              </Field>
            )}
          </>
        )}
        {draft.connection === 'bridge' && (
          <Field label="设备键" hint="设备服务里这台设备的名字（同一台终端下唯一），如 rc300、scanner">
            <Input
              value={draft.bridgeKey}
              onChange={(e) => set({ bridgeKey: e.target.value.toLowerCase().trim() })}
              placeholder={draft.kind === 'scanner' ? 'scanner' : 'reader'}
              data-testid="device-bridge-key"
            />
          </Field>
        )}
        {draft.kind === 'printer' && (
          <Field label="纸宽">
            <Select value={draft.paperWidth} onChange={(e) => set({ paperWidth: e.target.value as Draft['paperWidth'] })}>
              <option value="80">80 毫米（每行 48 个半角字）</option>
              <option value="58">58 毫米（每行 32 个半角字）</option>
            </Select>
          </Field>
        )}
        {draft.kind === 'label_printer' && (
          <>
            <Field label="指令语言">
              <Select value={draft.labelLanguage} onChange={(e) => set({ labelLanguage: e.target.value as Draft['labelLanguage'] })}>
                <option value="tspl">TSPL（芯烨等）</option>
                <option value="escpos">ESC/POS（爱普生 TM-L100、得力 GE231）</option>
              </Select>
            </Field>
            <Field label="标签尺寸（毫米，宽 × 高）">
              <div className="flex gap-2">
                <Input value={draft.labelWidthMm} inputMode="numeric" onChange={(e) => set({ labelWidthMm: e.target.value.replace(/\D/g, '') })} data-testid="device-label-width" />
                <Input value={draft.labelHeightMm} inputMode="numeric" onChange={(e) => set({ labelHeightMm: e.target.value.replace(/\D/g, '') })} data-testid="device-label-height" />
              </div>
            </Field>
            {draft.labelLanguage === 'escpos' && (
              <>
                <Field label="切纸方式" hint="爱普生 TM-L100 用无底纸卷或普通模切纸选「定长自动切纸」，用背面带黑标纸选「黑标寻标切纸」；得力 GE231 选「走纸不切」。" className="sm:col-span-2">
                  <Select value={draft.labelCut} onChange={(e) => set({ labelCut: e.target.value as LabelCutMode })} data-testid="device-label-cut">
                    {optionList(LABEL_CUT_MODES, (m) => [m, LABEL_CUT_MODE_LABELS[m]])}
                  </Select>
                </Field>
                <Field label="左边距校正（毫米，0–20）" hint="50mm 标签放进 TM-L100 的 58mm 纸槽一般填 4；打印偏左加大、偏右减小">
                  <Input value={draft.labelLeftMarginMm} inputMode="numeric" onChange={(e) => set({ labelLeftMarginMm: e.target.value.replace(/\D/g, '') })} data-testid="device-label-left-margin" />
                </Field>
                {draft.labelCut === 'cut' && (
                  <Field label="标签间隙（毫米，0–10）" hint="无底纸连续卷填 0；普通带底纸的模切不干胶一般填 2">
                    <Input value={draft.labelGapMm} inputMode="numeric" onChange={(e) => set({ labelGapMm: e.target.value.replace(/\D/g, '') })} data-testid="device-label-gap" />
                  </Field>
                )}
              </>
            )}
          </>
        )}
        {(draft.kind === 'printer' || draft.kind === 'label_printer') && (
          <Field
            label="打印样式"
            className="sm:col-span-2"
            hint={
              draft.kind === 'printer'
                ? '汤崎样式适用于 80 毫米厨房单（总单、分单、退菜催单、补打单）、水吧与果吧制作单和顾客结账单；58 毫米及超长单据沿用通用文字版式。'
                : '已在「品牌与设计 → 标签与票据」发布 40×30 或 50×70 毫米版式时，TSPL 与 ESC/POS 标签机均自动生效；未发布时开启本项使用内置汤崎 C 款。其他规格或超长内容沿用通用文字版式。'
            }
          >
            <Select value={draft.touchill ? 'touchill' : 'standard'} onChange={(event) => set({ touchill: event.target.value === 'touchill' })}>
              <option value="standard">通用</option>
              <option value="touchill">{draft.kind === 'printer' ? '汤崎 · 厨房单、制作单和结账单' : '汤崎 · C 款杯贴'}</option>
            </Select>
          </Field>
        )}
        <Field label="备注" className="sm:col-span-2">
          <Input value={draft.note} onChange={(e) => set({ note: e.target.value })} />
        </Field>
      </div>
      {error && (
        <Notice tone="error" className="mt-3">
          {error}
        </Notice>
      )}
    </Dialog>
  );
}

function JobsAndEvents() {
  const jobs = useQuery({ queryKey: keys.jobs, queryFn: () => api.get<DeviceJob[]>('/api/devices/jobs?limit=20'), refetchInterval: 5_000 });
  const events = useQuery({ queryKey: keys.events, queryFn: () => api.get<DeviceEvent[]>('/api/devices/events?limit=30'), refetchInterval: 5_000 });
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card className="p-4" data-testid="device-jobs">
        <h2 className="mb-2 text-[15px] font-bold">最近的打印任务</h2>
        {(jobs.data ?? []).length === 0 ? (
          <p className="text-[13px] text-ink-3">还没有打印任务。</p>
        ) : (
          <ul className="space-y-1.5 text-[13px]">
            {jobs.data!.map((j) => (
              <li key={j.id} className="flex flex-wrap items-baseline justify-between gap-2" data-testid={`device-job-${j.id}`}>
                <span>
                  <span className="font-mono text-[12px] text-ink-3">#{j.id}</span> {j.deviceName} · {j.docLabel ?? DEVICE_JOB_KIND_LABELS[j.kind]}
                  {j.errorCode && <span className="text-clay"> · {DEVICE_ERROR_LABELS[j.errorCode]}</span>}
                  {j.status === 'waiting' && j.waitCode && <span className="text-ink-3"> · {DEVICE_ERROR_LABELS[j.waitCode]}</span>}
                  {j.firstWaitedAt && j.status === 'done' && <span className="text-ink-3"> · 恢复后补打</span>}
                </span>
                <span className="text-[12px] text-ink-3">
                  {DEVICE_JOB_STATUS_LABELS[j.status]}
                  {j.canceledByName ? `（${j.canceledByName}）` : ''} · {j.createdByName} · {formatDateTime(j.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Card>
      <Card className="p-4" data-testid="device-events">
        <h2 className="mb-2 text-[15px] font-bold">最近的设备事件</h2>
        {(events.data ?? []).length === 0 ? (
          <p className="text-[13px] text-ink-3">还没有设备事件（状态变化、读卡、扫码）。</p>
        ) : (
          <ul className="space-y-1.5 text-[13px]">
            {events.data!.map((e) => (
              <li key={e.id} className="flex flex-wrap items-baseline justify-between gap-2">
                <span>
                  <span className="font-mono text-[12px] text-ink-3">{e.deviceCode ?? '—'}</span>{' '}
                  {e.type === 'status'
                    ? `状态 ${String(e.data.from ?? (e.data.enabled === undefined ? '' : e.data.enabled ? '启用' : '停用'))}${e.data.to ? ` → ${String(e.data.to)}` : ''}${e.data.reason ? `（${String(e.data.reason)}）` : ''}`
                    : `${e.type === 'card' ? '读卡' : e.type === 'scan' ? '扫码' : '错误'} ${String(e.data.value ?? '')}`}
                </span>
                <span className="text-[12px] text-ink-3">{formatDateTime(e.createdAt)}</span>
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
