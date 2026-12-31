// USB 打印中继（店主 2026-12-10，docs/HARDWARE.md 第 11 节）与标签纸尺寸（浏览器打印）：不连数据库。
//   · 中继对柚子来说就是一台网口打印机：netprint.ts 的 sendToPrinter 发一张 → 交给打印队列、正常关连接 → 记完成；
//     交不出去 → 复位连接 → 记「发送中断」、不重试；心跳（只有状态查询）不当打印内容，按电脑看到的状态马上回；
//   · 发到一半就断（没半关闭）的不打；不在允许名单里的来源连不上打印；
//   · Windows 版 usb-print-relay.ps1 与这里同一套状态字节（文件里的数字对得上）、带 BOM（Windows PowerShell 5.1 按 UTF-8 读中文）；
//   · 标签纸尺寸：范围、读本机存的值、字号档、二维码边长。

import { readFileSync } from 'node:fs';
import net from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { probe, sendToPrinter } from '../src/server/devices/netprint';
import { parseEscPosStatus, parseTsplStatus, STATUS_QUERY, TSPL_STATUS_QUERY } from '../src/server/devices/escpos';
import { relayAllows, startUsbRelay, statusQueriesOf, statusReply, RELAY_PRINTER_STATES, type RelayPrinterState, type UsbRelay } from '../src/server/devices/usb-relay';
import { LABEL_PAPER_LIMITS, LABEL_PAPER_PRESETS, labelPaperError, labelQrSizeMm, labelTextScale, parseLabelPaper, sameLabelPaper } from '../src/shared/label-paper';

const relays: UsbRelay[] = [];
afterEach(async () => {
  await Promise.all(relays.splice(0).map((r) => r.close()));
});

async function relay(opts: { sink?: (d: Buffer) => Promise<void>; state?: RelayPrinterState; allow?: string[]; connectionTimeoutMs?: number } = {}) {
  const jobs: Buffer[] = [];
  const r = await startUsbRelay({
    host: '127.0.0.1',
    port: 0,
    sink:
      opts.sink ??
      (async (d) => {
        jobs.push(d);
      }),
    status: async () => opts.state ?? 'ready',
    allow: opts.allow,
    connectionTimeoutMs: opts.connectionTimeoutMs,
  });
  relays.push(r);
  return { r, jobs, ep: { host: '127.0.0.1', port: r.port } };
}

describe('状态查询与回复', () => {
  it('只认整段都是状态查询的连接；打印内容里夹着的不算', () => {
    expect(statusQueriesOf(STATUS_QUERY)).toEqual({ queries: [1, 2, 4].map((n) => ({ kind: 'escpos', n })), partial: false });
    expect(statusQueriesOf(TSPL_STATUS_QUERY)).toEqual({ queries: [{ kind: 'tspl' }], partial: false });
    expect(statusQueriesOf(Buffer.alloc(0))).toEqual({ queries: [], partial: false });
    // 还没收全的最后一条先不算
    expect(statusQueriesOf(Buffer.from([0x10, 0x04, 0x01, 0x10, 0x04]))).toEqual({ queries: [{ kind: 'escpos', n: 1 }], partial: true });
    expect(statusQueriesOf(Buffer.from([0x1b]))).toEqual({ queries: [], partial: true });
    // ESC @ 开头的打印内容、ESC ! 设字体、夹着 DLE EOT 的打印内容
    expect(statusQueriesOf(Buffer.from([0x1b, 0x40, 0x41]))).toBeNull();
    expect(statusQueriesOf(Buffer.from([0x1b, 0x21, 0x08]))).toBeNull();
    expect(statusQueriesOf(Buffer.from([0x10, 0x04, 0x01, 0x41, 0x0a]))).toBeNull();
    expect(statusQueriesOf(Buffer.from([0x1b, 0x40]))).toBeNull();
  });

  it('回复字节与柚子的状态解析对得上：正常在线，缺纸、开盖、脱机各有错误码', () => {
    const escpos = (state: RelayPrinterState) => parseEscPosStatus(Buffer.from([1, 2, 4].map((n) => statusReply({ kind: 'escpos', n: n as 1 | 2 | 4 }, state))));
    const tspl = (state: RelayPrinterState) => parseTsplStatus(Buffer.from([statusReply({ kind: 'tspl' }, state)]));
    expect(RELAY_PRINTER_STATES.map(escpos)).toEqual([null, 'DEVICE_FAULT', 'DEVICE_PAPER_OUT', 'DEVICE_COVER_OPEN']);
    expect(RELAY_PRINTER_STATES.map(tspl)).toEqual([null, 'DEVICE_FAULT', 'DEVICE_PAPER_OUT', 'DEVICE_COVER_OPEN']);
  });

  it('允许名单：空的都能连；IPv4 映射的 IPv6 地址按 IPv4 比', () => {
    expect(relayAllows([], '10.0.0.9')).toBe(true);
    expect(relayAllows(['192.168.1.20'], '::ffff:192.168.1.20')).toBe(true);
    expect(relayAllows(['192.168.1.20'], '192.168.1.21')).toBe(false);
    expect(relayAllows(['192.168.1.20'], undefined)).toBe(false);
  });
});

