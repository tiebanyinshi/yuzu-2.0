import { clockTextOf } from './business-date';
import { encode } from 'uqr';
import type { CupLabels } from './dining';
import { pickupLabel } from './dining-meals';
import type { LabelPaper } from './label-paper';

export function supportsTouchillPaper(paper: LabelPaper) {
  return (paper.widthMm === 40 && paper.heightMm === 30) || (paper.widthMm === 50 && paper.heightMm === 70);
}

export interface PrintBitmap {
  width: number;
  height: number;
  bytes: Uint8Array;
}

function brandMark(width: number, base64: string): PrintBitmap {
  const bytes = Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
  return { width, height: (bytes.length * 8) / width, bytes };
}

// 新版汤崎品牌标志（VI 竖排「汤崎」原矢量 + 下方几何「TANGQI」字标），用于标签、结账单与饮品扫码页。
export const touchillMarkVector = {
  box: [0, 0, 302.489, 384] as readonly [number, number, number, number],
  paths: [
    'M103.3 35.88C103.91 34.11 104.49 29.89 104.61 29.37C105.07 27.41 103.38 25.97 101.95 26C71.75 26.67 43.88 25.3 14.24 20.25C11.77 19.82 8.27 22.22 9.83 26.14C10.47 27.76 13.29 34.2 14.41 36.81C15.52 39.41 18.04 41.05 20.86 40.96C43.81 40.2 71.49 39.58 98.04 39.58C100.43 39.58 102.51 38.15 103.3 35.88Z',
    'M35.51 68.36C62.05 68.36 89.73 68.97 112.68 69.73C115.5 69.83 118.02 68.18 119.14 65.59C120.25 62.98 123.07 56.53 123.71 54.91C125.28 50.99 121.77 48.6 119.31 49.02C89.66 54.08 61.79 55.44 31.59 54.78C30.17 54.74 28.48 56.19 28.94 58.14C29.06 58.66 29.63 62.89 30.24 64.66C31.03 66.92 33.12 68.36 35.51 68.36Z',
    'M101.95 83.63C71.75 84.3 43.88 82.94 14.24 77.88C11.78 77.46 8.27 79.85 9.83 83.77C10.47 85.39 13.29 91.83 14.41 94.44C15.52 97.04 18.05 98.69 20.86 98.59C43.81 97.83 71.49 97.21 98.04 97.21C100.43 97.21 102.51 95.78 103.3 93.52C103.92 91.75 104.49 87.52 104.61 87C105.07 85.05 103.38 83.6 101.95 83.63Z',
    'M292.82 32.03C292.34 29.72 289.91 28.44 288.07 28.8C267.52 32.85 221.48 35.28 184.81 36.41L231.92 18.67C240.46 18.72 247.01 18.8 249.92 18.9C252.43 18.98 254.58 17.46 255.68 15.2C256.83 12.82 259.06 7.46 259.76 5.68C261.14 2.18 258.02 0 255.83 0.43C239.1 3.72 218.97 5.09 193.97 5.09C168.98 5.09 148.84 3.72 132.11 0.43C129.93 0 126.84 2.16 128.18 5.68C128.88 7.52 130.98 12.6 132.27 15.2C133.38 17.45 135.51 18.98 138.02 18.9C145.03 18.66 172.92 18.55 199.31 18.57L143.44 37.27L143.44 37.27C142.2 37.64 141.03 38.91 141.45 40.56C141.79 41.88 142.15 42.81 142.77 44.6C143.57 46.9 145.68 48.34 148.09 48.34C155.25 48.34 166.43 48.39 179.4 48.47C164.58 74.81 132.07 96.28 109.33 103.99C107.14 104.73 106.34 108.89 109.75 110.7L119.25 115.43C121.55 116.58 123.84 115.48 126.19 114.5C149.5 104.8 186.28 75.34 199.53 48.6C209.56 48.69 219.94 48.78 229.91 48.88C216.5 75.04 193.01 96.32 170.4 103.99C168.21 104.73 167.4 108.89 170.81 110.7L180.31 115.43C182.62 116.58 184.93 115.63 187.26 114.5C209.84 103.61 237.94 75.52 249.94 49.13C260.41 49.27 269.57 49.42 276.22 49.59C274.29 93.38 252.2 101.97 241.43 101.97C230.53 101.97 225.72 99.77 223.79 99.42C221.78 99.08 218.92 101.03 220.19 104.23C220.72 105.55 223.02 110.81 223.93 112.93C224.83 115.05 226.89 116.31 229.19 116.31C233.3 116.31 235.7 116.31 237.07 116.29C237.15 116.29 237.23 116.31 237.31 116.31C237.39 116.31 237.46 116.31 237.53 116.31C237.95 116.31 238.34 116.28 238.75 116.26C238.81 116.26 238.83 116.26 238.83 116.26C261.71 115.59 272.02 106.01 279.45 97.26C292.66 81.72 294.37 33.03 292.83 32.03C292.83 32.03 292.82 32.03 292.82 32.03Z',
    'M87.32 263.01C83.76 263.09 80.32 263.14 76.97 263.16C77.78 249.86 79.03 220.08 80.73 208.65C81.17 205.65 79.57 202.78 76.89 201.35C74.2 199.91 67.57 196.29 65.89 195.45C61.84 193.41 58.63 196.99 59.17 199.62C62.23 214.64 63.48 245.99 64.09 263.06C55.72 262.89 47.74 262.46 39.65 261.74C40.46 250.32 41.66 230.61 43.26 219.85C43.7 216.85 42.1 213.99 39.42 212.55C36.74 211.12 30.1 207.5 28.42 206.65C24.37 204.61 21.16 208.19 21.7 210.82C24.52 224.66 25.8 245.77 26.46 260.33C19.95 259.51 13.21 258.5 5.97 257.26C3.51 256.84 0 259.23 1.56 263.15C2.21 264.77 5.03 270.42 6.14 273.03C7.26 275.63 9.78 277.27 12.6 277.18C35.54 276.42 56.87 275.8 83.41 275.8C85.8 275.8 87.88 274.37 88.67 272.1C89.29 270.33 89.86 266.9 89.98 266.38C90.44 264.43 88.75 262.98 87.32 263.01Z',
    'M114.36 212.55C111.67 211.12 105.04 207.5 103.36 206.65C99.31 204.61 96.1 208.19 96.64 210.82C100.32 228.88 101.38 259.33 101.85 271.43C101.91 272.96 103.07 274.85 105.21 274.59C106.88 274.39 107.45 274.21 109.62 273.56C112.09 272.83 113.82 270.83 114.07 268.28C114.84 260.27 116.22 233.18 118.19 219.85C118.64 216.85 117.03 213.98 114.36 212.55Z',
    'M212.42 216.16C203.43 216.16 192.88 216.03 182.22 215.76C186.72 212.88 192.28 209.07 198.36 204.34C200.72 202.5 202.88 200.81 204.89 199.25L218.91 199.25C221.32 200.81 224.13 202.5 226.48 204.34C232.56 209.06 238.24 212.87 242.89 215.76C232.14 216.03 221.48 216.16 212.42 216.16M297.8 212.05C291.02 213.38 278.3 214.36 263.82 215.03C256.39 210.45 246.03 203.88 240.63 199.53C240.54 199.45 240.45 199.36 240.36 199.29C256.08 199.33 268.52 199.41 271.99 199.53C274.09 199.6 275.98 198.37 276.8 196.43C277.64 194.49 279.74 189.68 280.22 188.47C281.39 185.54 278.76 183.71 276.93 184.07C264.42 186.53 242.57 187.71 219.19 187.93C221.16 186.29 222.44 185.12 223.06 184.37C224.29 182.87 223.87 180.78 221.38 180.1C217.54 179.06 213.5 177.86 210.71 177.01C208.59 176.37 206.31 177.09 205 178.81C203.48 180.78 200.56 184.12 196.9 187.86C175.66 187.51 156.25 186.34 144.73 184.07C142.9 183.71 140.27 185.54 141.44 188.47C141.92 189.68 144.02 194.49 144.86 196.43C145.68 198.37 147.57 199.6 149.67 199.53C153.37 199.4 167.29 199.32 184.5 199.28C184.4 199.36 184.31 199.45 184.21 199.53C178.81 203.88 168.45 210.45 161.02 215.03C146.55 214.36 133.82 213.38 127.04 212.05C125.11 211.67 122.35 213.6 123.58 216.68C124.09 217.95 126.3 223.01 127.17 225.05C128.05 227.09 130.03 228.39 132.24 228.31C140.75 228.03 217.72 227.96 262.13 228.09C262.62 240.2 263.13 268.91 262.42 274.39C261.93 278.13 260.79 280.83 253.42 281.46C250.11 281.74 240.67 281.93 229.62 281.54C220.46 280.79 211.17 279.68 200.28 277.82C198.28 277.48 195.41 279.43 196.69 282.63C197.22 283.95 199.51 289.21 200.42 291.33C201.33 293.45 203.39 294.72 205.68 294.72C214.07 294.72 219.19 294.67 230.03 294.67C233.32 294.7 236.38 294.73 238.43 294.73C241.72 294.73 244.89 294.7 248.17 294.64C258.66 294.42 264.66 293.81 270.32 290.95C276.2 287.98 279.39 283.07 279.56 276.75C279.73 270.7 279.6 240.71 279.66 228.16C286.25 228.21 290.86 228.26 292.6 228.31C294.81 228.39 296.79 227.09 297.67 225.05C298.54 223.01 300.75 217.95 301.26 216.68C302.49 213.6 299.73 211.67 297.8 212.05Z',
    'M225.54 260.35L157.6 260.35C157.6 260.34 157.6 260.34 157.6 260.33L157.6 249.88L159.08 249.88L225.54 249.88L225.54 260.35M228.16 272.14C229.85 272.13 232.71 271.75 234.16 271.32C236.16 270.73 237.56 269.11 237.76 267.05C238.39 260.58 239.34 253.54 240.94 242.77C241.3 240.35 241.3 239.12 238.65 237.72C236.13 236.4 231.22 234.28 229.32 233.75C225.78 232.78 223.56 234.98 223.88 237.12C223.93 237.45 223.98 237.75 224.03 238.06L166.6 238.06C158.63 237.88 150.34 236.5 146.5 235.77C146.04 235.68 145.56 235.66 145.12 235.71C142.84 235.76 141.35 237.89 141.56 239.63C143.44 254.55 143.94 265.23 143.69 275.4C143.66 276.67 144.7 278.17 146.48 278.02C148 277.9 150.59 277.2 152.51 276.4C154.44 275.6 155.9 274.2 156.17 272.18L228.16 272.18L228.16 272.14Z',
    'M 15.08 338.68 L 2 338.68 L 2 330.73 L 37.16 330.73 L 37.16 338.68 L 24.08 338.68 L 24.08 376.73 L 15.08 376.73 Z',
    'M 64.25 330.73 L 74.06 330.73 L 91.01 376.73 L 81.48 376.73 L 78.08 367.36 L 60.24 367.36 L 56.84 376.73 L 47.3 376.73 Z M 62.58 359.95 L 75.74 359.95 L 69.16 340.77 Z',
    'M 106.87 330.73 L 116.01 330.73 L 136.67 361.51 L 136.67 330.73 L 145.67 330.73 L 145.67 376.73 L 136.53 376.73 L 115.87 345.95 L 115.87 376.73 L 106.87 376.73 Z',
    'M 204.78 341.14 C 200.46 334.19 192.83 329.95 184.65 329.95 C 171.62 329.95 160.9 340.69 160.9 353.74 C 160.9 366.78 171.62 377.52 184.65 377.52 C 196.43 377.52 206.52 368.73 208.16 357.05 L 208.16 352.81 L 184.98 352.81 L 184.98 360.67 L 197.78 360.67 C 195.27 365.81 190.18 369.05 184.65 369.05 C 176.56 369.05 169.91 362.13 169.91 353.74 C 169.91 345.34 176.56 338.43 184.65 338.43 C 189.72 338.43 194.46 341.15 197.15 345.62 Z',
    'M 247.11 369.05 C 255.45 369.05 261.83 362.67 261.83 353.74 C 261.83 344.79 255.45 338.42 247.11 338.42 C 238.83 338.42 232.38 344.79 232.38 353.74 C 232.38 362.67 238.83 369.05 247.11 369.05 M 223.39 353.74 C 223.39 339.93 233.57 329.94 247.11 329.94 C 260.71 329.94 270.9 339.93 270.9 353.74 C 270.9 367.6 260.77 377.52 247.11 377.52 C 233.51 377.52 223.39 367.6 223.39 353.74',
    'M 250.15 364.41 L 255.72 359.28 L 275.57 379.13 L 268.66 382.25 Z',
    'M 291.49 376.73 L 300.48 376.73 L 300.48 330.73 L 291.49 330.73 Z',
  ] as readonly string[],
};

