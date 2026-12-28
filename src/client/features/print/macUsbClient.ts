// Mac USB 直连打印客户端：与本机 127.0.0.1:17891 的 mac-usb-receipt-printer.py 通信。
// 只接受规范化后的本机回环地址，不向外部发请求。

import { isMacDesktopUserAgent, isSafariUserAgent, MAC_USB_PRINT_DEFAULT_URL, normalizeMacUsbUrl, type MacUsbHealthResponse, type MacUsbRasterSlip } from '@shared/mac-usb-print';

const PROBE_CACHE_TTL_MS = 8_000;
const probeCache = new Map<string, { at: number; res: MacUsbHealthResponse | null }>();

export function isMacDesktopBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return isMacDesktopUserAgent(navigator.userAgent ?? '', navigator.maxTouchPoints ?? 0);
}

export function isSafariBrowser(): boolean {
  if (typeof navigator === 'undefined') return false;
  return isSafariUserAgent(navigator.userAgent ?? '');
}

function resolveEndpoint(rawUrl: string): string {
  const normalized = normalizeMacUsbUrl(rawUrl) ?? MAC_USB_PRINT_DEFAULT_URL;
  return normalized;
}

async function fetchJson<T>(url: string, init: RequestInit, timeoutMs: number): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...init, signal: controller.signal, cache: 'no-store' });
    const data = (await res.json().catch(() => null)) as (T & { ok?: boolean; error?: string }) | null;
    if (!res.ok || !data || data.ok === false) {
      throw new Error(data?.error || `本机打印服务返回异常（HTTP ${res.status}）`);
    }
    return data;
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('连接本机 Mac USB 打印服务超时，请确认 mac-usb-receipt-printer.py 正在运行');
    }
    if (err instanceof TypeError) {
      throw new Error('连不上本机 Mac USB 打印服务（请先在终端启动 mac-usb-receipt-printer.py）');
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function checkMacUsbPrinter(rawUrl: string): Promise<MacUsbHealthResponse> {
  const base = resolveEndpoint(rawUrl);
  const res = await fetchJson<MacUsbHealthResponse>(`${base}/health`, { method: 'GET' }, 3_000);
  probeCache.set(base, { at: Date.now(), res: res.ok && res.connected ? res : null });
  return res;
}

/**
 * 静默快速探测本机 PyUSB 打印服务是否在线且已连上打印机（默认超时 450ms，缓存 8 秒，失败返回 null 不抛错）。
 * 用于 Mac 浏览器「自动检测」模式：跑着服务就直接走 USB 自适应切纸，免去进「本机打印」手工勾选。
 */
export async function probeMacUsbReady(rawUrl: string, opts: { force?: boolean; timeoutMs?: number } = {}): Promise<MacUsbHealthResponse | null> {
  const base = resolveEndpoint(rawUrl);
  const cached = probeCache.get(base);
  if (!opts.force && cached && Date.now() - cached.at < PROBE_CACHE_TTL_MS) return cached.res;
  try {
    const res = await fetchJson<MacUsbHealthResponse>(`${base}/health`, { method: 'GET' }, opts.timeoutMs ?? 450);
    const ready = res.ok && res.connected ? res : null;
    probeCache.set(base, { at: Date.now(), res: ready });
    return ready;
  } catch {
    probeCache.set(base, { at: Date.now(), res: null });
    return null;
  }
}

export async function printSlipsToMacUsb(rawUrl: string, slips: readonly MacUsbRasterSlip[], opts: { bottomFeedDots?: number } = {}): Promise<{ printed: number }> {
  const base = resolveEndpoint(rawUrl);
  return fetchJson<{ printed: number }>(
    `${base}/print/raster`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slips,
        cut: true,
        ...(opts.bottomFeedDots !== undefined ? { bottomFeedDots: opts.bottomFeedDots } : {}),
      }),
    },
    25_000,
  );
}

export async function printTestToMacUsb(rawUrl: string, kind: 'short' | 'long'): Promise<{ width: number; height: number; bytesWritten: number }> {
  const base = resolveEndpoint(rawUrl);
  return fetchJson<{ width: number; height: number; bytesWritten: number }>(
    `${base}/print/test`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind }),
    },
    25_000,
  );
}
