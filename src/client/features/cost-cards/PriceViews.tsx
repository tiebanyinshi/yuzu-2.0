// 「填单换价」与「价格浮动」（照样稿；外联部与管理者用）：原料价格表——新增原料、点价格直接改、删除原料；
// 每次改价留一条流水（谁、什么时候、原价、现价），成本卡按现价自动重算；价格浮动看每样原料的价格曲线与每次变更。

import { useMemo, useState } from 'react';
import {
  COST_BOARD_LABELS,
  COST_BOARDS,
  itemLineCents,
  itemRefCents,
  MAX_ITEM_NAME,
  MAX_PACK,
  MAX_PC_LABEL,
  MAX_PRICE_CENTS,
  MAX_SIZE_MILLI,
  milliText,
  refUnitOf,
  yuanText,
  type CostBoard,
  type CostItem,
  type CostPriceChange,
  type CostPriceResult,
  type CostUnit,
} from '@shared/cost-cards';
import { parseYuan } from '@shared/money';
import { parseQty } from '@shared/quantity';
import { LoadFailed } from '../../components/LoadFailed';
import { cn, uuid } from '../../lib/utils';
import { failText, useCc, writeOp } from './cc-context';
import { LineChart } from './cc-chart';
import { BoardPill, ConfirmModal, Ic, Modal, useHost, yuan } from './cc-kit';

type PricesQuery = { data?: CostPriceChange[]; isPending: boolean; isError: boolean; isFetching: boolean; refetch: () => unknown };

/** 采购规格：¥60.00 / 斤（500克）；按件、一件一个采购单位的只写采购价 */
function specText(it: CostItem): string {
  const head = `¥${yuanText(it.priceCents)} / ${it.pack}`;
  if (it.unit === 'pc') return it.sizeMilli === 1000 ? head : `${head}（${milliText(it.sizeMilli)}${it.pcLabel || '个'}）`;
  const big = it.sizeMilli >= 1_000_000 && it.sizeMilli % 1000 === 0;
  const size = big ? `${milliText(it.sizeMilli / 1000)}${it.unit === 'g' ? 'kg' : 'L'}` : `${milliText(it.sizeMilli)}${it.unit === 'g' ? '克' : '毫升'}`;
  return `${head}（${size}）`;
}

/** 折算单价：¥12.00 / 100g */
const convText = (it: CostItem) => `¥${yuanText(itemRefCents(it))} / ${refUnitOf(it)}`;

/** 涨跌幅（一位小数的百分数）：原价是 0 时按 1 分算（样稿的写法） */
const pctText = (from: number, to: number) => (((to - from) / (from || 1)) * 100).toFixed(1);

/** 每样原料的换价流水（按时间先后） */
function historyOf(changes: readonly CostPriceChange[]): Map<number, CostPriceChange[]> {
  const map = new Map<number, CostPriceChange[]>();
  for (const c of changes) map.set(c.itemId, [...(map.get(c.itemId) ?? []), c]);
  return map;
}

/** 原料价格表的排序照样稿：板块按样稿的顺序（餐饮、康美、每日用品、娱乐），同板块按名称的字符编码 */
const PRICE_ORDER: readonly CostBoard[] = ['dining', 'kangmei', 'daily', 'ent'];

