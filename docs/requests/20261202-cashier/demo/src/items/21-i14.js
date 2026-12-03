/* I14 会员标识醒目：中栏头部用深色徽章写「会员 · 档级」，旁边写储值余额和这单够不够扣（够不够是 I15 要的） */
item({
  id: 'i14', rev: 2, group: '收银台', ids: ['I14'], short: '会员标识与余额', kind: '改现有功能', side: '前端',
  title: '会员手牌一眼看出：深色「会员」徽章 + 储值余额，不够时写差多少',
  crop: [80, 60, 960, 330],
  tweak: '按新规矩去掉了：左栏会员那一行名字前的「会员」小标，头部的徽章就够（不用重评）。',
  now: [
    { img: 'img/now/cs-member.png', note: 'A8091 记了会员顾青山：中栏只在名字后面有一个 12px 的浅黄「L0 青溪」；左栏和散客的写法一样；页面上看不到余额（本金 ¥202 + 赠金 ¥50，这单 ¥797）。' },
  ],
  steps: [
    { label: '头部徽章 + 余额', snap: 'cs-member',
      cap: '中栏头部：名字后面是深色徽章「会员 · L0 青溪」，旁边写「储值 ¥252.00 · 差 ¥545.00」，够扣时只写储值。',
      patch(k) {
        const head = k.tid('bill-tag').parentElement;
        const who = head.querySelector('.lucide-user-round').parentElement;
        // 和「联01·3」同款的深色徽章
        const badge = k.html('<span class="inline-flex h-[18px] shrink-0 items-center gap-0.5 rounded-full bg-pine px-1.5 text-[12px] leading-none font-bold text-paper" data-testid="bill-member-badge">会员<span class="font-semibold opacity-75">· L0 青溪</span></span>');
        who.querySelector('.bg-yuzu-soft').replaceWith(badge);
        // 余额：data-state 写 short（不够）/ enough（够），文字照写
        const bal = k.html('<span class="num text-[12.5px] text-ink-2" data-testid="bill-member-balance" data-state="short"><span>储值 ¥252.00</span> · <span class="font-semibold text-clay" data-testid="bill-member-short">差 ¥545.00</span></span>');
        who.after(bal);
        k.mark(who, 'I14');
        k.mark(bal.firstElementChild, 'I14');
        k.mark(bal.lastElementChild, 'I15');
      } },
  ],
  why: [
    '按你的评审意见改（12-02）：头部那句改短，只写「储值 ¥252.00 · 差 ¥545.00」，够扣时只写「储值 ¥x」。',
    '会员手牌一打开就是深色的「会员」徽章，新人不认识档级也一眼看出是会员。',
    '余额旁边只在不够时写差多少，收银首屏就知道要不要让客人续充或补现金（I15 你说的「滴卡就显示够不够这一单」）。左栏不另加标识。',
  ],
  decided: [
    '收银屏显示储值余额；客显不显示余额，只显示账单。',
    '余额不够时只写「差 ¥x」，不写长句。',
  ],
  eng: [
    '改现有功能，纯前端，不加接口：来访详情里已经带了会员和本金、赠金，档级也在。',
    '把现有的档级小标签换成页面里已有的深色徽章（同「联01·3」的样式）；「差多少」和 I15 收款时会员卡「可扣」用同一个算法（余额与充值后可用额度里小的那个）。余额那一块 data-testid="bill-member-balance"，data-state 写 short / enough。',
    '测：组件级单测：余额 ¥252、这单 ¥797 → 写「差 ¥545.00」、data-state=short；余额够 → 只写「储值 ¥x」、data-state=enough；非会员不出徽章。',
  ],
});
