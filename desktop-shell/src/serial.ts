// USB 串口读卡器（RC300 串口模式等）：每 3 秒看一次插了哪些串口，读到的字节按 src/shared/card-frames.ts 认成卡号，交给本机设备服务发给页面。
// 设置里填了串口（COM3）就只开那一个；没填时自动开常见 USB 转串口芯片（沁恒 CH34x、芯科 CP210x、FTDI、旗胜 PL2303）的口。
import { SerialPort } from 'serialport';
import { createCardFrameReader, CARD_IDLE_MS, type CardFrameReader } from '@shared/card-frames';
import type { LocalBridgeDevice } from '../../src/server/devices/local-bridge';
import type { ShellConfig } from './config';

const KNOWN_VENDORS = new Set(['1a86', '10c4', '0403', '067b']);
const SCAN_MS = 3000;

interface OpenReader {
  key: string;
  path: string;
  port: SerialPort;
  reader: CardFrameReader;
  idle: NodeJS.Timeout | null;
}

export interface SerialReadersEvents {
  onCard(key: string, cardNo: string): void;
  onStatus(key: string, online: boolean, detail: string): void;
}

export class SerialReaders {
  private readers = new Map<string, OpenReader>();
  private timer: NodeJS.Timeout | null = null;
  private summaryText = '还没找串口';
  private opening = new Set<string>();

  constructor(
    private cfg: ShellConfig,
    private events: SerialReadersEvents,
  ) {}

  start(): void {
    void this.scan();
    this.timer = setInterval(() => void this.scan(), SCAN_MS);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const r of this.readers.values()) this.close(r, '已停止');
    this.readers.clear();
  }

  summary(): string {
    return this.summaryText;
  }

  /** 本机设备服务 hello 里报的设备：至少报一台设置里的读卡器（没插就是离线） */
  devices(): LocalBridgeDevice[] {
    const list: LocalBridgeDevice[] = [...this.readers.values()].map((r) => ({ key: r.key, kind: 'card_reader', status: 'online' }));
    if (list.length === 0) list.push({ key: this.cfg.readerKey, kind: 'card_reader', status: 'offline', code: 'DEVICE_OFFLINE' });
    return list;
  }

  private keyFor(): string {
    const used = new Set([...this.readers.values()].map((r) => r.key));
    if (!used.has(this.cfg.readerKey)) return this.cfg.readerKey;
    for (let i = 2; ; i++) if (!used.has(`${this.cfg.readerKey}-${i}`)) return `${this.cfg.readerKey}-${i}`;
  }

  private async scan(): Promise<void> {
    let ports: Awaited<ReturnType<typeof SerialPort.list>>;
    try {
      ports = await SerialPort.list();
    } catch (e) {
      this.summaryText = `找串口失败：${(e as Error).message}`;
      return;
    }
    const wanted = this.cfg.serialPath
      ? ports.filter((p) => p.path.toLowerCase() === this.cfg.serialPath.toLowerCase())
      : ports.filter((p) => p.vendorId && KNOWN_VENDORS.has(p.vendorId.toLowerCase()));
    for (const p of wanted) if (!this.readers.has(p.path) && !this.opening.has(p.path)) this.open(p.path, `${p.path} ${p.manufacturer ?? ''}`.trim());
    const lines = [...this.readers.values()].map((r) => `${r.key}：${r.path} 已连接（${this.cfg.baud} 8N1）`);
    if (this.cfg.serialPath && wanted.length === 0) lines.push(`设置的串口 ${this.cfg.serialPath} 没找到`);
    this.summaryText = lines.length > 0 ? lines.join('；') : `没插串口读卡器（这台电脑的串口：${ports.map((p) => p.path).join('、') || '没有'}；键盘模式的读卡器不用这里，直接打进页面）`;
  }

  private open(path: string, label: string): void {
    this.opening.add(path);
    const port = new SerialPort({ path, baudRate: this.cfg.baud, dataBits: 8, stopBits: 1, parity: 'none', autoOpen: false });
    port.open((err) => {
      this.opening.delete(path);
      if (err) {
        this.summaryText = `${label} 打不开：${err.message}（被别的程序占着？）`;
        return;
      }
      const r: OpenReader = { key: this.keyFor(), path, port, reader: createCardFrameReader({ format: this.cfg.cardFormat }), idle: null };
      this.readers.set(path, r);
      this.events.onStatus(r.key, true, label);
      port.on('data', (chunk: Buffer) => {
        for (const card of r.reader.feed(chunk, Date.now())) this.events.onCard(r.key, card);
        if (r.idle) clearTimeout(r.idle);
        r.idle = setTimeout(() => {
          for (const card of r.reader.idle(Date.now())) this.events.onCard(r.key, card);
        }, CARD_IDLE_MS + 10);
      });
      port.on('close', () => this.close(r, '串口断开'));
      port.on('error', (e: Error) => this.close(r, `串口出错：${e.message}`));
    });
  }

  private close(r: OpenReader, why: string): void {
    if (!this.readers.has(r.path)) return;
    this.readers.delete(r.path);
    if (r.idle) clearTimeout(r.idle);
    if (r.port.isOpen) r.port.close(() => {});
    this.events.onStatus(r.key, false, why);
  }
}
