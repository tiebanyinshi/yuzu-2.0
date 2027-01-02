// 顶上的网络提示（8.1.3，docs/RESILIENCE_V813.md 第 3.2、3.4 节，WL4、WL6；店主 2027-01-02 降噪）：
// - 平时短时网络抖动（持续断连未满 60 秒）不弹出顶部红条，后台静默重试并在恢复后自动刷新；动作失败改由 ActionFailureNotice 纯弹窗明确提示。
// - 持续断连满 60 秒后：才显示清晰提示条（标明数据截至几点、可「立即重试」/「网络与同步」/「收起」），兼顾后厨、水吧、房态等被动接单监控屏。
// - 刚恢复：仅在本次断网确实展示过离线提示条后才显示 4 秒「网络已恢复，正在同步」，避免短时抖动反复闪红闪绿。
// - 系统更新过：页面空闲时会自己刷新（店主 2026-12-20，lib/autoRefresh.ts：正在用、有没提交的内容时不刷）；也可以现在点「刷新」，或先「稍后」。

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { CircleCheck, CloudUpload, RefreshCw, Sparkles, WifiOff } from 'lucide-react';
import { probe, useConnection } from '../lib/connection';
import { cn, formatTime } from '../lib/utils';

/** 持续断连满 60 秒才显示顶部网络提示条（店主 2027-01-02：减少短时抖动打扰，60 秒比较合适） */
export const OFFLINE_BANNER_DELAY_MS = 60_000;
const RECOVERED_SHOW_MS = 4_000;
const COMPACT_PREFIXES = ['/emenu', '/guest-massage', '/seat-screen', '/guide/screen'];

const hhmm = (at: number) => formatTime(at);

/** 浏览器顶层覆盖整个文档（含挂到 body 的弹窗和全屏页），不卸载原来正在填的表单。 */
function UpgradeScreen() {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    if (dialog.showModal) dialog.showModal();
    else dialog.open = true;
    const stop = (e: Event) => {
      if (e.cancelable) e.preventDefault();
      e.stopImmediatePropagation();
    };
    const types = ['touchstart', 'touchend', 'wheel'];
    for (const type of types) window.addEventListener(type, stop, { capture: true, passive: false });
    return () => {
      for (const type of types) window.removeEventListener(type, stop, true);
      dialog.close?.();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby="upgrade-title"
      onCancel={(e) => e.preventDefault()}
      data-testid="upgrade-screen"
      className="fixed inset-0 z-[2147483647] m-0 h-full max-h-none w-full max-w-none touch-none border-0 bg-paper/90 p-0 text-ink backdrop-blur-sm backdrop:bg-transparent"
    >
      <div className="flex h-full flex-col items-center justify-center gap-4" role="status">
        <span className="grid size-14 place-items-center rounded-full bg-pine/10 text-pine">
          <CloudUpload aria-hidden="true" className="size-7" strokeWidth={1.6} />
        </span>
        <p id="upgrade-title" className="text-[18px] font-semibold">
          系统正在升级中
        </p>
      </div>
    </dialog>
  );
}

