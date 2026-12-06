// 自助餐托盘（8.3.89，店主 2026-12-05「厨房要怎么完善」，docs/KITCHEN_OVERVIEW.md 第 2.2 节）：后厨总览上一格一个托盘，
// 颜色看现在怎样（低了陶土红、补满不久松林绿、补满很久或还没记过浅色），点一下切换：低了 ↔ 补满了。
// 写入带操作编号：没收到结果（断网、超时、5xx）原样重发一次同一个编号（服务端同编号只记一条），还不确定就照实说，刷新后再看。

import { useState } from 'react';
import { ArrowDown, Check, Clock3 } from 'lucide-react';
import { trayState, TRAY_EVENT_LABELS, type BuffetTray, type TrayEventKind } from '@shared/kitchen-overview';
import { api, errorMessage, isRejected, UncertainError } from '../../lib/api';
import { cn, uuid } from '../../lib/utils';
import { useToast } from '../../components/Toast';

const minutesAgo = (iso: string, now: number) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));

const STYLE = {
  low: { tile: 'border-clay bg-clay-soft', text: 'text-clay', icon: ArrowDown },
  full: { tile: 'border-pine/40 bg-pine-tint', text: 'text-pine', icon: Check },
  stale: { tile: 'border-line bg-paper-2', text: 'text-ink-3', icon: Clock3 },
} as const;

export function BuffetTrays({ trays, now, onChange }: { trays: BuffetTray[]; now: number; onChange: (next: BuffetTray[]) => void }) {
  const toast = useToast();
  const [busy, setBusy] = useState<number | null>(null);

  const report = async (t: BuffetTray) => {
    const kind: TrayEventKind = trayState(t, now) === 'low' ? 'refilled' : 'low';
    // 带上屏幕上看到的最新一条：服务端只在它还是最新的时候才记（结果不确定的那一次晚到也不会叠在别人之后的操作上）
    const body = { clientKey: uuid(), kind, expectedLast: t.last?.id ?? null };
    setBusy(t.id);
    try {
      let next: BuffetTray[];
      try {
        next = await api.post<BuffetTray[]>(`/api/kitchen/trays/${t.id}/events`, body);
      } catch (e) {
        if (!(e instanceof UncertainError)) throw e;
        // 没收到结果：同一个编号原样再发一次（服务端只记一条）
        next = await api.post<BuffetTray[]>(`/api/kitchen/trays/${t.id}/events`, body);
      }
      onChange(next);
    } catch (e) {
      // 别人刚点过（或不确定的那一次已经记上）：取回新的颜色，不再重记
      if (isRejected(e) && e.code === 'TRAY_CHANGED') {
        try {
          onChange(await api.get<BuffetTray[]>('/api/kitchen/trays'));
        } catch {
          // 取不到等下一次轮询
        }
        toast({ tone: 'info', title: `「${t.name}」刚有人点过`, body: '颜色已经换成最新的，要改再点一下' });
        return;
      }
      toast({
        tone: 'error',
        title: e instanceof UncertainError ? `「${t.name}」不确定记上没有` : `「${t.name}」没记上`,
        body: e instanceof UncertainError ? '网络恢复后这一格会按服务端的结果刷新；那一次只会在这个托盘之后没人点过时才生效' : errorMessage(e),
      });
    } finally {
      setBusy(null);
    }
  };

  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2.5 sm:gap-3" data-testid="buffet-trays">
      {trays.map((t) => {
        const st = trayState(t, now);
        const s = STYLE[st];
        const Icon = s.icon;
        const when = t.last ? `${TRAY_EVENT_LABELS[t.last.kind]} ${minutesAgo(t.last.at, now)} 分钟前` : '还没记过';
        return (
          <li key={t.id}>
            <button
              type="button"
              onClick={() => void report(t)}
              disabled={busy === t.id}
              className={cn(
                'tap relative flex min-h-[76px] w-full touch-manipulation flex-col items-start justify-between gap-1 rounded-[12px] border-2 px-3 py-2.5 text-left transition-colors active:scale-[0.97] disabled:opacity-60',
                s.tile,
              )}
              aria-label={`${t.name}：${st === 'low' ? '低了' : st === 'full' ? '满的' : '该去看看'}（${when}），点一下记${st === 'low' ? '补满了' : '低了'}`}
              data-testid={`buffet-tray-${t.id}`}
              data-state={st}
            >
              <span className="flex w-full items-center gap-1.5">
                <Icon className={cn('size-4 shrink-0', s.text)} aria-hidden />
                <span className="truncate text-[14px] font-bold text-ink">{t.name}</span>
              </span>
              <span className={cn('num text-[12px]', s.text)}>{when}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
