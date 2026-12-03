/* 按页面合并：管家部。I12 会员详情里的专属手牌、I09 团队预约（a-team 那张的五步照搬，图上的按钮能点着在状态之间走） */
page({
  id: 'pg-concierge', title: '管家部',
  states: [
    {
      label: '会员详情', snap: 'concierge-member',
      notes: [{ req: 'I12', card: 'i12', what: '加「专属手牌」：二选一、牌号' }],
      patch(k) { k.use('i12', 0, [1]); },
    },
    {
      label: '团队预约', snap: 'concierge-appts',
      notes: [
        { req: 'I09', card: 'a-team', what: '右上角：新建团队、上传团队预约' },
        { req: 'I09', card: 'a-team', what: '加两个小页签，按日期一行一个团' },
      ],
      patch(k) {
        k.use('a-team', 0, [1, 2]);
        k.go(k.tid('team-upload'), 2);
        k.go(k.tid('team-new'), 4);
        k.go(k.q('[data-edit="T012"]'), 4);
        k.go(k.tid('tab-team-pkg'), 5);
      },
    },
    {
      label: '上传', snap: 'r2d-cg-appt-new',
      notes: [{ req: 'I09', card: 'a-team', what: '上传：选 Excel、下载模板' }],
      patch(k) { k.use('a-team', 1, [1]); k.go(k.tid('team-upload-pick'), 3); },
    },
    {
      label: '预览', snap: 'r2d-cg-appt-new',
      notes: [
        { req: 'I09', card: 'a-team', what: '先预览：每行新建 / 更新 / 有错' },
        { req: 'I09', card: 'a-team', what: '有错的行写原因、不导入' },
      ],
      patch(k) { k.use('a-team', 2, [1, 2]); k.go(k.tid('team-upload-import'), 1); },
    },
    {
      label: '修改一个团', snap: 'r2d-cg-appt-new',
      notes: [{ req: 'I09', card: 'a-team', what: '新建 / 修改：字段同模板的列' }],
      patch(k) { k.use('a-team', 3, [1]); k.go(k.tid('team-save'), 1); },
    },
    {
      label: '团队套餐', snap: 'concierge-appts',
      notes: [{ req: 'I09', card: 'a-team', what: '团队套餐：名称、每人价、项目' }],
      patch(k) { k.use('a-team', 4, [1]); k.go(k.tid('tab-team'), 1); },
    },
  ],
});
