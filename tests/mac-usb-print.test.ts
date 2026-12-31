// Mac 端 TM-T83III PyUSB 自适应切纸直连打印（docs/HARDWARE.md 第 11.5 节）：不连数据库。
// 校验：
//   1. 前端共享工具：本机回环地址校验（禁发往外部主机）、RGBA → 1-bit MSB 优先位图编码、大位图分块 Base64；
//   2. Python 脚本：按 VID 0x04B8 自动枚举 bulk OUT（不写死 PID）、从 USB URI 提取 serial、ESC @ + GS v 0（576 点宽分带）+ GS V B 0 半切字节协议；
//   3. 短单与超长单（>2500 点 / >310mm，跨越固定纸高）均完整连续、仅末尾切纸一次；
//   4. 本机 HTTP 守护服务（CORS + Private Network Access、Host/Origin 防护、/health、/print/raster、/print/text、/print/test）与 TCP 9101 中继（配合真实 netprint probe/sendToPrinter）。

import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import net from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  bytesToBase64,
  computeTextDrawPlacement,
  isMacDesktopUserAgent,
  isSafariUserAgent,
  MAC_USB_HORIZONTAL_INSET_DOTS,
  MAC_USB_PRINT_DEFAULT_PORT,
  MAC_USB_PRINT_DEFAULT_URL,
  MAC_USB_RECEIPT_WIDTH_DOTS,
  normalizeMacUsbUrl,
  parseAutoPrintRoomMode,
  parseMacUsbReceiptMode,
  resolveTextDrawAlign,
  rgbaToMonoBytes,
} from '@shared/mac-usb-print';
import { probe, sendToPrinter } from '../src/server/devices/netprint';

const SCRIPT = resolve('src/client/public/tools/mac-usb-receipt-printer.py');
const INSTALLER = resolve('src/client/public/tools/install-mac-usb-printer.sh');
const tmpDirs: string[] = [];
const children: ChildProcess[] = [];

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-mac-usb-'));
  tmpDirs.push(dir);
  return dir;
}

async function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as net.AddressInfo).port;
      s.close(() => resolvePort(port));
    });
  });
}

