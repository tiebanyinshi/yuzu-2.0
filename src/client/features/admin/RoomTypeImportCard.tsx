// 「房间 → 导入导出」：《房间与房价》（一行一个房型，店主 2026-12-15 FJ25，第 2 批 2f）与《台位与价格》（2g）。原来「房型台账」那一套的做法照旧
// （店主 2026-12-07，docs/SPACES.md 第 13 节）：导出 → 改好 → 选文件 → 预览（每个房型的间数、种类 / 大类 / 板块、房号清单、新 / 旧标记，逐行的问题）→ 选写入方式 → 写入。
//   · 覆盖房型：一样的不动、有变化的更新、没有的新建，写明「更新 N / 新建 M / 未变 K」；
//   · 以新表为准（表里没有的删掉；原名「只用导入的房型」「更替所有房型」）：二次确认「将删除现有全部 N 个房型 / M 个房间，替换为导入的 X 个房型」，
//     下面写明表里没有、会删掉的几个房型几间；有人用着的房间拦下、列出房型。2026-12-12 店主：原来只是停用、还留在停用列表里，改成直接删掉
//     （从台账拿掉，历史单据照旧；docs/CRM_ROOM_FLOW.md 第 46 节）；「覆盖房型」名字后面写明表里没有的不动；
//   · 系统里没有的房型「该房型系统中不存在，是否确定创建？」：预览结果最上面的「新房型」清单里多选（全选 / 全不选），一键写入；
//     每行下面也能单个勾，两处是同一份勾选。没勾的不建、不挡别的行。
// 2026-12-08 店主：写入方式与新房型清单挪到预览结果最上面（原来在逐行明细之后，房型一多要滚到底才看得到）。
// 2026-12-08 店主（第二次）：预览里有问题时「写入」也一直显示，按钮旁写明为什么不能点；有问题的行在自己下面列出问题、不给勾创建；
//   「覆盖房型」可以勾「跳过有问题的行」先写其余的（服务端 skipInvalid；表头缺列这类整份的问题、「以新表为准」照旧要整份没有问题）。
// 写入带操作编号：先存本机再发，结果不明时在页面上方查回、按原内容重新提交或作废（与空间清单导入同一套）。
// 2026-12-13 店主：一个入口认几张表（TZ3–TZ13，docs/SPACES.md 第 14 节）：预览按表头认出是哪一张，《房间与房价》走下面这一套
//   （客房那一类的行导入以后对上客房房型、建客房房间），《台位与价格》见 SpaceImportOthers.tsx。
// 2026-12-15 店主（FJ25，第 4 批）：旧模版不收了——《娱乐设备》（4a）、《房间列表》与八列的房型台账（4b）：选了的，预览时写明改导哪一张、
//   给个导出它的按钮；「下载模版」「导出现有房型」去掉。
// 2026-12-13 店主（第三次，TZ16）：《桌台列表》不在这里导——「餐饮 → 桌台」的「批量导入」本来就有；选了它的，预览时写明去那里导、给个链接。

import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleCheck, Download, FileSearch, FileUp } from 'lucide-react';
import { ADMIN_SECTIONS } from '@shared/admin';
import type { HotelImportResult, SpaceImportPreview, SpaceImportResult } from '@shared/space-import';
import {
  ROOM_TYPE_MODE_HINTS,
  ROOM_TYPE_MODE_LABELS,
  ROOM_TYPE_MODES,
  ROOM_TYPE_ROOM_STATE_LABELS,
  type RoomTypeImportRecord,
  type RoomTypeMode,
  type RoomTypePreview,
  type RoomTypePreviewRow,
} from '@shared/room-types';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpPending } from '../../lib/erpPending';
import { loadTableFile, type LoadedTable } from '../../lib/import-file';
import { useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, ConfirmCheck, Notice, SectionTitle, Segmented, Skeleton } from '../../components/ui';
import { useInvalidateSpaces } from '../spaces/queries';
import { DeviceListPreview } from './SpaceImportOthers';
import { ROOM_PRICE_FILE } from '@shared/room-price-sheet';
import { TABLE_PRICE_FILE } from '@shared/table-price-sheet';
import { ROOM_SOURCE_LABELS } from '@shared/room-center';
import { DEPARTMENT_NAMES } from '@shared/room-center-rules';

