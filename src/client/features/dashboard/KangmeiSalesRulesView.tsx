// 康美部员工出单提成规则配置与在线试算视图（店主 2026-12-19 确认方案）：
//   · 支持手动总开关（开启提成计算 / 暂时关闭提成仅统计出单），关闭时保留全部规则配置随时恢复；
//   · 支持四种计算场景（按指定项目 / 按项目价格 / 按出单量阶梯 / 组合规则），默认挂账原价、分段算（超额累进）、按项目数计；
//   · 右侧内置单笔实时试算拆解 + 基于当前时段真实出单的预算回测对比（POST /api/kangmei/sales/simulate）；
//   · 权限：仅店主 / kangmeiSales.config / settings.manage 可保存发布新版本，部门负责人（kangmei.lead）只读查看与试算。

import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, PauseCircle, Plus, Sparkles, Trash2 } from 'lucide-react';
import {
  DEFAULT_KANGMEI_RULES,
  evaluateSingleOrder,
  formatRateBp,
  KANGMEI_RULE_MODE_LABELS,
  validateKangmeiRules,
  type KangmeiBaseKind,
  type KangmeiCategoryRule,
  type KangmeiCommissionRules,
  type KangmeiCommissionSettings,
  type KangmeiItemRule,
  type KangmeiPriceTier,
  type KangmeiRoomAddMode,
  type KangmeiRuleMode,
  type KangmeiSalesSummary,
  type KangmeiVolumeCalc,
  type KangmeiVolumeCombine,
  type KangmeiVolumePeriod,
  type KangmeiVolumeTier,
} from '@shared/kangmei-sales';
import { formatYuan } from '@shared/money';
import { api, errorMessage, UncertainError } from '../../lib/api';
import type { LocalOp } from '../../lib/localOps';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle, Segmented, Select, Skeleton } from '../../components/ui';
import { KANGMEI_RULES_URL, kangmeiRuleOps, recoverOrRetryKangmeiRuleOp } from './kangmeiRuleOps';

const MODE_CARDS: { key: KangmeiRuleMode; title: string; desc: string }[] = [
  { key: 'item', title: '按指定项目', desc: '圈定爆品或指定分类独立设比例，其余走默认比例' },
  { key: 'price', title: '按项目价格', desc: '按单品价格区间自动匹配提成率，鼓励高客单升单' },
  { key: 'volume', title: '按出单量阶梯', desc: '按日/月累计出单项目数划分阶梯（不按钟数），冲量提档' },
  { key: 'combined', title: '组合规则（推荐）', desc: '指定项目 ＞ 价格区间定基础率，叠加出单量阶梯加成' },
];

const pctToBp = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(10_000, Math.round(n * 100))) : 0;
};
const bpToInput = (bp: number) => (bp / 100).toFixed(2).replace(/\.?0+$/, '');
const yuanToCents = (v: string) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) : 0;
};
const centsToInput = (c: number) => (c / 100).toFixed(2).replace(/\.?0+$/, '');

type TargetRow =
  | { kind: 'item'; idx: number; itemId: number; name: string; sub: string; refPrice: string; rateBp: number; countForVolume: boolean }
  | { kind: 'category'; idx: number; category: string; name: string; sub: string; refPrice: string; rateBp: number; countForVolume: boolean };

