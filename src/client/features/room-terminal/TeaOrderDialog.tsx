// 包房终端第 2 批 · 茶水点单（店主 2026-12-10，docs/ROOM_TERMINAL.md 第 10 节）：就是房态点单——挂到这间房客人的手牌上、出品单送水吧 / 果吧。
// 只列这间房开放的出品口、门店配置能点的分类里不用选规格与必选做法的（与房态中心就地点单同一个范围）；终端上不撤单（到前台）。
// 下单走 terminalOps（结果待确认）：确认时把合计与手牌后两位写在按钮上，没收到结果的只能原样重提，确认前不能再点。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { CupSoda, Minus, Plus, X } from 'lucide-react';
import { MAX_ORDER_NOTE } from '@shared/dining-v8115';
import { formatYuan } from '@shared/money';
import { MAX_ROOM_ORDER_LINES, ROOM_ORDER_OUTLET_LABELS, type RoomOrderOutlet } from '@shared/room-orders';
import type { TerminalOrderMenu } from '@shared/room-terminal';
import { api, errorMessage } from '../../lib/api';
import { cn, formatTime } from '../../lib/utils';
import { Badge, Button, Field, Input, Notice, Spinner } from '../../components/ui';
import { Dialog } from '../../components/Overlay';
import { LoadFailed } from '../../components/LoadFailed';
import { QtyInput } from '../../components/QtyInput';

type Cart = Record<number, number>;

