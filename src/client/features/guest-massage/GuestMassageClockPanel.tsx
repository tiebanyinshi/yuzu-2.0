// 对客按摩双 APK（包房按摩 / 休息按摩）技师上钟 / 下钟面板（店主 2026-12-21 需求）：
//   · 上钟：技师选择当前房间/床位的待上钟单，输入自己的工号 + 刷客人手牌（USB 读卡器自动感应）或手动输入客人手牌号核对起钟；
//   · 下钟：技师选择上钟中的钟单，输入自己的工号下钟；若距离项目计划结束时间严格超过 5 分钟（含暂停顺延），须填写提前下钟备注，
//     服务端推送钟房提醒（OA 通知 + 钟房页右上角实时弹窗）并写入钟房日志与审计日志。

import { useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, Nfc, PlayCircle, StopCircle, X } from 'lucide-react';
import { EARLY_FINISH_REASON_MAX, EARLY_FINISH_REASON_MIN, EARLY_FINISH_REASONS, EARLY_FINISH_THRESHOLD_MINUTES, earlyFinishCheckOf } from '@shared/clockroom';
import type { GuestMassageActiveSession, GuestMassageClockFinishResult, GuestMassageClockStartResult, GuestMassageMode, GuestMassageView } from '@shared/guest-massage';
import { api, errorMessage, isRejected } from '../../lib/api';
import { formatTime } from '../../lib/utils';

const maskCardUid = (uid: string) => (uid.length <= 4 ? uid : `••••${uid.slice(-4)}`);

