/* I02 退款 / 反结账：去掉申请，有权限的本人直接办，没权限的请经理当场授权，办完单子上马上看到（改动在 81-lib-cs-pay.js，「记录与授权」页面块也用） */
{
  item({
    id: 'i02', rev: 2, group: '收银台', ids: ['I02'], short: '退款反结账当场办', kind: '改现有功能', side: '前后端',
    title: '退款 / 反结账不再走申请：有权限的本人直接办，没权限的请经理当场刷卡授权，办完单子上马上看到',
    tweak: '按新规矩去掉了：授权框里读卡格的提示字，「没带卡：点一位经理，再输他的密码」改成「授权人」，点人和密码照原来授权框的两格并排（同 I17）；「我提交的申请」改成灰掉划掉（原来直接删）。流程、按钮没变（不用重评）。',
    crop: [384, 0, 672, 900],
    now: [
      { img: 'img/now/cs-b-records-0001.png', note: '收银员在结账记录里打开一张单，底下是「申请部分退款」「申请反结账」「我提交的申请」。交了申请只弹一条会消失的提示，要等值班经理另找地方批，客人在柜台前等不到结果。' },
      { img: 'img/now/cs-requests.png', crop: [0, 0, 920, 560], note: '批申请在单独的「收银申请」页，侧栏没有入口，值班经理只能从通知点进去。' },
    ],
    steps: [
      {
        label: '单子底下：「部分退款」「反结账」', snap: 'cs-b-records-0001',
        cap: '周小舟（前台，没有退款、反结账权限）打开 A8065 上一次来的单：底下只剩「部分退款」「反结账」，「我提交的申请」去掉。',
        patch(k) {
          const { voidBtn } = csRecButtons(k, ['I02', 'I02']);
          k.go(voidBtn, 1);
        },
      },
      {
        label: '填原因、确认', snap: 'cs-b-records-0001', extra: ['r2a-void-form'],
        cap: '和现在有权限的人看到的一样：说明、从哪个钱箱退现金、原因、「确认反结账」。',
        patch(k) {
          const r = csRecVoidPanel(k);
          if (!r) return;
          k.mark(r.panel, 'I02');
          k.go(r.ok, 2);
        },
      },
      {
        label: '没权限：经理当场刷卡授权', snap: 'cs-b-records-0001', extra: ['r2a-void-form', 'cs-b-auth'],
        cap: '周小舟没权限，确认后弹现有的当场授权框，写清哪张单、退多少、原因；经理刷权限卡，或点名字输密码。',
        patch(k) {
          csRecVoidPanel(k);
          const r = csRecAuthVoid(k, ['I02', 'I17', 'I17']);
          if (r) k.go(r.card.querySelector('input'), 3);
        },
      },
      {
        label: '办完：「已反结账」和授权人', snap: 'cs-b-records-0001', extra: ['r2a-records-voided'],
        cap: '授权一过就办完：单号后面挂「已反结账」，下面一条写谁反结账、谁授权的和原因。',
        patch(k) {
          const rc = k.q('[role="dialog"] [data-testid="checkout-receipt"]'); // 背后的历史账单里也有一张单，只改弹窗里的
          const head = rc && rc.firstElementChild;
          const badge = k.from('r2a-records-voided', '[data-testid="checkout-receipt"] .bg-clay-soft');
          const note = k.from('r2a-records-voided', '[data-testid="checkout-receipt"] [role="status"]');
          if (!head || !badge || !note) return;
          head.appendChild(badge);
          note.querySelector('p').textContent = '周小舟 于 12/3 03:56 反结账 · 授权 张经理';
          note.querySelector('p + div').textContent = '收款方式记错。储值消费已按原单撤销，团购券登记已作废，客人恢复为在店未结。';
          head.after(note);
          k.remove(k.tid('checkout-refund-request'));
          k.remove(k.tid('checkout-void-request'));
          k.remove(k.tid('checkout-my-requests'));
          k.mark(note, 'I02');
          k.toast('已反结账 JZ20261202-0001', '客人恢复为在店未结；退给客人的现金 ¥521.00 计入你当班的交班表', 'success');
        },
      },
    ],
    why: [
      '按你的评审意见改（12-03）：退款、反结账的申请去掉。有权限的收银本人直接办；没权限的当场请经理刷卡授权，授权完马上办完，客人在柜台前就能拿到结果。',
      '收银台上只剩「部分退款」「反结账」两个按钮，谁看到的都一样。填的东西和现在有权限的人一样（退哪几项、从哪个钱箱退、原因），只多一个授权框。',
      '授权用现有的当场授权框，刷权限卡为主，没带卡就点经理的名字再输密码（和 I17 同一个框）。办完单子上写谁办的、谁授权的。',
      '以前交过的申请照旧能在「收银申请」页查到、批完；收银台不再新交申请，也不再从收银台链过去。',
    ],
    eng: [
      '前端：结账记录的单子详情去掉「申请部分退款」「申请反结账」「我提交的申请」（RefundPanel 的 asRequest 分支、VoidRequestForm 不再从这里用），有 frontdesk.checkout 的人都出「部分退款」「反结账」。点确认时本人没有 frontdesk.refund / frontdesk.checkoutVoid，就弹现有的 AuthorizeDialog（I17 改的刷卡版），拿到授权编号再调原来的接口；有权限的照旧直接调。',
      '后端：POST /api/frontdesk/checkouts/:id/void 和 /checkouts/:id/refunds 的 guard 从 frontdesk.checkoutVoid / frontdesk.refund 放宽到 frontdesk.checkout，请求多一个可选的 grantId；处理里按「本人有权限」或「授权人有权限」二选一核对，授权在同一事务里核销（lockGrant，5 分钟、只能用一次照旧），授权范围绑定结账单号和金额（退款再绑退的明细），审计 detail 写 approverId / approverName。结账单详情带上授权人名字，给「已反结账 · 授权」和退款单那一行用。',
      '迁移：只改 auth_grants 的用途约束，加 checkout_void、checkout_refund 两个用途。照 AGENTS.md 在当时的约束上追加（读出原表达式再 OR 上新用途，写法同 162_customer_workbench.sql），不照旧名单重建；GRANT_PURPOSES、PURPOSE_RULES 各加两项。迁移号先在 ROADMAP 第 7 节登记。',
      '不动的：cashier_requests 表、收银申请的接口和 /crm/cashier-requests 页都不删、不改，老申请照旧能查、能批、会失效。',
      '测：没权限也不带授权调反结账、开退款单 → 403；带值班经理的授权 → 办成，审计里有授权人；同一个授权编号再用一次 → GRANT_INVALID；授权里的结账单和请求的对不上 → 拒绝。',
    ],
    decided: [
      '退款、反结账不再走申请：有权限的本人直接办，没权限的当场请经理授权，授权完马上办完。',
      '能授权的是有这项权限的人（现在是值班经理、店总、店主）；刷权限卡为主，没带卡点人输密码。',
      '办完单子上马上写「已反结账」、谁办的、谁授权的，没有「待审批」。',
      '原来那两条（一单能不能多张申请、有申请时能不能直接办）都没有申请了，作废。',
    ],
    bizAsk: ['部分退款一单能退几次？我们建议不限次数，每次都要有权限或当场授权。'],
  });
}
