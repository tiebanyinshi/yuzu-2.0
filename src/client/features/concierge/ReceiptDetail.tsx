import { money } from './format';

import { CircleHelp, FileText, Pencil } from 'lucide-react';
import type { Receipt, WorkspaceData } from './types';
import { EvidenceImages } from './ReceiptEvidence';
import type { ReceiptDetailsInput } from './receipt-input';
import { Dialog, Notice, Status, date, displayMoney, DETAILS_LABELS, detailTime } from './ReceiptParts';

export function ReceiptDetail({ receipt, data, onClose, onEdit }: { receipt: Receipt; data: WorkspaceData; onClose: () => void; onEdit: () => void }) {
  const memberName = (id: string) => data.members.find((m) => m.id === id)?.name || '未匹配会员';
  const manager = data.user.role === 'manager';
  const canEdit = manager || !['已确认', '已作废'].includes(receipt.status);
  const totals = receipt.totals;
  const knownItems = (receipt.items || []).filter((i) => i.amountCents !== null);
  return (
    <Dialog title="消费明细与原始凭证" subtitle={`${receipt.number || '单号待核'} · ${receipt.store || '门店待核'}`} onClose={onClose} wide>
      <div className="modal-content receipt-editor-content">
        <div className="receipt-detail-banner">
          <div>
            <span>实际结算金额</span>
            <strong>{receipt.amountCents == null ? '金额待核' : `¥ ${money(receipt.amountCents)}`}</strong>
            <p>
              {memberName(receipt.memberId)} · {receipt.kind} · {date(receipt.occurredAt)}
            </p>
          </div>
          <Status value={receipt.status} />
        </div>
        <div className="receipt-review-grid detailed-review-grid">
          <div className="receipt-left-column">
            <EvidenceImages ids={receipt.uploadIds || []} />
            <details className="ocr-text-details">
              <summary>查看完整识别原文</summary>
              <pre>{receipt.rawText || '此记录没有识别原文。'}</pre>
            </details>
          </div>
          <section className="receipt-detail-fields">
            <h3 className="detail-section-title">
              逐项消费明细 <span className="count-tag">{receipt.items?.length || 0}项</span>
            </h3>
            {receipt.items?.length ? (
              <>
                <div className="receipt-detail-items">
                  {receipt.items.map((item, i) => (
                    <article className="receipt-detail-item" key={i}>
                      <div className="receipt-detail-item-name">
                        <span>{i + 1}</span>
                        <strong>{item.name || '项目名称待核'}</strong>
                        <b className={item.amountCents === 0 ? 'zero-price' : ''}>{item.amountCents == null ? '金额未明确' : `¥ ${money(item.amountCents)}`}</b>
                      </div>
                      <div className="receipt-detail-item-meta">
                        <span>数量：{item.quantity || '票面未明确'}</span>
                        {item.packageIncluded && <em>套餐内未单独标价</em>}
                        <span>单价：{displayMoney(item.unitPriceCents)}</span>
                        {item.amountCents === 0 && <em>0元项目</em>}
                      </div>
                      {item.ocrName && item.ocrName !== item.name && <p className="item-ocr-name">识别原名：{item.ocrName}</p>}
                      {item.rawText && (
                        <details className="item-raw-text">
                          <summary>项目原文</summary>
                          <p>{item.rawText}</p>
                        </details>
                      )}
                    </article>
                  ))}
                </div>
                <div className="item-detail-summary">
                  <span>已记录项目金额合计</span>
                  <strong>¥ {money(knownItems.reduce((n, i) => n + (i.amountCents ?? 0), 0))}</strong>
                  {knownItems.length !== receipt.items.length && <small>另有{receipt.items.length - knownItems.length}项金额未明确</small>}
                </div>
                <p className="items-help">项目合计与实际支付分别展示，优惠、抹零等可能使两者不同。</p>
              </>
            ) : (
              <div className="legacy-items-empty">
                <FileText size={24} />
                <h4>此记录尚无逐项结构化明细</h4>
                <p>旧记录未保存的项目不会根据结算金额补造。可查看原图与原文，按权限补录后保留更正记录。</p>
                {receipt.itemsText && <pre>{receipt.itemsText}</pre>}
              </div>
            )}
            <h3 className="detail-section-title receipt-detail-section">票面金额口径</h3>
            <dl className="receipt-totals-list">
              {[
                ['票面小计', totals?.subtotalCents],
                ['票面应付', totals?.dueCents],
                ['票面抹零 / 舍入', totals?.roundingCents],
                ['票面支付合计', totals?.paidCents],
                ['实际结算金额', receipt.amountCents],
              ].map(([label, n]) => (
                <div key={String(label)}>
                  <dt>{label}</dt>
                  <dd>{displayMoney(n as number | null | undefined)}</dd>
                </div>
              ))}
            </dl>
            <h3 className="detail-section-title receipt-detail-section">实际支付分录</h3>
            {receipt.payments.length ? (
              <div className="receipt-payment-details">
                {receipt.payments.map((p, i) => (
                  <article key={i}>
                    <div>
                      <strong>{p.method}</strong>
                      <b>¥ {money(p.amountCents)}</b>
                    </div>
                    <p>票面支付原文：{p.originalMethod || '未单独保存'}</p>
                    {p.method === '会员扣卡' && (
                      <p>
                        实际扣卡会员：
                        {p.memberId ? memberName(p.memberId) : '待核实'}
                      </p>
                    )}
                  </article>
                ))}
              </div>
            ) : (
              <p className="items-help">尚无已核实支付分录。</p>
            )}
            <h3 className="detail-section-title receipt-detail-section">票头与打印信息</h3>
            <dl className="detail-grid receipt-header-details">
              {(Object.keys(DETAILS_LABELS) as Array<keyof ReceiptDetailsInput>).map((key) => (
                <div key={key}>
                  <dt>{DETAILS_LABELS[key]}</dt>
                  <dd>{receipt.details?.[key] ? (key === 'printedAt' ? detailTime(receipt.details[key]).replace('T', ' ') : receipt.details[key]) : '票面未明确 / 未记录'}</dd>
                </div>
              ))}
            </dl>
            {!!receipt.warnings?.length && (
              <section className="ocr-warning-box">
                <h3>
                  <CircleHelp size={16} />
                  保留的识别提示
                </h3>
                <ul>
                  {receipt.warnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </section>
            )}
            {receipt.note && (
              <>
                <h3 className="detail-section-title receipt-detail-section">业务说明</h3>
                <div className="preferences-box">{receipt.note}</div>
              </>
            )}
            <dl className="detail-grid receipt-audit-info">
              <div>
                <dt>上传 / 登记人</dt>
                <dd>{receipt.createdByName}</dd>
              </div>
              <div>
                <dt>登记时间</dt>
                <dd>{date(receipt.createdAt)}</dd>
              </div>
              <div>
                <dt>核对确认人</dt>
                <dd>{receipt.confirmedByName || '尚未确认'}</dd>
              </div>
              <div>
                <dt>确认时间</dt>
                <dd>{receipt.confirmedAt ? date(receipt.confirmedAt) : '尚未确认'}</dd>
              </div>
              <div>
                <dt>核对方式</dt>
                <dd>
                  {receipt.review?.mode === 'exceptions'
                    ? receipt.review.summaryConfirmed
                      ? '已核实必要异常并确认整单'
                      : '异常核对草稿，未确认整单'
                    : receipt.itemsReviewed
                      ? '已逐项对照原图'
                      : '旧记录未保存核对方式'}
                </dd>
              </div>
            </dl>
            <Notice>此处查看消费凭证，不进行扣款。消费记录与余额快照分别保留，不根据时间或金额自动关联。</Notice>
          </section>
        </div>
      </div>
      <div className="modal-footer">
        <span className="muted small">只读详情，编辑需单独进入核对页</span>
        <button className="btn btn-secondary" onClick={onClose}>
          关闭
        </button>
        {canEdit && (
          <button className="btn btn-primary" onClick={onEdit}>
            <Pencil size={15} />
            编辑 / 核对
          </button>
        )}
      </div>
    </Dialog>
  );
}
