// 成本卡系统的几个弹窗（照样稿）：成本卡已生成（带转交）、卡片明细、转交成本卡、当日出单完成（带转交、导出、打印）。
// 转交：系统不直接发邮件、发微信（PENDING_DECISIONS CC20）——发到邮箱是打开邮件、内容填好，转发到微信是复制内容；做完记一条转交。

import { useState } from 'react';
import { COST_BOARD_LABELS, yuanText, type CostCard, type CostCardIssue } from '@shared/cost-cards';
import { uuid } from '../../lib/utils';
import { failText, unsettledText, useCc, useUnsettled, writeOp, type CcCtx } from './cc-context';
import {
  CardPrint,
  CHANNEL_LABELS,
  cardText,
  deliver,
  DetailBox,
  downloadCsv,
  exportCardCsv,
  Ic,
  LinesTable,
  Modal,
  SendBlock,
  SendButtons,
  SendSuccess,
  useHost,
  yuan,
  type SendChannel,
} from './cc-kit';

type Host = ReturnType<typeof useHost>;
type SendTarget = { cardId: number } | { issueId: number };

/** 这一张卡（这一次出单）还有没结论的转交记录 */
function useSendPending(cc: CcCtx, target: SendTarget): boolean {
  return useUnsettled(cc, 'cost_card_send', (op) => {
    const b = op.body as Partial<Record<'cardId' | 'issueId', number>> | null;
    return 'cardId' in target ? b?.cardId === target.cardId : b?.issueId === target.issueId;
  });
}

/**
 * 发出去（打开邮件 / 复制）并记一条转交；没填收件人、复制不了、上一次转交还没结论时返回 false。
 * 转交记录和别的写入一样带操作编号、先存本机再发（lib/erpPending）：没收到结果时在页面上方「结果待确认」里查回、原样重提或确认作废，
 * 有结论以前这张卡（这一次出单）不再记新的转交
 */
async function sendOut(cc: CcCtx, host: Host, pending: boolean, target: SendTarget, channel: SendChannel, to: string, text: { subject: string; body: string }): Promise<boolean> {
  if (!to) {
    host.toast('请填写收件人', 'info');
    return false;
  }
  if (pending) {
    host.toast(unsettledText('转交'), 'info');
    return false;
  }
  if (!(await deliver(channel, to, text))) {
    host.toast('这台设备没能复制，请用「导出」存成表格再发', 'info');
    return false;
  }
  const what = 'cardId' in target ? '成本卡' : '出单表';
  try {
    await writeOp(cc, {
      type: 'cost_card_send',
      url: '/api/erp/cost-cards/sends',
      body: { clientKey: uuid(), ...target, channel, recipient: to },
      summary: `转交${what} · ${CHANNEL_LABELS[channel]} · ${to}`,
    });
  } catch (e) {
    // 邮件已经打开、内容已经复制，照样算发出去了；只是转交记录没记上或还不确定
    host.toast(failText(e, '转交记录'), 'info');
  }
  void cc.refresh();
  return true;
}

/** 一键生成成本以后（样稿的 openGenerated） */
export function GeneratedModal({ card }: { card: CostCard }) {
  const cc = useCc();
  const host = useHost();
  const [busy, setBusy] = useState<SendChannel | null>(null);
  const [sent, setSent] = useState<{ channel: SendChannel; to: string; at: string } | null>(null);
  const sendPending = useSendPending(cc, { cardId: card.id });
  const send = async (channel: SendChannel, to: string) => {
    setBusy(channel);
    const ok = await sendOut(cc, host, sendPending, { cardId: card.id }, channel, to, cardText(card, cc.fmt));
    setBusy(null);
    if (ok) setSent({ channel, to, at: new Date().toISOString() });
  };
  return (
    <Modal badge="check" title="成本卡已生成" sub={`${card.name} · ${COST_BOARD_LABELS[card.board]} · ${card.lines.length} 项原料 · 经办人 ${card.createdBy}`} testId="cc-generated">
      {sent ? (
        <SendSuccess
          channel={sent.channel}
          to={sent.to}
          lead={
            <>
              成本卡「{card.name}」的明细已{sent.channel === 'mail' ? '填进邮件' : '复制'}。
              <br />
              {sent.channel === 'mail' ? '在邮件里点发送即可。' : '到微信里粘贴发给对方。'}
            </>
          }
          meta={[
            { k: '成本合计', v: yuan(card.totalCents) },
            { k: '发送方式', v: CHANNEL_LABELS[sent.channel] },
            { k: '发送时间', v: cc.fmt.time(sent.at) },
          ]}
        >
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              host.close();
              cc.go('today');
            }}
          >
            去当日汇总
          </button>
          <button type="button" className="btn primary" onClick={host.close}>
            完成
          </button>
        </SendSuccess>
      ) : (
        <>
          <div className="result-total">
            <span className="lb">成本合计</span>
            <i>每份</i>
            <b data-testid="cc-generated-total">{yuan(card.totalCents)}</b>
          </div>
          <DetailBox title="成本明细" count={`${card.lines.length} 项`} asDetails>
            <LinesTable lines={card.lines} />
          </DetailBox>
          <SendBlock title="转交成本卡" hint="成本卡明细会填进邮件，或复制后到微信粘贴给收件人" initial={card.sentTo ?? ''} busy={busy} onSend={(c, to) => void send(c, to)} />
          <div className="or-sep">或</div>
          <div className="export-actions">
            <button type="button" className="btn ghost" onClick={() => exportCardCsv(card, cc.fmt)}>
              <Ic n="download" />
              导出成本表
            </button>
            <button type="button" className="btn ghost" onClick={() => host.print(<CardPrint card={card} fmt={cc.fmt} />)}>
              <Ic n="print" />
              打印 / 存为 PDF
            </button>
          </div>
          <p className="foot-note">这张卡已计入「当日汇总」，下班前可以合并一键出单</p>
        </>
      )}
    </Modal>
  );
}

