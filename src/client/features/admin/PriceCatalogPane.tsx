// 全品类价目表（店主 2026-11-22《汤崎宝安全品类价目表录入系统需求说明》，docs/PRICE_CATALOG.md）：
// 后台 → 价目 → 「全品类价目表」。第一批导入成草稿；第二批（这里）：导入页面、条数对照（系统条数 / 表格条数，按摩分板块、
// 零点分餐段）、按工作表 / 板块 / 餐段分组列表、搜索（名称、编号、分类、房号）、只看待定价 / 停用、草稿与生效对比。
// 第三批：单条新增、修改（改价）、停用 / 启用（表单在 PriceEntryDialog.tsx），改动记录（经办人、时间、旧价 → 新价），
// 一键切换生效（条数与表格对不上要写原因）、整体回滚到上一版、放弃草稿。价格：无价格写「待定价」，不写 0 元；服务费写百分比。
// 店主 2026-11-24《价目表模板替换与页面维护需求说明》：五个模块（门店 / 娱乐 / 房间 / 零点菜品 / 按摩及助浴）各自导入一张表
// （草稿里只换这一张）、各自的模板、按模板格式导出（导出的再导入不丢、不重复）；地址带 ?sheet=room 直接到那个模块
// （房态中心房型配置、菜品管理、康美部项目等页面的「价目表」入口带过来）。
// 1206-03（店主 2026-12-06）：门票、夜间票、餐票不在这里管（服务端读条目时就略过）；「门店价格」只剩服务费，看这张表时写明去哪配。
// 店主 2026-12-11（PL1）：门店价格里再列出门票、夜间票与餐价（只看、带编码，StoreLinkedPrices.tsx），改还是去门票页、餐段。

import { useMemo, useState } from 'react';
import { useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Download, FileUp, History, Plus, Undo2 } from 'lucide-react';
import {
  DISH_SECTIONS,
  PRICE_CHANGE_LABELS,
  MASSAGE_SECTIONS,
  PRICE_KIND_LABELS,
  PRICE_SHEET_NAMES,
  PRICE_SHEETS,
  countMismatches,
  diffPriceCatalogs,
  entryFacts,
  matchesPriceSearch,
  priceText,
  type PriceActivateResult,
  type PriceCatalogEntry,
  type PriceCatalogOverview,
  type PriceCatalogSet,
  type PriceCatalogSetSummary,
  type PriceChange,
  type PriceCountCheck,
  type PriceImportMode,
  type PriceImportPreview,
  type PriceSheet,
} from '@shared/price-catalog';
import type { LeisureSyncResult } from '@shared/leisure';
import { formatYuan } from '@shared/money';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { ErpPendingStoreError, sendErpOp, useErpRecorded } from '../../lib/erpPending';
import { useSession } from '../../lib/session';
import { bytesToBase64, loadTableFile, type LoadedTable } from '../../lib/import-file';
import { isMediaPart, slimXlsx, zipEntries, type ZipEntry } from '../../lib/xlsx-slim';
import { formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Badge, Button, Card, Input, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { ChangeLines, PriceEntryDialog, PriceEntryHistory } from './PriceEntryDialog';
import { PriceCategoryChecks } from './PriceCategoryChecks';
import { PriceLinksCard } from './PriceLinksCard';
import { StoreLinkedPrices } from './StoreLinkedPrices';
import { PriceDishPreview, priceImageUrl, uploadSheetImages } from './PriceDishPreview';
import { invalidatePriceCaches, PENDING_TYPES } from './priceOps';

/** 价目表的查询都在这个前缀下：改了任何一处整体刷新（概要、条目、改动记录） */
const overviewKey = ['admin', 'price-catalog'] as const;
const setKey = (id: number) => ['admin', 'price-catalog', 'set', id] as const;

type Which = 'draft' | 'active';
type SheetFilter = 'all' | PriceSheet;
type Only = 'all' | 'none' | 'inactive';

/** 地址里的 ?sheet=：从各模块页面带过来，直接看、导这一张表 */
function useModuleSheet(): PriceSheet | null {
  const [params] = useSearchParams();
  const v = params.get('sheet');
  return (PRICE_SHEETS as readonly string[]).includes(v ?? '') ? (v as PriceSheet) : null;
}

export function PriceCatalogPane() {
  const qc = useQueryClient();
  const moduleSheet = useModuleSheet();
  const overview = useQuery({ queryKey: overviewKey, queryFn: () => api.get<PriceCatalogOverview>('/api/admin/price-catalog') });
  const [which, setWhich] = useState<Which>('active');
  const data = overview.data;
  const shown = (which === 'draft' ? data?.draft : data?.active) ?? data?.active ?? data?.draft ?? null;
  const set = useQuery({ queryKey: setKey(shown?.id ?? 0), queryFn: () => api.get<PriceCatalogSet>(`/api/admin/price-catalog/sets/${shown!.id}`), enabled: !!shown });
  // 草稿与生效都有时，取另一份来对比
  const other = shown && data?.draft && data?.active ? (shown.id === data.draft.id ? data.active : data.draft) : null;
  const otherSet = useQuery({ queryKey: setKey(other?.id ?? 0), queryFn: () => api.get<PriceCatalogSet>(`/api/admin/price-catalog/sets/${other!.id}`), enabled: !!other });

  return (
    <div className="space-y-4" data-testid="price-catalog">
      {/* 导入、整体回滚结果不确定时（断网、超时）：查回、按原内容重新提交（同一编号）或确认作废，不另起一笔 */}
      <ErpPendingPanel types={PENDING_TYPES} className="space-y-2" onFound={() => void invalidatePriceCaches(qc)} />
      <ImportCard initial={moduleSheet} onImported={() => setWhich('draft')} />
      {overview.isPending ? (
        <Skeleton className="h-48" />
      ) : overview.isError && !data ? (
        <LoadFailed title="价目表取不回来" onRetry={() => void overview.refetch()} />
      ) : !shown ? (
        <Notice tone="info" title="还没有全品类价目表">
          用上面的「导入」把《汤崎宝安全品类价目表》六张表导进来，先存成草稿，核对条数后再切换生效。
        </Notice>
      ) : (
        <>
          <Card className="p-5">
            <SectionTitle
              aside={
                data?.draft && data?.active ? (
                  <Segmented
                    size="sm"
                    value={shown.id === data.draft.id ? 'draft' : 'active'}
                    onChange={setWhich}
                    ariaLabel="看哪一份"
                    options={[
                      { value: 'active', label: '生效中' },
                      { value: 'draft', label: '草稿' },
                    ]}
                  />
                ) : undefined
              }
            >
              <span className="flex flex-wrap items-center gap-2">
                {shown.title}
                <Badge tone={shown.status === 'active' ? 'pine' : 'ember'}>{shown.status === 'active' ? '生效中' : '草稿'}</Badge>
              </span>
            </SectionTitle>
            <p className="mt-1 text-[12.5px] text-ink-3" data-testid="price-catalog-meta">
              {shown.fileName ? `导入自 ${shown.fileName} · ` : ''}
              {shown.createdByName} {formatDateTime(shown.createdAt)}
              {shown.activatedAt ? ` · ${shown.activatedByName} ${formatDateTime(shown.activatedAt)} 切换生效` : ''}
              {shown.status === 'draft' ? ' · 草稿不参与开单，核对无误后再切换生效' : ''}
            </p>
            {Object.entries(shown.notes).map(([k, v]) => (
              <p key={k} className="mt-1 text-[12.5px] text-ink-3">
                {k}（本次不录入）：{v}
              </p>
            ))}
            <SetActions shown={shown} previous={data?.previous ?? null} onDone={(which) => setWhich(which)} />
            <a
              href={`/api/admin/price-catalog/sets/${shown.id}/export`}
              download={`${shown.title}.xlsx`}
              className="tap relative mt-3 inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
              data-testid="price-catalog-export"
            >
              <Download className="size-4" />
              导出这一份（逐项核对用）
            </a>
            <ExportSheets setId={shown.id} title={shown.title} />
            <CountTable counts={shown.counts} total={shown.total} />
          </Card>
          {other && otherSet.data && set.data && <DiffCard current={set.data} other={otherSet.data} />}
          {set.isPending ? (
            <Skeleton className="h-64" />
          ) : set.isError && !set.data ? (
            <LoadFailed title="条目取不回来" onRetry={() => void set.refetch()} />
          ) : set.data ? (
            <EntryList key={set.data.id} setId={set.data.id} entries={set.data.entries} initialSheet={moduleSheet} />
          ) : null}
          {/* 第四批：生效中的价目表对接收银项目（开单、房态点单取价） */}
          {shown.status === 'active' && <PriceCategoryChecks />}
          {shown.status === 'active' && set.data && <PriceLinksCard entries={set.data.entries} />}
          <ChangesCard setId={shown.id} />
        </>
      )}
    </div>
  );
}

// ───────────────────────── 按模板格式导出 ─────────────────────────

/** 按导入模板的格式导出（整份，或某个模块的一张表）：页面上改过的也在里面，导出的文件原样再导入不丢、不重复 */
function ExportSheets({ setId, title }: { setId: number; title: string }) {
  const link = 'tap relative inline-flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink';
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="price-catalog-export-sheets">
      <span className="text-[12.5px] text-ink-3">按模板格式导出（改好再导回来）：</span>
      <a href={`/api/admin/price-catalog/sets/${setId}/export-sheets`} download={`${title}（导入格式）.xlsx`} className={link} data-testid="price-export-all">
        <Download className="size-4" />
        整份
      </a>
      {PRICE_SHEETS.map((s) => (
        <a key={s} href={`/api/admin/price-catalog/sets/${setId}/export-sheets?sheet=${s}`} download={`${PRICE_SHEET_NAMES[s]}.xlsx`} className={link} data-testid={`price-export-${s}`}>
          <Download className="size-4" />
          {PRICE_SHEET_NAMES[s]}
        </a>
      ))}
    </div>
  );
}

