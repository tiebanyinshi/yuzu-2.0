// 本机打印设置（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：这台电脑接的标签机用多大的标签纸、资产标签按哪种排版。
// 「打印方式」是「本机打印」（默认）时各台电脑用浏览器打到自己接的打印机（店主 2026-11-10），所以记在这台电脑的浏览器里（localStorage），
// 不进数据库；存不了就只在这次打开时有效。同一台电脑上别的页面（打印页是新开的小窗）改了，这里跟着变。
// 没设标签纸的电脑照旧：杯贴按 80mm 小票的宽度连着排（8.2.30 的做法），资产标签 A4 一页三列。

import { useSyncExternalStore } from 'react';
import { parseLabelPaper, type LabelPaper } from '@shared/label-paper';

const TOUCHILL_KEY = 'yuzu.print.touchill';
const LABEL_PAPER_KEY = 'yuzu.print.labelPaper';
const ASSET_LAYOUT_KEY = 'yuzu.print.assetLabels';
const HIDE_ROOM_PRICE_KEY = 'yuzu.print.hideRoomPrice';

export type AssetLabelLayout = 'a4' | 'label';

export interface LocalPrintSettings {
  touchill: boolean;
  /** 这台电脑的标签纸；null = 没设（杯贴按 80mm 小票的宽度连着排） */
  labelPaper: LabelPaper | null;
  /** 资产标签：A4 一页三列，或标签机一张一个（要先设标签纸） */
  assetLayout: AssetLabelLayout;
  /** 康美开房单隐藏参考价（仅印房号、手牌、项目、技师与备注，适合直接挂门夹） */
  hideRoomPrice: boolean;
}

const read = (key: string) => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    /* 存不了就只在这次打开时有效 */
  }
};

function readPaper(): LabelPaper | null {
  const raw = read(LABEL_PAPER_KEY);
  if (!raw) return null;
  try {
    return parseLabelPaper(JSON.parse(raw));
  } catch {
    return null;
  }
}

const load = (): LocalPrintSettings => ({
  touchill: read(TOUCHILL_KEY) === '1',
  labelPaper: readPaper(),
  assetLayout: read(ASSET_LAYOUT_KEY) === 'label' ? 'label' : 'a4',
  hideRoomPrice: read(HIDE_ROOM_PRICE_KEY) === '1',
});

let state: LocalPrintSettings = typeof window === 'undefined' ? { touchill: false, labelPaper: null, assetLayout: 'a4', hideRoomPrice: false } : load();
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
    if (ev.key === TOUCHILL_KEY || ev.key === LABEL_PAPER_KEY || ev.key === ASSET_LAYOUT_KEY || ev.key === HIDE_ROOM_PRICE_KEY || ev.key === null) {
      state = load();
      emit();
    }
  });
}

export const localPrintActions = {
  setTouchill(touchill: boolean) {
    write(TOUCHILL_KEY, touchill ? '1' : null);
    state = { ...state, touchill };
    emit();
  },
  setLabelPaper(paper: LabelPaper | null) {
    const p = paper ? parseLabelPaper(paper) : null;
    write(LABEL_PAPER_KEY, p ? JSON.stringify(p) : null);
    state = { ...state, labelPaper: p };
    emit();
  },
  setAssetLayout(layout: AssetLabelLayout) {
    write(ASSET_LAYOUT_KEY, layout === 'label' ? 'label' : null);
    state = { ...state, assetLayout: layout };
    emit();
  },
  setHideRoomPrice(hideRoomPrice: boolean) {
    write(HIDE_ROOM_PRICE_KEY, hideRoomPrice ? '1' : null);
    state = { ...state, hideRoomPrice };
    emit();
  },
};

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
