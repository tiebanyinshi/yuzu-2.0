// 「历史记录」（照样稿）：左边按日期回溯（每天几张、合计），右边那一天的成本卡（按原料现价重算，标出比建单时涨跌）；
// 每日成本涨幅（近 14 天的曲线），导出表格（最近一年内有卡的日子）。
// 第三次开发（店主 2026-12-10）：卡上加「修改」（自己建的、或「成本卡：全部」）：带进「我要建单」改，保存后原卡作废、改好的接替；「发送」（转交成本卡）去掉了。

import { useQuery } from '@tanstack/react-query';
import { COST_BOARD_LABELS, yuanText, type CostCard, type CostCardDay } from '@shared/cost-cards';
import { shiftDate } from '@shared/labels';
import { LoadFailed } from '../../components/LoadFailed';
import { api, errorMessage } from '../../lib/api';
import { cn, uuid } from '../../lib/utils';
import { byOwner, ccKey, failText, OWNER_LABELS, useCc, writeOp, type Owner } from './cc-context';
import { deltaText, LineChart } from './cc-chart';
import { BoardPill, boardCls, ConfirmModal, dayLabel, dayText, DetailBox, downloadCsv, exportCardCsv, Ic, Modal, useHost } from './cc-kit';
import { CardDetailModal } from './CardModals';

/** 我建立的 / 部门他人 / 全部 */
export function OwnerSeg({ owner, setOwner }: { owner: Owner; setOwner: (o: Owner) => void }) {
  return (
    <div className="seg" role="group" aria-label="看谁建的">
      {(['mine', 'others', 'all'] as const).map((o) => (
        <button key={o} type="button" className={cn(owner === o && 'on')} aria-pressed={owner === o} onClick={() => setOwner(o)}>
          {OWNER_LABELS[o]}
        </button>
      ))}
    </div>
  );
}

export interface OwnerDay {
  date: string;
  count: number;
  cents: number;
}

/** 日期栏按「我建立的 / 部门他人 / 全部」取张数与合计；没有卡的日子不列 */
export function ownerDays(days: readonly CostCardDay[], owner: Owner): OwnerDay[] {
  return days
    .map((d) => ({
      date: d.date,
      count: owner === 'mine' ? d.mineCount : owner === 'others' ? d.othersCount : d.mineCount + d.othersCount,
      cents: owner === 'mine' ? d.mineCents : owner === 'others' ? d.othersCents : d.mineCents + d.othersCents,
    }))
    .filter((d) => d.count > 0);
}