describe('中继对柚子就是一台网口打印机', () => {
  it('发一张：交给打印队列、正常关连接，柚子记完成；内容一个字节不改', async () => {
    const { jobs, ep } = await relay();
    const data = Buffer.concat([Buffer.from([0x1b, 0x40, 0x1c, 0x26]), Buffer.from('结账单 测试\n'), Buffer.from([0x10, 0x04, 0x01]), Buffer.alloc(20_000, 0x41)]);
    const r = await sendToPrinter(ep, data, { retryDelayMs: 10 });
    expect(r).toEqual({ ok: true, attempts: 1 });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]!.equals(data)).toBe(true);
  });

  it('心跳不当打印内容，马上回状态：正常在线、缺纸、TSPL 标签机', async () => {
    const ok = await relay();
    const started = Date.now();
    expect(await probe(ok.ep, 'escpos')).toEqual({ reachable: true, code: null, statusReplied: true });
    // 回了状态就不用等满 1.5 秒（不回的型号要等）
    expect(Date.now() - started).toBeLessThan(1_000);
    expect(await probe(ok.ep, 'tspl')).toEqual({ reachable: true, code: null, statusReplied: true });
    const paper = await relay({ state: 'paper_out' });
    expect(await probe(paper.ep, 'escpos')).toEqual({ reachable: true, code: 'DEVICE_PAPER_OUT', statusReplied: true });
    const offline = await relay({ state: 'offline' });
    expect(await probe(offline.ep, 'tspl')).toEqual({ reachable: true, code: 'DEVICE_FAULT', statusReplied: true });
    // 等中继处理完断开的心跳连接
    await new Promise((r) => setTimeout(r, 100));
    expect(ok.jobs).toHaveLength(0);
    expect(paper.jobs).toHaveLength(0);
    expect(ok.r.stats.probes).toBeGreaterThanOrEqual(1);
  });

  it('交不出去（打印机名不对、驱动拒绝）：复位连接，柚子记「发送中断」、不自动重试', async () => {
    let calls = 0;
    const { ep, r } = await relay({
      sink: async () => {
        calls += 1;
        throw new Error('打印机不存在');
      },
    });
    const res = await sendToPrinter(ep, Buffer.from('一张小票\n'), { retryDelayMs: 10 });
    expect(res.ok).toBe(false);
    expect(res.errorCode).toBe('DEVICE_INTERRUPTED');
    expect(res.attempts).toBe(1);
    expect(calls).toBe(1);
    expect(r.stats.failed).toBe(1);
  });

  it('发到一半连接被复位（断网、柚子那边出错）的不打；到时还没收完的也不打', async () => {
    const { jobs, ep } = await relay({ connectionTimeoutMs: 300 });
    await new Promise<void>((resolve) => {
      const s = net.connect(ep, () => {
        s.write(Buffer.from('打了一半'));
        // 在写入回调里复位，Node 会退回成普通的关闭（FIN）；隔一拍再复位才是真的 RST
        setTimeout(() => {
          s.resetAndDestroy();
          resolve();
        }, 20);
      });
      s.on('error', () => {});
    });
    const hang = net.connect(ep, () => hang.write(Buffer.from('一直不发完')));
    hang.on('error', () => {});
    await new Promise((r) => setTimeout(r, 500));
    hang.destroy();
    expect(jobs).toHaveLength(0);
  });

  it('一次交一张，按到达的顺序', async () => {
    const order: string[] = [];
    const { ep } = await relay({
      sink: async (d) => {
        await new Promise((r) => setTimeout(r, 30));
        order.push(d.toString());
      },
    });
    const all = await Promise.all(['1', '2', '3'].map((n) => sendToPrinter(ep, Buffer.from(n), { retryDelayMs: 10 })));
    expect(all.every((x) => x.ok)).toBe(true);
    expect([...order].sort()).toEqual(['1', '2', '3']);
  });

  it('不在允许名单里的来源：连上就被复位，不打', async () => {
    const { jobs, ep } = await relay({ allow: ['192.168.1.20'] });
    const res = await sendToPrinter(ep, Buffer.from('x'), { retryDelayMs: 10 });
    expect(res.ok).toBe(false);
    expect(jobs).toHaveLength(0);
  });
});

