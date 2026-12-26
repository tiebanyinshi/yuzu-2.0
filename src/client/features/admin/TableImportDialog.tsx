// 桌台批量导入（店主 2026-12-11，规则见 @shared/tables-import）：后台「餐饮 → 桌台」新建桌台旁边的「批量导入」。
// 下载模板（门店给的《桌台列表导入表格》）→ 选 Excel 或 CSV → 预览（逐行核对，什么都不写）→ 导入（有一行不对整份不写）。
// 没收到结果的：已经有、三样都一样的桌算「已有，不变」，原样再导一次同一份文件，建过、改过的不会再写（不另记操作编号）。
// 店主 2026-12-13（TZ14）：已有、不一样的照表改（原来报错、要在列表里改）；写入方式两种：「覆盖桌台」（表里没有的不动）、
//   「以新表为准」（表里没有的删掉：预览下面列出会删的、有客人在用的拦下，勾「我已核对」才能导，提交带当时的「现有 N 张、删 M 张」）。
// 店主 2026-12-13（第三次，TZ16）：桌台只在这里导——空间台账「导入」不再认《桌台列表》，原来只在那边的「以新表为准」挪到这里。
// 店主 2026-12-14（TZ17）：模板改成与「新建桌台」一样的七列（桌号、分区、座位、排序、包房房型、低消、服务费），原来的《桌台列表》照样认。

import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, Download, Trash2 } from 'lucide-react';
import type { TablesAdmin } from '@shared/dining';
import { formatYuan } from '@shared/money';
import { serviceFeeText } from '@shared/table-charges';
import {
  MAX_TABLE_IMPORT_ROWS,
  TABLE_IMPORT_COLUMNS,
  TABLE_IMPORT_DEFAULT_SEATS,
  TABLE_IMPORT_MODE_HINTS,
  TABLE_IMPORT_MODE_LABELS,
  TABLE_IMPORT_MODES,
  TABLE_IMPORT_TEMPLATE_FILE,
  type TableImportFile,
  type TableImportMode,
  type TableImportPreview,
  type TableImportResult,
} from '@shared/tables-import';
import { api } from '../../lib/api';
import { sendErpOp, useErpPending } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import type { LoadedTable } from '../../lib/import-file';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice, Segmented } from '../../components/ui';
import { StatusChip } from '../dining/DishChips';
import { SheetFilePicker, SheetImportActions, useSheetImport } from './sheetImport';

const TEMPLATE_URL = '/api/admin/dining/tables/import/template';

/** 写入方式的名字：手持机（360 宽）上只写前半「覆盖桌台」「以新表为准」，括号里的从 sm 起才显示（下面一行有说明），两格并排不撑破弹窗 */
function ModeLabel({ mode }: { mode: TableImportMode }) {
  const [short, rest] = TABLE_IMPORT_MODE_LABELS[mode].split('（');
  return (
    <>
      {short}
      {rest && <span className="hidden sm:inline">（{rest}</span>}
    </>
  );
}
const ACTION_LABEL = { create: '新建', update: '照表改', unchanged: '已有，不变' } as const;
const ACTION_TONE = { create: 'pine', update: 'yuzu', unchanged: 'neutral' } as const;

