// 网口与本机小票共用，同一份 GB18030 双字节表和 ESC/POS 指令。浏览器不依赖 Node Buffer。
let gbTable: Map<string, [number, number]> | null = null;

/** GB18030 双字节区的反查表：一次解码全部双字节编码（每对解出一个 BMP 字符），再按字符建表 */
function gb18030Table(): Map<string, [number, number]> {
  if (gbTable) return gbTable;
  const pairs: [number, number][] = [];
  for (let lead = 0x81; lead <= 0xfe; lead++) {
    for (let trail = 0x40; trail <= 0xfe; trail++) if (trail !== 0x7f) pairs.push([lead, trail]);
  }
  const bytes = new Uint8Array(pairs.length * 2);
  pairs.forEach(([a, b], i) => {
    bytes[i * 2] = a;
    bytes[i * 2 + 1] = b;
  });
  const text = new TextDecoder('gb18030').decode(bytes);
  const table = new Map<string, [number, number]>();
  // 双字节编码都落在 BMP：解码结果与编码对一一对应（无效的对解成 U+FFFD）
  if (text.length === pairs.length) {
    for (let i = 0; i < pairs.length; i++) {
      const ch = text[i]!;
      if (ch !== '�' && !table.has(ch)) table.set(ch, pairs[i]!);
    }
  }
  gbTable = table;
  return table;
}

/**
 * 双字节区里没有、单据上常用的符号，换成双字节区里长得一样的（v0.7.28）：中文版打印机按 GBK 打汉字、不认 GB18030 的四字节编码，
 * 「¥」（半角人民币符号）、「−」（减号）、「✓」「✗」原样编码都会打成「?」。显示宽度不变（都按全角算）。
 */
const GB_SUBSTITUTES: Record<string, string> = { '¥': '￥', '−': '－', '✓': '√', '✔': '√', '✗': '×', '✘': '×' };

/** 文字按 GB18030 编码：ASCII 原样，汉字与全角标点两个字节，表里没有的换成长得一样的、还没有的打「?」 */
export function encodeGb18030(text: string): number[] {
  const table = gb18030Table();
  const out: number[] = [];
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if (code < 0x80) {
      out.push(code);
      continue;
    }
    const sub = GB_SUBSTITUTES[ch];
    const pair = table.get(ch) ?? (sub ? table.get(sub) : undefined);
    if (pair) out.push(pair[0], pair[1]);
    else out.push(0x3f);
  }
  return out;
}

/** 文字的显示宽度（半角 1、全角 2），按纸宽截断、对齐用 */
export function textWidth(text: string): number {
  let w = 0;
  for (const ch of text) w += ch.codePointAt(0)! < 0x80 ? 1 : 2;
  return w;
}