const STATE_TONE = { new: 'pine', same: 'neutral', moved: 'yuzu', inactive: 'ember' } as const;
const CHANGE_LABEL = { new: '新建', updated: '更新', unchanged: '未变' } as const;
const CHANGE_TONE = { new: 'pine', updated: 'yuzu', unchanged: 'neutral' } as const;
const importsKey = ['admin', 'spaces', 'room-type-imports'] as const;

function RoomTypeRowView({ row, issues, confirmed, onConfirm }: { row: RoomTypePreviewRow; issues: string[]; confirmed: boolean; onConfirm: (v: boolean) => void }) {
  return (
    <li className={cn('space-y-2 px-4 py-3', issues.length > 0 && 'bg-clay-soft/20')} data-testid={`room-type-row-${row.name}`}>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
        <span className="num text-[12px] text-ink-3">第 {row.row} 行</span>
        <span className="text-[14px] font-semibold text-ink">{row.name || '（房型没填）'}</span>
        {row.isNew ? <Badge tone="pine">新</Badge> : <Badge>旧</Badge>}
        <Badge tone={CHANGE_TONE[row.change]}>{CHANGE_LABEL[row.change]}</Badge>
        <span className="num">{row.total} 间</span>
        {row.price && (
          // 《房间与房价》（2f）：种类、大类、板块（空着的不改）
          <span className="text-ink-2" data-testid={`room-type-row-kind-${row.name}`}>
            {row.price.source ? ROOM_SOURCE_LABELS[row.price.source] : '种类不改'}
            {row.price.group !== undefined && ` · 大类 ${row.price.group || '（自己一个）'}`}
            {row.price.department && ` · ${DEPARTMENT_NAMES[row.price.department]}`}
          </span>
        )}
        {row.feeText && (
          <span className="text-ink" data-testid={`room-type-row-fee-${row.name}`}>
            房费 {row.feeText}
          </span>
        )}
        {row.changes.length > 0 && <span className="text-[12px] text-ink-3">改：{row.changes.join('、')}</span>}
      </div>
      {row.otherNote && <p className="whitespace-pre-line text-[12.5px] text-ink-3">{row.otherNote}</p>}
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
      {issues.length > 0 && (
        <ul className="space-y-0.5 text-[12.5px] text-clay" data-testid={`room-type-row-issues-${row.name}`}>
          {issues.map((m) => (
            <li key={m}>· {m}</li>
          ))}
          <li className="text-ink-3">这一行改好文件再导入；「覆盖房型」可以先跳过它、写其余的</li>
        </ul>
      )}
      {row.isNew && issues.length === 0 && (
        <div className="max-w-md" data-testid={`room-type-confirm-${row.name}`}>
          <ConfirmCheck checked={confirmed} onChange={onConfirm}>
            该房型系统中不存在，是否确定创建？
          </ConfirmCheck>
        </div>
      )}
    </li>
  );
}

