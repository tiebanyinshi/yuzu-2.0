// USB 打印中继（店主 2026-12-10，docs/HARDWARE.md 第 11 节）：把 USB 线接在电脑上的小票机、标签机变成局域网里的「网口打印机」。
//
// 服务器直连（「打印方式」选「服务器直连」）时，柚子按设备登记的 IP 与端口建 TCP 连接发 ESC/POS / TSPL（netprint.ts）。
// 得力 GE231 这类只有 USB 口的打印机连不上，就在它接着的那台电脑上开中继：中继在一个端口上收柚子发来的内容，
// 原样（RAW）交给这台电脑的打印队列。Windows 上用 public/tools/usb-print-relay.ps1（不用装程序，逻辑与这里一一对应）；
// macOS、Linux 用这里（`node dist/server/cli.js device-usb-relay`，经 CUPS 的 lp 或直接写 /dev/usb/lp0）。
//
// 对柚子来说中继就像一台网口打印机（netprint.ts 的约定原样适用）：
// · 一个连接一张：柚子发完半关闭，中继交给打印队列成功后正常关连接（= 打印机收完）；交不出去就复位连接，柚子记「发送中断」、不自动重发。
//   没等到柚子半关闭就断了的（发到一半）不打，免得打出半张。
// · 心跳：柚子只发实时状态查询（DLE EOT n、TSPL 的 ESC ! ?）的连接不当打印内容，中继按这台电脑看到的打印机状态马上回状态字节；
//   看不到状态的按正常回。打印内容里夹着的同样字节原样转发，不剥。
// · 「完成」的意思是交给了这台电脑的打印队列：USB 线松了、打印机没开，单子留在电脑的队列里，接好后接着打。

import net from 'node:net';
import { spawn } from 'node:child_process';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/** 这台电脑看到的打印机状态 */
export const RELAY_PRINTER_STATES = ['ready', 'offline', 'paper_out', 'cover_open'] as const;
export type RelayPrinterState = (typeof RELAY_PRINTER_STATES)[number];

/** 一条状态查询：DLE EOT 1–4（ESC/POS）或 ESC ! ?（TSPL） */
export type StatusQuery = { kind: 'escpos'; n: 1 | 2 | 3 | 4 } | { kind: 'tspl' };

/**
 * 整段内容是不是只有状态查询（心跳）。是的话返回查询列表（末尾不完整的一条先不算，等后面的字节），不是返回 null。
 * 空内容返回空列表。
 */
export function statusQueriesOf(buf: Buffer): { queries: StatusQuery[]; partial: boolean } | null {
  const queries: StatusQuery[] = [];
  let i = 0;
  while (i < buf.length) {
    const b = buf[i]!;
    if (b !== 0x10 && b !== 0x1b) return null;
    if (i + 2 >= buf.length) {
      // 末尾一条还没收全：前面认得的部分要对得上
      const rest = buf.subarray(i);
      const ok = b === 0x10 ? rest.length < 2 || rest[1] === 0x04 : rest.length < 2 || rest[1] === 0x21;
      return ok ? { queries, partial: true } : null;
    }
    const c = buf[i + 1]!;
    const n = buf[i + 2]!;
    if (b === 0x10 && c === 0x04 && n >= 1 && n <= 4) queries.push({ kind: 'escpos', n: n as 1 | 2 | 3 | 4 });
    else if (b === 0x1b && c === 0x21 && n === 0x3f) queries.push({ kind: 'tspl' });
    else return null;
    i += 3;
  }
  return { queries, partial: false };
}

/**
 * 一条状态查询的回复字节（与 escpos.ts 的 parseEscPosStatus / parseTsplStatus 对得上，与模拟打印机同一套）：
 * 正常 → 在线；缺纸 → DEVICE_PAPER_OUT；开盖 → DEVICE_COVER_OPEN；电脑报打印机脱机、出错 → DEVICE_FAULT。
 */
export function statusReply(q: StatusQuery, state: RelayPrinterState): number {
  if (q.kind === 'tspl') return state === 'cover_open' ? 0x01 : state === 'paper_out' ? 0x04 : state === 'offline' ? 0x02 : 0x00;
  const trouble = state !== 'ready';
  if (q.n === 1) return trouble ? 0x1e : 0x16;
  if (q.n === 2) return state === 'cover_open' ? 0x16 : state === 'paper_out' ? 0x32 : state === 'offline' ? 0x52 : 0x12;
  if (q.n === 4) return state === 'paper_out' ? 0x72 : 0x12;
  return 0x12;
}

/** 来源地址能不能连：名单为空时都能连；名单里写 IP（IPv4 映射的 IPv6 地址按 IPv4 比） */
export function relayAllows(allow: readonly string[], remote: string | undefined): boolean {
  if (allow.length === 0) return true;
  if (!remote) return false;
  const ip = remote.startsWith('::ffff:') ? remote.slice(7) : remote;
  return allow.includes(ip);
}

export interface UsbRelayOptions {
  host?: string;
  port: number;
  /** 把一张打印内容交给打印队列；抛错 = 没交出去（柚子记「发送中断」） */
  sink: (data: Buffer) => Promise<void>;
  /** 这台电脑看到的打印机状态；不给或出错按正常 */
  status?: () => Promise<RelayPrinterState>;
  /** 只接受这些来源 IP（柚子服务器、做子网路由的 Mac mini）；空 = 都接受 */
  allow?: readonly string[];
  /** 一个连接最长多久（毫秒）：到时还没收完的不打 */
  connectionTimeoutMs?: number;
  log?: (line: string) => void;
}