/** path：当前地址；openNetwork：在页面里（不重新加载）打开「网络与同步」——断网时整页重新加载会打不开 */
export function NetworkBanner({ path, openNetwork }: { path: string; openNetwork: () => void }) {
  const conn = useConnection();
  const [now, setNow] = useState(() => Date.now());
  const [snoozedUpdate, setSnoozedUpdate] = useState(false);
  const [collapsedOffline, setCollapsedOffline] = useState(false);
  const [checking, setChecking] = useState(false);
  /** 仅本次断网确实弹过离线提示条（满 60 秒），恢复时才弹「网络已恢复」绿条 */
  const shownOfflineRef = useRef(false);

  const offlineAt = conn.offlineSince ?? conn.downSince;
  const offlineElapsed = conn.state === 'offline' && offlineAt !== null ? Math.max(0, Math.max(now, Date.now()) - offlineAt) : 0;
  const showOffline = conn.state === 'offline' && offlineElapsed >= OFFLINE_BANNER_DELAY_MS;

  // 断网未满 60 秒时定时唤醒，满 60 秒仍不通再显示提示条
  useEffect(() => {
    if (conn.state !== 'offline' || offlineAt === null) {
      setCollapsedOffline(false);
      return;
    }
    const left = offlineAt + OFFLINE_BANNER_DELAY_MS - Date.now();
    if (left <= 0) {
      setNow(Date.now());
      return;
    }
    const t = setTimeout(() => setNow(Date.now()), left + 50);
    return () => clearTimeout(t);
  }, [conn.state, offlineAt]);

  useEffect(() => {
    if (showOffline) shownOfflineRef.current = true;
    else if (conn.state === 'upgrading') shownOfflineRef.current = false;
  }, [showOffline, conn.state]);

  // 「刚恢复」那几秒到点收起
  useEffect(() => {
    if (!conn.recoveredAt) return;
    if (!shownOfflineRef.current) return;
    const left = conn.recoveredAt + RECOVERED_SHOW_MS - Date.now();
    if (left <= 0) {
      shownOfflineRef.current = false;
      return;
    }
    const t = setTimeout(() => {
      shownOfflineRef.current = false;
      setNow(Date.now());
    }, left + 50);
    return () => clearTimeout(t);
  }, [conn.recoveredAt]);

  if (conn.state === 'upgrading') return <UpgradeScreen />;

  // 打印页、「网络与同步」页和包房终端（页内自有顶栏状态）不叠顶部条
  if (path.startsWith('/print') || path === '/network' || path.startsWith('/room-terminal')) return null;
  const compact = COMPACT_PREFIXES.some((p) => path.startsWith(p));
  const recovered = shownOfflineRef.current && conn.state === 'online' && conn.recoveredAt !== null && Math.max(now, Date.now()) - conn.recoveredAt < RECOVERED_SHOW_MS;

  const retry = async () => {
    setChecking(true);
    await probe();
    setChecking(false);
  };

  if (showOffline) {
    const since = conn.downSince ? hhmm(conn.downSince) : null;
    // 对客屏 / 电子菜单：角落轻量提示，不盖住版面、不接点击
    if (compact) {
      return (
        <div
          role="status"
          data-testid="network-banner"
          data-state="offline"
          className="pointer-events-none fixed right-3 bottom-3 z-[80] flex items-center gap-2 rounded-full bg-ink/85 px-3.5 py-2 text-[13px] font-semibold text-paper shadow-pop print:hidden"
        >
          <WifiOff className="size-4" />
          网络同步中…
        </div>
      );
    }
    if (collapsedOffline) {
      return (
        <div
          role="status"
          data-testid="network-banner"
          data-state="offline"
          className="fixed right-3 bottom-3 z-[80] flex items-center gap-2 rounded-full bg-clay px-3.5 py-1.5 text-[12.5px] font-bold text-paper shadow-pop print:hidden"
        >
          <WifiOff className="size-3.5 shrink-0" />
          <span>{since ? `离线（数据截至 ${since}）` : '离线重连中'}</span>
          <button type="button" onClick={() => setCollapsedOffline(false)} className="underline underline-offset-2 opacity-90 hover:opacity-100">
            展开
          </button>
        </div>
      );
    }
    return (
      <div
        role="alert"
        data-testid="network-banner"
        data-state="offline"
        className="fixed top-2 left-1/2 z-[80] w-max max-w-[min(94vw,760px)] -translate-x-1/2 animate-notice-in rounded-lg bg-clay px-4 py-2.5 text-paper shadow-pop print:hidden"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <WifiOff className="size-4 shrink-0" />
          <span className="text-[14px] font-bold">持续连不上服务器，正在重新连接…</span>
          <button
            type="button"
            onClick={() => void retry()}
            disabled={checking}
            data-testid="network-retry"
            className="tap relative flex h-7 items-center gap-1 rounded-full bg-paper/15 px-3 text-[12.5px] font-bold hover:bg-paper/25 disabled:opacity-60"
          >
            <RefreshCw className={cn('size-3.5', checking && 'animate-spin')} />
            立即重试
          </button>
          <button type="button" onClick={openNetwork} data-testid="network-open" className="text-[12.5px] font-semibold underline underline-offset-2 opacity-90 hover:opacity-100">
            网络与同步
          </button>
          <button type="button" onClick={() => setCollapsedOffline(true)} data-testid="network-collapse" className="text-[12.5px] font-semibold opacity-80 hover:opacity-100">
            收起
          </button>
        </div>
        <p className="mt-1 text-[12.5px] opacity-90">{since ? `页面上的数据截至 ${since}。` : ''}现在提交不会发出去，填的内容还在；恢复以后页面会自己刷新。</p>
      </div>
    );
  }

  if (recovered) {
    return (
      <div
        role="status"
        data-testid="network-banner"
        data-state="recovered"
        className={cn(
          'fixed z-[80] flex w-max max-w-[94vw] animate-notice-in items-center gap-2 rounded-full bg-pine px-4 py-2 text-[13.5px] font-bold text-paper shadow-pop print:hidden',
          compact ? 'right-3 bottom-3' : 'top-2 left-1/2 -translate-x-1/2',
        )}
      >
        <CircleCheck className="size-4" />
        网络已恢复，正在同步
      </div>
    );
  }

  if (conn.updated && !snoozedUpdate && !compact) {
    return (
      <div
        role="status"
        data-testid="network-banner"
        data-state="updated"
        className="fixed top-2 left-1/2 z-[80] flex w-max max-w-[min(94vw,760px)] -translate-x-1/2 animate-notice-in flex-wrap items-center gap-x-3 gap-y-1.5 rounded-lg bg-ink px-4 py-2.5 text-paper shadow-pop print:hidden"
      >
        <Sparkles className="size-4 shrink-0 text-yuzu" />
        <span className="text-[13.5px] font-bold">系统已更新{conn.server ? `到 ${conn.server.version}` : ''}，页面空闲时会自动换成新版；也可以现在点「刷新」（没提交的内容先提交）</span>
        <button
          type="button"
          onClick={() => window.location.reload()}
          data-testid="network-reload"
          className="tap relative flex h-7 items-center rounded-full bg-yuzu px-3 text-[12.5px] font-bold text-on-bright hover:bg-yuzu-hover"
        >
          刷新
        </button>
        <button type="button" onClick={() => setSnoozedUpdate(true)} className="tap relative h-7 rounded-full bg-transparent px-2 text-[12.5px] font-semibold text-paper/75 hover:text-paper">
          稍后
        </button>
      </div>
    );
  }
  return null;
}