// ───────────────────────── 条数对照 ─────────────────────────

type CountRow = Omit<PriceCountCheck, 'sheet'> & { sheet: PriceSheet | 'total' };

function CountTable({ counts, total }: { counts: PriceCountCheck[]; total: { expected: number; actual: number } }) {
  const ok = (c: { expected: number; actual: number }) => c.expected === c.actual;
  const rows: CountRow[] = [...counts, { sheet: 'total', name: '合计', expected: total.expected, actual: total.actual, parts: [] }];
  const columns: DataColumn<CountRow>[] = [
    { key: 'name', header: '工作表', cell: (c) => <span className="font-semibold">{c.name}</span>, dataLabel: '工作表' },
    { key: 'actual', header: '系统条数', numeric: true, cell: (c) => <span className="font-bold">{c.actual}</span>, dataLabel: '系统条数' },
    { key: 'expected', header: '表格条数', numeric: true, cell: (c) => <span className="text-ink-3">{c.expected}</span>, dataLabel: '表格条数' },
    {
      key: 'parts',
      header: '分项（系统 / 表格）',
      dataLabel: '分项',
      cell: (c) =>
        c.parts.length === 0 ? (
          <span className={`text-[12.5px] ${ok(c) ? 'text-pine' : 'font-bold text-clay'}`}>{ok(c) ? (c.sheet === 'total' ? '与表格一致' : '一致') : `差 ${c.actual - c.expected}`}</span>
        ) : (
          <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-[12.5px]">
            {c.parts.map((p) => (
              <span key={p.name} className={ok(p) ? 'text-ink-2' : 'font-bold text-clay'}>
                {p.name} {p.actual}/{p.expected}
              </span>
            ))}
          </span>
        ),
    },
  ];
  return (
    <DataTable
      className="mt-3"
      variant="plain"
      columns={columns}
      rows={rows}
      rowKey={(c) => c.sheet}
      rowTestId={(c) => `price-count-${c.sheet}`}
      rowClassName={(c) => (c.sheet === 'total' ? 'bg-paper-2/60 font-bold' : undefined)}
      testId="price-catalog-counts"
    />
  );
}

// ───────────────────────── 列表与搜索 ─────────────────────────

const UNCERTAIN_ENTRY = '这一笔结果待确认：已记在本机，请在页面上方查回、按原内容重新提交或作废，确认之前先不改别的项';

