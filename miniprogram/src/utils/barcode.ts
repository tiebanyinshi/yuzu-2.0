// 标准 Code 128C（数字双位压缩模式）一维条形码编码与 Canvas 2D 绘制
// 仅编码偶数位纯数字（奇数位自动前补 0），供核销码整页顶部条形码渲染，可直接被前台扫码枪识别。

const CODE128_PATTERNS: string[] = [
  '212222', '222122', '222221', '121223', '121322', '131222', '122213', '122312', '132212', '221213',
  '221312', '231212', '112232', '122132', '122231', '113222', '123122', '123221', '223211', '221132',
  '221231', '213212', '223112', '312131', '311222', '321122', '321221', '312212', '322112', '322211',
  '212123', '212321', '232121', '111323', '131123', '131321', '112313', '132113', '132311', '211313',
  '231113', '231311', '112133', '112331', '132131', '113123', '113321', '133121', '313121', '211331',
  '231131', '213113', '213311', '213131', '311123', '311321', '331121', '312113', '312311', '332111',
  '314111', '221411', '431111', '111224', '111422', '121124', '121421', '141122', '141221', '112214',
  '112412', '122114', '122411', '142112', '142211', '241211', '221114', '413111', '241112', '134111',
  '111242', '121142', '121241', '114212', '124112', '124211', '411212', '421112', '421211', '212141',
  '214121', '412121', '111143', '111341', '131141', '114113', '114311', '411113', '411311', '113141',
  '114131', '311141', '411131', '211412', '211214', '211232', '2331112',
];

const START_C = 105;
const STOP_CODE = 106;

/** 将数字串编码为黑白条模块宽度数组（偶数索引为黑条，奇数索引为白空） */
export function encodeCode128C(rawDigits: string): number[] {
  const clean = rawDigits.replace(/\D/g, '');
  if (!clean) return [];
  const padded = clean.length % 2 === 0 ? clean : '0' + clean;
  const codes: number[] = [START_C];
  let checksum = START_C;
  let pos = 1;
  for (let i = 0; i < padded.length; i += 2) {
    const val = parseInt(padded.slice(i, i + 2), 10);
    codes.push(val);
    checksum += val * pos;
    pos += 1;
  }
  codes.push(checksum % 103);
  codes.push(STOP_CODE);

  const widths: number[] = [];
  for (const c of codes) {
    const pat = CODE128_PATTERNS[c] || '';
    for (let j = 0; j < pat.length; j++) {
      widths.push(Number(pat[j]));
    }
  }
  return widths;
}

export interface Barcode2DContext {
  fillStyle: unknown;
  fillRect(x: number, y: number, w: number, h: number): void;
}

/** 在微信小程序 Canvas 2D 上绘制清晰的一维条形码 */
export function drawBarcode(
  ctx: Barcode2DContext,
  digits: string,
  width: number,
  height: number,
  fgColor = '#1D1915',
  bgColor = '#FFFFFF',
): void {
  const widths = encodeCode128C(digits);
  ctx.fillStyle = bgColor;
  ctx.fillRect(0, 0, width, height);
  if (!widths.length) return;

  const quiet = 8;
  const totalModules = widths.reduce((sum, w) => sum + w, 0) + quiet * 2;
  const unit = width / totalModules;
  let x = quiet * unit;
  ctx.fillStyle = fgColor;

  for (let i = 0; i < widths.length; i++) {
    const w = widths[i]! * unit;
    if (i % 2 === 0) {
      ctx.fillRect(x, 0, Math.max(1, w), height);
    }
    x += w;
  }
}
