// 后台「微信小程序」→「客服咨询」（方案 B 客服部实时坐席工作台，权限 mp.support）：
//   · 实时接待工作台（每 3 秒自动刷新队列与当前会话消息）：排队待接入、我接待中、全部会话、历史已完结；
//   · 会话详情：实时消息流、接入会话（行锁防抢单）、发送文本与快捷业务卡片、转交同事、结束会话；
//   · 右侧会员 360° 档案：已绑定会员实时展示等级、本金/赠金余额、可用券数、最近 5 笔流水与历史工单；
//   · 留言与回访工单池：处理非人工时段留言、预约回电及低分主管回访单；
//   · 客服规则设置：开关、人工时段（门店时区）、欢迎语、非时段提示语，带版本号乐观锁保护。

import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, Headphones, MessageSquareText, PhoneCall, RefreshCw, Send, Settings2, Sparkles, UserCheck, Users } from 'lucide-react';
import {
  MP_SUPPORT_TICKET_STATUS_LABELS,
  MP_SUPPORT_TOPIC_LABELS,
  type MpAdminData,
  type MpSupportAdminData,
  type MpSupportAdminSessionDetail,
  type MpSupportAdminSessionRow,
  type MpSupportAdminTicketRow,
  type MpSupportCard,
  type MpSupportMode,
  type MpSupportTicketSource,
  type MpSupportTicketStatus,
} from '@shared/mp';
import { api, errorMessage } from '../../lib/api';
import { useSession } from '../../lib/session';
import { cn, formatDateTime, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, Segmented, Select, Skeleton, Textarea } from '../../components/ui';
import { mpAdminKey, PendingUpdates, updateFailed } from './mpAdminShared';
import { sendUpdate, useMpPending } from './mpPending';

const supportKey = ['mp', 'support'] as const;
const detailKey = (id: number) => ['mp', 'support', 'session', id] as const;

type ViewTab = 'desk' | 'tickets' | 'settings';
type QueueFilter = 'queued' | 'mine' | 'open' | 'closed';

const MODE_META: Record<MpSupportMode, { label: string; tone: 'neutral' | 'moss' | 'yuzu' | 'ember' | 'lake' }> = {
  queued: { label: '排队待接', tone: 'ember' },
  active: { label: '人工中', tone: 'moss' },
  bot: { label: '智能接待', tone: 'lake' },
  closed: { label: '已结束', tone: 'neutral' },
};

const TICKET_SOURCE_LABEL: Record<MpSupportTicketSource, string> = {
  offline_message: '非时段留言',
  callback_request: '预约回电',
  low_rating: '低分主管回访',
};

const TICKET_STATUS_TONE: Record<MpSupportTicketStatus, 'ember' | 'yuzu' | 'moss'> = {
  open: 'ember',
  handling: 'yuzu',
  resolved: 'moss',
};

const QUICK_REPLIES = [
  '您好，已收到您的问题，我马上在门店系统为您核实，请稍候片刻。',
  '您的预约意向已登记，请问预计几点到店、同行几位客人？我马上通知前厅为您锁位。',
  '您名下的礼遇可在小程序「我的 → 待领取礼遇」打开核销码，到前厅礼宾台扫码领取即可。',
  '已为您核对好账单明细，如还有其他需要随时联系我们，期待您的光临！',
];