async function waitForHealth(url: string, timeoutMs = 6_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${url}/health`);
      if (r.ok) return;
    } catch {
      /* starting */
    }
    await new Promise((r) => setTimeout(r, 80));
  }
  throw new Error(`等待 ${url}/health 就绪超时`);
}

function parseEscPosRasterStream(buf: Buffer) {
  expect(buf.subarray(0, 2)).toEqual(Buffer.from([0x1b, 0x40]));
  expect(buf.subarray(buf.length - 4)).toEqual(Buffer.from([0x1d, 0x56, 0x42, 0x00]));
  let i = 2;
  let bands = 0;
  let rasterRows = 0;
  let feedDots = 0;
  let cuts = 0;
  let maxBandRows = 0;
  while (i < buf.length) {
    if (buf[i] === 0x1b && buf[i + 1] === 0x4a) {
      feedDots += buf[i + 2]!;
      i += 3;
      continue;
    }
    if (buf[i] === 0x1d && buf[i + 1] === 0x76 && buf[i + 2] === 0x30 && buf[i + 3] === 0x00) {
      const xBytes = buf.readUInt16LE(i + 4);
      const yRows = buf.readUInt16LE(i + 6);
      expect(xBytes).toBe(MAC_USB_RECEIPT_WIDTH_DOTS / 8);
      expect(yRows).toBeGreaterThan(0);
      expect(yRows).toBeLessThanOrEqual(255);
      bands += 1;
      rasterRows += yRows;
      if (yRows > maxBandRows) maxBandRows = yRows;
      i += 8 + xBytes * yRows;
      continue;
    }
    if (buf[i] === 0x1d && buf[i + 1] === 0x56 && buf[i + 2] === 0x42 && buf[i + 3] === 0x00) {
      cuts += 1;
      i += 4;
      continue;
    }
    throw new Error(`遇到未预期指令字节 @${i}: ${buf.subarray(i, i + 8).toString('hex')}`);
  }
  expect(i).toBe(buf.length);
  return { bands, rasterRows, feedDots, totalDots: rasterRows + feedDots, cuts, maxBandRows };
}

afterEach(async () => {
  while (children.length) {
    const child = children.pop()!;
    child.kill('SIGTERM');
    await new Promise<void>((done) => {
      if (child.exitCode !== null) return done();
      const t = setTimeout(() => {
        child.kill('SIGKILL');
        done();
      }, 1_500);
      child.once('exit', () => {
        clearTimeout(t);
        done();
      });
    });
  }
  while (tmpDirs.length) {
    rmSync(tmpDirs.pop()!, { recursive: true, force: true });
  }
});

describe('Mac USB 共享纯函数', () => {
  it('地址校验只允许本机回环 HTTP，拒绝外网与 HTTPS 混配', () => {
    expect(normalizeMacUsbUrl('127.0.0.1')).toBe(MAC_USB_PRINT_DEFAULT_URL);
    expect(normalizeMacUsbUrl(`http://127.0.0.1:${MAC_USB_PRINT_DEFAULT_PORT}/`)).toBe(MAC_USB_PRINT_DEFAULT_URL);
    expect(normalizeMacUsbUrl('http://localhost:19000')).toBe('http://localhost:19000');
    expect(normalizeMacUsbUrl('https://127.0.0.1:17891')).toBeNull();
    expect(normalizeMacUsbUrl('http://192.168.1.50:17891')).toBeNull();
    expect(normalizeMacUsbUrl('https://evil.example.com')).toBeNull();
    expect(normalizeMacUsbUrl('http://127.0.0.1:99999')).toBeNull();
    expect(normalizeMacUsbUrl('')).toBeNull();
  });

  it('RGBA → 1-bit MSB 优先单色位图与分块 Base64', () => {
    // 8 像素宽 × 2 行：第 0 行 [黑,白,黑,白,全透明,半透明黑,白,黑] → 10100101 = 0xA5
    // 第 1 行全白 → 0x00
    const rgba = new Uint8ClampedArray([
      0,
      0,
      0,
      255, // bit7 = 1
      255,
      255,
      255,
      255, // bit6 = 0
      10,
      10,
      10,
      255, // bit5 = 1
      240,
      240,
      240,
      255, // bit4 = 0
      0,
      0,
      0,
      0, // bit3 = 0（透明按白底）
      0,
      0,
      0,
      180, // bit2 = 1（255 - 180 = 75 < 165）
      255,
      255,
      255,
      255, // bit1 = 0
      0,
      0,
      0,
      255, // bit0 = 1
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
      255,
    ]);
    const mono = rgbaToMonoBytes(rgba, 8, 2);
    expect([...mono]).toEqual([0xa5, 0x00]);
    expect(() => rgbaToMonoBytes(rgba, 7, 2)).toThrow(/8 的整数倍/);

    const large = new Uint8Array(72 * 3000);
    large.fill(0x5a);
    expect(bytesToBase64(large)).toBe(Buffer.from(large).toString('base64'));
  });

  it('直连模式解析兼容老开关值，浏览器/平台识别区分 Mac 桌面与 iPad/Safari', () => {
    expect(parseMacUsbReceiptMode(null)).toBe('auto');
    expect(parseMacUsbReceiptMode('')).toBe('auto');
    expect(parseMacUsbReceiptMode('auto')).toBe('auto');
    expect(parseMacUsbReceiptMode('unknown')).toBe('auto');
    expect(parseMacUsbReceiptMode('1')).toBe('on');
    expect(parseMacUsbReceiptMode('on')).toBe('on');
    expect(parseMacUsbReceiptMode('0')).toBe('off');
    expect(parseMacUsbReceiptMode('off')).toBe('off');

    expect(parseAutoPrintRoomMode(null)).toBe('auto');
    expect(parseAutoPrintRoomMode('')).toBe('auto');
    expect(parseAutoPrintRoomMode('auto')).toBe('auto');
    expect(parseAutoPrintRoomMode('unknown')).toBe('auto');
    expect(parseAutoPrintRoomMode('popup')).toBe('popup');
    expect(parseAutoPrintRoomMode('off')).toBe('off');
    expect(parseAutoPrintRoomMode('0')).toBe('off');

    const macChrome = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const macEdge = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0';
    const macSafari = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
    const winChrome = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
    const iPhoneSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';

    expect(isMacDesktopUserAgent(macChrome, 0)).toBe(true);
    expect(isMacDesktopUserAgent(macSafari, 0)).toBe(true);
    // iPadOS 请求桌面版时 UA 含 Macintosh，但 maxTouchPoints > 1
    expect(isMacDesktopUserAgent(macSafari, 5)).toBe(false);
    expect(isMacDesktopUserAgent(winChrome, 0)).toBe(false);
    expect(isMacDesktopUserAgent(iPhoneSafari, 5)).toBe(false);

    expect(isSafariUserAgent(macSafari)).toBe(true);
    expect(isSafariUserAgent(macChrome)).toBe(false);
    expect(isSafariUserAgent(macEdge)).toBe(false);
  });

  it('一键安装自启脚本语法合法、支持 --help 且无 bash 3.2 非法变量拼接', () => {
    execFileSync('bash', ['-n', INSTALLER], { encoding: 'utf8' });
    const helpOut = execFileSync('bash', [INSTALLER, '--help'], { encoding: 'utf8' });
    expect(helpOut).toContain('com.yuzu.mac-usb-receipt-printer');
    expect(helpOut).toContain('--origin');
    const src = readFileSync(INSTALLER, 'utf8');
    // 禁止 $VAR 直接紧跟非 ASCII 字符（bash 3.2 会将中文吃进变量名）
    expect(src).not.toMatch(/\$[A-Za-z_][A-Za-z0-9_]*[^\x00-\x7F]/);
  });

  it('576 点宽位图文字安全定位：右对齐金额以右边界锚定不切尾巴，超宽时在安全区内夹紧', () => {
    const W = MAC_USB_RECEIPT_WIDTH_DOTS;
    const inset = MAC_USB_HORIZONTAL_INSET_DOTS;

    // 显式 text-right 与 flex 贴右标签（如 PRE-BILL / 散客）均走右对齐锚点
    expect(resolveTextDrawAlign('right', 480, 572, W, inset)).toBe('right');
    expect(resolveTextDrawAlign('left', 490, 572, W, inset)).toBe('right');
    expect(resolveTextDrawAlign('left', 4, 240, W, inset)).toBe('left');
    expect(resolveTextDrawAlign('center', 180, 396, W, inset)).toBe('center');

    // 右对齐金额 Canvas 实测略宽（如 ¥698.00：DOM 宽 86、Canvas 实测 92）时锚在右内边距 572 之内不裁切
    const rightClip = computeTextDrawPlacement({
      align: 'right',
      boxLeft: 486,
      boxRight: 572,
      measuredWidth: 92,
      canvasWidth: W,
      insetX: inset,
      rightOverhang: 1,
    });
    expect(rightClip.align).toBe('right');
    expect(rightClip.x).toBeLessThanOrEqual(W - inset - 1);
    expect(rightClip.maxWidth).toBeDefined();
    expect(rightClip.maxWidth!).toBeLessThanOrEqual(86 * 1.02 + 0.01);

    // 正常宽度右对齐不压缩
    const rightExact = computeTextDrawPlacement({
      align: 'right',
      boxLeft: 486,
      boxRight: 572,
      measuredWidth: 87,
      canvasWidth: W,
      insetX: inset,
    });
    expect(rightExact).toEqual({ align: 'right', x: 572 });

    // 左对齐超长单行不会突破右安全区
    const leftWide = computeTextDrawPlacement({
      align: 'left',
      boxLeft: 4,
      boxRight: 570,
      measuredWidth: 610,
      canvasWidth: W,
      insetX: inset,
    });
    expect(leftWide.x).toBe(inset);
    expect(leftWide.maxWidth).toBe(W - inset * 2);

    // 居中超偏右会被拉回安全区内
    const centerShift = computeTextDrawPlacement({
      align: 'center',
      boxLeft: 500,
      boxRight: 570,
      measuredWidth: 100,
      canvasWidth: W,
      insetX: inset,
    });
    expect(centerShift.x + 50).toBeLessThanOrEqual(W - inset);
  });
});

