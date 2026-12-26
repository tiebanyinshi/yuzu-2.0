// 本机设备服务（「桥」）的正式实现（店主 2026-12-20，docs/STORE_APPS.md 第 4 节）：Windows 外壳（desktop-shell）里跑，
// 把串口读卡器读到的卡号按设备协议 v1（docs/HARDWARE.md 第 3 节、src/shared/devices.ts 的 parseBridgeMessage）发给门店页面。
// 安卓外壳的 BridgeServer.java 与这里一一对应；报文与模拟桥（mock-bridge.ts）同一套，帧的编解码共用。
//
// 与模拟桥不同的是它会装在门店电脑上一直开着，所以：
// · 只听本机回环地址（127.0.0.1），局域网里别的机器连不上；
// · 只接门店系统那个源的页面：Origin 对不上（别的网站）、没有 Origin、Host 不是本机（DNS 重绑定）一律 403，别的网页读不到卡号；
// · 页面发来的帧必须带掩码、单帧不超过 64KB；页面只发 hello 与 ping，ping 回 pong，别的不理。

import http from 'node:http';
import type { Duplex } from 'node:stream';
import { DEVICE_PROTOCOL_VERSION, type DeviceErrorCode, type DeviceStatus } from '@shared/devices';
import { acceptUpgrade, closeBridge, frame, readMessages, type BridgeDevice } from './mock-bridge';

export type LocalBridgeDevice = BridgeDevice;

const MAX_PENDING = 70 * 1024;

export interface LocalBridgeOptions {
  port: number;
  /** 门店系统的源（https://门店域名），只接这个源的页面 */
  origin: string;
  /** 报给页面的终端名（hello.bridge.terminal，1–32 字） */
  terminal: string;
  version: string;
  /** 现在的设备与状态（每次有页面连上时取，放进 hello） */
  devices: () => LocalBridgeDevice[];
  log?: (line: string) => void;
}

export interface LocalBridge {
  port: number;
  clients(): number;
  /** 最近一次拒绝的来源（设置页上看） */
  lastRejected(): string;
  sendCard(key: string, cardNo: string): void;
  sendStatus(key: string, status: DeviceStatus, code?: DeviceErrorCode): void;
  sendError(key: string | undefined, code: DeviceErrorCode, message: string): void;
  close(): Promise<void>;
}

/** 去掉路径与默认端口、转小写：https://A.b:443/x → https://a.b；不是 http(s) 的返回 null */
export function normalizeOrigin(raw: string): string | null {
  let s = raw.trim();
  if (!s) return null;
  if (!s.includes('://')) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u.origin.toLowerCase();
  } catch {
    return null;
  }
}

/** Host 只认本机 */
export function isLocalHost(host: string | undefined, port: number): boolean {
  if (!host) return false;
  const h = host.toLowerCase();
  return h === `127.0.0.1:${port}` || h === `localhost:${port}`;
}

export async function startLocalBridge(opts: LocalBridgeOptions): Promise<LocalBridge> {
  const allowed = normalizeOrigin(opts.origin);
  if (!allowed) throw new Error(`门店系统地址不对：${opts.origin}`);
  const terminal = opts.terminal.slice(0, 32) || 'PC';
  const log = opts.log ?? (() => {});
  const sockets = new Set<Duplex>();
  let rejected = '';
  let port = opts.port;

  const sendTo = (socket: Duplex, text: string) => {
    if (!socket.destroyed) socket.write(frame(0x1, Buffer.from(text)));
  };
  const broadcast = (message: Record<string, unknown>) => {
    const text = JSON.stringify(message);
    for (const s of sockets) sendTo(s, text);
  };
  const hello = () => ({ v: DEVICE_PROTOCOL_VERSION, type: 'hello', bridge: { terminal, version: opts.version }, devices: opts.devices().map((d) => ({ ...d })) });
  const refuse = (socket: Duplex, status: string, why: string) => {
    socket.end(`HTTP/1.1 ${status}\r\nContent-Type: text/plain; charset=utf-8\r\nConnection: close\r\n\r\n${why}`);
  };

  const server = http.createServer((_req, res) => {
    res.writeHead(426, { 'content-type': 'text/plain; charset=utf-8' });
    res.end('设备服务只接 WebSocket');
  });
  server.on('upgrade', (req, socket, head: Buffer) => {
    socket.on('error', () => sockets.delete(socket));
    const origin = req.headers.origin;
    if (!origin || normalizeOrigin(origin) !== allowed || !isLocalHost(req.headers.host, port)) {
      rejected = `拒绝了来源 ${origin ?? '（没有 Origin）'} 的连接`;
      log(rejected);
      refuse(socket, '403 Forbidden', '只接门店系统的页面');
      return;
    }
    if (!acceptUpgrade(req, socket, sockets)) {
      refuse(socket, '426 Upgrade Required', '设备服务只接 WebSocket');
      return;
    }
    // 升级请求后面紧跟着到的字节（head）是页面的第一帧，不能丢
    let pending: Buffer = Buffer.alloc(0);
    const onData = (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (pending.length > MAX_PENDING) {
        socket.destroy();
        sockets.delete(socket);
        return;
      }
      const onText = (text: string) => {
        try {
          const data = JSON.parse(text) as { type?: unknown };
          if (data.type === 'ping') sendTo(socket, JSON.stringify({ v: DEVICE_PROTOCOL_VERSION, type: 'pong' }));
        } catch {
          // 不认识的报文不理
        }
      };
      pending = readMessages(socket, sockets, pending, onText, true);
    };
    socket.on('data', onData);
    socket.on('close', () => sockets.delete(socket));
    sendTo(socket, JSON.stringify(hello()));
    if (head.length > 0) onData(head);
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  port = (server.address() as { port: number }).port;
  const now = () => new Date().toISOString();

  return {
    port,
    clients: () => sockets.size,
    lastRejected: () => rejected,
    sendCard: (key, cardNo) => broadcast({ v: 1, type: 'card', key, cardNo, at: now() }),
    sendStatus: (key, status, code) => broadcast({ v: 1, type: 'status', key, status, ...(code ? { code } : {}) }),
    sendError: (key, code, message) => broadcast({ v: 1, type: 'error', ...(key ? { key } : {}), code, message: message.slice(0, 200), at: now() }),
    close: () => closeBridge(server, sockets),
  };
}
