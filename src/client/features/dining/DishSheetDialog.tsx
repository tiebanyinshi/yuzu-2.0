// 菜品 SKU 表（店主 2026-12-14《菜品SKU-模版》，docs/DISH_SKU_MATRIX.md 第 4 节）：菜品管理里导出、上传、退回上一份。
//   · 选文件直接预览（只读）：有问题的整份不生效，逐行写哪一行、哪道菜、什么问题；没问题的列变更清单（新增、修改、停售、重新上架）；
//   · 确认后一次生效：照菜品维护的老办法带操作编号，没收到结果的进「结果待确认」（类型 sheet），在菜品表上方查回、重提或作废；
//   · 上传记录：最近一次没退过的能整份退回上一份（先看要改什么，再确认）。
//   · 有问题的就在弹窗里改（SM43，店主 2026-12-15「应该在这个弹窗里全部都弄好」）：每处问题下面给那一格的输入框，
//     一行不要了能拿掉，表里没有的菜能点「留着在售」；只改这一次上传，选的文件不变。编码空着的按菜名对上现有的菜。

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, CupSoda, Download, FileSearch, FileUp, History, Undo2 } from 'lucide-react';
import {
  DISH_SHEET_BUFFET_NOTE,
  DISH_SHEET_CHANGE_LABELS,
  DISH_SHEET_FILE,
  DISH_SHEET_WATER_FILE,
  MAX_DISH_SHEET_ROWS,
  type DishSheetApplyResult,
  type DishSheetChange,
  type DishSheetChangeKind,
  type DishSheetFix,
  type DishSheetPreview,
  type DishSheetRow,
  type DishSheetUpload,
} from '@shared/dish-sheet';
import { DINING_OUTLET_LABELS } from '@shared/dining';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { useSession } from '../../lib/session';
import { formatFullDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, ConfirmCheck, Notice, Skeleton } from '../../components/ui';
import { StatusChip } from './DishChips';
import { dishesKey } from './dishQueries';
import { sendDishOp } from './dishPendingStore';
import { IssueFixList, splitIssues, type FixDraft } from './DishSheetFixes';

export const DISH_SHEET_URL = '/api/dining/dishes/sheet';

const KIND_TONE: Record<DishSheetChangeKind, 'pine' | 'yuzu' | 'clay' | 'neutral'> = { new: 'pine', update: 'yuzu', stop: 'clay', resume: 'pine' };
const KIND_ORDER: Record<DishSheetChangeKind, number> = { stop: 0, new: 1, resume: 2, update: 3 };

const useUploads = (enabled: boolean) => useQuery({ queryKey: [...dishesKey, 'sheet-uploads'] as const, queryFn: () => api.get<{ uploads: DishSheetUpload[] }>(DISH_SHEET_URL + '/uploads'), enabled });

/** 有没有要改的：菜、先后、点单分类名单 */
const hasWork = (p: DishSheetPreview) => p.changes.length > 0 || p.reordered > 0 || Object.keys(p.groups).length > 0;

/** 写入按钮为什么点不了（店主 2026-12-11：按钮常驻、灰着写原因） */
function blockedReason(p: DishSheetPreview | null, checked: boolean): string | null {
  if (!p) return '先选文件，看过要改什么';
  if (p.issues.length > 0) {
    return splitIssues(p).other.length === 0
      ? `有 ${p.issues.length} 处要先改好：直接在上面改，改好点「按改的重新核对」（有一处问题整份不生效）`
      : `有 ${p.issues.length} 处要先改好（有一处问题整份不生效）`;
  }
  if (!hasWork(p)) return '表里和现在一样，没有要改的';
  if (p.counts.stop > 0 && !checked) return `表里没有的 ${p.counts.stop} 道菜会停售：先勾上面的「我已核对」`;
  if (!checked) return '先勾上面的「我已核对」';
  return null;
}