export function HistoryView({
  days,
  owner,
  setOwner,
  histDay,
  setHistDay,
}: {
  days: { data?: CostCardDay[]; isPending: boolean; isError: boolean; isFetching: boolean; refetch: () => unknown };
  owner: Owner;
  setOwner: (o: Owner) => void;
  histDay: string | null;
  setHistDay: (d: string | null) => void;
}) {
  const cc = useCc();
  const host = useHost();
  const list = ownerDays(days.data ?? [], owner);
  const cur = list.find((d) => d.date === histDay) ?? list[0] ?? null;
  const cards = useQuery({
    queryKey: [...ccKey, 'cards', cur?.date],
    queryFn: () => api.get<CostCard[]>(`/api/erp/cost-cards/cards?date=${cur!.date}`),
    enabled: !!cur,
  });
  const shown = byOwner(cards.data ?? [], owner, cc.me.id);

  /** 修改：单子里正在填的会被换掉，先确认；删掉了的原料带不进来 */
  const edit = (card: CostCard) => {
    if (!cc.all && card.createdById !== cc.me.id) return host.toast('只能修改自己建的成本卡', 'info');
    if (card.legacy) return host.toast('这是上一版按 ERP 物料建的卡，不能修改', 'info');
    const go = () => {
      const dropped = cc.edit(card);
      if (dropped) host.toast(`${dropped} 样原料已经删除，没有带进来`, 'info');
    };
    if (cc.drafting !== null && cc.drafting !== card.id) {
      host.open(<ConfirmModal title="修改这张成本卡？" text="「我要建单」里正在填的单子会被换成这张卡的内容。" okText="去修改" onOk={go} />);
    } else go();
  };

  const remove = (card: CostCard) => {
    if (!cc.all && card.createdById !== cc.me.id) return host.toast('只能删除自己建的成本卡', 'info');
    host.open(
      <ConfirmModal
        title="删除成本卡？"
        text={`「${card.name}」删除后不可恢复。`}
        okText="删除"
        onOk={() => {
          const clientKey = uuid();
          writeOp(cc, { type: 'cost_card_void', url: `/api/erp/cost-cards/${card.id}/delete`, body: { clientKey }, summary: `删除成本卡 · ${card.name}` })
            .then(() => host.toast('已删除', 'info'))
            .catch((e: unknown) => host.toast(failText(e, '删除'), 'info'))
            .finally(() => void cc.refresh());
        }}
      />,
    );
  };

  const exportHistory = async () => {
    if (!list.length) return host.toast('还没有历史记录', 'info');
    const to = list[0]!.date;
    const from = list.reduce((m, d) => (d.date < m && d.date >= shiftDate(to, -365) ? d.date : m), to);
    try {
      const all = byOwner(await api.get<CostCard[]>(`/api/erp/cost-cards/cards?from=${from}&to=${to}`), owner, cc.me.id);
      const dates = [...new Set(all.map((c) => c.businessDate))].sort().reverse();
      const rows = dates.flatMap((date) =>
        all
          .filter((c) => c.businessDate === date)
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
          .map((c, i) => [date, i + 1, c.name, COST_BOARD_LABELS[c.board], c.createdBy, c.lines.length, yuanText(c.totalCents), cc.fmt.full(c.createdAt), c.billedAt ? '已出单' : '待出单']),
      );
      downloadCsv(`历史成本卡记录_${cc.today}.csv`, [
        ['历史成本卡记录'],
        ['部门', cc.scope.name, '导出于', cc.fmt.full(new Date().toISOString())],
        [],
        ['日期', '序号', '品名', '板块', '经办人', '原料项数', '成本合计(元)', '建单时间', '出单状态'],
        ...rows,
        [],
        ['合计', '', '', '', '', '', yuanText(all.reduce((n, c) => n + c.totalCents, 0))],
      ]);
      host.toast('历史记录已导出', 'ok');
    } catch (e) {
      host.toast(`导出没成功：${errorMessage(e)}`, 'info');
    }
  };

  const curText = cur ? dayText(cur.date) : null;
  return (
    <section className="view on" data-testid="cc-view-history">
      <div className="page-head">
        <h1 className="page-title">历史记录</h1>
        <div className="head-acts">
          <OwnerSeg
            owner={owner}
            setOwner={(o) => {
              setOwner(o);
              setHistDay(null);
            }}
          />
          <button type="button" className="btn ghost" onClick={() => host.open(<TrendModal days={list} owner={owner} />)}>
            <Ic n="trend" w={2} />
            每日成本涨幅
          </button>
          <button type="button" className="btn ghost" onClick={() => void exportHistory()}>
            <Ic n="download" w={2} />
            导出表格
          </button>
        </div>
      </div>
      <div className="hist-layout">
        <aside className="date-rail">
          <div className="rail-head">按日期回溯</div>
          <div>
            {days.isPending ? (
              <div className="empty cc-pad30">
                <div className="t">正在读取…</div>
              </div>
            ) : days.isError && !days.data ? (
              <LoadFailed title="日期没读出来" onRetry={() => void days.refetch()} retrying={days.isFetching} className="cc-loadfail" />
            ) : list.length ? (
              list.map((d) => {
                const t = dayText(d.date);
                return (
                  <button key={d.date} type="button" className={cn('date-item', d.date === cur?.date && 'on')} onClick={() => setHistDay(d.date)} data-testid="cc-date-item">
                    <div className="dd">
                      {t.md}
                      {d.date === cc.today ? <span className="today">今天</span> : null}
                      <span className="cc-wd">{t.weekday}</span>
                    </div>
                    <div className="dm">
                      {d.count} 张 · <b>¥{yuanText(d.cents)}</b>
                    </div>
                  </button>
                );
              })
            ) : (
              <div className="empty cc-pad30">
                <div className="t">还没有历史记录</div>
              </div>
            )}
          </div>
        </aside>
        <div>
          <div className="cc-day-head">
            <div className="cc-day-title">{curText ? curText.full : '—'}</div>
            <div className="cc-day-sub">{cur && curText ? `${curText.weekday} · ${cur.count} 张成本卡 · 合计 ¥${yuanText(cur.cents)}` : ''}</div>
          </div>
          <div className="cards-grid" data-testid="cc-hist-grid">
            {cur && cards.isError && !cards.data ? (
              <LoadFailed title="这一天的成本卡没读出来" onRetry={() => void cards.refetch()} retrying={cards.isFetching} className="cc-loadfail" />
            ) : (
              shown.map((c) => <HistCard key={c.id} card={c} onEdit={() => edit(c)} onDelete={() => remove(c)} />)
            )}
          </div>
        </div>
      </div>
    </section>
  );
}