describe('Mac PyUSB 脚本：VID 自动枚举、576 点宽位图与自适应切纸', () => {
  it('不写死 PID；按 VID 0x04B8 自动枚举 bulk OUT，并正确解析 USB URI serial', () => {
    const pyCheck = `
import importlib.util, sys
spec = importlib.util.spec_from_file_location("mac_usb", ${JSON.stringify(SCRIPT)})
mod = importlib.util.module_from_spec(spec)
sys.modules["mac_usb"] = mod
spec.loader.exec_module(mod)

assert mod.parse_vid("0x04B8") == 0x04B8
assert mod.parse_serial_from_uri("usb://EPSON/TM-T83III-S/C?serial=58355A460116810000") == "58355A460116810000"
assert mod.parse_serial_from_uri("58355A460116810000") == "58355A460116810000"

# 构造模拟 PyUSB 设备（任意不同 PID，不写死 PID），验证自动找出 Printer Class 的 bulk OUT
class FakeEp:
    def __init__(self, addr, attr, mps=64):
        self.bEndpointAddress = addr
        self.bmAttributes = attr
        self.wMaxPacketSize = mps
        self.writes = []
    def write(self, data, timeout=0):
        b = bytes(data)
        self.writes.append(b)
        return len(b)

class FakeIntf:
    def __init__(self, num, cls, eps):
        self.bInterfaceNumber = num
        self.bInterfaceClass = cls
        self._eps = eps
    def __iter__(self):
        return iter(self._eps)

class FakeDev:
    def __init__(self, vid, pid, serial, intfs):
        self.idVendor = vid
        self.idProduct = pid
        self.bus = 1
        self.address = 5
        self.iManufacturer = 1
        self.iProduct = 2
        self.iSerialNumber = 3
        self._strs = {1: "EPSON", 2: "TM-T83III-S/C", 3: serial}
        self._intfs = intfs
    def get_active_configuration(self):
        return self._intfs
    def is_kernel_driver_active(self, _):
        return False

class FakeUsbUtil:
    ENDPOINT_TYPE_BULK = 2
    ENDPOINT_OUT = 0x00
    ENDPOINT_IN = 0x80
    @staticmethod
    def endpoint_type(attr): return attr & 0x03
    @staticmethod
    def endpoint_direction(addr): return addr & 0x80
    @staticmethod
    def get_string(dev, idx): return dev._strs.get(idx, "")
    @staticmethod
    def claim_interface(dev, num): pass
    @staticmethod
    def release_interface(dev, num): pass
    @staticmethod
    def dispose_resources(dev): pass

for test_pid in (0x0202, 0x0E27, 0x0E28, 0x9999):
    ep_out = FakeEp(0x01, 0x02, 64)
    ep_in = FakeEp(0x82, 0x02, 64)
    dev = FakeDev(0x04B8, test_pid, "58355A460116810000", [FakeIntf(0, 0x07, [ep_in, ep_out])])
    class FakeUsbCore:
        @staticmethod
        def find(find_all=True, idVendor=None, backend=None):
            assert idVendor == 0x04B8
            return [dev]
    t = mod.PyUsbTransport(vid=0x04B8, serial="58355A460116810000")
    t._load_usb = lambda: (FakeUsbCore, FakeUsbUtil, None)
    listed = t.list_printers()
    assert len(listed) == 1 and listed[0].pid == test_pid and listed[0].endpoint_out == 0x01
    res = t.send(b"\\x1b\\x40HELLO\\x1d\\x56\\x42\\x00")
    assert res["bytesWritten"] == 11
    assert b"".join(ep_out.writes) == b"\\x1b\\x40HELLO\\x1d\\x56\\x42\\x00"
print("PYUSB_AUTO_ENUM_OK")
`;
    const out = execFileSync('python3', ['-B', '-c', pyCheck], { encoding: 'utf8' });
    expect(out.trim()).toBe('PYUSB_AUTO_ENUM_OK');
  });

  it('CLI 短单与超长单离线验收：80mm 576 点宽、不断开分页、末尾 1D 56 42 00 自动半切', () => {
    const dir = makeTempDir();
    const shortRes = JSON.parse(execFileSync('python3', ['-B', SCRIPT, '--dry-run-dir', dir, '--test-short'], { encoding: 'utf8' })) as {
      ok: boolean;
      width: number;
      height: number;
      binFile: string;
    };
    const longRes = JSON.parse(execFileSync('python3', ['-B', SCRIPT, '--dry-run-dir', dir, '--test-long'], { encoding: 'utf8' })) as {
      ok: boolean;
      width: number;
      height: number;
      binFile: string;
    };
    expect(shortRes.ok).toBe(true);
    expect(longRes.ok).toBe(true);
    expect(shortRes.width).toBe(576);
    expect(longRes.width).toBe(576);
    // 长单高度显著大于短单（自适应高度，绝非固定纸高）
    expect(longRes.height).toBeGreaterThan(shortRes.height * 3);

    const shortParsed = parseEscPosRasterStream(readFileSync(shortRes.binFile));
    const longParsed = parseEscPosRasterStream(readFileSync(longRes.binFile));
    expect(shortParsed.cuts).toBe(1);
    expect(longParsed.cuts).toBe(1);
    expect(longParsed.totalDots).toBeGreaterThan(shortParsed.totalDots * 3);
    expect(longParsed.bands).toBeGreaterThan(1);
  });

  it('本机 HTTP 服务与 TCP 9101 中继联测：CORS/PNA、安全防护、576 位图打印、中文文本位图、心跳不打单', async () => {
    const dir = makeTempDir();
    const httpPort = await freePort();
    const relayPort = await freePort();
    const child = spawn('python3', ['-B', SCRIPT, '--port', String(httpPort), '--relay-port', String(relayPort), '--relay-listen', '127.0.0.1', '--dry-run-dir', dir], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    children.push(child);
    const baseUrl = `http://127.0.0.1:${httpPort}`;
    await waitForHealth(baseUrl);

    // 1. /health 与 Private Network Access CORS 头
    const healthRes = await fetch(`${baseUrl}/health`, { headers: { Origin: 'https://sys.yuzusystem.xyz' } });
    expect(healthRes.status).toBe(200);
    expect(healthRes.headers.get('access-control-allow-origin')).toBe('https://sys.yuzusystem.xyz');
    expect(healthRes.headers.get('access-control-allow-private-network')).toBe('true');
    const health = (await healthRes.json()) as { ok: boolean; connected: boolean; widthDots: number; cutCommand: string };
    expect(health.ok).toBe(true);
    expect(health.connected).toBe(true);
    expect(health.widthDots).toBe(576);
    expect(health.cutCommand).toBe('1D 56 42 00');

    // 2. 拒绝陌生公网 Origin（防跨站偷打小票）
    const evilRes = await fetch(`${baseUrl}/health`, { headers: { Origin: 'https://evil.example.com' } });
    expect(evilRes.status).toBe(403);

    // 3. /print/raster 接收 576 点宽黑白位图（连续 600 行，测试分带输出与末尾一次半切）
    const h = 600;
    const mono = new Uint8Array(72 * h);
    for (let y = 0; y < h; y++) {
      if (y % 40 < 20) mono.fill(0xaa, y * 72, (y + 1) * 72);
    }
    const rasterRes = await fetch(`${baseUrl}/print/raster`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://sys.yuzusystem.xyz' },
      body: JSON.stringify({ width: 576, height: h, bitmapBase64: bytesToBase64(mono) }),
    });
    expect(rasterRes.status).toBe(200);
    const rasterJson = (await rasterRes.json()) as { ok: boolean; printed: number; jobs: Array<{ binFile: string }> };
    expect(rasterJson.printed).toBe(1);
    const rasterParsed = parseEscPosRasterStream(readFileSync(rasterJson.jobs[0]!.binFile));
    expect(rasterParsed.cuts).toBe(1);
    expect(rasterParsed.rasterRows).toBe(300);

    // 4. /print/text 中文转 576 点宽位图打印
    const textRes = await fetch(`${baseUrl}/print/text`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://demo.yuzusystem.xyz' },
      body: JSON.stringify({ title: '汤崎结账单', text: '手牌 B505\t¥128.00\n----\n实付合计\t¥128.00' }),
    });
    expect(textRes.status).toBe(200);
    const textJson = (await textRes.json()) as { ok: boolean; width: number; binFile: string };
    expect(textJson.width).toBe(576);
    expect(parseEscPosRasterStream(readFileSync(textJson.binFile)).cuts).toBe(1);

    // 5. TCP 9101 中继：心跳只回状态不落单，真实 ESC/POS 逐字节转发
    const binsBefore = readdirSync(dir).filter((f) => f.endsWith('.bin')).length;
    const ep = { host: '127.0.0.1', port: relayPort };
    expect(await probe(ep, 'escpos')).toEqual({ reachable: true, code: null, statusReplied: true });
    await new Promise((r) => setTimeout(r, 80));
    expect(readdirSync(dir).filter((f) => f.endsWith('.bin')).length).toBe(binsBefore);

    const payload = Buffer.concat([Buffer.from([0x1b, 0x40]), Buffer.from('RELAY_TEST\n'), Buffer.from([0x1d, 0x56, 0x42, 0x00])]);
    const sendRes = await sendToPrinter(ep, payload, { retryDelayMs: 10 });
    expect(sendRes).toEqual({ ok: true, attempts: 1 });
    const binsAfter = readdirSync(dir)
      .filter((f) => f.endsWith('.bin'))
      .sort();
    expect(binsAfter.length).toBe(binsBefore + 1);
    expect(readFileSync(join(dir, binsAfter.at(-1)!)).equals(payload)).toBe(true);
  });
});
