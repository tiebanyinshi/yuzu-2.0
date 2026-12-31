// 浏览器 WebUSB 直连小票出单机底层传输、自动重连、屏幕常亮（Wake Lock）与单标签页互斥锁（Web Locks）。

import { useEffect, useState } from 'react';
import {
  EPSON_USB_VID,
  formatUsbHex,
  matchSavedWebUsbDevice,
  pickWebUsbBulkEndpoint,
  splitWebUsbChunks,
  USB_PRINTER_CLASS,
  type BarWebUsbHardwareInfo,
  type SavedUsbIdentity,
  type UsbConfigurationLike,
} from '@shared/kitchen-webusb';
import { uuid } from '../../lib/utils';

export interface BrowserUsbDevice {
  readonly vendorId: number;
  readonly productId: number;
  readonly productName?: string | null;
  readonly manufacturerName?: string | null;
  readonly serialNumber?: string | null;
  readonly opened: boolean;
  readonly configuration?: UsbConfigurationLike | null;
  readonly configurations: readonly UsbConfigurationLike[];
  open(): Promise<void>;
  close(): Promise<void>;
  selectConfiguration(configurationValue: number): Promise<void>;
  claimInterface(interfaceNumber: number): Promise<void>;
  selectAlternateInterface(interfaceNumber: number, alternateSetting: number): Promise<void>;
  transferOut(endpointNumber: number, data: BufferSource): Promise<{ status: 'ok' | 'stall' | 'babble'; bytesWritten: number }>;
}

interface BrowserUsbNavigator {
  getDevices(): Promise<BrowserUsbDevice[]>;
  requestDevice(options: { filters: Array<{ vendorId?: number; productId?: number; classCode?: number }> }): Promise<BrowserUsbDevice>;
  addEventListener(type: 'connect' | 'disconnect', listener: (ev: { device?: BrowserUsbDevice }) => void): void;
  removeEventListener(type: 'connect' | 'disconnect', listener: (ev: { device?: BrowserUsbDevice }) => void): void;
}

export interface OpenWebUsbHandle {
  device: BrowserUsbDevice;
  endpointNumber: number;
  interfaceNumber: number;
  hardware: BarWebUsbHardwareInfo;
  label: string;
}

interface StoredWebUsbPref {
  clientId: string;
  active: boolean;
  usb?: SavedUsbIdentity & { productName?: string | null };
}

const STORAGE_KEY = 'yuzu.bar.webusb.v1';
const PENDING_ACK_KEY = 'yuzu.bar.webusb.pendingAck.v1';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface PendingWebUsbAck {
  clientId: string;
  jobId: number;
  ok: boolean;
  beforeWrite?: boolean;
  errorCode?: 'BRIDGE_OFFLINE' | 'DEVICE_INTERRUPTED';
  errorMessage?: string;
}

const isPendingAck = (x: unknown): x is PendingWebUsbAck => {
  if (typeof x !== 'object' || x === null || Array.isArray(x)) return false;
  const r = x as Record<string, unknown>;
  if (typeof r.clientId !== 'string' || !UUID_RE.test(r.clientId)) return false;
  if (typeof r.jobId !== 'number' || !Number.isInteger(r.jobId) || r.jobId <= 0) return false;
  if (typeof r.ok !== 'boolean') return false;
  if (r.beforeWrite !== undefined && typeof r.beforeWrite !== 'boolean') return false;
  if (r.errorCode !== undefined && r.errorCode !== 'BRIDGE_OFFLINE' && r.errorCode !== 'DEVICE_INTERRUPTED') return false;
  if (r.errorMessage !== undefined && (typeof r.errorMessage !== 'string' || r.errorMessage.length > 300)) return false;
  return true;
};

export function loadPendingWebUsbAck(clientId: string): PendingWebUsbAck | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(PENDING_ACK_KEY);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    return isPendingAck(parsed) && parsed.clientId === clientId ? parsed : null;
  } catch {
    return null;
  }
}

export function savePendingWebUsbAck(ack: PendingWebUsbAck): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PENDING_ACK_KEY, JSON.stringify(ack));
  } catch {
    /* 忽略隐私模式配额限制 */
  }
}

export function clearPendingWebUsbAck(clientId: string, jobId: number): void {
  const cur = loadPendingWebUsbAck(clientId);
  if (!cur || cur.jobId !== jobId) return;
  try {
    window.localStorage.removeItem(PENDING_ACK_KEY);
  } catch {
    /* ignore */
  }
}

