// 成本卡系统第一批（店主 2026-12-06，docs/COST_CARDS.md）：ERP「供应链 → 成本卡」。三个页签：
//   · 建单：左边原料货架（ERP 物料，单价是移动平均成本），点一样加一行、填用量；也可从价目项目的配方带入；选板块与做的人、填品名，出成本；
//   · 当日汇总：今天的卡（我建立的 / 部门他人 / 全部），勾选后一键出单（可跨板块），导出；没出单的卡可作废；
//   · 历史：按日期回溯（左边日期栏：几张、合计），看明细、导出。
// 写入带操作编号，先存本机再发（lib/erpPending）：没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废，不会多建一张、多出一单。

import { useMemo, useState } from 'react';
import { Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileOutput, Plus, Search, Trash2, TrendingDown, TrendingUp, X } from 'lucide-react';
import {
  COST_BOARD_LABELS,
  COST_BOARDS,
  MAX_CARD_NAME,
  cardStatus,
  lineCostCents,
  type CostBoard,
  type CostCard,
  type CostCardDay,
  type CostCardHistory,
  type CostCardIssue,
  type CostCardOptions,
  type PriceHistory,
  type PricePoint,
  type PriceRow,
  type ShelfMaterial,
  PRICE_CHANGE_LABELS,
  changeBp,
} from '@shared/cost-cards';
import { centsToInput, formatYuan, parseYuan } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { shiftDate } from '@shared/labels';
import { errorMessage, UncertainError } from '../../lib/api';
import { api } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { createLocalOps } from '../../lib/localOps';
import { useResetOnOpen } from '../../lib/useResetOnOpen';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable } from '../../components/DataTable';
import { CostCardBoard } from './CostCardBoard';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { MilliQtyInput } from '../../components/QtyInput';
import { ReasonDialog } from '../../components/ReasonDialog';
import { SubNav, useSubTabs, type SubTab } from '../../components/SubNav';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, MoneyInput, Notice, Segmented, Select, Skeleton } from '../../components/ui';

const BASE = '/erp/cost-cards';
const TABS: readonly SubTab[] = [
  { key: 'new', label: '建单', testId: 'cc-tab-new' },
  { key: 'today', label: '当日汇总', testId: 'cc-tab-today' },
  { key: 'history', label: '历史', testId: 'cc-tab-history' },
  // 第二批：原料价格（价格表、价格曲线；供应链在这里改参考价）
  { key: 'prices', label: '原料价格', testId: 'cc-tab-prices' },
  // 第三批：管理者看板（要「成本卡：全部」）
  { key: 'board', label: '看板', testId: 'cc-tab-board' },
];
/** 只有供应链权限（维护物料档案）、没有成本卡权限的：只看得到「原料价格」 */
const PRICE_ONLY_TABS: readonly SubTab[] = TABS.filter((t) => t.key === 'prices');
const key = ['erp', 'cost-cards'] as const;

/** 每库存单位的单价（元），四位小数去掉多余的 0 */
const unitPriceText = (e4: number | null, unit: string) => (e4 === null ? '还没有成本' : `¥${(e4 / 1_000_000).toFixed(4).replace(/\.?0+$/, '')}/${unit}`);

export function CostCardsPage() {
  const can = useCan();
  const cards = can('costcard.create') || can('costcard.all');
  const tabs = cards ? TABS.filter((t) => t.key !== 'board' || can('costcard.all')) : PRICE_ONLY_TABS;
  const { active, redirect } = useSubTabs(tabs, BASE);
  const allowed = cards || can('inventory.master');
  const opts = useQuery({ queryKey: [...key, 'options'], queryFn: () => api.get<CostCardOptions>('/api/erp/cost-cards/options'), enabled: cards });
  const qc = useQueryClient();
  if (!allowed) return <Navigate to="/erp" replace />;
  if (redirect) return <Navigate to={redirect} replace />;
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  return (
    <>
      <PageHeader title="成本卡" subtitle="从原料货架点原料、填用量出成本；单价用 ERP 的移动平均成本（没进过货的按参考价）。出单只记成本，不扣库存" />
      <div className="scroll-thin min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-[1400px] px-5 py-5 md:px-7" data-testid="cc-page">
          <ErpPendingPanel types={['cost_card', 'cost_card_issue', 'cost_card_void']} onFound={() => void refresh()} />
          <SubNav tabs={tabs} base={BASE} active={active} label="成本卡的页签" className="mb-5" />
          {active === 'board' ? (
            <BoardTab />
          ) : active === 'prices' ? (
            <PricesTab canEdit={can('inventory.master')} onChanged={() => void refresh()} />
          ) : opts.isPending ? (
            <Skeleton className="h-64" />
          ) : opts.isError && !opts.data ? (
            <LoadFailed title="原料货架没取回来" onRetry={() => void opts.refetch()} retrying={opts.isFetching} />
          ) : active === 'new' ? (
            <BuildTab opts={opts.data} onSaved={() => void refresh()} />
          ) : active === 'today' ? (
            <TodayTab opts={opts.data} />
          ) : (
            <HistoryTab />
          )}
        </div>
      </div>
    </>
  );
}

// ───────────────────────── 建单 ─────────────────────────

interface Line {
  materialId: number;
  qtyMilli: number;
  lossBp: number;
}

