// 设备按表格导入（店主 2026-12-16，规则见 @shared/device-sheet）：后台「设备 → 导入」的「按表格导入」。
// 选门店的《电子设备统计表》→ 预览（逐行看：登记几台、编号是什么、已登记的、跳过的与原因；每个部门登记到哪个区域可以改）→ 导入。
// 带操作编号、走「结果待确认」（业务类型同「登记设备」）：提交前记在本机，没收到结果的在设备页上方查回、按原内容重提或作废。

import { useState } from 'react';
import { CircleAlert, CircleCheck } from 'lucide-react';
import { DEVICE_AREAS, DEVICE_KIND_LABELS } from '@shared/devices';
import { MAX_DEVICE_SHEET_CREATE, type DeviceSheetFile, type DeviceSheetPreview, type DeviceSheetResult } from '@shared/device-sheet';
import { api } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import type { LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Notice, Select } from '../../components/ui';
import { optionList } from './formParts';
import { SheetFilePicker, SheetImportActions, useSheetImport } from './sheetImport';

export function DeviceSheetImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const toast = useToast();
  const session = useSession();
  /** 上一次登记、导入结果待确认：先在设备页上方处理，再导新的 */
  const pending = useErpPending(['device_create', 'device_config']);
  const [allDevices, setAllDevices] = useState(true);
  /** 预览与算它时用的区域：导入时原样带回（摘要按它算） */
  const sheet = useSheetImport<{ result: DeviceSheetPreview; areas: Record<string, string> }>();
  const { file, preview, setPreview, busy, error, setError, uncertain, reset } = sheet;
  useResetOnOpen(open, () => {
    reset();
    setAllDevices(true);
  });
  const body = (f: LoadedTable, areas: Record<string, string>): DeviceSheetFile => ({ fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64, areas, allDevices });

  const runPreview = (areas: Record<string, string>) =>
    sheet.runPreview(async (f) => ({ result: await api.post<DeviceSheetPreview>('/api/devices/sheet-import/preview', body(f, areas), { timeoutMs: 60_000 }), areas }));
  /** 改了一个部门的区域：编号跟着变，重新预览 */
  const pickArea = (department: string, area: string) => {
    if (!preview) return;
    void runPreview({ ...preview.areas, [department]: area });
  };

  const p = preview?.result;
  const blocked = !p
    ? '先选文件、预览'
    : p.issues.length > 0
      ? '有问题要先改好（见上面）'
      : p.createCount === 0
        ? allDevices
          ? '本次没有新增设备。已删除的设备可在登记表底部恢复。'
          : '表里系统要连的设备都已经登记了'
        : pending.length > 0
          ? '上一次登记或导入结果待确认：先在页面上方查回、按原内容重新提交或作废'
          : busy === 'preview'
            ? '正在重新预览'
            : null;

  const apply = async () => {
    if (!file || !preview || blocked) return;
    // 带操作编号：提交前记在本机、读回核对，记不下就不发；没收到结果的在设备页上方查回、原样重提或作废
    const clientKey = uuid();
    await sheet.runApply(async () => {
      const r = await sendErpOp<DeviceSheetResult>({
        key: clientKey,
        type: 'device_create',
        url: '/api/devices/sheet-import',
        body: { ...body(file, preview.areas), planHash: preview.result.planHash, clientKey, storeId: session.store.id },
        summary: `按表格登记设备 · ${file.fileName} · ${preview.result.createCount} 台`,
        staffName: session.staff.displayName,
        timeoutMs: 60_000,
      });
      toast({
        tone: 'success',
        title: r.replayed ? '这次导入之前已经登记过了' : `已按表格登记 ${r.created.length} 台设备`,
        body: '已打开设备登记表，可按编号或部门查找。',
      });
      onDone();
      onClose();
    });
  };

  return (
    <Dialog
      open={open}
      onClose={busy === 'apply' ? () => {} : onClose}
      title="按表格导入设备"
      description="选择 Excel 或 CSV，核对部门、台数和设备编号后再登记。"
      width="max-w-3xl"
      footer={
        <SheetImportActions sheet={sheet} onClose={onClose} onPreview={() => void runPreview(preview?.areas ?? {})} previewTestId="device-sheet-preview">
          <Button
            variant="primary"
            className="min-h-11"
            disabled={!!blocked}
            title={blocked ?? undefined}
            loading={busy === 'apply'}
            icon={<CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="device-sheet-apply"
          >
            {p && !blocked ? `登记 ${p.createCount} 台` : '导入'}
          </Button>
        </SheetImportActions>
      }
    >
      <div className="space-y-3" data-testid="device-sheet-import">
        <div className="space-y-2 text-[13px]">
          <label className="flex flex-wrap items-center gap-2 font-semibold">
            导入范围
            <Select
              fullWidth={false}
              className="max-w-full"
              value={allDevices ? 'all' : 'connected'}
              data-testid="device-scope"
              disabled={busy !== null}
              onChange={(e) => {
                setAllDevices(e.target.value === 'all');
                setPreview(null);
                setError(null);
              }}
            >
              <option value="all">全表逐台登记</option>
              <option value="connected">仅登记系统要连接的设备</option>
            </Select>
          </label>
          <p className="text-ink-2">
            {allDevices
              ? '按台数分配独立编号，原表序号仅用于对照。电视、电脑等只登记资料，未到货或未定的设备要确认后才启用。重导同一份表只补缺少的台数，手工登记的同型号设备不抵扣。'
              : '只登记已到货的打印机、读卡器、扫码盒、终端和打印服务器。同区域同种类同型号的启用设备计入已有台数。'}
          </p>
          <p className="text-ink-3">表头须有设备名称和台数（或型号）。多张表按工作表名归属，单张表优先看使用部门。一次最多登记 {MAX_DEVICE_SHEET_CREATE} 台。</p>
        </div>
        <SheetFilePicker sheet={sheet} label="选择设备统计表" testId="device-sheet-file" />

        {uncertain && (
          <Notice tone="warning" title="导入结果待确认：已记在本机" data-testid="device-sheet-uncertain">
            关掉窗口，在设备页上方点「查回」看写没写上；没写上的「按原内容重新提交」（同一个编号只写一次），或确认作废以后再重新导入。不要改了文件再导。
          </Notice>
        )}
        {error && <Notice tone="error" title={error} data-testid="device-sheet-error" />}

        {p && (
          <section className="space-y-3" data-testid="device-sheet-result">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
              <span>
                登记 <b className="num">{p.createCount}</b> 台
              </span>
              {allDevices && (
                <span>
                  表内 {p.rows.reduce((n, r) => n + r.quantity, 0)} 台 · 待确认 {p.rows.reduce((n, r) => n + (r.pending ? r.create.length : 0), 0)} 台
                </span>
              )}
              {p.registeredCount > 0 && <span className="text-ink-3">已登记 {p.registeredCount} 台、不重复</span>}
              {p.rows.some((r) => r.backfill?.length) && <span>同步补齐 {p.rows.reduce((n, r) => n + (r.backfill?.length ?? 0), 0)} 台旧设备的部门、类别和来源，保留原编号及连接设置</span>}
              {p.skippedUnits > 0 && <span className="text-ink-3">跳过 {p.skippedUnits} 台</span>}
              {p.sheets.some((s) => !s.read) && (
                <span className="text-ink-3">
                  没读的表：
                  {p.sheets
                    .filter((s) => !s.read)
                    .map((s) => s.name)
                    .join('、')}
                  （没找到表头）
                </span>
              )}
              {p.issues.length > 0 ? (
                <Badge tone="clay" icon={<CircleAlert className="size-3.5" />} data-testid="device-sheet-state">
                  {p.issues.length} 处要先改好
                </Badge>
              ) : p.createCount === 0 ? (
                <Badge tone="neutral" data-testid="device-sheet-state">
                  都已经登记了
                </Badge>
              ) : (
                <Badge tone="pine" icon={<CircleCheck className="size-3.5" />} data-testid="device-sheet-state">
                  可以导入
                </Badge>
              )}
            </div>

            {p.departments.length > 0 && (
              <div className="rounded-lg border border-line px-4 py-3" data-testid="device-sheet-areas">
                <p className="text-[13px] font-bold">各部门登记到哪个区域</p>
                <p className="mb-2 text-[12px] text-ink-3">区域决定编号里的区域码、设备页按区域分组；按部门名猜的，可以改。</p>
                <div className="grid gap-2 sm:grid-cols-2">
                  {p.departments.map((d) => (
                    <label key={d.name} className="flex items-center gap-2 text-[13px]">
                      <span className="min-w-0 flex-1 truncate">
                        <b>{d.name}</b>
                        <span className="text-ink-3"> · {d.units} 台</span>
                      </span>
                      <Select
                        fullWidth={false}
                        className="w-32"
                        value={d.area ?? ''}
                        disabled={busy !== null}
                        onChange={(e) => pickArea(d.name, e.target.value)}
                        aria-label={`${d.name}登记到的区域`}
                        data-testid={`device-sheet-area-${d.name}`}
                      >
                        {d.area === null && <option value="">请选择</option>}
                        {optionList(DEVICE_AREAS, (a) => [a.name, `${a.name}（${a.code}）`])}
                      </Select>
                    </label>
                  ))}
                </div>
              </div>
            )}

            {p.issues.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="device-sheet-issues">
                {p.issues.map((i, k) => (
                  <li key={k} className="px-4 py-2">
                    {i.row > 0 && (
                      <span className="num font-bold">
                        {i.sheet ? `${i.sheet} ` : ''}第 {i.row} 行
                      </span>
                    )}
                    <span className={i.row > 0 ? 'ml-2' : ''}>{i.message}</span>
                  </li>
                ))}
              </ul>
            )}

            {p.rows.length > 0 && (
              <ul className="max-h-80 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-line bg-card text-[13px]" data-testid="device-sheet-rows">
                {p.rows.map((r) => (
                  <li key={`${r.sheet}-${r.row}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2" data-testid="device-sheet-row">
                    <span className="num sm:w-24 shrink-0 text-ink-3">
                      {r.sheet ? `${r.sheet} ` : ''}第 {r.row} 行
                    </span>
                    {r.action === 'skip' ? <Badge tone="neutral">跳过</Badge> : r.create.length > 0 ? <Badge tone="pine">登记 {r.create.length} 台</Badge> : <Badge tone="lake">已登记</Badge>}
                    <span className="min-w-0 flex-1 basis-40">
                      <b>{r.name}</b>
                      <span className="text-ink-2">
                        {r.only ? ' · 仅登记' : r.kind ? ` · ${DEVICE_KIND_LABELS[r.kind]}` : ''}
                        {r.pending && ` · ${r.pending}`}
                        {allDevices && ` · ${r.department}`}
                        {r.userDepartment && r.userDepartment !== r.department && ` · 使用部门 ${r.userDepartment}`}
                        {[r.brand, r.model].filter(Boolean).length ? ` · ${[r.brand, r.model].filter(Boolean).join(' ')}` : ''} · {r.quantity} 台
                      </span>
                    </span>
                    {r.action === 'skip' ? (
                      <span className="basis-full sm:pl-[108px] text-[12px] text-ink-3">{r.skipReason}</span>
                    ) : (
                      <div className="num basis-full sm:pl-[108px] text-[12px] text-ink-3 [overflow-wrap:anywhere]">
                        {r.create.length > 0 &&
                          (r.create.length > 5 ? (
                            <details>
                              <summary className="cursor-pointer">
                                编号 {r.create[0]?.code} 至 {r.create.at(-1)?.code}（展开全部）
                              </summary>
                              {r.create.map((c) => c.code).join('、')}
                            </details>
                          ) : (
                            `编号 ${r.create.map((c) => c.code).join('、')}`
                          ))}
                        {r.registered > 0 && `${r.create.length > 0 ? '；' : ''}${allDevices ? '原表' : r.area}已登记 ${r.registered} 台、不重复`}
                        {!!r.coveredCodes?.length && (
                          <details>
                            <summary className="cursor-pointer">查看原编号</summary>
                            {r.coveredCodes.join('、')}
                            {r.backfill && <div>将补齐资料的原编号 {r.backfill.map((d) => d.code).join('、')}</div>}
                          </details>
                        )}
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
        {blocked && (
          <p className="text-[12.5px] text-clay" data-testid="device-sheet-why-not">
            {blocked}
          </p>
        )}
      </div>
    </Dialog>
  );
}
