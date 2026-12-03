/* 收银台「收款」「操作记录」「结账记录」上的改动：卡片（i13、i15、i18、i19、i17、i03、i02）和页面块（pg-cashier-pay、pg-cashier-records）共用同一份 */
/* tag 不给就只改不标（别的卡片借这个样子时用） */

const CSP_KBD = 'inline-flex h-5 min-w-5 items-center justify-center rounded-[5px] border border-line-strong bg-card px-1 text-[12px] font-semibold text-ink-3 shadow-[0_1px_0_var(--color-line-strong)]';
const CSP_INPUT = 'rounded-md border border-line-strong bg-card px-3.5 text-ink outline-none transition-[border-color,box-shadow] placeholder:text-ink-4 hover:border-ink-4 focus:border-pine focus:shadow-[0_0_0_3px_rgb(36_73_58/0.12)] disabled:bg-paper-2 disabled:text-ink-3 aria-[invalid=true]:border-clay';
const CSP_LINK = 'shrink-0 text-[12.5px] font-semibold text-pine underline-offset-2 hover:underline';
const CSP_CHIP = 'tap relative h-8 rounded-full border px-3 text-[12.5px] font-semibold disabled:opacity-50 border-line bg-card text-ink-2 hover:border-line-strong';
const CSP_HISTORY = '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-history size-4" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"></path><path d="M3 3v5h5"></path><path d="M12 7v5l4 2"></path></svg>';
const cspMark = (k, el, tag) => (el && tag ? k.mark(el, tag) : el);
/** 表单里的一个字段（标签 + 控件 + 回显的值），照会员工作台建档表单的 class */
const cspField = (label, inner, echo) => `<div class="flex flex-col gap-1.5"><div class="flex items-baseline justify-between gap-3"><label class="text-[13px] font-semibold text-ink-2">${label}</label></div>${inner}${echo ? `<p class="text-[12.5px] text-ink-3">${echo}</p>` : ''}</div>`;
/** 删掉的元素：灰掉 + 删除线（照后台规则那一块的做法），不直接删 */
const cspStrike = (el) => { if (el) { el.style.opacity = '0.45'; el.classList.add('line-through'); el.setAttribute('data-state', 'removed'); } return el; };

/* ---------- 收款区（F12 以后的 pay-dock） ---------- */

/** I15 / I13：「待收」那一行常驻「充值 / 续充」，样式照命令栏的小按钮。已是会员弹续充，不是会员弹办卡充值 */
function csPayTopup(k, tag) {
  const dock = k.tid('pay-dock'); if (!dock) return null;
  const row = dock.firstElementChild; const label = row.firstElementChild;
  const wrap = k.html('<div class="flex items-center gap-2"></div>');
  const btn = k.html('<button type="button" data-testid="pay-topup" class="flex h-8 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold hover:border-line-strong text-ink-2">充值 / 续充</button>');
  label.replaceWith(wrap); wrap.append(label, btn);
  return cspMark(k, btn, tag);
}

/** I18：收款按钮上面一个勾选「买单不离场」，只写名字；键位 ⇧空格（原来「更多」里那条）改成切这个勾选 */
function csPayStay(k, on, tag) {
  const go = k.tid('pay-go'); if (!go) return null;
  const box = k.html(`<label class="mb-2 flex items-center gap-2 text-[13px] text-ink-2"><input class="size-[18px]" type="checkbox" data-testid="pay-stay" aria-label="买单不离场" aria-keyshortcuts="Shift+Space"><span class="font-semibold">买单不离场</span><span class="flex items-center gap-0.5"><kbd class="${CSP_KBD}">⇧</kbd><kbd class="${CSP_KBD}">空格</kbd></span></label>`);
  box.querySelector('input').checked = on;
  go.before(box);
  return cspMark(k, box, tag);
}
/** I18：勾上「买单不离场」才多一行「在做的钟一起结」，默认勾上 */
function csPayStayClock(k, box, tag) {
  const clock = k.html('<label class="mb-2 ml-6 flex items-center gap-2 text-[13px] text-ink-2"><input class="size-[18px]" type="checkbox" data-testid="pay-stay-clock" aria-label="在做的钟一起结"><span>在做的钟一起结</span></label>');
  clock.querySelector('input').checked = true;
  box.after(clock);
  return cspMark(k, clock, tag);
}

