// 「当日汇总」（照样稿）：今天（营业日）的成本卡，我建立的 / 部门他人 / 全部；勾选后一键出单（按现价记成本，可跨板块），导出表格。

import { useState, type Dispatch, type SetStateAction } from 'react';
import { COST_BOARD_LABELS, yuanText, type CostCard, type CostCardIssue } from '@shared/cost-cards';
import { LoadFailed } from '../../components/LoadFailed';
import { cn, uuid } from '../../lib/utils';
import { failText, unsettledText, useCc, useUnsettled, writeOp, type Owner } from './cc-context';
import { boardCls, dayText, downloadCsv, Ic, useHost } from './cc-kit';
import { BillModal, CardDetailModal } from './CardModals';
import { OwnerSeg } from './HistoryView';

export function TodayView({
  cards,
  list,
  owner,
  setOwner,
  sel,
  setSel,
}: {
  cards: { data?: CostCard[]; isPending: boolean; isError: boolean; isFetching: boolean; refetch: () => unknown };
  list: CostCard[];
  owner: Owner;
  setOwner: (o: Owner) => void;
  sel: Record<number, boolean>;
  setSel: Dispatch<SetStateAction<Record<number, boolean>>>;
}) {
  const cc = useCc();
  const host = useHost();
  const [billing, setBilling] = useState(false);
  const issuePending = useUnsettled(cc, 'cost_card_issue');
  const selected = list.filter((c) => sel[c.id]);
  const sum = selected.reduce((n, c) => n + c.totalCents, 0);
  const day = dayText(cc.today);

  const bill = async () => {
    if (!selected.length) return host.toast('先勾选要出单的成本卡', 'info');
    if (issuePending) return host.toast(unsettledText('出单'), 'info');
    setBilling(true);
    const clientKey = uuid();
    try {
      const r = await writeOp<{ issue: CostCardIssue }>(cc, {
        type: 'cost_card_issue',
        url: '/api/erp/cost-cards/issues',
        body: { clientKey, cardIds: selected.map((c) => c.id) },
        summary: `当日出单 · ${selected.length} 张 · ¥${yuanText(sum)}`,
      });
      void cc.refresh();
      host.open(<BillModal issue={r.issue} cards={selected} />);
    } catch (e) {
      void cc.refresh();
      host.toast(failText(e, '这次出单'), 'info');
    } finally {
      setBilling(false);
    }
  };

  const exportToday = () => {
    if (!list.length) return host.toast('今天还没有成本卡', 'info');
    downloadCsv(`当日成本卡汇总_${cc.today}.csv`, [
      ['当日成本卡汇总'],
      ['部门', cc.scope.name, '导出于', cc.fmt.full(new Date().toISOString())],
      [],
      ['序号', '品名', '板块', '经办人', '原料项数', '成本合计(元)', '建单时间', '出单状态'],
      ...list.map((c, i) => [
        i + 1,
        c.name,
        COST_BOARD_LABELS[c.board],
        c.createdBy,
        c.lines.length,
        yuanText(c.totalCents),
        cc.fmt.full(c.createdAt),
        c.billedAt ? `已出单 ${cc.fmt.full(c.billedAt)}` : '待出单',
      ]),
      [],
      ['合计', '', '', '', '', yuanText(list.reduce((n, c) => n + c.totalCents, 0))],
    ]);
    host.toast(`已导出 ${list.length} 张成本卡`, 'ok');
  };

  return (
    <section className="view on" data-testid="cc-view-today">
      <div className="page-head">
        <h1 className="page-title">
          当日汇总 <span className="sep" />{' '}
          <span className="lite">
            {day.md} {day.weekday}
          </span>
        </h1>
        <div className="head-acts">
          <OwnerSeg owner={owner} setOwner={setOwner} />
        </div>
      </div>

      <div className="sum-hero">
        <div className="hero-blk">
          <div className="k">已选成本卡</div>
          <div className="v" data-testid="cc-hero-count">
            {selected.length} / {list.length} 张
          </div>
        </div>
        <div className="hero-div" />
        <div className="hero-blk">
          <div className="k">出单金额合计</div>
          <div className="vb">
            <span className="cur">¥</span>
            <span data-testid="cc-hero-sum">{yuanText(sum)}</span>
          </div>
        </div>
        <div className="acts">
          <button type="button" className="btn primary lg" disabled={!selected.length || billing} onClick={() => void bill()} data-testid="cc-bill">
            <Ic n="bill" w={2} />
            一键出单
          </button>
          <button type="button" className="btn ghost" disabled={!list.length} onClick={exportToday}>
            <Ic n="download" w={2} />
            导出表格
          </button>
        </div>
      </div>

      <div className="bill-panel">
        <div className="bill-head">
          <span className="t">今日成本卡</span>
          <span className="s">{list.length ? `勾选要出单的卡 · 共 ${list.length} 张` : '今天还没有建单'}</span>
          <div className="right">
            <button
              type="button"
              className="btn ghost sm"
              onClick={() => {
                const allOn = list.every((c) => sel[c.id]);
                setSel((s) => ({ ...s, ...Object.fromEntries(list.map((c) => [c.id, !allOn])) }));
              }}
            >
              全选
            </button>
          </div>
        </div>
        <div className="bill-row head">
          <span />
          <span>品名 / 时间</span>
          <span>经办人</span>
          <span className="cc-right">成本</span>
          <span className="b-hide">状态</span>
          <span className="b-hide" />
        </div>
        <div>
          {cards.isPending ? (
            <div className="empty">
              <div className="t">正在读取…</div>
            </div>
          ) : cards.isError && !cards.data ? (
            <LoadFailed title="今天的成本卡没读出来" onRetry={() => void cards.refetch()} retrying={cards.isFetching} className="cc-loadfail" />
          ) : list.length ? (
            list.map((c) => {
              const on = !!sel[c.id];
              return (
                <div key={c.id} className="bill-row" data-testid="cc-bill-row">
                  <button type="button" className={cn('chk', on && 'on')} aria-pressed={on} aria-label={`勾选${c.name}`} onClick={() => setSel((s) => ({ ...s, [c.id]: !s[c.id] }))}>
                    <Ic n="check" w={3} />
                  </button>
                  <div>
                    <div className="br-name">{c.name}</div>
                    <div className="br-meta">
                      {COST_BOARD_LABELS[c.board]} · {c.lines.length} 项 · {cc.fmt.time(c.createdAt)} 建单
                    </div>
                  </div>
                  <span className={cn('op-tag', boardCls(c.board))}>
                    <span className="m" />
                    {c.createdBy}
                  </span>
                  <div className="br-amt">¥{yuanText(c.totalCents)}</div>
                  <div className="b-hide">{c.billedAt ? <span className="btag done">已出单 {cc.fmt.time(c.billedAt)}</span> : <span className="btag">待出单</span>}</div>
                  <button type="button" className="icon-btn b-hide" aria-label={`看${c.name}的明细`} onClick={() => host.open(<CardDetailModal card={c} />)}>
                    <Ic n="arrow" w={2} />
                  </button>
                </div>
              );
            })
          ) : (
            <div className="empty">
              <div className="ic">
                <Ic n="bill" />
              </div>
              <div className="t">今天还没有成本卡</div>
              <div className="s">去「我要建单」把今天的成本卡做出来，再回来一键出单</div>
              <button type="button" className="btn soft sm cc-mt6" onClick={() => cc.go('calc')}>
                去建单 →
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
