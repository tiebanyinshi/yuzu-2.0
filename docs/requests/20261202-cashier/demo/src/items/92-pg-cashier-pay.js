/* 按页面合并：收银台收款（F12 以后）、办会员充值、团购券、买单不离场。I13、I15、I18、I19 和底部 F9（I04）叠在一起；改动都调 81-lib-cs-pay.js、69-lib-cs-common.js */
page({
  id: 'pg-cashier-pay', title: '收银台 · 收款',
  states: [
    {
      label: '会员卡付款', snap: 'cs-member-wallet',
      notes: [
        { req: 'I15', card: 'i15', what: '常驻「充值 / 续充」' },
        { req: 'I18', card: 'i18', what: '加勾选「买单不离场」' },
        { req: 'I15', card: 'i15', what: '会员卡写「可扣 ¥252.00」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        k.go(csPayTopup(k, k.n(1)), 2);
        csPayStay(k, false, k.n(2));
        k.go(csPayCanTake(k, k.n(3)), 1);
        csF9(k, k.n(4));
      },
    },
    {
      label: '扣完换现金', snap: 'cs-member-wallet2',
      notes: [
        { req: 'I15', card: 'i15', what: '常驻「充值 / 续充」' },
        { req: 'I15', card: 'i15', what: '会员卡扣完灰掉，自动换现金' },
        { req: 'I18', card: 'i18', what: '勾选「买单不离场」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csPayTopup(k, k.n(1));
        csPayToCash(k, k.n(2));
        csPayStay(k, false, k.n(3));
        csF9(k, k.n(4));
      },
    },
    {
      label: '办会员充值', snap: 'cs-group-pay', extra: ['a-wb-new2', 'a-wb-recharge3'],
      notes: [
        { req: 'I13', card: 'i13', what: '建档：手机号、姓名、卡类型' },
        { req: 'I15', card: 'i15', what: '充值：档位、金额、收款方式' },
        { req: 'I15', card: 'i15', what: '常驻「充值 / 续充」' },
        { req: 'I18', card: 'i18', what: '勾选「买单不离场」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csPayGroupFix(k);
        csPayTopup(k, k.n(3));
        csPayStay(k, false, k.n(4));
        csF9(k, k.n(5));
        const d = csPayTopupDialog(k, { title: '当场办会员', sub: '这次结 A8075、A6010 · 这单 ¥1,312.00', enroll: true, canTake: '1,312.00', submit: '建档并充值 ¥5,000.00' });
        k.mark(d.enroll, k.n(1));
        k.mark(d.recharge, k.n(2));
        k.go(d.submit, 3);
      },
    },
    {
      label: '记到哪张', snap: 'cs-group-pay', extra: ['cs-ticket-ops'],
      notes: [
        { req: 'I13', card: 'i13', what: '问会员卡记到哪张手牌' },
        { req: 'I15', card: 'i15', what: '常驻「充值 / 续充」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
        { req: 'I18', card: 'i18', what: '勾选「买单不离场」' },
      ],
      patch(k) {
        csPayGroupFix(k);
        csPayAskTag(k, k.n(1));
        csPayTopup(k, k.n(2));
        csF9(k, k.n(3));
        csPayStay(k, false, k.n(4));
      },
    },
    {
      label: 'F11 扫券码', snap: 'cs-f11-code',
      notes: [
        { req: 'I19', card: 'i19', what: '不先问平台，直接扫券码' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csPayF11(k, k.n(1));
        k.go(k.tid('cashier-search')?.parentElement, 5);
        csF9(k, k.n(2));
      },
    },
    {
      label: '券已核销', snap: 'cs-f11-staged',
      notes: [
        { req: 'I19', card: 'i19', what: '提示改「已核销」' },
        { req: 'I19', card: 'i19', what: '券那一行写「已核销」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csPayCoupon(k, [k.n(1), k.n(2)]);
        csF9(k, k.n(3));
      },
    },
    {
      label: '不离场结好', snap: 'r2b-a8061',
      notes: [
        { req: 'I18', card: 'i18', what: '账单头写「已买单 ¥797.00」' },
        { req: 'I18', card: 'i18', what: '门票行写已收，接着算' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csPayStaySettled(k, [k.n(1), k.n(2)]);
        csF9(k, k.n(3));
      },
    },
  ],
});
