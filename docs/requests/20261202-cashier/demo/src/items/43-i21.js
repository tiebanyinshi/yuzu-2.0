/* I21 外出收押金单独成页（整页）：滴牌或敲牌号 → 和 F8 一样的档位 → 收款方式 → 收好接着下一位 */
{
  /** 档位问话：和 42-i05.js 里的是同一块（照「改票种」问话的真实样式，从 cs-ticket-ops 拷过来改字） */
  const tierAsk = (k, pick) => {
    const ask = k.from('cs-ticket-ops', '[data-testid="ask-panel"]');
    if (!ask) return null;
    ask.setAttribute('aria-label', '押金');
    const [title, prompt] = ask.firstElementChild.children;
    title.textContent = '押金';
    prompt.textContent = '手牌 A8060 收多少押金？';
    const cards = [...ask.querySelectorAll('button')];
    cards.slice(3).forEach((b) => b.remove());
    const rows = [
      ['收到这一段（12 小时档）', '¥1,085.00'],
      ['多收一段（24 小时档）', '¥1,185.00'],
      ['自己输金额', null],
    ];
    cards.slice(0, 3).forEach((b, i) => {
      const [name, sub] = b.querySelectorAll('.block');
      name.textContent = rows[i][0];
      if (rows[i][1]) sub.textContent = rows[i][1];
      else sub.remove();
      const on = i + 1 === pick;
      b.classList.remove('border-pine', 'bg-pine-tint', 'border-line', 'bg-paper-2');
      b.classList.add(...(on ? ['border-pine', 'bg-pine-tint'] : ['border-line', 'bg-paper-2']));
      b.setAttribute('aria-pressed', String(on));
    });
    return ask;
  };
  /** 收款方式：收银台收款区的真实样式（从 r2b-a8061-pay 拷过来），只留押金能收的四种：现金、微信、支付宝、银行卡 */
  const depositDock = (k) => {
    const dock = k.from('r2b-a8061-pay', '[data-testid="pay-dock"]');
    if (!dock) return null;
    const hint = dock.firstElementChild.firstElementChild;
    const kbds = hint.querySelectorAll('kbd');
    hint.replaceChildren('待收 · ', kbds[2], ' 数字换方式');
    k.swapText(dock.querySelector('[data-testid="checkout-due"]'), '797', '1,085');
    const box = dock.querySelector('[data-testid="pay-methods"]');
    const by = (m) => box.querySelector(`[data-pay="${m}"]`);
    const keep = [['cash', '人民币现金', '现金'], ['wechat', '微信', '微信'], ['alipay', '支付宝', '支付宝'], ['pos1', '星POS', '银行卡']];
    const btns = keep.map(([m, from, to], i) => { const b = by(m); k.swapText(b, from, to); b.querySelector('.num').textContent = String(i + 1); return b; });
    box.replaceChildren(...btns);
    dock.querySelector('[data-testid="pay-scan-off"]')?.remove();
    const go = dock.querySelector('[data-testid="pay-go"]');
    k.swapText(go, '人民币现金', '现金'); k.swapText(go, '797', '1,085');
    return dock;
  };
  /** 把收银台整页改成「外出收押金」这一页：页头换名字，只留中间那张账单卡和底下的命令框、收款区 */
  const asPage = (k) => {
    const desk = k.tid('cashier-desk');
    const h1 = desk.querySelector('header h1');
    h1.textContent = '外出收押金';
    k.remove(k.tid('cashier-old'));
    k.remove(k.tid('desk-stats'));
    // 页头「新版」那一串入口：收银台页上不列自己，这一页要把收银台列上
    const links = k.tid('frontline-links');
    const cashier = k.tid('frontline-link-frontdesk').cloneNode(true);
    cashier.textContent = '收银台';
    cashier.removeAttribute('data-testid');
    k.tid('frontline-link-frontdesk').before(cashier);
    // 中间：左栏团队手牌、右栏小票都不要；账单卡去掉页签那一行
    k.remove(k.tid('team-tags'));
    k.remove(k.tid('receipt'));
    k.remove(k.tid('mid-tab-lines')?.parentElement);
    // 底下：F 键那一排、「更多」都不要
    k.remove(k.tid('fkey-bar'));
    k.remove(k.tid('cmd-more-list'));
    return { desk, links, h1 };
  };
  /** 空页：敲牌号开始 → 滴牌或敲牌号；收款区的「结账」改成「收押金」（没打开手牌时是灰的） */
  const emptyPage = (k) => {
    const { h1 } = asPage(k);
    const main = k.tid('bill-main');
    const h2 = main.querySelector('h2');
    k.swapText(h2.nextElementSibling, '；同组的手牌会一起排在左边', '');
    const input = k.tid('cashier-search');
    input.setAttribute('placeholder', '敲牌号回车或滴卡打开');
    const start = k.tid('checkout-start');
    k.swapText(start, '结账', '收押金');
    k.swapText(start, 'F12', 'Enter');
    start.setAttribute('data-testid', 'away-deposit-start');
    return { h1, main, h2, input, start };
  };
  item({
    id: 'i21', rev: 2, group: '收银台', ids: ['I21'], short: '外出收押金独立页', kind: '新功能', side: '前后端',
    title: '外出收押金单独一页：滴牌，选档位，收钱；押金和收银台 F8 用同一套规则算',
    now: [],
    steps: [
      { label: '空页：滴牌或敲牌号', snap: 'r2b-empty', cap: '整页照新版收银台：页头、侧栏、命令框、收款区一样，中间只有一张卡，没有收银台的命令、F 键和小票。',
        patch(k) {
          const { h1, main, input, start } = emptyPage(k);
          k.mark(h1, 'I21');
          k.mark(start, 'I21');
          k.go(input.parentElement, 1);
          k.go(main.querySelector('h2').parentElement, 1);
        } },
      { label: '滴了 A8060：选档位和收款方式', snap: 'cs-single', extra: ['cs-ticket-ops', 'r2b-a8061-pay'], cap: '上面是这张牌（只看），押金按规则算好、默认选中推荐的那一档，下面选收款方式，回车收下。',
        patch(k) {
          asPage(k);
          // 账单头：单项操作的键位提示不要（这页不能改明细）；明细不选中
          k.byText('选择 ·', { exact: false, within: k.tid('bill-main'), tag: 'span' })?.remove();
          k.tid('line-32')?.classList.remove('bg-pine-tint');
          // 命令框上面：档位问话（同 F8）
          const ask = tierAsk(k, 1);
          k.tid('cashier-search').parentElement.before(ask);
          k.mark(ask, 'I21');
          k.tid('cashier-search').setAttribute('placeholder', '按数字键选，或 ↑ ↓ 再回车');
          // 收款区：换成收款方式
          const area = k.tid('checkout-area');
          const dock = depositDock(k);
          area.replaceChildren(dock);
          k.mark(dock, 'I21');
          k.go(dock.querySelector('[data-testid="pay-go"]'), 2);
        } },
      { label: '收好：接着收下一位', snap: 'r2b-empty', cap: '收好以后弹一条收好的提示，页面回到空页，直接滴下一张牌。',
        patch(k) {
          emptyPage(k);
          k.mark(k.toast('已收 A8060 押金 ¥1,085.00', '现金 · 外出留牌', 'success'), 'I21');
          k.go(k.tid('cashier-search').parentElement, 1);
        } },
    ],
    why: [
      '按你的评审意见改（12-03）：做成整页，页头、配色、按钮照新版收银台；一页只做一件事：滴牌，选档位，收钱。',
      '现在押金只能在收银台收（F8 押金、锁牌外出）；发卡台的「外出」只打个标、不收钱。有了这一页，前厅、娱乐部的员工在门口就能收，不用让客人回收银台。',
      '押金和收银台 F8 按同一套规则算，同一张牌两边算出来一样。原因固定记「外出留牌」，不再问。',
      '页面上只有牌号、在店多久、门票和没结的消费、档位、收款方式，没放收银台的命令和小票；收好用收银台现有的那种提示，不另加结果行。收现金照现在的规矩要开班。',
    ],
    decided: [
      '默认给前厅部、娱乐部的全体员工。',
      '收银台照旧能收押金；别的地方收押金只认这一项新权限。',
    ],
    ask: [
      '这页只收押金，还是收完顺手锁牌外出？我建议只收押金，锁牌还在收银台做，免得一页两件事。',
      '锁牌外出「最多 4 小时、锁之前先收预售」（店主 2026-11-27 定的）还保不保留？我建议保留，和这页不冲突。',
    ],
    eng: [
      '新页面，复用收银台 F8 那一套：I05 的押金报价（同一个纯函数、同一个报价接口的逻辑）和收押金的写入（同一个函数，锁顺序、操作编号不变），不另写一份。前端路由和侧栏入口各登记一行。',
      '权限：新加一项「外出收押金」（如 frontdesk.awayDeposit），权限表登记一行；前厅部、娱乐部各岗位默认有，照 781 的写法一份只加行的数据迁移（岗位建议权限 + 岗位配置日志），不建表，迁移号先在路线图登记。',
      '这页走只认新权限的薄入口（报价、收押金各一个，里面调现有函数）；收银台原来的入口照旧认「前台操作」，不动。收现金照现在的规矩要开班或有钱箱；收款方式只列现金、微信、支付宝、银行卡，记了会员的牌多一个会员储值。',
      '测：没有这项权限调这页的收押金入口 → 拒绝；只有这项权限 → 收下，库里押金一行和收银台收的一样（原因「外出留牌」）；同一张牌这页报价的推荐档、金额和收银台 F8 一样；收现金没开班 → 拒绝。',
    ],
  });
}
