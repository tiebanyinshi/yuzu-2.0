/* I01 外接客显（iPad）：待机轮播宣发；收银滴了结账手牌就显示右栏那份小票；结清后显示实收和开票码 */
(() => {
  /** 示意用的二维码图样：25×25，画法照柚子的二维码部件（圆角小方块 + 三个圆角定位框）；随机填的，扫不出东西。I20 结账单上是同一个图样 */
  function demoQr(cls, module = '#1c231f', eye = '#24493a') {
    const N = 25; let s = 20261202;
    const rnd = () => { s = (Math.imul(s, 1103515245) + 12345) >>> 0; return s / 4294967296; };
    const inEye = (x, y) => (x < 8 && y < 8) || (x >= N - 8 && y < 8) || (x < 8 && y >= N - 8);
    const R = 0.28;
    const cell = (x, y) => `M${x + R},${y}h${1 - 2 * R}a${R},${R} 0 0 1 ${R},${R}v${1 - 2 * R}a${R},${R} 0 0 1 -${R},${R}h-${1 - 2 * R}a${R},${R} 0 0 1 -${R},-${R}v-${1 - 2 * R}a${R},${R} 0 0 1 ${R},-${R}z`;
    let d = '';
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      if (inEye(x, y)) continue;
      let on;
      if (x >= 16 && x <= 20 && y >= 16 && y <= 20) on = Math.max(Math.abs(x - 18), Math.abs(y - 18)) !== 1;
      else if (y === 6) on = x % 2 === 0;
      else if (x === 6) on = y % 2 === 0;
      else on = rnd() < 0.5;
      if (on) d += cell(x, y);
    }
    const eyes = [[0, 0], [N - 7, 0], [0, N - 7]].map(([x, y]) => `<rect x="${x + 0.5}" y="${y + 0.5}" width="6" height="6" rx="1.8" fill="none" stroke="${eye}" stroke-width="1"/><rect x="${x + 2}" y="${y + 2}" width="3" height="3" rx="0.9" fill="${eye}"/>`).join('');
    return `<svg viewBox="-2 -2 ${N + 4} ${N + 4}" class="${cls}" role="img" aria-label="开票二维码（示意）"><rect x="-2" y="-2" width="${N + 4}" height="${N + 4}" fill="#fff"/><path d="${d}" fill="${module}"/>${eyes}</svg>`;
  }
  /** 红米平板横放（16:10），和 1440×900 一样比例，整屏都用 */
  const screen = (k) => k.q('.yz-body > div');
  /** 侧栏顶上那个柚子标志（真实页面里的 SVG） */
  const LOGO = '<svg viewBox="0 0 64 64" aria-hidden="true" style="width:96px;height:96px"><rect width="64" height="64" rx="18" fill="var(--color-pine)"></rect><circle cx="32" cy="27" r="12" fill="var(--color-yuzu)"></circle><path d="M12 41c4.5-3.2 8.8-3.2 13.3 0s8.8 3.2 13.4 0 8.8-3.2 13.3 0" fill="none" stroke="var(--color-paper)" stroke-width="4" stroke-linecap="round"></path><path d="M17 50c3.7-2.6 7.3-2.6 11 0s7.3 2.6 11 0 7.3-2.6 8-2" fill="none" stroke="var(--color-paper)" stroke-opacity=".55" stroke-width="4" stroke-linecap="round"></path></svg>';
  /** 金额照真实小票的写法 */
  const money = (c) => { const y = Math.floor(c / 100).toLocaleString('en-US'); const f = String(c % 100).padStart(2, '0'); return `<span class="num inline-flex items-baseline whitespace-nowrap"><span class="mr-[0.12em] text-[length:max(12px,0.72em)] font-semibold opacity-70">¥</span><span>${y}</span><span class="text-[length:max(12px,0.78em)] opacity-70">.${f}</span></span>`; };
  /** 长账单的例子：T012 团队 8 张牌，每张 3–5 项（项目和价格照演示库价目表的写法，金额是举例） */
  const LONG = [
    ['B8186', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['足疗 60 分钟', 19800, 1], ['自助晚餐', 8800, 1]]],
    ['B8187', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['搓背', 5800, 1]]],
    ['B8188', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['自助晚餐', 8800, 1], ['鲜榨果汁', 3200, 2]]],
    ['B8189', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['足疗 60 分钟', 19800, 1]]],
    ['B8190', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['搓背', 5800, 1], ['自助晚餐', 8800, 1], ['啤酒', 1800, 3]]],
    ['B8191', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['果盘', 6800, 1]]],
    ['B8192', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['足疗 60 分钟', 19800, 1], ['自助晚餐', 8800, 1]]],
    ['B8193', [['门票 · 不含餐（12 小时档）', 49900], ['汤泉入场 · 成人', 12800, 1], ['搓背', 5800, 1]]],
  ];
  const lineSum = ([, n, q]) => n * (q || 1);
  const tagSum = (lines) => lines.reduce((a, l) => a + lineSum(l), 0);
  const TOTAL = LONG.reduce((a, [, ls]) => a + tagSum(ls), 0);
  function tagBlock([code, lines]) {
    const rows = lines.map(([name, n, q]) => `<div class="mt-1 flex items-baseline justify-between gap-2 text-ink-2"><span class="min-w-0 truncate">${name}${q ? ` <span class="num text-ink-3">×${q}</span>` : ''}</span>${money(n * (q || 1))}</div>`).join('');
    return `<div class="mb-3 border-b border-dashed border-line-strong pb-3"><div class="flex items-baseline justify-between gap-2 font-bold"><span><span class="num">${code}</span></span>${money(tagSum(lines))}</div>${rows}</div>`;
  }
  /** 小票放上客显：去掉客人姓名，按客显放大 */
  function placeReceipt(k, rc, tall) {
    rc.querySelectorAll('[data-testid^="receipt-"] > div:first-child > span:first-child > span.text-ink-3').forEach((e) => e.remove());
    rc.style.cssText = `width:520px;zoom:1.5;${tall ? 'height:560px' : 'height:auto'}`;
    const wrap = k.html('<div class="flex h-full items-center justify-center"></div>');
    wrap.appendChild(rc); screen(k).appendChild(wrap);
    return rc;
  }
  /** 长账单：同一份小票，中间换成 8 张牌；一页放 3 张牌，page = 第几页（1–3） */
  function longReceipt(k, page) {
    const rc = k.from('cs-group', '[data-testid="receipt"]'); if (!rc) return null;
    const body = rc.querySelector('.overflow-y-auto');
    const from = (page - 1) * 3, last = page === 3;
    body.querySelectorAll('[data-testid^="receipt-"]').forEach((e) => e.remove());
    body.querySelector('dl')?.insertAdjacentHTML('beforebegin', LONG.slice(from, from + 3).map(tagBlock).join(''));
    if (!last) body.querySelector('dl')?.remove();
    else k.swapText(body.querySelector('dl dt'), '3 张手牌', '8 张手牌');
    body.style.overflow = 'hidden';
    rc.querySelectorAll('dd [class*="whitespace-nowrap"], [data-money="key"]').forEach((m) => { const span = m.querySelectorAll('span')[1]; if (span) span.textContent = Math.floor(TOTAL / 100).toLocaleString('en-US'); });
    const head = rc.querySelector('.border-b.border-dashed.px-5');
    head.insertAdjacentHTML('beforeend', `<div class="num mt-0.5 text-[12px] font-semibold text-ink-2" data-testid="display-page">${page} / 3</div>`);
    placeReceipt(k, rc, true);
    return { rc, pager: head.lastElementChild, body };
  }
  item({
    id: 'i01', rev: 2, group: '收银台', ids: ['I01'], short: '外接客显（平板）', kind: '新功能', side: '前后端',
    title: '外接客显（红米平板）：平时放宣传视频，收银滴了结账手牌就显示这一单；账单长了自动翻页',
    now: [],
    steps: [
      { label: '待机：放宣传视频', snap: 'ipad-blank',
        cap: '收银台没打开手牌时，客显循环播放素材库里的一段宣传视频（这里用一张图代替）。',
        patch(k) {
          const s = screen(k);
          const wrap = k.html(`<div class="flex h-full flex-col" style="padding:40px">
            <div class="flex flex-1 flex-col items-center justify-center text-center" style="border-radius:28px;background:var(--color-pine);color:var(--color-paper)">
              ${LOGO}
              <p class="font-bold" style="margin-top:28px;font-size:56px;line-height:1.15">柚子 · 城市汤泉</p>
            </div>
          </div>`);
          s.appendChild(wrap);
          const slide = wrap.firstElementChild;
          k.mark(slide, 'I01');
          k.go(slide, 1);
        } },
      { label: '滴了手牌：显示这一单', snap: 'ipad-blank', extra: ['cs-group'],
        cap: '收银台滴了 A8075，客显马上换成收银右栏那份小票（只有勾了的手牌），金额和收银端一样，不用先点预打单。客人姓名、会员余额不上客显。',
        patch(k) {
          const rc = k.from('cs-group', '[data-testid="receipt"]'); if (!rc) return;
          placeReceipt(k, rc, false);
          k.mark(rc, 'I01');
          k.go(rc, 2);
        } },
      { label: '长账单：一屏放不下，自动翻页', snap: 'ipad-blank', extra: ['cs-group'],
        cap: '团队 8 张牌一起结，一屏放不下：小票高度占满屏，上面只写页数「1 / 3」，每 6 秒翻一页；客人也能用手指上下滑着看。底部「应收」一直钉着不动。',
        patch(k) {
          const r = longReceipt(k, 1); if (!r) return;
          k.mark(r.pager, 'I01');
          k.mark(r.rc.querySelector('[data-money="key"]')?.closest('.border-t'), 'I01');
          k.go(r.rc, 3);
        } },
      { label: '最后一页：合计', snap: 'ipad-blank', extra: ['cs-group'],
        cap: '每页接着上一页往下排（第 2 页是 B8189–B8191），最后一页才出「消费合计（8 张手牌）」；翻到最后再回第 1 页。收银那边改了勾选或加了消费，客显跟着换，回到第 1 页。',
        patch(k) {
          const r = longReceipt(k, 3); if (!r) return;
          k.mark(r.pager, 'I01');
          k.go(r.rc, 4);
        } },
      { label: '结清：实收与开票码', snap: 'ipad-blank', extra: ['cs-group-settled'],
        cap: '收款结清后显示「已结清」和实收，下面是开票二维码（和 I20 结账单上是同一个码；这里画的是示意，扫不出东西）。过几秒或收银按「下一位」回到待机。',
        patch(k) {
          const s = screen(k);
          const done = k.from('cs-group-settled', '[data-testid="checkout-done"]');
          if (!done) return;
          done.querySelector('.mt-2.flex')?.remove();
          const h2 = done.querySelector('h2'); if (h2) h2.textContent = '已结清';
          const p = done.querySelector('p');
          if (p) { k.swapText(p, '手牌 A6010、A8075 已释放，实收 ', '实收 '); k.swapText(p, '1,312', '1,879'); }
          done.insertAdjacentHTML('beforeend', `${demoQr('mt-3 size-36 rounded-lg border border-line')}<p class="text-[13px] text-ink-2">扫码开发票</p>`);
          done.classList.remove('flex-1', 'min-h-0');
          done.style.zoom = '1.6';
          const wrap = k.html('<div class="flex h-full flex-col items-center justify-center"></div>');
          wrap.appendChild(done);
          s.appendChild(wrap);
          k.mark(done, 'I01');
          k.go(done, 0);
        } },
    ],
    why: [
      '按你的评审意见改（12-03）：客显换成另买的红米平板，横放、整屏用；待机先放一段宣传视频；加了长账单的样子（第 3、4 步）。按新规矩去掉了待机图上的标语、翻页那行的「自动翻页」、结清时的「谢谢光临」。',
      '客显只给客人看、不给客人点：账单长了自动翻页，客人想往回看可以用手指滑；「应收」一直在底部，客人随时看得到要付多少。',
      '客显上的金额就是收银右栏那份小票，两边永远一样；客人的姓名、会员余额不上客显。',
      '断网时客显写「连接中断」，不会停在旧金额上让客人看错。',
    ],
    decided: [
      '客显用另外买的红米平板，横放；一台收银机配一台客显。',
      '客显只显示牌号、项目和金额；客人姓名、会员余额不显示。',
      '宣传素材由店长在素材库传，先放一段循环视频。',
      '先做纸质结账单和开票码；电子单等正式服备案、开放公网以后再做。',
      '账单一屏放不下：自动翻页（每 6 秒），客人也能手指滑；应收钉在底部。',
    ],
    eng: [
      '新功能，前后端 + 硬件。现在右栏「预结小票」只在收银员自己的屏上，没有客显页，也没有服务端推送。',
      '收银台在打开手牌、换勾选、加消费、收款、结清时，把右栏小票的快照按收银终端推给服务端；客显每 1–2 秒取一次。客显不自己算金额（减免、团购券、代付只记在收银页上，自己算会对不上）。快照放服务端内存，不进账、不用迁移；服务重启后客显回到待机，等收银下一次推。',
      '客显用设备账号 + 窄权限（照平板菜单的做法），只能取配对的那台收银机的快照；设备登记加「客显」一类、配对收银机，见后台的客显卡片（那一处要迁移：设备种类的约束上追加）。',
      '客显页：小票按屏幕高度分页，每 6 秒翻一页、可触摸滚动；5 秒取不到就显示「连接中断」。',
      '测：两台收银机各配一台客显，推的快照不串；没配对的设备取不到任何快照；收银结清后客显取到「已结清」和实收；收银取消勾选后客显的合计跟着变。',
    ],
  });
})();
