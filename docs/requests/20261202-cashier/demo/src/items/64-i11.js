/* I11 15 分钟内取消：发卡台取消时选原因（补丁在 82-lib-fd.js 的 fdCancelAsk，页面块「发卡台」用同一份）；收银台「更多」里加「取消入场」（第 2 步，收银台页面块照搬，别挪） */
item({
  id: 'i11', group: '发卡台', ids: ['I11'], short: '15 分钟内取消', kind: '改现有功能', side: '前后端',
  title: '15 分钟内、没消费的手牌：发卡台和收银台都能取消，取消时选原因',
  now: [
    { img: 'img/now/fd-tags.png', note: '发卡台右边组上有「可取消 · 剩 15 分」「取消整组 Del」，但 15 分钟内取消只问一句「取消？」，原因自动写成「15 分钟内取消」，记不下是换号还是客人不进了。', crop: [880, 76, 560, 824] },
    { img: 'img/now/cs-more.png', note: '收银台「更多」展开的 29 个命令里没有取消；客人看完环境不进了，走到结账台撤不了，只能回发卡台。', crop: [76, 600, 900, 300] },
  ],
  steps: [
    { label: '发卡台：取消整组', snap: 'fd-tags', extra: ['r2d-fd-ask'], crop: [76, 555, 830, 250], cap: '按「取消整组 Del」以后底部问一句，选项就是原因：1 换号、2 客人放弃入场、3 其他。',
      patch(k) { fdCancelAsk(k, 'I11'); } },
    { label: '收银台：取消入场', snap: 'cs-team7', extra: ['cs-more'], crop: [76, 560, 960, 340], cap: '收银台「更多」里多一个「取消入场」：15 分钟内、没消费的牌才能点，原因和发卡台同一组。',
      patch(k) {
        const bar = k.tid('fkey-bar'); const more = k.from('cs-more', '[data-testid="cmd-more-list"]'); if (!bar || !more) return;
        bar.after(more);
        const mb = k.tid('cmd-more'); if (mb) { mb.setAttribute('aria-expanded', 'true'); k.swapText(mb, '29', '30'); }
        const after = [...more.querySelectorAll('button')].find((b) => (b.textContent || '').trim() === '移除手牌');
        const add = after.parentElement.cloneNode(true);
        const btn = add.querySelector('button');
        btn.lastChild.nodeValue = ' 取消入场'; btn.setAttribute('data-testid', 'cmd-cancel-entry');
        after.parentElement.after(add);
        k.mark(btn, 'I11');
      } },
  ],
  tweak: '通过后把你的答复写进了「已定」。按新规矩去掉了：发卡台问话里的「为什么取消？」和输入框里的「也可以直接敲原因」，问话换成发卡台自己的那一种（样子不变）。（不用重评）',
  why: [
    '客人看过环境不进了，在结账台也能直接取消；发卡台照旧能取消。',
    '取消时选一个原因（多了「换号」），以后查得到是谁、为什么取消的。',
    '有消费的牌照旧不能这样取消。',
  ],
  decided: [
    '15 分钟内、没消费的牌，结账区也能取消，不限本人发的；超过 15 分钟照旧要经理。',
    '15 分钟按每张牌算；整组取消时有一张超时，整组走经理。',
  ],
  eng: [
    '改现有功能，前后端。后端取消接口现在：店员只能取消自己登记的、15 分钟内的；超时或不是本人登记的要值班经理权限；有消费、有押金、住着客房的拒绝。',
    '后端：放开「15 分钟内、没消费」不限本人登记，原因必填，用现成的「撤销接待的原因」字典，加一条「换号」（字典是后台数据，不用迁移）。',
    '前端：发卡台 15 分钟内取消用发卡台现成的问话，选项是原因（data-testid cancel-reason-1…3）；收银台「更多」里加「取消入场」（cmd-cancel-entry），只在 15 分钟内、没消费时能点。',
    '测：接口级：别人发的、10 分钟、没消费 → 能取消且原因记下；20 分钟 → 拒绝（要经理）；有消费 → 拒绝；不带原因 → 拒绝。',
  ],
});
