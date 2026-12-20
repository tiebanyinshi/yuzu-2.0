// 康美部员工出单项目数据统计主看板（店主 2026-12-19 确认方案）：
//   · 独立岗位权限「kangmeiSales.read」强控（仅部门负责人及以上可见，普通员工不可见）；
//   · 仅统计康美部员工；按项目数统计（不按钟数）；默认挂账原价、分段算阶梯；绝不混入技师提成人/扩钟人；
//   · 支持手动暂时关闭提成计算（纯统计模式）：仅统计出单数量、金额与分类占比，原有提成方案完整保留，随时一键恢复；
//   · 响应式自适应：基于容器宽度（@container）动态适配宽屏 / 1440 / 1280 门店电脑 / iPad 横竖屏 / 手机。

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronRight, Download, PauseCircle, PlayCircle, RefreshCw, RotateCcw, Search, Settings2, Sparkles } from 'lucide-react';
import {
  DEFAULT_KANGMEI_RULES,
  formatRateBp,
  KANGMEI_LINE_SOURCE_LABELS,
  KANGMEI_LINE_SOURCES,
  KANGMEI_RULE_MODE_LABELS,
  KANGMEI_SALES_SCOPES,
  matchesKangmeiStaff,
  type KangmeiCommissionSettings,
  type KangmeiItemSummaryRow,
  type KangmeiLineSource,
  type KangmeiSalesScope,
  type KangmeiSalesSummary,
  type KangmeiStaffSummaryRow,
} from '@shared/kangmei-sales';
import { formatYuan } from '@shared/money';
import { normalizeQuery } from '@shared/pinyin-initials';
import { PERFORMANCE_PRESETS, presetRange, type PerformancePreset } from '@shared/technician-performance';
import { api, errorMessage, UncertainError } from '../../lib/api';
import type { LocalOp } from '../../lib/localOps';
import { useLivePoll } from '../../lib/livePoll';
import { REVENUE_REFRESH_MS, useBusinessToday } from '../../lib/revenue';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Input, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { FitText } from './charts';
import { KANGMEI_RULES_URL, kangmeiRuleOps, recoverOrRetryKangmeiRuleOp } from './kangmeiRuleOps';
import { buildKangmeiQueryParams, KangmeiExportDialog, KangmeiStaffDetailSheet, type KangmeiQueryFilters } from './KangmeiSalesDrawers';
import { KangmeiSalesRulesView } from './KangmeiSalesRulesView';

type RangeKey = PerformancePreset | 'custom';
type ViewMode = 'staff' | 'item';
type PriceBucket = 'all' | 'lt500' | '500_999' | '1000_1999' | 'ge2000';
type StaffSortKey = 'commission' | 'orders' | 'amount';

function priceRangeOf(bucket: PriceBucket): { minPrice?: number; maxPrice?: number } {
  if (bucket === 'lt500') return { minPrice: 0, maxPrice: 49_999 };
  if (bucket === '500_999') return { minPrice: 50_000, maxPrice: 99_999 };
  if (bucket === '1000_1999') return { minPrice: 100_000, maxPrice: 199_999 };
  if (bucket === 'ge2000') return { minPrice: 200_000 };
  return {};
}

const BAR_COLORS = ['bg-pine', 'bg-lake', 'bg-yuzu', 'bg-moss', 'bg-ember'];

