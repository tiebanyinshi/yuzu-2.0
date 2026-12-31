/**
 * 房里点单（水吧、果吧）与零售 / 杂项的点选窗口（店主 2026-12-15「在房间的点单应该可以弹出点单模块的点选操作下单，而不是只能输入菜品名称」，
 * docs/FRONTLINE_ROOMS.md）：左边按分类列出能点的，点一下加一份；右边是这一单，改数量、写每样的口味备注与整单备注，点「下单」。
 * 电脑上照旧能敲：搜索框敲名字或首字母（可以跟数量，如「kl 2」），只对上一样时回车加进去；搜索框空着回车 = 下单，Esc 不点了。
 * iPad 不自动放光标（lib/keysMode.ts）：点选就够，要敲字时点搜索框。
 * 原来右下「问一句」一样一样敲（roomDeskExtras 的 buildCart）的做法由这里取代；下单、挂账的接口与规矩不变。
 */
import { useMemo, useRef, useState } from 'react';
import { Minus, Plus, X } from 'lucide-react';
import { MAX_DISH_NOTE } from '@shared/dining';
import { MAX_ORDER_NOTE } from '@shared/dining-v8115';
import { formatYuan } from '@shared/money';
import { matchesQuery, normalizeQuery } from '@shared/pinyin-initials';
import { EmptyState } from '../../components/EmptyState';
import { Dialog } from '../../components/Overlay';
import { QtyInput } from '../../components/QtyInput';
import { Button, Input } from '../../components/ui';
import { keyed } from '../../lib/keysMode';
import { cn } from '../../lib/utils';
import type { CartLine } from './roomDeskMerge';

/** 能点的一样：分类（点单是菜的小分类，零售是价目分类）；remaining 为限量还剩几份，null 不限 */
export type CartPickItem = { id: number; name: string; price: number; group?: string; remaining?: number | null };
export type CartPickReq = {
  title: string;
  pool: CartPickItem[];
  /** 下单按钮上的字（「下单」「挂到手牌」） */
  confirm: string;
  /** 每样能写口味备注、整单能写备注（点单才有，零售 / 杂项不写） */
  notes?: boolean;
  /** 另一个出口（零售里的「手动金额的杂项」）：点了带着已经点的一起返回，extra 为真 */
  extra?: { label: string; sub: string };
  /** 上次被拒绝、没加上的那一单（防并发 BK17）：打开就放回来，价格照现在的 */
  again?: CartPickResult;
  /** 这里点不了的（要选做法、换菜、称重的）：敲到了写明去哪点，不说「没有找到」 */
  elsewhere?: { names: readonly string[]; where: string };
  /** 这一单不收钱时写的字（果吧免费）：合计、下单按钮照它写，不写原价 */
  freeText?: string;
  /** 合计底下的一句（水吧赠饮：窗口里写的是菜单价） */
  totalNote?: string;
};
export type CartPickResult = { lines: CartLine[]; extra: boolean; orderNote: string };

const MAX_QTY = 99;

/** 敲「可乐 2」「kl*2」：名字或首字母，后面可以跟数量 */
export function parsePick(raw: string): { q: string; qty: number } {
  const m = raw.trim().match(/^(.*?)[\s*×xX]+(\d{1,2})$/);
  return m ? { q: m[1]!.trim(), qty: Math.max(1, Number(m[2])) } : { q: raw.trim(), qty: 1 };
}

/** 加 n 份：同一样合成一行；限量的不超过还剩的，一行最多 99 */
export function addToCart(lines: readonly CartLine[], item: CartPickItem, n: number): CartLine[] {
  const cap = Math.min(MAX_QTY, item.remaining ?? MAX_QTY);
  const same = lines.find((l) => l.id === item.id);
  if (same) return lines.map((l) => (l.id === item.id ? { ...l, qty: Math.min(cap, l.qty + n) } : l));
  return [...lines, { id: item.id, name: item.name, price: item.price, qty: Math.min(cap, Math.max(1, n)), note: '' }];
}