function BuildTab({ opts, onSaved }: { opts: CostCardOptions; onSaved: () => void }) {
  const session = useSession();
  const toast = useToast();
  const [board, setBoard] = useState<CostBoard>(opts.myBoard ?? 'dining');
  const [madeBy, setMadeBy] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [note, setNote] = useState('');
  const [itemId, setItemId] = useState<number | null>(null);
  const [recipeId, setRecipeId] = useState<number | null>(null);
  const [lines, setLines] = useState<Line[]>([]);
  const [term, setTerm] = useState('');
  const [category, setCategory] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState<CostCard | null>(null);

  const byId = useMemo(() => new Map(opts.materials.map((m) => [m.id, m])), [opts.materials]);
  const categories = useMemo(() => [...new Set(opts.materials.map((m) => m.category).filter(Boolean))], [opts.materials]);
  const shelf = useMemo(() => {
    const t = term.trim();
    return opts.materials.filter((m) => (!category || m.category === category) && (!t || m.name.includes(t) || m.code.toLowerCase().includes(t.toLowerCase())));
  }, [opts.materials, term, category]);
  const total = lines.reduce((n, l) => n + lineCostCents(l.qtyMilli, l.lossBp, byId.get(l.materialId)?.unitCostE4 ?? 0), 0);
  const unknown = lines.some((l) => byId.get(l.materialId)?.unitCostE4 === null);

  const add = (m: ShelfMaterial) => {
    setError(null);
    if (lines.some((l) => l.materialId === m.id)) return;
    setLines([...lines, { materialId: m.id, qtyMilli: m.decimals === 0 ? 1000 : 100, lossBp: 0 }]);
  };
  const fromRecipe = (rid: number | null) => {
    setRecipeId(rid);
    const r = opts.recipes.find((x) => x.recipeId === rid);
    if (!r) {
      setItemId(null);
      return;
    }
    setItemId(r.itemId);
    if (!name.trim()) setName(r.itemName.slice(0, MAX_CARD_NAME));
    setLines(r.lines.filter((l) => byId.has(l.materialId)).map((l) => ({ ...l })));
  };
  const reset = () => {
    setName('');
    setNote('');
    setItemId(null);
    setRecipeId(null);
    setLines([]);
    setError(null);
  };

  const submit = async () => {
    if (!name.trim()) return setError('请填品名');
    if (lines.length === 0) return setError('请至少从货架上点一样原料');
    setError(null);
    setSaving(true);
    const clientKey = uuid();
    try {
      const r = await sendErpOp<{ card: CostCard }>({
        key: clientKey,
        type: 'cost_card',
        url: '/api/erp/cost-cards',
        body: { clientKey, board, name: name.trim(), itemId, sourceRecipeId: recipeId, madeByStaffId: madeBy, note: note.trim(), lines },
        summary: `${COST_BOARD_LABELS[board]} · ${name.trim()} · ${lines.length} 样原料`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      setSaved(r.card);
      reset();
      onSaved();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '这张卡还不确定建上没有', body: '已存在这台电脑上：请在页面上方「结果待确认」里查回或原样重提，确认以前别另外再建同一张' });
        reset();
        onSaved();
        return;
      }
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,5fr)_minmax(0,7fr)]">
      <Card className="min-w-0 p-4">
        <h2 className="mb-3 text-[15px] font-semibold text-ink">原料货架</h2>
        <div className="mb-3 flex flex-wrap gap-2">
          <span className="relative min-w-[10rem] flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
            <Input className="pl-8" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="名字或编码" aria-label="搜原料" data-testid="cc-shelf-search" />
          </span>
          {categories.length > 0 && (
            <Select value={category} onChange={(e) => setCategory(e.target.value)} aria-label="按分类" className="w-auto">
              <option value="">全部分类</option>
              {categories.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </Select>
          )}
        </div>
        {shelf.length === 0 ? (
          <p className="py-8 text-center text-[13px] text-ink-3">{opts.materials.length === 0 ? '还没有物料：请供应链先在「信息管理 → 物料档案」里加原料' : '没有找到这样原料'}</p>
        ) : (
          <ul className="scroll-thin grid max-h-[60dvh] grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-2 overflow-y-auto overscroll-contain" data-testid="cc-shelf">
            {shelf.map((m) => {
              const picked = lines.some((l) => l.materialId === m.id);
              return (
                <li key={m.id}>
                  <button
                    type="button"
                    onClick={() => add(m)}
                    aria-pressed={picked}
                    className={cn(
                      'tap relative flex w-full flex-col items-start gap-1 rounded-[10px] border px-3 py-2 text-left transition-colors',
                      picked ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-ink-4',
                    )}
                    data-testid={`cc-shelf-${m.id}`}
                  >
                    <span className="text-[13px] font-semibold [overflow-wrap:anywhere] text-ink">{m.name}</span>
                    <span className="num text-[12px] text-ink-3">{unitPriceText(m.unitCostE4, m.unit)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      <Card className="min-w-0 p-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="板块">
            <Segmented
              value={board}
              onChange={(b) => {
                setBoard(b);
                setMadeBy(null);
              }}
              options={COST_BOARDS.map((b) => ({ value: b, label: COST_BOARD_LABELS[b] }))}
              ariaLabel="板块"
              size="sm"
            />
          </Field>
          <Field label="做的人（可不选）" htmlFor="cc-made-by">
            <Select id="cc-made-by" value={madeBy ?? ''} onChange={(e) => setMadeBy(e.target.value ? Number(e.target.value) : null)} data-testid="cc-made-by">
              <option value="">不选</option>
              {(board === 'daily' ? COST_BOARDS.flatMap((b) => opts.people[b]) : opts.people[board]).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="从配方带入（可不选）" htmlFor="cc-recipe" hint="价目项目「用料与扣料」里设好的配方；不挂价目项目的卡（客房日耗包、茶歇）不用选">
            <Select id="cc-recipe" value={recipeId ?? ''} onChange={(e) => fromRecipe(e.target.value ? Number(e.target.value) : null)} data-testid="cc-recipe">
              <option value="">不带入</option>
              {opts.recipes.map((r) => (
                <option key={r.recipeId} value={r.recipeId}>
                  {r.category ? `${r.category} · ` : ''}
                  {r.itemName}
                </option>
              ))}
            </Select>
          </Field>
          <Field label="品名" htmlFor="cc-name">
            <Input id="cc-name" value={name} maxLength={MAX_CARD_NAME} onChange={(e) => setName(e.target.value)} placeholder="如：黄焖牛肉" data-testid="cc-name" />
          </Field>
        </div>

        <div className="mt-4">
          {lines.length === 0 ? (
            <p className="rounded-[10px] border border-dashed border-line px-4 py-8 text-center text-[13px] text-ink-3">从左边货架点原料，或从配方带入</p>
          ) : (
            <ul className="divide-y divide-line" data-testid="cc-lines">
              {lines.map((l, i) => {
                const m = byId.get(l.materialId);
                const cents = lineCostCents(l.qtyMilli, l.lossBp, m?.unitCostE4 ?? 0);
                return (
                  <li key={l.materialId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-2.5">
                    <span className="min-w-[7rem] flex-1">
                      <span className="block text-[13px] font-semibold text-ink">{m?.name ?? '（已停用的原料）'}</span>
                      <span className="num text-[12px] text-ink-3">
                        {unitPriceText(m?.unitCostE4 ?? null, m?.unit ?? '')}
                        {l.lossBp > 0 && ` · 损耗 ${(l.lossBp / 100).toFixed(2).replace(/\.?0+$/, '')}%`}
                      </span>
                    </span>
                    <span className="flex items-center gap-1.5">
                      <MilliQtyInput
                        valueMilli={l.qtyMilli}
                        decimals={(m?.decimals ?? 3) as 0 | 1 | 2 | 3}
                        onChange={(q) => setLines(lines.map((x, j) => (j === i ? { ...x, qtyMilli: q } : x)))}
                        label={`${m?.name ?? ''}用量`}
                        testId={`cc-qty-${l.materialId}`}
                      />
                      <span className="text-[12.5px] text-ink-2">{m?.unit}</span>
                    </span>
                    <Money cents={cents} className="w-20 text-right" />
                    <button
                      type="button"
                      className="tap relative rounded-md p-1 text-ink-3 hover:text-clay"
                      onClick={() => setLines(lines.filter((_, j) => j !== i))}
                      aria-label={`去掉${m?.name ?? '这一行'}`}
                    >
                      <X className="size-4" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <Field label="备注（可不填）" htmlFor="cc-note" className="mt-4">
          <Input id="cc-note" value={note} maxLength={100} onChange={(e) => setNote(e.target.value)} />
        </Field>

        {error && (
          <Notice tone="error" className="mt-4">
            {error}
          </Notice>
        )}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4">
          <span className="flex items-baseline gap-2">
            <span className="text-[13px] text-ink-2">成本合计</span>
            <Money cents={total} size="key" />
            {unknown && <Badge tone="ember">有原料还没有成本</Badge>}
          </span>
          <Button variant="primary" icon={<Plus className="size-4" />} loading={saving} onClick={() => void submit()} data-testid="cc-submit">
            出成本卡
          </Button>
        </div>
        {saved && (
          <Notice tone="success" className="mt-4" data-testid="cc-saved">
            已建 {saved.cardNo}「{saved.name}」，成本 {formatYuan(saved.baseTotalCents)}。到「当日汇总」里勾选出单。
          </Notice>
        )}
      </Card>
    </div>
  );
}

// ───────────────────────── 卡片列表（当日、历史共用） ─────────────────────────

function statusBadge(c: CostCard) {
  const s = cardStatus(c);
  if (s === 'voided') return <Badge tone="clay">已作废</Badge>;
  if (s === 'issued') return <Badge tone="pine">已出单 {c.issue ? formatDateTime(c.issue.issuedAt).slice(-5) : ''}</Badge>;
  return <Badge>未出单</Badge>;
}

function CardTable({ cards, picked, onPick, onOpen, testId }: { cards: CostCard[]; picked?: Set<number>; onPick?: (id: number, on: boolean) => void; onOpen: (c: CostCard) => void; testId: string }) {
  return (
    <DataTable
      testId={testId}
      rows={cards}
      rowKey={(c) => c.id}
      onRowClick={onOpen}
      rowLabel={(c) => `看 ${c.cardNo} 的明细`}
      rowTestId={(c) => `cc-row-${c.cardNo}`}
      empty="还没有成本卡"
      columns={[
        ...(onPick && picked
          ? [
              {
                key: 'pick',
                header: <span className="sr-only">勾选</span>,
                cell: (c: CostCard) =>
                  cardStatus(c) === 'draft' ? (
                    <input
                      type="checkbox"
                      className="size-4 accent-[var(--color-pine)]"
                      checked={picked.has(c.id)}
                      onClick={(e) => e.stopPropagation()}
                      onChange={(e) => onPick(c.id, e.target.checked)}
                      aria-label={`勾选 ${c.cardNo}`}
                      data-testid={`cc-pick-${c.cardNo}`}
                    />
                  ) : null,
              },
            ]
          : []),
        { key: 'no', header: '卡号', cell: (c) => <span className="num">{c.cardNo}</span> },
        { key: 'board', header: '板块', cell: (c) => COST_BOARD_LABELS[c.board] },
        { key: 'name', header: '品名', cell: (c) => <span className="font-semibold">{c.name}</span> },
        { key: 'by', header: '做的人 / 建单人', cell: (c) => `${c.madeByName || '—'} / ${c.createdBy}` },
        { key: 'total', header: '成本（建单时 → 现价）', numeric: true, cell: (c) => <CostDrift base={c.baseTotalCents} current={c.currentTotalCents} /> },
        { key: 'status', header: '状态', cell: statusBadge },
      ]}
    />
  );
}

function CardDetail({ card, onClose, onVoid }: { card: CostCard | null; onClose: () => void; onVoid?: (c: CostCard) => void }) {
  return (
    <Dialog open={!!card} onClose={onClose} title={card ? `${card.cardNo} · ${card.name}` : ''} width="max-w-2xl">
      {card && (
        <div className="space-y-4" data-testid="cc-detail">
          <p className="text-[13px] text-ink-2">
            {COST_BOARD_LABELS[card.board]}
            {card.itemName && ` · 价目项目「${card.itemName}」`}
            {card.madeByName && ` · ${card.madeByName} 做`} · {card.createdBy} 建于 {formatDateTime(card.createdAt)}
            {card.issue && ` · 出单号 ${card.issue.issueNo}`}
          </p>
          {card.voided && (
            <Notice tone="error">
              {card.voided.by} 于 {formatDateTime(card.voided.at)} 作废：{card.voided.reason}
            </Notice>
          )}
          <DataTable
            rows={card.lines}
            rowKey={(l) => l.materialId}
            columns={[
              { key: 'm', header: '原料', cell: (l) => l.materialName },
              { key: 'q', header: '用量', numeric: true, cell: (l) => `${formatQty(l.qtyMilli)} ${l.unit}` },
              { key: 'loss', header: '损耗', numeric: true, cell: (l) => (l.lossBp ? `${(l.lossBp / 100).toFixed(2)}%` : '—') },
              { key: 'p', header: '建单时单价', numeric: true, cell: (l) => (l.costKnown ? unitPriceText(l.unitCostE4, l.unit) : '还没有成本') },
              { key: 'c', header: '金额', numeric: true, cell: (l) => <Money cents={l.lineCents} /> },
              { key: 'np', header: '现在单价', numeric: true, cell: (l) => unitPriceText(l.currentUnitCostE4, l.unit) },
              { key: 'nc', header: '按现价', numeric: true, cell: (l) => <CostDrift base={l.lineCents} current={l.currentLineCents} /> },
            ]}
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="flex items-baseline gap-2">
              <span className="text-[13px] text-ink-2">建单时成本</span>
              <Money cents={card.baseTotalCents} size="key" />
              {card.costIncomplete && <Badge tone="ember">有原料还没有成本</Badge>}
              {card.currentTotalCents !== card.baseTotalCents && (
                <span className="text-[13px] text-ink-2" data-testid="cc-detail-drift">
                  · 按原料现价 <CostDrift base={card.baseTotalCents} current={card.currentTotalCents} />
                </span>
              )}
            </span>
            {onVoid && cardStatus(card) === 'draft' && (
              <Button variant="danger" size="sm" icon={<Trash2 className="size-4" />} onClick={() => onVoid(card)} data-testid="cc-void">
                作废这张卡
              </Button>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
}

const exportHref = (from: string, to: string, issueId?: number) => `/api/erp/cost-cards/export?from=${from}&to=${to}${issueId ? `&issueId=${issueId}` : ''}`;

function IssueList({ issues, date }: { issues: CostCardIssue[]; date: string }) {
  if (issues.length === 0) return null;
  return (
    <Card className="mt-5 p-4">
      <h3 className="mb-2 text-[15px] font-semibold text-ink">出单记录</h3>
      <ul className="divide-y divide-line" data-testid="cc-issues">
        {issues.map((s) => (
          <li key={s.id} className="flex flex-wrap items-center gap-x-4 gap-y-1 py-2 text-[13px]">
            <span className="num font-semibold text-ink">{s.issueNo}</span>
            <span className="text-ink-2">{s.boards.map((b) => COST_BOARD_LABELS[b]).join('、')}</span>
            <span className="text-ink-2">{s.cardCount} 张</span>
            <Money cents={s.totalCents} />
            <span className="text-ink-3">
              {s.issuedBy} · {formatDateTime(s.issuedAt)}
            </span>
            <a className="ml-auto inline-flex items-center gap-1 text-pine hover:underline" href={exportHref(date, date, s.id)} download>
              <Download className="size-4" aria-hidden />
              导出这一单
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function useVoid(onClose: () => void, onDone: () => void) {
  const session = useSession();
  const toast = useToast();
  const [voiding, setVoiding] = useState<CostCard | null>(null);
  const [busy, setBusy] = useState(false);
  const dialog = (
    <ReasonDialog
      open={!!voiding}
      title={voiding ? `作废 ${voiding.cardNo}「${voiding.name}」` : ''}
      description="作废以后这张卡不算进当日汇总，也不能出单；记录留着"
      confirmLabel="作废这张卡"
      danger
      busy={busy}
      testId="cc-void-dialog"
      onClose={() => setVoiding(null)}
      onConfirm={async (reason) => {
        if (!voiding) return;
        setBusy(true);
        const clientKey = uuid();
        try {
          // 带操作编号，先存本机再发：没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废（Codex 审查 #266）
          await sendErpOp({
            key: clientKey,
            type: 'cost_card_void',
            url: `/api/erp/cost-cards/${voiding.id}/void`,
            body: { clientKey, reason },
            summary: `作废成本卡 ${voiding.cardNo}「${voiding.name}」`,
            staffName: session.staff.displayName,
            staffId: session.staff.id,
          });
          setVoiding(null);
          onClose();
          onDone();
        } catch (e) {
          if (e instanceof UncertainError) {
            toast({ tone: 'info', title: '这张卡还不确定作废了没有', body: '请在页面上方「结果待确认」里查回或原样重提，确认以前别另外再作废一次' });
            setVoiding(null);
            // 查回确认后由待确认面板刷新，避免和这里的提前刷新重叠。
            onClose();
          } else toast({ tone: 'error', title: '没作废', body: errorMessage(e) });
        } finally {
          setBusy(false);
        }
      }}
    />
  );
  return { start: setVoiding, dialog };
}

// ───────────────────────── 当日汇总 ─────────────────────────

type Scope = 'mine' | 'dept' | 'all';

function TodayTab({ opts }: { opts: CostCardOptions }) {
  const session = useSession();
  const toast = useToast();
  const qc = useQueryClient();
  const day = useQuery({ queryKey: [...key, 'day', 'today'], queryFn: () => api.get<CostCardDay>('/api/erp/cost-cards/day') });
  const [scope, setScope] = useState<Scope>('all');
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [open, setOpen] = useState<CostCard | null>(null);
  const [issuing, setIssuing] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: key });
  const voider = useVoid(
    () => setOpen(null),
    () => void refresh(),
  );
  const me = session.staff.id;
  const cards = (day.data?.cards ?? []).filter((c) =>
    scope === 'mine' ? c.createdById === me : scope === 'dept' ? c.createdById !== me && (opts.myBoard === null || c.board === opts.myBoard) : true,
  );
  const live = cards.filter((c) => !c.voided);
  const pickedCards = (day.data?.cards ?? []).filter((c) => picked.has(c.id) && cardStatus(c) === 'draft');
  const pickedTotal = pickedCards.reduce((n, c) => n + c.baseTotalCents, 0);

  const issue = async () => {
    if (pickedCards.length === 0) return;
    setIssuing(true);
    const clientKey = uuid();
    try {
      const r = await sendErpOp<{ issue: CostCardIssue }>({
        key: clientKey,
        type: 'cost_card_issue',
        url: '/api/erp/cost-cards/issues',
        body: { clientKey, cardIds: pickedCards.map((c) => c.id).sort((a, b) => a - b) },
        summary: `成本卡出单 · ${pickedCards.length} 张 · ${formatYuan(pickedTotal)}`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: `已出单 ${r.issue.issueNo}`, body: `${r.issue.cardCount} 张，成本 ${formatYuan(r.issue.totalCents)}` });
      setPicked(new Set());
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '这一单还不确定出了没有', body: '请在页面上方「结果待确认」里查回或原样重提' });
        setPicked(new Set());
      } else toast({ tone: 'error', title: '没出单', body: errorMessage(e) });
    } finally {
      setIssuing(false);
      void refresh();
    }
  };

  if (day.isPending) return <Skeleton className="h-64" />;
  if (day.isError && !day.data) return <LoadFailed title="今天的成本卡没取回来" onRetry={() => void day.refetch()} retrying={day.isFetching} />;
  const date = day.data.date;
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <Segmented
          value={scope}
          onChange={setScope}
          ariaLabel="看哪些卡"
          size="sm"
          options={[
            { value: 'mine', label: '我建立的' },
            { value: 'dept', label: opts.myBoard ? `${COST_BOARD_LABELS[opts.myBoard]}他人` : '他人' },
            { value: 'all', label: '全部' },
          ]}
        />
        <span className="text-[13px] text-ink-2">
          营业日 {date} · {live.length} 张 · 合计 <Money cents={live.reduce((n, c) => n + c.baseTotalCents, 0)} />
        </span>
        <a className="ml-auto inline-flex items-center gap-1 text-[13px] text-pine hover:underline" href={exportHref(date, date)} download data-testid="cc-export-day">
          <Download className="size-4" aria-hidden />
          导出今天
        </a>
      </div>
      <CardTable
        testId="cc-today"
        cards={cards}
        picked={picked}
        onPick={(id, on) => {
          const next = new Set(picked);
          if (on) next.add(id);
          else next.delete(id);
          setPicked(next);
        }}
        onOpen={setOpen}
      />
      <div className="mt-4 flex flex-wrap items-center justify-end gap-3">
        <span className="text-[13px] text-ink-2">
          已勾选 {pickedCards.length} 张 · <Money cents={pickedTotal} />
        </span>
        <Button variant="primary" icon={<FileOutput className="size-4" />} loading={issuing} disabled={pickedCards.length === 0} onClick={() => void issue()} data-testid="cc-issue">
          一键出单
        </Button>
      </div>
      {pickedCards.length === 0 && <p className="mt-1 text-right text-[12px] text-ink-3">先勾选没出单的卡（可以跨板块一起出）；出单只记成本，不扣库存</p>}
      <IssueList issues={day.data.issues} date={date} />
      <CardDetail card={open} onClose={() => setOpen(null)} onVoid={(c) => (c.createdById === session.staff.id || opts.canAll ? voider.start(c) : undefined)} />
      {voider.dialog}
    </>
  );
}

// ───────────────────────── 历史 ─────────────────────────

function HistoryTab() {
  const session = useSession();
  const today = session.calendarToday;
  const [from, setFrom] = useState(shiftDate(today, -30));
  const [to, setTo] = useState(today);
  const [date, setDate] = useState<string | null>(null);
  const [open, setOpen] = useState<CostCard | null>(null);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(from) && /^\d{4}-\d{2}-\d{2}$/.test(to) && from <= to;
  const hist = useQuery({
    queryKey: [...key, 'history', from, to],
    queryFn: () => api.get<CostCardHistory>(`/api/erp/cost-cards/history?from=${from}&to=${to}`),
    enabled: valid,
  });
  const days = valid ? hist.data?.days : undefined;
  const chosen = days?.find((day) => day.date === date)?.date ?? days?.[0]?.date ?? null;
  const changeRange = (set: (value: string) => void, value: string) => {
    set(value);
    setDate(null);
    setOpen(null);
  };
  const day = useQuery({
    queryKey: [...key, 'day', chosen],
    queryFn: () => api.get<CostCardDay>(`/api/erp/cost-cards/day?date=${chosen}`),
    enabled: !!chosen,
  });
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="从" htmlFor="cc-from">
          <Input id="cc-from" type="date" value={from} max={to} onChange={(e) => changeRange(setFrom, e.target.value)} />
        </Field>
        <Field label="到" htmlFor="cc-to">
          <Input id="cc-to" type="date" value={to} min={from} onChange={(e) => changeRange(setTo, e.target.value)} />
        </Field>
        {valid && (
          <a className="mb-2 inline-flex items-center gap-1 text-[13px] text-pine hover:underline" href={exportHref(from, to)} download data-testid="cc-export-range">
            <Download className="size-4" aria-hidden />
            导出这段日期
          </a>
        )}
      </div>
      <div className="grid gap-5 md:grid-cols-[14rem_minmax(0,1fr)]">
        <nav aria-label="日期" className="min-w-0">
          {hist.isPending && valid ? (
            <Skeleton className="h-40" />
          ) : hist.isError && !hist.data ? (
            <LoadFailed title="日期没取回来" onRetry={() => void hist.refetch()} retrying={hist.isFetching} />
          ) : !days?.length ? (
            <p className="py-6 text-center text-[13px] text-ink-3">这段日期没有成本卡</p>
          ) : (
            <ul className="space-y-1" data-testid="cc-days">
              {days.map((d) => (
                <li key={d.date}>
                  <button
                    type="button"
                    onClick={() => setDate(d.date)}
                    aria-current={d.date === chosen ? 'date' : undefined}
                    className={cn(
                      'tap relative flex w-full items-center justify-between gap-2 rounded-[10px] px-3 py-2 text-left text-[13px] transition-colors',
                      d.date === chosen ? 'bg-pine-tint text-ink' : 'text-ink-2 hover:bg-paper-2',
                    )}
                  >
                    <span className="num font-semibold">{d.date}</span>
                    <span className="num text-[12px]">
                      {d.count} 张 · {formatYuan(d.totalCents)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </nav>
        <div className="min-w-0">
          {!chosen ? null : day.isPending ? (
            <Skeleton className="h-40" />
          ) : day.isError && !day.data ? (
            <LoadFailed title="这一天的卡没取回来" onRetry={() => void day.refetch()} retrying={day.isFetching} />
          ) : (
            <>
              <div className="mb-3 flex items-center justify-between gap-3">
                <h3 className="text-[15px] font-semibold text-ink">{chosen}</h3>
                <a className="inline-flex items-center gap-1 text-[13px] text-pine hover:underline" href={exportHref(chosen, chosen)} download>
                  <Download className="size-4" aria-hidden />
                  导出这一天
                </a>
              </div>
              <CardTable testId="cc-history" cards={day.data.cards} onOpen={setOpen} />
              <IssueList issues={day.data.issues} date={chosen} />
            </>
          )}
        </div>
      </div>
      <CardDetail card={open} onClose={() => setOpen(null)} />
    </>
  );
}

// ───────────────────────── 第二批：涨跌、原料价格 ─────────────────────────

/** 「原 ¥X → ↑ ¥Y」：现价与建单时一样就只写一个数；涨跌同时写字，不只靠颜色 */
function CostDrift({ base, current }: { base: number; current: number }) {
  if (base === current) return <Money cents={base} />;
  const up = current > base;
  return (
    <span className="inline-flex flex-wrap items-baseline justify-end gap-1" title="原料改价以后按现价自动重算；建单时的成本照旧保留">
      <span className="text-[12px] text-ink-3">
        原 <Money cents={base} />
      </span>
      <span className={cn('inline-flex items-baseline gap-0.5 font-semibold', up ? 'text-clay' : 'text-pine')}>
        {up ? <TrendingUp className="size-3.5 self-center" aria-hidden /> : <TrendingDown className="size-3.5 self-center" aria-hidden />}
        {up ? '涨到' : '降到'} <Money cents={current} />
      </span>
    </span>
  );
}

const PER_HUNDRED = new Set(['g', 'ml', '克', '毫升']);
/** 克、毫升按每 100 写（原型「每 100g / 100ml」），别的按每个库存单位 */
const shelfPriceText = (e4: number | null, unit: string) => (e4 === null ? '还没有成本' : PER_HUNDRED.has(unit) ? `¥${((e4 * 100) / 1_000_000).toFixed(2)}/100${unit}` : unitPriceText(e4, unit));

function ChangeBadge({ oldE4, newE4 }: { oldE4: number | null; newE4: number | null }) {
  const bp = changeBp(oldE4, newE4);
  if (bp === null || bp === 0) return null;
  const up = bp > 0;
  return (
    <Badge tone={up ? 'clay' : 'pine'} icon={up ? <TrendingUp className="size-3.5" aria-hidden /> : <TrendingDown className="size-3.5" aria-hidden />}>
      {up ? '涨' : '降'} {(Math.abs(bp) / 100).toFixed(1)}%
    </Badge>
  );
}

const priceOps = createLocalOps('yuzu.costCardPrices.v1', {
  // 只认改参考价这一种请求（本机存储谁都能改，见 lib/localOps.ts）
  accept: (op) => {
    if (op.method !== 'PUT' || !/^\/api\/erp\/cost-cards\/prices\/\d+$/.test(op.url)) return false;
    const b = op.body as Record<string, unknown> | null;
    const ok = (v: unknown) => v === null || (typeof v === 'number' && Number.isInteger(v) && v >= 0);
    return !!b && Object.keys(b).sort().join(',') === 'clientKey,expectedRefPriceCents,refPriceCents' && b.clientKey === op.key && ok(b.refPriceCents) && ok(b.expectedRefPriceCents);
  },
});

function PricesTab({ canEdit, onChanged }: { canEdit: boolean; onChanged: () => void }) {
  const me = useSession().staff.id;
  const toast = useToast();
  const prices = useQuery({ queryKey: [...key, 'prices'], queryFn: () => api.get<PriceRow[]>('/api/erp/cost-cards/prices') });
  const [term, setTerm] = useState('');
  const [onlyMoved, setOnlyMoved] = useState(false);
  const [open, setOpen] = useState<number | null>(null);
  const pending = priceOps.useOps().filter((op) => op.staffId === me);
  const [resending, setResending] = useState<string | null>(null);
  const rows = useMemo(() => {
    const t = term.trim();
    return (prices.data ?? []).filter((r) => (!t || r.name.includes(t) || r.code.toLowerCase().includes(t.toLowerCase())) && (!onlyMoved || r.changes30d > 0));
  }, [prices.data, term, onlyMoved]);
  const resend = async (op: (typeof pending)[number]) => {
    setResending(op.key);
    try {
      await priceOps.send(op);
      toast({ tone: 'success', title: '参考价已改好', body: op.summary });
      onChanged();
    } catch (e) {
      toast({ tone: e instanceof UncertainError ? 'info' : 'error', title: e instanceof UncertainError ? '还是没收到结果，稍后再重提' : '没改成', body: errorMessage(e) });
    } finally {
      setResending(null);
    }
  };
  if (prices.isPending) return <Skeleton className="h-64" />;
  if (prices.isError && !prices.data) return <LoadFailed title="原料价格没取回来" onRetry={() => void prices.refetch()} retrying={prices.isFetching} />;
  return (
    <>
      {pending.length > 0 && (
        <Notice tone="warning" className="mb-4" data-testid="cc-price-pending">
          <p className="mb-2">下面这几笔改价没收到结果，只能按原内容重提（重提时服务器发现已经改好了，就按改好了算）：</p>
          <ul className="space-y-1">
            {pending.map((op) => (
              <li key={op.key} className="flex flex-wrap items-center gap-2">
                <span>{op.summary}</span>
                <Button size="sm" variant="secondary" loading={resending === op.key} onClick={() => void resend(op)}>
                  按原内容重提
                </Button>
              </li>
            ))}
          </ul>
        </Notice>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <span className="relative min-w-[12rem] flex-1 sm:max-w-xs">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <Input className="pl-8" value={term} onChange={(e) => setTerm(e.target.value)} placeholder="名字或编码" aria-label="搜原料" />
        </span>
        <Segmented
          size="sm"
          ariaLabel="看哪些原料"
          value={onlyMoved ? 'moved' : 'all'}
          onChange={(v) => setOnlyMoved(v === 'moved')}
          options={[
            { value: 'all', label: '全部' },
            { value: 'moved', label: '近 30 天变过价' },
          ]}
        />
        <span className="text-[12.5px] text-ink-3">单价：入库的移动平均成本，没入库过的按参考价折算</span>
      </div>
      <DataTable
        testId="cc-prices"
        rows={rows}
        rowKey={(r) => r.materialId}
        onRowClick={(r) => setOpen(r.materialId)}
        rowLabel={(r) => `看「${r.name}」的价格曲线`}
        rowTestId={(r) => `cc-price-${r.code}`}
        empty={onlyMoved ? '近 30 天没有原料变过价' : '没有找到这样原料'}
        columns={[
          { key: 'name', header: '原料', cell: (r) => <span className="font-semibold">{r.name}</span> },
          { key: 'cat', header: '分类', cell: (r) => r.category || '—' },
          {
            key: 'ref',
            header: '参考价（采购单位）',
            numeric: true,
            cell: (r) => (r.refPriceCents === null ? '—' : `${formatYuan(r.refPriceCents)}/${r.purchaseUnit}`),
          },
          { key: 'unit', header: '折算单价', numeric: true, cell: (r) => shelfPriceText(r.unitCostE4, r.unit) },
          {
            key: 'last',
            header: '最近变价',
            cell: (r) =>
              r.lastChange ? (
                <span className="inline-flex flex-wrap items-center gap-2">
                  <span className="num text-ink-2">{formatDateTime(r.lastChange.at)}</span>
                  <ChangeBadge oldE4={r.lastChange.oldCostE4} newE4={r.lastChange.newCostE4} />
                </span>
              ) : (
                <span className="text-ink-3">没变过</span>
              ),
          },
          { key: 'n', header: '近 30 天', numeric: true, cell: (r) => (r.changes30d ? `${r.changes30d} 次` : '—') },
        ]}
      />
      <PriceDialog materialId={open} canEdit={canEdit} onClose={() => setOpen(null)} onChanged={onChanged} />
    </>
  );
}

/** 价格曲线：阶梯线（价在下一次变之前一直是这个价）。字写在图外面，图按容器拉伸、线宽不缩放（同 CostCardBoard） */
function PriceChart({ points, unit }: { points: PricePoint[]; unit: string }) {
  const pts = points.filter((p): p is PricePoint & { costE4: number } => p.costE4 !== null);
  if (pts.length < 2) return <p className="py-6 text-center text-[13px] text-ink-3">{pts.length === 1 ? '只有一个价，还没有变过' : '还没有价格记录'}</p>;
  const W = 1000;
  const H = 160;
  const t0 = new Date(pts[0]!.at).getTime();
  const t1 = Math.max(new Date(pts.at(-1)!.at).getTime(), t0 + 1);
  const max = Math.max(...pts.map((p) => p.costE4));
  const min = Math.min(...pts.map((p) => p.costE4), 0);
  const x = (at: string) => ((new Date(at).getTime() - t0) / (t1 - t0)) * W;
  const y = (v: number) => 8 + (1 - (v - min) / Math.max(max - min, 1)) * (H - 16);
  let d = '';
  pts.forEach((p, i) => {
    d += i === 0 ? `M${x(p.at)},${y(p.costE4)}` : `H${x(p.at)}V${y(p.costE4)}`;
  });
  const first = pts[0]!;
  const last = pts.at(-1)!;
  return (
    <figure data-testid="cc-price-chart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-32 w-full"
        role="img"
        aria-label={`价格曲线：从 ${shelfPriceText(first.costE4, unit)} 到 ${shelfPriceText(last.costE4, unit)}`}
      >
        <line x1={0} x2={W} y1={H - 1} y2={H - 1} className="stroke-line" strokeWidth={1} vectorEffect="non-scaling-stroke" />
        <path d={d} fill="none" className="stroke-pine" strokeWidth={2} vectorEffect="non-scaling-stroke" />
      </svg>
      <div className="mt-1 flex justify-between gap-3 text-[12px] text-ink-3">
        <span>
          <span className="num">{first.at.slice(0, 10)}</span> {shelfPriceText(first.costE4, unit)}
        </span>
        <span className="text-right">
          <span className="num">{last.at.slice(0, 10)}</span> <span className="font-semibold text-ink">{shelfPriceText(last.costE4, unit)}</span>
        </span>
      </div>
    </figure>
  );
}

function PriceDialog({ materialId, canEdit, onClose, onChanged }: { materialId: number | null; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const session = useSession();
  const toast = useToast();
  const hist = useQuery({
    queryKey: [...key, 'price', materialId],
    queryFn: () => api.get<PriceHistory>(`/api/erp/cost-cards/prices/${materialId}`),
    enabled: materialId !== null,
  });
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  useResetOnOpen(materialId !== null, () => {
    setDraft('');
    setError(null);
  });
  const m = hist.data?.material;
  const save = async () => {
    if (!m) return;
    const cents = draft.trim() === '' ? null : parseYuan(draft);
    if (draft.trim() !== '' && cents === null) return setError('参考价写成金额，如 38.50');
    setError(null);
    setSaving(true);
    try {
      const clientKey = uuid();
      await priceOps.send({
        key: clientKey,
        method: 'PUT',
        url: `/api/erp/cost-cards/prices/${m.materialId}`,
        body: { clientKey, refPriceCents: cents, expectedRefPriceCents: m.refPriceCents },
        summary: `「${m.name}」参考价改成 ${cents === null ? '不设' : `${formatYuan(cents)}/${m.purchaseUnit}`}`,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: '参考价已改好', body: `「${m.name}」的价格浮动记了一条；成本卡按现价重算` });
      setDraft('');
      await hist.refetch();
      onChanged();
    } catch (e) {
      if (e instanceof UncertainError) {
        toast({ tone: 'info', title: '这次改价还不确定改上没有', body: '已存在这台电脑上：在「原料价格」上方按原内容重提' });
        onChanged();
        onClose();
        return;
      }
      setError(errorMessage(e));
    } finally {
      setSaving(false);
    }
  };
  return (
    <Dialog open={materialId !== null} onClose={onClose} title={m ? `${m.name} · 价格浮动` : '价格浮动'} width="max-w-2xl">
      {hist.isPending ? (
        <Skeleton className="h-48" />
      ) : hist.isError && !hist.data ? (
        <LoadFailed title="价格记录没取回来" onRetry={() => void hist.refetch()} retrying={hist.isFetching} />
      ) : m ? (
        <div className="space-y-4" data-testid="cc-price-detail">
          <p className="text-[13px] text-ink-2">
            现在 {shelfPriceText(m.unitCostE4, m.unit)}
            {m.refPriceCents !== null && ` · 参考价 ${formatYuan(m.refPriceCents)}/${m.purchaseUnit}（1 ${m.purchaseUnit} = ${formatQty(m.purchaseFactorMilli)} ${m.unit}）`}
          </p>
          <PriceChart points={hist.data.points} unit={m.unit} />
          <ul className="scroll-thin max-h-48 divide-y divide-line overflow-y-auto overscroll-contain text-[13px]">
            {[...hist.data.points].reverse().map((p, i) => (
              <li key={i} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
                <span className="num text-ink-2">{formatDateTime(p.at)}</span>
                <span className="text-ink">{PRICE_CHANGE_LABELS[p.kind]}</span>
                <span className="num">
                  {p.kind === 'initial' ? '' : `${shelfPriceText(p.oldCostE4, m.unit)} → `}
                  {shelfPriceText(p.costE4, m.unit)}
                </span>
                <ChangeBadge oldE4={p.oldCostE4} newE4={p.costE4} />
                {p.by && <span className="text-ink-3">{p.by}</span>}
              </li>
            ))}
          </ul>
          {canEdit && (
            <div className="border-t border-line pt-4">
              <Field
                label={`改参考价（每${m.purchaseUnit}）`}
                htmlFor="cc-ref-price"
                hint="没入库过的原料按参考价折算单价；入库以后按移动平均成本。改了会记一条价格浮动，成本卡按现价重算，已建的卡保留建单时的成本"
                error={error ?? undefined}
              >
                <span className="flex flex-wrap items-center gap-2">
                  <MoneyInput
                    id="cc-ref-price"
                    value={draft}
                    // 请求在路上时锁住，回来以后清掉的就是这一次提交的那份（R37）
                    disabled={saving}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={m.refPriceCents === null ? '如 38.50' : centsToInput(m.refPriceCents)}
                    className="w-40"
                    data-testid="cc-ref-price"
                  />
                  <Button variant="primary" loading={saving} onClick={() => void save()} data-testid="cc-ref-price-save">
                    改参考价
                  </Button>
                </span>
              </Field>
            </div>
          )}
        </div>
      ) : null}
    </Dialog>
  );
}

// ───────────────────────── 第三批：看板 ─────────────────────────

function BoardTab() {
  const today = useSession().calendarToday;
  // 原型「每日成本涨幅」默认近 14 天
  const [from, setFrom] = useState(shiftDate(today, -13));
  const [to, setTo] = useState(today);
  return (
    <>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <Field label="从" htmlFor="cc-board-from">
          <Input id="cc-board-from" type="date" value={from} max={to} onChange={(e) => setFrom(e.target.value)} />
        </Field>
        <Field label="到" htmlFor="cc-board-to">
          <Input id="cc-board-to" type="date" value={to} min={from} max={today} onChange={(e) => setTo(e.target.value)} />
        </Field>
        <span className="mb-2 text-[12.5px] text-ink-3">金额是建单时的成本（作废的不算）；ERP「库存 → 成本」里也有这一块</span>
      </div>
      <CostCardBoard from={from} to={to} />
    </>
  );
}
