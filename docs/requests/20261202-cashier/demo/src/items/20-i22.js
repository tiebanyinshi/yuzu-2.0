/* I22 中栏把这次结的每张牌一段接一段往下排；快捷键提示挪到中栏顶上；底部吸底一行写总计；Tab 换手牌保留。补丁在 80-lib-cs-main.js 的 csmSegs */
item({
  id: 'i22', rev: 2, group: '收银台', ids: ['I22'], short: '中栏连续排全部手牌', kind: '改现有功能', side: '前端',
  title: '中栏把这次结的每张手牌一段接一段往下排，底部吸底一行写总计；Tab 换手牌保留',
  crop: [76, 56, 960, 690],
  tweak: '按新规矩去掉了：吸底一行里的「消费 ¥x」，只留张数、优惠、应收（不用重评）。你问的「爸爸」「妈妈」「孩子」是演示数据里发卡台接待时登记的客人称呼，不是新加的字段。',
  now: [
    { img: 'img/now/cs-group.png', note: '同组 3 张一起结，中栏只显示当前 A8075 一张的明细；右边小票已经把 3 张都列出来了。' },
    { img: 'img/now/cs-group-tab1.png', note: '要看 A6010 的明细只能按 Tab 换过去，中栏整块换成那一张。' },
  ],
  steps: [
    { label: '3 张连续排，吸底一行总计', snap: 'cs-group', extra: ['cs-group-tab1', 'cs-group-tab2'],
      cap: '中栏按左栏顺序排 3 段，每段牌号行右边是本段小计，快捷键提示在顶上一行，底部吸底一行写张数、优惠、应收。',
      patch(k) {
        const { segs } = csmSegs(k, [['A8075', null], ['A6010', 'cs-group-tab1'], ['A8076', 'cs-group-tab2']], 'A8075', { n: 3, sum: '1,879' }, ['I22', 'I22', 'I22']);
        k.go(segs.A6010.firstElementChild, 1);
      } },
    { label: '按 Tab：跳到下一段', snap: 'cs-group-tab1', extra: ['cs-group', 'cs-group-tab2'],
      cap: '按 Tab 选中跳到 A6010 那一段，左栏同步换到 A6010，单项操作、退项照旧作用在选中的那一行。',
      patch(k) {
        const { box, segs } = csmSegs(k, [['A8075', 'cs-group'], ['A6010', null], ['A8076', 'cs-group-tab2']], 'A6010', { n: 3, sum: '1,879' });
        box.scrollTop = segs.A6010.getBoundingClientRect().top - box.getBoundingClientRect().top;
        k.mark(segs.A6010.firstElementChild, 'I22');
        k.go(k.tid('team-tag-A8076').closest('li'), 2);
      } },
    { label: '没勾的牌不排进中栏', snap: 'cs-group-skip', extra: ['cs-group', 'cs-group-tab1'],
      cap: 'A8076 这次不结：中栏只排 A8075、A6010 两段，吸底一行变成 2 张。',
      patch(k) {
        csmSegs(k, [['A8075', 'cs-group'], ['A6010', 'cs-group-tab1']], null, { n: 2, sum: '1,312' }, [null, 'I22', 'I22']);
        const box = k.tid('team-check-A8076'); if (box) box.checked = false;
      } },
  ],
  why: [
    '按你的评审意见改（12-02）：没勾的牌不排进中栏；每段的牌号行同一个样子，第一段不特殊；快捷键提示挪到中栏顶上；底部加一行吸底的总计，一行写完。',
    '几张一起结时，中栏一次看全这次要结的每张牌，不用 Tab 一张张换；Tab 照旧能用，按一下跳到下一段。',
    '底部一行总计，收银不用翻到最后也知道这次一共收多少、优惠了多少。',
  ],
  decided: [
    '没勾的牌不在中栏显示；每张牌的样子统一；底部吸底一行写全部账单的总计（含优惠），文字短，不超过一行。',
  ],
  eng: [
    '改现有功能，纯前端（收银台）。现在中栏只取当前一张牌的来访详情；右栏小票用的结账核对接口已经给了每张牌的明细和优惠，数据是现成的，吸底总计也从这份数据算。',
    '每段 = 牌号行（右边写本段小计）+ 明细行，段上带 data-testid="bill-seg-<牌号>"，吸底一行 data-testid="bill-total-bar"；↑↓ 跨段选明细，Tab 改成跳到下一段。单项操作（打折、退项等）要那张牌的来访详情：按张各取一份（一次最多 30 张），先不加批量接口。',
    '只勾了一张时中栏照现在的样子（快捷键提示留在牌号行、底部照旧「本手牌 x 项 + 门票 · 小计」）；几段连着排时不出「这张手牌还没有挂消费」那句空白提示。不动后端、不用迁移。',
    '测：组件级单测：3 张勾 2 张时中栏只有 2 段；吸底总计 = 结账核对接口返回的应收；Tab 从第 1 段跳到第 2 段。',
  ],
});