/** 上次没加上的那几样照现在能点的、现在的价格放回来；停用了、卖完了的不放 */
export function cartAgain(again: CartPickResult | undefined, pool: readonly CartPickItem[]): CartLine[] {
  return (again?.lines ?? []).flatMap((l) => {
    const item = pool.find((i) => i.id === l.id);
    const [line] = item && item.remaining !== 0 ? addToCart([], item, l.qty) : [];
    return line ? [{ ...line, note: l.note }] : [];
  });
}

/** 页面里用：pick(要点什么) 打开窗口、等点完；dialog 放进页面里画出来 */
export function useCartPicker() {
  const [req, setReq] = useState<CartPickReq | null>(null);
  const resolver = useRef<((r: CartPickResult | null) => void) | null>(null);
  const seq = useRef(0);
  const pick = (r: CartPickReq) =>
    new Promise<CartPickResult | null>((resolve) => {
      resolver.current?.(null);
      resolver.current = resolve;
      seq.current += 1;
      setReq(r);
    });
  const finish = (res: CartPickResult | null) => {
    const r = resolver.current;
    resolver.current = null;
    setReq(null);
    r?.(res);
  };
  const dialog = req ? <CartPicker key={seq.current} req={req} onDone={finish} /> : null;
  return { pick, dialog };
}

