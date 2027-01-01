import type { MpBookingLive, MpBookingSlot } from '../../../src/shared/mp';
import { isApiError, member } from './api';

export function liveSummary(live: MpBookingLive | null): string {
  if (!live?.technicians.length) return '';
  const idle = live.technicians.filter((t) => t.status === 'idle').length;
  const busy = live.technicians.length - idle;
  if (idle) return `公示技师 · 空闲 ${idle} 位 · 忙碌 ${busy} 位`;
  const times = live.technicians.map((t) => t.freeInMinutes).filter((m): m is number => m !== null && m > 0);
  return `公示技师 ${busy} 位忙碌` + (times.length ? ` · 最快约 ${Math.min(...times)} 分钟后结束服务` : '');
}

/** 只给时段本身允许选择的技师补充信息。没有对客资料时仍然只显示号码。 */
export function techChoices(slot: MpBookingSlot, live: MpBookingLive | null) {
  const details = new Map(live?.technicians.map((t) => [t.id, t]));
  return slot.technicians.map(({ id, techNo }) => {
    const t = details.get(id);
    const left = t?.freeInMinutes;
    const now = !t ? '' : t.status === 'idle' ? '当前空闲' : left && left > 0 ? `忙碌 · 本次服务约剩 ${left} 分钟` : '当前忙碌';
    return { id, label: techNo + ' 号', now, skills: t?.skillTags.join(' · ') || '' };
  });
}

/** 跟随门店对客榜的刷新间隔。离页后晚到的回答作废，断网时不留旧状态。 */
export function watchBookingLive(update: (live: MpBookingLive | null) => void): () => void {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let interval = 30;
  async function refresh() {
    let retry = true;
    const live = await member<MpBookingLive>('GET', '/v1/bookings/live').catch((e) => {
      if (isApiError(e) && [401, 403, 404].includes(e.status)) retry = false;
      return null;
    });
    if (stopped) return;
    update(live);
    if (!retry || stopped) return;
    if (live && live.refreshSeconds >= 10 && live.refreshSeconds <= 300) interval = live.refreshSeconds;
    timer = setTimeout(refresh, interval * 1000);
  }
  refresh();
  return () => {
    stopped = true;
    if (timer !== undefined) clearTimeout(timer);
  };
}