/** onKeep：上传时表里没有的菜点「留着在售」（SM43）；退回不给 */
function Changes({ preview, onKeep, busy }: { preview: DishSheetPreview; onKeep?: (ids: number[]) => void; busy?: boolean }) {
  const list = [...preview.changes].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || (a.row ?? 0) - (b.row ?? 0));
  if (list.length === 0) return null;
  const stops = list.flatMap((c) => (c.kind === 'stop' && c.itemId ? [c.itemId] : []));
  return (
    <>
      {onKeep && stops.length > 0 && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
          <span className="font-semibold text-clay">表里没有的 {stops.length} 道会停售（不删，能再上架）；不想停的点「留着在售」</span>
          {stops.length > 1 && (
            <Button size="sm" className="min-h-11" disabled={busy} onClick={() => onKeep(stops)} data-testid="dish-sheet-keep-all">
              全部留着在售
            </Button>
          )}
        </div>
      )}
      <ul className="max-h-72 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-line bg-card text-[13px]" data-testid="dish-sheet-changes">
        {list.map((c: DishSheetChange, k) => (
          <li key={k} className="space-y-0.5 px-4 py-2 [overflow-wrap:anywhere]">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Badge tone={KIND_TONE[c.kind]}>{DISH_SHEET_CHANGE_LABELS[c.kind]}</Badge>
              {c.row !== null && <span className="num text-ink-3">第 {c.row} 行</span>}
              <span className="font-semibold">{c.name}</span>
              {c.code && <span className="num text-ink-3">{c.code}</span>}
              {c.editedSinceExport && <span className="text-[12px] font-semibold text-clay">导出以后改过</span>}
              {onKeep && c.kind === 'stop' && c.itemId && (
                <Button size="sm" className="ml-auto min-h-11" disabled={busy} onClick={() => onKeep([c.itemId!])} data-testid={`dish-sheet-keep-${c.itemId}`}>
                  留着在售
                </Button>
              )}
            </div>
            {c.details.length > 0 && <p className="text-[12.5px] text-ink-3">{c.details.join('；')}</p>}
          </li>
        ))}
      </ul>
    </>
  );
}

/** 在弹窗里改了什么（SM43）：拿掉的行、留着在售的菜，能一处处撤销或全部撤销 */
function LocalEdits({
  preview,
  fixes,
  labels,
  busy,
  onUnskip,
  onUnkeep,
  onReset,
}: {
  preview: DishSheetPreview;
  fixes: Record<number, DishSheetFix>;
  labels: Record<number, string>;
  busy: boolean;
  onUnskip: (row: number) => void;
  onUnkeep: (id: number) => void;
  onReset: () => void;
}) {
  const all = Object.values(fixes);
  const skipped = all.filter((f) => f.skip);
  const edited = all.length - skipped.length;
  if (all.length === 0 && preview.kept.length === 0) return null;
  return (
    <div className="space-y-2 rounded-lg border border-line bg-paper px-4 py-3 text-[13px]" data-testid="dish-sheet-local">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="font-semibold">
          在这里{[edited ? `改了 ${edited} 行` : '', skipped.length ? `拿掉 ${skipped.length} 行` : '', preview.kept.length ? `留着在售 ${preview.kept.length} 道` : ''].filter(Boolean).join('、')}
        </span>
        <span className="text-ink-3">只改这一次上传，选的文件不变；下次再传先导出新表</span>
        <Button size="sm" variant="ghost" className="ml-auto min-h-11" disabled={busy} onClick={onReset} data-testid="dish-sheet-local-reset">
          全部撤销
        </Button>
      </div>
      {skipped.map((f) => (
        <div key={f.row} className="flex flex-wrap items-center gap-x-2" data-testid={`dish-sheet-skipped-${f.row}`}>
          <span className="num text-ink-3">第 {f.row} 行</span>
          <span className="font-semibold">{labels[f.row] || '（没写菜名）'}</span>
          <span className="text-ink-3">不要了</span>
          <Button size="sm" variant="ghost" className="min-h-11" disabled={busy} onClick={() => onUnskip(f.row)}>
            撤销
          </Button>
        </div>
      ))}
      {preview.kept.map((k) => (
        <div key={k.itemId} className="flex flex-wrap items-center gap-x-2" data-testid={`dish-sheet-kept-${k.itemId}`}>
          <span className="font-semibold">{k.name}</span>
          {k.code && <span className="num text-ink-3">{k.code}</span>}
          <span className="text-ink-3">表里没有，留着在售</span>
          <Button size="sm" variant="ghost" className="min-h-11" disabled={busy} onClick={() => onUnkeep(k.itemId)} data-testid={`dish-sheet-unkeep-${k.itemId}`}>
            还是停售
          </Button>
        </div>
      ))}
    </div>
  );
}

