// 成本卡系统第一批（店主 2026-12-06，docs/COST_CARDS.md）：ERP「供应链 → 成本卡」。三个页签：
//   · 建单：左边原料货架（ERP 物料，单价是移动平均成本），点一样加一行、填用量；也可从价目项目的配方带入；选板块与做的人、填品名，出成本；
//   · 当日汇总：今天的卡（我建立的 / 部门他人 / 全部），勾选后一键出单（可跨板块），导出；没出单的卡可作废；
//   · 历史：按日期回溯（左边日期栏：几张、合计），看明细、导出。
// 写入带操作编号，先存本机再发（lib/erpPending）：没收到结果时页面上方「结果待确认」里查回、原样重提或确认作废，不会多建一张、多出一单。

import { useMemo, useState } from 'react';
import { Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Download, FileOutput, Plus, Search, Trash2, X } from 'lucide-react';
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
  type ShelfMaterial,
} from '@shared/cost-cards';
import { formatYuan } from '@shared/money';
import { formatQty } from '@shared/quantity';
import { shiftDate } from '@shared/labels';
import { errorMessage, UncertainError } from '../../lib/api';
import { api } from '../../lib/api';
import { sendErpOp } from '../../lib/erpPending';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { DataTable } from '../../components/DataTable';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { Dialog } from '../../components/Overlay';
import { MilliQtyInput } from '../../components/QtyInput';
import { ReasonDialog } from '../../components/ReasonDialog';
import { SubNav, useSubTabs, type SubTab } from '../../components/SubNav';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Segmented, Select, Skeleton } from '../../components/ui';

const BASE = '/erp/cost-cards';
const TABS: readonly SubTab[] = [
  { key: 'new', label: '建单', testId: 'cc-tab-new' },
  { key: 'today', label: '当日汇总', testId: 'cc-tab-today' },
  { key: 'history', label: '历史', testId: 'cc-tab-history' },
];
const key = ['erp', 'cost-cards'] as const;

/** 每库存单位的单价（元），四位小数去掉多余的 0 */
const unitPriceText = (e4: number | null, unit: string) => (e4 === null ? '还没有成本' : `¥${(e4 / 1_000_000).toFixed(4).replace(/\.?0+$/, '')}/${unit}`);

export function CostCardsPage() {
  const can = useCan();
  const { active, redirect } = useSubTabs(TABS, BASE);
  const allowed = can('costcard.create') || can('costcard.all');
  const opts = useQuery({ queryKey: [...key, 'options'], queryFn: () => api.get<CostCardOptions>('/api/erp/cost-cards/options'), enabled: allowed });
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
          <SubNav tabs={TABS} base={BASE} active={active} label="成本卡的页签" className="mb-5" />
          {opts.isPending ? (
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
          <p className="py-8 text-center text-[13px] text-ink-3">{opts.materials.length === 0 ? '还没有物料：请供应链先在「库存 → 档案」里加原料' : '没有找到这样原料'}</p>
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
            已建 {saved.cardNo}「{saved.name}」，成本 {formatYuan(saved.baseTotalCents)} 元。到「当日汇总」里勾选出单。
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
        { key: 'total', header: '成本', numeric: true, cell: (c) => <Money cents={c.baseTotalCents} /> },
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
            ]}
          />
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span className="flex items-baseline gap-2">
              <span className="text-[13px] text-ink-2">建单时成本</span>
              <Money cents={card.baseTotalCents} size="key" />
              {card.costIncomplete && <Badge tone="ember">有原料还没有成本</Badge>}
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
        summary: `成本卡出单 · ${pickedCards.length} 张 · ${formatYuan(pickedTotal)} 元`,
        staffName: session.staff.displayName,
        staffId: session.staff.id,
      });
      toast({ tone: 'success', title: `已出单 ${r.issue.issueNo}`, body: `${r.issue.cardCount} 张，成本 ${formatYuan(r.issue.totalCents)} 元` });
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