const smallMark = brandMark(
  40,
  'AABwAcAAAH//wAAAP/+Af/gB8AA//A/AfjAAH//+AAEP//4P/wHDjg//A4cMAAAHDgwgAA4eDH/8HDgcP/x4eDgAAfHn8AADw8fgAAAAAwAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAABAAAAAQOAgAAB//+ADAD//wEOQBw4AY5v+B/xznf///HOcAADgcxh//GBjGH/8YGMYYAxj8xh//GP/2H/4Yf+AQABgAAAA/+AAAAD/wAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAPjDI8HjIOOiIiMh46YCMyGi5nIzIfJiY2MjEiPB8wAAAAAQ',
);
export const touchillMark = brandMark(
  72,
  'AAAAAfAAAPwAAAAAAf////wAAAAAAf////gAAAAAAf////gAAAAAAH////AAP4AAAAAP+AAAH///gAB/wAAAH///gAP+AAH8H///gB/////8D///AD/////8AAAAAD/////8AAAACB/////8AAA//AA+A+B4Af//+AB8B8B4Af//+AD8B8B4Af//8AD4D4B4AAAH4AHwH4B4AAAAAAPgPwB4EAAAAAfAPgDwP/wAAB+AfADwH///gD8B+AHwH///gP4D8APgD///gfwP4AfgAAAAB/AfwA/AAAAAP+B/j/+AAAAAP4D+B/8AAAAAHgB8B/wAAAAABAAQA4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA8AAAAAAAACAA+ABAAAAAAD/////gAAAAAD/////AAAEAAD/////AAAPAAAAfD8AAAAPgAAA+A+AABwPhwAD8AfgAB8Hh8wH4APwGB8Hh9//////+A8Hh8//////+A8Hh8//////+A8Hg8AAAAAPgA8Hg8AAABgPAA8Hg8D///4PAA8Hg8D///4PAA8Hg8D///4PAA8Hg8DwAB4PAA8Hg4DwAA4PAe8HA4DwAB4PAf//44D///4PAf//44D///wPAf//44D///gPAP4AAADAAAAPAAAAAAAAB/AfAAAAAAAAB///AAAAAAAAB//+AAAAAAAAA//4AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAf4CAIEA8AHgGf4HAcOD+AfwGHAHgeOHnA84GDAPgfOGDAwcGDANgfOOABwMGDAdwduOPhgMGDAYwd+OPxgMGDAfwc+OPhwsGDA/4ceHDg48GDAwYceD/A/4GDAwccOB+Af8GAAAAAAAQACGAAAAAAAAAAAAA',
);

