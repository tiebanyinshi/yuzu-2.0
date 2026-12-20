// 对客按摩双 APK「二次确认加钟」面板（店主 2026-12-20 需求）：
//   · 首次下单仅整项下单；客人中途要求加钟时进入本页，必须再次由服务员刷固定权限卡二次确认解锁，再由客人刷手牌确认加钟；
//   · 严格跟随后台钟房单双钟规则（singleClockMaxMinutes 默认 70 分钟，以及 service_items.clock_kind）：
//       - 单钟项目（≤ 70 分钟）：仅支持加单钟（原价、原时长）；
//       - 双钟项目（> 70 分钟或显式双钟）：支持「加单钟（原价一半、时长一半）」与「加双钟（原价、完整时长）」，价格与预计下钟时间实时联动变化；
//   · 无「呼叫服务员」按钮，未解锁前「确认加钟（待解锁）」呈灰态禁用并在底部固定文字提醒。

import { Clock3, CreditCard, Info, Lock, Nfc, PlusCircle } from 'lucide-react';
import { EXTEND_MODE_LABELS, type ExtendMode } from '@shared/clockroom';
import type { GuestMassageActiveSession, GuestMassageMode, GuestMassageUnlockView, GuestMassageView } from '@shared/guest-massage';
import { formatYuan } from '@shared/money';
import { formatTime } from '../../lib/utils';

