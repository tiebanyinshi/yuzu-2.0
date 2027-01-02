// 下单新版（OrderDeskPage）的点菜单（F8）：这位客人（这一桌）点过的菜、同组汇总。只画；退菜、催菜、上菜、切换、关都由页面给。
// 8.3.24 照旧版补的（docs/FRONTLINE_ORDER.md 第 8 节）：触屏上也能退菜、催菜、上菜（选中那一行下面三个按钮），切换和关在标题行点。
import type { DiningGroupSummary, DiningReceipt, DiningReceiptLine, DiningReceiptOrder, PendingDish } from '@shared/dining';
import { pickupLabel } from '@shared/dining-meals';
import { formatYuan } from '@shared/money';
import { cn, formatTime } from '../../lib/utils';
import { Money } from '../../components/Money';
import type { useToast } from '../../components/Toast';
import { Kbd } from '../../components/ui';
import { useLatestOnly } from './deskLatest';
import { useRowPick } from './deskRowPick';
import { FLAG_LABELS, FLAGS, type Target } from './orderDeskCart';
import { PART_STATE_LABELS } from './orderDeskRoomSet';

export const STATE_LABELS: Record<DiningReceiptLine['state'], string> = { waiting: '未上', cooking: '制作中', done: '已出餐', served: '已上', voided: '已退' };
/** 点菜单（F8）：看的是谁的、只看没上的还是全部、小票和还没上的菜（标记要用出品单的编号） */
export type Sheet = { t: Target; all: boolean; receipt: DiningReceipt; pending: PendingDish[] };
export type SheetRow = { o: DiningReceiptOrder; line: DiningReceiptLine };

/** 点菜单里列哪几行：只看没上的（未上、制作中、已出餐）或者全部 */
const sheetRowsOf = (sheet: Sheet | null): SheetRow[] =>
  sheet
    ? sheet.receipt.orders.flatMap((o) => o.lines.map((line) => ({ o, line }))).filter((r) => sheet.all || r.line.state === 'waiting' || r.line.state === 'cooking' || r.line.state === 'done')
    : [];

const sheetKey = (t: Target) => (t.kind === 'guest' ? `g${t.g.visitId}` : `t${t.sessionId}`);
/** 催完、上完、退完重取回来：只换内容，看没上的还是全部照员工现在的；这中间关掉了、换了一位的不动，不自己弹回来（内测复盘，2027-01-01） */
export const putSheet = (s: Sheet | null, t: Target, got: Pick<Sheet, 'receipt' | 'pending'>): Sheet | null => (s && sheetKey(s.t) === sheetKey(t) ? { ...s, ...got } : s);

/** 点菜单里选中哪一道：上完了、退了的那道离开这一列以后谁也不选，不拿顶上来的下一道接着做（内测复盘，2027-01-01） */
export function useSheetPick(sheet: Sheet | null, toast: ReturnType<typeof useToast>) {
  const rows = sheetRowsOf(sheet);
  const cur = useRowPick(
    rows.map((r) => r.line.billLineId),
    { scope: sheet && `${sheetKey(sheet.t)}-${sheet.all}`, gone: 'none' },
  );
  return {
    sheetRows: rows,
    sheetPick: cur,
    /** 要动的那一道；没有就说一句（none 是这一列空着时说的） */
    sheetRow: (none: string) => {
      const row = rows[cur.row];
      if (!row) toast({ tone: 'info', ...(rows.length ? { title: '刚才选中的那道菜不在这一列里了', body: '按 ↑ ↓ 选好是哪一道，再按一次' } : { title: none }) });
      return row;
    },
    /** 点菜单连着取了几次，只认最后一次 */
    sheetAsked: useLatestOnly(),
  };
}

const act = 'tap relative flex h-9 items-center gap-1.5 rounded-[10px] border px-3 text-[13px] font-bold';