export function KangmeiSalesTab() {
  const today = useBusinessToday();
  const can = useCan();
  const session = useSession();
  const qc = useQueryClient();
  const toast = useToast();
  const editable = can('kangmeiSales.config') || can('settings.manage');

  const allPendingOps = kangmeiRuleOps.useOps();
  const activePending = useMemo(() => allPendingOps.find((op) => op.staffId === session.staff.id) ?? null, [allPendingOps, session.staff.id]);

  const [subView, setSubView] = useState<'board' | 'rules'>('board');
  const [range, setRange] = useState<RangeKey>('month');
  const [custom, setCustom] = useState(() => presetRange('month', today));
  const [scope, setScope] = useState<KangmeiSalesScope>('settled');
  const [viewMode, setViewMode] = useState<ViewMode>('staff');
  const [category, setCategory] = useState('');
  const [itemId, setItemId] = useState('');
  const [priceBucket, setPriceBucket] = useState<PriceBucket>('all');
  const [source, setSource] = useState<KangmeiLineSource | ''>('');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<StaffSortKey>('commission');
  const [simVersionId, setSimVersionId] = useState<number | undefined>(undefined);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [detailStaff, setDetailStaff] = useState<KangmeiStaffSummaryRow | null>(null);
  const [exportState, setExportState] = useState<{ open: boolean; kind: 'summary' | 'lines' | 'items' }>({ open: false, kind: 'summary' });
  const [toggleConfirm, setToggleConfirm] = useState<'disable' | 'enable' | null>(null);

  const { from, to } = range === 'custom' ? custom : presetRange(range, today);
  const badRange = !from || !to || from > to || to > today;

  const filters: KangmeiQueryFilters = useMemo(
    () => ({
      from,
      to,
      category: category || undefined,
      itemIds: itemId || undefined,
      ...priceRangeOf(priceBucket),
      source: source || undefined,
      simulateVersionId: simVersionId,
    }),
    [from, to, category, itemId, priceBucket, source, simVersionId],
  );
  const qs = buildKangmeiQueryParams(filters);

  const rulesMeta = useQuery({
    queryKey: ['admin', 'kangmei-commission-rules'],
    queryFn: () => api.get<KangmeiCommissionSettings>(KANGMEI_RULES_URL),
  });

  const q = useQuery({
    queryKey: ['kangmei-sales', 'summary', qs],
    queryFn: () => api.get<KangmeiSalesSummary>(`/api/kangmei/sales/summary?${qs}`),
    enabled: !badRange && subView === 'board',
  });
  const { refetch } = q;

  useLivePoll(
    async () => {
      if (subView === 'board' && !badRange) await refetch({ cancelRefetch: false });
    },
    [subView, badRange, refetch, qs],
    { intervalMs: REVENUE_REFRESH_MS, delayMs: REVENUE_REFRESH_MS },
  );

  const applySavedRules = (saved: KangmeiCommissionSettings, title: string, body: string) => {
    qc.setQueryData(['admin', 'kangmei-commission-rules'], saved);
    void qc.invalidateQueries({ queryKey: ['kangmei-sales'] });
    setToggleConfirm(null);
    toast({ tone: 'success', title, body });
  };

  const toggleMut = useMutation({
    mutationFn: async (nextEnabled: boolean) => {
      const base = rulesMeta.data?.current.rules ?? DEFAULT_KANGMEI_RULES;
      const expectedVersionId = rulesMeta.data?.current.id ?? null;
      const key = uuid();
      const note = nextEnabled ? '重新开启康美出单提成计算' : '手动暂时关闭康美提成计算（仅统计出单）';
      return kangmeiRuleOps.send<KangmeiCommissionSettings>({
        key,
        method: 'PUT',
        url: KANGMEI_RULES_URL,
        body: { clientKey: key, expectedVersionId, rules: { ...base, commissionEnabled: nextEnabled }, note },
        summary: note,
        staffId: session.staff.id,
      });
    },
    onSuccess: (saved) => {
      const enabled = saved.current.rules.commissionEnabled;
      applySavedRules(
        saved,
        enabled ? '已恢复康美提成计算' : '已切换为纯统计模式（暂不计提成）',
        enabled ? `版本 v${saved.current.id ?? ''} 已生效，已按原定方案恢复提成计算。` : `版本 v${saved.current.id ?? ''} 已生效，当前仅统计出单数与金额，原提成规则已保留。`,
      );
    },
    onError: (e) => {
      setToggleConfirm(null);
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '结果待确认', body: '网络超时或回包中断，本次开关操作已保存在本机。请点击页面上方「查回 / 原样重提」核对。' });
      } else {
        void qc.invalidateQueries({ queryKey: ['admin', 'kangmei-commission-rules'] });
        toast({ tone: 'error', title: '切换提成开关失败', body: errorMessage(e) });
      }
    },
  });

  const retryPendingMut = useMutation({
    mutationFn: (op: LocalOp) => recoverOrRetryKangmeiRuleOp(op),
    onSuccess: ({ latest, recovered, versionId }) => {
      applySavedRules(latest, recovered ? `已查回确认：上次提交（v${versionId ?? ''}）已生效` : '原样重提成功，最新设置已生效', '数据已同步刷新。');
    },
    onError: (e) => {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '仍未收到服务端响应', body: '网络仍不稳定，原提交继续保留在本机，请稍后再试。' });
      } else {
        void qc.invalidateQueries({ queryKey: ['admin', 'kangmei-commission-rules'] });
        toast({ tone: 'error', title: '原样重提被拒绝', body: errorMessage(e) });
      }
    },
  });

  const data = q.data;
  const currentRuleVer = rulesMeta.data?.current;
  const activeRules = data?.activeRules ?? currentRuleVer?.rules;
  const commissionEnabled = activeRules ? activeRules.commissionEnabled !== false : true;
  const commissionOff = !commissionEnabled;
  const liveCommissionEnabled = currentRuleVer ? currentRuleVer.rules.commissionEnabled !== false : true;

  const includeUnsettled = scope === 'live';
  const normSearch = normalizeQuery(search);
  const effectiveSort: StaffSortKey = commissionOff && sortBy === 'commission' ? 'amount' : sortBy;

  const staffRows = useMemo(() => {
    const list = (data?.staffRows ?? []).filter((r) => matchesKangmeiStaff(normSearch, r));
    return [...list].sort((a, b) => {
      const aComm = a.totalCommission + (includeUnsettled ? a.unsettled.totalCommission : 0);
      const bComm = b.totalCommission + (includeUnsettled ? b.unsettled.totalCommission : 0);
      const aOrd = a.orderCount + (includeUnsettled ? a.unsettled.orderCount : 0);
      const bOrd = b.orderCount + (includeUnsettled ? b.unsettled.orderCount : 0);
      const aAmt = a.amount + (includeUnsettled ? a.unsettled.amount : 0);
      const bAmt = b.amount + (includeUnsettled ? b.unsettled.amount : 0);
      if (effectiveSort === 'orders') return bOrd - aOrd || bAmt - aAmt;
      if (effectiveSort === 'amount') return bAmt - aAmt || bOrd - aOrd;
      return bComm - aComm || bAmt - aAmt;
    });
  }, [data?.staffRows, normSearch, effectiveSort, includeUnsettled]);

  const itemRows = useMemo(() => {
    const list = data?.itemRows ?? [];
    if (!normSearch) return list;
    return list.filter((x) => x.itemName.toLowerCase().includes(normSearch) || x.category.toLowerCase().includes(normSearch));
  }, [data?.itemRows, normSearch]);

  const pickedList = useMemo(() => staffRows.filter((r) => picked.has(r.sellerKey)).map((r) => r.sellerKey), [staffRows, picked]);

  const togglePick = (keys: string[], on: boolean) => {
    const next = new Set(picked);
    for (const k of keys) {
      if (on) next.add(k);
      else next.delete(k);
    }
    setPicked(next);
  };

  const displayTotals = useMemo(() => {
    if (!data) return null;
    const t = data.totals;
    const orderCount = t.orderCount + (includeUnsettled ? t.unsettledOrderCount : 0);
    const amount = t.amount + (includeUnsettled ? t.unsettledAmount : 0);
    const totalCommission = t.totalCommission + (includeUnsettled ? t.unsettledCommission : 0);
    const baseCommission = t.baseCommission + (includeUnsettled ? data.staffRows.reduce((s, r) => s + r.unsettled.baseCommission, 0) : 0);
    const bonusCommission = t.bonusCommission + (includeUnsettled ? data.staffRows.reduce((s, r) => s + r.unsettled.bonusCommission, 0) : 0);
    const avgRateBp = amount > 0 ? Math.round((totalCommission * 10_000) / amount) : 0;
    const avgUnit = orderCount > 0 ? Math.round(amount / orderCount) : 0;
    const highPriceBp = t.amount > 0 ? Math.round((t.highPriceAmount * 10_000) / t.amount) : 0;
    const activeSellerCount = data.staffRows.filter((r) => r.orderCount + (includeUnsettled ? r.unsettled.orderCount : 0) > 0).length;
    return { ...t, orderCount, amount, baseCommission, bonusCommission, totalCommission, avgRateBp, avgUnit, highPriceBp, activeSellerCount };
  }, [data, includeUnsettled]);

  /** 表格当前可见行的精确合计数（与筛选/实时口径一一对齐） */
  const staffFooter = useMemo(() => {
    let orderCount = 0;
    let amount = 0;
    let designatedAmount = 0;
    let baseCommission = 0;
    let bonusCommission = 0;
    let totalCommission = 0;
    let unsettledOrderCount = 0;
    let unsettledAmount = 0;
    for (const r of staffRows) {
      orderCount += r.orderCount + (includeUnsettled ? r.unsettled.orderCount : 0);
      amount += r.amount + (includeUnsettled ? r.unsettled.amount : 0);
      designatedAmount += r.designatedAmount;
      baseCommission += r.baseCommission + (includeUnsettled ? r.unsettled.baseCommission : 0);
      bonusCommission += r.bonusCommission + (includeUnsettled ? r.unsettled.bonusCommission : 0);
      totalCommission += r.totalCommission + (includeUnsettled ? r.unsettled.totalCommission : 0);
      unsettledOrderCount += r.unsettled.orderCount;
      unsettledAmount += r.unsettled.amount;
    }
    const avgRateBp = amount > 0 ? Math.round((totalCommission * 10_000) / amount) : 0;
    const avgUnit = orderCount > 0 ? Math.round(amount / orderCount) : 0;
    return { orderCount, amount, designatedAmount, baseCommission, bonusCommission, totalCommission, avgRateBp, avgUnit, unsettledOrderCount, unsettledAmount };
  }, [staffRows, includeUnsettled]);

  if (subView === 'rules') {
    return <KangmeiSalesRulesView from={from} to={to} baselineSummary={data} onBack={() => setSubView('board')} />;
  }

  const pickCol: DataColumn<KangmeiStaffSummaryRow> = {
    key: 'pick',
    header: (
      <input
        type="checkbox"
        className="size-4 accent-[var(--color-pine)]"
        aria-label="全选康美部员工"
        checked={staffRows.length > 0 && staffRows.every((r) => picked.has(r.sellerKey))}
        onChange={(e) =>
          togglePick(
            staffRows.map((r) => r.sellerKey),
            e.target.checked,
          )
        }
        data-testid="kangmei-pick-all"
      />
    ),
    align: 'center',
    className: 'w-8 px-1.5! @[1280px]:w-9 @[1280px]:px-2!',
    cell: (r) => (
      <input
        type="checkbox"
        className="size-4 accent-[var(--color-pine)]"
        aria-label={`勾选 ${r.name}`}
        checked={picked.has(r.sellerKey)}
        onChange={(e) => togglePick([r.sellerKey], e.target.checked)}
      />
    ),
  };

  const staffNameCol: DataColumn<KangmeiStaffSummaryRow> = {
    key: 'staff',
    header: '员工 / 工号',
    className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
    cell: (r) => (
      <div className="min-w-[84px]">
        <div className="flex items-center gap-1 font-bold text-ink">
          <span>{r.name}</span>
          {!r.active && <Badge>离职</Badge>}
        </div>
        <div className="num text-[12px] text-ink-3">
          {r.sellerNo} · {r.title}
        </div>
      </div>
    ),
  };

  const actionCol: DataColumn<KangmeiStaffSummaryRow> = {
    key: 'actions',
    header: '操作',
    align: 'center',
    sticky: 'right',
    className: 'w-[62px] px-1.5! @[1280px]:w-[72px] @[1280px]:px-2! whitespace-nowrap',
    cell: (r) => (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setDetailStaff(r);
        }}
        className="tap relative inline-flex h-7 items-center gap-0.5 rounded-md border border-line-strong bg-card px-1.5 text-[12px] font-semibold text-pine transition-colors hover:border-pine hover:bg-pine-tint @[1280px]:px-2"
        data-testid={`kangmei-staff-detail-${r.sellerNo}`}
      >
        明细
        <ChevronRight className="size-3.5" aria-hidden />
      </button>
    ),
  };

  const staffColumns: DataColumn<KangmeiStaffSummaryRow>[] = commissionOff
    ? [
        pickCol,
        staffNameCol,
        {
          key: 'orders',
          header: '有效出单',
          numeric: true,
          className: 'px-2! whitespace-nowrap',
          cell: (r) => {
            const cnt = r.orderCount + (includeUnsettled ? r.unsettled.orderCount : 0);
            return <span className="num font-bold text-ink">{cnt} 单</span>;
          },
        },
        {
          key: 'amount',
          header: '出单总额',
          numeric: true,
          className: 'px-2! whitespace-nowrap',
          cell: (r) => <Money cents={r.amount + (includeUnsettled ? r.unsettled.amount : 0)} className="font-bold text-pine" />,
        },
        {
          key: 'avgUnit',
          header: '均单价',
          numeric: true,
          className: 'px-2! whitespace-nowrap',
          cell: (r) => {
            const cnt = r.orderCount + (includeUnsettled ? r.unsettled.orderCount : 0);
            const amt = r.amount + (includeUnsettled ? r.unsettled.amount : 0);
            return cnt > 0 ? <Money cents={Math.round(amt / cnt)} className="text-ink-2" /> : <span className="text-ink-3">—</span>;
          },
        },
        {
          key: 'unsettled',
          header: '在店待结',
          numeric: true,
          className: 'px-2! whitespace-nowrap',
          cell: (r) =>
            r.unsettled.orderCount > 0 ? (
              <span className="num text-lake">
                {r.unsettled.orderCount} 单 · {formatYuan(r.unsettled.amount)}
              </span>
            ) : (
              <span className="text-ink-3">—</span>
            ),
        },
        actionCol,
      ]
    : [
        pickCol,
        staffNameCol,
        {
          key: 'orders',
          header: '有效出单',
          numeric: true,
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) => {
            const cnt = r.orderCount + (includeUnsettled ? r.unsettled.orderCount : 0);
            return (
              <div>
                <div className="num font-bold text-ink">{cnt} 单</div>
                <div className="num text-[12px] text-ink-3">指定项 {r.designatedCount}</div>
              </div>
            );
          },
        },
        {
          key: 'tier',
          header: '出单量阶梯',
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) =>
            r.tierLabel ? (
              <Badge tone={r.tierRateBp >= 200 ? 'pine' : r.tierRateBp >= 100 ? 'yuzu' : r.tierRateBp > 0 ? 'lake' : 'neutral'} className="px-1.5 @[1280px]:px-2">
                {r.tierLabel}
                {r.tierRateBp > 0 ? ` +${formatRateBp(r.tierRateBp)}` : ''}
              </Badge>
            ) : (
              <span className="text-[12px] text-ink-3">—</span>
            ),
        },
        {
          key: 'amount',
          header: '出单总额',
          numeric: true,
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) => <Money cents={r.amount + (includeUnsettled ? r.unsettled.amount : 0)} className="font-semibold text-ink" />,
        },
        {
          key: 'designated',
          header: '指定项额',
          numeric: true,
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) => <Money cents={r.designatedAmount} className="text-ink-2" />,
        },
        {
          key: 'base',
          header: '基础提成',
          numeric: true,
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) => <Money cents={r.baseCommission + (includeUnsettled ? r.unsettled.baseCommission : 0)} />,
        },
        {
          key: 'bonus',
          header: '阶梯加成',
          numeric: true,
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) => {
            const b = r.bonusCommission + (includeUnsettled ? r.unsettled.bonusCommission : 0);
            return <span className={cn('num font-semibold', b > 0 ? 'text-yuzu-deep' : 'text-ink-3')}>{b > 0 ? `+${formatYuan(b)}` : formatYuan(b)}</span>;
          },
        },
        {
          key: 'total',
          header: '应发提成',
          numeric: true,
          className: 'px-1.5! @[1280px]:px-2! whitespace-nowrap',
          cell: (r) => {
            const tot = r.totalCommission + (includeUnsettled ? r.unsettled.totalCommission : 0);
            return (
              <div>
                <Money cents={tot} className="font-bold text-pine" />
                {r.unsettled.orderCount > 0 && !includeUnsettled ? (
                  <div className="num text-[12px] text-lake">待结 +{formatYuan(r.unsettled.totalCommission)}</div>
                ) : r.nextTierGap ? (
                  <div className="text-[12px] text-ink-3">
                    差 {r.nextTierGap.remaining} 单升 {r.nextTierGap.nextLabel}
                  </div>
                ) : null}
              </div>
            );
          },
        },
        actionCol,
      ];

  const itemColumns: DataColumn<KangmeiItemSummaryRow>[] = commissionOff
    ? [
        { key: 'cat', header: '项目分类', className: 'whitespace-nowrap', cell: (r) => <Badge tone="neutral">{r.category}</Badge> },
        { key: 'name', header: '项目名称', cell: (r) => <span className="font-semibold text-ink">{r.itemName}</span> },
        { key: 'cnt', header: '有效出单数', numeric: true, className: 'whitespace-nowrap', cell: (r) => <span className="num font-bold">{r.orderCount} 单</span> },
        { key: 'amt', header: '出单总额', numeric: true, className: 'whitespace-nowrap', cell: (r) => <Money cents={r.amount} className="font-bold text-pine" /> },
        {
          key: 'avg',
          header: '均单价',
          numeric: true,
          className: 'whitespace-nowrap',
          cell: (r) => (r.orderCount > 0 ? <Money cents={Math.round(r.amount / r.orderCount)} className="text-ink-2" /> : <span className="text-ink-3">—</span>),
        },
        {
          key: 'unsettled',
          header: '在店待结单数',
          numeric: true,
          className: 'whitespace-nowrap',
          cell: (r) => (r.unsettledCount > 0 ? <span className="num text-lake">{r.unsettledCount} 单</span> : <span className="text-ink-3">—</span>),
        },
      ]
    : [
        { key: 'cat', header: '项目分类', className: 'whitespace-nowrap', cell: (r) => <Badge tone="neutral">{r.category}</Badge> },
        { key: 'name', header: '项目名称', cell: (r) => <span className="font-semibold text-ink">{r.itemName}</span> },
        { key: 'cnt', header: '有效出单数', numeric: true, className: 'whitespace-nowrap', cell: (r) => <span className="num font-bold">{r.orderCount} 单</span> },
        { key: 'amt', header: '出单总额', numeric: true, className: 'whitespace-nowrap', cell: (r) => <Money cents={r.amount} /> },
        { key: 'comm', header: '提成支出总额', numeric: true, className: 'whitespace-nowrap', cell: (r) => <Money cents={r.totalCommission} className="font-bold text-pine" /> },
        { key: 'rate', header: '综合提成率', numeric: true, className: 'whitespace-nowrap', cell: (r) => <span className="num">{formatRateBp(r.avgRateBp)}</span> },
        {
          key: 'unsettled',
          header: '在店待结预计',
          numeric: true,
          className: 'whitespace-nowrap',
          cell: (r) =>
            r.unsettledCount > 0 ? (
              <span className="num text-lake">
                {r.unsettledCount} 单 · {formatYuan(r.unsettledCommission)}
              </span>
            ) : (
              <span className="text-ink-3">—</span>
            ),
        },
      ];

  const ruleHistory = rulesMeta.data?.history ?? [];
  const hasFilters = Boolean(category || itemId || priceBucket !== 'all' || source || search || simVersionId !== undefined);
  const resetFilters = () => {
    setCategory('');
    setItemId('');
    setPriceBucket('all');
    setSource('');
    setSearch('');
    setSimVersionId(undefined);
  };

  return (
    <div className="@container space-y-4" data-testid="kangmei-sales-board">
      {activePending && (
        <Notice tone="warning" data-testid="kangmei-board-pending">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>结果待确认：</strong>上次提成规则或开关变更（{formatDateTime(activePending.createdAt)}）未收到服务端回包，原操作已保存在本机。请先查回或原样重提。
            </span>
            <Button size="sm" variant="primary" loading={retryPendingMut.isPending} onClick={() => retryPendingMut.mutate(activePending)}>
              查回 / 原样重提
            </Button>
          </div>
        </Notice>
      )}

      {/* 顶部功能操作栏：营业日标识 + 提成开关 / 提成规则配置 / 导出明细 / 导出汇总 */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-ink-3">
          <span className="inline-flex h-7 items-center gap-1.5 rounded-full border border-pine/20 bg-pine-tint px-2.5 font-semibold text-pine">
            营业日 <span className="num">{today}</span>
          </span>
          <span className="num">
            统计区间：{from} 至 {to}
          </span>
          {commissionOff && (
            <Badge tone="yuzu" data-testid="kangmei-commission-off-badge">
              纯统计模式 · 已暂停提成
            </Badge>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {editable && !data?.simulated && rulesMeta.data && (
            <Button
              variant="secondary"
              size="sm"
              icon={liveCommissionEnabled ? <PauseCircle className="size-4 text-yuzu-deep" /> : <PlayCircle className="size-4 text-pine" />}
              disabled={!!activePending || toggleMut.isPending}
              onClick={() => setToggleConfirm(liveCommissionEnabled ? 'disable' : 'enable')}
              className={
                liveCommissionEnabled
                  ? 'border-yuzu/70 bg-yuzu-tint text-yuzu-deep hover:border-yuzu-deep/60 hover:bg-yuzu-soft'
                  : 'border-pine/40 bg-pine-tint text-pine hover:border-pine hover:bg-pine-soft'
              }
              data-testid="kangmei-toggle-commission"
            >
              {liveCommissionEnabled ? '暂时关闭提成' : '重新开启提成'}
            </Button>
          )}
          <Button
            variant="secondary"
            size="sm"
            icon={<Settings2 className="size-4 text-pine" />}
            onClick={() => setSubView('rules')}
            className="border-pine/30 bg-pine-tint text-pine hover:border-pine hover:bg-pine-soft"
            data-testid="kangmei-open-rules"
          >
            提成规则配置{!liveCommissionEnabled ? '（已暂停）' : currentRuleVer?.id ? `（v${currentRuleVer.id} 生效中）` : '（默认规则）'}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            icon={<Download className="size-4" />}
            disabled={badRange || !data}
            onClick={() => setExportState({ open: true, kind: 'lines' })}
            data-testid="kangmei-export-lines"
          >
            导出明细
          </Button>
          <Button
            variant="primary"
            size="sm"
            icon={<Download className="size-4" />}
            disabled={badRange || !data}
            onClick={() => setExportState({ open: true, kind: 'summary' })}
            data-testid="kangmei-export-summary"
          >
            {pickedList.length > 0 ? `导出已勾选 ${pickedList.length} 人汇总` : '导出全部汇总'}
          </Button>
        </div>
      </div>

      {/* 筛选工具栏与生效规则速览 */}
      <Card className="space-y-3 p-3.5 @[700px]:p-4">
        {/* 第 1 行：时段 + 口径 + 视角 + 方案试算对比 */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <div className="max-w-full overflow-x-auto">
              <Segmented
                size="sm"
                ariaLabel="统计时段"
                value={range}
                onChange={(v: RangeKey) => {
                  if (v === 'custom' && range !== 'custom') setCustom({ from, to });
                  setRange(v);
                }}
                options={[...PERFORMANCE_PRESETS.map((x) => ({ value: x.key as RangeKey, label: x.label })), { value: 'custom' as RangeKey, label: '自定义' }]}
              />
            </div>
            <div className="max-w-full overflow-x-auto">
              <Segmented size="sm" ariaLabel="统计口径" value={scope} onChange={setScope} options={KANGMEI_SALES_SCOPES.map((x) => ({ value: x.key, label: x.label }))} />
            </div>
            <Segmented
              size="sm"
              ariaLabel="查看视角"
              value={viewMode}
              onChange={setViewMode}
              options={[
                { value: 'staff', label: '按员工汇总' },
                { value: 'item', label: '按项目维度' },
              ]}
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {ruleHistory.length > 0 ? (
              <Select
                fullWidth={false}
                value={simVersionId === undefined ? '' : String(simVersionId)}
                onChange={(e) => {
                  if (e.target.value === '__rules__') {
                    setSubView('rules');
                    return;
                  }
                  setSimVersionId(e.target.value ? Number(e.target.value) : undefined);
                }}
                className="h-9! w-auto min-w-[152px] max-w-[228px] border-yuzu/75 bg-yuzu-tint text-[12.5px] font-semibold text-yuzu-deep"
                aria-label="切换规则版本试算"
              >
                <option value="">{liveCommissionEnabled ? '方案试算对比（正式）' : '方案试算对比（纯统计中）'}</option>
                {ruleHistory.map((v) => (
                  <option key={v.id} value={String(v.id)}>
                    试算：v{v.id} · {v.rules.commissionEnabled === false ? '仅统计（关提成）' : KANGMEI_RULE_MODE_LABELS[v.rules.mode]}
                  </option>
                ))}
                <option value="__rules__">+ 进入规则页自定义试算…</option>
              </Select>
            ) : (
              <Button
                variant="secondary"
                size="sm"
                icon={<Sparkles className="size-3.5 text-yuzu-deep" />}
                onClick={() => setSubView('rules')}
                className="border-yuzu/75 bg-yuzu-tint text-yuzu-deep hover:border-yuzu-deep/60 hover:bg-yuzu-soft"
              >
                切换方案试算对比
              </Button>
            )}
            <Button variant="secondary" size="sm" icon={<RefreshCw className={cn('size-3.5', q.isFetching && 'animate-spin')} />} disabled={badRange || q.isFetching} onClick={() => void q.refetch()}>
              刷新
            </Button>
          </div>
        </div>

        {range === 'custom' && (
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-ink-2">
            <span className="text-[12.5px] font-semibold text-ink-3">自定义营业日：</span>
            <Input type="date" fullWidth={false} value={custom.from} max={today} onChange={(e) => setCustom({ ...custom, from: e.target.value })} className="h-9! w-[150px]" aria-label="开始日期" />
            <span className="text-ink-3">至</span>
            <Input type="date" fullWidth={false} value={custom.to} max={today} onChange={(e) => setCustom({ ...custom, to: e.target.value })} className="h-9! w-[150px]" aria-label="结束日期" />
          </div>
        )}

        {/* 第 2 行：分类 / 指定项目 / 单价 / 来源 + 搜索与重置 */}
        <div className="grid grid-cols-1 gap-2 @[520px]:grid-cols-2 @[880px]:grid-cols-[minmax(116px,0.95fr)_minmax(140px,1.15fr)_minmax(122px,1fr)_minmax(132px,1.1fr)_minmax(230px,1.9fr)]">
          <Select value={category} onChange={(e) => setCategory(e.target.value)} className="h-9! text-[13px]" aria-label="按项目分类筛选">
            <option value="">项目分类：全部</option>
            {(rulesMeta.data?.categories ?? []).map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </Select>
          <Select value={itemId} onChange={(e) => setItemId(e.target.value)} className="h-9! text-[13px]" aria-label="按指定项目筛选">
            <option value="">指定项目：全部</option>
            {(rulesMeta.data?.items ?? []).map((it) => (
              <option key={it.id} value={String(it.id)}>
                {it.name}
              </option>
            ))}
          </Select>
          <Select value={priceBucket} onChange={(e) => setPriceBucket(e.target.value as PriceBucket)} className="h-9! text-[13px]" aria-label="按项目单价区间筛选">
            <option value="all">项目单价：不限</option>
            <option value="lt500">¥500 以下</option>
            <option value="500_999">¥500 – ¥999</option>
            <option value="1000_1999">¥1,000 – ¥1,999</option>
            <option value="ge2000">¥2,000 及以上</option>
          </Select>
          <Select value={source} onChange={(e) => setSource(e.target.value as KangmeiLineSource | '')} className="h-9! text-[13px]" aria-label="按单据来源筛选">
            <option value="">单据来源：全部</option>
            {KANGMEI_LINE_SOURCES.map((s) => (
              <option key={s} value={s}>
                {KANGMEI_LINE_SOURCE_LABELS[s]}
              </option>
            ))}
          </Select>
          <div className="flex min-w-0 items-center gap-2 @[520px]:col-span-2 @[880px]:col-span-1">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜康美部员工姓名、工号或拼音首字母…"
                aria-label="搜索康美部员工"
                className="h-9! pl-9 text-[13px]"
                maxLength={20}
              />
            </div>
            <Button variant="secondary" size="sm" disabled={!hasFilters} onClick={resetFilters} icon={<RotateCcw className="size-3.5" />} className="h-9!">
              重置
            </Button>
          </div>
        </div>

        {/* 第 3 行：当前生效规则 / 纯统计模式提示条 */}
        {activeRules && (
          <div
            className={cn(
              'flex flex-wrap items-center justify-between gap-x-4 gap-y-1 rounded-lg border px-3.5 py-2 text-[12.5px]',
              commissionOff || data?.simulated ? 'border-yuzu/65 bg-yuzu-tint text-yuzu-deep' : 'border-pine-soft bg-pine-tint text-pine',
            )}
            data-testid="kangmei-rule-banner"
          >
            {commissionOff ? (
              <>
                <div className="flex min-w-0 items-center gap-1.5">
                  <PauseCircle className="size-4 shrink-0" aria-hidden />
                  <span>
                    <b>当前已暂停提成计算（纯统计模式）：</b>
                    仅统计康美部有效出单项目数与出单总额，不计算也不展示提成；原有提成方案已完整保留，待公司确定方案后随时可重新开启。
                  </span>
                </div>
                <span className="shrink-0 font-semibold">范围：仅康美部 · 金额口径：{activeRules.baseKind === 'list' ? '挂账原价' : '折后实收'} · 按项目数计</span>
              </>
            ) : (
              <>
                <div className="flex min-w-0 items-center gap-1.5">
                  {data?.simulated && <Sparkles className="size-4 shrink-0" aria-hidden />}
                  <span>
                    <b>
                      {data?.simulated ? '方案试算预览（非正式发薪口径）' : `当前生效规则${data?.ruleVersionId ? ` v${data.ruleVersionId}` : '（默认）'}`}（{KANGMEI_RULE_MODE_LABELS[activeRules.mode]}
                      ）：
                    </b>
                    指定项目 {activeRules.itemRules.length} 项 / 分类 {activeRules.categoryRules.length} 类 · 价格档 {activeRules.priceTiers.length} 阶 · 出单量阶梯
                    {activeRules.volumeCalc === 'progressive' ? '分段算' : '达标全提'}
                  </span>
                </div>
                <span className="shrink-0 font-semibold">范围：仅康美部 · 基数：{activeRules.baseKind === 'list' ? '挂账原价' : '折后实收'} · 按项目数计（不按钟）</span>
              </>
            )}
          </div>
        )}
        {badRange && <p className="text-[12.5px] font-semibold text-clay">起止日期不对（开始不能晚于结束，结束不能晚于今天）</p>}
      </Card>

      {badRange ? null : q.isPending ? (
        <Skeleton className="h-80" />
      ) : q.isError || !data || !displayTotals ? (
        <LoadFailed title="康美出单统计没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />
      ) : (
        <>
          {/* 4 张 KPI 卡片（开启提成看绩效+提成；关闭提成看纯出单与在店待结） */}
          <div className="grid grid-cols-1 gap-3 @[540px]:grid-cols-2 @[920px]:grid-cols-4" data-testid="kangmei-kpi-grid">
            <Card className="min-w-0 border-l-4 border-l-pine px-4 py-3.5">
              <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-ink-3">
                <span className="truncate">有效出单项目数</span>
                <Badge tone="pine">{includeUnsettled ? '含在店待结' : '正式口径'}</Badge>
              </div>
              <FitText max={24} min={17} className="num mt-2 leading-tight font-bold text-ink">
                {displayTotals.orderCount}
                <span className="ml-1 text-[13px] font-medium text-ink-3">单（按项目计）</span>
              </FitText>
              <p className="mt-1.5 text-[12px] text-ink-3">
                反结账冲回 -{displayTotals.voidCount} 单 · 在店待结 {displayTotals.unsettledOrderCount} 单
              </p>
            </Card>

            <Card className="min-w-0 border-l-4 border-l-lake px-4 py-3.5">
              <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-ink-3">
                <span className="truncate">出单项目总额</span>
                <Badge tone="lake">{activeRules?.baseKind === 'net' ? '实收口径' : '原价口径'}</Badge>
              </div>
              <FitText max={24} min={17} className="mt-2 leading-tight font-bold text-ink">
                <Money cents={displayTotals.amount} />
              </FitText>
              <p className="num mt-1.5 text-[12px] text-ink-3">
                <span className="whitespace-nowrap">均单价 {formatYuan(displayTotals.avgUnit)}</span> · <span className="whitespace-nowrap">高价占比 {formatRateBp(displayTotals.highPriceBp)}</span>
              </p>
            </Card>

            {commissionOff ? (
              <>
                <Card className="min-w-0 border-l-4 border-l-moss px-4 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-ink-3">
                    <span className="truncate">在店待结出单</span>
                    <Badge tone="lake">实时在店</Badge>
                  </div>
                  <FitText max={24} min={17} className="num mt-2 leading-tight font-bold text-lake">
                    {displayTotals.unsettledOrderCount}
                    <span className="ml-1 text-[13px] font-medium text-ink-3">单</span>
                  </FitText>
                  <p className="num mt-1.5 text-[12px] text-ink-3">待结项目总额 {formatYuan(displayTotals.unsettledAmount)}</p>
                </Card>

                <Card className="min-w-0 border-l-4 border-l-yuzu px-4 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-ink-3">
                    <span className="truncate">提成计算状态</span>
                    <Badge tone="yuzu">已手动关闭</Badge>
                  </div>
                  <FitText max={24} min={17} className="mt-2 leading-tight font-bold text-yuzu-deep">
                    仅统计出单
                  </FitText>
                  <p className="mt-1.5 text-[12px] text-ink-3">
                    在职 {displayTotals.activeStaffCount} 人 · <b className="text-pine">{displayTotals.activeSellerCount} 人</b>有出单
                  </p>
                </Card>
              </>
            ) : (
              <>
                <Card className="min-w-0 border-l-4 border-l-yuzu px-4 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-ink-3">
                    <span className="truncate">应发提成合计</span>
                    <Badge tone="yuzu">{data.simulated ? '试算' : data.ruleVersionId ? `v${data.ruleVersionId} 规则` : '默认规则'}</Badge>
                  </div>
                  <FitText max={24} min={17} className="mt-2 leading-tight font-bold text-pine">
                    <Money cents={displayTotals.totalCommission} />
                  </FitText>
                  <p className="num mt-1.5 text-[12px] text-ink-3">
                    <span className="whitespace-nowrap">基础 {formatYuan(displayTotals.baseCommission)}</span> ·{' '}
                    <span className="whitespace-nowrap">
                      加成 <b className="text-yuzu-deep">+{formatYuan(displayTotals.bonusCommission)}</b>
                    </span>
                  </p>
                </Card>

                <Card className="min-w-0 border-l-4 border-l-ember px-4 py-3.5">
                  <div className="flex items-center justify-between gap-2 text-[12.5px] font-semibold text-ink-3">
                    <span className="truncate">综合提成率 · 阶梯达标</span>
                    <Badge tone="ember">仅康美部</Badge>
                  </div>
                  <FitText max={24} min={17} className="num mt-2 leading-tight font-bold text-ink">
                    {formatRateBp(displayTotals.avgRateBp)}
                  </FitText>
                  <p className="mt-1.5 text-[12px] text-ink-3">
                    在职 {displayTotals.activeStaffCount} 人 · <b className="text-pine">{displayTotals.tieredStaffCount} 人</b>达标 · 最高 {formatRateBp(displayTotals.maxEffectiveRateBp)}
                  </p>
                </Card>
              </>
            )}
          </div>

          {/* 主表格 + 右侧分类占比与规则速览 */}
          <div className="grid grid-cols-1 gap-3 @[1280px]:gap-4 @[1140px]:grid-cols-[minmax(0,1fr)_252px] @[1280px]:grid-cols-[minmax(0,1fr)_292px]">
            <Card className="min-w-0 p-3 @[1280px]:p-4">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                  <SectionTitle>{viewMode === 'staff' ? (commissionOff ? '康美部员工出单统计明细表' : '康美部员工出单绩效明细表') : '康美项目维度出单统计'}</SectionTitle>
                  <span className="text-[12px] text-ink-3">
                    {viewMode === 'staff'
                      ? `共 ${staffRows.length} 位员工${pickedList.length > 0 ? `（已勾选 ${pickedList.length} 位）` : ''} · 点击员工行或「明细」查看逐单记录`
                      : `共 ${itemRows.length} 项康美项目`}
                  </span>
                </div>
                {viewMode === 'staff' && (
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span className="text-[12px] text-ink-3">排序：</span>
                    <Segmented
                      size="sm"
                      ariaLabel="排序方式"
                      value={effectiveSort}
                      onChange={setSortBy}
                      options={
                        commissionOff
                          ? [
                              { value: 'amount', label: '按总额' },
                              { value: 'orders', label: '按出单数' },
                            ]
                          : [
                              { value: 'commission', label: '按提成' },
                              { value: 'orders', label: '按出单数' },
                              { value: 'amount', label: '按总额' },
                            ]
                      }
                    />
                  </div>
                )}
              </div>

              {viewMode === 'staff' ? (
                staffRows.length === 0 ? (
                  <EmptyState art="search" title="暂无符合条件的康美部员工" description="请核对康美部员工岗位或调整筛选条件。" />
                ) : (
                  <DataTable
                    columns={staffColumns}
                    rows={staffRows}
                    rowKey={(r) => r.sellerKey}
                    onRowClick={(r) => setDetailStaff(r)}
                    rowLabel={(r) => `查看 ${r.name} 的出单明细`}
                    rowClassName={(r) => (picked.has(r.sellerKey) ? 'bg-pine-soft/35' : undefined)}
                    tableClassName={commissionOff ? 'min-w-[600px]' : 'min-w-[780px]'}
                    testId="kangmei-staff-table"
                    footer={
                      commissionOff ? (
                        <tr className="bg-paper-2/60 text-[12.5px] font-bold text-ink">
                          <td className="px-1.5! py-2.5 text-center text-ink-2 @[1280px]:px-2!">Σ</td>
                          <td className="px-1.5! py-2.5 whitespace-nowrap @[1280px]:px-2!">合计（{staffRows.length} 人）</td>
                          <td className="num px-2! py-2.5 text-right whitespace-nowrap">{staffFooter.orderCount} 单</td>
                          <td className="num px-2! py-2.5 text-right whitespace-nowrap text-pine">
                            <Money cents={staffFooter.amount} />
                          </td>
                          <td className="num px-2! py-2.5 text-right whitespace-nowrap text-ink-2">{staffFooter.orderCount > 0 ? <Money cents={staffFooter.avgUnit} /> : '—'}</td>
                          <td className="num px-2! py-2.5 text-right whitespace-nowrap text-lake">
                            {staffFooter.unsettledOrderCount > 0 ? `${staffFooter.unsettledOrderCount} 单 · ${formatYuan(staffFooter.unsettledAmount)}` : '—'}
                          </td>
                          <td className="sticky right-0 z-[1] bg-paper-2 px-1.5! py-2.5 shadow-[inset_1px_0_0_var(--color-line-strong),-6px_0_8px_-6px_rgb(0_0_0/0.22)] @[1280px]:px-2!" />
                        </tr>
                      ) : (
                        <tr className="bg-paper-2/60 text-[12.5px] font-bold text-ink">
                          <td className="px-1.5! py-2.5 text-center text-ink-2 @[1280px]:px-2!">Σ</td>
                          <td className="px-1.5! py-2.5 whitespace-nowrap @[1280px]:px-2!">合计（{staffRows.length} 人）</td>
                          <td className="num px-1.5! py-2.5 text-right whitespace-nowrap @[1280px]:px-2!">{staffFooter.orderCount} 单</td>
                          <td className="num px-1.5! py-2.5 whitespace-nowrap text-[12px] font-semibold text-ink-3 @[1280px]:px-2!">均率 {formatRateBp(staffFooter.avgRateBp)}</td>
                          <td className="num px-1.5! py-2.5 text-right whitespace-nowrap @[1280px]:px-2!">
                            <Money cents={staffFooter.amount} />
                          </td>
                          <td className="num px-1.5! py-2.5 text-right whitespace-nowrap text-ink-2 @[1280px]:px-2!">
                            <Money cents={staffFooter.designatedAmount} />
                          </td>
                          <td className="num px-1.5! py-2.5 text-right whitespace-nowrap @[1280px]:px-2!">
                            <Money cents={staffFooter.baseCommission} />
                          </td>
                          <td className={cn('num px-1.5! py-2.5 text-right whitespace-nowrap @[1280px]:px-2!', staffFooter.bonusCommission > 0 ? 'text-yuzu-deep' : 'text-ink-3')}>
                            {staffFooter.bonusCommission > 0 ? `+${formatYuan(staffFooter.bonusCommission)}` : formatYuan(staffFooter.bonusCommission)}
                          </td>
                          <td className="num px-1.5! py-2.5 text-right whitespace-nowrap text-pine @[1280px]:px-2!">
                            <Money cents={staffFooter.totalCommission} />
                          </td>
                          <td className="sticky right-0 z-[1] bg-paper-2 px-1.5! py-2.5 shadow-[inset_1px_0_0_var(--color-line-strong),-6px_0_8px_-6px_rgb(0_0_0/0.22)] @[1280px]:px-2!" />
                        </tr>
                      )
                    }
                  />
                )
              ) : (
                <DataTable
                  columns={itemColumns}
                  rows={itemRows}
                  rowKey={(r, idx) => `${r.itemId ?? r.itemName}-${idx}`}
                  empty="该时段暂无康美项目出单记录"
                  tableClassName={commissionOff ? 'min-w-[540px]' : 'min-w-[640px]'}
                  testId="kangmei-item-table"
                />
              )}
            </Card>

            {/* 右侧结构卡片 */}
            <div className="grid min-w-0 grid-cols-1 gap-3 @[1280px]:gap-4 @[640px]:grid-cols-2 @[1140px]:grid-cols-1 @[1140px]:content-start">
              <Card className="min-w-0 p-3.5 @[1280px]:p-4">
                <SectionTitle aside={<span className="text-[12px] text-ink-3">按出单额</span>}>项目分类出单占比</SectionTitle>
                {data.categories.length === 0 ? (
                  <p className="mt-3 text-[12.5px] text-ink-3">当前时段暂无已结账出单。</p>
                ) : (
                  <div className="mt-3 space-y-2.5">
                    {data.categories.slice(0, 6).map((c, idx) => (
                      <div key={c.category}>
                        <div className="mb-1 flex items-center justify-between gap-2 text-[12px] @[1280px]:text-[12.5px]">
                          <span className="min-w-0 truncate font-semibold text-ink" title={c.category}>
                            {c.category}
                          </span>
                          <span className="num shrink-0 text-ink-2">
                            <b>{formatRateBp(c.shareBp)}</b> · {formatYuan(c.amount)}
                          </span>
                        </div>
                        <div className="h-2 overflow-hidden rounded-full bg-paper-2">
                          <div className={cn('h-full rounded-full', BAR_COLORS[idx % BAR_COLORS.length])} style={{ width: `${Math.max(4, Math.min(100, Math.round(c.shareBp / 100)))}%` }} />
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </Card>

              <Card className="min-w-0 p-3.5 @[1280px]:p-4">
                {commissionOff ? (
                  <>
                    <SectionTitle aside={<Badge tone="yuzu">暂不计提成</Badge>}>统计口径与状态</SectionTitle>
                    <div className="mt-3 space-y-2 text-[12.5px]">
                      <div className="rounded-lg border border-line bg-paper px-3 py-2">
                        <div className="font-bold text-ink">纯统计模式（已暂停提成）</div>
                        <div className="mt-0.5 text-[12px] text-ink-3">仅汇总有效出单项目数、总额与分类构成，不展示提成金额。</div>
                      </div>
                      <div className="rounded-lg border border-line bg-paper px-3 py-2">
                        <div className="font-bold text-ink">金额与单数口径</div>
                        <div className="mt-0.5 text-[12px] text-ink-3">{activeRules?.baseKind === 'net' ? '折后实收' : '挂账原价'} · 按项目数计（不按钟）· 反结账自动冲减</div>
                      </div>
                      {editable && !data.simulated && (
                        <Button variant="secondary" size="sm" className="w-full" onClick={() => setSubView('rules')}>
                          前往配置并开启提成方案 →
                        </Button>
                      )}
                    </div>
                  </>
                ) : (
                  <>
                    <SectionTitle aside={<Badge tone="pine">四场景全兼容</Badge>}>已命中规则结构</SectionTitle>
                    <div className="mt-3 space-y-2 text-[12.5px]">
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-paper px-3 py-2">
                        <div className="min-w-0">
                          <div className="font-bold text-ink">指定高提项目</div>
                          <div className="text-[12px] text-ink-3">{displayTotals.designatedCount} 单命中</div>
                        </div>
                        <Money cents={displayTotals.designatedAmount} className="shrink-0 font-bold text-pine" />
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-paper px-3 py-2">
                        <div className="min-w-0">
                          <div className="font-bold text-ink">项目价格分档</div>
                          <div className="text-[12px] text-ink-3">{displayTotals.priceTierCount} 单命中</div>
                        </div>
                        <Money cents={displayTotals.priceTierAmount} className="shrink-0 font-bold text-lake" />
                      </div>
                      <div className="flex items-center justify-between gap-2 rounded-lg border border-line bg-paper px-3 py-2">
                        <div className="min-w-0">
                          <div className="font-bold text-ink">出单量阶梯加成</div>
                          <div className="text-[12px] text-ink-3">
                            {activeRules?.volumeCalc === 'progressive' ? '分段算' : '达标全提'} · {displayTotals.tieredStaffCount} 人达标
                          </div>
                        </div>
                        <span className="num shrink-0 font-bold text-yuzu-deep">+{formatYuan(displayTotals.bonusCommission)}</span>
                      </div>
                    </div>
                  </>
                )}
                <div className="mt-3 rounded-lg border border-yuzu/50 bg-yuzu-tint p-2.5 text-[12px] leading-relaxed text-yuzu-deep">
                  <b>权限与留痕：</b>本板块由独立岗位权限管控，默认仅部门负责人及以上可见；与技师「提成人 / 扩钟人」完全独立核算，导出自动记审计。
                </div>
              </Card>
            </div>
          </div>
        </>
      )}

      {/* 一键暂停 / 恢复提成计算确认弹窗 */}
      <Dialog
        open={toggleConfirm !== null}
        onClose={() => !toggleMut.isPending && setToggleConfirm(null)}
        title={toggleConfirm === 'disable' ? '暂时关闭康美提成计算？' : '重新开启康美提成计算？'}
        description={toggleConfirm === 'disable' ? '关闭后将切换为「纯统计模式」，仅统计出单数量与金额。' : '开启后将按已保存的提成方案恢复计算并展示提成。'}
        width="max-w-md"
        footer={
          <>
            <Button variant="secondary" disabled={toggleMut.isPending} onClick={() => setToggleConfirm(null)}>
              取消
            </Button>
            {toggleConfirm === 'enable' && (
              <Button
                variant="secondary"
                disabled={toggleMut.isPending}
                onClick={() => {
                  setToggleConfirm(null);
                  setSubView('rules');
                }}
              >
                先去调整方案
              </Button>
            )}
            <Button variant="primary" loading={toggleMut.isPending} onClick={() => toggleMut.mutate(toggleConfirm === 'enable')} data-testid="kangmei-toggle-commission-confirm">
              {toggleConfirm === 'disable' ? '确认暂停算提成' : '确认开启提成'}
            </Button>
          </>
        }
      >
        <div className="space-y-2.5 text-[13px] leading-relaxed text-ink-2">
          {toggleConfirm === 'disable' ? (
            <>
              <p>切换为纯统计模式后：</p>
              <ul className="list-disc space-y-1 pl-5 text-[12.5px]">
                <li>主看板、个人明细与 CSV 导出将仅统计有效出单项目数、出单金额与分类占比，不计算也不展示提成；</li>
                <li>已配置好的指定项目、价格区间与出单量阶梯规则会完整保留，不会被清空；</li>
                <li>待公司确定提成方案后，随时可在此一键重新开启，也可继续使用「规则配置」先行试算测成本。</li>
              </ul>
            </>
          ) : (
            <>
              <p>
                将按已保存的规则方案（<b>{KANGMEI_RULE_MODE_LABELS[(currentRuleVer?.rules ?? DEFAULT_KANGMEI_RULES).mode]}</b>）重新开启提成计算并发布新版本。
              </p>
              <p className="text-[12.5px] text-ink-3">若方案比例尚未最终敲定，可先点「先去调整方案」在规则配置页试算后再一并发布开启。</p>
            </>
          )}
        </div>
      </Dialog>

      <KangmeiStaffDetailSheet staff={detailStaff} filters={filters} commissionEnabled={commissionEnabled} onClose={() => setDetailStaff(null)} />
      <KangmeiExportDialog
        open={exportState.open}
        defaultKind={exportState.kind}
        filters={filters}
        pickedKeys={pickedList}
        totalStaffCount={staffRows.length}
        commissionEnabled={commissionEnabled}
        onClose={() => setExportState((s) => ({ ...s, open: false }))}
      />
    </div>
  );
}