export function GuestMassageExtendPanel({
  mode,
  view,
  sessions,
  selectedSession,
  selectedExtendMode,
  now,
  unlock,
  unlockLeftSec,
  cardBusy,
  cardMessage,
  usbConnected,
  lookupTagHint,
  onSelectSession,
  onSelectExtendMode,
  onClearUnlock,
  onBack,
}: {
  mode: GuestMassageMode;
  view: GuestMassageView;
  sessions: GuestMassageActiveSession[];
  selectedSession: GuestMassageActiveSession | null;
  selectedExtendMode: ExtendMode;
  now: number;
  unlock: GuestMassageUnlockView | null;
  unlockLeftSec: number;
  cardBusy: boolean;
  cardMessage: { tone: 'error' | 'warning' | 'info'; text: string } | null;
  usbConnected: boolean;
  lookupTagHint: string | null;
  onSelectSession: (sessionId: number) => void;
  onSelectExtendMode: (m: ExtendMode) => void;
  onClearUnlock: () => void;
  onBack: () => void;
}) {
  const isUnlocked = unlock !== null && unlockLeftSec > 0;
  const activeOpt = selectedSession?.extendOptions.find((o) => o.mode === selectedExtendMode) ?? selectedSession?.extendOptions[0] ?? null;
  const canSubmitExtend = selectedSession !== null && selectedSession.status === 'serving' && activeOpt !== null;

  const projectedEndAt = (sess: GuestMassageActiveSession, addMinutes: number): string | null => {
    const baseMs = sess.plannedEnd ? Math.max(now, Date.parse(sess.plannedEnd)) : now + sess.minutes * 60_000;
    if (!Number.isFinite(baseMs)) return null;
    return formatTime(baseMs + addMinutes * 60_000);
  };

  const remainingMinOf = (sess: GuestMassageActiveSession): number | null => {
    if (!sess.plannedEnd) return null;
    const ts = Date.parse(sess.plannedEnd);
    return Number.isFinite(ts) ? Math.max(0, Math.ceil((ts - now) / 60_000)) : null;
  };

  return (
    <div className="grid flex-1 min-h-0 grid-cols-[38%_1fr] gap-4 pt-1 2xl:grid-cols-[42%_1fr] 2xl:gap-7" data-testid="gm-extend-screen">
      {/* 左侧：本房/手牌名下在钟钟单列表 */}
      <div className="flex min-h-0 flex-col overflow-hidden rounded-2xl border border-gm-gold/14 bg-gm-card-lo p-4 2xl:rounded-3xl 2xl:p-7">
        <div className="flex items-center justify-between gap-2 pb-2.5 border-b border-gm-gold/12 2xl:pb-4">
          <div>
            <p className="text-[12px] tracking-[0.16em] text-gm-gold-mid uppercase">EXTENSION · 二次确认加钟</p>
            <h2 className="mt-0.5 font-serif text-[20px] font-medium text-gm-ink 2xl:text-[26px]">进行中钟单（{sessions.length}）</h2>
          </div>
          {lookupTagHint && <span className="rounded-full border border-gm-gold/25 bg-gm-card px-3 py-1 text-[12px] text-gm-gold-pale">手牌 {lookupTagHint}</span>}
        </div>

        <div className="mt-3 flex flex-1 min-h-0 flex-col gap-2.5 overflow-y-auto pr-1 2xl:mt-4 2xl:gap-3">
          {sessions.length === 0 ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-gm-gold/12 bg-gm-card px-5 py-6 text-center">
              <PlusCircle className="size-8 text-gm-gold/75 2xl:size-10" aria-hidden />
              <p className="mt-3 text-[15px] font-medium text-gm-ink 2xl:text-[18px]">{view.space.label} 当前暂无正在上钟的钟单</p>
              <p className="mt-1.5 text-[12px] leading-relaxed text-gm-muted 2xl:text-[14px]">
                {mode === 'room'
                  ? '若您正在 SPA / 理疗包房进行中：请先呼叫服务员刷固定权限卡解锁，再由客人轻贴手牌，系统将自动调出您的在钟记录办理加钟。'
                  : '技师上钟后，此处将 0.5 秒自动出现您的在钟钟单；也可由服务员刷权限卡解锁后刷客人手牌查询全店在钟记录。'}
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
                  onClick={() => onSelectSession(s.sessionId)}
                  data-testid={`gm-ext-session-${s.sessionId}`}
                  className={`tap relative flex flex-col gap-1.5 rounded-xl border p-3 text-left transition 2xl:rounded-2xl 2xl:p-4 ${
                    selected ? 'border-gm-gold-mid bg-gradient-to-r from-gm-gold-mid/16 to-gm-card' : 'border-gm-gold/12 bg-gm-card hover:border-gm-gold/35'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[16px] font-semibold text-gm-ink 2xl:text-[19px]">{s.itemName}</span>
                    <span
                      className={`shrink-0 inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[12px] ${
                        s.status === 'serving' ? 'bg-gm-ok/16 text-gm-ok-ink' : 'bg-gm-warn/18 text-gm-gold-pale'
                      }`}
                    >
                      <span className={`size-1.5 rounded-full ${s.status === 'serving' ? 'bg-gm-ok' : 'bg-gm-warn'}`} />
                      {s.status === 'serving' ? '上钟中' : '待上钟'}
                    </span>
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[12px] text-gm-ink-3 2xl:text-[14px]">
                    <span>
                      {s.techName} {s.techNo} 号
                    </span>
                    <span>{s.spaceLabel}</span>
                    <span>手牌 {s.tagHint}</span>
                    {s.tierLabel && <span className="text-gm-gold-mid">{s.tierLabel}</span>}
                  </div>
                  <div className="flex items-center justify-between gap-2 text-[12px] text-gm-muted 2xl:text-[13px]">
                    <span className="inline-flex items-center gap-1">
                      <Clock3 className="size-3.5 text-gm-gold-mid" aria-hidden />
                      {s.status === 'serving' && rem !== null
                        ? `约 ${rem} 分钟后下钟（预计 ${s.plannedEnd ? formatTime(s.plannedEnd) : '—'}）`
                        : s.status === 'waiting'
                          ? '技师上钟后即可发起加钟'
                          : `当前累计 ${s.minutes} 分钟`}
                    </span>
                    <span className="shrink-0 rounded bg-gm-gold/12 px-2 py-0.5 text-[12px] text-gm-gold-mid">{s.clockCategory === 'double' ? '双钟 · 可选单/双钟' : '单钟 · 整项加钟'}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        <div className="mt-2.5 rounded-xl border border-gm-gold/12 bg-gm-bg/70 px-3.5 py-2 text-[12px] leading-relaxed text-gm-muted 2xl:mt-4 2xl:px-4 2xl:py-2.5 2xl:text-[13px]">
          加钟规则同步门店后台：单双钟分界 <strong className="text-gm-gold-pale">{view.clockRules.singleClockMaxMinutes} 分钟</strong>
          （超过分界或双钟项目支持加单钟半价/半时长与加双钟原价/全时长，计价严格按原钟单档位，加钟后 0.5 秒同步康美与钟房）。
        </div>
      </div>

      {/* 右侧：单/双钟加钟档位选择 + 二次确认刷卡解锁 */}
      <div className="flex min-h-0 flex-col overflow-y-auto rounded-2xl border border-gm-gold/14 bg-gm-card-lo px-5 py-4 2xl:rounded-3xl 2xl:px-9 2xl:py-7">
        {selectedSession ? (
          <>
            <div className="flex items-center justify-between gap-3 rounded-xl border border-gm-gold/14 bg-gm-card-hi px-4 py-2.5 2xl:rounded-2xl 2xl:px-5 2xl:py-4">
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="truncate font-serif text-[20px] font-medium text-gm-ink 2xl:text-[26px]">{selectedSession.itemName}</span>
                  <span className="shrink-0 rounded-full bg-gm-gold/15 px-2.5 py-0.5 text-[12px] text-gm-gold-hi">{selectedSession.clockCategory === 'double' ? '双钟项目' : '单钟项目'}</span>
                </div>
                <div className="mt-0.5 text-[12px] text-gm-ink-3 2xl:mt-1 2xl:text-[14px]">
                  技师：{selectedSession.techName} {selectedSession.techNo} 号 · {selectedSession.spaceLabel} · 原钟已计 {selectedSession.clocks} 钟（{selectedSession.minutes} 分钟）
                </div>
              </div>
              {activeOpt && (
                <div className="shrink-0 text-right">
                  <div className="text-[12px] text-gm-muted">本次加钟金额</div>
                  <div className="font-serif text-[22px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[30px]" data-testid="gm-extend-price">
                    {formatYuan(activeOpt.unitPrice)}
                  </div>
                </div>
              )}
            </div>

            {/* 单/双钟选项卡片 */}
            <div className="mt-3 2xl:mt-5">
              <div className="mb-1.5 flex items-center justify-between text-[12px] text-gm-muted 2xl:mb-2 2xl:text-[14px]">
                <span>选择加钟方式（价格与时长跟随后台单双钟规则实时变动）</span>
                {selectedSession.tierLabel && <span className="text-gm-gold-mid">按原单 {selectedSession.tierLabel} 计价</span>}
              </div>

              {selectedSession.status !== 'serving' ? (
                <div className="rounded-xl border border-gm-warn/35 bg-gm-warn/10 px-4 py-3 text-[13px] text-gm-gold-pale 2xl:text-[15px]">
                  该钟单当前为「待上钟」状态，待技师正式上钟后即可选择加单钟/加双钟并办理二次确认加钟。
                </div>
              ) : selectedSession.extendOptions.length === 0 ? (
                <div className="rounded-xl border border-gm-danger/40 bg-gm-danger/12 px-4 py-3 text-[13px] text-gm-danger-ink 2xl:text-[15px]">
                  当前项目的原档位价格暂不可加钟，请联系服务员或康美处理。
                </div>
              ) : (
                <div className={`grid gap-2.5 2xl:gap-4 ${selectedSession.extendOptions.length > 1 ? 'grid-cols-2' : 'grid-cols-1'}`}>
                  {selectedSession.extendOptions.map((opt) => {
                    const picked = activeOpt?.mode === opt.mode;
                    const nextEnd = projectedEndAt(selectedSession, opt.minutes);
                    return (
                      <button
                        key={opt.mode}
                        type="button"
                        onClick={() => onSelectExtendMode(opt.mode)}
                        data-testid={`gm-ext-opt-${opt.mode}`}
                        className={`tap relative flex flex-col justify-between rounded-xl border p-3 text-left transition 2xl:rounded-2xl 2xl:p-4 ${
                          picked ? 'border-gm-gold bg-gradient-to-br from-gm-gold/18 to-gm-card shadow-[0_6px_18px_rgba(210,174,112,0.16)]' : 'border-gm-gold/14 bg-gm-card hover:border-gm-gold/40'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className={`text-[16px] font-semibold 2xl:text-[20px] ${picked ? 'text-gm-gold-hi' : 'text-gm-ink'}`}>{EXTEND_MODE_LABELS[opt.mode]}</span>
                          <span className="font-serif text-[18px] font-semibold text-gm-gold-hi tabular-nums 2xl:text-[24px]">+{formatYuan(opt.unitPrice)}</span>
                        </div>
                        <div className="mt-1 text-[12px] text-gm-ink-3 2xl:text-[14px]">
                          +{opt.minutes} 分钟{nextEnd ? ` · 下钟顺延至 ${nextEnd}` : ''}
                        </div>
                        <div className="mt-0.5 text-[12px] text-gm-muted">
                          {opt.category === 'double' ? (opt.mode === 'single' ? '双钟加单钟：原价一半 · 时长一半' : '双钟加双钟：原价 · 完整时长') : '单钟项目整项加钟：原价 · 原时长'}
                        </div>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        ) : (
          <div className="rounded-xl border border-gm-gold/14 bg-gm-card-hi px-4 py-3 text-[13px] text-gm-ink-2 2xl:rounded-2xl 2xl:px-5 2xl:py-4 2xl:text-[15px]">
            第一步请由服务员刷固定权限卡完成二次确认解锁；第二步请客人刷手牌自动查出您正在进行的钟单，选择「加单钟 / 加双钟」后再次轻贴手牌即完成加钟。
          </div>
        )}

        {/* 两步二次确认进度条 */}
        <div className="mt-3 flex items-center gap-2 2xl:mt-5 2xl:gap-3">
          <div
            className={`flex flex-1 items-center gap-2 rounded-xl border px-3 py-2 text-[12px] 2xl:px-4 2xl:py-2.5 2xl:text-[14px] ${
              isUnlocked ? 'border-gm-ok/45 bg-gm-ok/12 font-medium text-gm-ok-ink' : 'border-gm-gold-mid bg-gm-gold/14 font-semibold text-gm-gold-pale'
            }`}
          >
            <span className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${isUnlocked ? 'bg-gm-ok text-gm-ok-bg' : 'bg-gm-gold text-gm-ink-dark'}`}>
              {isUnlocked ? '✓' : '1'}
            </span>
            <span className="truncate">{isUnlocked ? `权限卡已解锁 · ${unlock.staffName}（${unlockLeftSec}s）` : '呼叫服务员二次确认 · 刷权限卡解锁'}</span>
          </div>
          <span className="text-gm-muted">→</span>
          <div
            className={`flex flex-1 items-center gap-2 rounded-xl border px-3 py-2 text-[12px] 2xl:px-4 2xl:py-2.5 2xl:text-[14px] ${
              isUnlocked ? 'border-gm-gold-mid bg-gm-gold/14 font-semibold text-gm-gold-pale' : 'border-gm-gold/12 bg-gm-card-hi text-gm-muted'
            }`}
          >
            <span className={`inline-flex size-5 shrink-0 items-center justify-center rounded-full text-[12px] font-bold ${isUnlocked ? 'bg-gm-gold text-gm-ink-dark' : 'bg-gm-warm text-gm-muted'}`}>
              2
            </span>
            <span className="truncate">{isUnlocked ? (canSubmitExtend ? '客人刷手牌确认加钟' : '客人刷手牌查询在钟钟单') : '客人刷手牌完成加钟（待解锁）'}</span>
          </div>
        </div>

        {/* 刷卡感应引导框（无呼叫服务员按钮） */}
        <div
          className={`mt-2.5 flex items-center gap-3 rounded-xl border px-4 py-2.5 2xl:mt-3 2xl:gap-4 2xl:rounded-2xl 2xl:px-5 2xl:py-4 ${
            isUnlocked ? 'border-gm-gold bg-gradient-to-br from-gm-gold-hi/18 to-gm-card' : 'border-gm-gold-mid/45 bg-gradient-to-br from-gm-gold/10 to-gm-card'
          }`}
        >
          <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-gm-gold/35 bg-gm-gold/12 text-gm-gold 2xl:size-12">
            {isUnlocked ? <Nfc className="size-5 2xl:size-6" aria-hidden /> : <CreditCard className="size-5 2xl:size-6" aria-hidden />}
          </div>
          <div className="min-w-0 flex-1">
            <div className="text-[14px] font-semibold text-gm-gold-pale 2xl:text-[18px]">
              {cardBusy
                ? isUnlocked
                  ? '正在提交加钟…'
                  : '正在核验员工固定权限卡…'
                : isUnlocked
                  ? canSubmitExtend
                    ? `已解锁 · 请客人刷手牌确认「${EXTEND_MODE_LABELS[activeOpt.mode]} +${activeOpt.minutes} 分 · ${formatYuan(activeOpt.unitPrice)}」`
                    : '已解锁 · 请客人轻贴手牌调出正在进行的钟单'
                  : '加钟前需先呼叫服务员二次确认，并由服务员刷权限卡解锁'}
            </div>
            <div className="mt-0.5 text-[12px] text-gm-ink-3 2xl:mt-1 2xl:text-[14px]">
              {isUnlocked
                ? '确认加钟后立即记入手牌账单、顺延技师下钟倒计时，并 0.5 秒同步推送康美与钟房。'
                : `服务员核对加钟时长与金额后将固定权限卡贴近感应区即可解锁（${usbConnected ? 'USB 读卡器已就绪' : '请确认 USB 读卡器连接'}）。`}
            </div>
          </div>
        </div>

        {cardMessage && (
          <div
            className={`mt-2 rounded-xl border px-3.5 py-2 text-[12px] 2xl:mt-3 2xl:px-4 2xl:py-2.5 2xl:text-[14px] ${
              cardMessage.tone === 'error'
                ? 'border-gm-danger/55 bg-gm-danger/15 text-gm-danger-ink'
                : cardMessage.tone === 'info'
                  ? 'border-gm-ok/45 bg-gm-ok/12 text-gm-ok-ink'
                  : 'border-gm-warn/50 bg-gm-warn/14 text-gm-gold-pale'
            }`}
            data-testid="gm-extend-card-message"
          >
            {cardMessage.text}
          </div>
        )}

        {/* 底部操作按钮：未解锁前为灰色禁用态 + 下方固定提醒话术 */}
        <div className="mt-auto pt-3 2xl:pt-4">
          <div className="grid grid-cols-[150px_1fr] gap-3 2xl:grid-cols-[210px_1fr] 2xl:gap-4">
            <button
              type="button"
              disabled={cardBusy}
              onClick={() => {
                if (isUnlocked) onClearUnlock();
                else onBack();
              }}
              className="tap relative h-[44px] rounded-full border border-gm-gold/20 bg-gm-card-hi text-[14px] text-gm-ink-2 2xl:h-[58px] 2xl:text-[17px]"
            >
              {isUnlocked ? '重新锁定' : '返回列表'}
            </button>

            {!isUnlocked ? (
              <button
                type="button"
                disabled
                data-testid="gm-extend-locked-btn"
                className="flex h-[44px] cursor-not-allowed items-center justify-center gap-2 rounded-full border border-gm-gold/15 bg-gm-locked text-[15px] font-medium text-gm-locked-ink 2xl:h-[58px] 2xl:text-[18px]"
              >
                <Lock className="size-4" aria-hidden />
                确认加钟（待解锁）
              </button>
            ) : (
              <button
                type="button"
                disabled
                data-testid="gm-extend-unlocked-btn"
                className="flex h-[44px] items-center justify-center gap-2 rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo text-[15px] font-semibold text-gm-ink-dark shadow-[0_8px_24px_rgba(210,174,112,0.26)] 2xl:h-[58px] 2xl:text-[18px]"
              >
                <Nfc className="size-4 2xl:size-5" aria-hidden />
                {cardBusy ? '正在提交加钟…' : canSubmitExtend ? '已解锁 · 请刷客人手牌确认加钟' : '已解锁 · 请刷客人手牌查询钟单'}
              </button>
            )}
          </div>

          <div className={`mt-2 flex items-center justify-center gap-1.5 text-[12px] 2xl:mt-2.5 2xl:text-[14px] ${isUnlocked ? 'text-gm-ok-ink' : 'text-gm-gold-mid'}`} data-testid="gm-extend-tip">
            {!isUnlocked && <Info className="size-3.5 shrink-0 text-gm-gold 2xl:size-4" aria-hidden />}
            <span>{isUnlocked ? '✓ 服务员二次确认已完成，请客人将手牌贴近感应区即可完成加钟' : '加钟前需先呼叫服务员进行二次确认，由服务员刷权限卡解锁后再刷手牌完成加钟'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