export function OrderSheet({
  sheet,
  rows,
  cur,
  groupSum,
  onPick,
  onTab,
  onClose,
  onVoid,
  onRush,
  onServe,
}: {
  sheet: Sheet;
  rows: SheetRow[];
  /** 选中第几行；没选中为 -1 */
  cur: number;
  groupSum: DiningGroupSummary | null;
  onPick: (i: number) => void;
  onTab: () => void;
  onClose: () => void;
  onVoid: () => void;
  onRush: () => void;
  onServe: () => void;
}) {
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="order-sheet">
      <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 gap-y-1 border-b border-line bg-pine-tint px-4 py-2">
        <h2 className="text-[15px] font-bold">点菜单 · {sheet.t.kind === 'guest' ? `手牌 ${sheet.t.g.tagCode}` : `桌 ${sheet.t.name}`}</h2>
        <span className="text-[12.5px] text-ink-2">
          {sheet.receipt.guest} · 一共 {sheet.receipt.totals.quantity} 份 · 没上 {sheet.receipt.totals.waiting} 份 · {formatYuan(sheet.receipt.totals.amount)}
        </span>
        <span className="hidden text-[12px] text-ink-3 md:inline">
          <Kbd>Enter</Kbd> 退这道 · <Kbd>C</Kbd> 催单 · <Kbd>S</Kbd> 上菜
        </span>
        <span className="ml-auto flex items-center gap-1.5">
          <button type="button" onClick={onTab} className={cn(act, 'h-8 border-line bg-card text-[12.5px] text-ink-2')} data-testid="sheet-tab">
            <Kbd>Tab</Kbd> {groupSum ? '同组汇总' : sheet.all ? '看全部' : '只看没上的'}
          </button>
          <button type="button" onClick={onClose} className={cn(act, 'h-8 border-line bg-card text-[12.5px] text-ink-2')} data-testid="sheet-close">
            <Kbd>Esc</Kbd> 关
          </button>
        </span>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        {groupSum && (
          <div data-testid="sheet-group">
            <p className="mb-2 px-1 text-[13px] font-semibold">
              同组 {groupSum.members.length} 位 · 一共 {groupSum.quantity} 份 · {formatYuan(groupSum.amount)}
            </p>
            {groupSum.members.map((m) => (
              <div key={m.visitId} className="mb-1.5 rounded-[10px] border border-line px-3 py-2">
                <p className="flex items-baseline gap-2 text-[14px] font-semibold">
                  <span className="num">{m.tagCode}</span>
                  <span className="min-w-0 flex-1 truncate text-[12.5px] font-normal text-ink-3">
                    {m.guest}
                    {m.closed ? ' · 已结账离店' : ''}
                  </span>
                  <span className="num text-[13px] text-ink-2">{m.quantity} 份</span>
                  <Money cents={m.amount} className="w-[84px] text-right font-bold" />
                </p>
                <p className="mt-0.5 text-[12.5px] text-ink-3">{m.lines.length ? m.lines.map((x) => `${x.name} × ${x.quantity}${x.state === 'voided' ? '（已退）' : ''}`).join('，') : '还没点菜'}</p>
              </div>
            ))}
          </div>
        )}
        {!groupSum && !rows.length && <p className="px-1 py-6 text-center text-[13px] text-ink-3">{sheet.all ? '还没点过菜' : '没有还没上的菜；按 Tab 看全部'}</p>}
        {(groupSum ? [] : rows).map((r, i) => {
          const p = sheet.pending.find((x) => x.billLineId === r.line.billLineId);
          const on = i === cur;
          return (
            <div key={r.line.billLineId} className="mb-1.5">
              <button
                type="button"
                onClick={() => onPick(i)}
                aria-pressed={on}
                className={cn('block w-full rounded-[10px] border px-3 py-2 text-left', on ? 'border-yuzu ring-1 ring-yuzu' : 'border-line', r.line.state === 'voided' && 'opacity-60')}
                data-testid={`sheet-${i}`}
              >
                <span className="flex items-baseline gap-2">
                  <span className="min-w-0 flex-1 truncate text-[14px] font-semibold">{r.line.name}</span>
                  <span className="num text-[13px] text-ink-2">× {r.line.quantity}</span>
                  <Money cents={r.line.amount} className="w-[84px] text-right text-[14px] font-bold" />
                  <span className={cn('w-[52px] text-right text-[12.5px] font-semibold', r.line.state === 'served' ? 'text-ink-3' : r.line.state === 'voided' ? 'text-clay' : 'text-pine')}>
                    {STATE_LABELS[r.line.state]}
                  </span>
                </span>
                <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12.5px] text-ink-3">
                  {p &&
                    FLAGS.filter((f) => p[f]).map((f) => (
                      <span key={f} className="rounded-full bg-yuzu-soft px-2 py-0.5 text-[12px] font-semibold text-yuzu-deep">
                        {FLAG_LABELS[f]}
                      </span>
                    ))}
                  {p && p.rushCount > 0 && <span className="font-semibold text-clay">催 {p.rushCount} 次</span>}
                  {/* 包房套餐（2026-12-12 RS4）：套餐里单独出的每一道做到哪、哪几道单独等叫着 */}
                  {p?.parts?.map((x) => (
                    <span key={x.id} className={cn(x.hold && 'font-semibold text-yuzu-deep')} data-testid={`sheet-part-${x.id}`}>
                      {x.name} {x.hold ? '等叫' : PART_STATE_LABELS[x.status]}
                    </span>
                  ))}
                  {r.line.note && <span>{r.line.note}</span>}
                  <span>
                    第 {r.o.seq} 次 · {formatTime(r.o.postedAt)} · {r.o.postedByName}
                    {r.o.pickup ? ` · 取餐号 ${pickupLabel(r.o.pickup.no)}` : ''}
                  </span>
                </span>
              </button>
              {/* 选中那一行下面：触屏点的退菜、催菜、上菜（和 Enter、C、S 一样） */}
              {on && r.line.state !== 'voided' && (
                <div className="mt-1 flex flex-wrap gap-1.5 pl-1" data-testid="sheet-acts">
                  <button type="button" onClick={onVoid} className={cn(act, 'border-clay/40 bg-clay-soft text-clay')} data-testid="sheet-void">
                    <Kbd>Enter</Kbd> 退菜
                  </button>
                  {p && (
                    <button type="button" onClick={onRush} className={cn(act, 'border-line bg-paper-2 text-ink')} data-testid="sheet-rush">
                      <Kbd>C</Kbd> 催菜
                    </button>
                  )}
                  {p?.status === 'done' && (
                    <button type="button" onClick={onServe} className={cn(act, 'border-pine bg-pine text-paper')} data-testid="sheet-serve">
                      <Kbd>S</Kbd> 上菜
                    </button>
                  )}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