function Summary({ preview }: { preview: DishSheetPreview }) {
  const n = preview.counts;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13.5px]" data-testid="dish-sheet-summary">
      <span className="font-bold">共 {preview.rows.length} 行</span>
      <span className="text-ink-3">管 {preview.outlets.map((o) => DINING_OUTLET_LABELS[o]).join('、') || '—'}</span>
      {n.new > 0 && (
        <span>
          新增 <b className="num">{n.new}</b>
        </span>
      )}
      {n.update > 0 && (
        <span>
          修改 <b className="num">{n.update}</b>
        </span>
      )}
      {n.resume > 0 && (
        <span>
          重新上架 <b className="num">{n.resume}</b>
        </span>
      )}
      {n.stop > 0 && (
        <span className="font-semibold text-clay">
          停售 <b className="num">{n.stop}</b>
        </span>
      )}
      {preview.reordered > 0 && <span className="text-ink-3">调先后 {preview.reordered} 道</span>}
      {Object.entries(preview.groups).map(([o, list]) => (
        <span key={o} className="text-ink-3" data-testid={`dish-sheet-groups-${o}`}>
          {DINING_OUTLET_LABELS[o as 'restaurant' | 'water']}分类：{list.join('、')}
        </span>
      ))}
      {n.unchanged > 0 && <span className="text-ink-3">不变 {n.unchanged}</span>}
      {preview.issues.length > 0 ? (
        <StatusChip tone="clay" icon={<CircleAlert />} testId="dish-sheet-state">
          {preview.issues.length} 处要先改好
        </StatusChip>
      ) : !hasWork(preview) ? (
        <StatusChip tone="neutral" testId="dish-sheet-state">
          没有要改的
        </StatusChip>
      ) : (
        <StatusChip tone="pine" icon={<CircleCheck />} testId="dish-sheet-state">
          可以生效
        </StatusChip>
      )}
    </div>
  );
}

function IssueList({ items, tone, testId }: { items: DishSheetPreview['issues']; tone: 'clay' | 'yuzu'; testId: string }) {
  if (items.length === 0) return null;
  return (
    <ul
      className={
        tone === 'clay'
          ? 'max-h-48 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]'
          : 'max-h-40 divide-y divide-line/70 overflow-y-auto overscroll-contain rounded-lg border border-line bg-paper text-[13px]'
      }
      data-testid={testId}
    >
      {items.map((i, k) => (
        <li key={k} className="px-4 py-2 [overflow-wrap:anywhere]">
          {i.row > 0 && <span className="num font-bold">第 {i.row} 行</span>}
          {i.name && <span className="ml-2 font-semibold">{i.name}</span>}
          <span className="ml-2">{i.message}</span>
        </li>
      ))}
    </ul>
  );
}

