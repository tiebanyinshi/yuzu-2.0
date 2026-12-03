/* 按页面合并：发卡台。I08、I23、I09、I10、I12、I11 在发卡台上的改动叠在一起；补丁都在 82-lib-fd.js，和卡片用的是同一份 */
page({
  id: 'pg-frontdesk', title: '发卡台',
  states: [
    {
      label: '接待单', snap: 'fd-plan',
      notes: [
        { req: 'I09', card: 'i09', what: '顶栏加「团队接待」' },
        { req: 'I23', card: 'i23', what: '分到的 B、C 区都亮「本单」' },
        { req: 'I08', card: 'i08', what: '加一行「儿童区」' },
        { req: 'I08', card: 'i08', what: '人数加一格「儿童」' },
        { req: 'I08', card: 'i08', what: '类型里去掉「儿童」' },
        { req: 'I23', card: 'i23', what: '男宾 5 位分到 B、C 两个区' },
        { req: 'I08', card: 'i08', what: '每张牌都写类别' },
        { req: 'I08', card: 'i08', what: '儿童单独一段，配儿童牌' },
      ],
      patch(k) {
        fdTeamTool(k, k.n(1), false);
        fdKidArea(k, k.n(3), { from: 'area-male-B', used: 0, free: 20, note: '这一单 2 位儿童' });
        fdKidCount(k, k.n(4), 5, 2, true);
        fdKidCatOff(k, k.n(5));
        fdKidOrder(k, k.n(8), '普通');
        fdSpread(k, [k.n(6), k.n(2)], FD_SPREAD.slice(0, 5));
        fdCatEach(k, k.n(7), FD_SPREAD.slice(0, 5), '普通');
        k.go(k.tid('view-tags'), 1);
        k.go(k.tid('issue-go'), 2);
      },
    },
    {
      label: '手牌视图', snap: 'fd-tags', extra: ['r2d-fd-ask'],
      notes: [
        { req: 'I09', card: 'i09', what: '顶栏加「团队接待」' },
        { req: 'I08', card: 'i08', what: '区块里加「儿童 · K 区」' },
        { req: 'I10', card: 'i10', what: '可开的牌写空多久、上 / 下 / 通' },
        { req: 'I12', card: 'i12', what: '专属牌照「不能发」的样子' },
        { req: 'I11', card: 'i11', what: '取消整组：选项就是原因' },
      ],
      patch(k) {
        fdTeamTool(k, k.n(1), false);
        fdKidChip(k, k.n(2));
        fdReserved(k, k.n(4), 'C8568');
        fdIdle(k, k.n(3));
        fdCancelAsk(k, k.n(5));
        k.go(k.tid('view-areas'), 0);
      },
    },
    {
      label: '发出以后', snap: 'fd-issued',
      notes: [
        { req: 'I09', card: 'i09', what: '顶栏加「团队接待」' },
        { req: 'I09', card: 'i09', what: '组上写「T012 · 7 / 20」' },
        { req: 'I09', card: 'i09', what: '第一张 B8186 标「主」' },
        { req: 'I08', card: 'i08', what: '儿童牌写「儿童」' },
        { req: 'I08', card: 'i08', what: '加一行「儿童区」' },
        { req: 'I08', card: 'i08', what: '人数加一格「儿童」' },
      ],
      patch(k) {
        fdTeamTool(k, k.n(1), false);
        fdKidChips(k, k.n(4));
        fdTeamGroup(k, [k.n(2), k.n(3)], null);
        // 演示：这一组 5 位男宾、2 位儿童，B 区少发 2 张
        const b = k.tid('area-male-B'); k.swapText(b, '15 分钟发了 7 张', '15 分钟发了 5 张'); k.swapText(b, '空 77', '空 79');
        fdKidArea(k, k.n(5), { from: 'area-female-D', used: 2, free: 18, text: '1 分钟前发过', bar: 10 });
        fdKidCount(k, k.n(6), null, 0, false);
        k.go(k.tid('view-tags'), 1);
      },
    },
  ],
});
