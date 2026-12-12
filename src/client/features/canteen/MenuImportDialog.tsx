// 菜单 → 「导入一周菜单」（店主 2026-12-12，docs/CANTEEN.md 第 7.1 节）：厨房每周发的员工餐菜单表（.xls / .xlsx / CSV），
// 先预览一周每天每餐要怎么处理（新建、换成表里的、不用动、不导），再导入。
// 第一天的日子按表里写的（「12月14号-12月20号」、表头的日子、文件名）；认不出、认错了在这里选。导入后直接发布或存成草稿。
// 导入不带操作编号，带预览算出的摘要（与商品库导入一样）：没收到结果时这一次可能已经生效——预览作废、请重新预览，
// 已经导进去的会显示「不用动」，再点导入回「没有要改的」，不会做两遍。

import { useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { CircleAlert, CircleCheck, FileSearch, FileUp } from 'lucide-react';
import { MEAL_EMOJI, MEAL_LABELS, type MenuImportItem, type MenuImportPreview, type MenuImportResult, type MenuImportStatus } from '@shared/canteen';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { Dialog } from '../../components/Overlay';
import { Badge, Button, Field, Input, Notice, Segmented } from '../../components/ui';

const WEEK = ['日', '一', '二', '三', '四', '五', '六'];
const dayLabel = (d: string) => `${Number(d.slice(5, 7))}月${Number(d.slice(8, 10))}日（周${WEEK[new Date(`${d}T00:00:00Z`).getUTCDay()]}）`;

const STATUS: Record<MenuImportStatus, { label: string; tone: 'pine' | 'lake' | 'neutral' | 'clay' }> = {
  create: { label: '新建', tone: 'pine' },
  update: { label: '换成表里的', tone: 'lake' },
  same: { label: '不用动', tone: 'neutral' },
  skip: { label: '不导', tone: 'clay' },
};
const SOURCE: Record<MenuImportPreview['dateSource'], string> = { input: '按上面选的', header: '按表头写的日子', title: '按表上的标题', file: '按文件名' };

/** 没收到明确结果（超时、断网、服务器出错）：这一次可能已经生效 */
const maybeApplied = (e: unknown) => !isRejected(e) && !(e instanceof UncertainError && e.reason === 'offline');

export function MenuImportDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: (r: MenuImportResult) => void }) {
  const qc = useQueryClient();
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [firstDate, setFirstDate] = useState('');
  const [mode, setMode] = useState<'publish' | 'draft'>('publish');
  const [preview, setPreview] = useState<MenuImportPreview | null>(null);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // 每换一次文件就加一：晚回来的读取、预览对不上现在选的文件，丢掉；换日子、发布方式只让预览作废（previewSeq）
  const selection = useRef(0);
  const previewSeq = useRef(0);
  const reset = () => {
    selection.current += 1;
    previewSeq.current += 1;
    setFile(null);
    setFirstDate('');
    setMode('publish');
    setPreview(null);
    setBusy(null);
    setError(null);
  };
  useResetOnOpen(open, reset);
  /** 换了日子或发布方式：预览作废（摘要里带着它们），正在等的预览回来也不用 */
  const changed = () => {
    previewSeq.current += 1;
    setPreview(null);
    setError(null);
    setBusy((b) => (b === 'preview' ? null : b));
  };
  const body = () => ({ fileName: file!.fileName, csv: file!.csv, xlsxBase64: file!.xlsxBase64, publish: mode === 'publish', ...(firstDate ? { firstDate } : {}) });

  const choose = async (f: File | undefined) => {
    selection.current += 1;
    previewSeq.current += 1;
    setFile(null);
    setPreview(null);
    setError(null);
    if (!f) return;
    const ticket = selection.current;
    setBusy('read');
    try {
      const loaded = await loadTableFile(f, { xls: true });
      if (selection.current === ticket) setFile(loaded);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  const runPreview = async () => {
    if (!file) return;
    const ticket = selection.current;
    const seq = ++previewSeq.current;
    const current = () => selection.current === ticket && previewSeq.current === seq;
    setBusy('preview');
    setError(null);
    try {
      const result = await api.post<MenuImportPreview>('/api/erp/canteen/menus/import/preview', body(), { timeoutMs: 60_000 });
      if (current()) setPreview(result);
    } catch (e) {
      if (current()) setError(errorMessage(e));
    } finally {
      if (current()) setBusy(null);
    }
  };

  const todo = preview ? preview.counts.create + preview.counts.update : 0;
  const blocked = !preview ? '先预览' : todo === 0 ? '表里的每一餐都已经是这个样子，不用导入' : null;

  const apply = async () => {
    if (!file || !preview || blocked) return;
    const ticket = selection.current;
    setBusy('apply');
    setError(null);
    try {
      const r = await api.post<MenuImportResult>('/api/erp/canteen/menus/import', { ...body(), planHash: preview.planHash }, { timeoutMs: 60_000 });
      onDone(r);
    } catch (e) {
      if (selection.current !== ticket) return;
      if (maybeApplied(e)) {
        // 这一次可能已经导进去了：预览作废，请重新预览（已经导进去的显示「不用动」，再导入回「没有要改的」）
        setPreview(null);
        void qc.invalidateQueries({ queryKey: ['canteen', 'menus'] });
        void qc.invalidateQueries({ queryKey: ['canteen', 'overview'] });
        setError(`${errorMessage(e)}：这一次可能已经导进去了。请点「预览」重新看一遍——已经导进去的会显示「不用动」`);
      } else setError(errorMessage(e));
    } finally {
      if (selection.current === ticket) setBusy(null);
    }
  };

  const columns: DataColumn<string>[] = preview
    ? [
        {
          key: 'day',
          header: '日子',
          headerClassName: 'w-36',
          cell: (d) => <span className="font-semibold whitespace-nowrap">{dayLabel(d)}</span>,
        },
        ...preview.meals.map(
          (m): DataColumn<string> => ({
            key: m,
            header: (
              <>
                {MEAL_EMOJI[m]} {MEAL_LABELS[m]}
              </>
            ),
            cell: (d) => <MealCell item={preview.items.find((i) => i.date === d && i.meal === m) ?? null} />,
            cellTestId: (d) => `menu-import-${d}-${m}`,
          }),
        ),
      ]
    : [];

  return (
    <Dialog
      open={open}
      onClose={onClose}
      dismissible={busy !== 'apply'}
      title="导入一周菜单"
      description="用厨房发的员工餐菜单表（Excel 的 .xls、.xlsx 或 CSV）：一行写星期，左边一列写午餐、晚餐，每天一列写菜，最后一行可以写「备注：……」。先预览，再导入。"
      width="max-w-5xl"
      footer={
        <>
          <Button variant="ghost" className="min-h-11" onClick={onClose} disabled={busy === 'apply'}>
            关闭
          </Button>
          <Button
            className="min-h-11"
            disabled={!file || busy === 'apply' || busy === 'read'}
            loading={busy === 'preview'}
            icon={<FileSearch className="size-4" />}
            onClick={() => void runPreview()}
            data-testid="menu-import-preview"
          >
            预览
          </Button>
          <Button
            variant="primary"
            className="min-h-11"
            disabled={!!blocked || busy === 'preview'}
            title={blocked ?? undefined}
            loading={busy === 'apply'}
            icon={<CircleCheck className="size-4" />}
            onClick={() => void apply()}
            data-testid="menu-import-apply"
          >
            {todo > 0 ? `导入 ${todo} 份菜单` : '导入'}
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="menu-import">
        <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-2 text-[13.5px] hover:border-ink-3">
          <FileUp className="size-5 shrink-0 text-ink-3" aria-hidden />
          <span className="min-w-0 truncate font-semibold">{file ? `${file.fileName}（${file.encoding}）` : busy === 'read' ? '读取中…' : '选择菜单表：Excel（.xls、.xlsx）或 CSV'}</span>
          <input
            type="file"
            accept=".xls,.xlsx,.csv,text/csv"
            className="sr-only"
            aria-label="选择菜单表"
            disabled={busy === 'preview' || busy === 'apply'}
            onChange={(e) => void choose(e.target.files?.[0])}
            data-testid="menu-import-file"
          />
        </label>

        <div className="grid gap-4 sm:grid-cols-2">
          <Field
            label="第一天的日子"
            htmlFor="menu-import-first"
            hint={
              preview && !firstDate ? `${SOURCE[preview.dateSource]}：第一天是 ${dayLabel(preview.firstDate)}` : '空着按表里写的（如「12月14号-12月20号」）；认不出或认错了在这里选表里第一天的日子'
            }
          >
            <Input
              id="menu-import-first"
              type="date"
              value={firstDate}
              fullWidth={false}
              className="h-11 w-52"
              disabled={busy === 'apply'}
              onChange={(e) => {
                setFirstDate(e.target.value);
                changed();
              }}
              data-testid="menu-import-first-date"
            />
          </Field>
          <Field label="导入以后" hint={mode === 'publish' ? '员工在小程序里马上看得到' : '在员工小程序「柚子饭堂 → 厨房」里看过再发布；已经发布的那几餐也会撤回成草稿'}>
            <Segmented
              ariaLabel="导入以后"
              value={mode}
              onChange={(v) => {
                setMode(v);
                changed();
              }}
              options={[
                { value: 'publish', label: '直接发布', disabled: busy === 'apply' },
                { value: 'draft', label: '存成草稿', disabled: busy === 'apply' },
              ]}
              className="self-start"
            />
          </Field>
        </div>

        {error && (
          <Notice tone="error" icon={<CircleAlert className="size-4" />} data-testid="menu-import-error">
            {error}
          </Notice>
        )}

        {preview && (
          <div className="space-y-3" data-testid="menu-import-result">
            <p className="text-[13.5px] text-ink-2" data-testid="menu-import-summary">
              {dayLabel(preview.days[0]!)} 到 {dayLabel(preview.days[preview.days.length - 1]!)}，共 {preview.items.length} 份菜单：
              {(['create', 'update', 'same', 'skip'] as const)
                .filter((s) => preview.counts[s] > 0)
                .map((s) => `${STATUS[s].label} ${preview.counts[s]} 份`)
                .join('，')}
              。
            </p>
            {preview.note && <p className="text-[13px] text-ink-3">每一份都带上的备注：{preview.note}</p>}
            {preview.issues.length > 0 && (
              <Notice tone="warning" icon={<CircleAlert className="size-4" />} title={`有 ${preview.issues.length} 处没有照表导入`} data-testid="menu-import-issues">
                <ul className="list-disc space-y-0.5 pl-5">
                  {preview.issues.map((i, k) => (
                    <li key={k}>{i.row ? `第 ${i.row} 行：${i.message}` : i.message}</li>
                  ))}
                </ul>
              </Notice>
            )}
            <DataTable tableClassName="min-w-[640px]" rows={preview.days} rowKey={(d) => d} rowClassName={() => 'align-top'} columns={columns} />
          </div>
        )}
      </div>
    </Dialog>
  );
}

function MealCell({ item }: { item: MenuImportItem | null }) {
  if (!item) return <span className="text-ink-4">表里没有</span>;
  const s = STATUS[item.status];
  return (
    <div className="min-w-0 space-y-1">
      <Badge tone={s.tone}>{s.label}</Badge>
      <ul className="space-y-0.5">
        {item.dishes.map((d, k) => (
          <li key={k} className="flex min-w-0 items-baseline gap-1.5">
            {d.category && <span className="shrink-0 text-[12px] text-ink-3">{d.category}</span>}
            <span className="min-w-0 [overflow-wrap:anywhere]">{d.name}</span>
          </li>
        ))}
      </ul>
      {item.status === 'skip' && item.reason && <p className="text-[12px] text-clay">{item.reason}</p>}
      {item.status === 'update' && item.before && (
        <p className="text-[12px] text-ink-3">
          原来（{item.before.published ? '已发布' : '草稿'}
          {item.before.updatedByName ? `，${item.before.updatedByName}` : ''}）：{item.before.dishes.join('、') || '没有菜'}
          {item.before.lostLikes > 0 && <span className="text-clay">；换掉的菜上有 {item.before.lostLikes} 个赞，换了就不算了</span>}
        </p>
      )}
    </div>
  );
}