function drinkCode(url: string, small: boolean): PrintBitmap {
  const matrix = encode(url, { ecc: 'M', border: 0 });
  const scale = Math.floor((small ? 74 : 111) / matrix.size);
  const height = matrix.size * scale;
  const width = Math.ceil(height / 8) * 8;
  const bytes = new Uint8Array((width / 8) * height);
  for (let row = 0; row < height; row++) {
    for (let col = 0; col < height; col++) {
      if (matrix.data[Math.floor(row / scale)]![Math.floor(col / scale)]) {
        const offset = (row * width) / 8 + (col >> 3);
        bytes[offset] = bytes[offset]! | (128 >> (col % 8));
      }
    }
  }
  return { width, height, bytes };
}

type LabelPart =
  | { kind: 'ink'; left: number; top: number; width: number; height: number; reverse: boolean }
  | { kind: 'image'; left: number; top: number; image: PrintBitmap }
  | { kind: 'text'; left: number; top: number; content: string; scale: number; height: number; number: boolean; white: boolean; width: number };

function clean(value: string) {
  return value
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replaceAll('"', '”')
    .replaceAll('\\', '／')
    .trim();
}

function dots(content: string) {
  return Array.from(content).reduce((width, char) => width + (char.codePointAt(0)! < 128 ? 12 : 24), 0);
}