function getUsbApi(): BrowserUsbNavigator | null {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') return null;
  if (!window.isSecureContext) return null;
  const nav = navigator as Navigator & { usb?: BrowserUsbNavigator };
  return nav.usb ?? null;
}

export function isWebUsbSupported(): boolean {
  return getUsbApi() !== null;
}

export function loadStoredWebUsbPref(): StoredWebUsbPref {
  if (typeof window === 'undefined') return { clientId: uuid(), active: false };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<StoredWebUsbPref>;
      if (typeof parsed.clientId === 'string' && UUID_RE.test(parsed.clientId)) {
        return {
          clientId: parsed.clientId,
          active: Boolean(parsed.active),
          ...(parsed.usb && typeof parsed.usb.vendorId === 'number' && typeof parsed.usb.productId === 'number' ? { usb: parsed.usb } : {}),
        };
      }
    }
  } catch {
    /* localStorage 不可用时降级为内存会话标识 */
  }
  const fresh: StoredWebUsbPref = { clientId: uuid(), active: false };
  saveStoredWebUsbPref(fresh);
  return fresh;
}

export function saveStoredWebUsbPref(pref: StoredWebUsbPref): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(pref));
  } catch {
    /* 忽略隐私模式配额限制 */
  }
}

function describeUsbHardware(device: BrowserUsbDevice): { hardware: BarWebUsbHardwareInfo; label: string } {
  const vid = formatUsbHex(device.vendorId, 4);
  const pid = formatUsbHex(device.productId, 4);
  const product = [device.manufacturerName?.trim(), device.productName?.trim()].filter(Boolean).join(' ').slice(0, 60) || undefined;
  const serial = device.serialNumber?.trim().slice(0, 64) || undefined;
  const label = `${product || `USB 小票机 (${vid}:${pid})`}${serial ? ` · 序列号 ${serial}` : ''}`;
  return {
    hardware: { vid, pid, ...(product ? { product } : {}), ...(serial ? { serial } : {}) },
    label,
  };
}

export async function openWebUsbDevice(device: BrowserUsbDevice): Promise<OpenWebUsbHandle> {
  if (!device.opened) await device.open();
  if (!device.configuration) {
    const firstCfg = device.configurations[0]?.configurationValue ?? 1;
    await device.selectConfiguration(firstCfg);
  }
  const picked = pickWebUsbBulkEndpoint(device.configurations.length ? device.configurations : device.configuration ? [device.configuration] : []);
  if (!picked) {
    throw new Error('这台 USB 设备没有小票打印批量输出通道，请确认选的是出单打印机');
  }
  if (device.configuration?.configurationValue !== picked.configurationValue) {
    await device.selectConfiguration(picked.configurationValue);
  }
  await device.claimInterface(picked.interfaceNumber);
  if (picked.alternateSetting !== 0) {
    await device.selectAlternateInterface(picked.interfaceNumber, picked.alternateSetting);
  }
  const { hardware, label } = describeUsbHardware(device);
  return {
    device,
    endpointNumber: picked.endpointNumber,
    interfaceNumber: picked.interfaceNumber,
    hardware,
    label,
  };
}

export async function requestAndOpenWebUsbPrinter(): Promise<{ handle: OpenWebUsbHandle; identity: SavedUsbIdentity & { productName?: string | null } }> {
  const usb = getUsbApi();
  if (!usb) throw new Error('当前浏览器不支持 WebUSB 直连，请用安卓或电脑版谷歌浏览器（Chrome）通过 https 访问');
  const device = await usb.requestDevice({
    filters: [{ vendorId: EPSON_USB_VID }, { classCode: USB_PRINTER_CLASS }],
  });
  const handle = await openWebUsbDevice(device);
  return {
    handle,
    identity: {
      vendorId: device.vendorId,
      productId: device.productId,
      serialNumber: device.serialNumber ?? null,
      productName: device.productName ?? null,
    },
  };
}

export async function reconnectSavedWebUsbPrinter(saved: SavedUsbIdentity | undefined): Promise<OpenWebUsbHandle | null> {
  const usb = getUsbApi();
  if (!usb || !saved) return null;
  const authorized = await usb.getDevices();
  const matched = matchSavedWebUsbDevice(authorized, saved);
  if (!matched) return null;
  return openWebUsbDevice(matched);
}