function HistCard({ card, onEdit, onDelete }: { card: CostCard; onEdit: () => void; onDelete: () => void }) {
  const cc = useCc();
  const host = useHost();
  const delta = card.totalCents - card.baseTotalCents;
  const canEdit = !card.legacy && (cc.all || card.createdById === cc.me.id);
  return (
    <article className={cn('cost-card', delta && 'updated')} data-testid="cc-hist-card">
      <div className="cc-top">
        <BoardPill board={card.board} />
        {card.billedAt ? <span className="btag done">已出单</span> : null}
        <button type="button" className="icon-btn" title="删除" aria-label={`删除${card.name}`} onClick={onDelete}>
          <Ic n="trash" />
        </button>
      </div>
      <div className="cc-name">
        {card.name}
        {card.revisedAt ? (
          <span className="cc-revised" title={`${card.revisedBy ?? ''} 修改于 ${cc.fmt.full(card.revisedAt)}`}>
            已修改
          </span>
        ) : null}
      </div>
      <div className="cc-cost">
        <span className="cur">¥</span>
        <b>{yuanText(card.totalCents)}</b>
        <span>成本合计</span>
      </div>
      {delta ? (
        <div className={cn('cc-delta', delta > 0 ? 'up' : 'down')}>
          原 ¥{yuanText(card.baseTotalCents)} →{' '}
          <em>
            {delta > 0 ? '↑ +' : '↓ −'}¥{yuanText(Math.abs(delta))}
          </em>
          <span className="tag">已自动更新</span>
        </div>
      ) : (
        <div className="cc-delta flat">价格无变动 · 已是最新</div>
      )}
      <div className="cc-meta">
        <span className={cn('op-tag', boardCls(card.board))}>
          <span className="m" />
          经办人 {card.createdBy}
        </span>
        <span>
          {card.lines.length} 项 · {cc.fmt.time(card.createdAt)}
        </span>
      </div>
      <div className="cc-actions">
        <button type="button" onClick={() => host.open(<CardDetailModal card={card} />)}>
          查看明细
        </button>
        <button type="button" onClick={() => exportCardCsv(card, cc.fmt)}>
          导出
        </button>
        {canEdit ? (
          <button type="button" onClick={onEdit} aria-label={`修改${card.name}`} data-testid="cc-hist-edit">
            修改
          </button>
        ) : null}
      </div>
    </article>
  );
}

interface SeriesPoint {
  date: string;
  label: string;
  count: number;
  cents: number;
  delta: number | null;
}

/** 近 n 天（到今天的营业日）每天的成本合计；从第一天有卡的前一天起，环比前一天（样稿的 dailySeries） */
function dailySeries(days: readonly OwnerDay[], today: string, n = 14): SeriesPoint[] {
  const byDate = new Map(days.map((d) => [d.date, d]));
  const out = Array.from({ length: n }, (_, k) => {
    const date = shiftDate(today, k - n + 1);
    const d = byDate.get(date);
    return { date, label: dayLabel(date), count: d?.count ?? 0, cents: d?.cents ?? 0 };
  });
  let first = out.findIndex((p) => p.count > 0);
  if (first < 0) first = out.length - 1;
  let prev: number | null = null;
  return out.slice(Math.max(0, first - 1)).map((p) => {
    const delta: number | null = prev === null ? null : prev === 0 ? (p.cents > 0 ? 1 : 0) : (p.cents - prev) / prev;
    prev = p.cents;
    return { ...p, delta };
  });
}