function linesOf(value: string, limit: number) {
  const lines: string[] = [];
  let row = '';
  for (const char of value) {
    if (dots(row + char) > limit) {
      lines.push(row);
      row = '';
    }
    row += char;
  }
  if (row) lines.push(row);
  return lines;
}

export function cupDestination(data: Pick<CupLabels, 'orderNo' | 'pickupNo' | 'where' | 'deliverRoom'>) {
  const location = clean(data.where);
  const room = clean(data.deliverRoom ?? '');
  const table = location.startsWith('桌 ') ? location.slice(2).trim() : '';
  const pickup = data.pickupNo == null ? '' : pickupLabel(data.pickupNo);
  if (table) {
    const serial = clean(data.orderNo).split('-').pop();
    return { head: table, kind: '桌台', place: serial ? '单号 ' + serial : location };
  }
  if (room) return { head: room, kind: '房间', place: location || '房 ' + room };
  return { head: pickup || clean(data.orderNo), kind: pickup ? '取餐' : '单号', place: location || clean(data.orderNo) };
}

export function touchillCup(data: CupLabels, item: CupLabels['labels'][number], paper: LabelPaper, timeZone: string) {
  if (!supportsTouchillPaper(paper)) return null;
  const small = paper.widthMm === 40;
  const width = small ? 320 : 384;
  const height = paper.heightMm * 8;
  const parts: LabelPart[] = [];
  const text = (left: number, top: number, content: string, scale = 1, tall = scale, number = false, white = false) =>
    parts.push({ kind: 'text', left, top, content, scale, number, white, width: dots(content) * scale, height: tall * (number ? 20 : 24) });
  const rule = (left: number, top: number, width: number, height: number, reverse = false) => parts.push({ kind: 'ink', left, top, width, height, reverse });
  const when = clockTextOf(data.createdAt, timeZone);
  const { head, place } = cupDestination(data);
  const seq = item.seq + '/' + data.total;
  const drink = clean(item.name);
  const notes = linesOf(clean(item.note), small ? 204 : 336);
  const names = linesOf(drink, small ? 288 : 336);
  const headRows = linesOf(head, small ? 120 : 216);
  if (!head || headRows.length > 2 || names.length !== 1 || notes.length > 2 || dots(place) > (small ? 204 : 216) || dots(seq) > 108) return null;
  const badge = small ? ([12, 10, 128, 52] as const) : ([16, 44, 240, 88] as const);
  const [left, top, badgeWidth, badgeHeight] = badge;
  const numeric = /^[A-Za-z0-9-]+$/.test(head);
  const scale = Math.min(small ? 2 : 3, Math.floor((badgeWidth - 8) / dots(head)));
  const tall = small ? (numeric ? 2 : 1) : 3;
  if (headRows.length === 1) text(left + Math.floor((badgeWidth - dots(head) * scale) / 2), top + Math.floor((badgeHeight - tall * (numeric ? 20 : 24)) / 2), head, scale, tall, numeric, true);
  else headRows.forEach((row, index) => text(left + Math.floor((badgeWidth - dots(row)) / 2), top + (small ? 2 : 20) + index * 24, row, 1, 1, numeric, true));
  rule(left, top, badgeWidth, badgeHeight, true);
  parts.push({ kind: 'image', left: small ? 268 : 292, top: small ? 10 : 42, image: small ? smallMark : touchillMark });
  text(small ? 144 : 16, small ? 10 : 152, '小天使水吧');
  text(small ? 144 : 308, small ? 40 : 154, when, 1, 1, true);
  rule(small ? 12 : 16, small ? 70 : 195, small ? 296 : 352, 3);
  const nameScale = dots(drink) * 2 <= (small ? 288 : 336) ? 2 : 1;
  text(small ? 14 : 16, small ? 80 : 230, drink, nameScale, 2);
  notes.forEach((note, index) => text(small ? 14 : 16, (small ? 132 : 324) + (notes.length === 1 ? 8 : 0) + index * 26, note));
  const shared = dots(place) + dots(seq) + 12 <= 204;
  if (!small || shared) for (let pos = small ? 14 : 16; pos < (small ? 210 : 360); pos += 16) rule(pos, small ? 186 : 386, 8, 2);
  if (small) {
    if (!shared && notes.length === 2) return null;
    text(14, shared ? 201 : 166, place);
    text(218 - dots(seq), 201, seq, 1, 1, true);
  } else {
    text(16, 416, place);
    text(16, 475, '杯序');
    text(82, 464, seq, dots(seq) <= 72 ? 2 : 1, 2, true);
  }
  if (item.drinkUrl && /^https:\/\/[!-~]{1,72}$/.test(item.drinkUrl)) {
    const image = drinkCode(item.drinkUrl, small);
    parts.push({ kind: 'image', left: Math.floor((small ? 272 : 307) - image.height / 2), top: Math.floor((small ? 184 : 464) - image.height / 2), image });
  }
  return { width, height, parts };
}
