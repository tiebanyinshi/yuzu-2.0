// 菜品管理：导入（8.1.15，docs/DISHES_V8115.md 第 6 节）。Excel（.xlsx）或 CSV，先预览再生效：
// 预览列出新建、修改、没变的各几道与每一道改什么，逐行写问题；有一行有问题整份不写。
// 生效带回预览的摘要（预览以后菜被别人改过就拒绝，请重新预览）与操作编号；有改价要写原因。
// 8.1.16：生效没收到结果的进「结果待确认」（dishPendingStore.ts）：查回、按原内容重新提交或确认作废之前不能再导入。
// 2026-12-11：「下载模板」换成门店的《菜品和奶茶导入模板》（服务端照原表生成）；「导出全部」的表照旧能导回来。
// 同一天店主要「不用填完也能导」：门店模板有问题的行跳过、别的照导，缺东西的新菜标「草稿 · 缺…」（先下架）；
// 还没有的小类、分区列在预览上（导入时建），没写明哪一处的小类在这里选放餐厅还是水吧，选了重新预览。

import { useRef, useState } from 'react';
import { CircleAlert, CircleCheck, Download, FilePen, FileSearch, FileUp, Tag } from 'lucide-react';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import {
  DISH_SHEET_COLUMNS,
  DISH_SHEET_HINT,
  DISH_STORE_TEMPLATE_FILE,
  DISH_STORE_TEMPLATE_HINT,
  dishDraftText,
  MAX_PRICE_REASON,
  type DishImportPreview,
  type DishImportResult,
} from '@shared/dishes';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useReasons, useSession } from '../../lib/session';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { ReasonChips } from '../../components/ReasonChips';
import { Badge, Button, Field, Input, Notice, Segmented } from '../../components/ui';
import { StatusChip } from './DishChips';
import { DishPendingNotice } from './DishPendingNotice';
import { pendingOf, sendDishOp, useDishPending } from './dishPendingStore';
import { useRefreshDishes } from './dishQueries';

const TEMPLATE_URL = '/api/dining/dishes/import/template';
type GroupOutlet = 'restaurant' | 'water';