const PRESET_CARDS: { id: string; label: string; content: string; card: MpSupportCard }[] = [
  {
    id: 'gift',
    label: '推核销码指引卡',
    content: '已为您核对好名下礼遇状态，到店后在前厅礼宾台出示下方核销码即可直接领取：',
    card: {
      kind: 'gift',
      kicker: '客服推送 · 礼遇核销',
      title: '前往「待领取礼遇」出示核销码',
      desc: '核销地点：池里宝安店 · 前厅礼宾台（核销即失效）',
      primaryLabel: '打开待领取礼遇',
      primaryAction: 'open_gifts',
    },
  },
  {
    id: 'booking',
    label: '推预约确认卡',
    content: '已为您备注到店接待安排，到店向前厅礼宾台报登记手机号尾号即可优先办理：',
    card: {
      kind: 'booking',
      kicker: '客服部 · 接待确认',
      title: '已备注前厅优先接待',
      desc: '如需变更到店时间或同行人数，随时在此回复我们',
      primaryLabel: '查看门店价目',
      primaryAction: 'open_prices',
    },
  },
  {
    id: 'callback',
    label: '推回访跟进卡',
    content: '您反馈的情况客服部已登记专项跟进单，我们将联动对应部门核查并在 30 分钟内同步结果：',
    card: {
      kind: 'callback',
      kicker: '客服部专项跟进',
      title: '已受理 · 优先跟进核查中',
      desc: '您可随时在右上角「记录」查看回访进度',
      primaryLabel: '查看咨询记录',
      primaryAction: 'open_records',
    },
  },
];

