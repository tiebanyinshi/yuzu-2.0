/* 收银台结账主界面上的改动：卡片（i22、i06、i04、i11、i18 那几处）和页面块（pg-cashier-main）共用同一份。名字都带 csm 前缀 */

const CSM_PILL = 'tap relative flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line px-2.5 font-semibold whitespace-nowrap text-ink-2 hover:border-line-strong';
const CSM_KBD = 'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-line-strong bg-card px-1 text-[12px] font-semibold text-ink-3 shadow-[0_1px_0_var(--color-line-strong)]';
/** 金额照页面的写法（yuan 已带千分位） */
const csmMoney = (yuan) => `<span class="num inline-flex items-baseline whitespace-nowrap text-[15px] font-bold text-ink"><span class="mr-[0.12em] text-[length:max(12px,0.72em)] font-semibold opacity-70">¥</span><span>${yuan}</span><span class="text-[length:max(12px,0.78em)] opacity-70">.00</span></span>`;

/**
 * I22：中栏把这次结（勾上）的牌一段接一段往下排。
 * order：[牌号, 来源] 按左栏顺序；来源 null = 这一页自己，快照名 = extra 里那张的中栏，'=' = 照抄这一页这张、只换牌号（同组只有门票的几张长得一样）。
 * cur：选中明细所在的那张；bar：吸底一行 { n 张数, sum 应收（元，带千分位） }；tags：[快捷键提示, 连续的几段, 吸底一行] 三处的标注（null 不标）
 */
function csmSegs(k, order, cur, bar, tags = []) {
  const main = k.tid('bill-main');
  const box = main.querySelector('[data-testid="bill-lines"]');
  const pristine = main.cloneNode(true);
  const parts = (root) => {
    const lines = root.querySelector('[data-testid="bill-lines"]');
    // 「还没有挂消费」那句是一张牌时的空白提示，几段连着排时不要
    return { head: root.querySelector('[data-testid="bill-tag"]').parentElement, rows: [...lines.children].filter((r) => r.tagName !== 'P'), foot: lines.nextElementSibling };
  };
  const own = parts(main);
  // 「↑↓ 选择 · → 单项操作 · Del 退项」从牌号行挪到中栏顶上，和「Ctrl Z 打开操作记录」放一起；一行放得下，字缩短一点
  const hint = own.head.querySelector(':scope > .ml-auto');
  const top = main.querySelector('[role="tablist"] > .ml-auto');
  if (hint && top) top.insertAdjacentHTML('afterbegin', `${hint.innerHTML} · `);
  if (top) { k.swapText(top, '单项操作', '单项'); k.swapText(top, '打开操作记录', '操作记录'); }
  const segs = {};
  const built = order.map(([code, src]) => {
    let p = own;
    if (src === '=') { const c = pristine.cloneNode(true); c.querySelector('[data-testid="bill-tag"]').textContent = code; p = parts(c); }
    else if (src) p = parts(k.from(src, '[data-testid="bill-main"]'));
    // 每一段的牌号行一个样式：浅底分段，右边写本段小计（原来在中栏底部）
    p.head.querySelector(':scope > .ml-auto')?.remove();
    p.head.classList.remove('shrink-0');
    p.head.classList.add('bg-paper-2');
    const sub = p.foot.lastElementChild;
    sub.classList.add('ml-auto', 'text-[12.5px]', 'text-ink-3');
    p.head.append(sub);
    if (code !== cur) p.rows.forEach((r) => [r, ...r.querySelectorAll('[aria-pressed="true"]')].forEach((b) => { if (b.getAttribute('aria-pressed') === 'true') { b.setAttribute('aria-pressed', 'false'); b.classList.remove('bg-pine-tint'); } }));
    const seg = document.createElement('div');
    seg.setAttribute('data-testid', `bill-seg-${code}`);
    seg.append(p.head, ...p.rows);
    segs[code] = seg;
    return seg;
  });
  if (!order.some(([, s]) => !s)) own.head.remove();
  box.replaceChildren(...built);
  // 吸底一行（原来「本手牌 x 项 + 门票 · 小计」那一条）：张数、优惠、应收
  own.foot.setAttribute('data-testid', 'bill-total-bar');
  own.foot.innerHTML = `<span>${bar.n} 张 · 优惠 ¥0.00</span><span>应收 ${csmMoney(bar.sum)}</span>`;
  if (tags[0]) k.mark(top, tags[0]);
  // 连续的几段是滚动框，标签贴在框外会被裁掉：套一层不滚动的再标
  if (tags[1]) { const wrap = k.html('<div class="flex min-h-0 flex-1 flex-col"></div>'); box.before(wrap); wrap.append(box); k.mark(wrap, tags[1]); }
  if (tags[2]) k.mark(own.foot, tags[2]);
  return { main, box, segs, top, bar: own.foot };
}

