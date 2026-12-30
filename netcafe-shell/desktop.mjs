// 专业版原生桌面。原画与应用字标分层排版，图标由 Windows 的真实快捷方式加载。
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { chromium } from 'playwright';

const output = new URL('./dist/desktop/', import.meta.url);
await mkdir(output, { recursive: true });
const background = await readFile(new URL('./desktop/moon-pool.png', import.meta.url));
const { mark, ripple } = JSON.parse(await readFile(new URL('../src/client/features/netcafe/seat-art.json', import.meta.url), 'utf8'));
const paths = (art) => art.paths.map((d) => `<path d="${d}"/>`).join('');
const waves = paths(ripple);

// 图标为 16 到 256 的七层原生 ICO，左下角给 Windows 快捷方式箭头留空。
function icon(game) {
  const shape = game
    ? `<path d="M48 150 67 98Q77 70 109 82Q128 90 147 82Q179 70 189 98L208 150Q217 182 193 186Q180 187 159 161H97Q76 187 63 186Q39 182 48 150Z" fill="#14383e"/>
       <path d="M86 107v31m-15-15h30" stroke="#ffedc9" stroke-width="10" stroke-linecap="round"/>
       <circle cx="174" cy="113" r="8" fill="#ffedc9"/><circle cx="155" cy="133" r="8" fill="#ffedc9"/>`
    : `<g fill="none" stroke="#f4dfb2" stroke-width="8">
       <circle cx="127" cy="128" r="72"/>
       <ellipse cx="127" cy="128" rx="34" ry="72"/>
       <path d="M55 128H199M69 86Q126 116 185 86M69 170Q126 140 185 170"/></g>
       <circle cx="181" cy="80" r="21" fill="#18444b"/><circle cx="181" cy="80" r="15" fill="#ffdb9c"/>`;
  const top = game ? '#fff4dc' : '#2a6061';
  const bottom = game ? '#d3a870' : '#0a262e';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 256 256">
    <defs><linearGradient id="surface" x1="0" y1="0" x2=".42" y2="1"><stop stop-color="${top}"/><stop offset="1" stop-color="${bottom}"/></linearGradient>
    <clipPath id="bounds"><rect x="9" y="9" width="238" height="238" rx="62"/></clipPath></defs>
    <rect x="7" y="9" width="242" height="242" rx="63" fill="#03171b" opacity=".36"/>
    <rect x="9" y="9" width="238" height="238" rx="62" fill="url(#surface)" stroke="#eddcb9" stroke-width="3"/>
    <g clip-path="url(#bounds)"><g fill="${game ? '#fbefd3' : '#639090'}" opacity=".31" transform="translate(-35 170) scale(.2)">${waves}</g></g>
    ${shape}</svg>`;
}

function ico(layers) {
  const head = Buffer.alloc(6 + 16 * layers.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(layers.length, 4);
  let offset = head.length;
  layers.forEach(({ size, png }, i) => {
    const start = 6 + i * 16;
    head[start] = head[start + 1] = size % 256;
    head.writeUInt16LE(1, start + 4);
    head.writeUInt16LE(32, start + 6);
    head.writeUInt32LE(png.length, start + 8);
    head.writeUInt32LE(offset, start + 12);
    offset += png.length;
  });
  return Buffer.concat([head, ...layers.map((l) => l.png)]);
}

// 使用 Windows 支持的无压缩真彩色 BMP。每行 BGR，底行先写入。
function bitmap(width, height, rgb) {
  const stride = (width * 3 + 3) & ~3;
  const bmp = Buffer.alloc(54 + stride * height);
  bmp.write('BM');
  bmp.writeUInt32LE(bmp.length, 2);
  bmp.writeUInt32LE(54, 10);
  bmp.writeUInt32LE(40, 14);
  bmp.writeInt32LE(width, 18);
  bmp.writeInt32LE(height, 22);
  bmp.writeUInt16LE(1, 26);
  bmp.writeUInt16LE(24, 28);
  bmp.writeUInt32LE(stride * height, 34);
  for (let y = 0; y < height; y++) {
    let p = 54 + (height - 1 - y) * stride;
    for (let x = 0; x < width; x++) {
      const i = 4 * (y * width + x);
      bmp[p++] = rgb[i + 2];
      bmp[p++] = rgb[i + 1];
      bmp[p++] = rgb[i];
    }
  }
  return bmp;
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.setContent('<style>*{margin:0}body{overflow:hidden}</style><canvas></canvas>');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="2560" height="1440" viewBox="0 0 2560 1440">
    <g fill="#fae8c8" transform="translate(655 532) scale(.57)">${paths(mark)}</g>
    <g fill="#e7cb9d" opacity=".88" transform="translate(692 744) scale(.060)">${waves}</g></svg>`;
  const image = 'data:image/png;base64,' + background.toString('base64');
  async function draw(width, height, vector, base) {
    await page.setViewportSize({ width, height });
    await page.evaluate(
      async ({ width, height, vector, base }) => {
        const canvas = document.querySelector('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        ctx.imageSmoothingQuality = 'high';
        for (const src of [base, 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(vector)]) {
          if (!src) continue;
          const img = new Image();
          img.src = src;
          await img.decode();
          ctx.drawImage(img, 0, 0, width, height);
        }
      },
      { width, height, vector, base },
    );
    return page.screenshot({ omitBackground: true });
  }
  for (const [name, game] of [
    ['Library', true],
    ['Browser', false],
  ]) {
    const layers = [];
    for (const size of [16, 24, 32, 48, 64, 128, 256]) layers.push({ size, png: await draw(size, size, icon(game)) });
    await writeFile(new URL('Tangqi' + name + '.ico', output), ico(layers));
    await writeFile(new URL('Tangqi' + name + '.png', output), layers.at(-1).png);
  }
  for (const [width, height] of [
    [1920, 1080],
    [2560, 1440],
  ]) {
    const png = await draw(width, height, svg, image);
    await writeFile(new URL('Tangqi-' + width + '.png', output), png);
    if (width === 2560) {
      const data = await page.evaluate(() => {
        const ctx = document.querySelector('canvas').getContext('2d');
        const bytes = ctx.getImageData(0, 0, 2560, 1440).data;
        let str = '';
        for (let i = 0; i < bytes.length; i += 32768) str += String.fromCharCode(...bytes.subarray(i, i + 32768));
        return btoa(str);
      });
      await writeFile(new URL('TangqiMoon.bmp', output), bitmap(width, height, Buffer.from(data, 'base64')));
    }
  }
} finally {
  await browser.close();
}
