// 空间台账的新导入模版「房型台账」（店主 2026-12-07，docs/SPACES.md 第 13 节）：一行一个房型，房间备注里逐行写几人房与房号。
// 下载模版 → 选文件 → 预览（每个房型的间数、区域 / 板块、房号清单、新 / 旧标记，逐行的问题）；按新模版导出现有房型。
// 第一批只做到预览；写入（更替所有房型 / 覆盖房型、新房型逐个确认）在第二批。

import { useRef, useState } from 'react';
import { Download, FileSearch, FileUp } from 'lucide-react';
import { ROOM_TYPE_COLUMNS, ROOM_TYPE_ROOM_STATE_LABELS, type RoomTypePreview, type RoomTypePreviewRow } from '@shared/room-types';
import { api, errorMessage } from '../../lib/api';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { Badge, Button, Card, Notice, SectionTitle } from '../../components/ui';

const STATE_TONE = { new: 'pine', same: 'neutral', moved: 'yuzu', inactive: 'ember' } as const;

function RoomTypeRowView({ row }: { row: RoomTypePreviewRow }) {
  return (
    <li className="space-y-2 px-4 py-3" data-testid={`room-type-row-${row.name}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="num text-[12px] text-ink-3">第 {row.row} 行</span>
        <span className="text-[14px] font-semibold text-ink">{row.name || '（房型没填）'}</span>
        {row.isNew ? <Badge tone="pine">新</Badge> : <Badge>旧</Badge>}
        <span className="num">{row.total} 间</span>
        <span className="text-ink-2">
          区域 {row.area || '—'} · 板块 {row.module}
        </span>
        {row.feeRef && <span className="text-ink-2">收费 {row.feeRef}</span>}
      </div>
      {(row.feeNote || row.otherNote) && (
        <p className="whitespace-pre-line text-[12.5px] text-ink-3">
          {row.feeNote}
          {row.feeNote && row.otherNote ? '\n' : ''}
          {row.otherNote}
        </p>
      )}
      <div className="space-y-1">
        {row.groups.map((g, i) => (
          <div key={i} className="flex flex-wrap items-center gap-1.5 text-[12.5px]">
            <span className="w-16 shrink-0 text-ink-2">{g.label || '房间'}</span>
            <span className="num text-ink-3">{g.rooms.length} 间</span>
            {g.rooms.map((code) => {
              const r = row.rooms.find((x) => x.code === code);
              return (
                <span key={code} title={r ? `${ROOM_TYPE_ROOM_STATE_LABELS[r.state]}${r.currentType ? `，现在在「${r.currentType}」` : ''}${r.floor ? ` · ${r.floor}` : ''}` : undefined}>
                  <Badge tone={r ? STATE_TONE[r.state] : 'neutral'}>
                    <span className="num">{code}</span>
                    {r && r.state !== 'same' && <span className="text-[12px]">{ROOM_TYPE_ROOM_STATE_LABELS[r.state]}</span>}
                  </Badge>
                </span>
              );
            })}
            {g.skipped.length > 0 && <span className="text-[12px] text-ink-3">（按不含尾号 4 算，{g.skipped.join('、')} 不算）</span>}
          </div>
        ))}
      </div>
    </li>
  );
}

export function RoomTypeImportCard() {
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<RoomTypePreview | null>(null);
  const selection = useRef(0);
  const [busy, setBusy] = useState<'read' | 'preview' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setError(null);
  };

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
      setBusy(null);
    }
  };

  const runPreview = async () => {
    if (!file) return;
    const ticket = selection.current;
    setBusy('preview');
    setError(null);
    try {
      const result = await api.post<RoomTypePreview>('/api/admin/spaces/room-types/preview', { fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64 });
      if (selection.current === ticket) setPreview(result);
    } catch (e) {
      if (selection.current === ticket) setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  const s = preview?.summary;
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-5" data-testid="room-type-import">
        <div className="flex flex-wrap items-center gap-2">
          <SectionTitle>房型台账导入</SectionTitle>
          <a className="ml-auto" href="/api/admin/spaces/room-types/template" download data-testid="room-type-template">
            <Button size="sm" variant="ghost" icon={<Download className="size-4" />}>
              下载模版
            </Button>
          </a>
          <a href="/api/admin/spaces/room-types/export" download data-testid="room-type-export">
            <Button size="sm" variant="ghost" icon={<Download className="size-4" />}>
              导出现有房型
            </Button>
          </a>
        </div>
        <p className="text-[12.5px] text-ink-3">
          列：{ROOM_TYPE_COLUMNS.join('、')}。一行一个房型（房型名不能重复）；总数写「8间」或 8；房间备注一行一种几人房，如「单人间：S310—S311（2间）」，区间用 —、-、~，多个房号用顿号隔开；
          括号里的间数要与房号对得上，各行加起来要等于总数。
        </p>
        <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
          <FileUp className="size-5 text-ink-3" />
          <span className="font-semibold">{file ? file.fileName : '选择 Excel 或 CSV 文件'}</span>
          <input
            type="file"
            accept=".csv,.xlsx,text/csv"
            className="sr-only"
            aria-label="选择房型台账文件"
            disabled={busy !== null}
            onChange={(e) => void choose(e.target.files?.[0])}
            data-testid="room-type-file"
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={!file} loading={busy === 'preview'} icon={<FileSearch className="size-4" />} onClick={runPreview} data-testid="room-type-preview">
            预览
          </Button>
        </div>
        {error && <Notice tone="error" title={error} />}
      </Card>

      {preview && s && (
        <section className="space-y-3" data-testid="room-type-result">
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
            <span className="font-bold">
              共 {s.types} 个房型 · {s.rooms} 间
            </span>
            <span>
              新房型 <b className="num">{s.newTypes}</b> · 已有 <b className="num">{s.existingTypes}</b>
            </span>
            <span>
              新房间 <b className="num">{s.newRooms}</b>
              {s.movedRooms > 0 && (
                <>
                  {' '}
                  · 换房型 <b className="num">{s.movedRooms}</b>
                </>
              )}
            </span>
            <span className="text-ink-3">
              系统里现在 {preview.current.types} 个房型 / {preview.current.rooms} 间
            </span>
            {preview.issues.length === 0 ? <Badge tone="pine">校验通过</Badge> : <Badge tone="clay">{preview.issues.length} 处要先改好</Badge>}
          </div>
          {preview.issues.length > 0 && (
            <ul className="divide-y divide-line/70 rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="room-type-issues">
              {preview.issues.map((i) => (
                <li key={`${i.row}${i.message}`} className="px-4 py-2">
                  <span className="num font-bold">第 {i.row} 行</span>
                  <span className="ml-2">{i.message}</span>
                </li>
              ))}
            </ul>
          )}
          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card" data-testid="room-type-rows">
            {preview.rows.map((r) => (
              <RoomTypeRowView key={r.row} row={r} />
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