export function PriceView({ prices, defaultBoard }: { prices: PricesQuery; defaultBoard: CostBoard }) {
  const cc = useCc();
  const host = useHost();
  const [filter, setFilter] = useState<CostBoard | 'all'>('all');
  const [query, setQuery] = useState('');
  const [editing, setEditing] = useState<{ id: number; value: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const [flash, setFlash] = useState<{ id: number; n: number } | null>(null);
  const hist = useMemo(() => historyOf(prices.data ?? []), [prices.data]);
  const q = query.trim().toLowerCase();
  const list = cc.items
    .filter((i) => (filter === 'all' || i.board === filter) && (!q || i.name.toLowerCase().includes(q)))
    .sort((a, b) => PRICE_ORDER.indexOf(a.board) - PRICE_ORDER.indexOf(b.board) || (a.name > b.name ? 1 : a.name < b.name ? -1 : a.id - b.id));

  const save = async (it: CostItem) => {
    if (!editing || saving) return;
    const cents = parseYuan(editing.value);
    if (cents === null || cents > MAX_PRICE_CENTS) return host.toast('请输入正确的价格', 'info');
    if (cents === it.priceCents) return setEditing(null);
    setSaving(true);
    try {
      const r = await writeOp<CostPriceResult>(cc, {
        type: 'cost_item_price',
        method: 'PUT',
        url: `/api/erp/cost-cards/items/${it.id}/price`,
        body: { clientKey: uuid(), priceCents: cents, expectedPriceCents: it.priceCents },
        summary: `${COST_BOARD_LABELS[it.board]} · ${it.name} ¥${yuanText(it.priceCents)} → ¥${yuanText(cents)}`,
      });
      setEditing(null);
      setFlash({ id: it.id, n: Date.now() });
      host.toast(`${it.name} ¥${yuanText(it.priceCents)} → ¥${yuanText(cents)}，已记入价格浮动${r.cards ? `，${r.cards} 张成本卡已重算` : ''}`, 'ok');
    } catch (e) {
      host.toast(failText(e, '这次换价'), 'info');
    } finally {
      setSaving(false);
      void cc.refresh();
    }
  };

  const remove = (it: CostItem) =>
    host.open(
      <ConfirmModal
        title="删除原料？"
        text={`「${it.name}」删除后货架上不再出现；已经建好的成本卡里，这一项按删除前的价格保留。`}
        okText="删除"
        onOk={() => {
          writeOp(cc, { type: 'cost_item_delete', url: `/api/erp/cost-cards/items/${it.id}/delete`, body: { clientKey: uuid() }, summary: `删除原料 · ${it.name}` })
            .then(() => {
              setEditing(null);
              host.toast('已删除原料', 'info');
            })
            .catch((e: unknown) => host.toast(failText(e, '删除原料'), 'info'))
            .finally(() => void cc.refresh());
        }}
      />,
    );

  return (
    <section className="view on" data-testid="cc-view-price">
      <div className="page-head">
        <h1 className="page-title">
          填单换价 <span className="sep" /> <span className="lite">供应链只做两件事：新增原料、改价格</span>
        </h1>
        <div className="head-acts">
          <div className="filter-chips">
            {(['all', ...COST_BOARDS] as const).map((b) => (
              <button key={b} type="button" className={cn('fchip', filter === b && 'on')} aria-pressed={filter === b} onClick={() => setFilter(b)}>
                {b === 'all' ? '全部板块' : COST_BOARD_LABELS[b]}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="banner">
        <div className="ic">
          <Ic n="tag" />
        </div>
        <div>
          <h3>按「斤」录入采购价，系统自动折算每 100g 单价</h3>
          <p>每次换价都会留一条流水，业务部门那边的成本卡自动跟着变</p>
        </div>
        <div className="acts">
          <button type="button" className="btn soft" onClick={() => cc.go('hist')}>
            <Ic n="trend" w={2} />
            价格浮动记录 <span className="cc-hbadge">{prices.data?.length ?? 0}</span>
          </button>
        </div>
      </div>
      <div className="price-panel">
        <div className="price-tools">
          <div className="panel-title cc-fs135">
            原料价格表 <span className="cnt">{list.length}</span>
          </div>
          <div className="search">
            <Ic n="search" w={2} />
            <input type="text" placeholder="搜索原料" aria-label="搜索原料" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
          <button type="button" className="btn primary sm cc-ml6" onClick={() => host.open(<AddItemModal defaultBoard={defaultBoard} />)} data-testid="cc-add-item">
            <Ic n="plus" w={2.2} />
            新增原料
          </button>
        </div>
        <div className="ptable-wrap">
          <table className="ptable">
            <thead>
              <tr>
                <th>原料</th>
                <th>板块</th>
                <th>采购规格</th>
                <th className="cc-right">采购价</th>
                <th className="cc-right">折算单价</th>
                <th className="cc-right">近期涨跌</th>
                <th className="cc-right">更新时间</th>
              </tr>
            </thead>
            <tbody>
              {list.length ? (
                list.map((it) => {
                  const h = hist.get(it.id) ?? [];
                  const last = h[h.length - 1];
                  const isEditing = editing?.id === it.id;
                  const flashing = flash?.id === it.id;
                  return (
                    <tr key={flashing ? `${it.id}-${flash.n}` : it.id} className={cn(flashing && 'flash')} data-testid="cc-price-row">
                      <td>
                        <div className="pn">
                          <b>{it.name}</b>
                          <i>{h.length ? `${h.length} 次调价` : '暂无调价'}</i>
                        </div>
                      </td>
                      <td>
                        <BoardPill board={it.board} />
                      </td>
                      <td className="pspec">{specText(it)}</td>
                      <td className="pcell">
                        {isEditing ? (
                          <div className="inline-edit">
                            <input
                              autoFocus
                              onFocus={(e) => e.target.select()}
                              value={editing.value}
                              inputMode="decimal"
                              aria-label={`${it.name}的采购价`}
                              onChange={(e) => setEditing({ id: it.id, value: e.target.value })}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  void save(it);
                                } else if (e.key === 'Escape') setEditing(null);
                              }}
                              data-testid="cc-price-input"
                            />
                            <span className="u">元/{it.pack}</span>
                            <button type="button" className="ok" aria-label="保存" disabled={saving} onClick={() => void save(it)} data-testid="cc-price-save">
                              <Ic n="check" w={2.6} />
                            </button>
                            <button type="button" className="no" aria-label="取消" onClick={() => setEditing(null)}>
                              <Ic n="close" w={2.4} />
                            </button>
                            <button type="button" className="del" title="删除" aria-label={`删除${it.name}`} onClick={() => remove(it)}>
                              <Ic n="trash" w={2} />
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            className="price-btn"
                            onClick={() =>
                              setEditing({
                                id: it.id,
                                value: yuanText(it.priceCents)
                                  .replace(/\.00$/, '')
                                  .replace(/(\.\d)0$/, '$1'),
                              })
                            }
                            data-testid="cc-price-edit"
                          >
                            ¥{yuanText(it.priceCents)}
                            <Ic n="edit" w={2} />
                          </button>
                        )}
                      </td>
                      <td className="pconv">{convText(it)}</td>
                      <td className="pdelta cc-right">
                        {last ? (
                          <span className={cn('pdelta', last.toCents >= last.fromCents ? 'up' : 'down')}>
                            {last.toCents >= last.fromCents ? '↑ +' : '↓ '}
                            {pctText(last.fromCents, last.toCents)}%
                          </span>
                        ) : (
                          <span className="pdelta flat">—</span>
                        )}
                      </td>
                      <td className="pupd">{cc.fmt.short(it.priceChangedAt)}</td>
                    </tr>
                  );
                })
              ) : (
                <tr>
                  <td colSpan={7} className="cc-none">
                    {cc.items.length ? '没有匹配的原料' : '还没有原料，点右上角「新增原料」'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {prices.isError && !prices.data ? <LoadFailed title="换价流水没读出来" onRetry={() => void prices.refetch()} retrying={prices.isFetching} className="cc-loadfail" /> : null}
      </div>
    </section>
  );
}

/** 新增原料（样稿的 openAddItem） */
function AddItemModal({ defaultBoard }: { defaultBoard: CostBoard }) {
  const cc = useCc();
  const host = useHost();
  const [f, setF] = useState({ name: '', board: defaultBoard, unit: 'g' as CostUnit, pack: '斤', size: '500', price: '', pcLabel: '' });
  const [saving, setSaving] = useState(false);
  const set = (patch: Partial<typeof f>) => setF((v) => ({ ...v, ...patch }));
  const sizeMilli = parseQty(f.size, 3) ?? 0;
  const priceCents = parseYuan(f.price) ?? 0;
  const preview =
    sizeMilli > 0
      ? f.unit === 'pc'
        ? `折算：约 ¥${yuanText(itemLineCents(1000, priceCents, sizeMilli))} / ${f.pcLabel || '件'}`
        : `折算：¥${yuanText(itemLineCents(100_000, priceCents, sizeMilli))} / 100${f.unit}（按 ${f.pack || '斤'} / ${f.size.trim()}${f.unit === 'g' ? '克' : '毫升'} 录入自动折算）`
      : '填写采购价后自动显示折算单价';

  const save = async () => {
    const name = f.name.trim();
    const cents = parseYuan(f.price);
    const size = parseQty(f.size, 3);
    if (!name) return host.toast('请填写原料名称', 'info');
    if (cents === null || cents > MAX_PRICE_CENTS) return host.toast('请填写正确的采购价', 'info');
    if (!size || size > MAX_SIZE_MILLI) return host.toast('请填写每采购单位含量', 'info');
    setSaving(true);
    try {
      await writeOp(cc, {
        type: 'cost_item',
        url: '/api/erp/cost-cards/items',
        body: {
          clientKey: uuid(),
          board: f.board,
          name,
          unit: f.unit,
          pack: f.pack.trim() || '件',
          sizeMilli: size,
          priceCents: cents,
          pcLabel: f.unit === 'pc' ? f.pcLabel.trim() || '个' : '',
        },
        summary: `新增原料 · ${COST_BOARD_LABELS[f.board]} · ${name}`,
      });
      host.close();
      host.toast(`已新增原料：${name}`, 'ok');
    } catch (e) {
      host.toast(failText(e, '新增原料'), 'info');
    } finally {
      setSaving(false);
      void cc.refresh();
    }
  };

  return (
    <Modal badge="tag" title="新增原料（填单）" sub="供应链维护品类与价格，业务部门只点选" testId="cc-add-item-modal">
      <div className="form-grid">
        <div className="field full">
          <label htmlFor="cc-f-name">原料名称</label>
          <input id="cc-f-name" placeholder="例如：牛腩 / 玫瑰精油" maxLength={MAX_ITEM_NAME} value={f.name} onChange={(e) => set({ name: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="cc-f-board">所属板块</label>
          <select id="cc-f-board" value={f.board} onChange={(e) => set({ board: e.target.value as CostBoard })}>
            {COST_BOARDS.map((b) => (
              <option key={b} value={b}>
                {COST_BOARD_LABELS[b]}
              </option>
            ))}
          </select>
        </div>
        <div className="field">
          <label htmlFor="cc-f-unit">计量单位</label>
          <select
            id="cc-f-unit"
            value={f.unit}
            onChange={(e) => {
              const unit = e.target.value as CostUnit;
              set({ unit, pack: unit === 'pc' && f.pack === '斤' ? '件' : f.pack });
            }}
          >
            <option value="g">重量（克）</option>
            <option value="ml">容量（毫升）</option>
            <option value="pc">按件（条/个/片…）</option>
          </select>
        </div>
        <div className="field">
          <label htmlFor="cc-f-pack">采购单位</label>
          <input id="cc-f-pack" placeholder="斤 / 瓶 / 箱" maxLength={MAX_PACK} value={f.pack} onChange={(e) => set({ pack: e.target.value })} />
        </div>
        <div className="field">
          <label htmlFor="cc-f-size">每采购单位含量</label>
          <input id="cc-f-size" inputMode="decimal" value={f.size} onChange={(e) => set({ size: e.target.value })} />
        </div>
        <div className="field full">
          <label htmlFor="cc-f-price">采购价（元 / 采购单位）</label>
          <input id="cc-f-price" placeholder="例如 60" inputMode="decimal" value={f.price} onChange={(e) => set({ price: e.target.value })} data-testid="cc-f-price" />
        </div>
        {f.unit === 'pc' ? (
          <div className="field full">
            <label htmlFor="cc-f-pc">按件计量的称呼</label>
            <input id="cc-f-pc" placeholder="条 / 个 / 片 / 双" maxLength={MAX_PC_LABEL} value={f.pcLabel} onChange={(e) => set({ pcLabel: e.target.value })} />
          </div>
        ) : null}
      </div>
      <div className="form-note">{preview}</div>
      <div className="confirm-actions">
        <button type="button" className="btn ghost" onClick={host.close}>
          取消
        </button>
        <button type="button" className="btn primary" disabled={saving} onClick={() => void save()} data-testid="cc-add-item-save">
          保存原料
        </button>
      </div>
    </Modal>
  );
}

/** 价格浮动（样稿的 renderHistView）：左边改过价的原料（最近改的在前），右边价格曲线与每次变更 */
export function PriceHistView({ prices }: { prices: PricesQuery }) {
  const cc = useCc();
  const [picked, setPicked] = useState<number | null>(null);
  const changed = useMemo(() => {
    const byId = new Map(cc.items.map((i) => [i.id, i]));
    return [...historyOf(prices.data ?? []).entries()]
      .flatMap(([id, list]) => {
        const it = byId.get(id);
        return it ? [{ it, list, last: list[list.length - 1]! }] : [];
      })
      .sort((a, b) => (a.last.at < b.last.at ? 1 : a.last.at > b.last.at ? -1 : 0));
  }, [cc.items, prices.data]);
  const cur = changed.find((x) => x.it.id === picked) ?? changed[0] ?? null;

  return (
    <section className="view on" data-testid="cc-view-hist">
      <div className="page-head">
        <h1 className="page-title">
          原料价格浮动 <span className="sep" /> <span className="lite">点左侧任一原料，看它的价格曲线和每次变更日期</span>
        </h1>
      </div>
      <div className="hist-wrap">
        <div className="hist-list">
          <div className="hl-head">变动原料（{changed.length}）</div>
          <div className="hl-body">
            {prices.isPending ? (
              <div className="empty cc-pad30">
                <div className="t">正在读取…</div>
              </div>
            ) : prices.isError && !prices.data ? (
              <LoadFailed title="换价流水没读出来" onRetry={() => void prices.refetch()} retrying={prices.isFetching} className="cc-loadfail" />
            ) : changed.length ? (
              changed.map((x) => {
                const up = x.last.toCents >= x.last.fromCents;
                return (
                  <button key={x.it.id} type="button" className={cn('hist-item', x === cur && 'on')} onClick={() => setPicked(x.it.id)} data-testid="cc-hist-item">
                    <div className="hn">
                      {x.it.name}
                      <span className={cn('badge', up ? 'up' : 'down')}>
                        {up ? '↑' : '↓'} {pctText(x.last.fromCents, x.last.toCents).replace('-', '')}%
                      </span>
                    </div>
                    <div className="hm">
                      当前 ¥{yuanText(x.it.priceCents)}/{x.it.pack} · {cc.fmt.full(x.last.at)}
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="empty cc-pad30">
                <div className="t">还没有调价记录</div>
                <div className="s">换一次价，这里就会出现一条曲线</div>
              </div>
            )}
          </div>
        </div>
        <div className="hist-detail">{cur ? <HistDetail it={cur.it} list={cur.list} /> : null}</div>
      </div>
    </section>
  );
}

function HistDetail({ it, list }: { it: CostItem; list: readonly CostPriceChange[] }) {
  const cc = useCc();
  const first = list[0]!;
  // 第一次改价的前一天按原价画一个点
  const pts = [{ at: new Date(new Date(first.at).getTime() - 86_400_000).toISOString(), cents: first.fromCents }, ...list.map((p) => ({ at: p.at, cents: p.toCents }))];
  const series = pts.map((p, i) => {
    const prev = i ? pts[i - 1]!.cents : 0;
    return { label: cc.fmt.full(p.at).slice(5, 10).replace('-', '/'), value: p.cents / 100, delta: i === 0 || prev === 0 ? null : (p.cents - prev) / prev };
  });
  return (
    <>
      <div className="hd-top">
        <h3>{it.name}</h3>
        <BoardPill board={it.board} />
        <span className="price">
          {yuan(it.priceCents)}
          <span className="cc-per">/{it.pack}</span>
        </span>
      </div>
      <div className="hd-sub">
        共 {list.length} 次调价 · 最近一次 {cc.fmt.full(list[list.length - 1]!.at)} · 折算 {convText(it)}
      </div>
      <div className="chart-card cc-mt12">
        <div className="chart-head">
          <h4>价格走势</h4>
          <span className="sub">元 / {it.pack}</span>
        </div>
        <LineChart points={series} fmt={(v) => `¥${v >= 1000 ? `${(v / 1000).toFixed(1)}k` : Math.round(v)}`} />
      </div>
      <table className="chg-table">
        <thead>
          <tr>
            <th>变更日期</th>
            <th className="r">原价</th>
            <th className="r">现价</th>
            <th className="r">涨跌额</th>
            <th className="r">涨跌幅</th>
          </tr>
        </thead>
        <tbody>
          {[...list].reverse().map((p) => {
            const diff = p.toCents - p.fromCents;
            const cls = diff >= 0 ? 'up' : 'down';
            return (
              <tr key={p.id}>
                <td>{cc.fmt.full(p.at)}</td>
                <td className="r">{yuan(p.fromCents)}</td>
                <td className="r">{yuan(p.toCents)}</td>
                <td className={cn('r', cls)}>
                  {diff >= 0 ? '+' : ''}
                  {yuanText(diff)}
                </td>
                <td className={cn('r', cls)}>
                  {diff >= 0 ? '+' : ''}
                  {pctText(p.fromCents, p.toCents)}%
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </>
  );
}
