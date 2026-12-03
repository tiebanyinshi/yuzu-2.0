/* 后台「手牌与前台 → 前台规则」里「收银台」那一块的改动：卡片（a-auth、a-deposit）和页面块（pg-admin-rules）共用同一份 */

/** 照抓图时的位置，把页面滚到收银台规则这一块 */
function admRulesScroll(k) {
  const main = k.q('main'); const card = k.tid('cashier-rules');
  if (main && card) main.scrollTop += card.getBoundingClientRect().top - main.getBoundingClientRect().top - 16;
}

/** I24：标题「单项打折与押金」改「打折下限与押金」（四档下限也管门票打折、整单打折、减免、抹零）；不加设置项、不加说明 */
function admRulesAuth(k, tag) {
  const title = k.tid('cashier-rules').querySelector('h3 span');
  k.swapText(title, '单项打折与押金', '打折下限与押金');
  k.mark(title, tag);
}

/** I05：去掉「手牌押金先填好的金额」；加「押金推荐下一档（%）」和「押金含其他未结消费」。tags = [去掉, 比例, 开关] 三处的标注 */
function admRulesDeposit(k, tags) {
  // 去掉：押金按规则算，最低就是一张门票
  const dep = k.tid('rules-tag-deposit').closest('.flex.flex-col');
  [...dep.children].forEach((c) => { c.style.opacity = '0.45'; });
  dep.querySelector('label').classList.add('line-through');
  k.mark(dep, tags[0]);
  // 比例：照四档下限那几项的样子，输入框下面只回显换算出来的小时数（同「最低 9 折」）
  const up = k.tid('floor-cashier').closest('.flex.flex-col').cloneNode(true);
  const label = '押金推荐下一档（%）';
  up.querySelector('label').textContent = label;
  const i = up.querySelector('input');
  i.setAttribute('data-testid', 'rules-deposit-next-pct'); i.setAttribute('aria-label', label); i.value = '50';
  up.querySelector('p').textContent = '在店 6 小时起';
  dep.after(up);
  k.mark(up, tags[1]);
  // 开关：照「交班盲点」那一行，只写名字
  const blind = k.tid('rules-shift-blind').closest('label');
  const inc = blind.cloneNode(true);
  const box = inc.querySelector('input'); box.setAttribute('data-testid', 'rules-deposit-include-open'); box.checked = true;
  inc.querySelector('span').innerHTML = '<span class="font-semibold">押金含其他未结消费</span>';
  blind.before(inc);
  k.mark(inc, tags[2]);
}
