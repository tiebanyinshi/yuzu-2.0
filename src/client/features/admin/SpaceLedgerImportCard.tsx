// 后台「空间台账 → 导入」统一基础信息导入模块（店主 2026-12-19 批准预览）：
//   · 统一管理三类非价格基础信息导入：房间列表、休闲娱乐（虫洞 / 电竞 / 台球等）、休息大厅床位；
//   · 不涉及任何价格，价格以「房间 → 价格表」和「价目与套餐」为准；
//   · 虚线拖拽上传卡片（支持点击与拖入 .xlsx / .csv），选完自动预览变更，勾选核对后才写入。
import { useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Download, FileSpreadsheet, Upload } from 'lucide-react';
import {
  ROOM_LIST_IMPORT_MODES,
  ROOM_LIST_MODE_HINTS,
  ROOM_LIST_MODE_LABELS,
  ROOM_LIST_SCOPE_META,
  ROOM_LIST_SCOPES,
  type RoomListImportMode,
  type RoomListImportPreview,
  type RoomListScope,
} from '@shared/room-list-import';
import type { RoomPriceTableView } from '@shared/room-groups';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { Button, Card, ConfirmCheck, Field, Notice, SectionTitle, Segmented } from '../../components/ui';

function Section({ title, tone = 'ink', children, testId }: { title: string; tone?: 'ink' | 'clay'; children: ReactNode; testId: string }) {
  return (
    <section className="space-y-1" data-testid={testId}>
      <h3 className={tone === 'clay' ? 'text-[14px] font-bold text-clay' : 'text-[14px] font-bold text-ink'}>{title}</h3>
      <div className="space-y-0.5 text-[13px] text-ink-2">{children}</div>
    </section>
  );
}