export interface UsbRelay {
  host: string;
  port: number;
  /** 交给打印队列的张数、没交出去的张数（看日志用） */
  stats: { printed: number; failed: number; probes: number };
  close(): Promise<void>;
}

/** 开一个中继端口。同一个中继一次只交一张（打印队列按到达顺序排） */
export async function startUsbRelay(opts: UsbRelayOptions): Promise<UsbRelay> {
  const host = opts.host ?? '0.0.0.0';
  const allow = opts.allow ?? [];
  const timeoutMs = opts.connectionTimeoutMs ?? 30_000;
  const log = opts.log ?? (() => {});
  const stats = { printed: 0, failed: 0, probes: 0 };
  const sockets = new Set<net.Socket>();
  let chain: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => {});
    return run;
  };
  const readState = async (): Promise<RelayPrinterState> => {
    if (!opts.status) return 'ready';
    try {
      return await opts.status();
    } catch {
      return 'ready';
    }
  };

  // 柚子发完会半关闭、等中继交完再关：要开着半关闭（默认收到对方的 FIN 就马上回 FIN，柚子会当成已经打出）
  const server = net.createServer({ allowHalfOpen: true }, (socket) => {
    const remote = socket.remoteAddress;
    socket.on('error', () => {});
    if (!relayAllows(allow, remote)) {
      log(`拒绝 ${remote ?? '未知来源'}（不在允许的地址里）`);
      socket.resetAndDestroy();
      return;
    }
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
    const chunks: Buffer[] = [];
    let answered = 0;
    let ended = false;
    const timer = setTimeout(() => {
      if (!ended) {
        log(`${remote} 的连接 ${timeoutMs / 1000} 秒还没收完，丢掉不打`);
        socket.resetAndDestroy();
      }
    }, timeoutMs);
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      const q = statusQueriesOf(Buffer.concat(chunks));
      if (!q || q.queries.length <= answered) return;
      const fresh = q.queries.slice(answered);
      answered = q.queries.length;
      void readState().then((state) => {
        if (!socket.destroyed) socket.write(Buffer.from(fresh.map((x) => statusReply(x, state))));
      });
    });
    socket.on('end', () => {
      ended = true;
      clearTimeout(timer);
      const data = Buffer.concat(chunks);
      const q = statusQueriesOf(data);
      if (q) {
        // 心跳（或空连接）：不是打印内容
        if (q.queries.length > 0) stats.probes += 1;
        socket.end();
        return;
      }
      void serial(() => opts.sink(data)).then(
        () => {
          stats.printed += 1;
          log(`${remote} → 打印 ${data.length} 字节`);
          socket.end();
        },
        (e: unknown) => {
          stats.failed += 1;
          log(`${remote} → 没交出去（${(e as Error).message}），复位连接，柚子记「发送中断」`);
          socket.resetAndDestroy();
        },
      );
    });
    // 对方没半关闭就断了（发到一半、心跳查完直接断）：不打
    socket.on('close', () => clearTimeout(timer));
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(opts.port, host, () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address() as net.AddressInfo;
  return {
    host,
    port: address.port,
    stats,
    async close() {
      for (const s of sockets) s.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

// ── 打印队列（macOS / Linux；Windows 用 usb-print-relay.ps1）──

/** 跑一个命令、把内容写进它的标准输入；退出码不是 0 算失败 */
function pipeTo(cmd: string, args: string[], data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ['pipe', 'ignore', 'pipe'] });
    let err = '';
    child.stderr.on('data', (d: Buffer) => (err += d.toString()));
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(err.trim() || `${cmd} 退出码 ${code}`))));
    child.stdin.on('error', () => {});
    child.stdin.end(data);
  });
}

/** CUPS 的打印队列（macOS「系统设置 → 打印机」里那台的队列名，lpstat -p 能看到）：原样交，不经驱动转换 */
export const cupsSink =
  (queue: string) =>
  (data: Buffer): Promise<void> =>
    pipeTo('lp', ['-d', queue, '-o', 'raw', '-t', 'yuzu'], data);

/** CUPS 队列的状态：停用（disabled）按脱机；看不出来按正常 */
export const cupsStatus = (queue: string) => (): Promise<RelayPrinterState> =>
  new Promise((resolve) => {
    const child = spawn('lpstat', ['-p', queue], { stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (d: Buffer) => (out += d.toString()));
    child.on('error', () => resolve('ready'));
    child.on('close', (code) => resolve(code !== 0 ? 'offline' : /disabled|已停用|停用/i.test(out) ? 'offline' : 'ready'));
  });

/** 直接写打印机的设备文件（Linux 的 /dev/usb/lp0） */
export const deviceFileSink = (path: string) => (data: Buffer) => appendFile(path, data);

/** 不打印、存成文件（试中继通不通用）：每张一个 .bin */
export function dirSink(dir: string) {
  let n = 0;
  return async (data: Buffer) => {
    await mkdir(dir, { recursive: true });
    n += 1;
    await writeFile(join(dir, `job-${Date.now()}-${n}.bin`), data);
  };
}