export function TableImportDialog({ open, roomTypes, queryKey, onClose }: { open: boolean; roomTypes: TablesAdmin['roomTypes']; queryKey: readonly unknown[]; onClose: () => void }) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  /** 上一次导入结果待确认（2026-12-13 以前在空间台账导的也算）：先在桌台卡片上方处理（ErpPendingPanel），再导新的 */
  const pending = useErpPending(['space_import']);
  /** 写入方式（TZ14）：覆盖桌台、以新表为准（表里没有的删掉） */
  const [mode, setMode] = useState<TableImportMode>('overlay');
  /** 以新表为准要删桌时，勾「我已核对」才能导（二次确认） */
  const [confirmed, setConfirmed] = useState(false);
  const sheet = useSheetImport<TableImportPreview>(() => {
    setMode('overlay');
    setConfirmed(false);
  });
  const { file, preview, busy, error, uncertain, reset } = sheet;
  useResetOnOpen(open, reset);
  const body = (f: LoadedTable): TableImportFile => ({ fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64 });
  const activeTypes = roomTypes.filter((r) => r.active).map((r) => r.name);

  const runPreview = () =>
    sheet.runPreview(
      (f) => api.post<TableImportPreview>('/api/admin/dining/tables/import/preview', body(f), { timeoutMs: 60_000 }),
      () => setConfirmed(false),
    );

  const chooseMode = (m: TableImportMode) => {
    setMode(m);
    setConfirmed(false);
  };
  /** 这次会删掉的（只有「以新表为准」删）与其中有客人在用的 */
  const removes = preview && mode === 'replace' ? preview.removes : [];
  const inUse = removes.filter((r) => r.busy);
  const nothing = !!preview && preview.createCount + preview.updateCount + removes.length === 0;
  const blocked = !preview
    ? '先预览'
    : preview.issues.length > 0
      ? '有问题的行要先改好'
      : nothing
        ? mode === 'replace'
          ? '表里的桌都已经有了、一样，也没有要删的'
          : '表里的桌都已经有了、一样'
        : inUse.length > 0
          ? `有客人在用的桌不能删：${inUse.map((r) => r.name).join('、')}，结账或转台以后再导入`
          : removes.length > 0 && !confirmed
            ? `以新表为准会删掉 ${removes.length} 张桌台：先勾上面的「我已核对」`
            : pending.length > 0
              ? '上一次导入结果待确认：先在桌台上方查回、按原内容重新提交或作废'
              : null;

  const apply = async () => {
    if (!file || !preview || blocked) return;
    // 带操作编号（2026-12-13）：提交前记在本机、读回核对，记不下就不发；没收到结果的在桌台上方查回、原样重提或作废
    const clientKey = uuid();
    await sheet.runApply(async () => {
      const r = await sendErpOp<TableImportResult>({
        key: clientKey,
        type: 'space_import',
        url: '/api/admin/dining/tables/import',
        body: {
          ...body(file),
          mode,
          // 以新表为准：带上勾「我已核对」时看到的张数，与此刻对不上服务端拒绝（REPLACE_STALE），请重新预览
          replaceCount: mode === 'replace' ? { tables: preview.current, removes: preview.removes.length } : null,
          clientKey,
          storeId: session.store.id,
        },
        summary: `桌台批量导入 · ${TABLE_IMPORT_MODE_LABELS[mode]} · ${file.fileName} · 新建 ${preview.createCount}、照表改 ${preview.updateCount}${mode === 'replace' ? `、删 ${preview.removes.length}` : ''}`,
        staffName: session.staff.displayName,
        timeoutMs: 60_000,
      });
      qc.setQueryData(queryKey, r.admin);
      void qc.invalidateQueries({ queryKey: ['dining'] });
      toast({
        tone: 'success',
        title: r.replayed ? '这次导入之前已经写过了' : `桌台：新建 ${r.created} 张${r.updated ? `、照表改 ${r.updated} 张` : ''}${r.removed.length ? `、删掉 ${r.removed.length} 张` : ''}`,
        body: [r.unchanged ? `${r.unchanged} 张已有、没变` : '', r.newZones.length ? `新加分区：${r.newZones.join('、')}` : ''].filter(Boolean).join('；') || undefined,
      });
      onClose();
    });
  };

  return (
    <Dialog
      open={open}
      onClose={busy === 'apply' ? () => {} : onClose}
      title="批量导入桌台"
      description="先预览、再导入。整份里有一行有问题就都不写，改好再导。"
      width="max-w-3xl"
      footer={
        <SheetImportActions sheet={sheet} onClose={onClose} onPreview={() => void runPreview()} previewTestId="table-import-preview">
          <Button
            variant={removes.length > 0 ? 'danger' : 'primary'}
            className="min-h-11"
            disabled={!!blocked}
            title={blocked ?? undefined}
            loading={busy === 'apply'}
            icon={removes.length > 0 ? <Trash2 className="size-4" /> : <CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="table-import-apply"
          >
            {removes.length > 0
              ? `以新表为准导入（删掉 ${removes.length} 张）`
              : `导入${preview && !blocked ? `（新建 ${preview.createCount}${preview.updateCount ? `、照表改 ${preview.updateCount}` : ''}）` : ''}`}
          </Button>
        </SheetImportActions>
      }
    >
      <div className="space-y-3" data-testid="table-import">
        <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] leading-relaxed text-ink-3">
          <li>
            列与「新建桌台」一样：{TABLE_IMPORT_COLUMNS.join('、')}。只有桌号必填，别的可以空着；表头在填写须知下面一行，一行一张桌，一次最多 {MAX_TABLE_IMPORT_ROWS} 张。
          </li>
          <li>桌号最多 12 个字，表里别的行不能重名；已有的桌号照表改（停用的启用），空着的格子按「空着」的意思写。表里没写的桌：「覆盖桌台」不动，「以新表为准」删掉。</li>
          <li>分区：写「餐饮设置 → 分区」里的分区名，空着为不分区，列表里没有的导入时自动加进去。座位 1–99，空着按 {TABLE_IMPORT_DEFAULT_SEATS}；排序空着按 0。</li>
          <li>包房房型：写房型名就是包房{activeTypes.length ? `（现有：${activeTypes.join('、')}）` : '（还没有房型，先在上面「包房房型」里建）'}，不是包房的空着。</li>
          <li>低消（元）空着为不设；服务费（%）写 10 就是 10%，空着跟门店默认，填 0 为不收。原来的《桌台列表》（桌台号、桌台类型……）也认，它没有的几列已有的桌不改。</li>
        </ul>
        <div className="flex flex-wrap items-center gap-2">
          <SheetFilePicker sheet={sheet} label="选择导入文件" testId="table-import-file" className="flex-1 basis-64" />
          <a
            href={TEMPLATE_URL}
            download={TABLE_IMPORT_TEMPLATE_FILE}
            className="tap relative flex min-h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="table-import-template"
          >
            <Download className="size-4" aria-hidden />
            下载模板
          </a>
        </div>

        {uncertain && (
          <Notice tone="warning" title="导入结果待确认：已记在本机" data-testid="table-import-uncertain">
            关掉窗口，在桌台上方点「查回」看写没写上；没写上的「按原内容重新提交」（同一个编号只写一次），或确认作废以后再重新导入。不要改了文件再导。
          </Notice>
        )}
        {error && <Notice tone="error" title={error} data-testid="table-import-error" />}

        {preview && (
          <section className="space-y-3" data-testid="table-import-result">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
              <span className="font-bold">共 {preview.rowCount} 行</span>
              <span>
                新建 <b className="num">{preview.createCount}</b> 张
              </span>
              {preview.updateCount > 0 && (
                <span>
                  照表改 <b className="num">{preview.updateCount}</b> 张
                </span>
              )}
              {preview.unchangedCount > 0 && <span className="text-ink-3">已有、没变 {preview.unchangedCount} 张</span>}
              {preview.newZones.length > 0 && <span className="text-ink-3">新加分区：{preview.newZones.join('、')}</span>}
              {preview.issues.length > 0 ? (
                <StatusChip tone="clay" icon={<CircleAlert />} testId="table-import-state">
                  {preview.issues.length} 处要先改好
                </StatusChip>
              ) : nothing ? (
                <StatusChip tone="neutral" testId="table-import-state">
                  表里的桌都已经有了、一样
                </StatusChip>
              ) : (
                <StatusChip tone="pine" icon={<CircleCheck />} testId="table-import-state">
                  可以导入
                </StatusChip>
              )}
            </div>
            {preview.issues.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="table-import-issues">
                {preview.issues.map((i, k) => (
                  <li key={k} className="px-4 py-2">
                    <span className="num font-bold">第 {i.row} 行</span>
                    <span className="ml-2">{i.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {preview.notices.length > 0 && (
              <Notice tone="warning" title="导入前看一眼" data-testid="table-import-notices">
                <ul className="list-disc space-y-0.5 pl-5">
                  {preview.notices.map((n) => (
                    <li key={n}>{n}</li>
                  ))}
                </ul>
              </Notice>
            )}
            {preview.rows.length > 0 && (
              <ul className="max-h-80 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-line bg-card text-[13px]" data-testid="table-import-rows">
                {preview.rows.map((r) => (
                  <li key={r.row} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
                    <span className="num w-14 text-ink-3">第 {r.row} 行</span>
                    <Badge tone={ACTION_TONE[r.action]}>{ACTION_LABEL[r.action]}</Badge>
                    <span className="num min-w-[72px] text-[14px] font-bold">{r.name}</span>
                    <span className="min-w-0 flex-1 text-ink-2">
                      {r.area || '不分区'}
                      {r.newZone ? '（新分区）' : ''} · {r.seats} 座 · {r.roomTypeName ? `包房 ${r.roomTypeName}` : '散台'}
                      {preview.columns.minSpend && r.minSpend > 0 ? ` · 低消 ${formatYuan(r.minSpend)}` : ''}
                      {preview.columns.serviceFee && r.serviceFeeBp !== null ? ` · ${r.serviceFeeBp === 0 ? '不收服务费' : serviceFeeText(r.serviceFeeBp)}` : ''}
                      {preview.columns.sortOrder && r.sortOrder > 0 ? ` · 排序 ${r.sortOrder}` : ''}
                    </span>
                    {r.changes.length > 0 && <span className="basis-full pl-[68px] text-[12px] text-ink-3">改：{r.changes.join('；')}</span>}
                  </li>
                ))}
              </ul>
            )}
            {preview.issues.length === 0 && (
              <div className="space-y-2 rounded-lg border border-line px-4 py-3" data-testid="table-import-mode">
                <p className="text-[13px] font-bold">写入方式</p>
                <Segmented<TableImportMode>
                  size="sm"
                  value={mode}
                  onChange={chooseMode}
                  ariaLabel="桌台的写入方式"
                  options={TABLE_IMPORT_MODES.map((m) => ({ value: m, label: <ModeLabel mode={m} />, disabled: busy === 'apply' }))}
                />
                <p className="text-[12.5px] text-ink-3">{TABLE_IMPORT_MODE_HINTS[mode]}</p>
                {mode === 'replace' && (
                  <div className="space-y-2 text-[13px]" data-testid="table-import-removes">
                    <p className={removes.length ? 'font-semibold text-clay' : 'text-ink-3'}>
                      现有 <span className="num">{preview.current}</span> 张，表里没有、会删掉的：<b className="num">{removes.length}</b> 张
                      {removes.length > 0 ? '（「餐饮 → 桌台」不再列，历史单据照旧）' : ''}
                    </p>
                    {removes.length > 0 && (
                      <p className="num max-h-24 overflow-y-auto overscroll-contain text-[12.5px] text-ink-2 [overflow-wrap:anywhere]">
                        {removes.map((r) => `${r.name}${r.area ? `（${r.area}）` : ''}${r.active ? '' : '·停用'}`).join('、')}
                      </p>
                    )}
                    {inUse.length > 0 ? (
                      <Notice tone="error" title="有客人在用的桌不能删，结账或转台以后再导入" data-testid="table-import-in-use">
                        {inUse.map((r) => `${r.name}（${r.busy}）`).join('、')}
                      </Notice>
                    ) : (
                      removes.length > 0 && (
                        <div className="max-w-xl" data-testid="table-import-confirm">
                          <ConfirmCheck checked={confirmed} onChange={setConfirmed} tone="clay">
                            我已核对：表里没有的 {removes.length} 张桌台会删掉，只留文件里的
                          </ConfirmCheck>
                        </div>
                      )
                    )}
                  </div>
                )}
              </div>
            )}
            {blocked && preview.issues.length === 0 && (
              <p className="text-[12.5px] text-clay" data-testid="table-import-why-not">
                {blocked}
              </p>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