export function RoomTypeImportCard() {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const invalidateSpaces = useInvalidateSpaces();
  const pending = useErpPending(['space_import']);
  const history = useQuery({ queryKey: importsKey, queryFn: () => api.get<RoomTypeImportRecord[]>('/api/admin/spaces/room-types/imports') });
  const [file, setFile] = useState<LoadedTable | null>(null);
  const [preview, setPreview] = useState<RoomTypePreview | null>(null);
  /** 《房间与房价》预览的提醒 */
  const [notices, setNotices] = useState<string[]>([]);
  /** 《台位与价格》的预览 */
  const [other, setOther] = useState<Extract<SpaceImportPreview, { kind: 'tablePrices' }> | null>(null);
  /** 选的是《桌台列表》：不在这里导，写明去「餐饮 → 桌台」（TZ16） */
  const [tablesElsewhere, setTablesElsewhere] = useState<string | null>(null);
  /** 选的是不再收的旧模版（FJ25）：写明改导哪一张（《房间与房价》或《台位与价格》），给个导出它的按钮 */
  const [retired, setRetired] = useState<{ message: string; rooms: boolean; roomList?: boolean } | null>(null);
  /** 上一次《房间与房价》导入里客房那一步（建的客房房间、没建成的原因） */
  const [hotel, setHotel] = useState<HotelImportResult | null>(null);
  const [mode, setMode] = useState<RoomTypeMode>('overlay');
  const [confirmNew, setConfirmNew] = useState<Set<string>>(new Set());
  const [skipInvalid, setSkipInvalid] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [replaceChecked, setReplaceChecked] = useState(false);
  const selection = useRef(0);
  const [busy, setBusy] = useState<'read' | 'preview' | 'apply' | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reset = () => {
    selection.current += 1;
    setFile(null);
    setPreview(null);
    setNotices([]);
    setOther(null);
    setTablesElsewhere(null);
    setRetired(null);
    setConfirmNew(new Set());
    setSkipInvalid(false);
    setReplaceOpen(false);
    setReplaceChecked(false);
    setError(null);
  };

  const choose = async (f: File | undefined) => {
    reset();
    if (!f) return;
    setHotel(null);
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
    setTablesElsewhere(null);
    setRetired(null);
    try {
      const result = await api.post<SpaceImportPreview>('/api/admin/spaces/import/preview', { fileName: file.fileName, csv: file.csv, xlsxBase64: file.xlsxBase64 }, { timeoutMs: 60_000 });
      if (selection.current === ticket) {
        if (result.kind === 'tablePrices') {
          setPreview(null);
          setOther(result);
        } else {
          setOther(null);
          setPreview(result.rooms);
          setNotices(result.notices);
        }
        setConfirmNew(new Set());
        setSkipInvalid(false);
      }
    } catch (e) {
      if (selection.current !== ticket) return;
      if (e instanceof ApiError && e.code === 'IMPORT_KIND_TABLES') setTablesElsewhere(e.message);
      else if (e instanceof ApiError && e.code === 'IMPORT_KIND_RETIRED') setRetired({ message: e.message, rooms: e.details?.use === '房间与房价', roomList: e.details?.use === '房间列表（价格表）' });
      else setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  // 有问题的行（问题记在第几行）不写；不在任何一行上的问题（表头缺列、空文件）整份拦
  const issuesByRow = new Map<number, string[]>();
  for (const i of preview?.issues ?? []) issuesByRow.set(i.row, [...(issuesByRow.get(i.row) ?? []), i.message]);
  const badRows = preview?.rows.filter((r) => issuesByRow.has(r.row)) ?? [];
  const fileIssues = preview?.issues.filter((i) => !preview.rows.some((r) => r.row === i.row)) ?? [];
  const validRows = preview?.rows.filter((r) => !issuesByRow.has(r.row)) ?? [];
  const newRows = validRows.filter((r) => r.isNew);
  const toggleNew = (name: string, on: boolean) =>
    setConfirmNew((cur) => {
      const next = new Set(cur);
      if (on) next.add(name);
      else next.delete(name);
      return next;
    });
  const kept = validRows.filter((r) => !r.isNew || confirmNew.has(r.name));
  const replace = preview?.replace;
  const blocked = mode === 'replace' && !!replace?.blockers.length;
  const hasIssues = !!preview && preview.issues.length > 0;
  const issuesBlock = hasIssues && (fileIssues.length > 0 || mode === 'replace' || !skipInvalid);
  const canApply = !!preview && !issuesBlock && kept.length > 0 && pending.length === 0 && !blocked;
  /** 写入按钮为什么不能点：写在按钮旁边（原来有问题时整块写入不显示，勾了新房型找不到保存，店主 2026-12-08） */
  const whyNot = !preview
    ? ''
    : fileIssues.length > 0
      ? '文件本身有问题（见上面的问题清单），改好再预览'
      : hasIssues && mode === 'replace'
        ? `「以新表为准」要整份文件没有问题：先改好上面 ${badRows.length} 行，或者改用「覆盖房型」跳过它们`
        : hasIssues && !skipInvalid
          ? `有 ${badRows.length} 行有问题：改好文件再预览，或者勾上面「跳过有问题的行」先写其余的`
          : kept.length === 0
            ? newRows.length > 0
              ? '还没勾选要创建的新房型：至少勾一个才能写入'
              : '没有能写入的行'
            : pending.length > 0
              ? '上一次导入结果待确认：先在页面上方处理'
              : blocked
                ? '有人用着的房间不能删，先处理再导入'
                : '';

  const apply = async () => {
    if (!file || !preview) return;
    if (pending.length > 0) return setError('上一次导入结果待确认：请先在页面上方查回、按原内容重新提交或作废');
    const clientKey = uuid();
    setBusy('apply');
    setError(null);
    try {
      const r = await sendErpOp<SpaceImportResult>({
        key: clientKey,
        type: 'space_import',
        url: '/api/admin/spaces/room-types/imports',
        body: {
          fileName: file.fileName,
          csv: file.csv,
          xlsxBase64: file.xlsxBase64,
          mode,
          confirmNew: [...confirmNew],
          skipInvalid: mode === 'overlay' && hasIssues && skipInvalid,
          replaceCount: mode === 'replace' ? { types: preview.replace.types, rooms: preview.replace.rooms } : null,
          clientKey,
          // 提交时的门店：切了店再重提的服务端拒绝（STORE_MISMATCH），不写进另一家店
          storeId: session.store.id,
        },
        summary: `房间与房价 · ${ROOM_TYPE_MODE_LABELS[mode]} · ${file.fileName} · ${kept.length} 个房型`,
        staffName: session.staff.displayName,
      });
      await Promise.all([invalidateSpaces(), qc.invalidateQueries({ queryKey: importsKey }), qc.invalidateQueries({ queryKey: ['room-center'] })]);
      const i = r.import;
      toast({
        tone: 'success',
        title: r.replayed ? '这次导入之前已经写过了' : i.mode === 'replace' ? `已更替：现在 ${i.typeCount} 个房型` : `更新 ${i.updatedTypes} / 新建 ${i.createdTypes} / 未变 ${i.unchangedTypes}`,
        body: `${i.fileName}${i.removedTypes || i.removedRooms ? `；删掉 ${i.removedTypes} 个房型 / ${i.removedRooms} 间` : ''}${i.skippedTypes.length ? `；没写入：${i.skippedTypes.join('、')}` : ''}`,
      });
      reset();
      setHotel(r.hotel);
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '导入结果待确认', body: '已记在本机：请在页面上方查回、按原内容重新提交或作废，不要改了文件再导入。' });
        reset();
      } else if (e instanceof ErpPendingStoreError) setError(`${e.message} 文件较大时也可以拆成几份分批导入。`);
      else {
        setReplaceOpen(false);
        setError(e instanceof ApiError ? e.message : errorMessage(e));
      }
    } finally {
      setBusy(null);
    }
  };

  const s = preview?.summary;
  const confirmedNew = newRows.filter((r) => confirmNew.has(r.name)).length;
  return (
    <div className="space-y-4">
      <Card className="space-y-3 p-5" data-testid="room-type-import">
        <div className="flex flex-wrap items-center gap-2">
          <SectionTitle>导入房间、台位</SectionTitle>
          <a className="ml-auto" href="/api/admin/room-categories/price-sheet" download={ROOM_PRICE_FILE} data-testid="room-price-sheet-export">
            <Button size="sm" variant="ghost" icon={<Download className="size-4" />}>
              导出《房间与房价》
            </Button>
          </a>
          <a href="/api/admin/table-prices/sheet" download={TABLE_PRICE_FILE} data-testid="table-price-sheet-export">
            <Button size="sm" variant="ghost" icon={<Download className="size-4" />}>
              导出《台位与价格》
            </Button>
          </a>
        </div>
        <p className="text-[12.5px] text-ink-3">
          按表头认：《房间与房价》一行一个房型（房型、大类、板块、种类、房间号、几人间、收费四列、备注），《台位与价格》一种台位在一个消费分区一行（台位号、收费方式、收费标准、收费项目、开台费），导出那一份改好再导回来，没改的不动；新房间、新台位照写的号建（房间的楼层按房号认，名称、区域在空间台账里改）。《房间列表》、八列的房型台账、《娱乐设备》不收了。桌台在
          <Link className="mx-1 text-pine underline" to={`${ADMIN_SECTIONS.dining.path}/tables`} data-testid="space-import-tables-link">
            餐饮 → 桌台
          </Link>
          里导。
        </p>
        <label className="flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
          <FileUp className="size-5 text-ink-3" />
          <span className="font-semibold">{file ? file.fileName : '选择 Excel 或 CSV 文件'}</span>
          <input
            type="file"
            accept=".csv,.xlsx,text/csv"
            className="sr-only"
            aria-label="选择要导入的文件"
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
        {pending.length > 0 && <Notice tone="warning" title="上一次导入结果待确认：请先在页面上方处理，再写入新的一份" />}
        {error && <Notice tone="error" title={error} />}
        {tablesElsewhere && (
          <Notice
            tone="info"
            title={tablesElsewhere}
            action={
              <Link to={`${ADMIN_SECTIONS.dining.path}/tables`} className="font-semibold text-pine underline" data-testid="space-import-tables-go">
                去「餐饮 → 桌台」导入
              </Link>
            }
            data-testid="space-import-tables-elsewhere"
          />
        )}
        {retired && (
          <Notice
            tone="info"
            title={retired.message}
            action={
              retired.roomList ? (
                <Link to={`${ADMIN_SECTIONS.rooms.path}?import=room-list`} className="font-semibold text-pine underline" data-testid="space-import-retired-go">
                  去「房间 → 价格表」导入房间列表
                </Link>
              ) : retired.rooms ? (
                <a href="/api/admin/room-categories/price-sheet" download={ROOM_PRICE_FILE} className="font-semibold text-pine underline" data-testid="space-import-retired-go">
                  导出《房间与房价》
                </a>
              ) : (
                <a href="/api/admin/table-prices/sheet" download={TABLE_PRICE_FILE} className="font-semibold text-pine underline" data-testid="space-import-retired-go">
                  导出《台位与价格》
                </a>
              )
            }
            data-testid="space-import-retired"
          />
        )}
        {hotel && (hotel.created.length > 0 || hotel.updated.length > 0 || hotel.removed.length > 0 || hotel.blocked.length > 0) && (
          <Notice
            tone={hotel.blocked.length ? 'warning' : 'success'}
            title={`客房房间：新建 ${hotel.created.length}、更新 ${hotel.updated.length}${hotel.removed.length ? `、停用 ${hotel.removed.length}` : ''}`}
            data-testid="space-import-hotel"
          >
            {hotel.blocked.length > 0 && (
              <ul className="space-y-1">
                {hotel.blocked.map((b) => (
                  <li key={b}>· {b}</li>
                ))}
              </ul>
            )}
          </Notice>
        )}
      </Card>

      {file && other && <DeviceListPreview file={file} preview={other.devices} fees={other.fees} onDone={reset} />}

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
            {preview.issues.length === 0 ? (
              <Badge tone="pine">校验通过</Badge>
            ) : (
              <Badge tone="clay">
                {preview.issues.length} 处问题{badRows.length > 0 ? ` · ${badRows.length} 行` : ''}
              </Badge>
            )}
          </div>
          {preview.issues.length > 0 && (
            <ul className="scroll-thin max-h-56 divide-y divide-line/70 overflow-y-auto rounded-lg border border-clay/40 bg-clay-soft/30 text-[13px]" data-testid="room-type-issues">
              {preview.issues.map((i) => (
                <li key={`${i.row}${i.message}`} className="px-4 py-2">
                  <span className="num font-bold">第 {i.row} 行</span>
                  <span className="ml-2">{i.message}</span>
                </li>
              ))}
            </ul>
          )}
          {preview.rows.length > 0 && (
            <Card className="space-y-3 p-5" data-testid="room-type-apply-card">
              <SectionTitle>写入</SectionTitle>
              <Segmented<RoomTypeMode>
                size="sm"
                value={mode}
                onChange={setMode}
                ariaLabel="写入方式"
                options={ROOM_TYPE_MODES.map((m) => ({ value: m, label: ROOM_TYPE_MODE_LABELS[m], disabled: busy !== null }))}
              />
              <p className="text-[12.5px] text-ink-3">{ROOM_TYPE_MODE_HINTS[mode]}</p>
              {notices.length > 0 && (
                <Notice tone="warning" title="导入前请看一眼" data-testid="space-import-rooms-notices">
                  <ul className="space-y-1">
                    {notices.map((n) => (
                      <li key={n}>· {n}</li>
                    ))}
                  </ul>
                </Notice>
              )}

              {hasIssues && fileIssues.length === 0 && mode === 'overlay' && (
                <div className="max-w-xl" data-testid="room-type-skip-invalid">
                  <ConfirmCheck checked={skipInvalid} onChange={setSkipInvalid} tone="clay">
                    跳过有问题的 {badRows.length} 行（{badRows.map((r) => r.name || `第 ${r.row} 行`).join('、')}），先写其余的 {validRows.length} 行
                  </ConfirmCheck>
                </div>
              )}

              {newRows.length > 0 && (
                <div className="space-y-2 rounded-lg border border-line bg-paper-2/40 p-3" data-testid="room-type-new-picker">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
                    <span className="font-semibold">
                      新房型 <span className="num">{newRows.length}</span> 个：系统中不存在，勾选要创建的
                    </span>
                    <span className="text-ink-3">
                      已选 <b className="num text-ink">{confirmedNew}</b> 个；没勾的不建、它的房间不动
                    </span>
                    <span className="ml-auto flex gap-1">
                      <Button size="sm" variant="ghost" disabled={busy !== null} onClick={() => setConfirmNew(new Set(newRows.map((r) => r.name)))} data-testid="room-type-confirm-all">
                        全选
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy !== null || confirmedNew === 0} onClick={() => setConfirmNew(new Set())} data-testid="room-type-confirm-none">
                        全不选
                      </Button>
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {newRows.map((r) => {
                      const on = confirmNew.has(r.name);
                      return (
                        <label
                          key={r.row}
                          className={cn(
                            'relative flex min-h-9 cursor-pointer items-center gap-2 rounded-md border px-3 py-1.5 text-[13px] transition-colors',
                            on ? 'border-pine bg-pine-tint' : 'border-line-strong bg-card hover:border-ink-4',
                          )}
                          data-testid={`room-type-pick-${r.name}`}
                        >
                          <input type="checkbox" className="size-4 accent-pine" checked={on} disabled={busy !== null} onChange={(e) => toggleNew(r.name, e.target.checked)} />
                          <span className="font-semibold">{r.name}</span>
                          <span className="num text-[12px] text-ink-3">{r.total} 间</span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {mode === 'overlay' ? (
                <p className="text-[13px]" data-testid="room-type-overlay-summary">
                  更新 <b className="num">{kept.filter((r) => r.change === 'updated').length}</b> / 新建 <b className="num">{confirmedNew}</b> / 未变{' '}
                  <b className="num">{kept.filter((r) => r.change === 'unchanged').length}</b>
                  {hasIssues && skipInvalid && badRows.length > 0 && <span className="text-ink-3"> · 跳过有问题的 {badRows.length} 行</span>}
                </p>
              ) : (
                replace && (
                  <div className="space-y-2 text-[13px]" data-testid="room-type-replace-summary">
                    <p>
                      将删除现有全部 <b className="num">{replace.types}</b> 个房型 / <b className="num">{replace.rooms}</b> 个房间，替换为导入的 <b className="num">{kept.length}</b> 个房型
                    </p>
                    <p className="text-clay" data-testid="room-type-replace-removes">
                      表里没有、会删掉的：<b className="num">{replace.removeTypes.length}</b> 个房型、<b className="num">{replace.removeRooms}</b> 间（台账、停用列表里都不再列，历史单据照旧）
                    </p>
                    {replace.removeTypes.length > 0 && <p className="text-ink-3">会删掉的房型：{replace.removeTypes.join('、')}</p>}
                    {replace.blockers.length > 0 && (
                      <Notice tone="error" title="有人用着的房间不能删，请先处理再导入" data-testid="room-type-blockers">
                        {replace.blockers.map((b) => `${b.type}（${b.rooms.join('、')}）`).join('；')}
                      </Notice>
                    )}
                  </div>
                )
              )}
              <Button
                variant={mode === 'replace' ? 'danger' : 'primary'}
                disabled={!canApply}
                loading={busy === 'apply' && !replaceOpen}
                icon={<CircleCheck className="size-4" />}
                onClick={() => {
                  if (mode === 'replace') {
                    setReplaceChecked(false);
                    setReplaceOpen(true);
                  } else void apply();
                }}
                data-testid="room-type-apply"
              >
                {mode === 'replace' ? '以新表为准，删掉表里没有的…' : confirmedNew > 0 ? `写入（覆盖房型，新建 ${confirmedNew} 个）` : '写入（覆盖房型）'}
              </Button>
              {whyNot && (
                <p className="text-[12.5px] text-clay" data-testid="room-type-why-not">
                  {whyNot}
                </p>
              )}
            </Card>
          )}

          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card" data-testid="room-type-rows">
            {preview.rows.map((r) => (
              <RoomTypeRowView key={r.row} row={r} issues={issuesByRow.get(r.row) ?? []} confirmed={confirmNew.has(r.name)} onConfirm={(v) => toggleNew(r.name, v)} />
            ))}
          </ul>
        </section>
      )}

      {preview && replace && (
        <Dialog
          open={replaceOpen}
          onClose={() => busy !== 'apply' && setReplaceOpen(false)}
          title="以新表为准：删掉表里没有的房型与房间"
          description="删掉以后空间台账、房态房型、停用列表里都不再列；历史单据照旧显示原房号"
          footer={
            <>
              <Button variant="ghost" disabled={busy === 'apply'} onClick={() => setReplaceOpen(false)}>
                取消
              </Button>
              <Button variant="danger" disabled={!replaceChecked} loading={busy === 'apply'} onClick={() => void apply()} data-testid="room-type-replace-confirm">
                确认删除并导入
              </Button>
            </>
          }
        >
          <div className="space-y-3 text-[13.5px]" data-testid="room-type-replace-dialog">
            <p className="font-semibold">
              将删除现有全部 {replace.types} 个房型 / {replace.rooms} 个房间，替换为导入的 {kept.length} 个房型
            </p>
            <p className="text-ink-2">
              表里没有、会删掉的：{replace.removeTypes.length} 个房型、{replace.removeRooms} 间{replace.removeTypes.length > 0 ? `（${replace.removeTypes.join('、')}）` : ''}
            </p>
            <ConfirmCheck checked={replaceChecked} onChange={setReplaceChecked} tone="clay">
              我已核对：表里没有的房型与房间会删掉（页面上不能恢复），只留文件里的
            </ConfirmCheck>
          </div>
        </Dialog>
      )}

      <section>
        <h2 className="mb-2 text-[13px] font-bold text-ink-2">房型台账导入记录</h2>
        {history.isPending ? (
          <Skeleton className="h-16" />
        ) : !history.data?.length ? (
          <p className="rounded-lg border border-dashed border-line-strong px-4 py-6 text-center text-[13px] text-ink-3">还没有导入过。</p>
        ) : (
          <ul className="divide-y divide-line/70 rounded-lg border border-line bg-card shadow-card" data-testid="room-type-history">
            {history.data.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2.5 text-[13px]">
                <Badge tone={h.mode === 'replace' ? 'clay' : 'pine'}>{ROOM_TYPE_MODE_LABELS[h.mode]}</Badge>
                <span className="font-semibold">{h.fileName}</span>
                <span className="text-ink-3">
                  {h.typeCount} 个房型 · 更新 {h.updatedTypes} / 新建 {h.createdTypes} / 未变 {h.unchangedTypes}
                  {/* 2026-12-12 以前的是停用、以后的是删掉（迁移 987），记录里统称「去掉」 */}
                  {h.removedTypes || h.removedRooms ? ` · 去掉 ${h.removedTypes} 个房型 / ${h.removedRooms} 间` : ''} · 房间新建 {h.createdRooms}、更新 {h.updatedRooms} · {h.createdByName} ·{' '}
                  {formatDateTime(h.createdAt)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
