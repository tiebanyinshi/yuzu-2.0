// 康美开房与排队成功后的静默自动出单调度：
// · auto（默认）：检测到 Mac 本机 USB 小票服务（127.0.0.1:17891）在线时，在同源屏外隐藏 <iframe> 中加载打印页（?auto=1&silent=1），
//   直接走 PrintFrame + domToMonoBitmap + PyUSB 自适应半切，既不被 Chrome 弹窗拦截，也不抢占刷手牌焦点；未连小票机的电脑/iPad 静默跳过。
// · popup：为 Windows 接小票机的电脑保留自动弹打印窗选项。
// · off：关闭自动出单，仅在手工点「打房单」「打印排队凭条」时输出。

import { getLocalPrintSnapshot, openPrintWindow } from './localPrint';
import { isMacDesktopBrowser, probeMacUsbReady } from './macUsbClient';

export interface SilentPrintNotice {
  tone: 'success' | 'error';
  title: string;
  body?: string;
}

interface SilentPrintEventData {
  type: 'yuzu:silent-print';
  id: string;
  ok: boolean;
  printed?: number;
  error?: string;
  reason?: string;
}

const SILENT_TIMEOUT_MS = 15_000;
let seq = 0;
let queue: Promise<void> = Promise.resolve();

function appendParams(path: string, extra: Record<string, string>): string {
  const sep = path.includes('?') ? '&' : '?';
  const qs = new URLSearchParams(extra).toString();
  return `${path}${sep}${qs}`;
}

function runSilentIframe(path: string, label: string, notify?: (msg: SilentPrintNotice) => void): Promise<void> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return Promise.resolve();
  const id = `sp-${Date.now()}-${++seq}`;
  const src = appendParams(path, { auto: '1', silent: '1', silentId: id });
  return new Promise((resolve) => {
    let settled = false;
    const iframe = document.createElement('iframe');
    iframe.setAttribute('aria-hidden', 'true');
    iframe.setAttribute('tabindex', '-1');
    iframe.setAttribute('data-yuzu-silent-print', id);
    iframe.style.position = 'fixed';
    iframe.style.left = '-9999px';
    iframe.style.top = '0';
    iframe.style.width = '420px';
    iframe.style.height = '900px';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.style.border = '0';

    const cleanup = () => {
      if (settled) return;
      settled = true;
      window.removeEventListener('message', onMessage);
      window.clearTimeout(timer);
      iframe.remove();
      resolve();
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      const data = ev.data as Partial<SilentPrintEventData> | null;
      if (!data || data.type !== 'yuzu:silent-print' || data.id !== id) return;
      cleanup();
      if (data.ok) {
        notify?.({ tone: 'success', title: `已自动打印${label}` });
      } else if (data.reason !== 'no_usb') {
        notify?.({ tone: 'error', title: `${label}自动打印失败`, body: data.error || '请点「打房单」重试' });
      }
    };

    const timer = window.setTimeout(() => {
      cleanup();
      notify?.({ tone: 'error', title: `${label}自动打印超时`, body: '请检查本机小票机连接，或手工补打' });
    }, SILENT_TIMEOUT_MS);

    window.addEventListener('message', onMessage);
    iframe.src = src;
    document.body.appendChild(iframe);
  });
}

/** 康美开房或排队成功后触发自动出单（异步执行、串行排队，不阻塞当前业务交互） */
export function triggerRoomAutoPrint(path: string, label: string, notify?: (msg: SilentPrintNotice) => void): void {
  if (typeof window === 'undefined') return;
  const { autoPrintRoom, macUsbMode, macUsbUrl } = getLocalPrintSnapshot();
  if (autoPrintRoom === 'off') return;
  if (autoPrintRoom === 'popup') {
    const win = openPrintWindow(appendParams(path, { auto: '1' }));
    if (!win) {
      notify?.({ tone: 'error', title: `浏览器拦住了${label}弹窗`, body: '请允许本站弹窗，或在「本机打印」切回自动静默出单' });
    }
    return;
  }
  if (macUsbMode === 'off') return;
  if (macUsbMode === 'auto' && !isMacDesktopBrowser()) return;

  queue = queue
    .then(async () => {
      if (macUsbMode === 'auto') {
        const ready = await probeMacUsbReady(macUsbUrl);
        if (!ready) return;
      }
      await runSilentIframe(path, label, notify);
    })
    .catch(() => {
      /* 静默兜底：队列永不断裂 */
    });
}