/** I06：左栏底部「放下这组」前面加「全选 / 全不选」，同一个键来回切。state：all 全勾着 / some 勾了一部分（按一下的结果跟着它） */
function csmSelectAll(k, tag, state) {
  const drop = k.tid('team-drop'); if (!drop) return null;
  const btn = k.html(`<button type="button" class="${CSM_PILL} ml-auto" data-testid="team-toggle-all" data-state="${state}" aria-label="全选 / 全不选">全选 / 全不选 <kbd class="${CSM_KBD}">Ctrl A</kbd></button>`);
  drop.classList.remove('ml-auto');
  drop.before(btn);
  k.mark(btn, tag);
  return btn;
}

/** 把一张牌的这一行改成「这次结」的样子（照真实页面里勾上的那几行） */
function csmChecked(k, code) {
  const li = k.tid(`team-tag-${code}`)?.closest('li'); if (!li) return;
  li.classList.remove('opacity-60');
  const box = li.querySelector('input'); if (box) box.checked = true;
  const label = li.querySelector('label'); if (label) label.title = '这次结这张；点一下改成不结';
  li.querySelectorAll('.line-through').forEach((e) => e.classList.remove('line-through'));
  const st = [...li.querySelectorAll('span')].find((s) => s.textContent.trim() === '这次不结');
  if (st) { st.textContent = '这次结'; st.classList.remove('text-ink-3'); st.classList.add('text-pine'); }
}

/** I06：底 cs-team7-partial 的左栏，结了 B8189–B8192 以后：已结的不列，同组没结的 3 张默认全勾 */
function csmGroupLeft(k, tag) {
  for (const c of ['B8189', 'B8190', 'B8191', 'B8192']) k.remove(k.tid(`team-tag-${c}`)?.closest('li'));
  for (const c of ['B8186', 'B8187', 'B8188']) csmChecked(k, c);
  const team = k.tid('team-tags');
  k.swapText(team.firstElementChild, '勾了 4 / 7', '勾了 3 / 3');
  const ul = team.querySelector('ul');
  k.mark(ul, tag);
  return ul;
}

/** I06：底 cs-team7-partial 按「下一位」以后：左栏留在同组（csmGroupLeft），中栏打开 B8186，小票和应收跟着换成剩下的 3 张（跟着变的数，不标） */
function csmNextGroup(k, tag) {
  // 左栏当前那张（选中的样子）换到 B8186
  const curBtn = k.tid('team-tag-B8189'); const curCls = curBtn?.closest('li').className;
  const ul = csmGroupLeft(k, tag);
  const first = k.tid('team-tag-B8186');
  if (first && curCls) { first.closest('li').className = curCls; first.setAttribute('aria-pressed', 'true'); }
  const body = k.q('.yz-body');
  k.tid('bill-tag').textContent = 'B8186';
  const cap = [...k.tid('bill-tag').parentElement.querySelectorAll('span[title^="同行组"]')][0];
  if (cap) k.swapText(cap, '·7', '·3');
  k.swapText(body, 'B8189、B8190、B8191、B8192', 'B8186、B8187、B8188');
  const rc = k.tid('receipt');
  [['B8189', 'B8186'], ['B8190', 'B8187'], ['B8191', 'B8188']].forEach(([a, b]) => { const r = k.tid(`receipt-${a}`); if (r) { k.swapText(r, a, b); r.setAttribute('data-testid', `receipt-${b}`); } });
  k.remove(k.tid('receipt-B8192'));
  k.swapText(rc, '4 张手牌', '3 张手牌');
  k.swapText(body, '1,996', '1,497');
  return ul;
}