export function SpaceLedgerImportCard() {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const pending = useErpPending(['space_import']);
  const [scope, setScope] = useState<RoomListScope>('room');
  const [mode, setMode] = useState<RoomListImportMode>('sync');
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<RoomListImportPreview | null>(null);
  const [checked, setChecked] = useState(false);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const meta = ROOM_LIST_SCOPE_META[scope];

  const runPreview = async (f: LoadedTable, nextMode: RoomListImportMode, nextScope: RoomListScope) => {
    setBusy('preview');
    setError(null);
    setChecked(false);
    try {
      const p = await api.post<RoomListImportPreview>(
        '/api/admin/room-price-table/room-list/preview',
        { fileName: f.fileName, csv: f.csv, xlsxBase64: f.xlsxBase64, mode: nextMode, scope: nextScope },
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
      await runPreview(loaded, mode, scope);
    } catch (e) {
      setError(errorMessage(e));
      setBusy(null);
    }
  };

  const switchScope = (nextScope: RoomListScope) => {
    if (nextScope === scope || busy !== null) return;
    setScope(nextScope);
    setFile(null);
    setPreview(null);
    setChecked(false);
    setError(null);
  };

  const switchMode = (nextMode: RoomListImportMode) => {
    setMode(nextMode);
    if (file) void runPreview(file, nextMode, scope);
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
        body: { fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64, mode, scope, digest: preview.digest, clientKey, storeId: session.store.id },
        summary: `${meta.label}导入 · ${ROOM_LIST_MODE_LABELS[mode]} · ${file.fileName}`,
        staffName: session.staff.displayName,
        timeoutMs: 60_000,
      });
      await qc.invalidateQueries({ queryKey: ['admin', 'room-price-table'] });
      await qc.invalidateQueries({ queryKey: ['room-center'] });
      await qc.invalidateQueries({ queryKey: ['admin', 'spaces'] });
      toast({ tone: 'success', title: r.replayed ? '这份之前已经导入过了' : `已导入《${file.fileName}》`, body: r.summary });
      setFile(null);
      setPreview(null);
      setChecked(false);
    } catch (e) {
      if (e instanceof UncertainError || e instanceof ErpPendingStoreError) {
        setError(errorMessage(e));
      } else if (e instanceof ApiError && (e.code === 'IMPORT_CHANGED' || e.code === 'IMPORT_INVALID')) {
        await runPreview(file, mode, scope);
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
    <Card className="p-5 sm:p-6 space-y-5" data-testid="space-ledger-import">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <SectionTitle>基础信息导入</SectionTitle>
          <p className="mt-1 text-[12.5px] text-ink-3">
            统一管理房间列表、休闲娱乐（虫洞 / 电竞等）、休息大厅床位的基础信息。
            <strong className="font-semibold text-ink-2">不涉及价格</strong>，价格以「房间 → 价格表」和「价目与套餐」为准。
          </p>
        </div>
        <Segmented<RoomListImportMode>
          size="sm"
          ariaLabel="导入方式"
          value={mode}
          onChange={switchMode}
          options={ROOM_LIST_IMPORT_MODES.map((m) => ({ value: m, label: ROOM_LIST_MODE_LABELS[m], disabled: busy !== null }))}
        />
      </div>

      {pending.length > 0 && (
        <div className="space-y-2">
          <p className="text-[13px] font-semibold text-ink">上一次导入还没收到结果：请先查回、按原内容重新提交或作废</p>
          <ErpPendingPanel
            types={['space_import']}
            onFound={() => {
              void qc.invalidateQueries({ queryKey: ['admin', 'room-price-table'] });
              void qc.invalidateQueries({ queryKey: ['room-center'] });
              void qc.invalidateQueries({ queryKey: ['admin', 'spaces'] });
              if (file) void runPreview(file, mode, scope);
            }}
          />
        </div>
      )}

      {error && <Notice tone="error">{error}</Notice>}

      {/* 三类导入对象卡片 */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3" role="tablist" aria-label="导入类型">
        {ROOM_LIST_SCOPES.map((k) => {
          const item = ROOM_LIST_SCOPE_META[k];
          const active = scope === k;
          return (
            <button
              key={k}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => switchScope(k)}
              disabled={busy !== null}
              data-testid={`sli-scope-${k}`}
              className={cn(
                'rounded-xl border p-4 text-left transition-colors',
                active ? 'border-2 border-pine bg-pine-tint shadow-xs' : 'border-line bg-paper hover:border-pine/50',
                busy !== null && 'cursor-not-allowed opacity-60',
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="text-[14px] font-bold text-ink">{item.label}</span>
                <span className={cn('rounded-full px-2 py-0.5 text-[12px] font-medium', active ? 'bg-pine-soft text-pine' : 'bg-paper-2 text-ink-2')}>{item.badge}</span>
              </div>
              <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">{item.summary}</p>
            </button>
          );
        })}
      </div>

      {/* 模板下载条 */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line bg-paper px-4 py-3">
        <p className="text-[12.5px] text-ink-2">{meta.desc}</p>
        <a href={`/api/admin/room-price-table/room-list/template?kind=${scope}`} download={meta.fileName} data-testid="sli-template">
          <Button size="sm" variant="secondary" icon={<Download className="size-4" />}>
            {meta.templateLabel}
          </Button>
        </a>
      </div>

      {/* 虚线拖拽上传卡片 */}
      <Field label={`选择《${meta.label}》文件`} htmlFor="rli-file">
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
          className={cn(
            'group flex flex-col items-center justify-center gap-2.5 rounded-xl border-2 border-dashed px-6 py-8 text-center transition-colors',
            busy !== null ? 'cursor-not-allowed border-line bg-paper-2/40 opacity-60' : 'cursor-pointer',
            dragging
              ? 'border-pine bg-pine-tint shadow-xs'
              : file
                ? 'border-pine/60 bg-pine-tint/70 hover:border-pine hover:bg-pine-tint'
                : 'border-pine/30 bg-pine-tint/40 hover:border-pine hover:bg-pine-tint/80',
          )}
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
            className={cn(
              'flex size-11 items-center justify-center rounded-full border shadow-xs transition-colors',
              file || dragging ? 'border-pine/40 bg-pine-soft text-pine' : 'border-pine/20 bg-paper text-pine group-hover:border-pine/40',
            )}
          >
            {file ? <FileSpreadsheet className="size-5" /> : <Upload className="size-5" />}
          </span>
          <div className="space-y-0.5">
            <p className="text-[14px] font-semibold text-ink">{file ? file.fileName : '点击选择文件，或拖拽表格到此处'}</p>
            <p className="text-[12px] text-ink-3">支持 Excel（.xlsx）或 CSV · 选完自动预览变更，核对后再写入</p>
          </div>
          <span className="mt-1 inline-flex items-center rounded-lg border border-line-strong bg-paper px-4 py-1.5 text-[12.5px] font-medium text-ink shadow-xs transition-colors group-hover:border-pine/50 group-hover:text-pine">
            {file ? '重新选择' : '选择文件'}
          </span>
        </label>
      </Field>

      <p className="text-[12px] text-ink-3">{ROOM_LIST_MODE_HINTS[mode]}</p>

      {busy === 'preview' && <p className="text-[13px] text-ink-3">正在预览……</p>}

      {p && (
        <div className="space-y-3 border-t border-line pt-4" aria-live="polite">
          <p className="text-[13px] font-medium text-ink" data-testid="rli-summary">
            共读取 {p.totalRows} 项：新建 {p.created.length}、恢复 {p.restored.length}、换房型 {p.moved.length}、更新 {p.updated.length}、去掉 {p.removed.length}、未变 {p.unchangedCount}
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
            <Section title={`新建（${p.created.length} 项）`} testId="rli-created">
              <p>{p.created.map((x) => `${x.code}（${x.rowName} · ${x.capacity}人 · ${x.floorName}）`).join('、')}</p>
            </Section>
          )}
          {p.restored.length > 0 && (
            <Section title={`恢复（${p.restored.length} 项）`} testId="rli-restored">
              <p>{p.restored.map((x) => `${x.code}（${x.rowName} · ${x.capacity}人）`).join('、')}</p>
            </Section>
          )}
          {p.moved.length > 0 && (
            <Section title={`换归属（${p.moved.length} 项）`} testId="rli-moved">
              {p.moved.map((m) => (
                <p key={m.code}>
                  {m.code}：{m.fromGroup} / {m.fromRow} → {m.toGroup} / {m.toRow}
                  {m.changes.length ? `（${m.changes.join('、')}）` : ''}
                </p>
              ))}
            </Section>
          )}
          {p.updated.length > 0 && (
            <Section title={`更新信息（${p.updated.length} 项）`} testId="rli-updated">
              {p.updated.map((u) => (
                <p key={u.code}>
                  {u.code}（{u.rowName}）：{u.changes.join('、')}
                </p>
              ))}
            </Section>
          )}
          {p.removed.length > 0 && (
            <Section title={`去掉表外多余编号（${p.removed.length} 项）`} tone="clay" testId="rli-removed">
              <p>{p.removed.map((r) => `${r.code}（${r.group} / ${r.rowName}）`).join('、')}</p>
            </Section>
          )}
          {p.ok && (
            <div className="flex flex-wrap items-center justify-between gap-3 pt-2">
              <ConfirmCheck checked={checked} onChange={setChecked}>
                已核对以上变更，确认导入（不改动任何价格配置）
              </ConfirmCheck>
              <Button variant="primary" size="lg" loading={busy === 'apply'} disabled={!canApply} onClick={() => void apply()} data-testid="rli-apply">
                确认导入
              </Button>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