/** 卡片明细（样稿的 openCardDetail）：现价合计、比建单时涨跌、明细、导出、转交 */
export function CardDetailModal({ card }: { card: CostCard }) {
  const cc = useCc();
  const host = useHost();
  const delta = card.totalCents - card.baseTotalCents;
  return (
    <Modal
      size="wide"
      badge="card"
      title={card.name}
      sub={`${COST_BOARD_LABELS[card.board]} · ${card.lines.length} 项原料 · 经办人 ${card.createdBy} · ${cc.fmt.full(card.createdAt)}`}
      testId="cc-detail"
    >
      <div className="result-total">
        <span className="lb">成本合计</span>
        <i>{delta ? '价格已变动' : '价格未变动'}</i>
        <b>{yuan(card.totalCents)}</b>
      </div>
      {delta ? (
        <div className={`cc-delta ${delta > 0 ? 'up' : 'down'} cc-mt10`}>
          建单时 {yuan(card.baseTotalCents)} → 现价 {yuan(card.totalCents)}
          <em>
            {delta > 0 ? '↑ +' : '↓ −'}¥{yuanText(Math.abs(delta))}
          </em>
          <span className="tag">已自动更新</span>
        </div>
      ) : null}
      <DetailBox title="成本明细" count={`${card.lines.length} 项`} maxHeight={320}>
        <LinesTable lines={card.lines} />
      </DetailBox>
      <div className="export-actions cc-mt16">
        <button type="button" className="btn ghost" onClick={() => exportCardCsv(card, cc.fmt)}>
          <Ic n="download" />
          导出成本卡
        </button>
        <button type="button" className="btn primary" onClick={() => host.open(<SendCardModal card={card} />)}>
          <Ic n="send" />
          {card.sentTo ? `发送给 ${card.sentTo}` : '发送'}
        </button>
      </div>
    </Modal>
  );
}

/** 转交成本卡（样稿的 sendCardQuick） */
export function SendCardModal({ card }: { card: CostCard }) {
  const cc = useCc();
  const host = useHost();
  const [to, setTo] = useState(card.sentTo ?? '');
  const [busy, setBusy] = useState<SendChannel | null>(null);
  const sendPending = useSendPending(cc, { cardId: card.id });
  const send = async (channel: SendChannel, recipient: string) => {
    setBusy(channel);
    const ok = await sendOut(cc, host, sendPending, { cardId: card.id }, channel, recipient, cardText(card, cc.fmt));
    setBusy(null);
    if (!ok) return;
    host.close();
    host.toast(channel === 'mail' ? `已打开邮件，发给 ${recipient}` : `已复制，到微信里发给 ${recipient}`, 'ok');
  };
  return (
    <Modal badge="send" title="转交成本卡" sub={`${card.name} · ${yuan(card.totalCents)}`} testId="cc-send-card">
      <p className="cc-send-lead">发到邮箱会打开邮件、内容已填好；转发到微信会复制内容，粘贴给收件人即可。</p>
      <SendButtons to={to} setTo={setTo} busy={busy} onSend={(c, r) => void send(c, r)} first />
    </Modal>
  );
}