/** I15：选会员卡时按钮写这单能扣多少（底 cs-member-wallet：顾青山储值 ¥252，这单 ¥797） */
function csPayCanTake(k, tag) {
  const go = k.tid('pay-go');
  k.swapText(go, '收 ¥797.00', '可扣 ¥252.00');
  go.setAttribute('data-state', 'partial');
  return cspMark(k, go, tag);
}

/** I15：会员卡扣完灰掉（照「扫码支付」没开时的灰法），收款方式自动换到人民币现金；标在整排收款方式上 */
function csPayToCash(k, tag) {
  const pills = k.tid('pay-methods');
  const wallet = pills.querySelector('[data-pay="wallet"]'); const cash = pills.querySelector('[data-pay="cash"]');
  wallet.classList.remove('border-pine', 'bg-pine', 'text-paper'); wallet.classList.add('border-line', 'bg-card', 'text-ink-2');
  wallet.setAttribute('aria-pressed', 'false'); wallet.disabled = true; wallet.setAttribute('data-state', 'spent');
  cash.classList.remove('border-line', 'bg-card', 'text-ink-2'); cash.classList.add('border-pine', 'bg-pine', 'text-paper');
  cash.setAttribute('aria-pressed', 'true');
  k.swapText(k.tid('pay-go'), '会员卡 收', '人民币现金 收');
  cspMark(k, pills, tag);
  return { wallet, cash, pills };
}

/**
 * I13 / I15 充值弹窗：外框照会员工作台「新建会员」，档位照「会员档阶」那一排，收款方式照「会员充值」（要 extra: a-wb-new2、a-wb-recharge3）。
 * 不写说明：能覆盖这单的最低档用已有的选中样式；金额下面只回显「这单可扣」。
 * o = { title, sub, enroll（不是会员：上面多手机号、姓名、卡类型）, canTake, submit }
 */