export function GuestMassageClockPanel({
  mode,
  view,
  sessions,
  selectedSession,
  now,
  swipedCardUid,
  onClearSwipedCard,
  onSelectSession,
  onSessionUpdated,
  onBack,
}: {
  mode: GuestMassageMode;
  view: GuestMassageView;
  sessions: GuestMassageActiveSession[];
  selectedSession: GuestMassageActiveSession | null;
  now: number;
  swipedCardUid: string | null;
  onClearSwipedCard: () => void;
  onSelectSession: (sessionId: number) => void;
  onSessionUpdated: () => void;
  onBack: () => void;
}) {
  const [techNo, setTechNo] = useState('');
  const [tagCode, setTagCode] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null);

  // 切换选中的钟单时清理上次手牌与备注，保留提示仅在刚操作完成后显示
  useEffect(() => {
    setTagCode('');
    setReason('');
    onClearSwipedCard();
  }, [selectedSession?.sessionId, selectedSession?.status, onClearSwipedCard]);

  // 刷入新客人手牌芯片时自动清空手填栏，确保刷卡与手填二选一清晰明确
  useEffect(() => {
    if (swipedCardUid) {
      setTagCode('');
      setFeedback(null);
    }
  }, [swipedCardUid]);

  const remainingMinOf = (sess: GuestMassageActiveSession): number | null => {
    if (sess.status !== 'serving' || !sess.startedAt) return null;
    return earlyFinishCheckOf({ startedAt: sess.startedAt, minutes: sess.minutes, pausedSeconds: sess.pausedSeconds ?? 0, pausedAt: sess.pausedAt }, now).remainingMinutes;
  };

  const finishCheck =
    selectedSession && selectedSession.status === 'serving'
      ? earlyFinishCheckOf({ startedAt: selectedSession.startedAt, minutes: selectedSession.minutes, pausedSeconds: selectedSession.pausedSeconds ?? 0, pausedAt: selectedSession.pausedAt }, now)
      : null;

  const handleStart = async () => {
    if (!selectedSession || selectedSession.status !== 'waiting' || submitting) return;
    const no = techNo.trim();
    const tag = tagCode.trim();
    if (!no) {
      setFeedback({ tone: 'error', text: '请先输入您的技师工号' });
      return;
    }
    if (!swipedCardUid && !tag) {
      setFeedback({ tone: 'error', text: '请刷客人手牌或手动输入客人手牌号核对起钟' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.post<GuestMassageClockStartResult>(`/api/room-terminal/guest-massage/sessions/${selectedSession.sessionId}/start`, {
        techNo: no,
        ...(swipedCardUid ? { cardUid: swipedCardUid } : { tagCode: tag }),
      });
      setTechNo('');
      setTagCode('');
      onClearSwipedCard();
      setFeedback({
        tone: 'ok',
        text: `上钟成功：${res.techNo} 号 ${res.techName} · ${res.itemName}${res.plannedEnd ? `（预计 ${formatTime(res.plannedEnd)} 下钟）` : ''}`,
      });
      onSessionUpdated();
    } catch (e) {
      if (isRejected(e)) {
        setFeedback({ tone: 'error', text: errorMessage(e) });
      } else {
        setFeedback({ tone: 'warn', text: '网络抖动未收到上钟结果，可能已上钟生效：已自动刷新当前状态，请核对后再操作。' });
        onSessionUpdated();
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleFinish = async () => {
    if (!selectedSession || selectedSession.status !== 'serving' || submitting) return;
    const no = techNo.trim();
    const note = reason.trim();
    if (!no) {
      setFeedback({ tone: 'error', text: '请先输入您的技师工号确认下钟' });
      return;
    }
    if (finishCheck?.requiresReason && note.length < EARLY_FINISH_REASON_MIN) {
      setFeedback({
        tone: 'error',
        text: `距离项目结束还剩约 ${finishCheck.remainingMinutes} 分钟（超过 ${EARLY_FINISH_THRESHOLD_MINUTES} 分钟），请填写提前下钟备注（至少 ${EARLY_FINISH_REASON_MIN} 个字）`,
      });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await api.post<GuestMassageClockFinishResult>(`/api/room-terminal/guest-massage/sessions/${selectedSession.sessionId}/finish`, {
        techNo: no,
        ...(note ? { reason: note } : {}),
      });
      setTechNo('');
      setReason('');
      setFeedback({
        tone: res.earlyFinish ? 'warn' : 'ok',
        text: res.earlyFinish ? `已提前下钟（距结束剩约 ${res.earlyRemainingMinutes} 分钟）：已推送钟房提醒并写入日志` : `下钟成功：${res.techNo} 号 ${res.techName} · ${res.itemName} 已结束服务`,
      });
      onSessionUpdated();
    } catch (e) {
      if (isRejected(e)) {
        setFeedback({ tone: 'error', text: errorMessage(e) });
      } else {
        setFeedback({ tone: 'warn', text: '网络抖动未收到下钟结果，可能已下钟生效：已自动刷新当前状态，请核对后再操作（已下钟不会重复下钟）。' });
        onSessionUpdated();
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="grid flex-1 min-h-0 grid-cols-[38%_1fr] gap-4 pt-1 2xl:grid-cols-[42%_1fr] 2xl:gap-7" data-testid="gm-clock-screen">
      {/* 左侧：本房 / 本床位待上钟与上钟中钟单 */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-gm-gold/14 bg-gm-card-lo p-4 2xl:rounded-3xl 2xl:p-7">
        <div className="flex items-center justify-between gap-2 border-b border-gm-gold/12 pb-2.5 2xl:pb-4">
          <div>
            <p className="text-[12px] tracking-[0.16em] text-gm-gold-mid uppercase">TECHNICIAN CLOCK · 技师上钟 / 下钟</p>
            <h2 className="mt-0.5 font-serif text-[20px] font-medium text-gm-ink 2xl:text-[26px]">
              当前{mode === 'lounge' ? '床位' : '房间'}钟单（{sessions.length}）
            </h2>
          </div>
          <span className="rounded-full border border-gm-gold/25 bg-gm-card px-3 py-1 text-[12px] text-gm-gold-pale">{view.space.label}</span>
        </div>

        <div className="gm-scroll-y relative mt-3 flex flex-1 min-h-0 flex-col gap-2.5 pr-1 2xl:mt-4 2xl:gap-3">
          {sessions.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-gm-gold/12 bg-gm-card px-5 py-6 text-center">
              <Clock3 className="size-8 text-gm-gold/75 2xl:size-10" aria-hidden />
              <p className="mt-3 text-[15px] font-medium text-gm-ink 2xl:text-[18px]">{view.space.label} 当前暂无待上钟或上钟中钟单</p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-gm-muted 2xl:text-[14px]">
                {mode === 'lounge'
                  ? '客人在休息按摩下单或康美派钟到当前床位后，钟单会实时显示于此；技师也可在「汤崎 OA 员工小程序 → 技师」中核对客人手牌起钟/下钟。'
                  : '康美排房派钟到本房后，待上钟与上钟中的钟单会实时显示于此，技师可直接在此输入工号核对手牌上钟或结束服务下钟。'}
              </p>
            </div>
          ) : (
            sessions.map((s) => {
              const selected = selectedSession?.sessionId === s.sessionId;
              const rem = remainingMinOf(s);
              return (
                <button
                  key={s.sessionId}
                  type="button"
                  onClick={() => {
                    onSelectSession(s.sessionId);
                    setFeedback(null);
                  }}
                  data-testid={`gm-clock-session-${s.sessionId}`}
                  className={`tap relative flex flex-col gap-1.5 rounded-xl border p-3 text-left transition 2xl:rounded-2xl 2xl:p-4 ${
                    selected ? 'border-gm-gold-mid bg-gradient-to-r from-gm-gold-mid/16 to-gm-card' : 'border-gm-gold/12 bg-gm-card hover:border-gm-gold/35'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[16px] font-semibold text-gm-ink 2xl:text-[19px]">{s.itemName}</span>
                    <span
                      className={`inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${
                        s.status === 'serving' ? 'bg-gm-ok/16 text-gm-ok-ink' : 'bg-gm-warn/18 text-gm-gold-pale'
                      }`}
                    >
                      <span className={`size-1.5 rounded-full ${s.status === 'serving' ? 'bg-gm-ok' : 'bg-gm-warn'}`} />
                      {s.status === 'serving' ? '上钟中' : '待上钟'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-gm-ink-3 2xl:text-[14px]">
                    <span>
                      技师 {s.techNo} 号 · {s.techName}
                    </span>
                    <span>手牌 {s.tagHint}</span>
                    <span>
                      {s.clocks} 钟（{s.minutes} 分钟）
                    </span>
                  </div>
                  <div className="flex items-center gap-1.5 text-[12px] text-gm-muted 2xl:text-[13px]">
                    <Clock3 className="size-3.5 text-gm-gold-mid" aria-hidden />
                    {s.status === 'serving' ? (
                      rem !== null && rem > 0 ? (
                        <span>
                          距结束约 <strong className="text-gm-gold-pale">{rem} 分钟</strong>（预计 {s.plannedEnd ? formatTime(s.plannedEnd) : '—'} 下钟）
                        </span>
                      ) : (
                        <span className="text-gm-ok-ink">已到项目结束时间，可输入工号下钟</span>
                      )
                    ) : (
                      <span>请技师输入工号并核对客人手牌起钟</span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="mt-2.5 rounded-xl border border-gm-gold/12 bg-gm-bg/70 px-3.5 py-2 text-[12px] leading-relaxed text-gm-muted 2xl:mt-4 2xl:px-4 2xl:py-2.5 2xl:text-[13px]">
          上钟须核对技师工号与客人手牌（刷手牌或手填牌号）；下钟距离结束超过 <strong className="text-gm-gold-pale">{EARLY_FINISH_THRESHOLD_MINUTES} 分钟</strong>{' '}
          时须填写备注，自动推送钟房提醒并写入日志。
        </div>
      </div>

      {/* 右侧：操作表单 */}
      <div className="gm-scroll-y relative flex min-h-0 flex-col rounded-2xl border border-gm-gold/14 bg-gm-card-lo px-5 py-4 2xl:rounded-3xl 2xl:px-9 2xl:py-7">
        {feedback && (
          <div
            data-testid="gm-clock-feedback"
            className={`mb-3 flex items-start gap-2 rounded-xl border px-4 py-2.5 text-[13px] 2xl:mb-4 2xl:text-[15px] ${
              feedback.tone === 'error'
                ? 'border-gm-danger/55 bg-gm-danger/15 text-gm-danger-ink'
                : feedback.tone === 'warn'
                  ? 'border-gm-warn/50 bg-gm-warn/14 text-gm-gold-pale'
                  : 'border-gm-ok/50 bg-gm-ok/14 text-gm-ok-ink'
            }`}
          >
            {feedback.tone === 'ok' ? <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-gm-ok-ink" aria-hidden /> : <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />}
            <span>{feedback.text}</span>
          </div>
        )}

        {selectedSession ? (
          <>
            <div className="flex items-center justify-between gap-3 rounded-xl border border-gm-gold/14 bg-gm-card-hi px-4 py-3 2xl:rounded-2xl 2xl:px-5 2xl:py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate font-serif text-[20px] font-medium text-gm-ink 2xl:text-[26px]">{selectedSession.itemName}</span>
                  <span
                    className={`shrink-0 rounded-full px-2.5 py-0.5 text-[12px] font-medium ${selectedSession.status === 'serving' ? 'bg-gm-ok/16 text-gm-ok-ink' : 'bg-gm-warn/18 text-gm-gold-pale'}`}
                  >
                    {selectedSession.status === 'serving' ? '服务中 · 办理下钟' : '待上钟 · 核对起钟'}
                  </span>
                </div>
                <div className="mt-1 text-[12px] text-gm-ink-3 2xl:text-[14px]">
                  指派技师：{selectedSession.techNo} 号 {selectedSession.techName} · {selectedSession.spaceLabel} · 单号 {selectedSession.sessionNo}
                </div>
              </div>
              <div className="shrink-0 text-right">
                <div className="text-[12px] text-gm-muted">计划时长</div>
                <div className="font-serif text-[20px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[26px]">{selectedSession.minutes} 分钟</div>
              </div>
            </div>

            {selectedSession.status === 'waiting' ? (
              <div className="mt-4 flex flex-col gap-3.5 2xl:mt-6 2xl:gap-5" data-testid="gm-clock-start-form">
                <div>
                  <label htmlFor="gm-clock-start-techno" className="block text-[13px] font-medium text-gm-ink-2 2xl:text-[15px]">
                    1. 输入技师工号
                  </label>
                  <input
                    id="gm-clock-start-techno"
                    type="text"
                    value={techNo}
                    onChange={(e) => {
                      setTechNo(e.target.value);
                      setFeedback(null);
                    }}
                    placeholder="请输入您的技师工号（如 88）"
                    autoComplete="off"
                    data-testid="gm-clock-techno-input"
                    className="mt-1.5 w-full select-text rounded-xl border border-gm-gold/25 bg-gm-bg px-4 py-2.5 text-[16px] text-gm-ink placeholder:text-gm-muted focus:border-gm-gold focus:outline-none 2xl:py-3.5 2xl:text-[18px]"
                  />
                </div>

                <div>
                  <label htmlFor="gm-clock-start-tag" className="block text-[13px] font-medium text-gm-ink-2 2xl:text-[15px]">
                    2. 刷客人手牌或手动输入客人手牌号（尾号 {selectedSession.tagHint}）
                  </label>

                  {swipedCardUid ? (
                    <div
                      className="mt-1.5 flex items-center justify-between gap-3 rounded-xl border border-gm-ok/45 bg-gm-ok/12 px-4 py-2.5 text-[13px] text-gm-ok-ink 2xl:py-3.5 2xl:text-[15px]"
                      data-testid="gm-clock-swiped-tag"
                    >
                      <span className="inline-flex items-center gap-2 font-medium">
                        <Nfc className="size-4 shrink-0" aria-hidden />
                        已读取客人手牌芯片（{maskCardUid(swipedCardUid)}），可直接点击下方按钮核对起钟
                      </span>
                      <button
                        type="button"
                        onClick={onClearSwipedCard}
                        className="tap relative inline-flex items-center gap-1 rounded-full border border-gm-ok/35 bg-gm-card px-2.5 py-1 text-[12px] text-gm-ink-2 hover:text-gm-ink"
                      >
                        <X className="size-3.5" aria-hidden />
                        清除重刷
                      </button>
                    </div>
                  ) : (
                    <div className="mt-1.5 flex items-center gap-2 rounded-xl border border-dashed border-gm-gold/30 bg-gm-card px-3.5 py-2 text-[12px] text-gm-gold-pale 2xl:px-4 2xl:py-2.5 2xl:text-[14px]">
                      <Nfc className="size-4 shrink-0 text-gm-gold-mid" aria-hidden />
                      <span>可直接将客人手牌贴近读卡器感应区，或在下方手动输入完整手牌号</span>
                    </div>
                  )}

                  <input
                    id="gm-clock-start-tag"
                    type="text"
                    value={tagCode}
                    onChange={(e) => {
                      const val = e.target.value;
                      setTagCode(val);
                      if (val && swipedCardUid) onClearSwipedCard();
                      setFeedback(null);
                    }}
                    placeholder="手动输入客人完整手牌号（如 A023）"
                    autoComplete="off"
                    data-testid="gm-clock-tag-input"
                    className="mt-2 w-full select-text rounded-xl border border-gm-gold/25 bg-gm-bg px-4 py-2.5 text-[16px] text-gm-ink placeholder:text-gm-muted focus:border-gm-gold focus:outline-none 2xl:py-3.5 2xl:text-[18px]"
                  />
                </div>

                <div className="mt-auto flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleStart()}
                    data-testid="gm-clock-start-submit"
                    className="tap relative inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-5 py-3 text-[16px] font-semibold text-gm-ink-dark shadow-[0_6px_18px_rgba(210,174,112,0.24)] disabled:opacity-60 2xl:py-4 2xl:text-[18px]"
                  >
                    <PlayCircle className="size-5" aria-hidden />
                    {submitting ? '正在核对起钟…' : '核对手牌 · 立即上钟'}
                  </button>
                  <button
                    type="button"
                    onClick={onBack}
                    className="tap relative rounded-xl border border-gm-gold/25 bg-gm-card px-5 py-3 text-[14px] text-gm-ink-2 hover:border-gm-gold/50 2xl:py-4 2xl:text-[16px]"
                  >
                    返回
                  </button>
                </div>
              </div>
            ) : (
              <div className="mt-4 flex flex-col gap-3.5 2xl:mt-6 2xl:gap-5" data-testid="gm-clock-finish-form">
                {finishCheck?.requiresReason ? (
                  <div
                    className="flex items-start gap-2.5 rounded-xl border border-gm-warn/55 bg-gm-warn/14 px-4 py-3 text-[13px] text-gm-gold-pale 2xl:text-[15px]"
                    data-testid="gm-clock-early-warning"
                  >
                    <AlertTriangle className="mt-0.5 size-5 shrink-0 text-gm-warn" aria-hidden />
                    <div>
                      <div className="font-semibold">
                        距离项目结束还剩约 {finishCheck.remainingMinutes} 分钟（超过 {EARLY_FINISH_THRESHOLD_MINUTES} 分钟）
                      </div>
                      <div className="mt-0.5 text-[12px] text-gm-ink-3 2xl:text-[13px]">提前下钟必须填写备注，提交后将实时推送钟房提醒并写入钟房与系统日志。</div>
                    </div>
                  </div>
                ) : (
                  <div className="flex items-center gap-2 rounded-xl border border-gm-ok/45 bg-gm-ok/12 px-4 py-2.5 text-[13px] text-gm-ok-ink 2xl:text-[15px]" data-testid="gm-clock-normal-hint">
                    <CheckCircle2 className="size-4 shrink-0" aria-hidden />
                    <span>
                      {finishCheck && finishCheck.remainingMinutes > 0
                        ? `距离项目结束剩余约 ${finishCheck.remainingMinutes} 分钟（${EARLY_FINISH_THRESHOLD_MINUTES} 分钟以内），输入工号即可直接下钟`
                        : '已达项目预计结束时间，输入工号即可直接下钟'}
                    </span>
                  </div>
                )}

                <div>
                  <label htmlFor="gm-clock-finish-techno" className="block text-[13px] font-medium text-gm-ink-2 2xl:text-[15px]">
                    1. 输入技师工号
                  </label>
                  <input
                    id="gm-clock-finish-techno"
                    type="text"
                    value={techNo}
                    onChange={(e) => {
                      setTechNo(e.target.value);
                      setFeedback(null);
                    }}
                    placeholder="请输入您的技师工号确认下钟（如 88）"
                    autoComplete="off"
                    data-testid="gm-clock-techno-input"
                    className="mt-1.5 w-full select-text rounded-xl border border-gm-gold/25 bg-gm-bg px-4 py-2.5 text-[16px] text-gm-ink placeholder:text-gm-muted focus:border-gm-gold focus:outline-none 2xl:py-3.5 2xl:text-[18px]"
                  />
                </div>

                {finishCheck?.requiresReason && (
                  <div>
                    <label htmlFor="gm-clock-finish-reason" className="block text-[13px] font-medium text-gm-gold-pale 2xl:text-[15px]">
                      2. 提前下钟备注（必填，将推送钟房提醒并写入日志）
                    </label>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {EARLY_FINISH_REASONS.map((chip) => {
                        const active = reason.trim() === chip;
                        return (
                          <button
                            key={chip}
                            type="button"
                            onClick={() => {
                              setReason(chip);
                              setFeedback(null);
                            }}
                            className={`tap relative rounded-full border px-3 py-1 text-[12px] transition 2xl:px-3.5 2xl:py-1.5 2xl:text-[13px] ${
                              active ? 'border-gm-gold bg-gm-gold/20 font-semibold text-gm-gold-hi' : 'border-gm-gold/20 bg-gm-card text-gm-ink-3 hover:border-gm-gold/45'
                            }`}
                          >
                            {chip}
                          </button>
                        );
                      })}
                    </div>
                    <textarea
                      id="gm-clock-finish-reason"
                      rows={3}
                      maxLength={EARLY_FINISH_REASON_MAX}
                      value={reason}
                      onChange={(e) => {
                        setReason(e.target.value);
                        setFeedback(null);
                      }}
                      placeholder="请填写提前结束服务的具体原因（至少 2 个字）"
                      data-testid="gm-clock-reason-input"
                      className="mt-2 w-full select-text rounded-xl border border-gm-warn/45 bg-gm-bg px-4 py-2.5 text-[14px] text-gm-ink placeholder:text-gm-muted focus:border-gm-gold focus:outline-none 2xl:text-[16px]"
                    />
                  </div>
                )}

                <div className="mt-auto flex items-center gap-3 pt-2">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleFinish()}
                    data-testid="gm-clock-finish-submit"
                    className={`tap relative inline-flex flex-1 items-center justify-center gap-2 rounded-xl px-5 py-3 text-[16px] font-semibold disabled:opacity-60 2xl:py-4 2xl:text-[18px] ${
                      finishCheck?.requiresReason
                        ? 'border border-gm-warn bg-gm-warn/25 text-gm-gold-hi hover:bg-gm-warn/35'
                        : 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo text-gm-ink-dark shadow-[0_6px_18px_rgba(210,174,112,0.24)]'
                    }`}
                  >
                    <StopCircle className="size-5" aria-hidden />
                    {submitting ? '正在提交下钟…' : finishCheck?.requiresReason ? '确认提前下钟并提醒钟房' : '确认结束服务 · 下钟'}
                  </button>
                  <button
                    type="button"
                    onClick={onBack}
                    className="tap relative rounded-xl border border-gm-gold/25 bg-gm-card px-5 py-3 text-[14px] text-gm-ink-2 hover:border-gm-gold/50 2xl:py-4 2xl:text-[16px]"
                  >
                    返回
                  </button>
                </div>
              </div>
            )}
          </>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-center">
            <Clock3 className="size-10 text-gm-gold/70" aria-hidden />
            <p className="text-[16px] font-medium text-gm-ink 2xl:text-[19px]">当前{mode === 'lounge' ? '床位' : '房间'}没有可操作的钟单</p>
            <p className="max-w-md text-[13px] leading-relaxed text-gm-muted 2xl:text-[14px]">
              钟单派发到本{mode === 'lounge' ? '床位' : '房间'}后会自动刷新显示；您也可以直接打开手机端「汤崎 OA → 技师」完成到岗核对手牌上钟与下钟。
            </p>
            <button type="button" onClick={onBack} className="tap relative mt-2 rounded-full border border-gm-gold/25 bg-gm-card px-6 py-2 text-[14px] text-gm-gold-pale hover:border-gm-gold/50">
              返回首页
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