function EntryList({ setId, entries, initialSheet }: { setId: number; entries: PriceCatalogEntry[]; initialSheet: PriceSheet | null }) {
  const qc = useQueryClient();
  const session = useSession();
  // 单条改动、导入（会替换整份草稿）、切换 / 放弃 / 回滚有结果待确认的：查回、重提或作废之前不再改，
  // 不然原请求晚到会把刚改的连同草稿一起换掉（AGENTS.md「结果待确认」）
  const locked = useErpRecorded(PENDING_TYPES).length > 0;
  const [sheet, setSheet] = useState<SheetFilter>(initialSheet ?? 'all');
  const [editing, setEditing] = useState<PriceCatalogEntry | 'new' | null>(null);
  const [history, setHistory] = useState<PriceCatalogEntry | null>(null);
  const [toggling, setToggling] = useState<PriceCatalogEntry | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const refresh = () => invalidatePriceCaches(qc);
  const toggle = async (e: PriceCatalogEntry, reason: string) => {
    try {
      const key = uuid();
      await sendErpOp({
        key,
        type: 'price_entry',
        url: `/api/admin/price-catalog/entries/${e.id}/active`,
        body: { version: e.version, active: !e.active, reason, opKey: key },
        summary: `${e.active ? '停用' : '启用'}「${e.name}」`,
        staffName: session.staff.displayName,
      });
      setNotice({ tone: 'success', text: `已${e.active ? '停用' : '启用'}「${e.name}」` });
    } catch (err) {
      setNotice({ tone: 'error', text: err instanceof UncertainError ? UNCERTAIN_ENTRY : errorMessage(err) });
    } finally {
      setToggling(null);
      await refresh();
    }
  };
  const [section, setSection] = useState('');
  const [q, setQ] = useState('');
  const [only, setOnly] = useState<Only>('all');
  const sections: readonly string[] = sheet === 'massage' ? MASSAGE_SECTIONS : sheet === 'dish' ? DISH_SECTIONS : [];
  const rows = useMemo(
    () =>
      entries.filter(
        (e) => (sheet === 'all' || e.sheet === sheet) && (!section || e.section === section) && (only === 'all' || (only === 'none' ? e.priceMode === 'none' : !e.active)) && matchesPriceSearch(e, q),
      ),
    [entries, sheet, section, q, only],
  );
  const columns: DataColumn<PriceCatalogEntry>[] = [
    // 项目编码（2026-12-09 需求 11）：系统生成、跨版本不变
    {
      key: 'itemCode',
      header: '项目编码',
      cell: (e) => (
        <span className="num font-semibold whitespace-nowrap text-ink-2" data-testid={`price-entry-code-${e.id}`}>
          {e.itemCode ?? '—'}
        </span>
      ),
      dataLabel: '项目编码',
    },
    {
      key: 'where',
      header: '分类',
      cell: (e) => (
        <span className="text-[12.5px] text-ink-3">{[PRICE_KIND_LABELS[e.kind], e.section && e.section !== PRICE_KIND_LABELS[e.kind] ? e.section : '', e.category].filter(Boolean).join(' · ')}</span>
      ),
      dataLabel: '分类',
    },
    { key: 'code', header: '原始编号', cell: (e) => <span className="num text-ink-3">{e.code}</span>, dataLabel: '原始编号' },
    {
      key: 'name',
      header: '名称',
      cell: (e) => (
        <span className="flex items-center gap-2">
          {e.imageId ? <img src={priceImageUrl(e.imageId)} alt="" loading="lazy" className="size-10 shrink-0 rounded-md border border-line object-cover" data-testid="price-entry-image" /> : null}
          <span className="min-w-0">
            <span className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold">{e.name}</span>
              {!e.orderable && <Badge tone="ember">不可下单</Badge>}
              {!e.active && <Badge>已停用</Badge>}
            </span>
            {e.nameEn ? (
              <span className="block text-[12px] text-ink-3" lang="en" data-testid="price-entry-en">
                {e.nameEn}
              </span>
            ) : null}
          </span>
        </span>
      ),
      dataLabel: '名称',
    },
    {
      key: 'price',
      header: '价格',
      numeric: true,
      cell: (e) => (
        <span className={e.priceMode === 'none' ? 'text-ember-deep' : 'font-bold'} data-testid={`price-entry-price-${e.id}`}>
          {priceText(e, formatYuan)}
          {e.unit && e.priceMode !== 'none' && e.priceMode !== 'rate' ? <span className="ml-0.5 text-[12px] font-normal text-ink-3">/{e.unit}</span> : null}
        </span>
      ),
      dataLabel: '价格',
    },
    {
      key: 'facts',
      header: '规格',
      cell: (e) => (
        <span className="block max-w-[28rem] text-[12.5px] text-ink-2">
          {entryFacts(e, formatYuan).join(' · ')}
          {e.variants.length > 0 && <span className="block text-ink-3">{e.variants.map((v) => `${v.label}${v.priceCents !== null ? ` ${formatYuan(v.priceCents)}` : ''}`).join('；')}</span>}
        </span>
      ),
      dataLabel: '规格',
    },
    {
      key: 'actions',
      header: '',
      dataLabel: '操作',
      cell: (e) => (
        <span className="flex justify-end gap-1">
          <Button size="sm" variant="ghost" disabled={locked} onClick={() => setEditing(e)} data-testid="price-entry-edit">
            改
          </Button>
          <Button size="sm" variant="ghost" disabled={locked} onClick={() => setToggling(e)} data-testid="price-entry-toggle">
            {e.active ? '停用' : '启用'}
          </Button>
          <Button size="sm" variant="ghost" icon={<History className="size-3.5" />} onClick={() => setHistory(e)} data-testid="price-entry-history-open">
            记录
          </Button>
        </span>
      ),
    },
  ];
  const noneCount = entries.filter((e) => e.priceMode === 'none').length;
  return (
    <Card className="p-5">
      <SectionTitle
        aside={
          <Button size="sm" variant="secondary" icon={<Plus className="size-4" />} disabled={locked} onClick={() => setEditing('new')} data-testid="price-catalog-add">
            新增一项
          </Button>
        }
      >
        条目
      </SectionTitle>
      {notice && <Notice tone={notice.tone} title={notice.text} className="mt-3" data-testid="price-catalog-entry-notice" />}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Segmented<SheetFilter>
          size="sm"
          value={sheet}
          onChange={(v) => {
            setSheet(v);
            setSection('');
          }}
          ariaLabel="工作表"
          options={[{ value: 'all', label: '全部' }, ...PRICE_SHEETS.map((s) => ({ value: s, label: PRICE_SHEET_NAMES[s].replace('价格', '') }))]}
        />
        {sections.length > 0 && (
          <Select fullWidth={false} value={section} onChange={(e) => setSection(e.target.value)} aria-label={sheet === 'massage' ? '板块' : '餐段'} className="h-9" data-testid="price-catalog-section">
            <option value="">{sheet === 'massage' ? '全部板块' : '全部餐段'}</option>
            {sections.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </Select>
        )}
        <Select fullWidth={false} value={only} onChange={(e) => setOnly(e.target.value as Only)} aria-label="只看" className="h-9" data-testid="price-catalog-only">
          <option value="all">全部状态</option>
          <option value="none">只看待定价（{noneCount}）</option>
          <option value="inactive">只看已停用</option>
        </Select>
        <span className="relative min-w-0 flex-1 basis-56">
          <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="搜名称、编号、分类、房号" aria-label="搜索价目" data-testid="price-catalog-search" />
        </span>
      </div>
      {(sheet === 'store' || sheet === 'all') && <StoreLinkedPrices q={q} />}
      <p className="mt-2 text-[12.5px] text-ink-3" data-testid="price-catalog-shown">
        共 {rows.length} 项{rows.length !== entries.length ? `（全部 ${entries.length} 项）` : ''}
      </p>
      <DataTable
        className="mt-2"
        columns={columns}
        rows={rows}
        rowKey={(e) => e.id ?? `${e.sheet}-${e.sortOrder}`}
        rowTestId={() => 'price-entry'}
        empty="没有符合条件的项目"
        testId="price-catalog-entries"
      />
      {editing !== null && (
        <PriceEntryDialog
          key={editing === 'new' ? 'new' : editing.id}
          open={editing !== null}
          setId={setId}
          entry={editing === 'new' ? null : editing}
          defaultSheet={sheet === 'all' || sheet === 'store' ? 'massage' : sheet}
          onClose={() => setEditing(null)}
          onUncertain={() => {
            setNotice({ tone: 'error', text: UNCERTAIN_ENTRY });
            setEditing(null);
          }}
          onSaved={(saved) => {
            setNotice({ tone: 'success', text: `${editing === 'new' ? '已新增' : '已保存'}「${saved.name}」` });
            setEditing(null);
            void refresh();
          }}
        />
      )}
      <PriceEntryHistory setId={setId} entry={history} onClose={() => setHistory(null)} />
      <ReasonDialog
        open={!!toggling?.active}
        title={toggling ? `停用「${toggling.name}」` : ''}
        description="停用不删除：历史单据照旧显示名称与价格；停用的不算条数，需要时可以再启用。"
        confirmLabel="停用"
        danger
        testId="price-entry-off"
        onClose={() => setToggling(null)}
        onConfirm={(reason) => void (toggling && toggle(toggling, reason))}
      />
      <Dialog
        open={!!toggling && !toggling.active}
        onClose={() => setToggling(null)}
        title={toggling ? `启用「${toggling.name}」` : ''}
        footer={
          <>
            <Button variant="ghost" onClick={() => setToggling(null)}>
              取消
            </Button>
            <Button variant="primary" onClick={() => void (toggling && toggle(toggling, ''))} data-testid="price-entry-on-confirm">
              启用
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-ink-2">启用后重新算进条数；同一个板块 / 餐段、同一个分类里已经有同名在用的不能启用。</p>
      </Dialog>
    </Card>
  );
}

// ───────────────────────── 切换生效、回滚、放弃草稿（第三批） ─────────────────────────

/** 切换生效以后「娱乐价格」自动设台位的结果（店主 2026-12-11）：建了哪几台、哪几种没建成与原因；什么都不用做的不显示 */
function LeisureSyncNotice({ r, onClose }: { r: LeisureSyncResult; onClose: () => void }) {
  const done = r.created.length > 0 || r.types.length > 0;
  if (!done && !r.blocked.length && !r.skippedAll) return null;
  const close = (
    <Button variant="ghost" size="sm" onClick={onClose}>
      知道了
    </Button>
  );
  return (
    <div className="mt-3 space-y-2" data-testid="price-catalog-leisure">
      {r.skippedAll ? (
        <Notice tone="warning" title={r.skippedAll} action={close} />
      ) : (
        <Notice
          tone={r.blocked.length ? 'warning' : 'success'}
          title={done ? `休闲娱乐的台位跟着「娱乐价格」设好了${r.created.length ? `：新建 ${r.created.length} 台` : ''}` : '「娱乐价格」里有几种没设成台位'}
          action={close}
        >
          {r.types.length > 0 && <p>设成台位、计费跟着价目表：{r.types.join('、')}</p>}
          {r.created.length > 0 && <p className="num">新建的台位：{r.created.join('、')}（房态「休闲娱乐 → 台位」里开台；楼层、显示名在空间台账「房态房型 → 台位」里改）</p>}
          {r.blocked.length > 0 && (
            <ul className="mt-1 space-y-0.5">
              {r.blocked.map((b) => (
                <li key={b.name}>
                  {b.name}：{b.reason}
                </li>
              ))}
            </ul>
          )}
        </Notice>
      )}
    </div>
  );
}

function SetActions({ shown, previous, onDone }: { shown: PriceCatalogSetSummary; previous: PriceCatalogSetSummary | null; onDone: (which: Which) => void }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState<'activate' | 'rollback' | 'discard' | null>(null);
  const session = useSession();
  // 切换生效、放弃草稿、整体回滚有结果待确认的：查回、重提或作废之前，这几个按钮都不显示（AGENTS.md「结果待确认」）
  const setPending = useErpRecorded(PENDING_TYPES);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 切换生效以后按「娱乐价格」自动设的台位（店主 2026-12-11）：写在按钮下面，关掉或下一次操作才消失
  const [leisure, setLeisure] = useState<LeisureSyncResult | null>(null);
  const mismatches = countMismatches(shown.counts);
  const run = async (path: string, body: unknown, which: Which) => {
    setBusy(true);
    setError(null);
    setLeisure(null);
    try {
      // 每次带新的操作编号：先把编号和原请求记在本机并读回核对，记不下就不发；结果不确定的在页面上方查回、重提或作废
      const key = uuid();
      const summary = path === 'rollback' ? `整体回滚：换下「${shown.title}」，恢复「${previous?.title ?? ''}」` : path === 'activate' ? `切换生效「${shown.title}」` : `放弃草稿「${shown.title}」`;
      const r = await sendErpOp<Partial<PriceActivateResult>>({
        key,
        type: path === 'rollback' ? 'price_rollback' : 'price_set',
        url: `/api/admin/price-catalog/${path}`,
        body: { ...(body as object), opKey: key },
        summary,
        staffName: session.staff.displayName,
      });
      setOpen(null);
      onDone(which);
      if (r.leisure) {
        setLeisure(r.leisure);
        if (r.leisure.created.length || r.leisure.types.length) {
          // 台位与计费变了：房态、休闲娱乐、空间台账跟着刷新
          for (const queryKey of [['usages'], ['room-center'], ['admin', 'room-categories'], ['admin', 'spaces'], ['admin', 'usage-rules']]) void qc.invalidateQueries({ queryKey });
        }
      }
    } catch (e) {
      setError(e instanceof UncertainError ? '结果待确认：已记在本机，请在页面上方查回、按原内容重新提交或作废，不要再点一次' : errorMessage(e));
      setOpen(null);
    } finally {
      setBusy(false);
      await invalidatePriceCaches(qc);
    }
  };
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {shown.status === 'draft' && setPending.length === 0 && (
          <>
            <Button variant="primary" size="sm" icon={<Check className="size-4" />} onClick={() => setOpen('activate')} data-testid="price-catalog-activate">
              切换生效
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setOpen('discard')} data-testid="price-catalog-discard">
              放弃草稿
            </Button>
          </>
        )}
        {shown.status === 'active' && previous && setPending.length === 0 && (
          <Button
            variant="secondary"
            size="sm"
            icon={<Undo2 className="size-4" />}
            onClick={() => {
              // 每次打开配一个新的操作编号；结果不确定再点一次用同一个
              setOpen('rollback');
            }}
            data-testid="price-catalog-rollback"
          >
            回滚到上一版「{previous.title}」
          </Button>
        )}
      </div>
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {leisure && <LeisureSyncNotice r={leisure} onClose={() => setLeisure(null)} />}
      {mismatches.length > 0 ? (
        <ReasonDialog
          open={open === 'activate'}
          title={`切换生效「${shown.title}」`}
          description="条数与表格对不上，核对后写明为什么仍要切换（会记在审计里）。"
          label="仍要切换的原因"
          confirmLabel="仍然切换生效"
          busy={busy}
          testId="price-catalog-activate"
          extra={
            <ul className="mt-3 space-y-0.5 text-[12.5px] text-clay" data-testid="price-catalog-mismatches">
              {mismatches.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          }
          onClose={() => setOpen(null)}
          onConfirm={(countReason) => void run('activate', { draftId: shown.id, countReason }, 'active')}
        />
      ) : (
        <Dialog
          open={open === 'activate'}
          onClose={() => setOpen(null)}
          title={`切换生效「${shown.title}」`}
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(null)}>
                取消
              </Button>
              <Button variant="primary" loading={busy} onClick={() => void run('activate', { draftId: shown.id }, 'active')} data-testid="price-catalog-activate-confirm">
                切换生效
              </Button>
            </>
          }
        >
          <p className="text-[13px] text-ink-2">条数与表格一致（{shown.total.actual} 项）。切换后原来生效的那份换下来，可以整体回滚到它。</p>
        </Dialog>
      )}
      <ReasonDialog
        open={open === 'rollback'}
        title="整体回滚到上一版"
        description={previous ? `「${shown.title}」换下来，「${previous.title}」恢复生效（之后还能再回滚回来）。` : ''}
        label="回滚原因"
        confirmLabel="整体回滚"
        danger
        busy={busy}
        testId="price-catalog-rollback"
        onClose={() => setOpen(null)}
        onConfirm={(reason) => void run('rollback', { activeId: shown.id, reason }, 'active')}
      />
      <Dialog
        open={open === 'discard'}
        onClose={() => setOpen(null)}
        title={`放弃草稿「${shown.title}」`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setOpen(null)}>
              取消
            </Button>
            <Button variant="danger" loading={busy} onClick={() => void run('discard', { draftId: shown.id }, 'active')} data-testid="price-catalog-discard-confirm">
              放弃草稿
            </Button>
          </>
        }
      >
        <p className="text-[13px] text-ink-2">草稿和它的改动记录一起删掉（审计里留一条）；生效中的价目表不受影响。</p>
      </Dialog>
    </>
  );
}

