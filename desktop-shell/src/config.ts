// 这台电脑上的外壳设置（记在 %APPDATA%/柚子门店/config.json，不进页面、不上传）。门店系统地址与实例在第一次打开时核对。
import { app } from 'electron';
import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import type { CardFormat } from '@shared/card-frames';

declare const DEFAULT_SERVER: string;

export interface ShellConfig {
  /** 门店系统的源（https://门店域名）；空 = 还没设 */
  server: string;
  /** 核对时看到的实例（prod、test…）；之后每次打开都要对得上 */
  instance: string;
  /** 报给页面的终端名 */
  terminal: string;
  /** 读卡器设备键（与后台「设备」登记的一致） */
  readerKey: string;
  /** 读卡器的串口（COM3 之类）；空 = 自动找常见 USB 转串口芯片 */
  serialPath: string;
  baud: number;
  cardFormat: CardFormat;
  bridgePort: number;
  /** 打印中继：「端口=打印机名;端口=打印机名」；空 = 不开 */
  relayMap: string;
  /** 打印中继只收这些服务器 IP（逗号隔开）；空 = 都收 */
  relayAllow: string;
  autostart: boolean;
  autoUpdate: boolean;
  fullscreen: boolean;
}

function defaultTerminal(): string {
  const name = `PC-${hostname()}`.replace(/[^A-Za-z0-9_-]/g, '').toUpperCase();
  return (name.length > 3 ? name : 'PC').slice(0, 32);
}

export function defaults(): ShellConfig {
  return {
    server: '',
    instance: '',
    terminal: defaultTerminal(),
    readerKey: 'rc300',
    serialPath: '',
    baud: 9600,
    cardFormat: 'auto',
    bridgePort: 17890,
    relayMap: '',
    relayAllow: '',
    autostart: true,
    autoUpdate: true,
    fullscreen: false,
  };
}

const file = () => join(app.getPath('userData'), 'config.json');

const isPort = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v > 0 && v <= 65535;

/** 读设置：坏掉、缺的字段用默认值 */
export function loadConfig(): ShellConfig {
  const base = defaults();
  let raw: Record<string, unknown> = {};
  try {
    if (existsSync(file())) raw = JSON.parse(readFileSync(file(), 'utf8')) as Record<string, unknown>;
  } catch {
    raw = {};
  }
  const str = (k: keyof ShellConfig, fallback: string) => (typeof raw[k] === 'string' ? (raw[k] as string) : fallback);
  const bool = (k: keyof ShellConfig, fallback: boolean) => (typeof raw[k] === 'boolean' ? (raw[k] as boolean) : fallback);
  const fmt = raw.cardFormat === 'text' || raw.cardFormat === 'hex' ? raw.cardFormat : 'auto';
  return {
    server: str('server', typeof DEFAULT_SERVER === 'string' ? DEFAULT_SERVER : ''),
    instance: str('instance', ''),
    terminal: str('terminal', base.terminal).slice(0, 32) || base.terminal,
    readerKey: str('readerKey', base.readerKey).replace(/[^A-Za-z0-9_-]/g, '') || base.readerKey,
    serialPath: str('serialPath', ''),
    baud: typeof raw.baud === 'number' && raw.baud > 0 && raw.baud <= 4_000_000 ? raw.baud : base.baud,
    cardFormat: fmt,
    bridgePort: isPort(raw.bridgePort) ? raw.bridgePort : base.bridgePort,
    relayMap: str('relayMap', ''),
    relayAllow: str('relayAllow', ''),
    autostart: bool('autostart', base.autostart),
    autoUpdate: bool('autoUpdate', base.autoUpdate),
    fullscreen: bool('fullscreen', base.fullscreen),
  };
}

/** 写设置（先写临时文件再改名，断电不留半个文件） */
export function saveConfig(next: ShellConfig): void {
  const tmp = `${file()}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  renameSync(tmp, file());
}

/** 「9101=EPSON TM-T83III Receipt;9102=Deli GE231」写法对不对（与 usb-print-relay.ps1 的 -Map 一致）；对返回 null，不对返回原因 */
export function relayMapError(map: string): string | null {
  if (!map.trim()) return null;
  for (const pair of map.split(';')) {
    if (!pair.trim()) continue;
    const i = pair.indexOf('=');
    const port = Number(pair.slice(0, i).trim());
    if (i < 1 || !isPort(port) || !pair.slice(i + 1).trim()) return `这一段不对：${pair}（写法是「端口=打印机名」，几台用分号隔开）`;
  }
  return null;
}
