// 串口读卡器的报文 → 卡号（店主 2026-12-20，docs/STORE_APPS.md 第 7 节）。
//
// 门店应用的外壳（Windows：desktop-shell；安卓：android-store-app 的 CardFrameParser.java，逻辑一一对应）
// 从串口收读卡器发来的字节，认出卡号后按设备协议 v1（docs/HARDWARE.md 第 3 节）发给页面。
// RC300 串口模式的报文格式还没拿到规格（AP10 待确认），这里按常见的三种认：
// · 文字加回车：卡号是可见字符，以回车、换行或回车换行结尾；
// · STX / ETX 包着：0x02 开头、0x03 结尾，中间是卡号；
// · 什么结尾都没有：一段字节之后静默 80 毫秒算一张。全是可见字符的当文字，不是的按十六进制写成卡号（UID）。
// 同一张卡 1 秒内重复刷（读卡器一直贴着会连着报）只算一次。
// 两边共用 tests/fixtures/card-frames.txt 里的样例：tests/card-frames.test.ts 与 android-store-app/test/CardFrameCheck.java。

export type CardFormat = 'auto' | 'text' | 'hex';
export const CARD_FORMATS: readonly CardFormat[] = ['auto', 'text', 'hex'];
export const CARD_FORMAT_LABELS: Record<CardFormat, string> = { auto: '自动', text: '原样文字', hex: '十六进制' };

/** 一段字节之后静默多久算一张（毫秒） */
export const CARD_IDLE_MS = 80;
/** 同一张卡多久内重复报只算一次（毫秒） */
export const CARD_DEBOUNCE_MS = 1000;
/** 文字卡号最短几个字符（与页面模拟键盘的 WEDGE_MIN_LENGTH 一致） */
export const CARD_MIN_TEXT = 4;
/** 十六进制卡号的字节数范围（UID 常见 4、7、10 字节） */
export const CARD_MIN_BYTES = 4;
export const CARD_MAX_BYTES = 32;
/** 一帧最多攒多少字节：超出的整帧丢掉 */
const MAX_FRAME = 256;

const STX = 0x02;
const ETX = 0x03;
const CR = 0x0d;
const LF = 0x0a;

export interface CardFrameOptions {
  format?: CardFormat;
  idleMs?: number;
  debounceMs?: number;
}

export interface CardFrameReader {
  /** 收到一段字节（at：收到的毫秒时间）；返回这一段里认出的卡号 */
  feed(bytes: Uint8Array, at: number): string[];
  /** 定时检查静默：上次收到字节以后已经静默够久，就把攒着的当一张 */
  idle(at: number): string[];
  reset(): void;
}

const hex = (bytes: readonly number[]): string => bytes.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('');

/** 一帧字节 → 卡号；认不出的返回 null */
export function cardFromFrame(frame: readonly number[], format: CardFormat): string | null {
  if (format === 'hex') return asHex(frame);
  const printable = frame.length > 0 && frame.every((b) => b >= 0x20 && b <= 0x7e);
  if (printable) {
    const text = String.fromCharCode(...frame).replace(/ /g, '');
    return text.length >= CARD_MIN_TEXT && text.length <= 64 ? text : null;
  }
  return format === 'auto' ? asHex(frame) : null;
}

function asHex(frame: readonly number[]): string | null {
  if (frame.length < CARD_MIN_BYTES || frame.length > CARD_MAX_BYTES) return null;
  if (frame.every((b) => b === 0x00) || frame.every((b) => b === 0xff)) return null;
  return hex(frame);
}

export function createCardFrameReader(opts: CardFrameOptions = {}): CardFrameReader {
  const format = opts.format ?? 'auto';
  const idleMs = opts.idleMs ?? CARD_IDLE_MS;
  const debounceMs = opts.debounceMs ?? CARD_DEBOUNCE_MS;
  let buf: number[] = [];
  let framed = false;
  let overflow = false;
  let lastByteAt = -Infinity;
  let lastCard = '';
  let lastCardAt = -Infinity;

  const take = (at: number, out: string[]) => {
    const frame = buf;
    const dropped = overflow;
    buf = [];
    framed = false;
    overflow = false;
    if (dropped || frame.length === 0) return;
    const card = cardFromFrame(frame, format);
    if (!card) return;
    // 同一张卡贴着不动会连着报：每报一次都顺延，拿开超过 1 秒再贴才算新的一次
    const repeat = card === lastCard && at - lastCardAt < debounceMs;
    lastCard = card;
    lastCardAt = at;
    if (!repeat) out.push(card);
  };

  return {
    feed(bytes, at) {
      const out: string[] = [];
      for (const b of bytes) {
        if (format !== 'hex') {
          if (b === STX) {
            buf = [];
            overflow = false;
            framed = true;
            continue;
          }
          if (b === ETX && framed) {
            take(at, out);
            continue;
          }
          if ((b === CR || b === LF) && !framed) {
            take(at, out);
            continue;
          }
        }
        if (buf.length >= MAX_FRAME) overflow = true;
        else buf.push(b);
      }
      lastByteAt = at;
      return out;
    },
    idle(at) {
      const out: string[] = [];
      if ((buf.length > 0 || overflow) && at - lastByteAt >= idleMs) take(at, out);
      return out;
    },
    reset() {
      buf = [];
      framed = false;
      overflow = false;
      lastByteAt = -Infinity;
      lastCard = '';
      lastCardAt = -Infinity;
    },
  };
}
