/* 按页面合并：收银台的操作记录、当场授权框、结账记录里的单子。I17、I03、I02 和底部 F9（I04）叠在一起；改动都调 81-lib-cs-pay.js、69-lib-cs-common.js */
page({
  id: 'pg-cashier-records', title: '收银台 · 记录与授权',
  states: [
    {
      label: '操作记录', snap: 'cs-b-trail',
      notes: [
        { req: 'I17', card: 'i17', what: '本人没付款的，后面「撤销」' },
        { req: 'I03', card: 'i03', what: '反结账一行带金额、授权人' },
        { req: 'I17', card: 'i17', what: '去掉底下教人撤销的那句' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        const r = csRecTrail(k, { void: true, adjust: true });
        (r.undos || []).forEach((b) => k.mark(b, k.n(1)));
        k.mark(r.exec, k.n(2));
        k.mark(r.foot, k.n(3));
        csF9(k, k.n(4));
      },
    },
    {
      label: '结账记录', snap: 'cs-b-records-0001',
      notes: [
        { req: 'I02', card: 'i02', what: '改「部分退款」「反结账」直接办' },
        { req: 'I02', card: 'i02', what: '去掉「我提交的申请」' },
        { req: 'I03', card: 'i03', what: '单子底下加操作记录' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        const { voidBtn } = csRecButtons(k, [k.n(1), k.n(2)]);
        k.go(voidBtn, 2);
        csRecDetailTrail(k, k.n(3));
        csF9(k, k.n(4));
      },
    },
    {
      label: '当场授权', snap: 'cs-b-records-0001', extra: ['r2a-void-form', 'cs-b-auth'],
      notes: [
        { req: 'I02', card: 'i02', what: '没权限反结账：当场授权' },
        { req: 'I17', card: 'i17', what: '刷权限卡为主' },
        { req: 'I17', card: 'i17', what: '没带卡：点人，再输密码' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csF9(k, k.n(4));
        csRecVoidPanel(k);
        csRecAuthVoid(k, [k.n(1), k.n(2), k.n(3)]);
      },
    },
  ],
});