/** 上传菜品表 */
export function DishSheetDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const session = useSession();
  const toast = useToast();
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<DishSheetPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  // 弹窗里改的（SM43）：核对过的修改、还没核对的、拿掉的行叫什么、留着在售的菜
  const [fixes, setFixes] = useState<Record<number, DishSheetFix>>({});
  const [drafts, setDrafts] = useState<Record<number, FixDraft>>({});
  const [labels, setLabels] = useState<Record<number, string>>({});
  const [keep, setKeep] = useState<number[]>([]);
  const selection = useRef(0);
  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setChecked(false);
    setBusy(null);
    setError(null);
    setFixes({});
    setDrafts({});
    setLabels({});
    setKeep([]);
  };
  useResetOnOpen(open, reset);
  const runPreview = async (f: LoadedTable, ticket: number, nextFixes: Record<number, DishSheetFix> = fixes, nextKeep: number[] = keep) => {
    setBusy('preview');
    setError(null);
    try {
      const result = await api.post<DishSheetPreview>(
        DISH_SHEET_URL + '/preview',
        { fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64, fixes: Object.values(nextFixes), keep: nextKeep },
        { timeoutMs: 60_000 },
      );
      if (selection.current !== ticket) return;
      setPreview(result);
      setChecked(false);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };
  const choose = async (picked: File | undefined) => {
    reset();
    if (!picked) return;
    const ticket = selection.current;
    setBusy('read');
    try {
      const loaded = await loadTableFile(picked);
      if (selection.current !== ticket) return;
      setFile(loaded);
      await runPreview(loaded, ticket, {}, []);
    } catch (e) {
      if (selection.current === ticket) {
        setError(errorMessage(e));
        setBusy(null);
      }
    }
  };
  // 改了以后按文件 + 修改重新核对；修改先记下（核对失败也不丢），没核对的清掉
  const recheck = (nextFixes: Record<number, DishSheetFix>, nextKeep: number[]) => {
    if (!file) return;
    setFixes(nextFixes);
    setKeep(nextKeep);
    void runPreview(file, selection.current, nextFixes, nextKeep);
  };
  const applyDrafts = () => {
    const next = { ...fixes };
    for (const [row, d] of Object.entries(drafts)) next[Number(row)] = { ...next[Number(row)], ...d, row: Number(row) };
    setDrafts({});
    recheck(next, keep);
  };
  const skipRow = (row: DishSheetRow) => {
    setLabels((l) => ({ ...l, [row.row]: row.name }));
    setDrafts(({ [row.row]: _, ...rest }) => rest);
    recheck({ ...fixes, [row.row]: { row: row.row, skip: true } }, keep);
  };
  const unskip = (row: number) => {
    const { [row]: _, ...rest } = fixes;
    recheck(rest, keep);
  };
  const blocked = blockedReason(preview, checked);
  const apply = async () => {
    if (!file || !preview || blocked) return;
    setBusy('apply');
    setError(null);
    const key = uuid();
    try {
      const r = await sendDishOp<DishSheetApplyResult>({
        key,
        type: 'sheet',
        itemId: null,
        method: 'post',
        url: DISH_SHEET_URL,
        body: { clientKey: key, fileName: file.fileName, rows: preview.rows, exportedAt: preview.exportedAt, keep: preview.kept.map((k) => k.itemId), digest: preview.digest },
        summary: `上传菜品表 ${file.fileName}`.slice(0, 120),
        staffName: session.staff.displayName,
      });
      toast({ tone: 'success', title: `菜品表已生效：改了 ${r.changed} 道`, body: '点单页、出品单马上按新的来；传错了在「上传记录」里退回上一份。' });
      onDone();
      onClose();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '上传菜品表的结果待确认', body: '已记在本机：在菜品表上方查回、按原内容重新提交或确认作废。' });
        onDone();
        onClose();
        return;
      }
      setError(errorMessage(e));
      if (isRejected(e)) setPreview(null);
      setBusy(null);
    }
  };

  return (
    <>
      <Dialog
        open={open && !historyOpen}
        onClose={busy === 'apply' ? () => {} : onClose}
        title="上传菜品表"
        description="一道菜一行。先导出现在的表改好再传：先核对、列出要改什么，确认后一次生效；传错了能整份退回上一份。"
        width="max-w-3xl"
        footer={
          <>
            <Button variant="ghost" className="min-h-11" icon={<History className="size-4" />} onClick={() => setHistoryOpen(true)} disabled={busy === 'apply'} data-testid="dish-sheet-history">
              上传记录
            </Button>
            <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy === 'apply'}>
              关闭
            </Button>
            <Button
              className="min-h-11"
              disabled={!file || busy === 'apply' || busy === 'read'}
              loading={busy === 'preview'}
              icon={<FileSearch className="size-4" />}
              onClick={applyDrafts}
              data-testid="dish-sheet-preview"
            >
              重新核对
            </Button>
            <Button
              variant="primary"
              className="min-h-11"
              disabled={!!blocked || busy !== null}
              loading={busy === 'apply'}
              icon={<CircleCheck className="size-4" />}
              onClick={() => void apply()}
              data-testid="dish-sheet-apply"
            >
              确认生效
            </Button>
          </>
        }
      >
        <div className="space-y-3" data-testid="dish-sheet">
          <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] leading-relaxed text-ink-3">
            <li>
              SKU 编码别改；编码空着的按菜名对上现有的菜，对不上的当新菜，上传后发号。表里没有的菜停售（只看表里出现的餐厅 / 水吧 / 果吧那几处），不删，不想停的点「留着在售」。有问题的直接在下面改。
            </li>
            <li>出餐时间、出餐位置写「√」；档口1 必填，档口2、档口3 是同时出单档口。售价写元；新菜空着先记成草稿。一次最多 {MAX_DISH_SHEET_ROWS} 行。</li>
            <li>{DISH_SHEET_BUFFET_NOTE}。酒水要全天卖，四个出餐时间都勾。</li>
            <li>
              水吧饮品的温度、糖度在最后两列，几种用「/」隔开，如「正常冰/少冰/少少冰/去冰」「冰沙」「冷/热」，第一个是默认；空着 =
              不设。只配水吧的，导出「水吧饮品表」：只有水吧的饮品，传回去只改水吧。
            </li>
          </ul>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex min-h-11 min-w-0 flex-1 basis-64 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
              <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 truncate font-semibold">
                {busy === 'read' ? '读取中…' : busy === 'preview' ? '核对中…' : file ? `${file.fileName}（${file.encoding}）` : '选择菜品表（.xlsx）'}
              </span>
              <input
                type="file"
                accept=".csv,.xlsx,text/csv"
                className="sr-only"
                aria-label="选择菜品表"
                disabled={busy === 'apply'}
                onChange={(e) => {
                  void choose(e.target.files?.[0]);
                  e.target.value = '';
                }}
                data-testid="dish-sheet-file"
              />
            </label>
            <a
              href={DISH_SHEET_URL + '.xlsx'}
              download={DISH_SHEET_FILE}
              className="tap relative flex min-h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
              data-testid="dish-sheet-download"
            >
              <Download className="size-4" aria-hidden />
              导出现在的表
            </a>
            <a
              href={DISH_SHEET_URL + '.xlsx?outlet=water'}
              download={DISH_SHEET_WATER_FILE}
              className="tap relative flex min-h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
              data-testid="dish-sheet-download-water"
            >
              <CupSoda className="size-4" aria-hidden />
              导出水吧饮品表
            </a>
          </div>
          {error && <Notice tone="error" title={error} data-testid="dish-sheet-error" />}
          {preview && (
            <section className="space-y-3" data-testid="dish-sheet-result">
              <Summary preview={preview} />
              <IssueFixList
                preview={preview}
                drafts={drafts}
                busy={busy !== null}
                onDraft={(row, patch) => setDrafts((d) => ({ ...d, [row]: { ...d[row], ...patch } }))}
                onSkip={skipRow}
                onRecheck={applyDrafts}
              />
              <LocalEdits
                preview={preview}
                fixes={fixes}
                labels={labels}
                busy={busy !== null}
                onUnskip={unskip}
                onUnkeep={(id) =>
                  recheck(
                    fixes,
                    keep.filter((x) => x !== id),
                  )
                }
                onReset={() => {
                  setDrafts({});
                  recheck({}, []);
                }}
              />
              <Changes preview={preview} busy={busy !== null} onKeep={(ids) => recheck(fixes, [...new Set([...keep, ...ids])])} />
              {preview.notes.length > 0 && (
                <>
                  <p className="text-[12.5px] font-semibold text-ink-2">提醒（不拦）</p>
                  <IssueList items={preview.notes} tone="yuzu" testId="dish-sheet-notes" />
                </>
              )}
              {preview.issues.length === 0 && hasWork(preview) && (
                <ConfirmCheck checked={checked} onChange={setChecked} tone={preview.counts.stop > 0 ? 'clay' : 'pine'}>
                  我已核对上面要改的{preview.counts.stop > 0 ? `，表里没有的 ${preview.counts.stop} 道菜会停售` : ''}
                </ConfirmCheck>
              )}
            </section>
          )}
          {blocked && preview && (
            <p className="text-[12.5px] text-ink-3" data-testid="dish-sheet-blocked">
              {blocked}
            </p>
          )}
        </div>
      </Dialog>
      <DishSheetHistory open={open && historyOpen} onClose={() => setHistoryOpen(false)} onDone={onDone} />
    </>
  );
}