/** ESC/POS 指令拼装 */
export class EscPosWriter {
  constructor(private readonly plainText = false) {}
  protected readonly out: number[] = [];
  /** ESC @ 初始化；FS & 进入汉字模式（中文版爱普生、芯烨按 GB18030 / GBK 打汉字） */
  init() {
    this.out.push(0x1b, 0x40, 0x1c, 0x26);
    return this;
  }
  /** 0 左、1 中、2 右 */
  align(n: 0 | 1 | 2) {
    this.out.push(0x1b, 0x61, n);
    return this;
  }
  /** 倍宽倍高：1–8 倍 */
  size(width: number, height: number) {
    const w = Math.min(8, Math.max(1, width)) - 1;
    const h = Math.min(8, Math.max(1, height)) - 1;
    this.out.push(0x1d, 0x21, (w << 4) | h);
    // 汉字模式下的倍宽倍高（FS !）
    this.out.push(0x1c, 0x21, (w > 0 ? 0x04 : 0) | (h > 0 ? 0x08 : 0));
    return this;
  }
  reverse(on: boolean) {
    this.out.push(0x1d, 0x42, on ? 1 : 0);
    return this;
  }
  feedDots(dots: number) {
    this.out.push(0x1b, 0x4a, Math.min(255, Math.max(0, dots)));
    return this;
  }
  bitmap(image: { width: number; height: number; bytes: Uint8Array }) {
    const stride = image.width / 8;
    if (!Number.isInteger(stride) || image.bytes.length !== stride * image.height) throw new Error('点阵尺寸不符');
    this.out.push(0x1d, 0x76, 0x30, 0, stride & 255, stride >> 8, image.height & 255, image.height >> 8);
    for (const value of image.bytes) this.out.push(value);
    return this;
  }
  bold(on: boolean) {
    this.out.push(0x1b, 0x45, on ? 1 : 0);
    return this;
  }
  /** 左边距（GS L nL nH，单位点；标准模式下行首生效） */
  leftMargin(dots: number) {
    const n = Math.min(65535, Math.max(0, Math.round(dots)));
    this.out.push(0x1d, 0x4c, n & 0xff, (n >> 8) & 0xff);
    return this;
  }
  /** 行距（ESC 3 n，单位点；杯贴按行数排版用） */
  lineSpacing(dots: number) {
    this.out.push(0x1b, 0x33, Math.min(255, Math.max(0, Math.round(dots))));
    return this;
  }
  text(s: string) {
    // 业务字段只允许可打印字符。换行由排版层处理，备注不能夹带切纸、开钱箱等命令。
    for (const byte of encodeGb18030(s)) this.out.push(this.plainText && (byte < 32 || byte === 127) ? 32 : byte);
    return this;
  }
  line(s = '') {
    return this.text(s).newline();
  }
  newline() {
    this.out.push(0x0a);
    return this;
  }
  /** 走纸 n 行 */
  feed(n: number) {
    this.out.push(0x1b, 0x64, Math.min(255, Math.max(0, n)));
    return this;
  }
  /** 走纸后半切（GS V 66 n） */
  cut() {
    this.out.push(0x1d, 0x56, 0x42, 0x03);
    return this;
  }
  /** 走到切刀位后再多走 extraDots 点并半切（GS V 66 n） */
  cutAt(extraDots = 0) {
    this.out.push(0x1d, 0x56, 0x42, Math.min(255, Math.max(0, Math.round(extraDots))));
    return this;
  }
  /** 黑标寻标走到切刀位并半切（爱普生 TM-L100：FS ( L fn=66 + GS V 1） */
  blackMarkCut() {
    this.out.push(0x1c, 0x28, 0x4c, 0x02, 0x00, 0x42, 0x31, 0x1d, 0x56, 0x01);
    return this;
  }
  /** 一整行的分隔线 */
  rule(columns: number, ch = '-') {
    return this.line(ch.repeat(columns));
  }
  /** 左右两栏（左文字、右文字），按显示宽度补空格 */
  pair(left: string, right: string, columns: number) {
    const gap = Math.max(1, columns - textWidth(left) - textWidth(right));
    return this.line(`${left}${' '.repeat(gap)}${right}`);
  }
  /**
   * 二维码（8.3.35 I20）：GS ( k，Model 2——选型号、模块点数（1–16）、纠错级别、存数据、打印。内容按 UTF-8（网址只有半角字符）。
   * 爱普生、芯烨等 80mm / 58mm 热敏机都认；不认的机器跳过这一段，照常打后面的文字
   */
  qr(data: string, opts: { size?: number; ecc?: 'L' | 'M' | 'Q' | 'H' } = {}) {
    const bytes = new TextEncoder().encode(data);
    if (bytes.length === 0 || bytes.length > 700) throw new Error('二维码的内容要在 1–700 字节之间');
    const size = Math.min(16, Math.max(1, Math.round(opts.size ?? 6)));
    const ecc = { L: 0x30, M: 0x31, Q: 0x32, H: 0x33 }[opts.ecc ?? 'M'];
    const len = bytes.length + 3;
    this.out.push(0x1d, 0x28, 0x6b, 0x04, 0x00, 0x31, 0x41, 0x32, 0x00);
    this.out.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x43, size);
    this.out.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x45, ecc);
    this.out.push(0x1d, 0x28, 0x6b, len & 0xff, (len >> 8) & 0xff, 0x31, 0x50, 0x30, ...bytes);
    this.out.push(0x1d, 0x28, 0x6b, 0x03, 0x00, 0x31, 0x51, 0x30);
    return this;
  }
  /** CODE128 B，{ 在爱普生指令中需要转义。 */
  barcode(value: string) {
    if (!/^[ -~]{1,32}$/.test(value)) throw new Error('条码请使用 1 到 32 个半角数字、字母或符号');
    const data = new TextEncoder().encode('{B' + value.replaceAll('{', '{{'));
    this.out.push(0x1d, 0x77, 2, 0x1d, 0x68, 64, 0x1d, 0x6b, 73, data.length, ...data);
    return this;
  }
  /** 预留，普通小票与测试票均不调用。 */
  pulseDrawer() {
    this.out.push(0x1b, 0x70, 0, 25, 250);
    return this;
  }
  data() {
    return Uint8Array.from(this.out);
  }
}

/** 纸宽对应的每行半角字数（Font A 12×24） */
export const columnsOf = (paperWidth: 58 | 80 | undefined) => (paperWidth === 58 ? 32 : 48);