/** 每日成本曲线（样稿的 openTrend） */
function TrendModal({ days, owner }: { days: readonly OwnerDay[]; owner: Owner }) {
  const cc = useCc();
  const host = useHost();
  const series = dailySeries(days, cc.today);
  const withData = series.filter((p) => p.count > 0);
  const max = withData.reduce<{ cents: number; label: string }>((m, p) => (p.cents > m.cents ? p : m), { cents: 0, label: '—' });
  const total = withData.reduce((s, p) => s + p.cents, 0);
  const avg = withData.length ? Math.round(total / withData.length) : 0;
  const last = series[series.length - 1]!;
  const prev = series[series.length - 2];
  const mom = prev && prev.cents > 0 ? (last.cents - prev.cents) / prev.cents : last.cents > 0 ? 1 : 0;
  const ownerTx = owner === 'mine' ? '我建立的' : owner === 'others' ? '部门他人建立的' : '全部';
  const exportTrend = () => {
    downloadCsv(`每日成本曲线_${cc.today}.csv`, [
      ['每日成本曲线'],
      ['范围', `${cc.scope.name} · ${ownerTx}`],
      ['导出时间', cc.fmt.full(new Date().toISOString())],
      [],
      ['日期', '当日建单数', '成本合计(元)', '环比涨跌'],
      ...series.map((p) => [p.date.slice(5), p.count, yuanText(p.cents), p.delta === null ? '' : `${(p.delta * 100).toFixed(2)}%`]),
      [],
      ['累计成本', yuanText(total), '日均', yuanText(avg)],
    ]);
    host.toast('曲线数据已导出', 'ok');
  };
  return (
    <Modal size="wide" badge="chart" title="每日成本曲线" sub={`${cc.scope.name} · ${ownerTx} · 按建单日期汇总`} testId="cc-trend">
      <div className="chart-card">
        <div className="chart-head">
          <h4>每天建单的成本合计</h4>
          <span className="sub">日期下方为环比涨跌</span>
          <span className="legend">
            <i>
              <span className="ln" />
              成本合计
            </i>
          </span>
        </div>
        <LineChart points={series.map((p) => ({ label: p.label, value: p.cents / 100, delta: p.delta }))} fmt={(v) => (v >= 10000 ? `${(v / 10000).toFixed(1)}万` : `¥${Math.round(v)}`)} />
      </div>
      <div className="sum-grid">
        <div className="sum-box">
          <div className="k">累计成本</div>
          <div className="v">¥{yuanText(total)}</div>
        </div>
        <div className="sum-box">
          <div className="k">日均</div>
          <div className="v">¥{yuanText(avg)}</div>
        </div>
        <div className="sum-box">
          <div className="k">最高（{max.label}）</div>
          <div className="v">¥{yuanText(max.cents)}</div>
        </div>
        <div className="sum-box">
          <div className="k">今日环比</div>
          <div className={cn('v', mom > 0 ? 'up' : mom < 0 && 'down')}>
            {mom > 0 ? '+' : ''}
            {(mom * 100).toFixed(1)}%
          </div>
        </div>
      </div>
      <DetailBox title="明细" count={`${series.length} 天`} maxHeight={240} className="cc-mt14">
        <table className="dtable">
          <thead>
            <tr>
              <th>日期</th>
              <th className="r">当日建单</th>
              <th className="r">成本合计</th>
              <th className="r">环比涨跌</th>
            </tr>
          </thead>
          <tbody>
            {[...series].reverse().map((p) => (
              <tr key={p.date}>
                <td>{p.label}</td>
                <td className="r num">{p.count} 张</td>
                <td className="r num cc-strong">¥{yuanText(p.cents)}</td>
                <td className="r">
                  {p.delta === null ? (
                    <span className="cc-faint">—</span>
                  ) : Math.abs(p.delta) < 0.0001 ? (
                    <span className="cc-faint">持平</span>
                  ) : (
                    <span className={p.delta > 0 ? 'cc-up' : 'cc-down'}>
                      {p.delta > 0 ? '↑ ' : '↓ '}
                      {deltaText(p.delta)}
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </DetailBox>
      <div className="export-actions cc-mt14">
        <button type="button" className="btn ghost" onClick={exportTrend}>
          <Ic n="download" />
          导出曲线数据
        </button>
        <button type="button" className="btn ghost" onClick={host.close}>
          关闭
        </button>
      </div>
    </Modal>
  );
}
