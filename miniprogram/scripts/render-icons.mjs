// 统一生成小程序全部本地 PNG 图形资源（严禁 SVG 直连，兼容各机型）：
// 1. 底部标签栏图标（src/assets/tab/*.png）：81×81，未选中 #7B7064、选中 #20160F；
// 2. 全站高定 1.6px 细线功能图标（src/assets/icons/*.png，源文件存 assets-src/icons/*.svg）：96×96，单张 < 10KB；
// 3. 东方建筑拱门/汤泉/颂钵/深夜食肆细线暗纹（src/assets/decor/*.png，源文件存 assets-src/decor/*.svg）：单张 < 30KB。
// 改了图形后在仓库根目录执行：node miniprogram/scripts/render-icons.mjs

import { mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const tabOut = join(root, 'src', 'assets', 'tab');
const iconSrcOut = join(root, 'assets-src', 'icons');
const iconOut = join(root, 'src', 'assets', 'icons');
const decorSrcOut = join(root, 'assets-src', 'decor');
const decorOut = join(root, 'src', 'assets', 'decor');

for (const d of [tabOut, iconSrcOut, iconOut, decorSrcOut, decorOut]) {
  mkdirSync(d, { recursive: true });
}

let chromium;
try {
  ({ chromium } = await import('@playwright/test'));
} catch {
  try {
    ({ chromium } = await import('playwright'));
  } catch {
    const req = createRequire(join(process.cwd(), 'package.json'));
    ({ chromium } = req('@playwright/test'));
  }
}

// 1. 底部标签栏 24×24 线稿（stroke-width 1.4）
const TAB_ICONS = {
  home: '<path d="M3.5 10.5 12 4l8.5 6.5"/><path d="M5.5 9v10.5h13V9"/><path d="M10 19.5v-5h4v5"/>',
  trip: '<rect x="4" y="5.5" width="16" height="14.5" rx="2"/><path d="M8 3.5v4M16 3.5v4M4 10h16"/><path d="M8.5 14h3M8.5 17h7"/>',
  member: '<path d="M4 9.5 7.2 5h9.6L20 9.5 12 19.5z"/><path d="M4 9.5h16"/><path d="M9.5 9.5 12 19.5l2.5-10"/>',
  prices: '<rect x="5" y="3.5" width="14" height="17" rx="1.5"/><path d="M8.5 8.5h7M8.5 12h7M8.5 15.5h4"/>',
  guide: '<path d="M3.5 6.5 9 4.5l6 2 5.5-2v13l-5.5 2-6-2-5.5 2z"/><path d="M9 4.5v13M15 6.5v13"/>',
  me: '<circle cx="12" cy="8.5" r="3.6"/><path d="M4.5 20c.9-3.9 4-6 7.5-6s6.6 2.1 7.5 6"/>',
};
const TAB_COLORS = { '': '#7B7064', '-on': '#20160F' };

// 2. 全站高定 1.6px 细线功能图标（24×24 viewBox，透明底）
const ICON_COLORS = {
  wood: '#3B2B1E',
  gold: '#E4C896',
  mint: '#E8F7F2',
  jade: '#2A6B5C',
  dark: '#1F150E',
};

const LINE_ICONS = {
  price: {
    body: '<path d="M4 6h16M4 12h10M4 18h7"/><circle cx="17.5" cy="15.5" r="3.5"/>',
    colors: ['wood'],
  },
  food: {
    body: '<path d="M4 13h16a7 7 0 0 1-14 0z"/><path d="M8 20h8M12 4v3M8.5 5.5v2M15.5 5.5v2"/>',
    colors: ['wood'],
  },
  ticket: {
    body: '<path d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4V8z"/><path d="M14 6v12" stroke-dasharray="2 2"/>',
    colors: ['wood', 'gold'],
  },
  map: {
    body: '<path d="M3 6.5l6-2.5 6 2.5 6-2.5v13.5l-6 2.5-6-2.5-6 2.5V6.5z"/><path d="M9 4v13.5M15 6.5V20"/>',
    colors: ['wood'],
  },
  cs: {
    body: '<path d="M4 13v-1a8 8 0 0 1 16 0v1"/><rect x="2.5" y="13" width="3.5" height="5" rx="1.5"/><rect x="18" y="13" width="3.5" height="5" rx="1.5"/><path d="M18 18a4 4 0 0 1-4 3.5h-2"/>',
    colors: ['wood', 'gold'],
  },
  butler: {
    body: '<path d="M12 3l8 4v5c0 5-3.4 8.5-8 10-4.6-1.5-8-5-8-10V7l8-4z"/><path d="M9.5 12.2l1.8 1.8 3.6-3.8"/>',
    colors: ['gold', 'mint'],
  },
  gift: {
    body: '<rect x="3" y="8" width="18" height="4" rx="1"/><path d="M5 12v8h14v-8M12 8v12"/><path d="M12 8c0-2.5-1.5-4-3-4s-2.5 1-2.5 2.2C6.5 7.5 8 8 12 8zm0 0c0-2.5 1.5-4 3-4s2.5 1 2.5 2.2C17.5 7.5 16 8 12 8z"/>',
    colors: ['wood', 'mint'],
  },
  bill: {
    body: '<path d="M6 3h12v18l-3-2-3 2-3-2-3 2V3z"/><path d="M9 8h6M9 12h6M9 16h4"/>',
    colors: ['wood'],
  },
  car: {
    body: '<path d="M5 16l1.5-6.5A2 2 0 0 1 8.4 8h7.2a2 2 0 0 1 1.9 1.5L19 16"/><rect x="3.5" y="13" width="17" height="5" rx="1.5"/><circle cx="7.5" cy="18" r="1.4"/><circle cx="16.5" cy="18" r="1.4"/>',
    colors: ['wood', 'mint'],
  },
  clock: {
    body: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v4.8l3.2 1.8"/>',
    colors: ['wood'],
  },
  card: {
    body: '<rect x="3" y="6.5" width="18" height="11" rx="2.5"/><path d="M3 10.5h18M7 14h4"/>',
    colors: ['wood', 'jade'],
  },
  calendar: {
    body: '<rect x="3" y="5" width="18" height="15" rx="3"/><path d="M8 3v4M16 3v4M3 10h18"/><path d="M9 15l2 2 4-4"/>',
    colors: ['wood', 'jade'],
  },
  room: {
    body: '<path d="M3 10.5L12 3l9 7.5"/><path d="M5.5 9.5V20h13V9.5"/><path d="M9.5 20v-6h5v6"/>',
    colors: ['wood'],
  },
  recharge: {
    body: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><circle cx="12" cy="12" r="2.6"/><path d="M6.5 9.5h.01M17.5 14.5h.01"/>',
    colors: ['wood'],
  },
  sparkle: {
    body: '<path d="M12 3l1.9 5.3L19.5 10l-5.6 1.7L12 17l-1.9-5.3L4.5 10l5.6-1.7L12 3z"/><path d="M19 16l.8 2.2L22 19l-2.2.8L19 22l-.8-2.2L16 19l2.2-.8L19 16z"/>',
    colors: ['wood', 'gold'],
  },
  compare: {
    body: '<path d="M4 19h16M7 16v-5M12 16V7M17 16v-8"/>',
    colors: ['wood'],
  },
  invite: {
    body: '<circle cx="9.5" cy="8.5" r="3.2"/><path d="M3.5 19a6 6 0 0 1 12 0"/><path d="M18 9v6M15 12h6"/>',
    colors: ['wood'],
  },
  qr: {
    body: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><path d="M14 14h3v3h-3zM20 14v3h-1M14 20h7"/>',
    colors: ['dark', 'gold'],
  },
  phone: {
    body: '<path d="M5 4h4l2 5-2.5 1.5a11 11 0 0 0 5 5L15 13l5 2v4a2 2 0 0 1-2 2A16 16 0 0 1 3 6a2 2 0 0 1 2-2z"/>',
    colors: ['wood'],
  },
  form: {
    body: '<rect x="4" y="3.5" width="16" height="17" rx="2.5"/><path d="M8 8.5h8M8 12.5h8M8 16.5h4.5"/>',
    colors: ['wood'],
  },
  coupon: {
    body: '<path d="M4 9a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v1.5a1.5 1.5 0 0 0 0 3V15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2v-1.5a1.5 1.5 0 0 0 0-3V9z"/><path d="M12 10v4M10 12h4"/>',
    colors: ['wood'],
  },
  fastout: {
    body: '<circle cx="12" cy="12" r="8.5"/><path d="M9 12.5l2 2 4.5-4.5"/>',
    colors: ['mint'],
  },
};

// 3. 东方建筑拱门 / 汤泉 / 颂钵 / 深夜食肆 / 茶器金色细线暗纹（透明底）
const DECORS = {
  'hero-arch-gold': {
    width: 360,
    height: 380,
    viewBox: '0 0 180 190',
    body: `
      <path d="M26 188V84a64 64 0 0 1 128 0v104" stroke="#E4C896" stroke-width="1.15" stroke-opacity="0.9"/>
      <path d="M44 188V88a46 46 0 0 1 92 0v100" stroke="#E4C896" stroke-width="1" stroke-opacity="0.62"/>
      <path d="M64 188V96a26 26 0 0 1 52 0v92" stroke="#E4C896" stroke-width="0.9" stroke-opacity="0.38"/>
      <line x1="16" y1="154" x2="164" y2="154" stroke="#E4C896" stroke-width="0.9" stroke-opacity="0.48"/>
      <line x1="90" y1="20" x2="90" y2="62" stroke="#E4C896" stroke-width="0.8" stroke-opacity="0.42"/>
      <circle cx="90" cy="96" r="6" stroke="#E4C896" stroke-width="0.9" stroke-opacity="0.5"/>
    `,
  },
  'deal-arch-gold': {
    width: 180,
    height: 180,
    viewBox: '0 0 80 80',
    body: `
      <path d="M16 78V38a24 24 0 0 1 48 0v40" stroke="#E4C896" stroke-width="1.4" stroke-opacity="0.9"/>
      <path d="M26 78V40a14 14 0 0 1 28 0v38" stroke="#E4C896" stroke-width="1.1" stroke-opacity="0.55"/>
      <path d="M8 61c12-4 20 4 32 0s20 4 32 0" stroke="#E4C896" stroke-width="1.3" stroke-opacity="0.78"/>
      <path d="M10 70c11-3.5 19 3.5 30 0s19 3.5 30 0" stroke="#E4C896" stroke-width="1.1" stroke-opacity="0.52"/>
    `,
  },
  'deal-bowl-gold': {
    width: 180,
    height: 180,
    viewBox: '0 0 80 80',
    body: `
      <circle cx="40" cy="38" r="24" stroke="#E4C896" stroke-width="1.35" stroke-opacity="0.85"/>
      <circle cx="40" cy="38" r="15" stroke="#E4C896" stroke-width="1.15" stroke-opacity="0.62"/>
      <circle cx="40" cy="38" r="6" stroke="#E4C896" stroke-width="1.1" stroke-opacity="0.48"/>
      <path d="M18 64h44" stroke="#E4C896" stroke-width="1.3" stroke-opacity="0.75"/>
      <path d="M26 70h28" stroke="#E4C896" stroke-width="1" stroke-opacity="0.45"/>
    `,
  },
  'deal-dining-gold': {
    width: 180,
    height: 180,
    viewBox: '0 0 80 80',
    body: `
      <path d="M12 46h56a28 28 0 0 1-56 0z" stroke="#E4C896" stroke-width="1.4" stroke-opacity="0.88"/>
      <path d="M22 46h36" stroke="#E4C896" stroke-width="1" stroke-opacity="0.5"/>
      <path d="M24 70h32" stroke="#E4C896" stroke-width="1.3" stroke-opacity="0.76"/>
      <path d="M40 14v18M28 20v12M52 20v12" stroke="#E4C896" stroke-width="1.25" stroke-opacity="0.68" stroke-linecap="round"/>
    `,
  },
  'deal-tea-gold': {
    width: 180,
    height: 180,
    viewBox: '0 0 80 80',
    body: `
      <path d="M20 34h34v16a17 17 0 0 1-34 0V34z" stroke="#E4C896" stroke-width="1.4" stroke-opacity="0.86"/>
      <path d="M54 38h6a6 6 0 0 1 0 12h-6" stroke="#E4C896" stroke-width="1.3" stroke-opacity="0.75"/>
      <path d="M16 70h44" stroke="#E4C896" stroke-width="1.3" stroke-opacity="0.72"/>
      <path d="M31 14c0 6 4 6 4 12M41 16c0 5 3.5 5 3.5 10" stroke="#E4C896" stroke-width="1.2" stroke-opacity="0.62" stroke-linecap="round"/>
    `,
  },
};

const executablePath = process.env.CHROME_PATH || undefined;
const browser = await chromium.launch(executablePath ? { executablePath } : undefined);

// 生成标签栏图标
const tabPage = await browser.newPage({ viewport: { width: 81, height: 81 }, deviceScaleFactor: 1 });
for (const [name, body] of Object.entries(TAB_ICONS)) {
  for (const [suffix, color] of Object.entries(TAB_COLORS)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="81" height="81" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
    await tabPage.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    const file = join(tabOut, `${name}${suffix}.png`);
    await tabPage.locator('svg').screenshot({ path: file, omitBackground: true });
    console.log('写入', file);
  }
}
await tabPage.close();

// 生成全站 1.6px 细线透明 PNG 图标（96×96，单张 < 10KB）
const iconPage = await browser.newPage({ viewport: { width: 96, height: 96 }, deviceScaleFactor: 1 });
for (const [name, cfg] of Object.entries(LINE_ICONS)) {
  const srcSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#3B2B1E" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${cfg.body}</svg>\n`;
  writeFileSync(join(iconSrcOut, `${name}.svg`), srcSvg);
  for (const cname of cfg.colors) {
    const color = ICON_COLORS[cname];
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 24 24" fill="none" stroke="${color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${cfg.body}</svg>`;
    await iconPage.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
    const file = join(iconOut, `${name}-${cname}.png`);
    await iconPage.locator('svg').screenshot({ path: file, omitBackground: true });
    console.log('写入', file);
  }
}
await iconPage.close();

// 生成金色细线暗纹透明 PNG（单张 < 30KB）
for (const [name, cfg] of Object.entries(DECORS)) {
  const srcSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${cfg.viewBox}" fill="none">${cfg.body}</svg>\n`;
  writeFileSync(join(decorSrcOut, `${name}.svg`), srcSvg);
  const dp = await browser.newPage({ viewport: { width: cfg.width, height: cfg.height }, deviceScaleFactor: 1 });
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${cfg.width}" height="${cfg.height}" viewBox="${cfg.viewBox}" fill="none">${cfg.body}</svg>`;
  await dp.setContent(`<html><body style="margin:0;background:transparent">${svg}</body></html>`);
  const file = join(decorOut, `${name}.png`);
  await dp.locator('svg').screenshot({ path: file, omitBackground: true });
  await dp.close();
  console.log('写入', file);
}

await browser.close();