// ───────────────────────── 改动记录（第三批） ─────────────────────────

function ChangesCard({ setId }: { setId: number }) {
  const [priceOnly, setPriceOnly] = useState(false);
  const q = useQuery({
    queryKey: ['admin', 'price-catalog', 'changes', setId, 'all', priceOnly],
    queryFn: () => api.get<PriceChange[]>(`/api/admin/price-catalog/sets/${setId}/changes${priceOnly ? '?priceOnly=1' : ''}`),
  });
  const columns: DataColumn<PriceChange>[] = [
    { key: 'at', header: '时间', cell: (c) => <span className="num text-[12.5px] text-ink-3">{formatDateTime(c.createdAt)}</span>, dataLabel: '时间' },
    { key: 'who', header: '经办人', cell: (c) => c.staffName, dataLabel: '经办人' },
    {
      key: 'what',
      header: '项目',
      cell: (c) => (
        <span className="flex flex-wrap items-center gap-1.5">
          <Badge tone={c.priceChanged ? 'ember' : 'neutral'}>{PRICE_CHANGE_LABELS[c.action]}</Badge>
          <span className="font-semibold">{c.entryName}</span>
        </span>
      ),
      dataLabel: '项目',
    },
    { key: 'lines', header: '改了什么（旧 → 新）', cell: (c) => <ChangeLines change={c} />, dataLabel: '改了什么' },
    { key: 'reason', header: '原因', cell: (c) => <span className="text-ink-3">{c.reason || '—'}</span>, dataLabel: '原因' },
  ];
  return (
    <Card className="p-5" data-testid="price-catalog-changes">
      <SectionTitle
        aside={
          <Segmented
            size="sm"
            value={priceOnly ? 'price' : 'all'}
            onChange={(v) => setPriceOnly(v === 'price')}
            ariaLabel="看哪些改动"
            options={[
              { value: 'all', label: '全部改动' },
              { value: 'price', label: '只看改价' },
            ]}
          />
        }
      >
        改动记录
      </SectionTitle>
      {q.isPending ? (
        <Skeleton className="mt-3 h-24" />
      ) : q.isError ? (
        <LoadFailed title="改动记录取不回来" onRetry={() => void q.refetch()} />
      ) : (
        <DataTable className="mt-3" columns={columns} rows={q.data} rowKey={(c) => c.id} rowTestId={() => 'price-change'} empty="还没有改动：价格照导入时的表格" testId="price-catalog-change-list" />
      )}
    </Card>
  );
}

