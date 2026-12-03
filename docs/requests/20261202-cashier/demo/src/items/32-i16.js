/* I16 门票和别的明细一样能单项打折、改价、赠送；升过档的门票能降一档 */
{
  const money = (n, cls) => `<span class="num inline-flex items-baseline whitespace-nowrap ${cls}"><span class="mr-[0.12em] text-[length:max(12px,0.72em)] font-semibold opacity-70">¥</span><span>${n}</span><span class="text-[length:max(12px,0.78em)] opacity-70">.00</span></span>`;
  const subOf = (t) => t && t.querySelectorAll('span.block')[1];
  /** 搭演示状态（不是改动，不标）：A8065 在店 12 时 40 分，门票按规则升到 24 小时档（¥499 → ¥599），合计跟着多 ¥100；选中门票时原来那句「→ 改票种…」不再适用，去掉 */
  const upgraded = (k) => {
    const body = k.q('.yz-body');
    const t = k.tid('line-ticket');
    k.tid('bill-lines').style.overflow = 'visible'; // 免得门票那一行的标签被滚动框裁掉
    k.swapText(t, '499', '599');
    const sub = subOf(t);
    if (sub) sub.textContent = '门票 · 24 小时档 · 按在店时长计，结账那一刻为准';
    const rc = k.tid('receipt-A8065');
    const tr = rc && [...rc.children].find((d) => d.textContent.includes('门票'));
    k.swapText(tr, '12 小时档', '24 小时档');
    k.swapText(tr, '499', '599');
    k.swapText(body, '719', '819');
    k.swapText(body, '697', '797');
    k.swapText(body, '2,710', '2,810');
    k.swapText(body, '在店 30分', '在店 12时40分');
    return t;
  };

  item({
    id: 'i16', group: '收银台', ids: ['I16'], short: '门票单项操作与降一档', kind: '改现有功能', side: '前后端',
    title: '门票和别的明细一样有单项操作；升过档的门票能「降一档」',
    crop: [76, 0, 960, 830],
    now: [
      { img: 'img/now/cs-b-ticket-ops.png', note: '门票能选中了，但选中按 → 只弹「改票种」；按打折、赠送、改价只提示「门票按票种和在店时长算，不能直接打折……」。升档以后没有降一档。' },
      { img: 'img/now/cs-line-ops.png', note: '别的明细按 → 出「单项操作：1 赠送 2 打折 3 改价 4 退项 5 恢复原价」。' },
    ],
    steps: [
      {
        label: '选中门票按 →：出单项操作', snap: 'cs-b-ticket-sel', extra: ['cs-line-ops'],
        cap: 'A8065 在店 12 时 40 分、门票已升到 24 小时档，选中门票按 → 出和别的明细同一排单项操作，4 是原来的改票种，5 降一档只在升过档时出。',
        patch(k) {
          const t = upgraded(k);
          const strip = k.from('cs-line-ops', '[data-testid="line-op"]');
          if (!t || !strip) return;
          k.swapText(strip, '单项操作 · 演示果汁', '单项操作 · 门票');
          k.swapText(strip.querySelector('[data-testid="line-op-void"]'), '退项', '改票种');
          const down = strip.querySelector('[data-testid="line-op-restore"]');
          k.swapText(down, '恢复原价', '降一档');
          t.after(strip);
          k.mark(strip, 'I16');
          k.go(down, 1);
        },
      },
      {
        label: '降一档：底部问一句，经理刷卡', snap: 'cs-b-ticket-ops', extra: ['cs-f8'],
        cap: '按 5 降一档：命令栏上面问一句 24 小时档 ¥599 → 12 小时档 ¥499，这一单升档已超过 15 分钟，要值班经理刷权限卡。',
        patch(k) {
          upgraded(k);
          const ask = k.tid('ask-panel');
          const one = k.from('cs-f8', '[data-testid="ask-panel"]');
          if (!ask || !one) return;
          const [title, prompt] = one.firstElementChild.children;
          title.textContent = '降一档';
          prompt.textContent = '手牌 A8065 门票 24 小时档 ¥599.00 → 12 小时档 ¥499.00';
          ask.replaceWith(one);
          k.mark(one, 'I16');
          k.go(one, 2);
          const input = k.tid('cashier-search');
          if (input) input.setAttribute('placeholder', '值班经理刷权限卡');
        },
      },
      {
        label: '降好了：门票回到 12 小时档', snap: 'cs-b-ticket-sel',
        cap: '门票回到 12 小时档 ¥499，原来的 ¥599 划掉写在下面，和打过折的明细一个写法；小票、合计跟着变回去。',
        patch(k) {
          const t = k.tid('line-ticket');
          if (!t) return;
          k.tid('bill-lines').style.overflow = 'visible';
          // 降过档就封顶在这一档，不再按在店时长跳，说明行只留档位；谁授权的记在操作记录里
          const sub = subOf(t);
          if (sub) sub.textContent = '门票 · 12 小时档';
          t.lastElementChild.replaceWith(k.html(`<span class="flex w-[104px] shrink-0 flex-col items-end">${money('499', 'text-[14px] font-semibold')}${money('599', 'text-[12px] text-ink-4 line-through')}</span>`));
          k.swapText(k.q('.yz-body'), '在店 30分', '在店 12时40分');
          k.mark(t, 'I16');
        },
      },
    ],
    why: [
      '门票现在只能改票种，按打折、赠送、改价只弹一句「门票按票种和在店时长算，不能直接打折」；升过档也没法降回去。',
      '改后选中门票按 → 出和别的明细同一排单项操作：1 赠送、2 打折、3 改价的位置和按键不变，收银不用记两套；门票没有「退项」，免票照旧走改票种。',
      '升过档的门票多一个「降一档」：升档 15 分钟内降回不用授权，超过 15 分钟要值班经理当场授权。门票打折和别的明细一样按打折下限，超出才要授权。',
      '没另做「敏感操作日志」页和「每日汇报」：降档、门票打折并进现有的日结异常清单。',
    ],
    eng: [
      '根因：门票结账前不是一行明细，按票种和在店时长现算，单项打折接口挂不上（后端 LINE_NOT_DISCOUNTABLE，前端 TICKET_GUARD 拦着）。门票能选中 v8.3.10 已经做了，业务测的版本要核对。',
      '后端：要迁移，只给 visits 加两列（门票折扣、封顶到第几段；降一档 = 封顶在上一段），结账那一刻照它算门票，经办人、授权人记审计，不建新表。「升档后多久」用门票计费现有的分段起点算，15 分钟写成常量，不做设置。',
      '授权：门票打折照单项打折的四档下限核对（line_discount 同一套）；降一档超过 15 分钟要 ticket_discount 授权（改低票种本来就用它，范围加「降到哪一段」）。日结异常种类加「降档」「门票打折」，敏感操作名单补上改票种、单项打折、降一档。',
      '前端：选中门票按 → 出同一排单项操作，4 是原来的改票种，5 降一档只在升过档时出；别的明细的单项操作不动。业务说「超 1 分钟就跳」：默认有 15 分钟宽限，先核对测试服的宽限是不是改成了 0。',
      '测：升档 10 分钟时降一档不带授权 → 成功；升档 20 分钟时不带授权 → 拒绝，带值班经理授权 → 成功；门票打折超过收银下限不带授权 → 拒绝；降档后结账的门票金额按上一段算。',
    ],
    decided: [
      '升档 15 分钟内降回不用授权；超过 15 分钟要值班经理当场授权。',
      '门票打折走单项折扣，和别的明细同一套下限：自己下限以内直接打，超出才请下限更低的人授权。',
      '「每日汇报」并进现有的日结异常清单，不另做一张。',
    ],
    tweak: '按新规矩去掉了：降好后门票名字后面的「已降档」小标签、降好后弹的提示、问话里「少收 ¥100」「升档已超过 15 分钟」那半句；门票那一行的档位和金额变了就看得出来（不用重评）。',
  });
}
