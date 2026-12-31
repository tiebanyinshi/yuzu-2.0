// 水吧 / 果吧谷歌浏览器 WebUSB 直连 USB 小票出单机（店主 2026-12-31 方案一）：
// 商米 D3 等终端暂不便安装柚子门店 App 时，直接用安卓 Chrome 打开吧台页（HTTPS），授权一次 USB 出单机（如爱普生 TM-T83III-511）
// 并勾选本机负责的吧台档口（如「水吧-咖啡」「水吧-奶茶」）及可选「包房/平板水吧果吧总单」，浏览器在前台自动轮询拉单并直写 USB 批量端点。

import type { DeviceErrorCode, DeviceJobKind, DeviceStatus } from './devices';

/** 爱普生（Seiko Epson）USB Vendor ID */
export const EPSON_USB_VID = 0x04b8;
/** 标准 USB 打印机接口类（Printer Class 0x07；部分爱普生固件用厂商自定义类 0xFF，故请求设备时两者并列过滤） */
export const USB_PRINTER_CLASS = 0x07;
/** 单次 WebUSB bulk OUT 写入分块大小（4 KiB，防止安卓 USB 主机缓冲溢出） */
export const WEBUSB_CHUNK_BYTES = 4096;
/** 浏览器前台轮询拉单与上报心跳间隔（毫秒） */
export const WEBUSB_POLL_INTERVAL_MS = 2_000;

export interface BarWebUsbHardwareInfo {
  vid?: string;
  pid?: string;
  product?: string;
  serial?: string;
}

export interface BarWebUsbStationOption {
  id: number;
  name: string;
  outlet: 'water' | 'fruit';
  boundDeviceId: number | null;
  boundDeviceName: string | null;
  mine: boolean;
}

export interface BarWebUsbStatus {
  device: {
    id: number;
    code: string;
    name: string;
    enabled: boolean;
    version: number;
    status: DeviceStatus;
    statusCode: DeviceErrorCode | null;
    queuedCount: number;
    hardware?: BarWebUsbHardwareInfo;
  } | null;
  stations: BarWebUsbStationOption[];
  barMaster: {
    boundDeviceId: number | null;
    boundDeviceName: string | null;
    mine: boolean;
  };
}

export interface BarWebUsbJobPayload {
  jobId: number;
  kind: DeviceJobKind;
  label: string | null;
  payloadBase64: string;
}

export interface BarWebUsbPollResponse {
  registered: boolean;
  deviceId: number | null;
  job: BarWebUsbJobPayload | null;
  remaining: number;
}

/** 轻量 USB 描述符结构（与 W3C WebUSB API 对齐，便于在无硬件环境下做纯函数单测） */
export interface UsbEndpointLike {
  endpointNumber: number;
  direction: 'in' | 'out';
  type: 'bulk' | 'interrupt' | 'isochronous';
  packetSize?: number;
}

export interface UsbAlternateLike {
  alternateSetting: number;
  interfaceClass: number;
  endpoints: readonly UsbEndpointLike[];
}

export interface UsbInterfaceLike {
  interfaceNumber: number;
  alternates: readonly UsbAlternateLike[];
}

export interface UsbConfigurationLike {
  configurationValue: number;
  interfaces: readonly UsbInterfaceLike[];
}

export interface PickedUsbEndpoint {
  configurationValue: number;
  interfaceNumber: number;
  alternateSetting: number;
  endpointNumber: number;
  packetSize: number;
}

export interface SavedUsbIdentity {
  vendorId: number;
  productId: number;
  serialNumber?: string | null;
}

export interface UsbDeviceIdentityLike {
  vendorId: number;
  productId: number;
  serialNumber?: string | null;
  productName?: string | null;
  manufacturerName?: string | null;
}

export function formatUsbHex(value: number, digits = 4): string {
  return `0x${Math.max(0, Math.trunc(value)).toString(16).toUpperCase().padStart(digits, '0')}`;
}

/**
 * 从 USB 配置描述符中挑选带 BULK OUT 端点的打印接口：
 * 优先选标准 USB Printer Class（0x07），若固件声明为厂商自定义接口（如爱普生 0xFF）则回退首个带 BULK OUT 的接口。
 */
export function pickWebUsbBulkEndpoint(configurations: readonly UsbConfigurationLike[]): PickedUsbEndpoint | null {
  let fallback: PickedUsbEndpoint | null = null;
  for (const cfg of configurations) {
    for (const intf of cfg.interfaces) {
      for (const alt of intf.alternates) {
        const outEp = alt.endpoints.find((ep) => ep.direction === 'out' && ep.type === 'bulk');
        if (!outEp) continue;
        const candidate: PickedUsbEndpoint = {
          configurationValue: cfg.configurationValue,
          interfaceNumber: intf.interfaceNumber,
          alternateSetting: alt.alternateSetting,
          endpointNumber: outEp.endpointNumber,
          packetSize: outEp.packetSize && outEp.packetSize > 0 ? outEp.packetSize : 64,
        };
        if (alt.interfaceClass === USB_PRINTER_CLASS) return candidate;
        if (!fallback) fallback = candidate;
      }
    }
  }
  return fallback;
}

/**
 * 页面刷新或重新插拔后，从 `navigator.usb.getDevices()` 已授权列表中找回本机之前绑定的那台出单机：
 * · 有序列号时严格按 VID + PID + 序列号匹配（同一台机器插多台同型号爱普生也不会串）；
 * · 设备未报告序列号时，仅在同 VID + PID 已授权设备唯一时自动认领。
 */
export function matchSavedWebUsbDevice<T extends UsbDeviceIdentityLike>(devices: readonly T[], saved: SavedUsbIdentity | null | undefined): T | null {
  if (!saved || devices.length === 0) return null;
  const serial = (saved.serialNumber ?? '').trim();
  if (serial) {
    const exact = devices.find((d) => d.vendorId === saved.vendorId && d.productId === saved.productId && (d.serialNumber ?? '').trim() === serial);
    return exact ?? null;
  }
  const sameModel = devices.filter((d) => d.vendorId === saved.vendorId && d.productId === saved.productId);
  return sameModel.length === 1 ? sameModel[0]! : null;
}

/** 将待发送的 ESC/POS 字节流切分为固定上限的小块逐块写入 WebUSB 端点 */
export function splitWebUsbChunks(bytes: Uint8Array, chunkBytes = WEBUSB_CHUNK_BYTES): Uint8Array[] {
  const step = Math.max(64, Math.trunc(chunkBytes));
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += step) {
    chunks.push(bytes.subarray(offset, Math.min(bytes.length, offset + step)));
  }
  return chunks;
}

/** 按勾选的档口与送房总单自动生成直观的设备名称（上限 40 字） */
export function defaultWebUsbPrinterName(stationNames: readonly string[], barMaster: boolean): string {
  const cleaned = stationNames.map((s) => s.trim()).filter(Boolean);
  if (cleaned.length === 1) return `${cleaned[0]} USB 出单机`.slice(0, 40);
  if (cleaned.length > 1) return `${cleaned.slice(0, 2).join('+')} USB 出单机`.slice(0, 40);
  if (barMaster) return '水吧果吧总单 USB 出单机';
  return '水吧 USB 出单机';
}
