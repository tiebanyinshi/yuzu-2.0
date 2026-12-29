import { money } from './format';
import { NativeSpendingList } from './NativeSpending';
import { memberGrade } from './NativeIntegration';
import { useCan } from '../../lib/session';

import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ArrowRight, CalendarDays, Check, FileText, HeartHandshake, ShieldCheck, Wallet, X, Camera, ClipboardList, Eye, Pencil } from 'lucide-react';
import type { Member, Task, Receipt } from './types';
import { Field, Empty, date, iso, initial, uid } from './WorkspaceParts';
import { timelineFor } from './workspaceTimeline';
import type { ReactNode } from 'react';
import type { Modal } from './WorkspaceModal';
import type { WorkspaceSync } from './useWorkspaceSync';
import type { WorkspaceRecords } from './useWorkspaceRecords';

// 会员与时间线筛选的生命周期跟随工作台。重新打开会员时重置；弹出编辑窗时保留。
export function useMemberDrawer() {
  const [drawerId, setDrawerId] = useState<string | null>(null);
  const [drawerTab, setDrawerTab] = useState('timeline');
  const [timelineType, setTimelineType] = useState('all');
  const [timelineMonth, setTimelineMonth] = useState('');
  const [timelineLimit, setTimelineLimit] = useState(20);
  const noteRequest = useRef('');
  useEffect(() => {
    if (!drawerId) return;
    const before = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = before;
    };
  }, [drawerId]);
  function openMember(id: string) {
    noteRequest.current = uid();
    setDrawerId(id);
    setDrawerTab('timeline');
    setTimelineType('all');
    setTimelineMonth('');
    setTimelineLimit(20);
  }

  return { drawerId, setDrawerId, drawerTab, setDrawerTab, timelineType, setTimelineType, timelineMonth, setTimelineMonth, timelineLimit, setTimelineLimit, noteRequest, openMember };
}
interface Props {
  drawer: ReturnType<typeof useMemberDrawer>;
  records: WorkspaceRecords;
  sync: Pick<WorkspaceSync, 'busy' | 'mutate'>;
  member: Member;
  openModal: (value: Omit<Modal, 'key'>) => void;
  viewReceipt: (r: Receipt) => void;
  setBalanceDetailId: (id: string | null) => void;
  balance: ReactNode;
  renderTasks: (props: { items: Task[] }) => ReactNode;
  renderReceipts: (props: { items: Receipt[] }) => ReactNode;
}
export function MemberDrawer({ drawer, records, sync, member, openModal, viewReceipt, setBalanceDetailId, balance, renderTasks, renderReceipts }: Props) {
  const { setDrawerId, drawerTab, setDrawerTab, timelineType, setTimelineType, timelineMonth, setTimelineMonth, timelineLimit, setTimelineLimit, noteRequest } = drawer;
  const { data, staff, receipts, tasks, visits } = records;
  const { busy, mutate } = sync;
  const canNative = useCan();
  async function submitNote(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    if (
      await mutate(
        'saveNote',
        {
          memberId: member.id,
          content: String(f.get('content') || '').trim(),
          nextAt: iso(String(f.get('nextAt') || '')),
        },
        noteRequest.current || uid(),
      )
    ) {
      form.reset();
      noteRequest.current = uid();
    }
  }

  return (
    <div className="drawer-layer">
      <div className="drawer-scrim" onClick={() => setDrawerId(null)} />
      <aside key={member.id} className="member-drawer service-member-drawer" aria-label={`${member.name}的会员档案`}>
        <div className="drawer-heading">
          <span>
            会员档案 · <b className="code-label">{member.code}</b>
          </span>
          <button className="icon-btn" aria-label="关闭会员详情" onClick={() => setDrawerId(null)}>
            <X size={21} />
          </button>
        </div>
        <div className="drawer-profile">
          <span className="avatar big-avatar">{initial(member.name)}</span>
          <div>
            <h2>{member.name}</h2>
            <p>{member.phone || '手机号未填写'}</p>
            <span className="tier-tag">{memberGrade(member)}</span>
          </div>
          <button className="btn btn-secondary small-btn" onClick={() => openModal({ kind: 'member', member })}>
            <Pencil size={13} />
            编辑
          </button>
        </div>
        <div className="drawer-balance">
          <div>
            <small>{member.nativeMember ? '系统实时余额' : '系统余额待关联'}</small>
            <strong>{balance}</strong>
            <p>
              {member.nativeMember
                ? `本金 ¥${money(member.nativeMember.principalCents)} ＋ 赠金 ¥${money(member.nativeMember.bonusCents)} · 与前台同步`
                : '请关联前台会员，历史人工记录可在历史核对页查看'}
            </p>
          </div>
        </div>
        <div className="member-quick-actions">
          <button onClick={() => openModal({ kind: 'appointment', member })}>
            <CalendarDays size={16} />
            录预约
          </button>
          <button onClick={() => openModal({ kind: 'visit', member })}>
            <HeartHandshake size={16} />
            开始接待
          </button>
          <button onClick={() => openModal({ kind: 'task', member })}>
            <ClipboardList size={16} />
            新建待办
          </button>
        </div>
        <div className="drawer-tabs">
          {[
            ['timeline', '全程记录'],
            ['overview', '基本档案'],
            ['balances', '历史核对'],
            ['receipts', '消费记录'],
            ['notes', '服务记录'],
          ].map(([id, label]) => (
            <button key={id} className={drawerTab === id ? 'selected' : ''} onClick={() => setDrawerTab(id!)}>
              {label}
            </button>
          ))}
        </div>
        <div className="drawer-body">
          {drawerTab === 'overview' && (
            <>
              <h3 className="detail-section-title">基本信息</h3>
              {member.nativeMemberId && canNative('member.read') && (
                <a className="native-link" href={`/crm?m=${member.nativeMember?.id || member.nativeMemberId}`} target="_blank" rel="noreferrer">
                  查看关联企业会员 #{member.nativeMemberId}
                </a>
              )}
              <dl className="detail-grid">
                {[
                  ['会员编码', member.code],
                  ['收银卡号', member.cardNo || '未填写'],
                  ['负责管家', staff(member.ownerId)],
                  ['系统建档日期', member.joinedAt || date(member.createdAt, false)],
                  ['会员来源', member.source || '未填写'],
                  ['系统档阶', memberGrade(member)],
                  ['建档人', member.createdByName || '已记录'],
                  ['最后修改人', member.updatedByName || member.createdByName || '已记录'],
                ].map(([k, v]) => (
                  <div key={k}>
                    <dt>{k}</dt>
                    <dd>{v}</dd>
                  </div>
                ))}
              </dl>
              <h3 className="detail-section-title">服务偏好</h3>
              <div className="preferences-box">{member.preferences || '暂无记录。可逐步补充客户主动表达的服务偏好。'}</div>
              <div className="detail-notice">
                <ShieldCheck size={15} />
                会员身份、档阶和余额实时同步；服务档案编号只用于管家记录。
              </div>
              <h3 className="detail-section-title">当前未结事项</h3>
              {renderTasks({
                items: tasks.filter((t) => t.memberId === member.id && t.status !== '已完成'),
              })}
            </>
          )}
          {drawerTab === 'timeline' &&
            (() => {
              const events = timelineFor(data, member.id);
              const shown = events.filter((e) => (timelineType === 'all' || e.type === timelineType) && (!timelineMonth || e.at.startsWith(timelineMonth)));
              return (
                <>
                  <div className="timeline-controls">
                    <select
                      value={timelineType}
                      onChange={(e) => {
                        setTimelineType(e.target.value);
                        setTimelineLimit(20);
                      }}
                      aria-label="记录类型"
                    >
                      <option value="all">全部记录</option>
                      {[...new Set(events.map((e) => e.type))].map((t) => (
                        <option key={t}>{t}</option>
                      ))}
                    </select>
                    <input
                      type="month"
                      value={timelineMonth}
                      onChange={(e) => {
                        setTimelineMonth(e.target.value);
                        setTimelineLimit(20);
                      }}
                      aria-label="记录月份"
                    />
                    <span>{shown.length}条记录</span>
                  </div>
                  <div className="history-list">
                    {shown.slice(0, timelineLimit).map((e) => (
                      <article className="history-item" key={e.id}>
                        <span className="timeline-dot" />
                        <div className="history-top">
                          <strong>
                            <span className="tier-tag">{e.type}</span> {e.title}
                          </strong>
                          <small>{date(e.at)}</small>
                        </div>
                        <div className="history-note">{e.content}</div>
                        <p>实际记录：{e.actor}</p>
                        {e.amountCents != null && <div className="timeline-money">¥ {money(e.amountCents)}</div>}
                        {e.source === 'receipt' && (
                          <button
                            className="text-btn"
                            onClick={() => {
                              const r = receipts.find((x) => x.id === e.sourceId);
                              if (r) viewReceipt(r);
                            }}
                          >
                            查看原图与核对记录
                            <ArrowRight size={13} />
                          </button>
                        )}
                        {e.source === 'balance' && (
                          <button className="text-btn" onClick={() => setBalanceDetailId(e.sourceId || null)}>
                            查看余额依据与原图
                            <ArrowRight size={13} />
                          </button>
                        )}
                        {e.source === 'appointment' && (
                          <button
                            className="text-btn"
                            onClick={() => {
                              const a = data.appointments.find((x) => x.id === e.sourceId);
                              if (a)
                                openModal({
                                  kind: 'appointment',
                                  appointment: a,
                                });
                            }}
                          >
                            预约详情
                            <ArrowRight size={13} />
                          </button>
                        )}
                        {e.source === 'task' && (
                          <button
                            className="text-btn"
                            onClick={() => {
                              const t = tasks.find((x) => x.id === e.sourceId);
                              if (t) openModal({ kind: 'task', task: t });
                            }}
                          >
                            事项详情
                            <ArrowRight size={13} />
                          </button>
                        )}
                        {e.source === 'visit' && (
                          <button
                            className="text-btn"
                            onClick={() => {
                              const v = visits.find((x) => x.id === e.sourceId);
                              if (v) openModal({ kind: 'visit', visit: v });
                            }}
                          >
                            服务详情
                            <ArrowRight size={13} />
                          </button>
                        )}
                      </article>
                    ))}
                  </div>
                  {!shown.length && <Empty title="当前条件下没有记录" text="试试其他类型或月份。" />}
                  {shown.length > timelineLimit && (
                    <button className="btn btn-secondary full-width" onClick={() => setTimelineLimit((n) => n + 20)}>
                      再看20条记录
                    </button>
                  )}
                </>
              );
            })()}
          {drawerTab === 'balances' && (
            <>
              <div className="detail-notice">
                <ShieldCheck size={15} />
                人工核对保留作历史依据；当前系统余额由前台同步，凭证不会改写钱包。
              </div>
              {data.balances.some((b) => b.memberId === member.id) ? (
                <div className="history-list">
                  {data.balances
                    .filter((b) => b.memberId === member.id)
                    .map((b, i) => (
                      <article className="history-item" key={b.id}>
                        <span className="timeline-dot" />
                        <div className="history-top">
                          <button className="history-balance-amount" onClick={() => setBalanceDetailId(b.id)}>
                            <strong>¥ {money(b.amountCents)}</strong>
                            <Eye size={13} />
                          </button>
                          {i === 0 && <span className="tier-tag">最新记录</span>}
                        </div>
                        <p>
                          {date(b.checkedAt)} · 核对：{b.actorName}
                        </p>
                        <small>来源：{b.source || '未填写'}</small>
                        <div className="history-note">{b.note}</div>
                        <button className="balance-history-open" onClick={() => setBalanceDetailId(b.id)}>
                          <span>
                            <Camera size={14} />
                            {b.uploadIds?.length || 0}张依据照片 · {b.receiptIds?.length || 0}条人工关联消费单
                          </span>
                          <span>
                            查看核对依据
                            <ArrowRight size={14} />
                          </span>
                        </button>
                      </article>
                    ))}
                </div>
              ) : (
                <Empty icon={Wallet} title="没有历史人工核对记录" text="当前余额以会员系统为准。" />
              )}
            </>
          )}
          {drawerTab === 'receipts' && (
            <>
              <NativeSpendingList key={member.id} member={member} />
              <h3 className="native-service-heading">小票与消费凭证</h3>
              <div className="detail-notice">
                <FileText size={15} />
                只显示明确关联的消费凭证，点开可查看每项明细和原始照片；待核与已确认分开。
              </div>
              {renderReceipts({
                items: receipts.filter((r) => r.memberId === member.id || r.payments.some((p) => p.memberId === member.id)),
              })}
            </>
          )}
          {drawerTab === 'notes' && (
            <>
              <form className="note-form" onSubmit={submitNote}>
                <label htmlFor="service-note">新增服务记录</label>
                <textarea id="service-note" name="content" required maxLength={2000} rows={4} placeholder="记录实际服务、客户反馈或待跟进事项…" />
                <Field label="下次跟进时间（中国时间，选填）">
                  <input name="nextAt" type="datetime-local" />
                </Field>
                <div className="note-form-actions">
                  <button type="button" className="text-btn" onClick={() => openModal({ kind: 'task', member })}>
                    需要负责人接续？创建待办
                  </button>
                  <button className="btn btn-primary" disabled={busy}>
                    <Check size={15} />
                    保存记录
                  </button>
                </div>
              </form>
              {data.notes.filter((n) => n.memberId === member.id).length ? (
                <div className="history-list">
                  {data.notes
                    .filter((n) => n.memberId === member.id)
                    .map((n) => (
                      <article className="history-item" key={n.id}>
                        <span className="timeline-dot" />
                        <div className="history-top">
                          <strong>{n.actorName}</strong>
                          <small>{date(n.createdAt)}</small>
                        </div>
                        <div className="history-note">{n.content}</div>
                        {n.nextAt && <p className="orange-text">下次跟进：{date(n.nextAt)}</p>}
                      </article>
                    ))}
                </div>
              ) : (
                <Empty title="暂无服务记录" text="从本次接待开始，留下可以接续的信息。" />
              )}
            </>
          )}
        </div>
      </aside>
    </div>
  );
}
