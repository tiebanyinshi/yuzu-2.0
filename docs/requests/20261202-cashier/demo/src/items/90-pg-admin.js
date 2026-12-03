/* 按页面合并：后台「手牌与前台」：前台规则页签（I24、I05）+ 手牌池页签（I10、I12），直接套卡片的补丁 */
page({
  id: 'pg-admin-rules', title: '后台 · 手牌与前台', crop: [300, 56, 1052, 760],
  states: [
    {
      label: '前台规则', snap: 'adm-tags-rules',
      notes: [
        { req: 'I24', card: 'a-auth', what: '标题改「打折下限与押金」：四档下限也管门票打折、整单打折、减免、抹零' },
        { req: 'I05', card: 'a-deposit', what: '去掉「手牌押金先填好的金额」：押金最低一张门票' },
        { req: 'I05', card: 'a-deposit', what: '加「押金推荐下一档（%）」，默认 50' },
        { req: 'I05', card: 'a-deposit', what: '加「押金含其他未结消费」，默认开' },
      ],
      patch(k) { k.use('a-auth', 0, [1]); k.use('a-deposit', 0, [2, 3, 4]); },
    },
    {
      label: '手牌池', snap: 'adm-tags-pool', crop: [0, 0, 1440, 900],
      notes: [
        { req: 'I10', card: 'a-tags', what: '每张牌标上 / 下 / 通，区标题后面批量设' },
      ],
      patch(k) { k.use('a-tags', 0, [1]); k.go(k.tid('admin-tag-C8568'), 2); },
    },
    {
      label: '单张牌', snap: 'adm-tag-dialog', crop: [240, 0, 960, 900],
      notes: [
        { req: 'I10', card: 'a-tags', what: '加「上下柜」：上柜 / 下柜 / 通柜' },
        { req: 'I12', card: 'a-tags', what: '专属：只读，在管家部配' },
      ],
      patch(k) { k.use('a-tags', 1, [1, 2]); },
    },
  ],
});