function csPayTopupDialog(k, o) {
  const wrap = k.from('a-wb-new2', 'div.fixed.inset-0.z-50');
  const dlg = wrap.querySelector('[role="dialog"]');
  dlg.classList.replace('max-w-xl', 'max-w-2xl');
  dlg.setAttribute('data-testid', 'topup-dialog');
  dlg.querySelector('h2').textContent = o.title;
  dlg.querySelector('header p').textContent = o.sub;
  const req = '<span class="ml-0.5 text-clay" aria-hidden="true">*</span>';
  const seg = `<div role="radiogroup" aria-label="卡类型" class="relative inline-flex rounded-md bg-paper-2 p-1 w-full"><span aria-hidden="true" class="mo-indicator rounded-[9px] bg-card shadow-[0_1px_2px_rgb(28_35_31/0.1)]" data-settled="true" style="transform: translate3d(4px, 4px, 0px); width: calc(50% - 4px); height: 36px;"></span><button type="button" role="radio" aria-checked="true" class="tap relative flex-1 rounded-[9px] font-semibold whitespace-nowrap transition-colors duration-150 disabled:opacity-40 h-9 px-3.5 text-[13.5px] text-ink">电子卡</button><button type="button" role="radio" aria-checked="false" class="tap relative flex-1 rounded-[9px] font-semibold whitespace-nowrap transition-colors duration-150 disabled:opacity-40 h-9 px-3.5 text-[13.5px] text-ink-3 hover:text-ink">实体匿名卡</button></div>`;
  const money = `<div class="relative"><span class="pointer-events-none absolute top-1/2 left-3.5 -translate-y-1/2 font-semibold text-ink-3 text-[15px]">¥</span><input inputmode="decimal" autocomplete="off" data-testid="topup-amount" aria-label="充值金额" class="${CSP_INPUT} num w-full font-semibold h-11 pl-8 text-[15px]" value="5000"></div>`;
  const body = k.html(`<div class="grid gap-5">
    ${o.enroll ? `<div class="grid gap-4 sm:grid-cols-3" data-csp="enroll">
        ${cspField('手机号' + req, `<input class="${CSP_INPUT} h-11 w-full num" inputmode="tel" data-testid="topup-phone" aria-label="手机号" value="13800138000">`)}
        ${cspField('姓名' + req, `<input class="${CSP_INPUT} h-11 w-full" data-testid="topup-name" aria-label="姓名" value="王先生">`)}
        ${cspField('卡类型', seg)}
      </div>` : ''}
    <div class="grid gap-4${o.enroll ? ' border-t border-line pt-5' : ''}" data-csp="recharge">
      <div data-csp="ladder"></div>
      <div class="grid items-start gap-4 sm:grid-cols-2">
        ${cspField('充值金额', money, `这单可扣 ¥${o.canTake}`)}
        <div class="flex flex-col gap-1.5"><label class="text-[13px] font-semibold text-ink-2">收款方式</label><div data-csp="methods"></div></div>
      </div>
    </div></div>`);
  // 会员工作台「会员档阶」那一排的真实卡片：去掉 L0（免费注册）和阶位小格；能覆盖这单的最低档（L1）用原来的选中样式
  const ladder = k.from('a-wb-recharge3', '[data-testid="member-grade-ladder"]');
  ladder.className = 'pb-1'; ladder.setAttribute('data-testid', 'topup-ladder');
  const row = ladder.firstElementChild;
  row.className = 'flex gap-1.5'; row.setAttribute('role', 'radiogroup'); row.setAttribute('aria-label', '充值档位');
  row.firstElementChild.remove();
  [...row.children].forEach((c) => { c.classList.add('min-w-0', 'flex-1'); c.querySelector(':scope > div')?.remove(); c.setAttribute('role', 'radio'); c.setAttribute('aria-checked', 'false'); });
  const first = row.firstElementChild;
  first.classList.remove('border-line', 'bg-card'); first.classList.add('border-pine', 'bg-pine-tint');
  first.querySelector('p').classList.replace('text-ink-2', 'text-pine');
  first.setAttribute('aria-checked', 'true'); first.setAttribute('data-state', 'selected');
  body.querySelector('[data-csp="ladder"]').replaceWith(ladder);
  const methods = k.from('a-wb-recharge3', 'div.grid.grid-cols-5.gap-2');
  methods.classList.replace('gap-2', 'gap-1.5');
  body.querySelector('[data-csp="methods"]').replaceWith(methods);
  dlg.querySelector('.scroll-thin').replaceChildren(body);
  dlg.querySelector('[data-testid="member-form-back"]')?.remove();
  const submit = dlg.querySelector('[data-testid="member-form-submit"]');
  submit.textContent = o.submit; submit.setAttribute('data-testid', 'topup-submit');
  const cancel = [...dlg.querySelectorAll('footer button')].find((b) => b.textContent.trim() === '取消');
  k.q('.yz-body').appendChild(wrap);
  return { dlg, body, first, submit, cancel, enroll: body.querySelector('[data-csp="enroll"]'), recharge: body.querySelector('[data-csp="recharge"]') };
}

/** 底 cs-group-pay（A8075、A6010 一起结）：抓图时 A8076（这次不结）的勾被记成了勾上，补回来 */
function csPayGroupFix(k) { const b = k.tid('team-check-A8076'); if (b) b.checked = false; }

/** I13：办完会员，这次结的有两张牌时问一句记到哪张（问话照「改票种」，要 extra: cs-ticket-ops） */
function csPayAskTag(k, tag) {
  const opt = (n, label, sub, on) => `<button type="button" aria-pressed="${on}" class="flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px] ${on ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2'}"><span class="num text-ink-3">${n}</span><span><span class="block font-semibold">${label}</span><span class="block text-[12px] text-ink-3">${sub}</span></span></button>`;
  const ask = k.from('cs-ticket-ops', '[data-testid="ask-panel"]');
  ask.setAttribute('aria-label', '会员');
  const [title, prompt] = ask.firstElementChild.querySelectorAll(':scope > span');
  title.textContent = '会员';
  prompt.textContent = '会员卡（王先生）记到哪张手牌？';
  const opts = ask.querySelector(':scope > .mt-2');
  opts.innerHTML = opt(1, 'A8075', '爸爸 · ¥627.00', true) + opt(2, 'A6010', '妈妈 · ¥685.00', false);
  const inp = k.tid('cashier-search');
  inp.parentElement.before(ask);
  inp.setAttribute('placeholder', '按数字键选，或 ↑ ↓ 再回车');
  cspMark(k, ask, tag);
  return { ask, first: opts.firstElementChild };
}

