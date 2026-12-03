/* I20 结账单（买完单以后）在「客人签字」上方加开票二维码；预结单不放 */
(() => {
  /** 示意用的二维码图样（和 I01 客显结清页同一个）：25×25，画法照柚子的二维码部件；随机填的，扫不出东西 */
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
  item({
    id: 'i20', group: '收银台', ids: ['I20'], short: '结账单带开票码', kind: '新功能', side: '前后端',
    title: '买完单打的结账单上加开票二维码，客人扫码开发票；预结单不放',
    crop: [500, 290, 440, 610],
    now: [
      { img: 'img/now/print-checkout.png', note: '结账单（80mm 打印页）收款、同行之后就是「客人签字」，没有开票码；小票机版也没有。' },
    ],
    steps: [
      { label: '结账单：签字上方加开票码', snap: 'print-checkout',
        cap: '只在「客人签字」上方加一块：开票二维码 + 「扫码开发票」，分隔线和字号照这张单子原有的。码是示意，扫不出东西；正式的码每张结账单一个编号。',
        patch(k) {
          const sign = k.byText('客人签字：', { tag: 'p' })?.parentElement;
          if (!sign) return;
          const block = k.html(`<div class="mt-2 text-center">${demoQr('mx-auto size-24', '#000', '#000')}<p class="mt-1 text-[11px]">扫码开发票</p></div>`);
          sign.before(block);
          sign.before(k.html('<hr class="my-1.5 border-0 border-t border-black border-dashed">'));
          k.mark(block, 'I20');
          // 单子变长了，往下滚到底，和「现在」看同一段
          const body = k.q('.yz-body');
          const down = () => { body.scrollTop = body.scrollHeight; };
          down(); setTimeout(down, 400);
        } },
      { label: '预结单：照旧不放码', snap: 'print-prebill', crop: [500, 110, 440, 470],
        cap: '没付款前打的预结单照旧，不放开票码（需求写明不要做到预打单上）。这一步和现在一样，没改。' },
    ],
    tweak: '通过后把你的答复写进了「已定」，demo 没变。（不用重评）',
    why: [
      '结账单「客人签字」上方加一个开票码，客人扫码自己填抬头开票；预结单不放。',
      '结账单上只加一个码和一行字，别的不动。',
    ],
    decided: [
      '开票码用开票服务商的扫码开票（具体方案到时候对接）。',
      '客人扫码自己填抬头提交，开票的人照旧处理。',
      '电子单、纸质单放同一个码；电子单等正式服开放公网以后再做。',
    ],
    eng: [
      '新功能，前后端。现在结账单的打印页和小票机版都没有开票码；开票服务商只有模拟实现，还没选。',
      '后端：结账单生成服务商要的开票码内容（单号、可开金额）；反结账、退款后按新的可开金额走。服务商没定之前，后台开关默认「不打」。',
      '前端：结账单签字上方加码，用现有的二维码部件；小票机的打印指令现在不支持二维码，不同型号要真机试。',
      '测：接口级：开关关着时结账单数据里没有码；开着时有码、金额等于实收；反结账后可开金额跟着变。',
    ],
  });
})();
