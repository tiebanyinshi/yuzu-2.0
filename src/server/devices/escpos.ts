// 网口打印的指令（v0.7.21，docs/HARDWARE.md 第 2 节）：ESC/POS（小票机、爱普生标签机）与 TSPL（芯烨标签机）。
//
// 中文按 GB18030 编码：用 Node 自带的 GB18030 解码表反查（不加依赖）；表里没有的字（四字节区的生僻字、表情）打「?」。
// v0.7.21 做了测试页、测试标签需要的指令；业务单据（结账单、退款单、交班表、日结单）的版式在 slips.ts（v0.7.28）。

import type { DeviceErrorCode, LabelCutMode } from '@shared/devices';

import { columnsOf, encodeGb18030, EscPosWriter } from '@shared/escpos';
export { columnsOf, encodeGb18030, textWidth } from '@shared/escpos';

export class EscPos extends EscPosWriter {
  bytes(): Buffer {
    return Buffer.from(this.out);
  }
}

/** 字节里的二维码内容（GS ( k 存数据那一段；模拟打印机、测试核对用） */
export function decodePrintedQrCodes(buf: Buffer): string[] {
  const out: string[] = [];
  for (let i = 0; i + 7 < buf.length; i++) {
    if (buf[i] === 0x1d && buf[i + 1] === 0x28 && buf[i + 2] === 0x6b && buf[i + 5] === 0x31 && buf[i + 6] === 0x50 && buf[i + 7] === 0x30) {
      const len = buf[i + 3]! + buf[i + 4]! * 256;
      out.push(buf.subarray(i + 8, i + 5 + len).toString('utf8'));
      i += 4 + len;
    }
  }
  return out;
}

export interface TestPageInfo {
  storeName: string;
  /** 实例标识（不是正式服时醒目标出） */
  instanceLabel: string;
  production: boolean;
  version: string;
  device: { code: string; name: string; area: string; model: string; host: string | null; port: number | null };
  paperWidth?: 58 | 80;
  /** 打印时间（已按门店时区格式化） */
  printedAt: string;
  jobId: number;
}

/** 中文测试页：门店、实例、设备信息、中文样张、倍高倍宽大字、打印时间，最后切纸 */
export function buildTestPage(info: TestPageInfo): Buffer {
  const cols = columnsOf(info.paperWidth);
  const p = new EscPos().init().align(1).size(2, 2).bold(true).line(info.storeName).size(1, 1).bold(false).line('打印测试页');
  if (!info.production) p.bold(true).line(`【${info.instanceLabel} · 不是正式服】`).bold(false);
  p.align(0).rule(cols);
  p.pair('设备编号', info.device.code, cols);
  p.pair('设备名称', info.device.name, cols);
  p.pair('区域', info.device.area, cols);
  p.pair('型号', info.device.model || '—', cols);
  p.pair('地址', info.device.host ? `${info.device.host}:${info.device.port ?? ''}` : '—', cols);
  p.rule(cols);
  p.line('中文样张：柚子 yuzu 门店系统');
  p.line('汤泉、助浴、水吧、餐厅、客房、钟房');
  p.line('全角标点：，。、；：？！（）【】《》');
  p.line('数字字母：0123456789 ABCabc ¥1,234.50');
  p.align(1).size(2, 2).line('大字测试').size(1, 1).align(0);
  p.rule(cols);
  p.pair('打印时间', info.printedAt, cols);
  p.pair('任务号', String(info.jobId), cols);
  p.pair('版本', info.version, cols);
  return p.feed(4).cut().bytes();
}

