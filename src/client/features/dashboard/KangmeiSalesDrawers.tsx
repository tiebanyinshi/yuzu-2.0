// 康美部员工出单统计 · 个人出单明细抽屉与三类表格导出弹窗（店主 2026-12-19 确认方案）

import { useEffect, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, X } from 'lucide-react';
import { formatRateBp, KANGMEI_LINE_SOURCE_LABELS, type ComputedKangmeiLine, type KangmeiLineSource, type KangmeiStaffDetailResult, type KangmeiStaffSummaryRow } from '@shared/kangmei-sales';
import { formatYuan } from '@shared/money';
import { api } from '../../lib/api';
import { cn, downloadUrl, formatDateTime } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog, Sheet } from '../../components/Overlay';
import { Badge, Button, IconButton, Skeleton } from '../../components/ui';
import { FitText } from './charts';

export interface KangmeiQueryFilters {
  from: string;
  to: string;
  category?: string;
  itemIds?: string;
  minPrice?: number;
  maxPrice?: number;
  source?: KangmeiLineSource;
  simulateVersionId?: number;
}

export function buildKangmeiQueryParams(f: KangmeiQueryFilters, extra?: Record<string, string | undefined>): string {
  const sp = new URLSearchParams({ from: f.from, to: f.to });
  if (f.category) sp.set('category', f.category);
  if (f.itemIds) sp.set('itemIds', f.itemIds);
  if (f.minPrice !== undefined) sp.set('minPrice', String(f.minPrice));
  if (f.maxPrice !== undefined) sp.set('maxPrice', String(f.maxPrice));
  if (f.source) sp.set('source', f.source);
  if (f.simulateVersionId !== undefined) sp.set('simulateVersionId', String(f.simulateVersionId));
  if (extra) {
    for (const [k, v] of Object.entries(extra)) if (v) sp.set(k, v);
  }
  return sp.toString();
}

type LineFilterKind = 'all' | 'settled' | 'designated' | 'price' | 'void' | 'unsettled';

function sourceTone(source: KangmeiLineSource, settled: boolean, sign: 1 | -1): 'pine' | 'lake' | 'yuzu' | 'clay' | 'neutral' {
  if (sign === -1) return 'clay';
  if (!settled) return 'lake';
  if (source === 'add_override' || source === 'extend_override') return 'yuzu';
  if (source === 'arrange') return 'lake';
  return 'pine';
}