function CartPicker({ req, onDone }: { req: CartPickReq; onDone: (r: CartPickResult | null) => void }) {
  const [lines, setLines] = useState<CartLine[]>(() => cartAgain(req.again, req.pool));
  const [text, setText] = useState('');
  const [group, setGroup] = useState('');
  const [orderNote, setOrderNote] = useState(req.again?.orderNote ?? '');
  const [miss, setMiss] = useState<string | null>(null);
  /** 数量框输了不算数的（QtyInput 的提示）：写在「这一单」底下 */
  const [qtyHint, setQtyHint] = useState<string | null>(null);
  const groups = useMemo(() => [...new Set(req.pool.map((i) => i.group ?? '').filter(Boolean))], [req.pool]);
  const { q, qty } = parsePick(text);
  const shown = q ? req.pool.filter((i) => matchesQuery(normalizeQuery(q), [i.name])) : req.pool.filter((i) => !group || i.group === group);
  const total = lines.reduce((a, l) => a + l.price * l.qty, 0);
  const due = req.freeText ?? formatYuan(total);
  // 要选做法的饮品以前整个不列、搜不到，只说「没有找到」，看着像菜单里没有这一样（试营业前排查，2026-12-31）
  const away = q ? (req.elsewhere?.names ?? []).filter((n) => matchesQuery(normalizeQuery(q), [n])) : [];
  const awayText = away.length ? `「${away.slice(0, 3).join('」「')}」${away.length > 3 ? `等 ${away.length} 样` : ''}${req.elsewhere!.where}` : null;
  const qtyOf = (id: number) => lines.find((l) => l.id === id)?.qty ?? 0;

  const add = (i: CartPickItem, n = 1) => {
    setMiss(null);
    setQtyHint(null);
    setLines((ls) => addToCart(ls, i, n));
  };
  // 数量框先改数、再给提示（QtyInput），这里清掉旧提示不会盖掉新的
  const setQty = (id: number, next: number) => {
    setQtyHint(null);
    setLines((ls) => (next <= 0 ? ls.filter((l) => l.id !== id) : ls.map((l) => (l.id === id ? { ...l, qty: Math.min(MAX_QTY, next) } : l))));
  };
  const setNote = (id: number, note: string) => setLines((ls) => ls.map((l) => (l.id === id ? { ...l, note: note.slice(0, MAX_DISH_NOTE) } : l)));
  const confirm = () => lines.length > 0 && onDone({ lines: lines.map((l) => ({ ...l, note: l.note.trim() })), extra: false, orderNote: orderNote.trim() });
  /** 搜索框回车：只对上一样就加进去；空着回车 = 下单 */
  const enter = () => {
    if (!text.trim()) return confirm();
    if (shown.length === 1) {
      add(shown[0]!, qty);
      setText('');
    } else setMiss(shown.length ? `「${q}」对上 ${shown.length} 样，点一下选` : (awayText ?? `没有找到「${q}」，换个名字或首字母`));
  };

  return (
    <Dialog
      open
      onClose={() => onDone(null)}
      title={req.title}
      description={keyed('点一下加一份；也可以敲名字或首字母（如「kl 2」）回车加，搜索框空着回车下单', '点一下加一份；右边改数量、写备注，点「' + req.confirm + '」')}
      width="max-w-4xl"
      footer={
        <>
          <span className="mr-auto self-center text-[14px] text-ink-2" data-testid="cart-total">
            {lines.length ? (
              <>
                {lines.reduce((a, l) => a + l.qty, 0)} 份 · 合计 <b className="num text-ink">{due}</b>
                {req.totalNote && (
                  <span className="block text-[12px] text-ink-3" data-testid="cart-pick-total-note">
                    {req.totalNote}
                  </span>
                )}
              </>
            ) : (
              '还没点'
            )}
          </span>
          <Button onClick={() => onDone(null)}>不点了</Button>
          {req.extra && (
            <Button onClick={() => onDone({ lines, extra: true, orderNote: '' })} title={req.extra.sub} data-testid="cart-extra">
              {req.extra.label}
            </Button>
          )}
          <Button variant="primary" disabled={!lines.length} onClick={confirm} data-testid="cart-confirm">
            {req.confirm}
            {lines.length ? ` · ${due}` : ''}
          </Button>
        </>
      }
    >
      <div className="grid gap-4 md:grid-cols-[minmax(0,1fr)_18rem]" data-testid="cart-picker">
        <section className="min-w-0" aria-label="能点的">
          <Input
            autoFocus
            value={text}
            onChange={(e) => {
              setText(e.target.value.slice(0, 40));
              setMiss(null);
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;
              e.preventDefault();
              enter();
            }}
            placeholder="敲名字或首字母，可以跟数量"
            aria-label="搜名字或首字母"
            enterKeyHint="done"
            className="mb-2"
            data-testid="cart-search"
          />
          {miss && (
            <p className="mb-2 text-[13px] font-medium text-clay" role="alert" data-testid="cart-miss">
              {miss}
            </p>
          )}
          {!q && groups.length > 1 && (
            <div className="mb-2 flex flex-wrap gap-1.5" data-testid="cart-groups">
              {['', ...groups].map((g) => (
                <button
                  key={g || '*'}
                  type="button"
                  onClick={() => setGroup(g)}
                  aria-pressed={g === group}
                  className={cn(
                    'tap relative h-9 touch-manipulation rounded-full border px-3.5 text-[13px] font-semibold',
                    g === group ? 'border-pine bg-pine-tint text-ink' : 'border-line bg-paper-2 text-ink-2',
                  )}
                >
                  {g || '全部'}
                </button>
              ))}
            </div>
          )}
          {shown.length === 0 ? (
            <EmptyState
              art="search"
              title={q ? `没有对得上「${q}」的` : '这一类没有能点的'}
              description={awayText ?? (q ? '换个名字或首字母；清掉搜索框看全部' : undefined)}
              className="py-6"
              testId="cart-empty"
            />
          ) : (
            <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3">
              {shown.map((i) => {
                const n = qtyOf(i.id);
                const full = i.remaining != null && n >= i.remaining;
                return (
                  <li key={i.id}>
                    <button
                      type="button"
                      onClick={() => add(i)}
                      disabled={full || n >= MAX_QTY}
                      className={cn(
                        'tap relative flex h-full min-h-16 w-full touch-manipulation flex-col items-start gap-0.5 rounded-lg border px-3 py-2 text-left transition-[border-color,background-color]',
                        n ? 'border-pine bg-pine-soft' : 'border-line bg-card hover:border-pine',
                        full && 'cursor-not-allowed opacity-60',
                      )}
                      data-testid={`cart-pick-${i.id}`}
                    >
                      <span className="pr-7 text-[14px] font-semibold text-ink">{i.name}</span>
                      <span className="text-[12.5px] text-ink-3">
                        {formatYuan(i.price)}
                        {i.remaining != null && ` · 还剩 ${i.remaining}`}
                      </span>
                      {n > 0 && <span className="num absolute top-1.5 right-1.5 rounded-full bg-pine px-2 text-[12px] font-bold text-paper">×{n}</span>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        <aside className="min-w-0 rounded-[14px] border border-line bg-paper-2 p-3" aria-label="这一单" data-testid="cart-lines">
          <h3 className="text-[13px] font-bold">这一单</h3>
          {req.again && (
            <p className="mt-1 text-[12.5px] text-yuzu-deep" data-testid="cart-again">
              上次没加上的放回来了，核对一下再{req.confirm}
              {req.again.extra ? '；手动金额的杂项要重新填' : ''}
            </p>
          )}
          {lines.length === 0 ? (
            <p className="mt-2 text-[12.5px] text-ink-3">点左边的加进来</p>
          ) : (
            <ul className="mt-2 space-y-2">
              {lines.map((l) => {
                const item = req.pool.find((i) => i.id === l.id);
                const cap = Math.min(MAX_QTY, item?.remaining ?? MAX_QTY);
                return (
                  <li key={l.id} className="rounded-lg border border-line bg-card px-2.5 py-2" data-testid={`cart-line-${l.id}`}>
                    <div className="flex items-center gap-1.5">
                      <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold">{l.name}</span>
                      <button
                        type="button"
                        onClick={() => setQty(l.id, 0)}
                        aria-label={`删掉 ${l.name}`}
                        className="tap relative grid size-8 touch-manipulation place-items-center rounded-full text-ink-3 hover:bg-paper-3"
                        data-testid={`cart-remove-${l.id}`}
                      >
                        <X className="size-4" aria-hidden />
                      </button>
                    </div>
                    <div className="mt-1 flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setQty(l.id, l.qty - 1)}
                        aria-label={`${l.name} 少一份`}
                        className="tap relative grid size-9 touch-manipulation place-items-center rounded-full border border-line bg-paper-2"
                        data-testid={`cart-minus-${l.id}`}
                      >
                        <Minus className="size-4" aria-hidden />
                      </button>
                      <QtyInput
                        value={l.qty}
                        max={cap}
                        onChange={(n) => setQty(l.id, n)}
                        onHint={setQtyHint}
                        label={`${l.name} 的数量`}
                        className="h-9 w-12 rounded-lg text-[15px]"
                        testId={`cart-qty-${l.id}`}
                      />
                      <button
                        type="button"
                        onClick={() => setQty(l.id, Math.min(cap, l.qty + 1))}
                        disabled={l.qty >= cap}
                        aria-label={`${l.name} 多一份`}
                        className="tap relative grid size-9 touch-manipulation place-items-center rounded-full border border-line bg-paper-2 disabled:opacity-50"
                        data-testid={`cart-plus-${l.id}`}
                      >
                        <Plus className="size-4" aria-hidden />
                      </button>
                      <span className="num ml-auto text-[13px] text-ink-2">{formatYuan(l.price * l.qty)}</span>
                    </div>
                    {req.notes && (
                      <Input
                        value={l.note}
                        onChange={(e) => setNote(l.id, e.target.value)}
                        maxLength={MAX_DISH_NOTE}
                        placeholder="备注：少冰、去籽……（印在出品单上）"
                        aria-label={`${l.name} 的备注`}
                        className="mt-1.5 h-9 text-[13px]"
                        data-testid={`cart-note-${l.id}`}
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {qtyHint && (
            <p className="mt-2 text-[12.5px] font-medium text-clay" role="alert" data-testid="cart-qty-hint">
              {qtyHint}
            </p>
          )}
          {req.notes && lines.length > 0 && (
            <label className="mt-3 block text-[12.5px] text-ink-3">
              整单备注（印在这一单每一样的出品单上）
              <Input
                value={orderNote}
                onChange={(e) => setOrderNote(e.target.value.slice(0, MAX_ORDER_NOTE))}
                maxLength={MAX_ORDER_NOTE}
                placeholder="整单备注"
                className="mt-1 h-9 text-[13px]"
                data-testid="cart-order-note"
              />
            </label>
          )}
        </aside>
      </div>
    </Dialog>
  );
}