// ───────────────────────── 草稿与生效对比 ─────────────────────────

function DiffCard({ current, other }: { current: PriceCatalogSet; other: PriceCatalogSet }) {
  const draft = current.status === 'draft' ? current : other;
  const active = current.status === 'active' ? current : other;
  const diffs = useMemo(() => diffPriceCatalogs(draft.entries, active.entries), [draft, active]);
  const label = { added: '草稿新增', removed: '草稿里没有', changed: '改了价' } as const;
  return (
    <Card className="p-5" data-testid="price-catalog-diff">
      <SectionTitle>草稿与生效对比</SectionTitle>
      {diffs.length === 0 ? (
        <p className="mt-2 text-[13px] text-pine">草稿与生效中的价目表价格完全一致。</p>
      ) : (
        <ul className="mt-2 divide-y divide-line/70 rounded-lg border border-line text-[13px]">
          {diffs.map((d) => {
            const e = (d.draft ?? d.active)!;
            return (
              <li key={d.key} className="flex flex-wrap items-center gap-2 px-3 py-2" data-testid="price-diff-row" data-change={d.change}>
                <Badge tone={d.change === 'removed' ? 'clay' : d.change === 'added' ? 'pine' : 'ember'}>{label[d.change]}</Badge>
                <span className="text-ink-3">{PRICE_SHEET_NAMES[e.sheet]}</span>
                <span className="font-semibold">{e.name}</span>
                <span className="ml-auto">
                  {d.active && <span className="text-ink-3">{priceText(d.active, formatYuan)}</span>}
                  {d.active && d.draft && <span className="mx-1 text-ink-4">→</span>}
                  {d.draft && <span className="font-bold">{priceText(d.draft, formatYuan)}</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

// ───────────────────────── 导入 ─────────────────────────

/** 导入成草稿以后直接看草稿（onImported） */
function ImportCard({ initial, onImported }: { initial: PriceSheet | null; onImported: () => void }) {
  const qc = useQueryClient();
  // 导哪一份：整份六张表，或某个模块单独的一张表（草稿里只换这一张）
  const [target, setTarget] = useState<'all' | PriceSheet>(initial ?? 'all');
  const sheetOf = target === 'all' ? {} : { sheet: target };
  // 导入方式（店主 2026-12-11）：以新表为准（覆盖）或只追加原来没有的；预览、导入都带着，换了要重新预览
  const [mode, setMode] = useState<PriceImportMode>('replace');
  const [file, setFile] = useState<LoadedTable | null>(null);
  // 带图片的表格（品牌部的零点总表）：原文件留在本机，表格部分去掉图片本体后上传；图片逐张取出、压缩、上传（docs/PRICE_CATALOG.md 第 11 节）
  const [source, setSource] = useState<{ file: File; entries: ZipEntry[]; droppedBytes: number } | null>(null);
  const [images, setImages] = useState<Record<string, number>>({});
  const [progress, setProgress] = useState<{ n: number; total: number } | null>(null);
  const [replaceDishes, setReplaceDishes] = useState(false);
  const session = useSession();
  const pending = useErpRecorded(PENDING_TYPES);
  const [preview, setPreview] = useState<(PriceImportPreview & { digest: string }) | null>(null);
  const [busy, setBusy] = useState<'preview' | 'import' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const choose = async (f: File | undefined) => {
    setPreview(null);
    setError(null);
    setDone(null);
    setSource(null);
    setImages({});
    setReplaceDishes(false);
    if (!f) return;
    try {
      if (!/\.xlsx$/i.test(f.name)) throw new Error('价目表要用 Excel（.xlsx）导入');
      // 里面有图片本体的：只拷表格部分上传（几百 MB 的原图不整个读进来、也不上传原图）
      const parts = await zipEntries(f);
      if (parts.some((e) => isMediaPart(e.name))) {
        const slim = await slimXlsx(f);
        setSource({ file: f, entries: slim.entries, droppedBytes: slim.droppedBytes });
        // 带图的是品牌部的零点菜品表（只有菜品）：只导「零点菜品价格」，别的表照原样
        if (target === 'all') setTarget('dish');
        setFile({ fileName: f.name, xlsxBase64: bytesToBase64(slim.bytes.buffer as ArrayBuffer), encoding: 'Excel' });
        return;
      }
      const loaded = await loadTableFile(f);
      if (!loaded.xlsxBase64) throw new Error('价目表要用 Excel（.xlsx）导入');
      setFile(loaded);
    } catch (e) {
      setFile(null);
      setError(errorMessage(e));
    }
  };
  const runPreview = async () => {
    if (!file) return;
    setBusy('preview');
    setError(null);
    try {
      const body = { fileName: file.fileName, xlsxBase64: file.xlsxBase64, ...sheetOf, mode };
      let p = await api.post<PriceImportPreview & { digest: string }>('/api/admin/price-catalog/import/preview', body);
      const refs = p.imageRefs ?? [];
      if (refs.length) {
        if (!source) throw new Error('这份表格里的图片读不出来，请重新选文件');
        // 每张图按它在文件里的路径取、传完一张再传下一张；预览再按路径把图对回每一格
        const dishOf = (ref: string) => p.entries.find((e) => e.imageRef === ref)?.name ?? ref;
        const map = await uploadSheetImages(source.file, source.entries, refs, images, dishOf, (n, total) => setProgress({ n, total }));
        setImages(map);
        p = await api.post<PriceImportPreview & { digest: string }>('/api/admin/price-catalog/import/preview', { ...body, images: map });
        // 品牌部的表（有图、有英文）默认按「覆盖」导：切换生效时餐厅里没对上的菜下架；可以取消勾选（只追加时不勾）
        if ((target === 'dish' || target === 'all') && mode === 'replace') setReplaceDishes(true);
      }
      setPreview(p);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setProgress(null);
      setBusy(null);
    }
  };
  // 每次导入用新的操作编号：先把编号和原请求（含文件内容）记在本机并读回核对，记不下就不发请求（AGENTS.md「结果待确认」）
  const runImport = async () => {
    if (!file || !preview) return;
    if (pending.length > 0) return setError('有一笔价目表操作结果待确认：请先在页面上方查回、按原内容重新提交或作废，再导入');
    setBusy('import');
    setError(null);
    try {
      const key = uuid();
      const withImages = preview.imageRefs?.length ? { images } : {};
      const replace = replaceDishes && mode === 'replace' && (target === 'dish' || target === 'all') ? { replaceDishes: true } : {};
      const append = mode === 'append' ? preview.append : undefined;
      const set = await sendErpOp<PriceCatalogSet>({
        key,
        type: 'price_import',
        url: '/api/admin/price-catalog/import',
        body: { fileName: file.fileName, xlsxBase64: file.xlsxBase64, ...sheetOf, ...withImages, ...replace, mode, previewDigest: preview.digest, opKey: key },
        summary: `价目表${append ? '追加' : '导入'}${target === 'all' ? '' : `（${PRICE_SHEET_NAMES[target]}）`} · ${file.fileName} · ${append ? `新加 ${append.added} 项` : `${preview.total.actual} 项`}${replace.replaceDishes ? ' · 覆盖餐厅原有的菜' : ''}`,
        staffName: session.staff.displayName,
      });
      setDone(
        (append
          ? `已追加到草稿「${set.title}」：新加 ${append.added} 项${append.existing.length ? `，原来有的 ${append.existing.length} 项没动` : ''}。核对后再切换生效。`
          : target === 'all'
            ? `已存成草稿「${set.title}」：${set.total.actual} 项。核对下面的条数与价格，确认后再切换生效。`
            : `${PRICE_SHEET_NAMES[target]}已导入草稿「${set.title}」（${preview.total.actual} 项，别的表照原样）。核对后再切换生效。`) +
          (replace.replaceDishes ? '切换生效时，餐厅里没对上这份零点菜品的菜会下架（不删）。生效后到「电子菜单 → 菜品图文」点「按价目表覆盖」，电子菜单的菜名、英文、图片就一道道照这份表换。' : ''),
      );
      setPreview(null);
      setFile(null);
      setSource(null);
      onImported();
      await qc.invalidateQueries({ queryKey: overviewKey });
    } catch (e) {
      if (e instanceof UncertainError) {
        setError('导入结果待确认：已记在本机，请在页面上方查回、按原内容重新提交或作废，不要换了文件再导入');
        setPreview(null);
        setFile(null);
        setSource(null);
      } else if (e instanceof ErpPendingStoreError) setError(e.message);
      else setError(e instanceof ApiError ? e.message : errorMessage(e));
    } finally {
      setBusy(null);
    }
  };
  const errors = preview?.issues.filter((i) => i.level === 'error') ?? [];
  const warnings = preview?.issues.filter((i) => i.level === 'warning') ?? [];
  return (
    <Card className="p-5" data-testid="price-catalog-import">
      <SectionTitle
        aside={
          <a
            href={target === 'all' ? '/api/admin/price-catalog/template' : `/api/admin/price-catalog/template?sheet=${target}`}
            download={target === 'all' ? '价目表导入模板.xlsx' : `${PRICE_SHEET_NAMES[target]}.xlsx`}
            className="tap relative flex h-9 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3 text-[13px] font-bold text-ink-2 hover:border-ink-3 hover:text-ink"
            data-testid="price-catalog-template"
          >
            <Download className="size-4" />
            {target === 'all' ? '下载导入模板' : `下载「${PRICE_SHEET_NAMES[target]}」模板`}
          </a>
        }
      >
        导入全品类价目表
      </SectionTitle>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="text-[13px] text-ink-3">导入</span>
        <Select
          fullWidth={false}
          className="h-9 min-w-44"
          value={target}
          disabled={busy !== null}
          onChange={(e) => {
            setTarget(e.target.value as 'all' | PriceSheet);
            setPreview(null);
            setDone(null);
            setError(null);
          }}
          aria-label="导入哪一份"
          data-testid="price-catalog-target"
        >
          <option value="all">整份（六张表）</option>
          {PRICE_SHEETS.map((s) => (
            <option key={s} value={s}>
              只导「{PRICE_SHEET_NAMES[s]}」
            </option>
          ))}
        </Select>
      </div>
      <div className="mt-2 flex flex-wrap items-center gap-2" data-testid="price-catalog-mode">
        <span className="text-[13px] text-ink-3">方式</span>
        <Segmented
          size="sm"
          ariaLabel="导入方式"
          value={mode}
          onChange={(v) => {
            setMode(v);
            setPreview(null);
            setDone(null);
            setError(null);
            if (v === 'append') setReplaceDishes(false);
          }}
          options={[
            { value: 'replace', label: '以新表为准（覆盖）' },
            { value: 'append', label: '只追加新的' },
          ]}
        />
      </div>
      <p className="mt-1 text-[12.5px] text-ink-3" data-testid="price-catalog-mode-hint">
        {mode === 'replace'
          ? `${target === 'all' ? '整份' : '这张表'}换成新表：价格按新表改，新表里没有的项目切换生效以后就不在了。`
          : `原来的项目都留着、价格不动，只加新表里原来没有的（同一张表、同一个分类里同名的算原来就有）。要改价选「以新表为准」。`}
      </p>
      <p className="mt-2 text-[12.5px] text-ink-3">
        {target === 'all'
          ? '选《汤崎宝安全品类价目表》（六张工作表在一个 Excel 里）→ 预览逐行核对 → 没有问题再导入。导入先存成草稿（替换原来的草稿），不影响正在用的价格；核对条数后再切换生效。'
          : `选「${PRICE_SHEET_NAMES[target]}」表格（门店单独的一张，或在这里下载的模板 / 导出的文件）→ 预览逐行核对 → 导入。草稿里只换这一张表，别的表照现在的草稿（没有草稿就照生效中的）原样带过来；核对后再切换生效。`}
      </p>
      <label className="mt-3 flex cursor-pointer flex-wrap items-center gap-3 rounded-md border border-dashed border-line-strong px-4 py-3 text-[13px] hover:border-ink-3">
        <FileUp className="size-5 text-ink-3" />
        <span className="min-w-0 font-semibold break-all">{file ? file.fileName : '选择 Excel 文件（.xlsx）'}</span>
        <input type="file" accept=".xlsx" className="sr-only" aria-label="选择价目表" disabled={busy !== null} onChange={(e) => void choose(e.target.files?.[0])} data-testid="price-catalog-file" />
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <Button variant="secondary" disabled={!file || busy !== null || pending.length > 0} loading={busy === 'preview'} onClick={() => void runPreview()} data-testid="price-catalog-preview">
          {source ? '上传图片并预览' : '预览'}
        </Button>
        <Button
          variant="primary"
          disabled={!preview || errors.length > 0 || busy !== null || pending.length > 0 || preview.append?.added === 0}
          loading={busy === 'import'}
          onClick={() => void runImport()}
          data-testid="price-catalog-apply"
        >
          {preview && errors.length === 0 ? (preview.append ? `追加到草稿（${preview.append.added} 项）` : `导入成草稿（${preview.total.actual} 项）`) : '导入成草稿'}
        </Button>
      </div>
      {source && (
        <p className="mt-2 text-[12.5px] text-ink-2" data-testid="price-catalog-slim">
          这份表格带图片（约 {Math.round(source.droppedBytes / 1024 / 1024)} MB）：表格部分直接上传；图片按每一格自己的图片编号逐张取出、压缩到 1 MB 以内再传，传完一张再传下一张，不会错位。
        </p>
      )}
      {progress && (
        <p className="mt-2 text-[13px] font-semibold text-pine" role="status" data-testid="price-catalog-progress">
          正在上传图片 {progress.n} / {progress.total}…
        </p>
      )}
      {preview && mode === 'replace' && (target === 'dish' || target === 'all') && preview.entries.some((e) => e.sheet === 'dish') && (
        <label className="mt-3 flex items-start gap-2 rounded-md border border-line px-3 py-2 text-[13px]" data-testid="price-catalog-replace">
          <input type="checkbox" className="mt-0.5 size-4" checked={replaceDishes} disabled={busy !== null} onChange={(e) => setReplaceDishes(e.target.checked)} />
          <span>
            <span className="font-bold">覆盖餐厅原有的菜</span> <Badge tone="ember">待确认</Badge>
            <span className="block text-ink-3">
              切换生效时，餐厅里（不含酒水）没对上这份零点菜品的菜一律下架，不删；已开的单照旧。表格里的图片、英文名、单位照表写到菜品（表里没有的清掉）；电子菜单生效后到「电子菜单 →
              菜品图文」点「按价目表覆盖」。
            </span>
          </span>
        </label>
      )}
      {error && <Notice tone="error" title={error} className="mt-3" />}
      {done && <Notice tone="success" title={done} className="mt-3" data-testid="price-catalog-done" />}
      {preview && (
        <div className="mt-3 space-y-3" data-testid="price-catalog-preview-result">
          {errors.length > 0 ? (
            <Notice tone="error" title={`有 ${errors.length} 处问题，${target === 'all' ? '整份' : '这张表'}不能导入；改好表格再预览`} />
          ) : (
            <Notice tone="success" title={`没有问题：${preview.total.actual} 项（表格应有 ${preview.total.expected} 项）${warnings.length ? `，另有 ${warnings.length} 条提醒` : ''}`} />
          )}
          {preview.append && (
            <Notice
              tone={preview.append.added ? 'info' : 'warning'}
              title={
                preview.append.added
                  ? `只追加：对着「${preview.append.base ?? '空的价目表'}」新加 ${preview.append.added} 项${preview.append.existing.length ? `，原来有的 ${preview.append.existing.length} 项不动` : ''}`
                  : '新表里的项目原来都有，没有要追加的（要按新表改价，选「以新表为准」）'
              }
              data-testid="price-catalog-append"
            >
              {preview.append.existing.length > 0 && <p className="text-[12.5px]">原来就有、不动的：{preview.append.existing.join('、')}</p>}
            </Notice>
          )}
          <CountTable counts={preview.counts} total={preview.total} />
          {preview.entries.some((e) => e.sheet === 'dish' && (e.imageRef !== undefined || e.nameEn)) && <PriceDishPreview entries={preview.entries} />}
          {preview.issues.length > 0 && (
            <ul className="max-h-72 divide-y divide-line/70 overflow-y-auto rounded-lg border border-line text-[12.5px]" data-testid="price-catalog-issues">
              {preview.issues.map((i, n) => (
                <li key={n} className="flex flex-wrap gap-x-2 px-3 py-1.5" data-level={i.level}>
                  <Badge tone={i.level === 'error' ? 'clay' : 'ember'}>{i.level === 'error' ? '问题' : '提醒'}</Badge>
                  <span className="text-ink-3">
                    {i.file ? `${i.file} · ` : ''}
                    {i.sheet}
                    {i.row !== null ? ` 第 ${i.row} 行` : ''} · {i.field}
                  </span>
                  <span>{i.message}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Card>
  );
}