export function KangmeiStaffDetailSheet({
  staff,
  filters,
  commissionEnabled = true,
  onClose,
}: {
  staff: KangmeiStaffSummaryRow | null;
  filters: KangmeiQueryFilters;
  commissionEnabled?: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<LineFilterKind>('all');
  const staffKey = staff?.sellerKey ?? '';
  useEffect(() => {
    setTab('all');
  }, [staffKey, commissionEnabled]);

  const qs = buildKangmeiQueryParams(filters);
  const q = useQuery({
    queryKey: ['kangmei-sales', 'staff-lines', staffKey, qs],
    queryFn: () => api.get<KangmeiStaffDetailResult>(`/api/kangmei/sales/staff/${encodeURIComponent(staff!.sellerKey)}/lines?${qs}`),
    enabled: !!staff,
  });

  const lines = q.data?.lines ?? [];
  const counts = useMemo(() => {
    let settled = 0;
    let designated = 0;
    let price = 0;
    let voided = 0;
    let unsettled = 0;
    for (const l of lines) {
      if (!l.settled) unsettled += 1;
      else if (l.sign === -1) voided += 1;
      else {
        settled += 1;
        if (l.baseMatch === 'item' || l.baseMatch === 'category') designated += 1;
        else price += 1;
      }
    }
    return { all: lines.length, settled, designated, price, void: voided, unsettled };
  }, [lines]);

  const shown = useMemo(() => {
    if (tab === 'all') return lines;
    if (tab === 'settled') return lines.filter((l) => l.settled && l.sign === 1);
    if (tab === 'unsettled') return lines.filter((l) => !l.settled);
    if (tab === 'void') return lines.filter((l) => l.settled && l.sign === -1);
    if (tab === 'designated') return lines.filter((l) => l.settled && l.sign === 1 && (l.baseMatch === 'item' || l.baseMatch === 'category'));
    return lines.filter((l) => l.settled && l.sign === 1 && l.baseMatch !== 'item' && l.baseMatch !== 'category');
  }, [lines, tab]);

  const columns: DataColumn<ComputedKangmeiLine>[] = useMemo(() => {
    const baseCols: DataColumn<ComputedKangmeiLine>[] = [
      {
        key: 'time',
        header: '时间 / 房与手牌',
        className: 'whitespace-nowrap',
        cell: (l) => (
          <div>
            <div className="num text-[12.5px] font-semibold text-ink">{formatDateTime(l.checkoutAt)}</div>
            <div className="text-[12px] text-ink-3">
              {l.roomLabel ? `${l.roomLabel} · ` : ''}手牌 {l.tagCode}
            </div>
          </div>
        ),
      },
      {
        key: 'item',
        header: '出单项目',
        cell: (l) => (
          <div className="min-w-[120px]">
            <div className={cn('font-semibold', l.sign === -1 ? 'text-clay' : 'text-ink')}>
              {l.itemName}
              {l.sign === -1 ? '（反结账冲回）' : ''}
            </div>
            <div className="text-[12px] text-ink-3">{l.category}</div>
          </div>
        ),
      },
      {
        key: 'amount',
        header: '单价 × 量',
        numeric: true,
        className: 'whitespace-nowrap',
        cell: (l) => (
          <div>
            <div className={cn('num text-[12.5px] font-semibold', l.sign === -1 ? 'text-clay' : 'text-ink')}>
              {formatYuan(l.unitPrice)} × {l.sign * l.quantity}
            </div>
            <div className={cn('num text-[12px]', l.sign === -1 ? 'text-clay/80' : 'text-ink-3')}>{formatYuan(l.baseAmount)}</div>
          </div>
        ),
      },
      {
        key: 'source',
        header: '归属来源',
        className: 'whitespace-nowrap',
        cell: (l) => (
          <div className="flex flex-col items-start gap-1">
            <Badge tone={sourceTone(l.source, l.settled, l.sign)}>{l.sign === -1 ? '反结账冲回' : KANGMEI_LINE_SOURCE_LABELS[l.source]}</Badge>
            <span className={cn('text-[12px]', !l.settled ? 'text-lake' : 'text-ink-3')}>{!l.settled ? '在店待结账' : l.sign === -1 ? '已冲回' : '已结账'}</span>
          </div>
        ),
      },
      {
        key: 'formula',
        header: commissionEnabled ? '命中规则与透明计算式' : '统计口径说明',
        cell: (l) => (
          <div
            className={cn('min-w-[180px] rounded-md border px-2.5 py-1.5 text-[12px] leading-relaxed', l.sign === -1 ? 'border-clay/30 bg-clay-soft/40 text-clay' : 'border-line bg-paper text-ink-2')}
          >
            {l.formula}
          </div>
        ),
      },
    ];
    if (!commissionEnabled) return baseCols;
    return [
      ...baseCols,
      {
        key: 'commission',
        header: '提成金额',
        numeric: true,
        className: 'whitespace-nowrap',
        cell: (l) => (
          <div>
            <Money cents={l.totalCommission} className={cn('font-bold', !l.settled ? 'text-lake' : l.sign === -1 ? 'text-clay' : 'text-pine')} />
            <div className={cn('num text-[12px]', !l.settled ? 'text-lake' : 'text-ink-3')}>{!l.settled ? '预计' : formatRateBp(l.effectiveRateBp)}</div>
          </div>
        ),
      },
    ];
  }, [commissionEnabled]);

  const info = q.data?.staff ?? staff;
  const infoAvgUnit = info && info.orderCount > 0 ? Math.round(info.amount / info.orderCount) : 0;

  return (
    <Sheet open={!!staff} onClose={onClose} label={info ? `${info.name}个人出单明细` : '员工出单明细'} width="w-[min(980px,100vw)]">
      {info && (
        <>
          <header className="flex flex-wrap items-start justify-between gap-3 border-b border-line bg-paper px-5 py-4 sm:px-6">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-[17px] font-bold text-ink">
                  {info.name}（{info.sellerNo}）· 个人出单明细
                </h2>
                {!commissionEnabled && <Badge tone="yuzu">纯统计模式</Badge>}
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-3">
                {filters.from} 至 {filters.to} · {info.title}
                {commissionEnabled && info.tierLabel ? ` · 命中阶梯 ${info.tierLabel}${info.tierRateBp > 0 ? `（+${formatRateBp(info.tierRateBp)}）` : ''}` : ''}
              </p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <Button
                variant="secondary"
                size="sm"
                icon={<Download className="size-4" />}
                onClick={() => downloadUrl(`/api/kangmei/sales/export.csv?${buildKangmeiQueryParams(filters, { kind: 'lines', sellers: info.sellerKey })}`)}
                data-testid="kangmei-staff-export-lines"
              >
                仅导出该员工明细
              </Button>
              <IconButton label="关闭" onClick={onClose}>
                <X className="size-[18px]" />
              </IconButton>
            </div>
          </header>

          <div className="grid grid-cols-2 gap-3 border-b border-pine-soft bg-pine-tint px-5 py-3.5 sm:grid-cols-4 sm:px-6">
            <div className="min-w-0">
              <p className="text-[12px] text-ink-3">有效出单项目数（已结账）</p>
              <FitText max={18} min={14} className="num mt-0.5 leading-tight font-bold text-ink">
                {info.orderCount} 单 {commissionEnabled && <span className="text-[12.5px] font-medium text-ink-3">（指定项 {info.designatedCount}）</span>}
              </FitText>
            </div>
            <div className="min-w-0">
              <p className="text-[12px] text-ink-3">出单项目总额</p>
              <FitText max={18} min={14} className="mt-0.5 leading-tight font-bold text-ink">
                <Money cents={info.amount} />
              </FitText>
            </div>
            {commissionEnabled ? (
              <>
                <div className="min-w-0">
                  <p className="text-[12px] text-ink-3">应发提成（正式发薪）</p>
                  <FitText max={18} min={14} className="mt-0.5 leading-tight font-bold text-pine">
                    <Money cents={info.totalCommission} />
                  </FitText>
                </div>
                <div className="min-w-0">
                  <p className="text-[12px] text-ink-3">在店待结账（预计）</p>
                  <FitText max={18} min={14} className="num mt-0.5 leading-tight font-bold text-lake">
                    +{formatYuan(info.unsettled.totalCommission)} <span className="text-[12.5px] font-medium">（{info.unsettled.orderCount} 单）</span>
                  </FitText>
                </div>
              </>
            ) : (
              <>
                <div className="min-w-0">
                  <p className="text-[12px] text-ink-3">已结账均单价</p>
                  <FitText max={18} min={14} className="mt-0.5 leading-tight font-bold text-pine">
                    {info.orderCount > 0 ? <Money cents={infoAvgUnit} /> : '—'}
                  </FitText>
                </div>
                <div className="min-w-0">
                  <p className="text-[12px] text-ink-3">在店待结账（金额）</p>
                  <FitText max={18} min={14} className="num mt-0.5 leading-tight font-bold text-lake">
                    {formatYuan(info.unsettled.amount)} <span className="text-[12.5px] font-medium">（{info.unsettled.orderCount} 单）</span>
                  </FitText>
                </div>
              </>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-card px-5 py-2.5 sm:px-6">
            <div className="flex flex-wrap items-center gap-1.5">
              {(commissionEnabled
                ? ([
                    ['all', `全部 ${counts.all} 条`],
                    ['designated', `指定高提项 (${counts.designated})`],
                    ['price', `价格分档项 (${counts.price})`],
                    ['void', `反结账冲回 (${counts.void})`],
                    ['unsettled', `在店待结 (${counts.unsettled})`],
                  ] as const)
                : ([
                    ['all', `全部 ${counts.all} 条`],
                    ['settled', `已结账 (${counts.settled})`],
                    ['void', `反结账冲回 (${counts.void})`],
                    ['unsettled', `在店待结 (${counts.unsettled})`],
                  ] as const)
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setTab(key)}
                  className={cn('tap relative rounded-full px-3 py-1 text-[12px] font-semibold transition-colors', tab === key ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:bg-paper-3')}
                >
                  {label}
                </button>
              ))}
            </div>
            <span className="text-[12px] text-ink-3">{commissionEnabled ? '按结账时间倒序 · 每一笔可追溯规则版本' : '按时间倒序 · 当前仅统计出单数量与金额'}</span>
          </div>

          <div className="scroll-thin flex-1 overflow-y-auto bg-card p-4 sm:p-5">
            {q.isPending ? (
              <Skeleton className="h-56" />
            ) : q.isError ? (
              <LoadFailed title="员工出单明细没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
            ) : (
              <DataTable
                columns={columns}
                rows={shown}
                rowKey={(l, idx) => `${l.settled ? 's' : 'u'}-${l.checkoutId ?? 0}-${l.lineId}-${l.sign}-${idx}`}
                rowClassName={(l) => (!l.settled ? 'bg-lake-soft/25' : l.sign === -1 ? 'bg-clay-soft/25' : undefined)}
                empty="该筛选条件下暂无出单明细"
                tableClassName={commissionEnabled ? 'min-w-[780px]' : 'min-w-[680px]'}
                testId="kangmei-staff-lines-table"
              />
            )}
          </div>

          <footer className="flex flex-wrap items-center justify-between gap-2 border-t border-line bg-paper px-5 py-3 text-[12.5px] text-ink-3 sm:px-6">
            <span>
              显示 {shown.length} 条 · 已结账 {info.orderCount} 单，在店待结 {info.unsettled.orderCount} 单
            </span>
            <span className="font-bold text-ink">
              {commissionEnabled ? (
                <>
                  正式口径小计：
                  <Money cents={info.totalCommission} className="text-pine" />
                </>
              ) : (
                <>
                  已结账项目总额：
                  <Money cents={info.amount} className="text-pine" />
                </>
              )}
            </span>
          </footer>
        </>
      )}
    </Sheet>
  );
}

const EXPORT_KINDS_COMMISSION = [
  {
    key: 'summary' as const,
    title: '员工提成汇总表',
    filePrefix: '康美出单提成汇总',
    badge: '财务发薪推荐',
    desc: '每人一行，含有效出单数、总额、命中阶梯、基础提成、阶梯加成、应发合计，末尾附合计行与待结预计列',
    cols: ['岗位', '工号', '姓名', '有效出单数', '出单总额(元)', '指定项金额', '价格档金额', '命中阶梯', '基础提成(元)', '阶梯加成(元)', '应发提成合计', '待结出单数', '待结预计提成'],
  },
  {
    key: 'lines' as const,
    title: '逐笔出单核对明细表',
    filePrefix: '康美出单核对明细',
    badge: null,
    desc: '逐单导出营业日、结账单号、手牌、房号、项目、归属来源、规则版本与计算公式，供负责人核对留档',
    cols: ['营业日', '时间', '结账单号', '手牌号', '房号', '工号', '员工姓名', '项目名称', '项目分类', '单价(元)', '数量', '计提金额', '归属来源', '提成比例', '提成金额', '状态', '计算公式'],
  },
  {
    key: 'items' as const,
    title: '项目维度出单分析表',
    filePrefix: '康美出单项目分析',
    badge: null,
    desc: '按项目汇总有效出单数、出单总额、提成支出总额与综合提成率，用于复盘项目结构与激励成本',
    cols: ['项目分类', '项目名称', '有效出单数', '出单总额(元)', '提成支出总额', '综合提成率', '在店待结单数', '待结预计提成'],
  },
];

const EXPORT_KINDS_PURE = [
  {
    key: 'summary' as const,
    title: '员工出单汇总表（仅统计）',
    filePrefix: '康美出单汇总_仅统计',
    badge: '纯统计模式',
    desc: '每人一行，含有效出单数、出单总额、均单价及在店待结列，不含提成列，末尾附部门合计行',
    cols: ['岗位', '工号', '姓名', '有效出单数', '出单总额(元)', '均单价(元)', '待结出单数', '待结总额(元)'],
  },
  {
    key: 'lines' as const,
    title: '逐笔出单核对明细表（仅统计）',
    filePrefix: '康美出单核对明细_仅统计',
    badge: null,
    desc: '逐单导出营业日、结账单号、手牌、房号、项目、单价数量、统计金额、归属来源与状态，不含提成列',
    cols: ['营业日', '时间', '结账单号', '手牌号', '房号', '工号', '员工姓名', '项目名称', '项目分类', '单价(元)', '数量', '统计金额(元)', '归属来源', '状态'],
  },
  {
    key: 'items' as const,
    title: '项目维度出单统计表（仅统计）',
    filePrefix: '康美出单项目统计_仅统计',
    badge: null,
    desc: '按项目汇总有效出单数、出单总额、均单价与在店待结单数，便于复盘项目销售结构',
    cols: ['项目分类', '项目名称', '有效出单数', '出单总额(元)', '均单价(元)', '在店待结单数'],
  },
];

export function KangmeiExportDialog({
  open,
  defaultKind,
  filters,
  pickedKeys,
  totalStaffCount,
  commissionEnabled = true,
  onClose,
}: {
  open: boolean;
  defaultKind: 'summary' | 'lines' | 'items';
  filters: KangmeiQueryFilters;
  pickedKeys: readonly string[];
  totalStaffCount: number;
  commissionEnabled?: boolean;
  onClose: () => void;
}) {
  const [kind, setKind] = useState<'summary' | 'lines' | 'items'>(defaultKind);
  const [onlyPicked, setOnlyPicked] = useState(pickedKeys.length > 0);
  const pickedCount = pickedKeys.length;

  useEffect(() => {
    if (open) {
      setKind(defaultKind);
      setOnlyPicked(pickedCount > 0);
    }
  }, [open, defaultKind, pickedCount]);

  const kindList = commissionEnabled ? EXPORT_KINDS_COMMISSION : EXPORT_KINDS_PURE;
  const currentMeta = kindList.find((k) => k.key === kind) ?? kindList[0]!;
  const effectivePicked = kind !== 'items' && onlyPicked && pickedCount > 0;
  const previewFileName = `${currentMeta.filePrefix}_${filters.from}_${filters.to}.csv`;

  const doExport = () => {
    const qs = buildKangmeiQueryParams(filters, {
      kind,
      sellers: effectivePicked ? pickedKeys.join(',') : undefined,
    });
    downloadUrl(`/api/kangmei/sales/export.csv?${qs}`);
    onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        <span className="inline-flex flex-wrap items-center gap-2">
          导出康美出单数据表格
          <Badge tone="yuzu">记入审计</Badge>
          {!commissionEnabled && <Badge tone="neutral">纯统计（不含提成列）</Badge>}
        </span>
      }
      description="Excel 直接打开不乱码（UTF-8 BOM CSV），每次导出自动写入操作审计。"
      width="max-w-xl"
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="primary" icon={<Download className="size-4" />} onClick={doExport} data-testid="kangmei-export-confirm">
            立即导出 CSV 表格
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="space-y-1.5">
          <p className="text-[13px] font-bold text-ink-2">1. 选择导出报表类型</p>
          {kindList.map((opt) => (
            <button
              key={opt.key}
              type="button"
              onClick={() => setKind(opt.key)}
              className={cn(
                'flex w-full items-start gap-2.5 rounded-xl border p-2.5 text-left transition-colors',
                kind === opt.key ? 'border-pine bg-pine-tint shadow-[0_0_0_1px_var(--color-pine)]' : 'border-line bg-paper hover:border-line-strong',
              )}
              data-testid={`kangmei-export-kind-${opt.key}`}
            >
              <span
                className={cn('mt-0.5 size-4 shrink-0 rounded-full border-2', kind === opt.key ? 'border-pine bg-pine shadow-[inset_0_0_0_3px_var(--color-card)]' : 'border-line-strong bg-card')}
              />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2 text-[13px] font-bold text-ink">
                  {opt.title}
                  {opt.badge && <Badge tone={commissionEnabled ? 'pine' : 'yuzu'}>{opt.badge}</Badge>}
                </div>
                <p className="mt-0.5 text-[12px] leading-snug text-ink-3">{opt.desc}</p>
              </div>
            </button>
          ))}
        </div>

        <div className="space-y-2">
          <p className="text-[13px] font-bold text-ink-2">2. 导出范围与口径（仅康美部）</p>
          {kind !== 'items' && (
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                disabled={pickedCount === 0}
                onClick={() => setOnlyPicked(true)}
                className={cn(
                  'rounded-lg border px-3 py-2 text-left text-[12.5px] font-semibold transition-colors',
                  effectivePicked ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-paper text-ink-2 disabled:opacity-50',
                )}
              >
                仅勾选的 {pickedCount} 位员工
              </button>
              <button
                type="button"
                onClick={() => setOnlyPicked(false)}
                className={cn(
                  'rounded-lg border px-3 py-2 text-left text-[12.5px] font-semibold transition-colors',
                  !effectivePicked ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-paper text-ink-2',
                )}
              >
                当前筛选全部 {totalStaffCount} 位员工
              </button>
            </div>
          )}
          <div className="space-y-0.5 rounded-lg border border-line bg-paper px-3 py-2 text-[12px] text-ink-2">
            <div>
              时段：
              <span className="num font-semibold text-ink">
                {filters.from} 至 {filters.to}
              </span>
            </div>
            <div>口径：{commissionEnabled ? '正式已结账列 + 末尾单独附「在店未结账预计列」' : '当前已暂停提成，仅导出出单数量与金额统计列'}</div>
            <div className="truncate">
              文件名：<span className="num font-semibold text-ink">{previewFileName}</span>
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-line bg-paper p-3">
          <p className="text-[12.5px] font-bold text-ink-2">导出列预览（{currentMeta.cols.length} 列 · 仅康美部 · 按项目数计）</p>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {currentMeta.cols.map((col) => (
              <span key={col} className="rounded-md border border-line bg-card px-2 py-0.5 text-[12px] text-ink-2">
                {col}
              </span>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-yuzu/55 bg-yuzu-tint px-3 py-2 text-[12px] leading-relaxed text-yuzu-deep">
          <b>权限与审计说明：</b>仅具备「康美出单统计」岗位权限的部门负责人及以上可查看与导出，普通员工不可见；每次导出自动写入审计日志。
        </div>
      </div>
    </Dialog>
  );
}