export function TeaOrderDialog({
  open,
  blocked,
  onClose,
  onSubmit,
}: {
  open: boolean;
  /** 正在发、或者有没确认的点单：不能再点 */
  blocked: boolean;
  onClose: () => void;
  onSubmit: (outlet: RoomOrderOutlet, lines: { itemId: number; quantity: number }[], orderNote: string, total: number) => Promise<boolean>;
}) {
  const [menu, setMenu] = useState<TerminalOrderMenu | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [outlet, setOutlet] = useState<RoomOrderOutlet>('water');
  const [category, setCategory] = useState<string | null>(null);
  const [cart, setCart] = useState<Cart>({});
  const [note, setNote] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const m = await api.get<TerminalOrderMenu>('/api/room-terminal/order-menu');
      setMenu(m);
      setOutlet((o) => (m.outlets.includes(o) ? o : (m.outlets[0] ?? 'water')));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);
  useEffect(() => {
    if (!open) return;
    setCart({});
    setNote('');
    setHint(null);
    setCategory(null);
    void load();
  }, [open, load]);

  const dishes = useMemo(() => (menu?.dishes ?? []).filter((d) => d.outlet === outlet), [menu, outlet]);
  const categories = useMemo(() => [...new Set(dishes.map((d) => d.category))], [dishes]);
  const shown = category && categories.includes(category) ? dishes.filter((d) => d.category === category) : dishes;
  const picked = dishes.filter((d) => (cart[d.id] ?? 0) > 0);
  const total = picked.reduce((n, d) => n + d.price * cart[d.id]!, 0);
  const count = picked.reduce((n, d) => n + cart[d.id]!, 0);

  const setQty = (id: number, q: number) => setCart((c) => ({ ...c, [id]: q }));
  const add = (id: number, remaining: number | null) => {
    const q = (cart[id] ?? 0) + 1;
    if (!cart[id] && picked.length >= MAX_ROOM_ORDER_LINES) return setHint(`一次最多点 ${MAX_ROOM_ORDER_LINES} 样，先下这一单`);
    if (remaining !== null && q > remaining) return setHint(`只剩 ${remaining} 份了`);
    setHint(null);
    setQty(id, q);
  };
  const switchOutlet = (o: RoomOrderOutlet) => {
    setOutlet(o);
    setCategory(null);
    setCart({});
    setHint(null);
  };

  const noGuest = menu !== null && menu.tagHint === null;
  const closed = menu !== null && menu.outlets.length === 0;
  const submit = async () => {
    if (!picked.length || busy) return;
    setBusy(true);
    const ok = await onSubmit(
      outlet,
      picked.map((d) => ({ itemId: d.id, quantity: cart[d.id]! })),
      note.trim(),
      total,
    );
    setBusy(false);
    if (ok) onClose();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="茶水点单"
      description="记到客人手牌上，出品单送到水吧 / 果吧，前台结账；点错了请找前台撤单"
      width="max-w-[1120px]"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            不点了
          </Button>
          <Button variant="primary" loading={busy} disabled={!picked.length || blocked || noGuest || closed} onClick={() => void submit()} data-testid="rt-order-confirm">
            {picked.length ? `下单 ${count} 份 · ${formatYuan(total)} 记到手牌 ${menu?.tagHint ?? ''}` : '先点几样'}
          </Button>
        </>
      }
    >
      {error && !menu ? (
        <LoadFailed title="菜单没取到" onRetry={() => void load()} retrying={loading}>
          {error}
        </LoadFailed>
      ) : !menu ? (
        <Spinner className="size-5" />
      ) : closed ? (
        <Notice tone="warning" title="这间房没有开放茶水点单">
          店长可以在后台「房态中心房型」里打开；现在要茶水请用「呼叫服务 → 水吧」。
        </Notice>
      ) : (
        <div className="space-y-3" data-testid="rt-order">
          {noGuest && <Notice tone="warning">房里现在没有客人（或客人已结账），不能点单。</Notice>}
          {blocked && <Notice tone="warning">上一单还没确认，请先在上方「结果待确认」里原样重新提交核对。</Notice>}
          <div className="grid min-h-0 grid-cols-1 gap-4 md:grid-cols-[minmax(0,1fr)_320px]">
            <section className="min-w-0">
              <div className="flex flex-wrap gap-2" role="tablist" aria-label="出品口">
                {menu.outlets.map((o) => (
                  <button
                    key={o}
                    type="button"
                    role="tab"
                    aria-selected={outlet === o}
                    onClick={() => switchOutlet(o)}
                    className={cn('tap relative h-11 touch-manipulation rounded-md border px-5 text-[15px] font-semibold', outlet === o ? 'border-pine bg-pine-tint text-pine' : 'border-line bg-card')}
                    data-testid={`rt-outlet-${o}`}
                  >
                    {ROOM_ORDER_OUTLET_LABELS[o]}
                  </button>
                ))}
              </div>
              {categories.length > 1 && (
                <div className="mt-3 flex flex-wrap gap-1.5" aria-label="分类">
                  {[null, ...categories].map((c) => (
                    <button
                      key={c ?? '全部'}
                      type="button"
                      aria-pressed={(category ?? null) === c}
                      onClick={() => setCategory(c)}
                      className={cn('tap relative h-9 touch-manipulation rounded-full px-3.5 text-[13px] font-semibold', (category ?? null) === c ? 'bg-ink text-paper' : 'bg-paper-2 text-ink-2')}
                    >
                      {c ?? '全部'}
                    </button>
                  ))}
                </div>
              )}
              {shown.length === 0 ? (
                <p className="mt-6 text-[13px] text-ink-3">{ROOM_ORDER_OUTLET_LABELS[outlet]}现在没有能在终端上点的。要选规格、做法的请呼叫水吧。</p>
              ) : (
                <ul className="mt-3 grid grid-cols-2 gap-2 lg:grid-cols-3">
                  {shown.map((d) => {
                    const sold = d.remaining === 0;
                    const q = cart[d.id] ?? 0;
                    return (
                      <li key={d.id}>
                        <button
                          type="button"
                          disabled={sold || noGuest}
                          onClick={() => add(d.id, d.remaining)}
                          className={cn(
                            'tap relative flex h-20 w-full touch-manipulation flex-col justify-between rounded-md border px-3 py-2.5 text-left transition-colors disabled:opacity-50',
                            q > 0 ? 'border-pine bg-pine-tint' : 'border-line bg-card hover:border-ink-4',
                          )}
                          data-testid={`rt-dish-${d.id}`}
                        >
                          <span className="flex items-start justify-between gap-2">
                            <span className="text-[15px] font-semibold">{d.name}</span>
                            {q > 0 && <Badge tone="pine">×{q}</Badge>}
                          </span>
                          <span className="flex items-center justify-between text-[13px] text-ink-3">
                            <span className="num">{formatYuan(d.price)}</span>
                            {sold ? <span>沽清</span> : d.remaining !== null ? <span>剩 {d.remaining}</span> : null}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>

            <aside className="flex min-w-0 flex-col rounded-md border border-line bg-paper-2 p-3" aria-label="已点">
              <h3 className="flex items-center gap-1.5 text-[14px] font-semibold">
                <CupSoda className="size-4" aria-hidden />
                已点 · {ROOM_ORDER_OUTLET_LABELS[outlet]}
              </h3>
              {picked.length === 0 ? (
                <p className="mt-3 text-[13px] text-ink-3">点左边的加进来。</p>
              ) : (
                <ul className="mt-2 space-y-2" data-testid="rt-order-cart">
                  {picked.map((d) => (
                    <li key={d.id} className="rounded-md bg-card px-2.5 py-2 text-[14px]">
                      <span className="block font-semibold leading-snug">{d.name}</span>
                      <span className="mt-1.5 flex items-center justify-between gap-2">
                        <span className="num text-[13px] text-ink-2">{formatYuan(d.price * cart[d.id]!)}</span>
                        <span className="flex items-center gap-1">
                          <span className="flex items-center rounded-md border border-line bg-card">
                            <button
                              type="button"
                              aria-label={`减少 ${d.name}`}
                              onClick={() => setQty(d.id, cart[d.id]! - 1)}
                              className="tap relative flex size-10 items-center justify-center text-ink-2 hover:text-ink"
                            >
                              <Minus className="size-4" aria-hidden />
                            </button>
                            <QtyInput
                              value={cart[d.id]!}
                              max={d.remaining ?? 99}
                              onChange={(n) => setQty(d.id, n)}
                              onHint={setHint}
                              label={`${d.name} 的份数`}
                              className="h-10 w-10 text-[15px]"
                              testId={`rt-qty-${d.id}`}
                            />
                            <button
                              type="button"
                              aria-label={`增加 ${d.name}`}
                              onClick={() => add(d.id, d.remaining)}
                              className="tap relative flex size-10 items-center justify-center text-ink-2 hover:text-ink"
                            >
                              <Plus className="size-4" aria-hidden />
                            </button>
                          </span>
                          <Button size="sm" variant="ghost" aria-label={`不要 ${d.name}`} icon={<X className="size-4" aria-hidden />} onClick={() => setQty(d.id, 0)} />
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {hint && (
                <p className="mt-2 text-[12.5px] text-ember-deep" role="status">
                  {hint}
                </p>
              )}
              <Field label="整单备注（选填）" htmlFor="rt-order-note" className="mt-3">
                <Input id="rt-order-note" value={note} maxLength={MAX_ORDER_NOTE} placeholder="如：少冰、快一点" onChange={(e) => setNote(e.target.value)} />
              </Field>
              <p className="mt-3 flex items-baseline justify-between border-t border-line pt-2 text-[14px]">
                <span className="text-ink-3">合计</span>
                <span className="num text-[18px] font-bold" data-testid="rt-order-total">
                  {formatYuan(total)}
                </span>
              </p>
              <p className="mt-1 text-[12.5px] text-ink-3">记到手牌 {menu.tagHint ?? '—'}</p>
            </aside>
          </div>

          {menu.orders.length > 0 && (
            <section aria-label="本房点过的">
              <h3 className="pb-1.5 text-[13px] font-semibold text-ink-3">本房点过的</h3>
              <ul className="space-y-1.5" data-testid="rt-order-history">
                {menu.orders.map((o) => (
                  <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md bg-paper-2 px-3 py-2 text-[13px]">
                    <span>
                      <span className="font-semibold">{ROOM_ORDER_OUTLET_LABELS[o.outlet]}</span>
                      <span className="text-ink-3"> · {formatTime(o.createdAt)} · </span>
                      {o.lines.map((l, i) => (
                        <span key={i} className={cn(l.voided && 'text-ink-4 line-through')}>
                          {i > 0 ? '、' : ''}
                          {l.name}×{l.quantity}
                        </span>
                      ))}
                    </span>
                    <span className="num font-semibold">{formatYuan(o.total)}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}
    </Dialog>
  );
}
