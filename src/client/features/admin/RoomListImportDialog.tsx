// 后台「房间 → 价格表」《房间列表》导入弹窗（店主 2026-12-19）：
// 下载 7 列模板 → 上传并预览 → 按「房间类型 + 可容纳人数」对到价格表已有房型行（保留房价）→ 确认导入（支持以房间列表为准 / 只新增与更新）。
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import { ROOM_LIST_FILE, ROOM_LIST_IMPORT_MODES, ROOM_LIST_MODE_HINTS, ROOM_LIST_MODE_LABELS, type RoomListImportMode, type RoomListImportPreview } from '@shared/room-list-import';
import type { RoomPriceTableView } from '@shared/room-groups';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Button, ConfirmCheck, Field, Notice, Segmented } from '../../components/ui';

function Section({ title, tone = 'ink', children, testId }: { title: string; tone?: 'ink' | 'clay'; children: ReactNode; testId: string }) {
  return (
    <section className="space-y-1" data-testid={testId}>
      <h3 className={tone === 'clay' ? 'text-[14px] font-bold text-clay' : 'text-[14px] font-bold text-ink'}>{title}</h3>
      <div className="space-y-0.5 text-[13px] text-ink-2">{children}</div>
    </section>
  );
}

export function RoomListImportDialog({ onClose, onSaved }: { onClose: () => void; onSaved: (t: RoomPriceTableView) => void }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const pending = useErpPending(['space_import']);
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [mode, setMode] = useState<RoomListImportMode>('sync');
  const [preview, setPreview] = useState<RoomListImportPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const runPreview = async (f: LoadedTable, nextMode: RoomListImportMode) => {
    setBusy('preview');
    setError(null);
    setChecked(false);
    try {
      const p = await api.post<RoomListImportPreview>(
        '/api/admin/room-price-table/room-list/preview',
        { fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64, mode: nextMode },
        { timeoutMs: 60_000 },
      );
      setPreview(p);
    } catch (e) {
      setPreview(null);
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const choose = async (raw: File | undefined) => {
    setFile(null);
    setPreview(null);
    setChecked(false);
    setError(null);
    if (!raw) return;
    setBusy('read');
    try {
      const loaded = await loadTableFile(raw);
      setFile(loaded);
      setBusy(null);
      await runPreview(loaded, mode);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };

  const switchMode = (nextMode: RoomListImportMode) => {
    setMode(nextMode);
    if (file) void runPreview(file, nextMode);
  };

  const apply = async () => {
    if (!file || !preview) return;
    if (pending.length) {
      return setError('上一次导入还没收到结果：请先在上面查回、按原内容重新提交或作废');
    }
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<{ replayed: boolean; summary: string; table: RoomPriceTableView }>({
        key: clientKey,
        type: 'space_import',
        url: '/api/admin/room-price-table/room-list/import',
        body: { fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64, mode, digest: preview.digest, clientKey, storeId: session.store.id },
        summary: `房间列表导入 · ${ROOM_LIST_MODE_LABELS[mode]} · ${file.fileName}`,
        staffName: session.staff.displayName,
        timeoutMs: 60_000,
      });
      onSaved(r.table);
      await qc.invalidateQueries({ queryKey: ['room-center'] });
      await qc.invalidateQueries({ queryKey: ['admin', 'spaces'] });
      toast({ tone: 'success', title: r.replayed ? '这份之前已经导入过了' : `已导入《${file.fileName}》`, body: r.summary });
      onClose();
    } catch (e) {
      if (e instanceof UncertainError || e instanceof ErpPendingStoreError) {
        setError(errorMessage(e));
      } else if (e instanceof ApiError && (e.code === 'IMPORT_CHANGED' || e.code === 'IMPORT_INVALID')) {
        await runPreview(file, mode);
        setError(e.message);
      } else {
        setError(errorMessage(e));
      }
    } finally {
      setBusy(null);
    }
  };

  const canApply = !!preview && preview.ok && checked && pending.length === 0 && busy === null;
  const p = preview;

  return (
    <Dialog
      open
      onClose={busy === 'apply' ? () => {} : onClose}
      width="max-w-3xl"
      title="导入房间列表"
      description="按《房间列表》的房号、房间类型、可容纳人数与楼层对齐到价格表已有房型，保留价格表里的房价配置。"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy === 'apply'}>
            取消
          </Button>
          <Button variant="primary" size="lg" loading={busy === 'apply'} disabled={!canApply} onClick={() => void apply()} data-testid="rli-apply">
            确认导入
          </Button>
        </>
      }
    >
      <div className="space-y-4" data-testid="rli-dialog">
        {pending.length > 0 && (
          <div className="space-y-2">
            <p className="text-[13px] font-semibold text-ink">上一次导入还没收到结果：请先查回、按原内容重新提交或作废</p>
            <ErpPendingPanel
              types={['space_import']}
              onFound={() => {
                void qc.invalidateQueries({ queryKey: ['admin', 'room-price-table'] });
                void qc.invalidateQueries({ queryKey: ['room-center'] });
                if (file) void runPreview(file, mode);
              }}
            />
          </div>
        )}
        {error && <Notice tone="error">{error}</Notice>}
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-paper-2/60 p-3">
          <p className="text-[13px] text-ink-2">沿用 7 列模板：房号、房间类型、消费分区、可容纳人数（必填），房间名称、英文名、房间描述（选填）。</p>
          <a href="/api/admin/room-price-table/room-list/template" download={ROOM_LIST_FILE} data-testid="rli-template">
            <Button size="sm" variant="secondary" icon={<Download className="size-4" />}>
              下载模板
            </Button>
          </a>
        </div>
        <div className="space-y-1.5">
          <Segmented<RoomListImportMode>
            size="sm"
            ariaLabel="导入方式"
            value={mode}
            onChange={switchMode}
            options={ROOM_LIST_IMPORT_MODES.map((m) => ({ value: m, label: ROOM_LIST_MODE_LABELS[m], disabled: busy !== null }))}
          />
          <p className="text-[12.5px] text-ink-3">{ROOM_LIST_MODE_HINTS[mode]}</p>
        </div>
        <Field label="选择《房间列表》文件" htmlFor="rli-file">
          <label
            htmlFor="rli-file"
            onDragOver={(e) => {
              e.preventDefault();
              if (busy === null) setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              if (busy !== null) return;
              void choose(e.dataTransfer.files?.[0]);
            }}
            className={[
              'group flex flex-col items-center justify-center gap-2 rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors',
              busy !== null ? 'cursor-not-allowed opacity-60 border-line bg-paper-2/40' : 'cursor-pointer',
              dragging
                ? 'border-pine bg-pine/5 shadow-sm'
                : file
                  ? 'border-pine/50 bg-paper-2/50 hover:border-pine hover:bg-paper-2/80'
                  : 'border-line bg-paper-2/40 hover:border-pine/60 hover:bg-paper-2/80',
            ].join(' ')}
          >
            <input
              id="rli-file"
              type="file"
              accept=".csv,.xlsx,text/csv"
              disabled={busy !== null}
              className="sr-only"
              onChange={(e) => {
                const raw = e.target.files?.[0];
                e.target.value = '';
                void choose(raw);
              }}
              data-testid="rli-file"
            />
            <span
              className={[
                'flex size-10 items-center justify-center rounded-full border shadow-xs transition-colors',
                file || dragging ? 'border-pine/30 bg-pine/10 text-pine' : 'border-line bg-surface text-ink-2 group-hover:border-pine/40 group-hover:text-pine',
              ].join(' ')}
            >
              {file ? <FileSpreadsheet className="size-5" /> : <Upload className="size-5" />}
            </span>
            <div className="space-y-0.5">
              <p className="text-[13.5px] font-semibold text-ink">{file ? file.fileName : '点击选择《房间列表》文件，或拖拽到此处'}</p>
              <p className="text-[12px] text-ink-3">支持 Excel（.xlsx）或 CSV，选完自动预览变更</p>
            </div>
            <span className="mt-1 inline-flex items-center rounded-md border border-line bg-surface px-3 py-1 text-[12.5px] font-medium text-ink shadow-xs transition-colors group-hover:border-pine/50 group-hover:text-pine">
              {file ? '重新选择' : '选择文件'}
            </span>
          </label>
        </Field>
        {busy === 'preview' && <p className="text-[13px] text-ink-3">正在预览……</p>}
        {p && (
          <div className="space-y-3" aria-live="polite">
            <p className="text-[13px] text-ink-2" data-testid="rli-summary">
              共读取 {p.totalRows} 间：新建 {p.created.length}、恢复 {p.restored.length}、换房型 {p.moved.length}、更新 {p.updated.length}、去掉 {p.removed.length}、未变 {p.unchangedCount}
            </p>
            {(p.issues.length > 0 || p.blocked.length > 0) && (
              <Section title={`要先处理（${p.issues.length + p.blocked.length} 处）：整份不写`} tone="clay" testId="rli-blocked">
                {p.issues.map((i, k) => (
                  <p key={`i-${k}`}>
                    第 {i.row} 行：{i.message}
                  </p>
                ))}
                {p.blocked.map((b, k) => (
                  <p key={`b-${k}`}>{b.row ? `第 ${b.row} 行（${b.code}）：${b.reason}` : b.reason}</p>
                ))}
              </Section>
            )}
            {p.notices.length > 0 && (
              <Section title={`提示（${p.notices.length} 条）`} testId="rli-notices">
                {p.notices.map((n, k) => (
                  <p key={k}>{n}</p>
                ))}
              </Section>
            )}
            {p.created.length > 0 && (
              <Section title={`新建（${p.created.length} 间）`} testId="rli-created">
                <p>{p.created.map((x) => `${x.code}（${x.rowName} · ${x.capacity}人 · ${x.floorName}）`).join('、')}</p>
              </Section>
            )}
            {p.restored.length > 0 && (
              <Section title={`恢复（${p.restored.length} 间）`} testId="rli-restored">
                <p>{p.restored.map((x) => `${x.code}（${x.rowName} · ${x.capacity}人）`).join('、')}</p>
              </Section>
            )}
            {p.moved.length > 0 && (
              <Section title={`换房型（${p.moved.length} 间）`} testId="rli-moved">
                {p.moved.map((m) => (
                  <p key={m.code}>
                    {m.code}：{m.fromGroup} / {m.fromRow} → {m.toGroup} / {m.toRow}
                    {m.changes.length ? `（${m.changes.join('、')}）` : ''}
                  </p>
                ))}
              </Section>
            )}
            {p.updated.length > 0 && (
              <Section title={`更新信息（${p.updated.length} 间）`} testId="rli-updated">
                {p.updated.map((u) => (
                  <p key={u.code}>
                    {u.code}（{u.rowName}）：{u.changes.join('、')}
                  </p>
                ))}
              </Section>
            )}
            {p.removed.length > 0 && (
              <Section title={`去掉表外多余房间（${p.removed.length} 间）`} tone="clay" testId="rli-removed">
                <p>{p.removed.map((r) => `${r.code}（${r.group} / ${r.rowName}）`).join('、')}</p>
              </Section>
            )}
            {p.ok && (
              <ConfirmCheck checked={checked} onChange={setChecked}>
                已核对以上变更，确认导入（房价配置保持不变）
              </ConfirmCheck>
            )}
          </div>
        )}
      </div>
    </Dialog>
  );
}