/** 当日出单完成（样稿的 openBill）：出单号、合计、明细；转交、导出、打印 */
export function BillModal({ issue, cards }: { issue: CostCardIssue; cards: readonly CostCard[] }) {
  const cc = useCc();
  const host = useHost();
  const [busy, setBusy] = useState<SendChannel | null>(null);
  const [sent, setSent] = useState<{ channel: SendChannel; to: string } | null>(null);
  const sendPending = useSendPending(cc, { issueId: issue.id });
  const centsOf = new Map(issue.cards.map((c) => [c.cardId, c]));
  const rows = cards.filter((c) => centsOf.has(c.id)).map((c) => ({ card: c, cents: centsOf.get(c.id)!.cents, lines: centsOf.get(c.id)!.lineCount }));
  const text = () => ({
    subject: `当日成本出单表｜${issue.issueNo}`,
    body: [
      `当日成本出单表｜出单号 ${issue.issueNo}`,
      `出单时间：${cc.fmt.full(issue.issuedAt)} ｜ 共 ${rows.length} 张`,
      ...rows.map((r, i) => `${i + 1}. ${r.card.name}（${COST_BOARD_LABELS[r.card.board]} · ${r.card.createdBy}）${yuan(r.cents)}`),
      `本单总额：${yuan(issue.totalCents)}`,
    ].join('\n'),
  });
  const send = async (channel: SendChannel, to: string) => {
    setBusy(channel);
    const ok = await sendOut(cc, host, sendPending, { issueId: issue.id }, channel, to, text());
    setBusy(null);
    if (ok) setSent({ channel, to });
  };
  const exportBill = () => {
    downloadCsv(`当日出单_${issue.issueNo}.csv`, [
      ['当日出单表'],
      ['出单号', issue.issueNo],
      ['出单时间', cc.fmt.full(issue.issuedAt)],
      ['部门', cc.scope.name],
      ['卡数', rows.length, '本单总额', yuanText(issue.totalCents)],
      [],
      ['序号', '品名', '板块', '经办人', '原料项数', '成本合计(元)', '建单时间'],
      ...rows.map((r, i) => [i + 1, r.card.name, COST_BOARD_LABELS[r.card.board], r.card.createdBy, r.lines, yuanText(r.cents), cc.fmt.full(r.card.createdAt)]),
      [],
      ['', '', '', '', '合计', yuanText(issue.totalCents)],
    ]);
    host.toast('出单表已导出', 'ok');
  };
  const printBill = () =>
    host.print(
      <div className="print-doc">
        <h1>当日成本出单表</h1>
        <div className="pm">
          出单号：{issue.issueNo} ｜ 出单时间：{cc.fmt.full(issue.issuedAt)} ｜ 部门：{cc.scope.name} ｜ 共 {rows.length} 张
        </div>
        <table>
          <thead>
            <tr>
              <th className="cc-print-no">#</th>
              <th>品名</th>
              <th>板块</th>
              <th>经办人</th>
              <th className="r">项数</th>
              <th className="r">成本合计</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={r.card.id}>
                <td>{i + 1}</td>
                <td>{r.card.name}</td>
                <td>{COST_BOARD_LABELS[r.card.board]}</td>
                <td>{r.card.createdBy}</td>
                <td className="r">{r.lines}</td>
                <td className="r">{yuanText(r.cents)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="pt">
          <span>本单总额</span>
          <span>{yuan(issue.totalCents)}</span>
        </div>
        <div className="pf">本表由「成本卡系统」生成 · 价格由供应链统一维护，改价后成本卡自动重算</div>
      </div>,
    );
  return (
    <Modal size="wide" badge="bill" title="当日出单完成" sub={`${cc.fmt.full(issue.issuedAt)} · 出单号 ${issue.issueNo}`} testId="cc-bill-done">
      {sent ? (
        <SendSuccess
          channel={sent.channel}
          to={sent.to}
          lead={
            <>
              出单号 {issue.issueNo}，本单总额 {yuan(issue.totalCents)}。
              <br />
              {rows.length} 张成本卡已合并出单。
            </>
          }
        >
          <button
            type="button"
            className="btn ghost"
            onClick={() => {
              host.close();
              cc.go('history');
            }}
          >
            去历史记录
          </button>
          <button type="button" className="btn primary" onClick={host.close}>
            完成
          </button>
        </SendSuccess>
      ) : (
        <>
          <div className="result-total">
            <span className="lb">{rows.length} 张成本卡合计</span>
            <i>本单总额</i>
            <b data-testid="cc-bill-total">{yuan(issue.totalCents)}</b>
          </div>
          <DetailBox title="出单明细" count={`${rows.length} 张`}>
            <table className="dtable">
              <thead>
                <tr>
                  <th>品名</th>
                  <th>板块</th>
                  <th>经办人</th>
                  <th className="r">项数</th>
                  <th className="r">成本合计</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.card.id}>
                    <td className="nm">{r.card.name}</td>
                    <td>{COST_BOARD_LABELS[r.card.board]}</td>
                    <td>{r.card.createdBy}</td>
                    <td className="r num">{r.lines}</td>
                    <td className="r num cc-strong">{yuan(r.cents)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </DetailBox>
          <SendBlock title="把出单发给财务" hint="出单明细会填进邮件，或复制后到微信粘贴给财务" initial="" busy={busy} onSend={(c, to) => void send(c, to)} />
          <div className="or-sep">或</div>
          <div className="export-actions">
            <button type="button" className="btn ghost" onClick={exportBill}>
              <Ic n="download" />
              导出出单表
            </button>
            <button type="button" className="btn ghost" onClick={printBill}>
              <Ic n="print" />
              打印 / 存为 PDF
            </button>
          </div>
        </>
      )}
    </Modal>
  );
}