export function DishImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (r: DishImportResult) => void }) {
  const reasons = useReasons('dishPriceReasons');
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<DishImportPreview | null>(null);
  const [reason, setReason] = useState('');
  // 门店模板：没写明哪一处的新小类放餐厅还是水吧（预览上选的，生效时一起带上）
  const [groupOutlets, setGroupOutlets] = useState<Record<string, GroupOutlet>>({});
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 每换一次文件就加一：晚回来的读取、预览对不上现在选的文件，丢掉
  const selection = useRef(0);
  const session = useSession();
  const refreshDishes = useRefreshDishes();
  // 上一次生效的结果待确认：处理好之前不能再导入
  const waiting = pendingOf(useDishPending(), 'import');
  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setReason('');
    setGroupOutlets({});
    setBusy(null);
    setError(null);
  };
  useResetOnOpen(open, reset);
  const body = (outlets = groupOutlets) => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64, ...(Object.keys(outlets).length ? { groupOutlets: outlets } : {}) });

  const choose = async (f: File | undefined) => {
    reset();
    if (!f) return;
    const ticket = selection.current;
    setBusy('read');
    try {
      const loaded = await loadTableFile(f);
      if (selection.current === ticket) setFile(loaded);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  const runPreview = async (outlets = groupOutlets) => {
    if (!file) return;
    const ticket = selection.current;
    setBusy('preview');
    setError(null);
    try {
      const result = await api.post<DishImportPreview>('/api/dining/dishes/import/preview', body(outlets), { timeoutMs: 60_000 });
      if (selection.current === ticket) setPreview(result);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  /** 换了新小类放哪：记下来、重新预览（生效带的摘要按选的算） */
  const placeGroup = (name: string, outlet: GroupOutlet) => {
    const next = { ...groupOutlets, [name]: outlet };
    setGroupOutlets(next);
    void runPreview(next);
  };

  const needReason = (preview?.priceChangeCount ?? 0) > 0;
  const nothing = !!preview && preview.createCount + preview.updateCount === 0;
  // 门店模板有问题的行跳过、别的照导；原来的表一行有问题整份不写
  const lenient = !!preview?.lenient;
  const blocked = waiting
    ? '上一次导入的结果待确认'
    : !preview
      ? '先预览'
      : preview.issues.length > 0 && !lenient
        ? '有问题的行要先改好'
        : nothing
          ? '没有要改的'
          : busy === 'preview'
            ? '正在重新预览'
            : needReason && reason.trim().length < 2
              ? '有改价，请写原因'
              : null;

  const apply = async () => {
    if (!file || !preview || blocked) return;
    const key = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendDishOp<DishImportResult>({
        key,
        type: 'import',
        itemId: null,
        method: 'post',
        url: '/api/dining/dishes/import',
        body: { clientKey: key, ...body(), planHash: preview.planHash, reason: reason.trim() },
        summary: `导入「${file.fileName}」（新建 ${preview.createCount} 道、修改 ${preview.updateCount} 道${preview.draftCount ? `，其中草稿 ${preview.draftCount} 道` : ''}）`,
        staffName: session.staff.displayName,
      });
      onDone(r);
    } catch (e) {
      // 没收到结果：记录留在本机，上方出现「结果待确认」那一条
      if (!(e instanceof UncertainError)) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="导入菜品"
      description="先预览、再生效。门店模板不用填完：有问题的行跳过，缺东西的新菜导成草稿（先下架）；「导出全部」的表有一行有问题就都不写。"
      width="max-w-3xl"
      footer={
        <>
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            关闭
          </Button>
          <Button className="min-h-11" disabled={!file} loading={busy === 'preview'} icon={<FileSearch className="size-4" />} onClick={() => void runPreview()} data-testid="dish-import-preview">
            预览
          </Button>
          <Button
            variant="primary"
            className="min-h-11"
            disabled={!!blocked}
            title={blocked ?? undefined}
            loading={busy === 'apply'}
            icon={<CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="dish-import-apply"
          >
            生效
          </Button>
        </>
      }
    >
      <div className="space-y-3" data-testid="dish-import">
        {waiting && (
          <DishPendingNotice
            op={waiting}
            onApplied={() => {
              refreshDishes();
              onClose();
            }}
            onAbandoned={() => setPreview(null)}
          />
        )}
        <p className="text-[12.5px] leading-relaxed text-ink-3">{DISH_STORE_TEMPLATE_HINT}</p>
        <div className="flex flex-wrap items-center gap-2">
          <label className="flex min-h-11 min-w-0 flex-1 basis-64 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
            <FileUp className="size-5 shrink-0 text-ink-3" />
            <span className="min-w-0 truncate font-semibold">{file ? `${file.fileName}（${file.encoding}）` : busy === 'read' ? '读取中…' : '选择 Excel（.xlsx）或 CSV 文件'}</span>
            <input
              type="file"
              accept=".csv,.xlsx,text/csv"
              className="sr-only"
              aria-label="选择导入文件"
              disabled={busy === 'preview' || busy === 'apply'}
              onChange={(e) => void choose(e.target.files?.[0])}
              data-testid="dish-import-file"
            />
          </label>
          <a
            href={TEMPLATE_URL}
            download={DISH_STORE_TEMPLATE_FILE}
            className="tap relative flex min-h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="dish-import-template"
          >
            <Download className="size-4" aria-hidden />
            下载模板
          </a>
        </div>
        <details className="text-[12.5px] leading-relaxed text-ink-3">
          <summary className="cursor-pointer">改已有的菜：用「导出全部」的表</summary>
          <p className="mt-1">
            先点菜品表上的「导出全部」，在导出的表里改，再导回来（有「SKU 编码」或「编号」的按它对，可以改名）。列：{DISH_SHEET_COLUMNS.join('、')}。{DISH_SHEET_HINT}
          </p>
        </details>

        {error && <Notice tone="error" title={error} data-testid="dish-import-error" />}

        {preview && (
          <section className="space-y-3" data-testid="dish-import-result">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]">
              <span className="font-bold">共 {preview.rowCount} 行</span>
              <span>
                新建 <b className="num">{preview.createCount}</b> 道
              </span>
              <span>
                修改 <b className="num">{preview.updateCount}</b> 道
              </span>
              <span className="text-ink-3">没变 {preview.unchangedCount} 道</span>
              {preview.priceChangeCount > 0 && (
                <StatusChip tone="ember" icon={<Tag />}>
                  改价 {preview.priceChangeCount} 道
                </StatusChip>
              )}
              {(preview.draftCount ?? 0) > 0 && (
                <StatusChip tone="ember" icon={<FilePen />} testId="dish-import-drafts">
                  草稿 {preview.draftCount} 道
                </StatusChip>
              )}
              {preview.issues.length > 0 && lenient && (
                <StatusChip tone="clay" icon={<CircleAlert />} testId="dish-import-skipped">
                  跳过 {new Set(preview.issues.map((i) => i.row)).size} 行
                </StatusChip>
              )}
              {preview.issues.length > 0 && !lenient ? (
                <StatusChip tone="clay" icon={<CircleAlert />} testId="dish-import-state">
                  {preview.issues.length} 处要先改好
                </StatusChip>
              ) : nothing ? (
                <StatusChip tone="neutral" testId="dish-import-state">
                  {preview.issues.length > 0 ? '没有能导的：没变的已经是这样，跳过的行见下面' : '没有要改的：表里的菜已经都是这样了'}
                </StatusChip>
              ) : (
                <StatusChip tone="pine" icon={<CircleCheck />} testId="dish-import-state">
                  可以生效
                </StatusChip>
              )}
            </div>
            {preview.ignoredColumns && preview.ignoredColumns.length > 0 && (
              <Notice tone="info" title={`这几列系统里没有对应的设置，不导入（不影响别的列）：${preview.ignoredColumns.join('、')}`} data-testid="dish-import-ignored" />
            )}
            {(preview.newGroups ?? []).length > 0 && (
              <section className="rounded-lg border border-line bg-card px-4 py-3 text-[13px]" data-testid="dish-import-new-groups">
                <p className="font-bold">导入时新建这几个小类（点单页的分类）</p>
                <p className="mt-0.5 text-[12.5px] text-ink-3">没写明「餐厅·」「水吧·」的按名字猜了放哪，不对的在这里改，改了会重新预览。</p>
                <ul className="mt-2 space-y-2">
                  {preview.newGroups!.map((g) => (
                    <li key={`${g.outlet}:${g.name}`} className="flex flex-wrap items-center gap-x-3 gap-y-1" data-testid={`dish-import-new-group-${g.name}`}>
                      <span className="min-w-0 font-semibold">{g.name}</span>
                      <span className="text-ink-3">{g.rows} 道菜</span>
                      {g.fixed ? (
                        <Badge>{DINING_OUTLET_LABELS[g.outlet]}</Badge>
                      ) : (
                        <Segmented<GroupOutlet>
                          ariaLabel={`「${g.name}」放在哪`}
                          value={groupOutlets[g.name] ?? g.outlet}
                          onChange={(v) => placeGroup(g.name, v)}
                          options={(['restaurant', 'water'] as const).map((o) => ({ value: o, label: DINING_OUTLET_LABELS[o], disabled: busy !== null }))}
                        />
                      )}
                      {g.error && <span className="text-clay">建不了：{g.error}（用到它的新菜成草稿）</span>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {(preview.newZones ?? []).length > 0 && <Notice tone="info" title={`导入时新加分区：${preview.newZones!.join('、')}`} data-testid="dish-import-new-zones" />}
            {preview.issues.length > 0 && lenient && <p className="text-[13px] font-semibold text-clay">这几行跳过、不导入（改好以后可以再导一次）：</p>}
            {preview.issues.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="dish-import-issues">
                {preview.issues.map((i, k) => (
                  <li key={k} className="px-4 py-2">
                    <span className="num font-bold">第 {i.row} 行</span>
                    <span className="ml-2">{i.message}</span>
                  </li>
                ))}
              </ul>
            )}
            {preview.changes.length > 0 && (
              <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card text-[13px]" data-testid="dish-import-changes">
                {preview.changes.map((c, k) => (
                  <li key={`${c.row}-${k}`} className="px-4 py-2">
                    <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <span className="num text-ink-3">第 {c.row} 行</span>
                      <Badge tone={c.action === 'create' ? 'pine' : 'lake'}>{c.action === 'create' ? '新建' : '修改'}</Badge>
                      <span className="text-[14px] font-bold">{c.name}</span>
                      {c.draft && <Badge tone="ember">{dishDraftText(c.draft)}</Badge>}
                    </p>
                    <p className="mt-0.5 text-[16px] text-ink-2">{c.fields.join('；')}</p>
                    {c.notes && <p className="mt-0.5 text-[12.5px] text-ink-3">{c.notes.join('；')}</p>}
                  </li>
                ))}
              </ul>
            )}
            {(preview.remarks ?? []).length > 0 && (
              <section className="text-[13px]" data-testid="dish-import-remarks">
                <p className="font-semibold text-ink-2">这几行没有要改的，有的格子没用上（不挡导入）：</p>
                <ul className="mt-1 divide-y divide-line/70 rounded-lg border border-line bg-card">
                  {preview.remarks!.map((i, k) => (
                    <li key={k} className="px-4 py-2">
                      <span className="num font-bold">第 {i.row} 行</span>
                      <span className="ml-2 text-ink-2">{i.message}</span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {needReason && (lenient || preview.issues.length === 0) && (
              <Field label="改价原因（这份表里有改价，记进改价记录）" htmlFor="dish-import-reason">
                <ReasonChips reasons={reasons} value={reason} onPick={setReason} disabled={busy !== null} />
                <Input id="dish-import-reason" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={MAX_PRICE_REASON} placeholder="例如 菜单调整" data-testid="dish-import-reason" />
              </Field>
            )}
          </section>
        )}
      </div>
    </Dialog>
  );
}