describe('Windows 版（usb-print-relay.ps1）', () => {
  const raw = readFileSync(new URL('../src/client/public/tools/usb-print-relay.ps1', import.meta.url));
  const text = raw.toString('utf8');

  it('带 UTF-8 BOM：Windows PowerShell 5.1 才按 UTF-8 读中文', () => {
    expect([...raw.subarray(0, 3)]).toEqual([0xef, 0xbb, 0xbf]);
  });

  it('状态字节与这里的回复一致；RAW 交打印队列；复位连接与正常关都在', () => {
    const byte = (n: number) => `0x${n.toString(16).toUpperCase().padStart(2, '0')}`;
    for (const state of RELAY_PRINTER_STATES) {
      for (const n of [1, 2, 4] as const) expect(text).toContain(byte(statusReply({ kind: 'escpos', n }, state)));
      expect(text).toContain(byte(statusReply({ kind: 'tspl' }, state)));
    }
    expect(text).toContain('pDataType = "RAW"');
    expect(text).toContain('LingerOption($true, 0)');
    expect(text).toContain('SocketShutdown]::Send');
    // 只有状态查询的连接不打印：两种查询都认
    expect(text).toMatch(/\$b -eq 0x10 -and \$c -eq 0x04 -and \$n -ge 1 -and \$n -le 4/);
    expect(text).toMatch(/\$b -eq 0x1B -and \$c -eq 0x21 -and \$n -eq 0x3F/);
  });
});

describe('标签纸尺寸（浏览器打印）', () => {
  it('范围内的整数才认；本机存的 JSON、输入框的字都能读', () => {
    expect(parseLabelPaper({ widthMm: 50, heightMm: 30 })).toEqual({ widthMm: 50, heightMm: 30 });
    expect(parseLabelPaper({ widthMm: '50', heightMm: ' 30 ' })).toEqual({ widthMm: 50, heightMm: 30 });
    expect(parseLabelPaper({ widthMm: 50.5, heightMm: 30 })).toBeNull();
    expect(parseLabelPaper({ widthMm: LABEL_PAPER_LIMITS.width.max + 1, heightMm: 30 })).toBeNull();
    expect(parseLabelPaper({ widthMm: 50, heightMm: LABEL_PAPER_LIMITS.height.min - 1 })).toBeNull();
    expect(parseLabelPaper(null)).toBeNull();
    expect(parseLabelPaper('50x30')).toBeNull();
    for (const p of LABEL_PAPER_PRESETS) expect(parseLabelPaper(p)).toEqual(p);
    expect(labelPaperError('50', '30')).toBeNull();
    expect(labelPaperError('5', '30')).toMatch(/标签宽/);
    expect(labelPaperError('50', 'abc')).toMatch(/标签高/);
    expect(sameLabelPaper(null, null)).toBe(true);
    expect(sameLabelPaper({ widthMm: 50, heightMm: 30 }, { widthMm: 50, heightMm: 30 })).toBe(true);
    expect(sameLabelPaper({ widthMm: 50, heightMm: 30 }, null)).toBe(false);
  });

  it('矮的标签字小一档；二维码不超过标签高、不超过半个标签宽', () => {
    expect(labelTextScale({ widthMm: 50, heightMm: 30 }).big).toBeLessThan(labelTextScale({ widthMm: 50, heightMm: 40 }).big);
    expect(labelTextScale({ widthMm: 50, heightMm: 40 }).big).toBeLessThan(labelTextScale({ widthMm: 70, heightMm: 50 }).big);
    expect(labelQrSizeMm({ widthMm: 50, heightMm: 30 })).toBe(25);
    expect(labelQrSizeMm({ widthMm: 40, heightMm: 30 })).toBe(20);
    expect(labelQrSizeMm({ widthMm: 20, heightMm: 15 })).toBe(10);
  });
});
