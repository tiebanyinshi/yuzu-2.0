// 「我要建单」（照样稿）：选板块（只有一个板块的锁定）→ 点原料货架加进单子、填用量 → 填品名 → 一键生成成本。
// 用量按克 / 毫升 / 件，存千分之一的整数；每行成本 = 用量 × 采购价 ÷ 每采购单位含量（与服务端同一算法），合计以服务端算的为准。
// 第三次开发（店主 2026-12-10）：上方一排快捷成本卡，点一下带出那张卡的全部原料与用量；底部可勾「设为快捷成本卡」；
// 从历史记录点「修改」进来时上方有提示条，「保存修改」= 原卡作废、改好的卡接替它（服务端同一事务）。
// 快捷成本卡多了以后（店主 2026-12-12 导入 93 张）那一排加搜索：按品名筛，只剩一张时回车带出，Esc 清空。

import { useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import {
  baseUnitOf,
  COST_BOARD_LABELS,
  COST_BOARD_SUBS,
  itemLineCents,
  itemRefCents,
  MAX_QTY_MILLI,
  milliText,
  refUnitOf,
  yuanText,
  type CostBoard,
  type CostCard,
  type CostItem,
  type CostQuick,
} from '@shared/cost-cards';
import { parseQty } from '@shared/quantity';
import { composing } from '../../lib/keymap';
import { cn, uuid } from '../../lib/utils';
import { emptyDraft, failText, unsettledText, useCc, useUnsettled, writeOp, type Draft } from './cc-context';
import { BoardIc, boardCls, ConfirmModal, dayText, Ic, useHost } from './cc-kit';
import { GeneratedModal } from './CardModals';

/** 加减一下的步长与刚点进来的用量（千分之一）：按件 1 / 1，毫升 5 / 50，克 10 / 100 */
const stepOf = (it: CostItem) => (it.unit === 'pc' ? 1000 : it.unit === 'ml' ? 5000 : 10_000);
const defaultQty = (it: CostItem) => (it.unit === 'pc' ? 1000 : it.unit === 'ml' ? 50_000 : 100_000);

/** 输入的用量 → 千分之一：按件取整，其余保留两位小数；不是数字按 0；不超过 100000 */
function qtyFromText(text: string, it: CostItem): number {
  const milli = parseQty(text, 3) ?? 0;
  const rounded = it.unit === 'pc' ? Math.round(milli / 1000) * 1000 : Math.round(milli / 10) * 10;
  return Math.min(rounded, MAX_QTY_MILLI);
}

/** 货架上的折算单价：¥1.20/100g */
const refText = (it: CostItem) => `¥${yuanText(itemRefCents(it))}/${refUnitOf(it)}`;
/** 单子里那一行的小字：¥60.00/斤 → ¥12.00/100g（按件、一件一个采购单位的只写采购价） */
const xrefText = (it: CostItem) =>
  it.unit === 'pc' && it.sizeMilli === 1000 ? `¥${yuanText(it.priceCents)}/${it.pack}` : `¥${yuanText(it.priceCents)}/${it.pack} → ¥${yuanText(itemRefCents(it))}/${refUnitOf(it)}`;

export function CalcView({
  draft,
  setDraft,
  shelfQuery,
  setShelfQuery,
  quickQuery,
  setQuickQuery,
  focusName,
}: {
  draft: Draft;
  setDraft: Dispatch<SetStateAction<Draft>>;
  shelfQuery: string;
  setShelfQuery: (q: string) => void;
  /** 快捷成本卡的搜索（放在页面上，切页签回来还在） */
  quickQuery: string;
  setQuickQuery: (q: string) => void;
  focusName: boolean;
}) {
  const cc = useCc();
  const host = useHost();
  const [hint, setHint] = useState(false);
  const [nameBad, setNameBad] = useState(false);
  const [shelfBad, setShelfBad] = useState(false);
  const [saving, setSaving] = useState(false);
  const [manage, setManage] = useState(false);
  const cardPending = useUnsettled(cc, 'cost_card');
  const revisePending = useUnsettled(cc, 'cost_card_revise');
  const quickPending = useUnsettled(cc, 'cost_card_quick');
  /** 正在输的用量（失去焦点后按存下的数重写） */
  const [typing, setTyping] = useState<Record<number, string>>({});
  const nameRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLElement>(null);

  useEffect(() => {
    if (focusName) nameRef.current?.focus({ preventScroll: true });
  }, [focusName]);

  const byId = useMemo(() => new Map(cc.items.map((i) => [i.id, i])), [cc.items]);
  const boardItems = cc.items.filter((i) => i.board === draft.board);
  const q = shelfQuery.trim().toLowerCase();
  const shelf = q ? boardItems.filter((i) => i.name.toLowerCase().includes(q)) : boardItems;
  // 原料被删了（别人在填单换价里删的）就不再算进单子
  const rows = draft.lines.flatMap((l) => {
    const it = byId.get(l.itemId);
    return it && it.board === draft.board ? [{ l, it, cents: itemLineCents(l.qtyMilli, it.priceCents, it.sizeMilli) }] : [];
  });
  const total = rows.reduce((n, r) => n + r.cents, 0);
  const lineOf = (id: number) => draft.lines.find((l) => l.itemId === id);
  const editing = draft.editing;
  // 这个板块的快捷成本卡；同名再设会换成新卡（同板块、同部门：新卡记在自己的部门，修改出来的卡照原卡）
  const quicks = cc.quicks.filter((qk) => qk.board === draft.board);
  const qq = quickQuery.trim().toLowerCase();
  const shownQuicks = qq ? quicks.filter((qk) => qk.name.toLowerCase().includes(qq)) : quicks;
  const cardDept = editing ? editing.dept : cc.me.dept;
  const sameQuick = quicks.find((qk) => qk.name === draft.name.trim() && qk.dept === cardDept);
  const quickOfCard = editing ? quicks.find((qk) => qk.cardId === editing.id) : undefined;
  const quickHint = sameQuick && sameQuick.cardId !== editing?.id ? `已有同名的快捷成本卡，勾上会换成这张` : quickOfCard ? `原卡是快捷成本卡「${quickOfCard.name}」，保存后跟着更新` : null;
  useEffect(() => {
    if (!quicks.length) setManage(false);
  }, [quicks.length]);
  const missing = [
    ...(rows.length ? [] : [{ k: 'items' as const, t: '原料', d: '还没选原料', fix: '去点选' }]),
    ...(draft.name.trim() ? [] : [{ k: 'name' as const, t: '品名', d: '还没填写品名', fix: '去填写' }]),
  ];
  useEffect(() => {
    if (!missing.length) setHint(false);
  }, [missing.length]);

  const setQty = (id: number, qtyMilli: number) => setDraft((d) => ({ ...d, lines: d.lines.map((l) => (l.itemId === id ? { ...l, qtyMilli } : l)) }));
  const add = (it: CostItem) => {
    setDraft((d) => {
      const line = d.lines.find((l) => l.itemId === it.id);
      if (line) return { ...d, lines: d.lines.map((l) => (l === line ? { ...l, qtyMilli: Math.min(l.qtyMilli + stepOf(it), MAX_QTY_MILLI) } : l)) };
      return { ...d, lines: [...d.lines, { itemId: it.id, qtyMilli: defaultQty(it) }] };
    });
  };
  const step = (it: CostItem, dir: 1 | -1) => {
    const line = lineOf(it.id);
    if (!line) return;
    const next = Math.max(it.unit === 'pc' ? 1000 : 0, line.qtyMilli + dir * stepOf(it));
    setQty(it.id, Math.min(next, MAX_QTY_MILLI));
    setTyping(({ [it.id]: _, ...rest }) => rest);
  };
  const remove = (id: number) => setDraft((d) => ({ ...d, lines: d.lines.filter((l) => l.itemId !== id) }));
  const clear = (silent?: boolean) => {
    setDraft((d) => ({ ...d, name: '', lines: [], quick: false }));
    setTyping({});
    setHint(false);
    if (!silent) host.toast('单据已清空', 'info');
  };
  const switchBoard = (board: CostBoard) => {
    if (board === draft.board) return;
    if (editing) return host.toast('修改成本卡时不能换板块，先「取消修改」', 'info');
    if (!draft.lines.length) return setDraft((d) => ({ ...d, board }));
    host.open(
      <ConfirmModal
        title="切换板块？"
        text={`当前单子里的 ${draft.lines.length} 项原料会被清空。`}
        okText="切换并清空"
        onOk={() => {
          setDraft(emptyDraft(board));
          setTyping({});
          setHint(false);
        }}
      />,
    );
  };

  /** 点快捷成本卡：品名与全部原料、用量带进单子（原料删了的带不进来）；单子里已经有东西的先确认 */
  const pickQuick = (qk: CostQuick) => {
    const live = new Set(boardItems.map((i) => i.id));
    const lines = qk.lines.filter((l) => live.has(l.itemId));
    const apply = () => {
      setDraft((d) => ({ ...d, name: qk.name, lines, quick: false }));
      setTyping({});
      setHint(false);
      const dropped = qk.lines.length - lines.length;
      host.toast(dropped ? `已带出「${qk.name}」的 ${lines.length} 样原料（${dropped} 样已删除，没带进来）` : `已带出「${qk.name}」的 ${lines.length} 样原料`, dropped ? 'info' : 'ok');
    };
    if (!draft.lines.length && (!draft.name.trim() || draft.name.trim() === qk.name)) return apply();
    host.open(<ConfirmModal title="换成快捷成本卡？" text={`单子里的品名和 ${draft.lines.length} 项原料会换成「${qk.name}」的。`} okText="换成这张" onOk={apply} />);
  };
  const removeQuick = (qk: CostQuick) => {
    if (quickPending) return host.toast(unsettledText('移除快捷成本卡'), 'info');
    host.open(
      <ConfirmModal
        title="移除快捷成本卡？"
        text={`「${qk.name}」不再出现在这里，已经建好的成本卡不受影响。`}
        okText="移除"
        onOk={() => {
          writeOp(cc, { type: 'cost_card_quick', url: `/api/erp/cost-cards/quicks/${qk.id}/remove`, body: { clientKey: uuid() }, summary: `移除快捷成本卡 · ${qk.name}` })
            .then(() => host.toast('已移除', 'info'))
            .catch((e: unknown) => host.toast(failText(e, '移除'), 'info'))
            .finally(() => void cc.refresh());
        }}
      />,
    );
  };
  const cancelEdit = () =>
    host.open(
      <ConfirmModal
        title="取消修改？"
        text={`改动不保存，「${editing?.name ?? ''}」保持原样。`}
        okText="取消修改"
        onOk={() => {
          setDraft((d) => emptyDraft(d.board));
          setTyping({});
          setHint(false);
        }}
      />,
    );

  const showHint = () => {
    setHint(true);
    if (!draft.name.trim()) {
      setNameBad(true);
      window.setTimeout(() => setNameBad(false), 700);
    }
    if (!rows.length) {
      setShelfBad(true);
      window.setTimeout(() => setShelfBad(false), 1300);
    }
  };

  const generate = async () => {
    if (missing.length) {
      showHint();
      host.toast('还有必填项没有填写，看看下方的提示', 'info');
      return;
    }
    setHint(false);
    if (editing ? revisePending : cardPending) return host.toast(unsettledText(editing ? '修改' : '建卡'), 'info');
    setSaving(true);
    const clientKey = uuid();
    const name = draft.name.trim();
    const lines = rows.map((r) => ({ itemId: r.it.id, qtyMilli: r.l.qtyMilli }));
    const quick = draft.quick;
    try {
      if (editing) {
        const r = await writeOp<{ card: CostCard }>(cc, {
          type: 'cost_card_revise',
          url: `/api/erp/cost-cards/${editing.id}/revise`,
          body: { clientKey, name, lines, quick },
          summary: `修改成本卡 · ${editing.cardNo} · ${name} · ${rows.length} 样原料`,
        });
        cc.replaced(editing.id, r.card.id);
        // 只清这一次提交的那份草稿：回来以前已经取消修改、换了别的卡的不动
        setDraft((d) => (d.editing?.id === editing.id ? emptyDraft(d.board) : d));
        setTyping({});
        void cc.refresh();
        host.open(<GeneratedModal card={r.card} revisedFrom={editing.cardNo} quick={quick} />);
      } else {
        const r = await writeOp<{ card: CostCard }>(cc, {
          type: 'cost_card',
          url: '/api/erp/cost-cards',
          body: { clientKey, board: draft.board, name, lines, quick },
          summary: `${COST_BOARD_LABELS[draft.board]} · ${name} · ${rows.length} 样原料${quick ? ' · 设为快捷' : ''}`,
        });
        setDraft((d) => ({ ...d, quick: false }));
        void cc.refresh();
        host.open(<GeneratedModal card={r.card} quick={quick} />);
      }
    } catch (e) {
      void cc.refresh();
      host.toast(failText(e, editing ? '这次修改' : '这张成本卡'), 'info');
    } finally {
      setSaving(false);
    }
  };

  const fix = (k: 'items' | 'name') => {
    if (k === 'name') {
      nameRef.current?.focus();
      nameRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    } else gridRef.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  };

  const single = cc.boards.length === 1;
  return (
    <section className="view on" data-testid="cc-view-calc">
      <div className="page-head">
        <h1 className="page-title">{editing ? '修改成本卡' : '我要建单'}</h1>
      </div>

      {editing ? (
        <div className="cc-editing" data-testid="cc-editing">
          <Ic n="edit" w={2} />
          <span>
            正在修改 <b>{editing.name}</b>（{editing.cardNo} · {dayText(editing.businessDate).md} · 经办人 {editing.createdBy}），保存后原卡作废、换成改好的这张
          </span>
          <button type="button" className="btn ghost sm" disabled={saving} onClick={cancelEdit} data-testid="cc-edit-cancel">
            取消修改
          </button>
        </div>
      ) : null}

      {single ? (
        <div className={cn('lock-dept', boardCls(draft.board))}>
          <span className="li">
            <BoardIc board={draft.board} />
          </span>
          <span>
            <b>{COST_BOARD_LABELS[draft.board]}部</b> <span className="cc-ink3">· {COST_BOARD_SUBS[draft.board]}</span>
          </span>
        </div>
      ) : (
        <div className="cat-row">
          {cc.boards.map((b) => (
            <button
              key={b}
              type="button"
              className={cn('cat-card', boardCls(b), draft.board === b && 'on')}
              aria-disabled={editing && draft.board !== b ? true : undefined}
              onClick={() => switchBoard(b)}
              data-testid={`cc-board-${b}`}
            >
              <span className="cat-ic">
                <BoardIc board={b} />
              </span>
              <span>
                <span className="cat-name">{COST_BOARD_LABELS[b]}</span>
                <span className="cat-sub">{COST_BOARD_SUBS[b]}</span>
              </span>
              <span className="cat-cnt">{cc.items.filter((i) => i.board === b).length}</span>
              <span className="tick">
                <Ic n="check" w={2.4} />
              </span>
            </button>
          ))}
        </div>
      )}

      <div className="cc-quick" data-testid="cc-quick">
        <span className="cc-quick-lb">
          <Ic n="bolt" w={2} />
          快捷成本卡
          {quicks.length ? <span className="cnt">{qq ? `${shownQuicks.length}/${quicks.length}` : quicks.length}</span> : null}
        </span>
        {quicks.length ? (
          <div className="search cc-quick-search">
            <Ic n="search" w={2} />
            <input
              type="text"
              placeholder="搜索快捷成本卡"
              aria-label="搜索快捷成本卡"
              enterKeyHint="search"
              value={quickQuery}
              onChange={(e) => setQuickQuery(e.target.value)}
              onKeyDown={(e) => {
                if (composing(e)) return;
                if (e.key === 'Enter' && !manage && qq && shownQuicks.length === 1) {
                  e.preventDefault();
                  pickQuick(shownQuicks[0]!);
                } else if (e.key === 'Escape' && quickQuery) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuickQuery('');
                }
              }}
              data-testid="cc-quick-search"
            />
          </div>
        ) : null}
        <div className="cc-quick-list">
          {shownQuicks.length ? (
            shownQuicks.map((qk) => (
              <button
                key={qk.id}
                type="button"
                className={cn('cc-quick-chip', manage && 'rm', !manage && qk.name === draft.name.trim() && 'on')}
                title={`${qk.updatedBy} 设于 ${cc.fmt.full(qk.updatedAt)}`}
                aria-label={manage ? `移除快捷成本卡${qk.name}` : undefined}
                onClick={() => (manage ? removeQuick(qk) : pickQuick(qk))}
                data-testid="cc-quick-chip"
              >
                {manage ? <Ic n="close" w={2.4} /> : null}
                {qk.name}
                <span className="n">{cc.dept || !qk.deptName ? `${qk.lines.length} 样` : `${qk.deptName} · ${qk.lines.length} 样`}</span>
              </button>
            ))
          ) : quicks.length ? (
            <span className="cc-quick-empty" role="status">
              没有品名里带「{quickQuery.trim()}」的快捷成本卡
              <button type="button" className="cc-quick-clear" onClick={() => setQuickQuery('')} data-testid="cc-quick-clear">
                清除搜索
              </button>
            </span>
          ) : (
            <span className="cc-quick-empty">建单时勾「设为快捷成本卡」，下次点这里直接带出全部原料</span>
          )}
        </div>
        {quicks.length ? (
          <button type="button" className="btn ghost sm" aria-pressed={manage} onClick={() => setManage((m) => !m)} data-testid="cc-quick-manage">
            {manage ? '完成' : '管理'}
          </button>
        ) : null}
      </div>

      <div className="workspace">
        <section className="panel shelf-panel">
          <div className="panel-head">
            <div className="panel-title">
              原料货架 <span className="cnt">{shelf.length}</span>
            </div>
            <div className="search">
              <Ic n="search" w={2} />
              <input type="text" placeholder="搜索原料" aria-label="搜索原料" value={shelfQuery} onChange={(e) => setShelfQuery(e.target.value)} />
            </div>
          </div>
          <div ref={gridRef} className={cn('shelf-grid', shelfBad && 'cc-shelf-bad')} data-testid="cc-shelf">
            {shelf.length ? (
              shelf.map((it) => {
                const line = lineOf(it.id);
                return (
                  <button key={it.id} type="button" className={cn('item-tile', line && 'on')} onClick={() => add(it)} data-testid="cc-shelf-item">
                    <span className="it-name">{it.name}</span>
                    <span className="it-price">{refText(it)}</span>
                    <span className="plus">
                      <Ic n="plus" w={2.4} />
                    </span>
                    <span className="qty-badge">{line ? milliText(line.qtyMilli) : ''}</span>
                  </button>
                );
              })
            ) : (
              <div className="empty cc-span-all">
                <div className="ic">
                  <Ic n="search" />
                </div>
                <div className="t">{boardItems.length ? '没有匹配的原料' : '这个板块还没有原料'}</div>
                <div className="s">{boardItems.length ? '换个关键词，或让供应链同事新增' : '请供应链同事在「填单换价」里新增原料'}</div>
              </div>
            )}
          </div>
        </section>

        <section ref={sheetRef} className="panel sheet-panel">
          <div className="sheet-head">
            <div className="sheet-title-row">
              <h3>本单明细</h3>
              <span className={cn('cat-pill', boardCls(draft.board))}>{COST_BOARD_LABELS[draft.board]}</span>
              <button
                type="button"
                className="icon-btn cc-ml-auto"
                title="清空"
                aria-label="清空"
                onClick={() => {
                  if (!draft.lines.length && !draft.name) return host.toast('单子已经是空的', 'info');
                  host.open(<ConfirmModal title="清空单子？" text={`当前 ${draft.lines.length} 项原料和品名都会被清空。`} okText="清空" onOk={() => clear()} />);
                }}
              >
                <Ic n="trash" />
              </button>
            </div>
            <div className={cn('name-field', nameBad && 'invalid')}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M4 7V5h16v2M12 5v14M9 19h6" />
              </svg>
              <input
                ref={nameRef}
                type="text"
                placeholder="填写品名（必填），如：黄焖牛肉"
                aria-label="品名"
                maxLength={30}
                value={draft.name}
                onChange={(e) => setDraft((d) => ({ ...d, name: e.target.value }))}
                data-testid="cc-name"
              />
            </div>
            <div className="op-line">
              经办人 <b>{editing ? editing.createdBy : cc.me.name}</b>
            </div>
          </div>
          <div className="sheet-body" data-testid="cc-sheet">
            {rows.length ? (
              rows.map(({ l, it, cents }) => (
                <div key={it.id} className="row" data-testid="cc-row">
                  <div>
                    <div className="r-name">{it.name}</div>
                    <div className="r-meta">{xrefText(it)}</div>
                  </div>
                  <div className="qty">
                    <button type="button" aria-label="减少" onClick={() => step(it, -1)}>
                      <Ic n="minus" w={2.4} />
                    </button>
                    <input
                      className="qty-input"
                      inputMode="decimal"
                      aria-label={`${it.name}的用量`}
                      value={typing[it.id] ?? milliText(l.qtyMilli)}
                      onChange={(e) => {
                        const text = e.target.value;
                        setTyping((t) => ({ ...t, [it.id]: text }));
                        setQty(it.id, qtyFromText(text, it));
                      }}
                      onBlur={() => setTyping(({ [it.id]: _, ...rest }) => rest)}
                      data-testid="cc-qty"
                    />
                    <button type="button" aria-label="增加" onClick={() => step(it, 1)}>
                      <Ic n="plus" w={2.4} />
                    </button>
                    <span className="u">{baseUnitOf(it)}</span>
                  </div>
                  <div className="r-sub num">¥{yuanText(cents)}</div>
                  <button type="button" className="r-del" aria-label={`移除${it.name}`} onClick={() => remove(it.id)}>
                    <Ic n="close" w={2.2} />
                  </button>
                </div>
              ))
            ) : (
              <div className="empty">
                <div className="ic">
                  <Ic n="list" />
                </div>
                <div className="t">还没有选原料</div>
                <div className="s">点左边的原料，填个品名，成本就出来了</div>
              </div>
            )}
          </div>
          <div className="sheet-foot">
            <div className="total-line">
              <span className="lb">成本合计</span>
              <span className="total-num" data-testid="cc-total">
                <span className="cur">¥</span>
                {yuanText(total)}
              </span>
              <span className="total-note">共 {rows.length} 项</span>
            </div>
            <button type="button" role="checkbox" aria-checked={draft.quick} className="cc-quick-opt" onClick={() => setDraft((d) => ({ ...d, quick: !d.quick }))} data-testid="cc-quick-opt">
              <span className={cn('chk', draft.quick && 'on')}>
                <Ic n="check" w={3} />
              </span>
              <span>
                <b>设为快捷成本卡</b>
                {quickHint ? <i>{quickHint}</i> : null}
              </span>
            </button>
            <button type="button" className="btn primary lg block" disabled={saving} onClick={() => void generate()} data-testid="cc-generate">
              <Ic n="check" w={2} />
              {editing ? '保存修改' : '一键生成成本'}
            </button>
            <div className={cn('req-hint', hint && missing.length && 'on')} data-testid="cc-req-hint">
              {hint && missing.length ? (
                <>
                  <div className="rh">
                    <Ic n="warn" w={2} />
                    还差 {missing.length} 项，暂时不能生成成本
                  </div>
                  <ul>
                    {missing.map((m) => (
                      <li key={m.k}>
                        <b>{m.t}</b>
                        {m.d}
                        <button type="button" className="fix" onClick={() => fix(m.k)}>
                          {m.fix} →
                        </button>
                      </li>
                    ))}
                  </ul>
                </>
              ) : null}
            </div>
          </div>
        </section>
      </div>

      {/* 手机端底部合计条 */}
      <div className={cn('m-total', rows.length && 'on')}>
        <div className="mt-l">
          <span>成本合计</span>
          <b>
            <span className="cur">¥</span>
            {yuanText(total)}
          </b>
          <em>{rows.length} 项</em>
        </div>
        <button type="button" className="btn primary" onClick={() => sheetRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>
          看单据
        </button>
      </div>
    </section>
  );
}