/* ---------- 团购券（F11） ---------- */

/** I19：F11 不先问平台，直接扫券码（底 cs-f11-code） */
function csPayF11(k, tag) {
  const ask = k.tid('ask-panel');
  const prompt = ask && k.byText('美团：扫券码，或手敲再回车', { within: ask });
  if (!prompt) return null;
  prompt.textContent = '扫券码，或手敲再回车';
  return cspMark(k, prompt, tag);
}
/** I19：扫到券当场核销，提示和「整单优惠与调整」里那一行都写「已核销」（底 cs-f11-staged）。tags = [提示, 券那一行] */
function csPayCoupon(k, tags, o = { amount: '398.00', name: '双人汤泉套餐' }) {
  const toast = k.toast(`美团券已核销 ¥${o.amount}`, o.name, 'success');
  const adj = k.tid('bill-adjust');
  const tip = adj && k.byText('收款时自动带上', { within: adj });
  if (tip) tip.textContent = '已核销';
  const row = adj && adj.querySelector('.mt-1');
  if (row) row.setAttribute('data-state', 'verified');
  cspMark(k, toast, tags && tags[0]);
  cspMark(k, row, tags && tags[1]);
  return { toast, row, adj };
}

/* ---------- 买单不离场结好以后（底 r2b-a8061） ---------- */

/** I18：结好以后手牌不收回：账单头那一行后面写「已买单 ¥797.00」；结过的足疗不再列；门票那行写已收，接着从入场算。tags = [账单头, 门票] */
function csPayStaySettled(k, tags) {
  const zero = (el, from) => k.swapText(el, from, '0');
  const main = k.tid('bill-main');
  const stay = k.byText('入场 03:33 · 在店 12时23分', { within: main });
  stay.appendChild(k.html('<span> · <span class="font-semibold text-ink-2" data-testid="bill-paid-stay">已买单 ¥797.00</span></span>'));
  main.setAttribute('data-state', 'paid-stay');
  k.remove(k.tid('line-34')?.parentElement);
  const ticket = k.tid('line-ticket');
  zero(ticket.lastElementChild, '599');
  k.swapText(ticket, '按在店时长计，结账那一刻为准', '已收 ¥599.00');
  // 跟着变的数：左栏、小计、右栏小票、应收
  const tag = k.tid('team-tag-A8061');
  zero(tag, '797'); k.swapText(tag, '· 1 项', '· 0 项');
  const foot = main.lastElementChild;
  zero(foot, '797'); k.swapText(foot.querySelector('.num'), '1', '0');
  const rc = k.tid('receipt-A8061');
  [...rc.children].slice(2).forEach((e) => e.remove());
  zero(rc, '797'); zero(rc, '599');
  zero(k.tid('receipt'), '797');
  zero(k.tid('checkout-due'), '797');
  cspMark(k, stay, tags && tags[0]);
  cspMark(k, ticket, tags && tags[1]);
  return { stay, ticket };
}

/* ---------- 操作记录（底 cs-b-trail，A8065） ---------- */

const csrRow = (k, time, label, text, who, line = true) => k.html(`<li class="flex items-baseline gap-3 px-5 py-2.5 text-[13.5px]${line ? ' border-b border-line' : ''}"><span class="num w-[48px] shrink-0 text-[12.5px] text-ink-3">${time}</span><span class="min-w-0 flex-1"><span class="font-semibold">${label}</span> · ${text}</span><span class="shrink-0 text-[12px] text-ink-3">${who}</span></li>`);
/**
 * 操作记录加几行（最新的在上面）。o.void：03:46 结过一次、03:47 反结账（I03）；o.adjust：之后这次收银的打折、减免、押金（I17），
 * 本人做的、这笔还没付款的后面一个「撤销」（原来那条演示果汁的免单也是），押金刷过 POS 不能撤就没有；底下那句「要撤掉某一步……」灰掉划掉。
 */
