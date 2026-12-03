// 本机检查评审页：每条卡片每一步截一张「改后」，收集脚本报错；node check.js <outdir> [id ...]
const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const [out, ...only] = process.argv.slice(2);
  fs.mkdirSync(out + '/_after', { recursive: true });
  const b = await chromium.launch();
  const p = await b.newPage({ viewport: { width: 1600, height: 1000 } });
  const errs = [];
  p.on('pageerror', (e) => errs.push('pageerror ' + e.message));
  p.on('console', (m) => { if (m.type() === 'error') errs.push('console ' + m.text()); });
  await p.goto(`http://127.0.0.1:${process.env.PORT || 8099}/_test.html`);
  await p.waitForTimeout(1500);
  const ids = await p.evaluate(() => [...PAGES.map((x) => [x.id, x.states.length]), ...ITEMS.map((x) => [x.id, x.steps.length])]);
  for (const [id, n] of ids) {
    if (only.length && !only.includes(id)) continue;
    await p.evaluate((i) => document.getElementById(i).scrollIntoView(), id);
    await p.waitForTimeout(900);
    for (let s = 0; s < n; s++) {
      if (n > 1) await p.click(`#${id} [data-step="${s}"]`); // 只有一步时没有步骤按钮
      await p.waitForTimeout(700);
      const el = await p.$(`#${id} ${id.startsWith('pg-') ? '.pgv' : '.screen.after'}`); // 页面块连图下清单一起截
      try { await el.screenshot({ path: `${out}/_after/${id}-${s + 1}.png`, animations: 'disabled', timeout: 20000 }); } catch (e) { errs.push(`截图失败 ${id} 第 ${s + 1} 步：${e.message.split('\n')[0]}`); }
    }
    if (only.length) { const c = await p.$(`#${id}`); await c.screenshot({ path: `${out}/_after/${id}-card.png` }); }
  }
  console.log(JSON.stringify(errs.slice(0, 20), null, 1));
  await b.close();
})();
