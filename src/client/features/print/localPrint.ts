// 本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：这台电脑接的标签机用多大的标签纸、资产标签按哪种排版。
// 「打印方式」是「本机打印」（默认）时各台电脑用浏览器打到自己接的打印机（店主 2026-11-10），所以记在这台电脑的浏览器里（localStorage），
// 不进数据库；存不了就只在这次打开时有效。同一台电脑上别的页面（打印页是新开的小窗）改了，这里跟着变。
// 没设标签纸的电脑照旧：杯贴按 80mm 小票的宽度连着排（8.2.30 的做法），资产标签 A4 一页三列。

import { useSyncExternalStore } from 'react';
import { parseLabelPaper, type LabelPaper } from '@shared/label-paper';
import { MAC_USB_PRINT_DEFAULT_URL, normalizeMacUsbUrl, parseAutoPrintRoomMode, parseMacUsbReceiptMode, type AutoPrintRoomMode, type MacUsbReceiptMode } from '@shared/mac-usb-print';
import { readLocal, writeLocal } from '../../lib/localValue';

const TOUCHILL_KEY = 'yuzu.print.touchill';
const LABEL_PAPER_KEY = 'yuzu.print.labelPaper';
const ASSET_LAYOUT_KEY = 'yuzu.print.assetLabels';
const HIDE_ROOM_PRICE_KEY = 'yuzu.print.hideRoomPrice';
const MAC_USB_RECEIPT_KEY = 'yuzu.print.macUsbReceipt';
const MAC_USB_URL_KEY = 'yuzu.print.macUsbUrl';
const AUTO_PRINT_ROOM_KEY = 'yuzu.print.autoPrintRoom';

export type AssetLabelLayout = 'a4' | 'label';

export interface LocalPrintSettings {
  touchill: boolean;
  /** 这台电脑的标签纸；null = 没设（杯贴按 80mm 小票的宽度连着排） */
  labelPaper: LabelPaper | null;
  /** 资产标签：A4 一页三列，或标签机一张一个（要先设标签纸） */
  assetLayout: AssetLabelLayout;
  /** 康美开房单隐藏参考价（仅印房号、手牌、项目、技师与备注，适合直接挂门夹） */
  hideRoomPrice: boolean;
  /** Mac 端 TM-T83III PyUSB 直连模式：auto（默认，macOS 自动探测本机服务在线即直连）、on（始终直连）、off（关闭） */
  macUsbMode: MacUsbReceiptMode;
  /** Mac 本机 PyUSB 打印服务地址（仅允许本机回环 http://127.0.0.1:17891） */
  macUsbUrl: string;
  /** 康美开房与排队成功后的自动出单策略 */
  autoPrintRoom: AutoPrintRoomMode;
}

function readPaper(): LabelPaper | null {
  const raw = readLocal(LABEL_PAPER_KEY);
  if (!raw) return null;
  try {
    return parseLabelPaper(JSON.parse(raw));
  } catch {
    return null;
  }
}

function readMacUsbUrl(): string {
  const raw = readLocal(MAC_USB_URL_KEY);
  return (raw && normalizeMacUsbUrl(raw)) || MAC_USB_PRINT_DEFAULT_URL;
}

const load = (): LocalPrintSettings => ({
  touchill: readLocal(TOUCHILL_KEY) === '1',
  labelPaper: readPaper(),
  assetLayout: readLocal(ASSET_LAYOUT_KEY) === 'label' ? 'label' : 'a4',
  hideRoomPrice: readLocal(HIDE_ROOM_PRICE_KEY) === '1',
  macUsbMode: parseMacUsbReceiptMode(readLocal(MAC_USB_RECEIPT_KEY)),
  macUsbUrl: readMacUsbUrl(),
  autoPrintRoom: parseAutoPrintRoomMode(readLocal(AUTO_PRINT_ROOM_KEY)),
});

let state: LocalPrintSettings =
  typeof window === 'undefined'
    ? { touchill: false, labelPaper: null, assetLayout: 'a4', hideRoomPrice: false, macUsbMode: 'auto', macUsbUrl: MAC_USB_PRINT_DEFAULT_URL, autoPrintRoom: 'auto' }
    : load();
const listeners = new Set<() => void>();
const emit = () => {
  for (const l of listeners) l();
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};

if (typeof window !== 'undefined') {
  window.addEventListener('storage', (ev) => {
    if (
      ev.key === TOUCHILL_KEY ||
      ev.key === LABEL_PAPER_KEY ||
      ev.key === ASSET_LAYOUT_KEY ||
      ev.key === HIDE_ROOM_PRICE_KEY ||
      ev.key === MAC_USB_RECEIPT_KEY ||
      ev.key === MAC_USB_URL_KEY ||
      ev.key === AUTO_PRINT_ROOM_KEY ||
      ev.key === null
    ) {
      state = load();
      emit();
    }
  });
}

export const localPrintActions = {
  setTouchill(touchill: boolean) {
    writeLocal(TOUCHILL_KEY, touchill ? '1' : null);
    state = { ...state, touchill };
    emit();
  },
  setLabelPaper(paper: LabelPaper | null) {
    const p = paper ? parseLabelPaper(paper) : null;
    writeLocal(LABEL_PAPER_KEY, p ? JSON.stringify(p) : null);
    state = { ...state, labelPaper: p };
    emit();
  },
  setAssetLayout(layout: AssetLabelLayout) {
    writeLocal(ASSET_LAYOUT_KEY, layout === 'label' ? 'label' : null);
    state = { ...state, assetLayout: layout };
    emit();
  },
  setHideRoomPrice(hideRoomPrice: boolean) {
    writeLocal(HIDE_ROOM_PRICE_KEY, hideRoomPrice ? '1' : null);
    state = { ...state, hideRoomPrice };
    emit();
  },
  setMacUsbMode(mode: MacUsbReceiptMode) {
    writeLocal(MAC_USB_RECEIPT_KEY, mode === 'auto' ? null : mode);
    state = { ...state, macUsbMode: mode };
    emit();
  },
  setMacUsbUrl(raw: string): string | null {
    const normalized = normalizeMacUsbUrl(raw);
    if (!normalized) return null;
    writeLocal(MAC_USB_URL_KEY, normalized === MAC_USB_PRINT_DEFAULT_URL ? null : normalized);
    state = { ...state, macUsbUrl: normalized };
    emit();
    return normalized;
  },
  setAutoPrintRoom(mode: AutoPrintRoomMode) {
    writeLocal(AUTO_PRINT_ROOM_KEY, mode === 'auto' ? null : mode);
    state = { ...state, autoPrintRoom: mode };
    emit();
  },
};

export function getLocalPrintSnapshot(): LocalPrintSettings {
  return state;
}

export function useLocalPrint(): LocalPrintSettings {
  return useSyncExternalStore(
    subscribe,
    () => state,
    () => state,
  );
}

/** 打印页在新的小窗里打开（与杯贴、结账单一样，带 ?auto=1 的读到数据就调出打印、打完关窗） */
export function openPrintWindow(path: string) {
  return window.open(path, '_blank', 'popup,width=420,height=760');
}