function csRecTrail(k, o) {
  const trail = k.tid('bill-trail'); const ul = trail && trail.querySelector('ul');
  if (!ul) return {};
  ul.style.overflow = 'visible'; // 行不多，放开滚动框，免得最上面一行的标签被裁掉
  const r = { undos: [] }; const top = [];
  if (o.adjust) {
    r.rate = csrRow(k, '03:50', '打折', '单项打折 演示足疗 60 分钟（9 折，¥198.00 → ¥178.20）', '周小舟');
    r.reduce = csrRow(k, '03:49', '减免', '整单减免 ¥50.00（老客）', '周小舟');
    r.dep = csrRow(k, '03:48', '押金', '收押金 YJ20261202-0004 ¥100.00（银行卡，星POS）', '周小舟');
    top.push(r.rate, r.reduce, r.dep);
  }
  if (o.void) {
    r.exec = csrRow(k, '03:47', '反结账', '反结账 JZ20261202-0010（¥697.00，收款方式记错），恢复在店 · 授权 张经理', '周小舟');
    r.close = csrRow(k, '03:46', '结账', '结账 JZ20261202-0010（¥697.00）', '周小舟');
    top.push(r.exec, r.close);
  }
  ul.prepend(...top);
  if (o.adjust) {
    r.gift = [...ul.children].find((li) => li.textContent.includes('单项打折 演示果汁'));
    [r.rate, r.reduce, r.gift].forEach((li) => {
      if (!li) return;
      const what = li.children[1].textContent.split(' · ')[1].split('（')[0];
      const b = k.html(`<button type="button" class="${CSP_LINK}" data-testid="trail-undo" aria-label="撤销：${what}">撤销</button>`);
      li.appendChild(b); li.setAttribute('data-undo', 'yes'); r.undos.push(b);
    });
    r.undo = r.undos[0];
    r.foot = cspStrike(trail.querySelector(':scope > p'));
  }
  k.swapText(k.tid('mid-tab-trail'), '4', String(4 + top.length));
  return r;
}

/* ---------- 当场授权框（I17：刷权限卡为主） ---------- */

/** I17：说明改成刷权限卡；上面加一格「刷权限卡」；「授权人手机号」换成点人（只列能授权这一项的人），「授权人密码」照旧。tags = [刷卡（说明 + 读卡那一格）, 点人] */
function csRecAuth(k, dlg, tags) {
  const desc = dlg.querySelector('header p');
  k.swapText(desc, '后输入自己的账号密码', '后刷自己的权限卡');
  const grid = dlg.querySelector('form .grid');
  const card = k.html(cspField('刷权限卡', `<input class="${CSP_INPUT} h-11 w-full" readonly data-testid="authorize-card" aria-label="刷权限卡" data-state="waiting">`));
  grid.before(card);
  const phone = grid.querySelector('#authorize-username')?.closest('.flex.flex-col');
  const people = k.html(cspField('授权人', `<div class="flex flex-wrap gap-1.5" role="radiogroup" aria-label="授权人" data-testid="authorize-people"><button type="button" role="radio" aria-checked="false" class="${CSP_CHIP}">张经理</button><button type="button" role="radio" aria-checked="false" class="${CSP_CHIP}">林岚</button></div>`));
  if (phone) phone.replaceWith(people);
  cspMark(k, desc, tags && tags[0]);
  cspMark(k, card, tags && tags[0]);
  cspMark(k, people, tags && tags[1]);
  return { desc, card, people };
}

/* ---------- 结账记录里的单子（底 cs-b-records-0001：JZ20261202-0001，A8065 上一次来） ---------- */