export function KangmeiSalesRulesView({ from, to, baselineSummary, onBack }: { from: string; to: string; baselineSummary?: KangmeiSalesSummary; onBack: () => void }) {
  const can = useCan();
  const session = useSession();
  const editable = can('kangmeiSales.config') || can('settings.manage');
  const qc = useQueryClient();
  const toast = useToast();
  const allPendingOps = kangmeiRuleOps.useOps();
  const myPendingOps = useMemo(() => allPendingOps.filter((op) => op.staffId === session.staff.id), [allPendingOps, session.staff.id]);
  const activePending = myPendingOps[0] ?? null;

  const q = useQuery({
    queryKey: ['admin', 'kangmei-commission-rules'],
    queryFn: () => api.get<KangmeiCommissionSettings>(KANGMEI_RULES_URL),
  });

  const [draft, setDraft] = useState<KangmeiCommissionRules | null>(null);
  const [note, setNote] = useState('');
  const [addKind, setAddKind] = useState<'item' | 'category'>('item');
  const [addItemId, setAddItemId] = useState('');
  const [addCategory, setAddCategory] = useState('');
  const [addRate, setAddRate] = useState('8');

  // 单笔实时试算输入
  const [simItemId, setSimItemId] = useState<string>('');
  const [simPriceYuan, setSimPriceYuan] = useState<string>('2000');
  const [simRank, setSimRank] = useState<string>('62');

  const settings = q.data;
  const rules = draft ?? settings?.current.rules ?? DEFAULT_KANGMEI_RULES;
  const commissionEnabled = rules.commissionEnabled !== false;
  const dirty = !!draft && !!settings && JSON.stringify(draft) !== JSON.stringify(settings.current.rules);
  const problem = validateKangmeiRules(rules);

  const patch = (next: Partial<KangmeiCommissionRules>) => setDraft({ ...rules, ...next });

  const applySaved = (saved: KangmeiCommissionSettings, title: string) => {
    qc.setQueryData(['admin', 'kangmei-commission-rules'], saved);
    void qc.invalidateQueries({ queryKey: ['kangmei-sales'] });
    setDraft(null);
    setNote('');
    toast({
      tone: 'success',
      title,
      body:
        saved.current.rules.commissionEnabled === false
          ? `版本 v${saved.current.id ?? ''} 已生效：当前仅统计出单数量与金额，暂不计算提成。`
          : `新版本 v${saved.current.id ?? ''} 已生效，历史已结账单不受影响。`,
    });
  };

  const saveMut = useMutation({
    mutationFn: async () => {
      const key = uuid();
      const expectedVersionId = settings?.current.id ?? null;
      return kangmeiRuleOps.send<KangmeiCommissionSettings>({
        key,
        method: 'PUT',
        url: KANGMEI_RULES_URL,
        body: { clientKey: key, expectedVersionId, rules, note },
        summary: rules.commissionEnabled ? `发布康美提成规则（${KANGMEI_RULE_MODE_LABELS[rules.mode]}）` : '暂时关闭康美提成计算（仅统计出单）',
        staffId: session.staff.id,
      });
    },
    onSuccess: (saved) => applySaved(saved, saved.current.rules.commissionEnabled ? '康美出单提成规则已发布' : '已发布：暂不计算提成（纯统计模式）'),
    onError: (e) => {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '结果待确认', body: '网络超时或回包中断，原提交已保存在本机。请点击页面上方「查回 / 原样重提」核对是否已生效，勿重复新建。' });
      } else {
        void qc.invalidateQueries({ queryKey: ['admin', 'kangmei-commission-rules'] });
        toast({ tone: 'error', title: '保存规则失败', body: errorMessage(e) });
      }
    },
  });

  const retryPendingMut = useMutation({
    mutationFn: (op: LocalOp) => recoverOrRetryKangmeiRuleOp(op),
    onSuccess: ({ latest, recovered, versionId }) => {
      applySaved(latest, recovered ? `已查回确认：上次提交（v${versionId ?? ''}）已生效` : '原样重提成功，新规则已发布');
    },
    onError: (e) => {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '仍未收到服务端响应', body: '网络仍不稳定，原提交继续保留在本机，请稍后再点「查回 / 原样重提」。' });
      } else {
        void qc.invalidateQueries({ queryKey: ['admin', 'kangmei-commission-rules'] });
        toast({ tone: 'error', title: '原样重提被拒绝', body: errorMessage(e) });
      }
    },
  });

  const simMut = useMutation({
    mutationFn: () => api.post<KangmeiSalesSummary>('/api/kangmei/sales/simulate', { from, to, rules }),
    onError: (e) => toast({ tone: 'error', title: '历史回测失败', body: errorMessage(e) }),
  });

  const itemById = useMemo(() => new Map((settings?.items ?? []).map((i) => [i.id, i])), [settings]);

  const targetRows: TargetRow[] = useMemo(() => {
    const itemsPart: TargetRow[] = rules.itemRules.map((r, idx) => {
      const it = itemById.get(r.itemId);
      const refPrice = it ? (it.professionalCents && it.premiumCents ? `${formatYuan(it.professionalCents)} / ${formatYuan(it.premiumCents)}` : formatYuan(it.priceCents)) : '—';
      return { kind: 'item', idx, itemId: r.itemId, name: it?.name ?? `项目 #${r.itemId}`, sub: it?.category ?? '', refPrice, rateBp: r.rateBp, countForVolume: r.countForVolume };
    });
    const catPart: TargetRow[] = rules.categoryRules.map((c, idx) => ({
      kind: 'category',
      idx,
      category: c.category,
      name: `${c.category}（整类项目）`,
      sub: '未单独指定时适用',
      refPrice: '按项目单价',
      rateBp: c.rateBp,
      countForVolume: c.countForVolume,
    }));
    return [...itemsPart, ...catPart];
  }, [rules.itemRules, rules.categoryRules, itemById]);

  const simPickedItem = simItemId ? itemById.get(Number(simItemId)) : settings?.items[0];
  const simResult = useMemo(() => {
    const cents = yuanToCents(simPriceYuan);
    const rankNum = Math.max(1, Number(simRank) || 1);
    return evaluateSingleOrder(rules, {
      itemId: simPickedItem?.id ?? null,
      itemName: simPickedItem?.name ?? '试算项目',
      category: simPickedItem?.category ?? '',
      unitPrice: cents,
      listAmount: cents,
      netAmount: cents,
      volumeRank: rankNum,
      versionLabel: '试算',
    });
  }, [rules, simPickedItem, simPriceYuan, simRank]);

  const addTarget = () => {
    const bp = pctToBp(addRate);
    if (addKind === 'item') {
      const id = Number(addItemId);
      if (!id) return;
      if (rules.itemRules.some((x) => x.itemId === id)) return;
      const next: KangmeiItemRule[] = [...rules.itemRules, { itemId: id, rateBp: bp, countForVolume: true }];
      patch({ itemRules: next });
      setAddItemId('');
    } else {
      const cat = addCategory.trim();
      if (!cat) return;
      if (rules.categoryRules.some((x) => x.category === cat)) return;
      const next: KangmeiCategoryRule[] = [...rules.categoryRules, { category: cat, rateBp: bp, countForVolume: true }];
      patch({ categoryRules: next });
      setAddCategory('');
    }
  };

  const targetColumns: DataColumn<TargetRow>[] = [
    {
      key: 'kind',
      header: '匹配维度',
      className: 'whitespace-nowrap',
      cell: (r) => <Badge tone={r.kind === 'item' ? 'pine' : 'lake'}>{r.kind === 'item' ? '指定项目' : '项目分类'}</Badge>,
    },
    {
      key: 'name',
      header: '项目 / 分类名称',
      cell: (r) => (
        <div className="min-w-[140px]">
          <span className="font-semibold text-ink">{r.name}</span>
          {r.sub && <span className="ml-1.5 text-[12px] text-ink-3">({r.sub})</span>}
        </div>
      ),
    },
    { key: 'ref', header: '参考价', numeric: true, className: 'whitespace-nowrap', cell: (r) => <span className="num text-[12.5px] text-ink-2">{r.refPrice}</span> },
    {
      key: 'rate',
      header: '提成比例 (%)',
      numeric: true,
      className: 'whitespace-nowrap',
      cell: (r) => (
        <Input
          type="number"
          step="0.1"
          min="0"
          max="100"
          fullWidth={false}
          disabled={!editable}
          value={bpToInput(r.rateBp)}
          onChange={(e) => {
            const bp = pctToBp(e.target.value);
            if (r.kind === 'item') {
              const next = rules.itemRules.map((x, i) => (i === r.idx ? { ...x, rateBp: bp } : x));
              patch({ itemRules: next });
            } else {
              const next = rules.categoryRules.map((x, i) => (i === r.idx ? { ...x, rateBp: bp } : x));
              patch({ categoryRules: next });
            }
          }}
          className="ml-auto h-8! w-22 px-2.5 text-right font-bold text-pine"
          aria-label={`${r.name}提成比例`}
        />
      ),
    },
    {
      key: 'vol',
      header: '参与冲量',
      align: 'center',
      className: 'whitespace-nowrap',
      cell: (r) => (
        <input
          type="checkbox"
          className="size-4 accent-[var(--color-pine)]"
          disabled={!editable}
          checked={r.countForVolume}
          onChange={(e) => {
            if (r.kind === 'item') {
              patch({ itemRules: rules.itemRules.map((x, i) => (i === r.idx ? { ...x, countForVolume: e.target.checked } : x)) });
            } else {
              patch({ categoryRules: rules.categoryRules.map((x, i) => (i === r.idx ? { ...x, countForVolume: e.target.checked } : x)) });
            }
          }}
          aria-label={`${r.name}计入出单量阶梯`}
        />
      ),
    },
    ...(editable
      ? [
          {
            key: 'del',
            header: '操作',
            align: 'center' as const,
            className: 'whitespace-nowrap',
            cell: (r: TargetRow) => (
              <Button
                variant="ghost"
                size="sm"
                icon={<Trash2 className="size-4 text-clay" />}
                onClick={() => {
                  if (r.kind === 'item') patch({ itemRules: rules.itemRules.filter((_, i) => i !== r.idx) });
                  else patch({ categoryRules: rules.categoryRules.filter((_, i) => i !== r.idx) });
                }}
              >
                删
              </Button>
            ),
          },
        ]
      : []),
  ];

  const priceColumns: DataColumn<KangmeiPriceTier & { idx: number }>[] = [
    {
      key: 'min',
      header: '下限(元,含)',
      className: 'whitespace-nowrap',
      cell: (t) => (
        <Input
          type="number"
          min="0"
          fullWidth={false}
          disabled={!editable}
          value={centsToInput(t.minCents)}
          onChange={(e) => patch({ priceTiers: rules.priceTiers.map((x, i) => (i === t.idx ? { ...x, minCents: yuanToCents(e.target.value) } : x)) })}
          className="h-8! w-22 px-2.5 text-[13px]"
          aria-label={`第${t.idx + 1}档价格下限`}
        />
      ),
    },
    {
      key: 'max',
      header: '上限(空=不封顶)',
      className: 'whitespace-nowrap',
      cell: (t) => (
        <Input
          type="number"
          min="0"
          fullWidth={false}
          disabled={!editable}
          placeholder="不封顶"
          value={t.maxCents === null ? '' : centsToInput(t.maxCents)}
          onChange={(e) =>
            patch({
              priceTiers: rules.priceTiers.map((x, i) => (i === t.idx ? { ...x, maxCents: e.target.value.trim() === '' ? null : yuanToCents(e.target.value) } : x)),
            })
          }
          className="h-8! w-22 px-2.5 text-[13px]"
          aria-label={`第${t.idx + 1}档价格上限`}
        />
      ),
    },
    {
      key: 'rate',
      header: '基础率(%)',
      numeric: true,
      className: 'whitespace-nowrap',
      cell: (t) => (
        <Input
          type="number"
          step="0.1"
          min="0"
          max="100"
          fullWidth={false}
          disabled={!editable}
          value={bpToInput(t.rateBp)}
          onChange={(e) => patch({ priceTiers: rules.priceTiers.map((x, i) => (i === t.idx ? { ...x, rateBp: pctToBp(e.target.value) } : x)) })}
          className="ml-auto h-8! w-20 px-2.5 text-right text-[13px] font-bold text-pine"
          aria-label={`第${t.idx + 1}档价格提成率`}
        />
      ),
    },
    ...(editable
      ? [
          {
            key: 'del',
            header: '',
            align: 'center' as const,
            className: 'w-10 whitespace-nowrap',
            cell: (t: KangmeiPriceTier & { idx: number }) => (
              <Button variant="ghost" size="sm" className="px-2" onClick={() => patch({ priceTiers: rules.priceTiers.filter((_, i) => i !== t.idx) })}>
                删
              </Button>
            ),
          },
        ]
      : []),
  ];

  const volumeColumns: DataColumn<KangmeiVolumeTier & { idx: number }>[] = [
    {
      key: 'min',
      header: '起(单)',
      className: 'pr-1.5! whitespace-nowrap',
      cell: (t) => (
        <Input
          type="number"
          min="1"
          fullWidth={false}
          disabled={!editable}
          value={String(t.minCount)}
          onChange={(e) => patch({ volumeTiers: rules.volumeTiers.map((x, i) => (i === t.idx ? { ...x, minCount: Math.max(1, Number(e.target.value) || 1) } : x)) })}
          className="h-8! w-14 px-2 text-[13px]"
          aria-label={`第${t.idx + 1}阶起始单数`}
        />
      ),
    },
    {
      key: 'max',
      header: '止(单)',
      className: 'pr-1.5! whitespace-nowrap',
      cell: (t) => (
        <Input
          type="number"
          min="1"
          fullWidth={false}
          disabled={!editable}
          placeholder="以上"
          value={t.maxCount === null ? '' : String(t.maxCount)}
          onChange={(e) =>
            patch({
              volumeTiers: rules.volumeTiers.map((x, i) => (i === t.idx ? { ...x, maxCount: e.target.value.trim() === '' ? null : Math.max(1, Number(e.target.value) || 1) } : x)),
            })
          }
          className="h-8! w-14 px-2 text-[13px]"
          aria-label={`第${t.idx + 1}阶结束单数`}
        />
      ),
    },
    {
      key: 'label',
      header: '档位',
      className: 'pr-1.5! whitespace-nowrap',
      cell: (t) => (
        <Input
          fullWidth={false}
          disabled={!editable}
          value={t.label}
          maxLength={20}
          onChange={(e) => patch({ volumeTiers: rules.volumeTiers.map((x, i) => (i === t.idx ? { ...x, label: e.target.value } : x)) })}
          className="h-8! w-18 px-2 text-[13px]"
          aria-label={`第${t.idx + 1}阶名称`}
        />
      ),
    },
    {
      key: 'rate',
      header: rules.mode === 'volume' ? '比例(%)' : '加成(%)',
      numeric: true,
      className: 'pr-1.5! whitespace-nowrap',
      cell: (t) => (
        <Input
          type="number"
          step="0.1"
          min="0"
          max="100"
          fullWidth={false}
          disabled={!editable}
          value={bpToInput(t.rateBp)}
          onChange={(e) => patch({ volumeTiers: rules.volumeTiers.map((x, i) => (i === t.idx ? { ...x, rateBp: pctToBp(e.target.value) } : x)) })}
          className="ml-auto h-8! w-16 px-2 text-right text-[13px] font-bold text-pine"
          aria-label={`第${t.idx + 1}阶比例`}
        />
      ),
    },
    ...(editable
      ? [
          {
            key: 'del',
            header: '',
            align: 'center' as const,
            className: 'w-9 whitespace-nowrap',
            cell: (t: KangmeiVolumeTier & { idx: number }) => (
              <Button variant="ghost" size="sm" className="px-1.5" onClick={() => patch({ volumeTiers: rules.volumeTiers.filter((_, i) => i !== t.idx) })}>
                删
              </Button>
            ),
          },
        ]
      : []),
  ];

  if (q.isPending) return <Skeleton className="h-96" />;
  if (q.isError || !settings) return <LoadFailed title="康美提成规则没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} />;

  const simDelta = simMut.data && baselineSummary ? simMut.data.totals.totalCommission - baselineSummary.totals.totalCommission : null;
  const simRateDeltaBp = simMut.data && baselineSummary ? simMut.data.totals.avgRateBp - baselineSummary.totals.avgRateBp : null;
  const showPrice = rules.mode === 'price' || rules.mode === 'combined';
  const showVolume = rules.mode === 'volume' || rules.mode === 'combined';
  const nextVersionLabel = settings.current.id ? `v${settings.current.id + 1}` : 'v1';

  return (
    <div className="@container space-y-4" data-testid="kangmei-rules-view">
      {/* 顶部标题与发布操作 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" icon={<ArrowLeft className="size-4" />} onClick={onBack} data-testid="kangmei-rules-back">
            返回出单统计
          </Button>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[17px] font-bold text-ink">康美出单提成规则配置</h2>
              {settings.current.rules.commissionEnabled === false ? (
                <Badge tone="yuzu">当前已暂停提成（纯统计）</Badge>
              ) : settings.current.id ? (
                <Badge tone="pine">当前 v{settings.current.id} 生效中</Badge>
              ) : null}
              {!editable && <Badge tone="neutral">只读查看（仅店主可改）</Badge>}
            </div>
            <p className="mt-0.5 text-[12.5px] text-ink-3">规则按门店版本化保存（只追加不覆盖历史）；支持先手动关闭提成仅统计出单，方案敲定后随时恢复开启。</p>
          </div>
        </div>
        {editable && (
          <div className="flex shrink-0 items-center gap-2">
            {dirty && (
              <Button variant="secondary" size="sm" onClick={() => setDraft(null)}>
                放弃草稿
              </Button>
            )}
            <Button variant="primary" size="sm" loading={saveMut.isPending} disabled={!dirty || !!problem || !!activePending} onClick={() => saveMut.mutate()} data-testid="kangmei-rules-save">
              保存并发布新版本（{nextVersionLabel}）
            </Button>
          </div>
        )}
      </div>

      {activePending && (
        <Notice tone="warning" data-testid="kangmei-rules-pending">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span>
              <strong>结果待确认：</strong>上次发布（{formatDateTime(activePending.createdAt)}）未收到服务端回包，原操作编号已保存在本机。请先查回或原样重提，确认后再改新规则。
            </span>
            <Button size="sm" variant="primary" loading={retryPendingMut.isPending} onClick={() => retryPendingMut.mutate(activePending)} data-testid="kangmei-rules-retry-pending">
              查回 / 原样重提
            </Button>
          </div>
        </Notice>
      )}

      {problem && <Notice tone="error">{problem}</Notice>}

      {/* 提成计算总开关卡片：公司尚未确定方案时可先手动关闭，只统计出单、不计算提成 */}
      <Card className={cn('p-4', !commissionEnabled && 'border-yuzu/70 bg-yuzu-tint/45')}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-[14px] font-bold text-ink">提成计算总开关</h3>
              <Badge tone={commissionEnabled ? 'pine' : 'yuzu'}>{commissionEnabled ? '已开启 · 按规则计提' : '已暂停 · 仅统计出单'}</Badge>
            </div>
            <p className="mt-1 text-[12.5px] text-ink-3">
              {commissionEnabled
                ? '正常计算并展示康美部员工出单提成；若公司尚未确定提成方案，可随时切至右侧「暂时关闭」只统计出单数与金额。'
                : '当前草稿已设为「纯统计模式」：发布后主看板、个人明细与导出仅统计出单数量与金额、不计算提成；下方已填规则完整保留，随时可恢复开启。'}
            </p>
          </div>
          <div className="shrink-0" data-testid="kangmei-rules-commission-toggle">
            <Segmented
              size="sm"
              ariaLabel="提成计算总开关"
              value={commissionEnabled ? 'on' : 'off'}
              onChange={(v: 'on' | 'off') => editable && patch({ commissionEnabled: v === 'on' })}
              options={[
                { value: 'on', label: '开启提成计算', disabled: !editable },
                { value: 'off', label: '暂时关闭（仅统计）', disabled: !editable },
              ]}
            />
          </div>
        </div>
      </Card>

      {/* 主体两栏布局（左侧配置区 + 右侧实时试算与版本历史） */}
      <div className="grid grid-cols-1 gap-4 @[1060px]:grid-cols-[minmax(0,1fr)_350px] @[1260px]:grid-cols-[minmax(0,1fr)_380px]">
        <div className={cn('min-w-0 space-y-4', !commissionEnabled && 'opacity-85')}>
          {/* ① 选择计算场景模式 */}
          <Card className="min-w-0 p-4 @[700px]:p-5">
            <SectionTitle
              aside={!commissionEnabled ? <Badge tone="yuzu">暂不生效 · 规则已保留</Badge> : <span className="text-[12px] text-ink-3">可单选某一种玩法，或启用「组合模式」按优先级自动叠加</span>}
            >
              ① 选择计算场景模式
            </SectionTitle>
            <div className="mt-3 grid grid-cols-1 gap-2.5 @[500px]:grid-cols-2 @[760px]:grid-cols-4">
              {MODE_CARDS.map((m) => (
                <button
                  key={m.key}
                  type="button"
                  disabled={!editable}
                  onClick={() => patch({ mode: m.key })}
                  className={cn(
                    'flex min-w-0 flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors',
                    rules.mode === m.key ? 'border-pine bg-pine-tint shadow-[0_0_0_1px_var(--color-pine)]' : 'border-line bg-paper hover:border-line-strong',
                  )}
                  data-testid={`kangmei-mode-${m.key}`}
                >
                  <div className="flex items-center justify-between gap-1.5 text-[13px] font-bold text-ink">
                    <span className="truncate">{m.title}</span>
                    <span className={cn('size-3.5 shrink-0 rounded-full border-2', rules.mode === m.key ? 'border-pine bg-pine shadow-[inset_0_0_0_2.5px_var(--color-card)]' : 'border-line-strong')} />
                  </div>
                  <p className="text-[12px] leading-snug text-ink-3">{m.desc}</p>
                </button>
              ))}
            </div>

            <div className="mt-4 grid grid-cols-1 gap-3 border-t border-dashed border-line pt-4 @[680px]:grid-cols-3">
              <Field label="计提 / 统计金额基数">
                <Segmented
                  size="sm"
                  className="w-full"
                  ariaLabel="计提金额基数"
                  value={rules.baseKind}
                  onChange={(v: KangmeiBaseKind) => editable && patch({ baseKind: v })}
                  options={[
                    { value: 'list', label: '挂账原价（默认）', disabled: !editable },
                    { value: 'net', label: '折后实收', disabled: !editable },
                  ]}
                />
              </Field>
              <Field label="出单量阶梯算法">
                <Segmented
                  size="sm"
                  className="w-full"
                  ariaLabel="出单量阶梯算法"
                  value={rules.volumeCalc}
                  onChange={(v: KangmeiVolumeCalc) => editable && patch({ volumeCalc: v })}
                  options={[
                    { value: 'progressive', label: '分段算（默认）', disabled: !editable },
                    { value: 'jump', label: '达标全提', disabled: !editable },
                  ]}
                />
              </Field>
              <Field label="房内加项目 / 加钟归属">
                <Segmented
                  size="sm"
                  className="w-full"
                  ariaLabel="房内加项目加钟归属"
                  value={rules.roomAddSellerMode}
                  onChange={(v: KangmeiRoomAddMode) => editable && patch({ roomAddSellerMode: v })}
                  options={[
                    { value: 'inherit_or_override', label: '继承首单/可另指定', disabled: !editable },
                    { value: 'operator', label: '按操作人', disabled: !editable },
                  ]}
                />
              </Field>
            </div>

            <div className="mt-3.5 grid grid-cols-1 gap-3 @[500px]:grid-cols-2 @[760px]:grid-cols-4">
              <Field label="默认兜底比例 (%)">
                <Input
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  className="h-9! text-[13px]"
                  disabled={!editable}
                  value={bpToInput(rules.defaultRateBp)}
                  onChange={(e) => patch({ defaultRateBp: pctToBp(e.target.value) })}
                />
              </Field>
              <Field label="单笔最高封顶比例 (%)">
                <Input
                  type="number"
                  step="0.1"
                  min="0"
                  max="100"
                  className="h-9! text-[13px]"
                  disabled={!editable}
                  value={bpToInput(rules.maxRateBp)}
                  onChange={(e) => patch({ maxRateBp: pctToBp(e.target.value) })}
                />
              </Field>
              <Field label="阶梯累计周期">
                <Select disabled={!editable} className="h-9! text-[13px]" value={rules.volumePeriod} onChange={(e) => patch({ volumePeriod: e.target.value as KangmeiVolumePeriod })}>
                  <option value="month">按自然月累计</option>
                  <option value="day">按自然日累计</option>
                  <option value="range">按查询时段累计</option>
                </Select>
              </Field>
              <Field label="组合叠加方式">
                <Select
                  disabled={!editable || rules.mode !== 'combined'}
                  className="h-9! text-[13px]"
                  value={rules.volumeCombine}
                  onChange={(e) => patch({ volumeCombine: e.target.value as KangmeiVolumeCombine })}
                >
                  <option value="add">在基础率上额外叠加</option>
                  <option value="override">达标后覆盖基础率</option>
                  <option value="max">与基础率两者取高</option>
                </Select>
              </Field>
            </div>
          </Card>

          {/* ② 指定项目 / 分类定向提成 */}
          {(rules.mode === 'item' || rules.mode === 'combined') && (
            <Card className="min-w-0 p-4 @[700px]:p-5">
              <SectionTitle aside={<Badge tone="pine">优先级 1（最高）</Badge>}>② 指定项目 / 分类定向提成</SectionTitle>
              {editable && (
                <div className="mt-3 grid grid-cols-1 gap-2 @[560px]:grid-cols-[120px_minmax(0,1fr)_104px_auto]">
                  <Select value={addKind} onChange={(e) => setAddKind(e.target.value as 'item' | 'category')} className="h-9! text-[13px]" aria-label="添加维度">
                    <option value="item">指定项目</option>
                    <option value="category">项目分类</option>
                  </Select>
                  {addKind === 'item' ? (
                    <Select value={addItemId} onChange={(e) => setAddItemId(e.target.value)} className="h-9! text-[13px]" aria-label="选择康美项目">
                      <option value="">请选择康美项目…</option>
                      {settings.items.map((it) => (
                        <option key={it.id} value={it.id}>
                          [{it.category}] {it.name}（{formatYuan(it.priceCents)}）
                        </option>
                      ))}
                    </Select>
                  ) : (
                    <Select value={addCategory} onChange={(e) => setAddCategory(e.target.value)} className="h-9! text-[13px]" aria-label="选择项目分类">
                      <option value="">请选择项目分类…</option>
                      {settings.categories.map((cat) => (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      ))}
                    </Select>
                  )}
                  <Input
                    type="number"
                    step="0.1"
                    min="0"
                    max="100"
                    value={addRate}
                    onChange={(e) => setAddRate(e.target.value)}
                    placeholder="比例%"
                    className="h-9! text-[13px]"
                    aria-label="新增提成比例"
                  />
                  <Button variant="secondary" size="sm" className="h-9!" icon={<Plus className="size-4" />} onClick={addTarget} data-testid="kangmei-add-target">
                    添加
                  </Button>
                </div>
              )}
              <DataTable
                className="mt-3"
                variant="plain"
                columns={targetColumns}
                rows={targetRows}
                rowKey={(r) => (r.kind === 'item' ? `i-${r.itemId}` : `c-${r.category}`)}
                empty="尚未指定专属项目或分类（未指定时自动按下方价格区间或默认比例算）"
              />
            </Card>
          )}

          {/* ③ 项目价格区间 & ④ 出单量阶梯加成 */}
          {(showPrice || showVolume) && (
            <div className={cn('grid grid-cols-1 gap-4', showPrice && showVolume && '@[780px]:grid-cols-2')}>
              {showPrice && (
                <Card className="min-w-0 p-4 @[700px]:p-5">
                  <SectionTitle
                    aside={
                      <div className="flex items-center gap-2">
                        <Badge tone="lake">优先级 2</Badge>
                        {editable && (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Plus className="size-3.5" />}
                            onClick={() => {
                              const last = rules.priceTiers.at(-1);
                              const nextMin = last?.maxCents ?? (last ? last.minCents + 50_000 : 0);
                              patch({ priceTiers: [...rules.priceTiers, { minCents: nextMin, maxCents: null, rateBp: 600 }] });
                            }}
                          >
                            加一档
                          </Button>
                        )}
                      </div>
                    }
                  >
                    ③ 按项目价格区间
                  </SectionTitle>
                  <p className="mt-1 text-[12px] text-ink-3">未命中上方「指定项目/分类」的订单，按单品挂账单价落入对应价格档。</p>
                  <DataTable
                    className="mt-2.5"
                    variant="plain"
                    columns={priceColumns}
                    rows={rules.priceTiers.map((t, idx) => ({ ...t, idx }))}
                    rowKey={(t) => `pt-${t.idx}`}
                    empty="请至少配置一个价格区间"
                  />
                </Card>
              )}

              {showVolume && (
                <Card className="min-w-0 p-4 @[700px]:p-5">
                  <SectionTitle
                    aside={
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge tone="yuzu">叠加生效</Badge>
                        {editable && (
                          <Button
                            variant="secondary"
                            size="sm"
                            icon={<Plus className="size-3.5" />}
                            onClick={() => {
                              const last = rules.volumeTiers.at(-1);
                              const nextMin = last ? (last.maxCount ?? last.minCount) + 1 : 1;
                              patch({
                                volumeTiers: [...rules.volumeTiers, { minCount: nextMin, maxCount: null, rateBp: (last?.rateBp ?? 0) + 100, label: `L${rules.volumeTiers.length}` }],
                              });
                            }}
                          >
                            加一阶
                          </Button>
                        )}
                      </div>
                    }
                  >
                    ④ 按出单量阶梯加成
                  </SectionTitle>
                  <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[12px] text-ink-3">
                    <span>{rules.volumeCalc === 'progressive' ? '分段算（超额累进）· 按有效项目数计（不按钟）' : '达标全提 · 按有效项目数计（不按钟）'}</span>
                    <label className="inline-flex items-center gap-1.5 font-semibold text-ink-2">
                      <span>合格门槛(元)</span>
                      <Input
                        type="number"
                        min="0"
                        fullWidth={false}
                        disabled={!editable}
                        value={centsToInput(rules.volumeMinUnitPrice)}
                        onChange={(e) => patch({ volumeMinUnitPrice: yuanToCents(e.target.value) })}
                        className="h-7! w-18 px-2 text-right text-[12.5px]"
                        aria-label="合格单最低单价"
                      />
                    </label>
                  </div>
                  <DataTable
                    className="mt-2.5"
                    variant="plain"
                    columns={volumeColumns}
                    rows={rules.volumeTiers.map((t, idx) => ({ ...t, idx }))}
                    rowKey={(t) => `vt-${t.idx}`}
                    empty="请至少配置一个阶梯档位"
                  />
                </Card>
              )}
            </div>
          )}
        </div>

        {/* 右侧：单笔实时试算 + 历史数据回测 + 版本历史 */}
        <div className="min-w-0 space-y-4">
          <Card className="min-w-0 p-4 @[700px]:p-5">
            <SectionTitle aside={<Badge tone={problem ? 'clay' : commissionEnabled ? 'pine' : 'yuzu'}>{problem ? '规则有待修正' : commissionEnabled ? '自动验证无冲突' : '纯统计模式'}</Badge>}>
              <span className="inline-flex items-center gap-1.5">
                <Sparkles className="size-4 text-yuzu-deep" aria-hidden />
                单笔规则实时试算
              </span>
            </SectionTitle>

            <div className="mt-3 space-y-2.5 rounded-xl border border-line bg-paper p-3">
              <Field label="试算项目">
                <Select
                  className="h-9! text-[13px]"
                  value={simItemId}
                  onChange={(e) => {
                    setSimItemId(e.target.value);
                    const picked = itemById.get(Number(e.target.value));
                    if (picked) setSimPriceYuan(centsToInput(picked.priceCents));
                  }}
                >
                  <option value="">自定义价格试算</option>
                  {settings.items.map((it) => (
                    <option key={it.id} value={it.id}>
                      [{it.category}] {it.name}
                    </option>
                  ))}
                </Select>
              </Field>
              <div className="grid grid-cols-2 gap-2">
                <Field label="单价（元）">
                  <Input type="number" min="0" className="h-9! text-[13px]" value={simPriceYuan} onChange={(e) => setSimPriceYuan(e.target.value)} />
                </Field>
                <Field label="周期累计第几单">
                  <Input type="number" min="1" className="h-9! text-[13px]" value={simRank} onChange={(e) => setSimRank(e.target.value)} />
                </Field>
              </div>
            </div>

            {/* 深松绿试算结果卡片 */}
            <div data-surface="rail" className="mt-3 rounded-xl bg-rail p-4 text-paper">
              {!commissionEnabled ? (
                <div className="space-y-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-yuzu">
                    <PauseCircle className="size-4 shrink-0" aria-hidden />
                    提成计算总开关已关闭
                  </div>
                  <p className="text-[12px] leading-relaxed text-paper/80">当前草稿仅统计出单数量与金额，单笔应发提成均为 ¥0.00。</p>
                  {editable && (
                    <button
                      type="button"
                      onClick={() => patch({ commissionEnabled: true })}
                      className="tap relative mt-1 inline-flex h-7 items-center rounded-md bg-white/12 px-2.5 text-[12px] font-semibold text-paper transition-colors hover:bg-white/20"
                    >
                      临时切回开启以便试算 →
                    </button>
                  )}
                </div>
              ) : (
                <>
                  <p className="text-[12px] font-semibold text-paper/70">命中规则链路拆解</p>
                  <div className="mt-2.5 flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="text-paper/90">1. 基础提成（{formatRateBp(simResult.baseRateBp)}）</span>
                    <span className="num font-semibold text-paper">{formatYuan(simResult.baseCommission)}</span>
                  </div>
                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[12.5px]">
                    <span className="text-paper/90">
                      2. {simResult.tierLabel ? `${simResult.tierLabel} 阶梯加成` : '出单量阶梯加成'}（+{formatRateBp(simResult.bonusRateBp)}）
                    </span>
                    <span className="num font-semibold text-paper">{formatYuan(simResult.bonusCommission)}</span>
                  </div>
                  <div className="mt-3 flex items-end justify-between gap-2 border-t border-white/15 pt-3">
                    <div>
                      <div className="text-[12px] text-paper/75">单笔最终应发提成</div>
                      <div className="num mt-0.5 text-[12px] font-semibold text-yuzu">
                        合计比例 {formatRateBp(simResult.effectiveRateBp)}（上限锁 {formatRateBp(rules.maxRateBp)}）
                      </div>
                    </div>
                    <div className="num text-[24px] leading-none font-bold text-yuzu">{formatYuan(simResult.totalCommission)}</div>
                  </div>
                </>
              )}
            </div>

            {/* 历史数据回测对比卡片 */}
            <div className="mt-3 rounded-xl border border-yuzu/55 bg-yuzu-tint p-3.5">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-[12.5px] font-bold text-yuzu-deep" title={`历史真实出单回测（${from} ~ ${to}）`}>
                  历史回测（{from.slice(5)} ~ {to.slice(5)}）
                </span>
                <Button variant="secondary" size="sm" loading={simMut.isPending} disabled={!!problem} onClick={() => simMut.mutate()} data-testid="kangmei-rules-simulate">
                  跑一次回测
                </Button>
              </div>
              {simMut.data ? (
                <div className="mt-2.5 space-y-1.5 text-[12.5px]">
                  {baselineSummary && (
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-ink-2">原生生效规则应发总额</span>
                      <span className="num font-semibold text-ink">
                        <Money cents={baselineSummary.totals.totalCommission} /> ({formatRateBp(baselineSummary.totals.avgRateBp)})
                      </span>
                    </div>
                  )}
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-ink-2">当前草稿预计总额</span>
                    <span className="num font-bold text-pine">
                      <Money cents={simMut.data.totals.totalCommission} /> ({formatRateBp(simMut.data.totals.avgRateBp)})
                    </span>
                  </div>
                  {simDelta !== null && (
                    <div className="flex items-center justify-between gap-2 border-t border-yuzu/45 pt-1.5">
                      <span className="text-ink-2">预计人力激励变动</span>
                      <span className={cn('num font-bold', simDelta > 0 ? 'text-ember-deep' : simDelta < 0 ? 'text-pine' : 'text-ink-3')}>
                        {simDelta >= 0 ? '+' : ''}
                        {formatYuan(simDelta)}
                        {simRateDeltaBp !== null && ` (${simRateDeltaBp >= 0 ? '+' : ''}${(simRateDeltaBp / 100).toFixed(2)}pp)`}
                      </span>
                    </div>
                  )}
                </div>
              ) : (
                <p className="mt-1.5 text-[12px] leading-relaxed text-ink-3">点击「跑一次回测」，在不发布规则的情况下用当前时段真实出单测算提成支出变化。</p>
              )}
            </div>
          </Card>

          {/* 规则版本历史 */}
          <Card className="min-w-0 p-4 @[700px]:p-5">
            <SectionTitle aside={<span className="text-[12px] text-ink-3">共 {settings.history.length} 版</span>}>规则版本历史（只追加留痕）</SectionTitle>
            {editable && (
              <Field label="本次发布变更说明（选填，写入审计）" className="mt-3">
                <Input className="h-9! text-[13px]" value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} placeholder="例如：暂关提成仅统计出单 / 启用面护定向提成" />
              </Field>
            )}
            <div className="mt-3 divide-y divide-line">
              {settings.history.length === 0 ? (
                <p className="py-3 text-[12.5px] text-ink-3">尚未发布自定义版本，当前使用系统默认规则。</p>
              ) : (
                settings.history.map((v, idx) => (
                  <div key={v.id ?? idx} className="flex items-center justify-between gap-2 py-2.5">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-1.5 text-[13px] font-bold text-ink">
                        <span className="truncate">
                          v{v.id} · {v.rules.commissionEnabled === false ? '仅统计（关提成）' : KANGMEI_RULE_MODE_LABELS[v.rules.mode]}
                        </span>
                        {idx === 0 && <Badge tone={v.rules.commissionEnabled === false ? 'yuzu' : 'pine'}>生效中</Badge>}
                      </div>
                      <p className="truncate text-[12px] text-ink-3">
                        {v.effectiveAt ? formatDateTime(v.effectiveAt) : '—'} · {v.createdByName || '系统'}
                        {v.note ? ` · ${v.note}` : ''}
                      </p>
                    </div>
                    {editable && (
                      <Button variant="ghost" size="sm" onClick={() => setDraft(v.rules)}>
                        载入草稿
                      </Button>
                    )}
                  </div>
                ))
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}