/** 上传记录与退回上一份 */
function DishSheetHistory({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const session = useSession();
  const toast = useToast();
  const list = useUploads(open);
  const [target, setTarget] = useState<DishSheetUpload | null>(null);
  const [preview, setPreview] = useState<DishSheetPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useResetOnOpen(open, () => {
    setTarget(null);
    setPreview(null);
    setChecked(false);
    setError(null);
  });
  const look = async (u: DishSheetUpload) => {
    setTarget(u);
    setPreview(null);
    setChecked(false);
    setError(null);
    setBusy(true);
    try {
      setPreview(await api.post<DishSheetPreview>(DISH_SHEET_URL + '/rollback/preview', { uploadId: u.id }));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  const rollback = async () => {
    if (!target || !preview || !checked) return;
    setBusy(true);
    setError(null);
    const key = uuid();
    try {
      const r = await sendDishOp<DishSheetApplyResult>({
        key,
        type: 'sheet_rollback',
        itemId: null,
        method: 'post',
        url: DISH_SHEET_URL + '/rollback',
        body: { clientKey: key, uploadId: target.id, digest: preview.digest },
        summary: `退回菜品表（第 ${target.id} 次上传）`,
        staffName: session.staff.displayName,
      });
      toast({ tone: 'success', title: `已退回上一份：改回了 ${r.changed} 道` });
      onDone();
      setTarget(null);
      setPreview(null);
      void list.refetch();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '退回的结果待确认', body: '已记在本机：在菜品表上方查回、按原内容重新提交或确认作废。' });
        onDone();
        onClose();
        return;
      }
      setError(errorMessage(e));
      if (isRejected(e)) setPreview(null);
    } finally {
      setBusy(false);
    }
  };
  const uploads = list.data?.uploads ?? [];
  return (
    <Dialog
      open={open}
      onClose={busy ? () => {} : onClose}
      title={target ? `退回第 ${target.id} 次上传？` : '菜品表上传记录'}
      description={target ? '改回那一次上传之前的样子：那一次新加的菜停售，改过的改回去。只能退最近一次。' : '最近 20 次。只能退回最近一次、没退过的上传。'}
      width="max-w-3xl"
      footer={
        target ? (
          <>
            <Button variant="ghost" className="min-h-11" disabled={busy} onClick={() => setTarget(null)}>
              返回
            </Button>
            <Button
              variant="danger"
              className="min-h-11"
              icon={<Undo2 className="size-4" />}
              disabled={!preview || !checked || preview.issues.length > 0 || busy}
              loading={busy}
              onClick={() => void rollback()}
              data-testid="dish-sheet-rollback-confirm"
            >
              确认退回
            </Button>
          </>
        ) : (
          <Button variant="ghost" className="min-h-11" onClick={onClose}>
            关闭
          </Button>
        )
      }
    >
      {error && <Notice tone="error" title={error} />}
      {target ? (
        !preview ? (
          <Skeleton className="h-32" />
        ) : (
          <section className="space-y-3" data-testid="dish-sheet-rollback">
            <Summary preview={preview} />
            <IssueList items={preview.issues} tone="clay" testId="dish-sheet-rollback-issues" />
            <Changes preview={preview} />
            <IssueList items={preview.notes} tone="yuzu" testId="dish-sheet-rollback-notes" />
            {preview.issues.length === 0 && (
              <ConfirmCheck checked={checked} onChange={setChecked} tone="clay">
                我已核对，退回上面这些
              </ConfirmCheck>
            )}
          </section>
        )
      ) : list.isPending ? (
        <Skeleton className="h-32" />
      ) : uploads.length === 0 ? (
        <p className="py-6 text-center text-[14px] text-ink-3">还没传过菜品表。</p>
      ) : (
        <ul className="divide-y divide-line/70 rounded-lg border border-line text-[13px]" data-testid="dish-sheet-uploads">
          {uploads.map((u) => (
            <li key={u.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
              <span className="num text-ink-3">#{u.id}</span>
              <span className="font-semibold">{u.kind === 'rollback' ? '退回' : u.fileName || '上传'}</span>
              <span className="min-w-0 flex-1 text-ink-3 [overflow-wrap:anywhere]">{u.summary}</span>
              <span className="text-ink-3">
                {u.staffName} · {formatFullDateTime(u.createdAt)}
              </span>
              {u.rolledBackAt && <Badge tone="neutral">已退回（{u.rolledBackBy}）</Badge>}
              {u.canRollback && (
                <Button size="sm" className="min-h-11" icon={<Undo2 className="size-4" />} disabled={busy} onClick={() => void look(u)} data-testid={`dish-sheet-rollback-${u.id}`}>
                  退回上一份
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}