/** I02：「申请部分退款」「申请反结账」改成「部分退款」「反结账」，「我提交的申请」去掉（灰掉划掉）。tags = [两个按钮, 去掉的链接]；不给 tags 就直接去掉 */
function csRecButtons(k, tags) {
  const refund = k.tid('checkout-refund-request'); const voidBtn = k.tid('checkout-void-request'); const my = k.tid('checkout-my-requests');
  k.swapText(refund, '申请部分退款', '部分退款');
  k.swapText(voidBtn, '申请反结账', '反结账');
  if (!tags) { k.remove(my); return { refund, voidBtn }; }
  cspMark(k, refund, tags[0]); cspMark(k, voidBtn, tags[0]);
  if (my) { cspStrike(my); my.setAttribute('aria-disabled', 'true'); cspMark(k, my, tags[1]); }
  return { refund, voidBtn, my };
}
/** I03：单子底下一块「操作记录」，行和收银台上的一样，只能看 */
function csRecDetailTrail(k, tag) {
  const row = k.tid('checkout-refund-request')?.parentElement;
  if (!row) return null;
  const box = k.html(`<div class="mt-3 rounded-lg border border-line" data-testid="checkout-trail"><p class="flex items-center gap-1.5 border-b border-line bg-paper-2/50 px-3 py-2 text-[13px] font-bold text-ink-2">${CSP_HISTORY} 操作记录</p><ul></ul></div>`);
  box.querySelector('ul').append(
    csrRow(k, '03:13', '结账', '结账 JZ20261202-0001（¥521.00，现金）', '陈茵'),
    csrRow(k, '01:20', '加单', '挂账 演示果汁 × 1（¥22.00）', '周小舟'),
    csrRow(k, '00:33', '开牌', '开牌 · 男宾', '周小舟', false),
  );
  row.after(box);
  return cspMark(k, box, tag);
}
/** I02：点了「反结账」，出真实的反结账那一块（店主账号在旧版收银台打开、填了原因，没提交），换掉底下的按钮（要 extra: r2a-void-form） */
function csRecVoidPanel(k) {
  const panel = k.from('r2a-void-form', 'div:has(> div > [data-testid="checkout-void-confirm"])');
  const anchor = k.tid('checkout-refund-request');
  if (!panel || !anchor) return null;
  anchor.before(panel);
  k.remove(k.tid('checkout-refund-request'));
  k.remove(k.tid('checkout-void-request'));
  k.remove(k.tid('checkout-my-requests'));
  // 演示的是周小舟：退的现金从自己的钱箱出（真实页面里默认选中「你的班次」）
  const mine = [...panel.querySelectorAll('[role="radio"]')].find((b) => b.textContent.includes('周小舟'));
  if (mine) {
    mine.classList.remove('border-line', 'bg-card', 'hover:border-line-strong');
    mine.classList.add('border-pine', 'bg-pine-tint');
    mine.setAttribute('aria-checked', 'true');
    mine.appendChild(k.html('<span class="inline-flex h-[22px] shrink-0 items-center gap-1 rounded-full px-2 text-[12px] leading-none font-semibold whitespace-nowrap bg-lake-soft text-lake">你的班次</span>'));
  }
  const ok = panel.querySelector('[data-testid="checkout-void-confirm"]');
  if (ok) ok.removeAttribute('disabled');
  return { panel, ok };
}
/** I02：没权限时盖一层现有的当场授权框（I17 刷卡版），写清哪张单、退多少、原因（要 extra: cs-b-auth）。tags = [标题, 刷卡, 点人] */
function csRecAuthVoid(k, tags) {
  const wrap = k.from('cs-b-auth', 'div.fixed.inset-0:has(#authorize-username)');
  if (!wrap) return null;
  k.q('.yz-body').appendChild(wrap);
  const dlg = wrap.querySelector('[role="dialog"]');
  const title = dlg.querySelector('header h2 span');
  k.swapText(title, '单项打折（超过你的下限）', '反结账（你没有这项权限）');
  dlg.querySelector('header p').textContent = '请值班经理、店总或店主看过这张单后输入自己的账号密码。授权 5 分钟内有效，只能用于这一次办理。';
  dlg.querySelector('form ul').innerHTML = '<li>结账单 JZ20261202-0001 · 手牌 A8065 · ¥521.00</li><li>反结账，现金 ¥521.00 从周小舟的钱箱退</li><li>原因：收款方式记错</li>';
  const r = csRecAuth(k, dlg, tags && tags.slice(1));
  cspMark(k, title, tags && tags[0]);
  return { dlg, title, ...r };
}
