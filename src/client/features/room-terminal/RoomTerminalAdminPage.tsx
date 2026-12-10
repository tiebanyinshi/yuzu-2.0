// CRM「技师 → 包房终端」（店主 2026-12-09，docs/ROOM_TERMINAL.md 第 6 节）：
//   · 终端：每间房的终端在不在线、房里的钟（上钟中 / 暂停 / 待上钟）；有「维护技师名册」的绑定、解绑；
//   · 申请：终端提交的换技师 / 换项目 / 换房（BT1；退钟、加项目钟房直接办，终端不再提交，BT11）——钟房在房态里办好后点「已办好」，或驳回（写原因，终端看得到）；
//   · 呼叫：前台、钟房、房务点「响应」「完成」；
//   · 正在暂停的钟：钟房能替终端恢复计时（写一句说明）。
// 这些写操作重复点按「已经是这个状态」算成功（服务端核对），没收到结果的刷新一下就看得到结果；不碰账。

import { useCallback, useState } from 'react';
import { Link } from 'react-router';
import { IdCard, Link2, Play, RefreshCw, Unlink2 } from 'lucide-react';
import { SERVICE_CALL_STATUS_LABELS, SERVICE_CALL_TARGET_LABELS, TERMINAL_REQUEST_LABELS, TERMINAL_REQUEST_STATUS_LABELS, type TerminalAdminView } from '@shared/room-terminal';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useCan } from '../../lib/session';
import { useServerNow } from '../../lib/serverClock';
import { formatTime, relativeTime, uuid } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { LoadFailed } from '../../components/LoadFailed';
import { ReasonDialog } from '../../components/ReasonDialog';
import { Dialog } from '../../components/Overlay';
import { DataTable } from '../../components/DataTable';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle, Select, Skeleton } from '../../components/ui';

const POLL_MS = 10_000;

