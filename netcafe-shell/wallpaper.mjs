// 只用仓库中汤崎的水纹和字标，按原笔画组合，无额外字体依赖。
import { readFile, writeFile } from 'node:fs/promises';
const {
  logotype,
  patterns: { ripple },
} = JSON.parse(await readFile(new URL('../brand/concept-film/film/assets/brand.json', import.meta.url), 'utf8'));
const strokes = (paths) => paths.map((p) => `<path d="${p.d}"/>`).join('');
const ribbon = strokes(ripple.strokes);
const logo = strokes([...logotype.water, ...logotype.tang, ...logotype.shan, ...logotype.qi]);
export const wallpaper = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 2560 1440" width="2560" height="1440">
<defs><linearGradient id="sea" x2="0" y2="1"><stop stop-color="#142f38"/><stop offset="1" stop-color="#44666b"/></linearGradient></defs>
<path fill="url(#sea)" d="M0 0h2560v1440H0z"/>
<g transform="translate(-95 380) scale(1.65)" fill="#f0daba" opacity=".17">${ribbon}</g>
<g transform="translate(1114 480) scale(1.1)" fill="#f7f4e9">${logo}</g>
</svg>`;
await writeFile(new URL('dist/Tangqi.svg', import.meta.url), wallpaper);
if (process.argv.includes('--png')) {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 2560, height: 1440 } });
    await page.setContent('<style>body{margin:0}</style>' + wallpaper);
    await page.screenshot({ path: 'dist/Tangqi.png' });
  } finally {
    await browser.close();
  }
}
