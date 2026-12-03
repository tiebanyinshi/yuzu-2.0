// 在本机演示库（yuzu_reqdemo，APP_ENV=development，实例标识 demo）上开真实页面、抓下页面状态
const { chromium } = require('playwright');
const fs = require('fs');
const BASE = process.env.YUZU_DEMO_BASE; // 本机独立演示库的地址，不写进仓库
const SNAP_DIR = process.env.SNAP_DIR || require('path').join(__dirname, 'snaps'); // 快照目录：本机自定，不进仓库
fs.mkdirSync(SNAP_DIR, { recursive: true });

async function open(user = 'xiaozhou', viewport = { width: 1440, height: 900 }) {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport, locale: 'zh-CN', timezoneId: 'Asia/Shanghai' });
  const p = await ctx.newPage();
  await p.goto(BASE + '/login');
  await p.fill('#username', user);
  await p.fill('#password', process.env.YUZU_DEMO_PASSWORD); // 演示账号密码放本机环境变量
  await p.getByRole('button', { name: '登录' }).click();
  await p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 30000 });
  if (new URL(p.url()).pathname === '/') await p.goto(BASE + '/crm');
  await p.waitForTimeout(800);
  return { b, p };
}
/** 像人手一样敲字（新版把 50 毫秒以内的连串认作读卡器） */
async function type(p, text) { for (const ch of text) { await p.keyboard.type(ch); await p.waitForTimeout(95); } }
/** 抓下页面：#root 的 HTML 与当时所有样式表的文字 */
async function snap(p, name) {
  await p.waitForTimeout(400);
  const data = await p.evaluate(() => {
    const css = [];
    for (const sh of document.styleSheets) { try { css.push([...sh.cssRules].map((r) => r.cssText).join('\n')); } catch (e) { /* 跨域的跳过 */ } }
    document.querySelectorAll('input, textarea').forEach((i) => { if (i.type === 'checkbox' || i.type === 'radio') i.toggleAttribute('checked', i.checked); else i.setAttribute('value', i.value); });
    const body = document.body.cloneNode(true);
    body.querySelectorAll('script, noscript, template').forEach((e) => e.remove());
    return { html: body.innerHTML, css: css.join('\n'), w: innerWidth, h: innerHeight, url: location.pathname, whole: true };
  });
  fs.writeFileSync(`${SNAP_DIR}/${name}.json`, JSON.stringify(data));
  await p.screenshot({ path: `${SNAP_DIR}/${name}.png` });
  return data;
}
const testids = (p, prefix) => p.evaluate((pre) => [...document.querySelectorAll(`[data-testid^="${pre}"]`)].map((e) => e.getAttribute('data-testid')), prefix);
module.exports = { open, type, snap, testids, BASE, SNAP_DIR };