export function subscribeWebUsbHotplug(onChange: () => void): () => void {
  const usb = getUsbApi();
  if (!usb) return () => {};
  const handler = () => onChange();
  usb.addEventListener('connect', handler);
  usb.addEventListener('disconnect', handler);
  return () => {
    usb.removeEventListener('connect', handler);
    usb.removeEventListener('disconnect', handler);
  };
}

function base64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

export class WebUsbWriteError extends Error {
  readonly beforeWrite: boolean;
  constructor(message: string, beforeWrite: boolean) {
    super(message);
    this.name = 'WebUsbWriteError';
    this.beforeWrite = beforeWrite;
  }
}

/** 分块写入 ESC/POS 字节流：记录已写入字节数，区分「未下发字节前断线（可安全回退等恢复）」与「写到一半中断」 */
export async function writeWebUsbBase64(handle: OpenWebUsbHandle, payloadBase64: string): Promise<number> {
  if (!handle.device.opened) {
    throw new WebUsbWriteError('USB 出单机连接已关闭', true);
  }
  const bytes = base64ToBytes(payloadBase64);
  const chunks = splitWebUsbChunks(bytes);
  let totalWritten = 0;
  for (const chunk of chunks) {
    try {
      const copy = new Uint8Array(chunk.byteLength);
      copy.set(chunk);
      const res = await handle.device.transferOut(handle.endpointNumber, copy);
      if (res.status !== 'ok') {
        throw new WebUsbWriteError(`USB 传输状态异常（${res.status}）`, totalWritten === 0);
      }
      totalWritten += res.bytesWritten || chunk.byteLength;
    } catch (err) {
      if (err instanceof WebUsbWriteError) throw err;
      const msg = err instanceof Error ? err.message : 'USB 写入失败';
      throw new WebUsbWriteError(msg, totalWritten === 0);
    }
  }
  return totalWritten;
}

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
  addEventListener(type: 'release', listener: () => void): void;
}

/** 开启自动接单期间保持商米屏幕常亮防休眠；切回前台时自动重新申请 */
export function useScreenWakeLock(enabled: boolean): boolean {
  const [awake, setAwake] = useState(false);
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined' || typeof document === 'undefined') {
      setAwake(false);
      return;
    }
    const nav = navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<WakeLockSentinelLike> } };
    if (!nav.wakeLock) return;
    let cancelled = false;
    let sentinel: WakeLockSentinelLike | null = null;

    const acquire = async () => {
      if (cancelled || document.visibilityState !== 'visible' || (sentinel && !sentinel.released)) return;
      try {
        const next = await nav.wakeLock!.request('screen');
        if (cancelled) {
          await next.release().catch(() => undefined);
          return;
        }
        sentinel = next;
        setAwake(true);
        next.addEventListener('release', () => {
          if (!cancelled) setAwake(false);
        });
      } catch {
        if (!cancelled) setAwake(false);
      }
    };

    void acquire();
    const onVis = () => {
      if (document.visibilityState === 'visible') void acquire();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      cancelled = true;
      document.removeEventListener('visibilitychange', onVis);
      void sentinel?.release().catch(() => undefined);
      setAwake(false);
    };
  }, [enabled]);
  return awake;
}

/** 同一台商米浏览器开了多个吧台标签页时，通过 Web Locks 选出唯一主标签页独占 USB 接口与轮询，防止双页抢接口 */
export function useTabUsbLeader(enabled: boolean): boolean {
  const [leader, setLeader] = useState(true);
  useEffect(() => {
    if (!enabled || typeof navigator === 'undefined') {
      setLeader(true);
      return;
    }
    const locks = (navigator as Navigator & { locks?: LockManager }).locks;
    if (!locks) {
      setLeader(true);
      return;
    }
    let cancelled = false;
    let releaseHold: (() => void) | null = null;
    setLeader(false);

    // 阻塞等待锁：若前一个主标签页关闭，排队的标签页自动接管成为新主标签页
    void locks
      .request('yuzu.bar.webusb.leader', () => {
        if (cancelled) return Promise.resolve();
        setLeader(true);
        return new Promise<void>((resolve) => {
          releaseHold = resolve;
        });
      })
      .catch(() => {
        if (!cancelled) setLeader(true);
      });

    return () => {
      cancelled = true;
      releaseHold?.();
    };
  }, [enabled]);
  return leader;
}