function yuan(cents: number): string {
  const v = cents / 100;
  return `¥${v.toLocaleString('zh-CN', { minimumFractionDigits: cents % 100 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
}

export function SupportTab({ data }: { data: MpAdminData }) {
  const session = useSession();
  const [view, setView] = useState<ViewTab>('desk');
  const q = useQuery({
    queryKey: supportKey,
    queryFn: () => api.get<MpSupportAdminData>('/api/admin/mp/support'),
    refetchInterval: view === 'settings' ? false : 3000,
  });
  const pendingRules = useMpPending('support_rules_update');

  if (!q.data) return <Skeleton className="h-64" />;
  const d = q.data;

  return (
    <div className="space-y-4" data-testid="mp-support-workbench">
      {pendingRules.length > 0 && <PendingUpdates ops={pendingRules} data={data} />}

      {/* 顶部实时态势条 */}
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
        <Card className="p-3.5">
          <div className="flex items-center justify-between text-[12px] text-ink-3">
            <span>排队待接入</span>
            <Badge tone={d.stats.queued > 0 ? 'ember' : 'neutral'}>{d.humanOnline ? '人工在线' : '非时段'}</Badge>
          </div>
          <p className={cn('num mt-1.5 text-[24px] font-bold', d.stats.queued > 0 ? 'text-ember' : 'text-ink')}>{d.stats.queued}</p>
        </Card>
        <Card className="p-3.5">
          <p className="text-[12px] text-ink-3">我接待中</p>
          <p className="num mt-1.5 text-[24px] font-bold text-pine">{d.stats.mine}</p>
        </Card>
        <Card className="p-3.5">
          <p className="text-[12px] text-ink-3">全店人工接待中</p>
          <p className="num mt-1.5 text-[24px] font-bold text-ink">{d.stats.active}</p>
        </Card>
        <Card className="p-3.5">
          <p className="text-[12px] text-ink-3">待处理留言 / 回访</p>
          <p className={cn('num mt-1.5 text-[24px] font-bold', d.stats.openTickets > 0 ? 'text-yuzu-deep' : 'text-ink')}>{d.stats.openTickets}</p>
        </Card>
        <Card className="p-3.5">
          <p className="text-[12px] text-ink-3">今日已完结会话</p>
          <p className="num mt-1.5 text-[24px] font-bold text-ink">{d.stats.todayClosed}</p>
        </Card>
      </div>

      {/* 子视图切换 */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Segmented
          value={view}
          onChange={setView}
          ariaLabel="客服咨询工作台视图"
          options={[
            { value: 'desk', label: `实时接待台${d.stats.queued > 0 ? ` (${d.stats.queued} 待接)` : ''}` },
            { value: 'tickets', label: `留言与回访工单${d.stats.openTickets > 0 ? ` (${d.stats.openTickets})` : ''}` },
            { value: 'settings', label: '客服规则与时段' },
          ]}
        />
        <Button size="sm" variant="secondary" icon={<RefreshCw className="size-3.5" />} onClick={() => void q.refetch()}>
          立即刷新
        </Button>
      </div>

      {view === 'desk' ? (
        <SupportDesk d={d} myStaffId={session.staff.id} />
      ) : view === 'tickets' ? (
        <TicketsBoard tickets={d.tickets} />
      ) : (
        <SupportSettingsForm key={data.supportRules.version} rules={data.supportRules} pending={pendingRules.length > 0} />
      )}
    </div>
  );
}

// ───────────────────────── 三栏实时接待工作台 ─────────────────────────

function SupportDesk({ d, myStaffId }: { d: MpSupportAdminData; myStaffId: number }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [filter, setFilter] = useState<QueueFilter>(d.stats.queued > 0 ? 'queued' : 'open');
  const [selectedId, setSelectedId] = useState<number | null>(d.sessions[0]?.id ?? null);
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [transferTarget, setTransferTarget] = useState('');
  const feedRef = useRef<HTMLDivElement | null>(null);

  const filtered = useMemo(() => {
    return d.sessions.filter((s) => {
      if (filter === 'queued') return s.mode === 'queued';
      if (filter === 'mine') return s.mode === 'active' && s.assignedStaffId === myStaffId;
      if (filter === 'open') return s.mode !== 'closed';
      return s.mode === 'closed';
    });
  }, [d.sessions, filter, myStaffId]);

  useEffect(() => {
    if (selectedId && d.sessions.some((s) => s.id === selectedId)) return;
    setSelectedId(filtered[0]?.id ?? d.sessions[0]?.id ?? null);
  }, [d.sessions, filtered, selectedId]);

  const detailQ = useQuery({
    queryKey: detailKey(selectedId ?? 0),
    queryFn: () => api.get<MpSupportAdminSessionDetail>(`/api/admin/mp/support/sessions/${selectedId}`),
    enabled: selectedId !== null,
    refetchInterval: 3000,
  });

  const detail = detailQ.data ?? null;
  const msgCount = detail?.messages.length ?? 0;

  useEffect(() => {
    const el = feedRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [selectedId, msgCount]);

  const refreshAll = async () => {
    await Promise.all([
      qc.invalidateQueries({ queryKey: supportKey }),
      selectedId ? qc.invalidateQueries({ queryKey: detailKey(selectedId) }) : Promise.resolve(),
    ]);
  };

  const claim = async (id: number) => {
    setBusy(true);
    try {
      await api.post(`/api/admin/mp/support/sessions/${id}/claim`, {});
      await refreshAll();
      toast({ tone: 'success', title: '已接入该会话，现在可以开始回复顾客' });
    } catch (error) {
      toast({ tone: 'error', title: '未能接入会话', body: errorMessage(error) });
      await refreshAll();
    } finally {
      setBusy(false);
    }
  };

  const sendReply = async (content: string, card?: MpSupportCard | null) => {
    if (!selectedId || !content.trim() || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/admin/mp/support/sessions/${selectedId}/reply`, {
        clientKey: uuid(),
        content: content.trim(),
        ...(card ? { card } : {}),
      });
      setDraft('');
      await refreshAll();
    } catch (error) {
      toast({ tone: 'error', title: '发送失败', body: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const transferToAgent = async () => {
    const targetId = Number(transferTarget);
    if (!selectedId || !targetId || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/admin/mp/support/sessions/${selectedId}/transfer`, { targetStaffId: targetId });
      setTransferTarget('');
      await refreshAll();
      toast({ tone: 'success', title: '会话已转交给同事继续接待' });
    } catch (error) {
      toast({ tone: 'error', title: '转交失败', body: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const closeSession = async () => {
    if (!selectedId || busy) return;
    setBusy(true);
    try {
      await api.post(`/api/admin/mp/support/sessions/${selectedId}/close`, {});
      await refreshAll();
      toast({ tone: 'success', title: '会话已结束，已向顾客发送服务评价卡' });
    } catch (error) {
      toast({ tone: 'error', title: '结束失败', body: errorMessage(error) });
    } finally {
      setBusy(false);
    }
  };

  const renderSessionItem = (s: MpSupportAdminSessionRow) => {
    const active = s.id === selectedId;
    const meta = MODE_META[s.mode];
    return (
      <button
        key={s.id}
        type="button"
        onClick={() => setSelectedId(s.id)}
        className={cn(
          'w-full border-b border-line px-3.5 py-3 text-left transition-colors',
          active ? 'bg-pine-soft/40' : 'hover:bg-surface',
        )}
        data-testid={`mp-support-session-${s.id}`}
      >
        <div className="flex items-center justify-between gap-2">
          <span className="truncate text-[13.5px] font-semibold text-ink">
            {s.memberName ? `${s.memberName} (${s.memberNo})` : `访客 ${s.openidMask}`}
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            {s.staffUnreadCount > 0 && (
              <span className="inline-flex min-w-5 items-center justify-center rounded-full bg-ember px-1.5 py-0.5 text-[11px] font-semibold text-paper">
                {s.staffUnreadCount}
              </span>
            )}
            <Badge tone={meta.tone}>{meta.label}</Badge>
          </div>
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11.5px] text-ink-3">
          {s.memberGrade && <span className="rounded bg-yuzu-soft px-1.5 py-0.5 font-medium text-yuzu-deep">{s.memberGrade}</span>}
          <span>{MP_SUPPORT_TOPIC_LABELS[s.topic]}</span>
          {s.assignedStaffName && <span>· {s.assignedStaffName}</span>}
        </div>
        <p className="mt-1 truncate text-[12px] text-ink-2">{s.lastMessagePreview || '暂无消息'}</p>
        <p className="num mt-1 text-[11px] text-ink-3">{formatDateTime(s.lastMessageAt)}</p>
      </button>
    );
  };

  return (
    <div className="grid gap-4 lg:grid-cols-[290px_minmax(0,1fr)_280px]">
      {/* 左栏：会话队列 */}
      <Card className="flex h-[620px] flex-col overflow-hidden p-0">
        <div className="border-b border-line p-3">
          <div className="grid grid-cols-2 gap-1.5">
            {(
              [
                ['queued', `待接入 (${d.stats.queued})`],
                ['mine', `我接待 (${d.stats.mine})`],
                ['open', `进行中`],
                ['closed', `已结束`],
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                onClick={() => setFilter(k)}
                className={cn(
                  'rounded-md px-2.5 py-1.5 text-[12px] font-semibold transition-colors',
                  filter === k ? 'bg-pine text-paper' : 'bg-surface text-ink-2 hover:text-ink',
                )}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="flex-1 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center text-[13px] text-ink-3">
              <Headphones className="size-8 opacity-40" />
              <p>当前筛选下暂无会话</p>
            </div>
          ) : (
            filtered.map(renderSessionItem)
          )}
        </div>
      </Card>

      {/* 中栏：实时聊天主窗 */}
      <Card className="flex h-[620px] flex-col overflow-hidden p-0">
        {!detail ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 p-8 text-center text-[13.5px] text-ink-3">
            <MessageSquareText className="size-9 opacity-40" />
            <p>请在左侧选择一条顾客咨询会话开始接待</p>
          </div>
        ) : (
          <>
            {/* 会话顶栏 */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line bg-surface/60 px-4 py-3">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <p className="truncate text-[14.5px] font-bold text-ink">
                    {detail.session.memberName ? `${detail.session.memberName} · ${detail.session.memberNo}` : `小程序访客 ${detail.session.openidMask}`}
                  </p>
                  <Badge tone={MODE_META[detail.session.mode].tone}>{MODE_META[detail.session.mode].label}</Badge>
                  <Badge tone="neutral">{MP_SUPPORT_TOPIC_LABELS[detail.session.topic]}</Badge>
                </div>
                <p className="mt-0.5 text-[12px] text-ink-3">
                  会话 #{detail.session.id}
                  {detail.session.assignedStaffName ? ` · 接待专员：${detail.session.assignedStaffName}` : ' · 尚未分配人工专员'}
                  {detail.session.ratingScore ? ` · 顾客评分 ${detail.session.ratingScore} 星` : ''}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {detail.session.mode !== 'closed' && detail.session.assignedStaffId !== myStaffId && (
                  <Button size="sm" icon={<UserCheck className="size-3.5" />} loading={busy} onClick={() => void claim(detail.session.id)}>
                    立即接入
                  </Button>
                )}
                {detail.session.mode === 'active' && (
                  <>
                    <div className="flex items-center gap-1">
                      <Select
                        aria-label="转交其他客服"
                        value={transferTarget}
                        onChange={(e) => setTransferTarget(e.target.value)}
                        className="h-8 w-28 text-[12px]"
                      >
                        <option value="">转交同事…</option>
                        {d.agents
                          .filter((a) => a.id !== detail.session.assignedStaffId)
                          .map((a) => (
                            <option key={a.id} value={a.id}>
                              {a.displayName}
                            </option>
                          ))}
                      </Select>
                      {transferTarget && (
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void transferToAgent()}>
                          确定
                        </Button>
                      )}
                    </div>
                    <Button size="sm" variant="secondary" disabled={busy} onClick={() => void closeSession()}>
                      结束会话
                    </Button>
                  </>
                )}
              </div>
            </div>

            {/* 聊天流 */}
            <div ref={feedRef} className="flex-1 space-y-3 overflow-y-auto bg-paper/40 p-4">
              {detail.messages.length === 0 ? (
                <p className="py-8 text-center text-[13px] text-ink-3">暂无对话记录</p>
              ) : (
                detail.messages.map((m) => {
                  if (m.senderRole === 'system') {
                    return (
                      <div key={m.id} className="flex flex-col items-center gap-1.5">
                        <span className="rounded-full bg-surface px-3 py-1 text-[11.5px] text-ink-3">{m.content}</span>
                        {m.card && (
                          <div className="w-full max-w-md rounded-lg border border-dashed border-pine/40 bg-card p-2.5 text-[12px]">
                            <p className="font-semibold text-pine">{m.card.kicker}</p>
                            <p className="mt-0.5 font-semibold text-ink">{m.card.title}</p>
                            <p className="text-ink-3">{m.card.desc}</p>
                          </div>
                        )}
                      </div>
                    );
                  }
                  const fromStaff = m.senderRole === 'staff' || m.senderRole === 'bot';
                  return (
                    <div key={m.id} className={cn('flex flex-col', fromStaff ? 'items-end' : 'items-start')}>
                      <span className="mb-1 text-[11px] text-ink-3">
                        {m.senderName || (m.senderRole === 'member' ? '顾客' : '客服')} · {formatDateTime(m.createdAt)}
                      </span>
                      <div
                        className={cn(
                          'max-w-[78%] whitespace-pre-line rounded-xl px-3.5 py-2.5 text-[13.5px] leading-relaxed',
                          m.senderRole === 'staff'
                            ? 'bg-pine text-paper'
                            : m.senderRole === 'bot'
                              ? 'border border-line bg-yuzu-soft/50 text-ink'
                              : 'border border-line bg-card text-ink',
                        )}
                      >
                        {m.content}
                      </div>
                      {m.card && (
                        <div className="mt-1.5 max-w-[78%] rounded-lg border border-line bg-card p-2.5 text-[12px]">
                          <p className="text-[11px] font-semibold text-ink-3">{m.card.kicker}</p>
                          <p className="font-semibold text-ink">{m.card.title}</p>
                          <p className="text-ink-3">{m.card.desc}</p>
                        </div>
                      )}
                      {m.feedback && (
                        <span className="mt-1 text-[11px] text-ink-3">
                          顾客反馈：{m.feedback === 'helpful' ? '有帮助' : '未解决（已触发转人工）'}
                        </span>
                      )}
                    </div>
                  );
                })
              )}
            </div>

            {/* 底部快捷话术 + 推送卡片 + 输入区 */}
            {detail.session.mode !== 'closed' ? (
              <div className="space-y-2 border-t border-line bg-card p-3">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-ink-3">
                    <Sparkles className="size-3" /> 快捷推卡：
                  </span>
                  {PRESET_CARDS.map((p) => (
                    <button
                      key={p.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void sendReply(p.content, p.card)}
                      className="rounded-full border border-line bg-surface px-2.5 py-0.5 text-[11.5px] font-medium text-ink-2 hover:border-pine hover:text-pine"
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {QUICK_REPLIES.map((qr, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setDraft(qr)}
                      className="max-w-[200px] truncate rounded-md border border-line px-2 py-0.5 text-[11px] text-ink-3 hover:text-ink"
                      title={qr}
                    >
                      {qr}
                    </button>
                  ))}
                </div>
                <div className="flex items-end gap-2">
                  <Textarea
                    rows={2}
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder={
                      detail.session.mode === 'queued'
                        ? '直接回复将自动接入该会话并推送到顾客小程序…'
                        : '输入回复内容，按 Cmd/Ctrl + Enter 发送…'
                    }
                    onKeyDown={(e) => {
                      if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
                        e.preventDefault();
                        void sendReply(draft);
                      }
                    }}
                    className="min-h-[58px] flex-1"
                  />
                  <Button icon={<Send className="size-4" />} loading={busy} disabled={!draft.trim()} onClick={() => void sendReply(draft)}>
                    发送
                  </Button>
                </div>
              </div>
            ) : (
              <div className="border-t border-line bg-surface/60 px-4 py-3 text-center text-[12.5px] text-ink-3">
                该会话已结束（如需继续跟进，可查看右侧电话或留言工单）
              </div>
            )}
          </>
        )}
      </Card>

      {/* 右栏：会员 360° 档案 */}
      <Card className="flex h-[620px] flex-col overflow-y-auto p-4">
        <div className="flex items-center gap-2 border-b border-line pb-2.5">
          <Users className="size-4 text-pine" />
          <p className="text-[14px] font-bold text-ink">顾客档案与账务</p>
        </div>
        {!detail ? (
          <p className="mt-6 text-[12.5px] text-ink-3">选择会话后显示关联档案</p>
        ) : !detail.memberProfile ? (
          <div className="mt-4 space-y-2 text-[12.5px] text-ink-3">
            <Badge tone="neutral">未绑定会员游客</Badge>
            <p>该微信尚未在小程序绑定门店会员卡，可引导到店前台开卡或手机号快捷绑定。</p>
            <p className="num">微信标识：{detail.session.openidMask}</p>
          </div>
        ) : (
          <div className="mt-3 space-y-3 text-[12.5px]">
            <div className="rounded-xl border border-line bg-surface/60 p-3">
              <div className="flex items-center justify-between gap-2">
                <p className="text-[15px] font-bold text-ink">{detail.memberProfile.name}</p>
                <Badge tone="yuzu">{detail.memberProfile.gradeLabel}</Badge>
              </div>
              <p className="num mt-1 text-ink-3">会员号：{detail.memberProfile.memberNo}</p>
              <p className="num text-ink-3">手机号：{detail.memberProfile.phone || detail.memberProfile.phoneMasked || '—'}</p>
              <p className="mt-1 text-ink-3">扣款规则：{detail.memberProfile.deductionRule}</p>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-lg border border-line p-2.5">
                <p className="text-[11px] text-ink-3">本金余额</p>
                <p className="num mt-0.5 text-[15px] font-bold text-ink">{yuan(detail.memberProfile.principalBalance)}</p>
              </div>
              <div className="rounded-lg border border-line p-2.5">
                <p className="text-[11px] text-ink-3">赠金余额</p>
                <p className="num mt-0.5 text-[15px] font-bold text-pine">{yuan(detail.memberProfile.bonusBalance)}</p>
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-line px-3 py-2">
              <span className="text-ink-3">当前可用赠券</span>
              <span className="num font-semibold text-ink">{detail.memberProfile.availableCoupons} 张</span>
            </div>

            <div>
              <p className="mb-1.5 text-[12px] font-semibold text-ink">最近 5 笔账务流水</p>
              {detail.memberProfile.recentLedger.length === 0 ? (
                <p className="text-ink-3">暂无流水记录</p>
              ) : (
                <div className="space-y-1.5">
                  {detail.memberProfile.recentLedger.map((r) => {
                    const delta = r.principalDelta + r.bonusDelta;
                    return (
                      <div key={r.id} className="rounded-lg border border-line/70 px-2.5 py-1.5">
                        <div className="flex items-center justify-between">
                          <span className="font-medium text-ink">{r.kindLabel}</span>
                          <span className={cn('num font-semibold', delta >= 0 ? 'text-pine' : 'text-ember')}>
                            {delta >= 0 ? `+${yuan(delta)}` : `-${yuan(Math.abs(delta))}`}
                          </span>
                        </div>
                        <p className="num text-[11px] text-ink-3">
                          {r.businessDate}
                          {r.summary ? ` · ${r.summary}` : ''}
                        </p>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {detail.tickets.length > 0 && (
              <div>
                <p className="mb-1.5 text-[12px] font-semibold text-ink">关联留言与回访单</p>
                <div className="space-y-1.5">
                  {detail.tickets.map((t) => (
                    <div key={t.id} className="rounded-lg border border-line/70 px-2.5 py-1.5">
                      <div className="flex items-center justify-between gap-1">
                        <span className="num text-[11px] text-ink-3">{t.ticketNo}</span>
                        <Badge tone={TICKET_STATUS_TONE[t.status]}>{MP_SUPPORT_TICKET_STATUS_LABELS[t.status]}</Badge>
                      </div>
                      <p className="mt-0.5 line-clamp-2 text-[11.5px] text-ink-2">{t.content}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </Card>
    </div>
  );
}

// ───────────────────────── 留言与回访工单池 ─────────────────────────

function TicketsBoard({ tickets }: { tickets: MpSupportAdminTicketRow[] }) {
  const qc = useQueryClient();
  const toast = useToast();
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  const handle = async (t: MpSupportAdminTicketRow, status: MpSupportTicketStatus) => {
    setBusyId(t.id);
    try {
      const note = (notes[t.id] ?? t.handleNote).trim();
      await api.post(`/api/admin/mp/support/tickets/${t.id}/handle`, { status, handleNote: note });
      await qc.invalidateQueries({ queryKey: supportKey });
      toast({ tone: 'success', title: `${t.ticketNo} 已更新为「${MP_SUPPORT_TICKET_STATUS_LABELS[status]}」` });
    } catch (error) {
      toast({ tone: 'error', title: '更新失败', body: errorMessage(error) });
    } finally {
      setBusyId(null);
    }
  };

  if (tickets.length === 0) {
    return (
      <Card className="p-8 text-center text-[13.5px] text-ink-3">
        暂无留言或低分回访工单
      </Card>
    );
  }

  return (
    <div className="space-y-3">
      {tickets.map((t) => (
        <Card key={t.id} className="space-y-3 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <span className="num font-semibold text-ink">{t.ticketNo}</span>
              <Badge tone={TICKET_STATUS_TONE[t.status]}>{MP_SUPPORT_TICKET_STATUS_LABELS[t.status]}</Badge>
              <Badge tone={t.source === 'low_rating' ? 'ember' : 'lake'}>{TICKET_SOURCE_LABEL[t.source]}</Badge>
              <Badge tone="neutral">{MP_SUPPORT_TOPIC_LABELS[t.topic]}</Badge>
            </div>
            <span className="num text-[12px] text-ink-3">{formatDateTime(t.createdAt)}</span>
          </div>
          <div className="space-y-1 text-[13.5px]">
            <p className="text-ink">{t.content}</p>
            <p className="num flex flex-wrap items-center gap-3 text-[12.5px] text-ink-3">
              <span className="inline-flex items-center gap-1">
                <PhoneCall className="size-3.5" /> 联系电话：{t.phone || '未留电'}
              </span>
              {t.memberName && (
                <span>
                  会员：{t.memberName} ({t.memberNo})
                </span>
              )}
              {t.handlerName && <span>经办：{t.handlerName}</span>}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input
              className="min-w-[240px] flex-1"
              placeholder="填写回访结果与部门协调记录…"
              value={notes[t.id] ?? t.handleNote}
              onChange={(e) => setNotes((prev) => ({ ...prev, [t.id]: e.target.value }))}
            />
            {t.status !== 'handling' && t.status !== 'resolved' && (
              <Button size="sm" variant="secondary" loading={busyId === t.id} onClick={() => void handle(t, 'handling')}>
                标记跟进中
              </Button>
            )}
            {t.status !== 'resolved' && (
              <Button size="sm" icon={<CheckCircle2 className="size-3.5" />} loading={busyId === t.id} onClick={() => void handle(t, 'resolved')}>
                标记已回访完结
              </Button>
            )}
          </div>
        </Card>
      ))}
    </div>
  );
}

// ───────────────────────── 客服规则与时段配置 ─────────────────────────

function SupportSettingsForm({ rules, pending }: { rules: MpAdminData['supportRules']; pending: boolean }) {
  const qc = useQueryClient();
  const toast = useToast();
  const session = useSession();
  const [enabled, setEnabled] = useState(rules.enabled);
  const [humanStart, setHumanStart] = useState(rules.humanStart);
  const [humanEnd, setHumanEnd] = useState(rules.humanEnd);
  const [welcomeText, setWelcomeText] = useState(rules.welcomeText);
  const [offlineHint, setOfflineHint] = useState(rules.offlineHint);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      await sendUpdate({
        type: 'support_rules_update',
        url: '/api/admin/mp/support/rules',
        target: 'support_rules',
        body: { enabled, humanStart, humanEnd, welcomeText, offlineHint, version: rules.version },
        summary: '小程序在线客服规则',
        staffName: session.staff.displayName,
      });
      await Promise.all([qc.invalidateQueries({ queryKey: mpAdminKey }), qc.invalidateQueries({ queryKey: supportKey })]);
      toast({ tone: 'success', title: '在线客服规则已保存' });
    } catch (error) {
      updateFailed(toast, error);
      void qc.invalidateQueries({ queryKey: mpAdminKey });
    } finally {
      setSaving(false);
    }
  };

  return (
    <Card className="space-y-4 p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Settings2 className="size-4 text-pine" />
          <div>
            <p className="text-[15px] font-semibold text-ink">在线客服开关与人工接待时段</p>
            <p className="text-[12.5px] text-ink-3">人工时段按门店时区判定；时段外顾客点击转人工将自动引导提交客服部留言单。</p>
          </div>
        </div>
        <Segmented
          value={enabled ? 'on' : 'off'}
          ariaLabel="在线客服开关"
          onChange={(v) => setEnabled(v === 'on')}
          options={[
            { value: 'off', label: '关闭', disabled: pending || saving },
            { value: 'on', label: '开放', disabled: pending || saving },
          ]}
        />
      </div>

      {pending && (
        <Notice tone="warning" title="规则修改结果待确认">
          请先在页面上方确认或放弃上次修改，再做新调整。
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="人工客服开始时间（HH:MM）">
          <Input value={humanStart} onChange={(e) => setHumanStart(e.target.value)} placeholder="10:00" />
        </Field>
        <Field label="人工客服结束时间（HH:MM，支持 24:00）">
          <Input value={humanEnd} onChange={(e) => setHumanEnd(e.target.value)} placeholder="24:00" />
        </Field>
      </div>

      <Field label="进入客服咨询页欢迎语">
        <Textarea rows={2} value={welcomeText} onChange={(e) => setWelcomeText(e.target.value)} />
      </Field>

      <Field label="非人工时段提示语">
        <Textarea rows={2} value={offlineHint} onChange={(e) => setOfflineHint(e.target.value)} />
      </Field>

      <div className="flex justify-end">
        <Button loading={saving} disabled={pending} onClick={() => void save()}>
          保存规则
        </Button>
      </div>
    </Card>
  );
}
