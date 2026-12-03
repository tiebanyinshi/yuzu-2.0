/* I06 团队结账：全选 / 全不选（一个键切换），结一部分后「下一位」接着结同组。补丁在 80-lib-cs-main.js（csmSelectAll、csmGroupLeft、csmNextGroup） */
item({
  id: 'i06', rev: 3, group: '收银台', ids: ['I06'], short: '团队全选与下一位', kind: '缺陷', side: '前端',
  title: '团队结账：「全选 / 全不选」一个键切换；结一部分后「下一位」留在同组、剩下的默认全勾',
  crop: [76, 56, 960, 690],
  now: [
    { img: 'img/now/cs-team7-partial.png', note: '团队 7 张，左栏只写「勾了 4 / 7」，没有全选、全不选，只能 Tab 换牌、空格一张张切。' },
    { img: 'img/now/cs-team7-next.png', note: '结了 4 张以后按「下一位」：左栏变回全店的「在店手牌」，同组没结的 B8186、B8187、B8188 散在列表里，要重新敲牌号才能接着结。' },
  ],
  steps: [
    { label: '左栏底部加「全选 / 全不选」（Ctrl A）', snap: 'cs-team7-partial', cap: '「放下这组」前面多一个「全选 / 全不选」按钮，快捷键 Ctrl A，列表、勾选框、Tab / 空格都不动。',
      patch(k) { csmSelectAll(k, 'I06', 'some'); k.go(k.tid('checkout-start'), 1); } },
    { label: '结清：左栏留着同组', snap: 'cs-team7-settled', extra: ['cs-team7-partial'], cap: '结清页不变，左栏还是这一组：已结的 4 张不列，没结的 B8186、B8187、B8188 默认勾好。',
      patch(k) {
        for (const b of k.qa('button')) { if ((b.textContent || '').trim().startsWith('下一位')) k.go(b, 2); }
        // 左栏：现在结清那一刻已经变成全店的在店手牌；改后留着这一组
        const team = k.from('cs-team7-partial', '[data-testid="team-tags"]');
        const leftNow = k.q('main > section');
        if (team && leftNow) { leftNow.replaceWith(team); csmGroupLeft(k, 'I06'); csmSelectAll(k, 'I06', 'all'); }
      } },
    { label: '下一位：本组没结的 3 张，默认全勾', snap: 'cs-team7-partial', cap: '按「下一位」：左栏只剩同组没结的 3 张、全勾上（勾了 3 / 3），中栏打开 B8186，按「结账」就接着结。',
      patch(k) { csmNextGroup(k, 'I06'); csmSelectAll(k, 'I06', 'all'); } },
  ],
  why: [
    '按新规矩改（12-03）：结清页「下一位」后面不写「同组还剩 3 张」；左栏已结的几张不再灰着写「已结」，直接不列，同组没结的照旧勾好。左栏一变，这张请再看一次。',
    '按你的评审意见改（12-02）：「下一位」以后剩下的牌默认全勾；全选和全不选合成一个按钮、一个快捷键来回切。',
    '团队结了一部分，「下一位」直接留在同一组、剩下的都勾好，收银不用再一张张找牌、一张张勾，按「结账」就接着结。',
    '快捷键用 Ctrl A：收银台已经占用的是 ⌥数字、⌥0、⌥N、Ctrl Z，直接敲的字母进命令框，Ctrl A 没人用；光标在输入框里时 Ctrl A 照旧是全选文字。',
    '只加一个按钮，别的都不动。同组都结完了，「下一位」照旧回到全店的在店手牌。',
  ],
  decided: [
    '默认全勾；全选、全不选是同一个按钮、同一个快捷键，来回切换。',
  ],
  ask: [
    '全选 / 全不选的快捷键用 Ctrl A 行不行？要换别的键告诉我。',
  ],
  eng: [
    '是缺陷，纯前端（收银台）。服务端结账时已经返回「同组还剩哪几张」，新版没用。根因两处：① 团队列表跟着当前选中的那张牌算，牌一结清，列表就没了；②「下一位」直接清空当前选择。',
    '改法：结清后用服务端给的剩余手牌把团队留住（已释放的不列），「下一位」切到第一张没结的牌、剩下的全勾上；清掉上一轮记的「这次不结」。Ctrl A 在命令框以外的地方生效，在输入框里不拦截。',
    '按钮 data-testid="team-toggle-all"，data-state 写 all / some / none（全勾 / 部分 / 全不勾）；一组只有一张时不出这个按钮。不动后端、不用迁移。',
    '测：组件级单测：7 张结 4 张后，「下一位」的勾选状态是剩下 3 张全勾；Ctrl A 在全勾 / 部分勾两种状态下来回切；同组结完回到全店列表。',
  ],
});