export function RoomTerminalAdminPage() {
  const can = useCan();
  const [view, setView] = useState<TerminalAdminView | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [reject, setReject] = useState<number | null>(null);
  const [resume, setResume] = useState<{ sessionId: number; pauseId: number } | null>(null);
  const [binding, setBinding] = useState(false);
  const [busy, setBusy] = useState(false);
  const now = useServerNow(view?.serverTime, 30_000);

  const load = useCallback(async (isLive: () => boolean = () => true) => {
    try {
      const v = await api.get<TerminalAdminView>('/api/room-terminals');
      if (!isLive()) return;
      setView(v);
      setLoadError(null);
    } catch (e) {
      if (isLive()) setLoadError(errorMessage(e));
    }
  }, []);
  useLivePoll(load, [load], { intervalMs: POLL_MS });

  const act = async (url: string, body: unknown, done: string) => {
    setBusy(true);
    try {
      setView(await api.post<TerminalAdminView>(url, body));
      setNotice({ tone: 'success', text: done });
      return true;
    } catch (e) {
      setNotice(isRejected(e) ? { tone: 'error', text: errorMessage(e) } : { tone: 'warning', text: '没收到结果：点右上角「刷新」看是不是已经办好了，没办好再点一次' });
      return false;
    } finally {
      setBusy(false);
    }
  };

  const dispatch = can('technician.dispatch');
  // 响应、完成呼叫（BT8）：钟房、前台接待、客房的岗位（与接口同一组权限）；只维护名册的只看
  const canCall = dispatch || can('frontdesk.operate') || can('room.operate');
  const pendingRequests = view?.requests.filter((r) => r.status === 'pending').length ?? 0;
  const openCalls = view?.calls.filter((c) => c.status === 'pending' || c.status === 'acked').length ?? 0;

  return (
    <div className="flex min-h-dvh flex-col" data-testid="room-terminal-admin">
      <PageHeader
        title="包房终端"
        subtitle={view ? `${view.terminals.length} 台终端 · 待处理申请 ${pendingRequests} 条 · 未完成呼叫 ${openCalls} 个` : '技师房里的平板：到房上钟、加钟、暂停计时、呼叫服务、换技师等申请'}
        actions={
          <div className="flex gap-2">
            <Link
              to="/crm/technicians"
              className="flex h-11 items-center gap-1.5 rounded-md border border-line-strong bg-card px-3.5 text-[13.5px] font-bold text-ink-2 hover:border-ink-3"
              data-testid="rta-tech-admin-link"
            >
              <IdCard className="size-4" aria-hidden />
              技师管理
            </Link>
            <Button variant="ghost" icon={<RefreshCw className="size-4" aria-hidden />} onClick={() => void load()}>
              刷新
            </Button>
            {view?.bindable && (
              <Button variant="primary" icon={<Link2 className="size-4" aria-hidden />} onClick={() => setBinding(true)} data-testid="rta-bind">
                绑定终端
              </Button>
            )}
          </div>
        }
      />
      <div className="mx-auto w-full max-w-[1400px] flex-1 space-y-5 p-4 md:p-6">
        {notice && (
          <Notice tone={notice.tone} data-testid="rta-notice">
            {notice.text}
          </Notice>
        )}
        {!view ? (
          loadError ? (
            <LoadFailed title="没取到包房终端" onRetry={() => void load()}>
              {loadError}
            </LoadFailed>
          ) : (
            <Skeleton className="h-64" />
          )
        ) : (
          <div className="grid grid-cols-1 gap-5 xl:grid-cols-[minmax(0,1fr)_420px]">
            <div className="min-w-0 space-y-5">
              <Card className="p-4">
                <SectionTitle>终端</SectionTitle>
                {view.terminals.length === 0 ? (
                  <p className="text-[13px] text-ink-3">还没有终端。先在后台「员工」里建一个岗位为「包房终端」的专用账号，再点右上角「绑定终端」绑到一间技师房。</p>
                ) : (
                  <DataTable
                    variant="plain"
                    testId="rta-terminals"
                    caption="终端"
                    rows={view.terminals}
                    rowKey={(t) => t.id}
                    rowTestId={(t) => `rta-terminal-${t.room.code}`}
                    tableClassName="w-full min-w-[720px]"
                    columns={[
                      {
                        key: 'room',
                        header: '房间',
                        cell: (t) => (
                          <>
                            <span className="font-semibold">{t.room.label}</span>
                            <span className="block text-[12px] text-ink-3">{t.room.floorCode}</span>
                          </>
                        ),
                      },
                      {
                        key: 'account',
                        header: '终端',
                        cell: (t) => (
                          <>
                            {t.accountName}
                            <span className="block text-[12px] text-ink-3">
                              {t.account}
                              {t.note ? ` · ${t.note}` : ''}
                            </span>
                          </>
                        ),
                      },
                      {
                        key: 'online',
                        header: '在线',
                        cell: (t) => (
                          <>
                            <Badge tone={t.online ? 'pine' : 'clay'}>{t.online ? '在线' : '离线'}</Badge>
                            <span className="mt-0.5 block text-[12px] text-ink-3">{t.lastSeenAt ? relativeTime(t.lastSeenAt) : '还没打开过'}</span>
                          </>
                        ),
                      },
                      {
                        key: 'sessions',
                        header: '房里的钟',
                        cell: (t) =>
                          t.sessions.length === 0 ? (
                            <span className="text-ink-3">空闲</span>
                          ) : (
                            <ul className="space-y-1">
                              {t.sessions.map((s) => (
                                <li key={s.id} className="flex flex-wrap items-center gap-1.5">
                                  <Badge tone={s.status === 'waiting' ? 'neutral' : s.paused ? 'yuzu' : 'pine'}>{s.status === 'waiting' ? '待上钟' : s.paused ? '暂停' : '上钟中'}</Badge>
                                  {s.techNo} 号 {s.techName} · {s.itemName}
                                  {s.plannedEnd && !s.paused && <span className="num text-ink-3">· {formatTime(s.plannedEnd)} 下钟</span>}
                                </li>
                              ))}
                            </ul>
                          ),
                      },
                      {
                        key: 'actions',
                        header: '操作',
                        align: 'right',
                        cell: (t) =>
                          view.bindable ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              icon={<Unlink2 className="size-3.5" aria-hidden />}
                              disabled={busy}
                              onClick={() => void act(`/api/room-terminals/${t.id}/unbind`, {}, `已解绑 ${t.room.label} 的终端`)}
                              data-testid={`rta-unbind-${t.room.code}`}
                            >
                              解绑
                            </Button>
                          ) : null,
                      },
                    ]}
                  />
                )}
              </Card>

              <Card className="p-4">
                <SectionTitle
                  aside={
                    <Link to="/crm/rooms" className="text-[13px] text-pine underline-offset-2 hover:underline">
                      去房态办理
                    </Link>
                  }
                >
                  交给钟房的申请
                </SectionTitle>
                {view.requests.length === 0 ? (
                  <p className="text-[13px] text-ink-3">没有申请。</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {view.requests.map((r) => (
                      <li key={r.id} className="flex flex-wrap items-start justify-between gap-3 py-3" data-testid={`rta-request-${r.id}`}>
                        <div className="min-w-0">
                          <p className="flex flex-wrap items-center gap-2 text-[14px] font-semibold">
                            {r.roomLabel} · {TERMINAL_REQUEST_LABELS[r.kind]}
                            <Badge tone={r.status === 'pending' ? 'yuzu' : r.status === 'done' ? 'pine' : r.status === 'rejected' ? 'clay' : 'neutral'}>
                              {TERMINAL_REQUEST_STATUS_LABELS[r.status]}
                            </Badge>
                          </p>
                          <p className="mt-0.5 text-[13px] text-ink-2">
                            {r.techLabel} · 钟单 {r.sessionNo} · {r.reason}
                            {r.detail ? `（${r.detail}）` : ''}
                          </p>
                          <p className="mt-0.5 text-[12px] text-ink-3">
                            {formatTime(r.createdAt)} 提交
                            {r.handledAt ? ` · ${formatTime(r.handledAt)} ${r.handledByName ?? ''}${r.handleNote ? `：${r.handleNote}` : ''}` : ''}
                          </p>
                        </div>
                        {r.status === 'pending' && dispatch && (
                          <div className="flex gap-2">
                            <Button size="sm" variant="secondary" disabled={busy} onClick={() => setReject(r.id)} data-testid={`rta-reject-${r.id}`}>
                              驳回
                            </Button>
                            <Button
                              size="sm"
                              variant="primary"
                              disabled={busy}
                              onClick={() => void act(`/api/room-terminals/requests/${r.id}/handle`, { status: 'done', note: '' }, `已标「${TERMINAL_REQUEST_LABELS[r.kind]}」办好`)}
                              data-testid={`rta-done-${r.id}`}
                            >
                              已办好
                            </Button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
                <p className="mt-2 text-[12px] text-ink-3">申请本身不改钟单：先在房态或钟房里换技师、换项目、换房，办好再点「已办好」。退钟、加项目终端不提交，客人要的话钟房直接办。</p>
              </Card>
            </div>

            <div className="min-w-0 space-y-5">
              <Card className="p-4">
                <SectionTitle>呼叫</SectionTitle>
                {view.calls.length === 0 ? (
                  <p className="text-[13px] text-ink-3">没有呼叫。</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {view.calls.map((c) => {
                      const open = c.status === 'pending' || c.status === 'acked';
                      return (
                        <li key={c.id} className="flex items-center justify-between gap-3 py-2.5" data-testid={`rta-call-${c.id}`}>
                          <div className="min-w-0">
                            <p className="text-[14px] font-semibold">
                              {c.roomLabel} · {SERVICE_CALL_TARGET_LABELS[c.target]}
                            </p>
                            <p className="text-[12.5px] text-ink-3">
                              {c.note || '没写说明'} · {formatTime(c.createdAt)}（{Math.max(0, Math.round((now - Date.parse(c.createdAt)) / 60_000))} 分钟前）
                            </p>
                          </div>
                          {open && canCall ? (
                            <div className="flex gap-2">
                              {c.status === 'pending' && (
                                <Button size="sm" variant="secondary" disabled={busy} onClick={() => void act(`/api/room-terminals/calls/${c.id}/ack`, {}, '已响应')} data-testid={`rta-ack-${c.id}`}>
                                  响应
                                </Button>
                              )}
                              <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(`/api/room-terminals/calls/${c.id}/done`, {}, '已完成')} data-testid={`rta-calldone-${c.id}`}>
                                完成
                              </Button>
                            </div>
                          ) : (
                            <Badge tone="neutral">{SERVICE_CALL_STATUS_LABELS[c.status]}</Badge>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                )}
              </Card>

              <Card className="p-4">
                <SectionTitle>正在暂停的钟</SectionTitle>
                {view.paused.length === 0 ? (
                  <p className="text-[13px] text-ink-3">没有。暂停的时间不算钟数、不算提成。</p>
                ) : (
                  <ul className="divide-y divide-line">
                    {view.paused.map((p) => (
                      <li key={p.sessionId} className="flex items-center justify-between gap-3 py-2.5" data-testid={`rta-paused-${p.sessionId}`}>
                        <div className="min-w-0">
                          <p className="text-[14px] font-semibold">
                            {p.roomLabel} · {p.techLabel}
                          </p>
                          <p className="text-[12.5px] text-ink-3">
                            {p.reason} · {formatTime(p.pausedAt)} 起，已 {Math.max(0, Math.round((now - Date.parse(p.pausedAt)) / 60_000))} 分钟
                          </p>
                        </div>
                        {dispatch && (
                          <Button
                            size="sm"
                            variant="secondary"
                            icon={<Play className="size-3.5" aria-hidden />}
                            disabled={busy}
                            onClick={() => setResume({ sessionId: p.sessionId, pauseId: p.pauseId })}
                          >
                            恢复计时
                          </Button>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        )}
      </div>

      <ReasonDialog
        open={reject !== null}
        title="驳回申请"
        description="终端上看得到驳回的原因"
        confirmLabel="驳回"
        danger
        busy={busy}
        testId="rta-reject"
        onClose={() => setReject(null)}
        onConfirm={async (note) => (await act(`/api/room-terminals/requests/${reject}/handle`, { status: 'rejected', note }, '已驳回')) && setReject(null)}
      />
      <ReasonDialog
        open={resume !== null}
        title="替终端恢复计时"
        description="技师忘了点恢复时用；从现在起接着计时"
        label="说明"
        confirmLabel="恢复计时"
        busy={busy}
        onClose={() => setResume(null)}
        onConfirm={async (note) =>
          resume && (await act(`/api/room-terminals/sessions/${resume.sessionId}/resume`, { clientKey: uuid(), pauseId: resume.pauseId, note }, '已恢复计时')) && setResume(null)
        }
      />
      {view?.bindable && (
        <BindDialog
          open={binding}
          bindable={view.bindable}
          busy={busy}
          onClose={() => setBinding(false)}
          onConfirm={async (body) => (await act('/api/room-terminals', body, '已绑定：在平板上用这个账号登录就进包房终端')) && setBinding(false)}
        />
      )}
    </div>
  );
}

function BindDialog({
  open,
  bindable,
  busy,
  onClose,
  onConfirm,
}: {
  open: boolean;
  bindable: NonNullable<TerminalAdminView['bindable']>;
  busy: boolean;
  onClose: () => void;
  onConfirm: (body: { staffId: number; spaceId: number; note: string }) => Promise<unknown>;
}) {
  const [staffId, setStaffId] = useState('');
  const [spaceId, setSpaceId] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="绑定终端"
      description="一个「包房终端」账号绑一间技师房；绑好以后那台平板只能看、只能操作这一间"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            不绑了
          </Button>
          <Button
            variant="primary"
            loading={busy}
            onClick={() => {
              if (!staffId || !spaceId) return setError('请选账号和房间');
              setError(null);
              void onConfirm({ staffId: Number(staffId), spaceId: Number(spaceId), note: note.trim() });
            }}
            data-testid="rta-bind-confirm"
          >
            绑定
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        {bindable.accounts.length === 0 && <Notice tone="info">没有可绑的账号：在后台「员工」里添加员工，选「专用账号 → 包房终端」。</Notice>}
        <Field label="终端账号" htmlFor="rta-account">
          <Select id="rta-account" value={staffId} onChange={(e) => setStaffId(e.target.value)} data-testid="rta-account">
            <option value="">请选择</option>
            {bindable.accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.displayName}（{a.username}）
              </option>
            ))}
          </Select>
        </Field>
        <Field label="房间" htmlFor="rta-room" hint="只列还没有终端的技师服务房间">
          <Select id="rta-room" value={spaceId} onChange={(e) => setSpaceId(e.target.value)} data-testid="rta-room">
            <option value="">请选择</option>
            {bindable.rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.label}（{r.floorCode}）
              </option>
            ))}
          </Select>
        </Field>
        <Field label="备注（选填）" htmlFor="rta-note">
          <Input id="rta-note" value={note} maxLength={40} onChange={(e) => setNote(e.target.value)} placeholder="例如：小米平板 #3" />
        </Field>
        {error && <Notice tone="error">{error}</Notice>}
      </div>
    </Dialog>
  );
}