/** 测试标签：芯烨 TSPL（中文字库 TSS24.BF2）或 ESC/POS（爱普生 TM-L100） */
export function buildTestLabel(
  info: TestPageInfo & {
    labelLanguage?: 'tspl' | 'escpos';
    labelWidthMm?: number;
    labelHeightMm?: number;
    labelCut?: LabelCutMode;
    labelLeftMarginMm?: number;
    labelGapMm?: number;
  },
): Buffer {
  if (info.labelLanguage === 'escpos') {
    const leftMm = Math.max(0, Math.round(info.labelLeftMarginMm ?? 0));
    const gapMm = Math.max(0, Math.round(info.labelGapMm ?? 0));
    const p = new EscPos().init();
    if (leftMm > 0) p.leftMargin(leftMm * 8);
    p.align(leftMm > 0 ? 0 : 1)
      .bold(true)
      .line(info.storeName)
      .bold(false)
      .line(info.labelWidthMm && info.labelHeightMm ? `测试标签 ${info.labelWidthMm}×${info.labelHeightMm}mm` : '测试标签');
    p.line(`${info.device.code} · ${info.device.area}`);
    let lines = 3;
    if (leftMm > 0 || gapMm > 0) {
      p.line(`左边距 ${leftMm}mm · 间隙 ${gapMm}mm`);
      lines += 1;
    }
    p.line(info.printedAt);
    lines += 1;
    if (info.labelCut === 'black_mark') return p.blackMarkCut().bytes();
    if (info.labelCut === 'cut' && info.labelHeightMm) {
      let rest = Math.max(0, (info.labelHeightMm + gapMm) * 8 - lines * 30);
      while (rest > 0) {
        const step = Math.min(255, rest);
        p.feedDots(step);
        rest -= step;
      }
      return p.cutAt(0).bytes();
    }
    return p.feed(2).cut().bytes();
  }
  const w = info.labelWidthMm ?? 40;
  const h = info.labelHeightMm ?? 30;
  const quote = (s: string) => s.replace(/"/g, "'");
  const lines = [
    `SIZE ${w} mm,${h} mm`,
    'GAP 2 mm,0 mm',
    'DIRECTION 1',
    'CLS',
    `TEXT 16,16,"TSS24.BF2",0,1,1,"${quote(info.storeName)} 测试标签"`,
    `TEXT 16,56,"TSS24.BF2",0,1,1,"${quote(info.device.code)} ${quote(info.device.area)}"`,
    `TEXT 16,96,"TSS24.BF2",0,1,1,"${quote(info.printedAt)}"`,
    'PRINT 1,1',
    '',
  ].join('\r\n');
  return Buffer.from(encodeGb18030(lines));
}

// ── 实时状态（DLE EOT n）──

/** 查实时状态的指令：打印机状态、脱机原因、纸卷传感器 */
export const STATUS_QUERY = Buffer.from([0x10, 0x04, 0x01, 0x10, 0x04, 0x02, 0x10, 0x04, 0x04]);
/** TSPL 标签机查状态（ESC ! ?） */
export const TSPL_STATUS_QUERY = Buffer.from([0x1b, 0x21, 0x3f]);

/** 状态字节都有固定位（bit1 = 1、bit4 = 1、bit0 = 0、bit7 = 0） */
const isStatusByte = (b: number) => (b & 0x93) === 0x12;

/** 回复里是否包含有效的 ESC/POS 状态字节（用于区分「从不回状态的型号」与「平时回状态、此刻缺纸卡死无回复」） */
export const hasValidEscPosStatus = (reply: Buffer): boolean => [...reply].filter(isStatusByte).length >= 2;

/**
 * 解析 DLE EOT 1 / 2 / 4 的回复（按顺序各一个字节）。回复不全或不是状态字节时按「在线、详情未知」处理（有的型号网口不回）。
 * 返回 null 表示正常。
 */
export function parseEscPosStatus(reply: Buffer): DeviceErrorCode | null {
  const bytes = [...reply].filter(isStatusByte);
  if (bytes.length < 2) return null;
  const [printer, offline, paper] = bytes as [number, number, number | undefined];
  if (offline & 0x04) return 'DEVICE_COVER_OPEN';
  if (offline & 0x20 || (paper !== undefined && (paper & 0x60) === 0x60)) return 'DEVICE_PAPER_OUT';
  if (offline & 0x40) return 'DEVICE_FAULT';
  if (printer & 0x08) return 'DEVICE_FAULT';
  return null;
}

/** 解析 TSPL 的 ESC ! ? 回复：0 正常；bit0 开盖、bit1 卡纸、bit2 缺纸、其他位按故障 */
export function parseTsplStatus(reply: Buffer): DeviceErrorCode | null {
  if (reply.length < 1) return null;
  const b = reply[0]!;
  if (b === 0) return null;
  if (b & 0x01) return 'DEVICE_COVER_OPEN';
  if (b & 0x04) return 'DEVICE_PAPER_OUT';
  return 'DEVICE_FAULT';
}

/**
 * 把收到的 ESC/POS（或 TSPL）字节还原成文字（模拟打印机、测试核对用）：去掉控制指令，按 GB18030 解码。
 * 认识的指令：ESC @、ESC a n、ESC E n、ESC d n、ESC 3 n、GS ! n、GS V m [n]、GS ( k（二维码，整段跳过；内容用 decodePrintedQrCodes 取）、FS &、FS ! n、DLE EOT n。
 */
export function decodePrintedText(buf: Buffer): string {
  const text: number[] = [];
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i]!;
    if (b === 0x1b) {
      const c = buf[i + 1];
      if (c === 0x40) i += 1;
      else if (c === 0x61 || c === 0x45 || c === 0x4a || c === 0x64 || c === 0x21 || c === 0x33) i += 2;
      else i += 1;
      continue;
    }
    if (b === 0x1d) {
      const c = buf[i + 1];
      if (c === 0x76 && buf[i + 2] === 0x30 && i + 7 < buf.length) i += 7 + buf.readUInt16LE(i + 4) * buf.readUInt16LE(i + 6);
      else if (c === 0x21 || c === 0x42) i += 2;
      else if (c === 0x4c || c === 0x57) i += 3;
      else if (c === 0x56) i += buf[i + 2] === 0x41 || buf[i + 2] === 0x42 ? 3 : 2;
      else if (c === 0x28 && buf[i + 2] === 0x6b) i += 4 + (buf[i + 3] ?? 0) + (buf[i + 4] ?? 0) * 256;
      else i += 1;
      continue;
    }
    if (b === 0x1c) {
      const c = buf[i + 1];
      if (c === 0x21) i += 2;
      else if (c === 0x28 && buf[i + 2] === 0x4c) i += 4 + (buf[i + 3] ?? 0) + (buf[i + 4] ?? 0) * 256;
      else i += 1;
      continue;
    }
    if (b === 0x10 && buf[i + 1] === 0x04) {
      i += 2;
      continue;
    }
    if (b === 0x0a || b === 0x0d || b >= 0x20) text.push(b);
  }
  return new TextDecoder('gb18030').decode(Uint8Array.from(text));
}
