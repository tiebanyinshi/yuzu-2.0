// 本机名称（防并发 BK12）：「正在操作」标签上写是哪一台（例如 收银台1）。记在这台机器的浏览器里，在「网络与同步」里起；
// 没起的用「本机终端」里登记的终端编号（features/devices/terminal.ts），都没有就不写。
import { useSyncExternalStore } from 'react';
import { MAX_DEVICE_NAME } from '@shared/desk-presence';
import { readLocal, writeLocal } from './localValue';

const KEY = 'yuzu.device.name';
const listeners = new Set<() => void>();
const read = (): string => (readLocal(KEY) ?? '').trim().slice(0, MAX_DEVICE_NAME);
const subscribe = (fn: () => void) => {
  listeners.add(fn);
  window.addEventListener('storage', fn);
  return () => {
    listeners.delete(fn);
    window.removeEventListener('storage', fn);
  };
};

export const useDeviceName = () => useSyncExternalStore(subscribe, read);

/** 存不进本机（隐私模式、存满了）返回 false */
export function saveDeviceName(name: string): boolean {
  const v = name.trim().slice(0, MAX_DEVICE_NAME);
  const saved = writeLocal(KEY, v || null);
  listeners.forEach((fn) => fn());
  return saved;
}
