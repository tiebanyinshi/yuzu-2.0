/* 按页面合并：收银台结账主界面。每个状态把这个屏幕上看得到的改动都放上；底部 F9 每个状态都带（69-lib-cs-common.js 的 csF9）。
   同一张底图的直接 k.use 卡片的补丁；底图不一样的调 80-lib-cs-main.js 里的函数（卡片也调它们） */
page({
  id: 'pg-cashier-main', title: '收银台 · 结账',
  states: [
    {
      label: '团队一起结', snap: 'cs-group', extra: ['cs-group-tab1', 'cs-group-tab2'],
      notes: [
        { req: 'I22', card: 'i22', what: '快捷键提示挪到中栏顶上' },
        { req: 'I22', card: 'i22', what: '三张连续排，吸底一行总计' },
        { req: 'I06', card: 'i06', what: '加「全选 / 全不选」Ctrl A' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        csmSegs(k, [['A8075', null], ['A6010', 'cs-group-tab1'], ['A8076', 'cs-group-tab2']], 'A8075', { n: 3, sum: '1,879' }, [k.n(1), k.n(2), k.n(2)]);
        csmSelectAll(k, k.n(3), 'all');
        csF9(k, k.n(4));
      },
    },
    {
      label: '下一位', snap: 'cs-team7-partial',
      notes: [
        { req: 'I22', card: 'i22', what: '快捷键提示挪到中栏顶上' },
        { req: 'I06', card: 'i06', what: '留在同组，没结的默认全勾' },
        { req: 'I22', card: 'i22', what: '三张连续排，吸底一行总计' },
        { req: 'I06', card: 'i06', what: '加「全选 / 全不选」Ctrl A' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) {
        k.use('i06', 2, [2, 4]);
        csmSegs(k, [['B8186', null], ['B8187', '='], ['B8188', '=']], 'B8186', { n: 3, sum: '1,497' }, [k.n(1), k.n(3), k.n(3)]);
        csF9(k, k.n(5));
      },
    },
    {
      label: '在店手牌', snap: 'cs-team7-next',
      notes: [
        { req: 'I07', card: 'i07', what: '加「会员」「散客」筛选，带张数' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) { k.use('i07', 0, [1]); csF9(k, k.n(2)); },
    },
    {
      label: '单张会员', snap: 'cs-member',
      notes: [
        { req: 'I14', card: 'i14', what: '会员徽章 + 储值余额' },
        { req: 'I15', card: 'i15', what: '滴卡就显示余额够不够（差多少）' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) { k.use('i14', 0, [1, 1, 2]); csF9(k, k.n(3)); },
    },
    {
      label: '门票降一档', snap: 'cs-b-ticket-sel', extra: ['cs-line-ops'],
      notes: [
        { req: 'I16', card: 'i16', what: '门票出单项操作，多「降一档」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) { k.use('i16', 0, [1]); csF9(k, k.n(2)); },
    },
    {
      label: '锁着', snap: 'cs-single',
      notes: [
        { req: 'I04', card: 'i04', what: '账单头出「已锁单」' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) { csmLockPill(k, k.n(1)); csF9(k, k.n(2)); },
    },
    {
      label: '更多', snap: 'cs-more',
      notes: [
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
        { req: 'I11', card: 'i11', what: '加「取消入场」，有消费是灰的' },
        { req: 'I18', card: 'i18', what: '买单不离场能用了，切收款勾选' },
        { req: 'I04', card: 'i04', what: '加「只打单」，锁单、解锁能用' },
      ],
      patch(k) {
        csF9(k, k.n(1));
        csmMoreCancel(k, k.n(2), false); // A8060 挂着足疗、房费：不能这样取消
        csmMoreStay(k, k.n(3));
        csmMoreLock(k, k.n(4));
      },
    },
    {
      label: 'F8 押金', snap: 'cs-f8', extra: ['cs-ticket-ops'],
      notes: [
        { req: 'I05', card: 'i05', what: '押金按档位算好，默认选推荐的' },
        { req: 'I04', card: 'i04', what: 'F9 改「打单并锁单」' },
      ],
      patch(k) { k.use('i05', 0, [1]); csF9(k, k.n(2)); },
    },
  ],
});
