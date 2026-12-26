// 钟房右上角弹窗提醒（2026-12-15《技师需求开发》需求 3 + 2026-12-21 技师提前下钟提醒）：
//   · 技师手机端接单满 10 分钟仍未在对应包房终端起钟时，持续弹出红色告警卡片；
//   · 技师在双 APK 或手机端距项目结束超过 5 分钟提前下钟时，同步弹出橙色提醒卡片（附提前下钟备注与来源）；
//   · 均只能人工关闭（按钟单编号/事件编号记在本机，刷新不重弹；新提醒立即弹出）。

import { AlertTriangle, Clock3, X } from 'lucide-react';
import { EARLY_FINISH_SOURCE_LABELS, type ClockEarlyFinishAlert, type ClockStartOverdueAlert } from '@shared/clockroom';
import { formatTime } from '../../lib/utils';
import { Button } from '../../components/ui';
import { createDismissedList } from './liveAlerts';

const dismissed = createDismissedList('yuzu.clockStartOverdueDismissed');
const dismissedEarly = createDismissedList('yuzu.clockEarlyFinishDismissed');

export function ClockStartOverdueAlerts({
  alerts,
  earlyFinishAlerts = [],
  onPickTech,
}: {
  alerts: readonly ClockStartOverdueAlert[];
  earlyFinishAlerts?: readonly ClockEarlyFinishAlert[];
  onPickTech: (technicianId: number) => void;
}) {
  const closed = dismissed.useAll();
  const closedEarly = dismissedEarly.useAll();
  const visible = alerts.filter((a) => !closed.includes(a.sessionId));
  const visibleEarly = earlyFinishAlerts.filter((a) => !closedEarly.includes(a.eventId));
  if (!visible.length && !visibleEarly.length) return null;

  return (
    <div
      className="fixed top-3 right-3 z-[55] flex max-h-[calc(100dvh-24px)] w-[min(360px,calc(100vw-24px))] flex-col gap-2 overflow-y-auto print:hidden"
      role="alert"
      aria-live="assertive"
      data-testid="clock-start-overdue-alerts"
    >
      {visible.map((a) => (
        <div
          key={`overdue-${a.sessionId}`}
          className="flex animate-toast-in gap-3 rounded-lg border-2 border-clay bg-clay-soft/95 px-4 py-3 text-ink shadow-pop"
          data-testid={`clock-start-overdue-${a.sessionId}`}
        >
          <AlertTriangle className="mt-0.5 size-[18px] shrink-0 text-clay" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-bold text-clay">
              {a.techNo} 号 {a.techName} 接单 10 分钟未起钟
            </p>
            <p className="mt-0.5 text-[13px] font-semibold text-ink">
              {a.roomLabel ? `${a.roomLabel} · ` : ''}手牌 {a.tagCode} · {a.itemName}
            </p>
            <p className="mt-0.5 text-[12px] text-ink-3">
              手机端接单 {formatTime(a.acceptedAt)} · 超时提醒 {formatTime(a.overdueAt)} · 仍未在对应包房终端起钟
            </p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => onPickTech(a.technicianId)} data-testid="clock-start-overdue-locate">
              查看该技师
            </Button>
          </div>
          <button
            type="button"
            className="tap relative -mt-1 -mr-1 self-start rounded bg-transparent p-1 text-clay hover:bg-clay/10"
            aria-label="关闭提醒"
            onClick={() => dismissed.close(a.sessionId)}
            data-testid="clock-start-overdue-close"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}

      {visibleEarly.map((a) => (
        <div
          key={`early-${a.eventId}`}
          className="flex animate-toast-in gap-3 rounded-lg border-2 border-ember bg-ember-soft/95 px-4 py-3 text-ink shadow-pop"
          data-testid={`clock-early-finish-${a.eventId}`}
        >
          <Clock3 className="mt-0.5 size-[18px] shrink-0 text-ember-deep" aria-hidden />
          <div className="min-w-0 flex-1">
            <p className="text-[15px] font-bold text-ember-deep">
              {a.techNo} 号 {a.techName} 提前下钟（剩约 {a.remainingMinutes} 分钟）
            </p>
            <p className="mt-0.5 text-[13px] font-semibold text-ink">
              {a.roomLabel ? `${a.roomLabel} · ` : ''}手牌 {a.tagCode} · {a.itemName}
            </p>
            <p className="mt-0.5 text-[12.5px] font-medium text-ink-2">备注：{a.reason || '未填'}</p>
            <p className="mt-0.5 text-[12px] text-ink-3">
              下钟 {formatTime(a.finishedAt)} · 实际 {a.actualMinutes}/{a.plannedMinutes} 分 · 来源：{EARLY_FINISH_SOURCE_LABELS[a.source]}
            </p>
            <Button size="sm" variant="secondary" className="mt-2" onClick={() => onPickTech(a.technicianId)} data-testid="clock-early-finish-locate">
              查看该技师
            </Button>
          </div>
          <button
            type="button"
            className="tap relative -mt-1 -mr-1 self-start rounded bg-transparent p-1 text-ember-deep hover:bg-ember/10"
            aria-label="关闭提前下钟提醒"
            onClick={() => dismissedEarly.close(a.eventId)}
            data-testid="clock-early-finish-close"
          >
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