/** I04：锁着时账单头里一个状态胶囊（照页面已有的状态胶囊），放在入场时间（和同行组胶囊）后面 */
function csmLockPill(k, tag) {
  const head = k.tid('bill-tag')?.parentElement; if (!head) return null;
  let at = [...head.children].find((e) => (e.textContent || '').includes('入场'));
  if (at && at.nextElementSibling?.matches('span[title^="同行组"]')) at = at.nextElementSibling;
  const pill = k.html('<span class="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-[12px] leading-none font-semibold whitespace-nowrap bg-clay-soft text-clay" data-testid="bill-lock" data-state="locked">已锁单</span>');
  if (at) at.after(pill); else head.append(pill);
  k.mark(pill, tag);
  return pill;
}

/** 「更多」展开的命令里按文字找按钮 */
function csmMoreBtn(k, text) {
  const list = k.tid('cmd-more-list'); if (!list) return null;
  return [...list.querySelectorAll('button')].find((b) => (b.textContent || '').trim().endsWith(text)) || null;
}
/** 灰的「暂未开放」改成能用的样子 */
function csmEnable(b) { b.classList.replace('text-ink-4', 'text-ink-2'); b.removeAttribute('title'); }
/** 「更多 29」的数照展开的命令数改 */
function csmMoreCount(k) {
  const n = k.tid('cmd-more')?.querySelector('.num'); const list = k.tid('cmd-more-list');
  if (n && list) n.textContent = String(list.querySelectorAll('button').length);
}

/** I04：「更多」里加「只打单」（原来的 F9），「锁单」「解锁」接上；三个放一起 */
function csmMoreLock(k, tag) {
  const lock = csmMoreBtn(k, '锁单'), unlock = csmMoreBtn(k, '解锁');
  if (!lock || !unlock) return null;
  csmEnable(lock); csmEnable(unlock);
  lock.setAttribute('data-testid', 'cmd-lock'); unlock.setAttribute('data-testid', 'cmd-unlock');
  const only = lock.parentElement.cloneNode(true);
  k.swapText(only, '锁单', '只打单');
  only.querySelector('button').setAttribute('data-testid', 'cmd-print-only');
  const box = k.html('<span class="flex items-center gap-1.5"></span>');
  lock.parentElement.before(box);
  box.append(only, lock.parentElement, unlock.parentElement);
  csmMoreCount(k);
  k.mark(box, tag);
  return box;
}

/** I11：「更多」里「移除手牌」后面加「取消入场」；15 分钟内、没消费才能点，不然是灰的（on = 能点） */
function csmMoreCancel(k, tag, on) {
  const after = csmMoreBtn(k, '移除手牌'); if (!after) return null;
  const add = after.parentElement.cloneNode(true);
  const b = add.querySelector('button');
  b.lastChild.nodeValue = ' 取消入场';
  b.setAttribute('data-testid', 'cmd-cancel-entry');
  if (!on) { b.classList.replace('text-ink-2', 'text-ink-4'); b.disabled = true; }
  after.parentElement.after(add);
  csmMoreCount(k);
  k.mark(b, tag);
  return b;
}

/** I18：「更多」里灰的「⇧空格 买单不离场」改成能用：按它切 F12 收款里的「买单不离场」勾选 */
function csmMoreStay(k, tag) {
  const b = csmMoreBtn(k, '买单不离场'); if (!b) return null;
  csmEnable(b);
  b.setAttribute('data-testid', 'cmd-pay-stay');
  b.setAttribute('aria-pressed', 'false');
  b.setAttribute('aria-keyshortcuts', 'Shift+Space');
  k.mark(b, tag);
  return b;
}
