/* I09 团队接待（整页发卡台）：T012 一团 20 人：先到 5 位、过一阵又来 3 位、最后来的人超出预订；第一张是主牌。顶栏入口和右边分组在 82-lib-fd.js（fdTeamTool、fdTeamGroup），页面块「发卡台」用同一份 */
{
const PILL = 'h-8 rounded-full border px-2.5 text-[12.5px] font-semibold';
const ON = `${PILL} border-pine bg-pine text-paper`;
const OFF = `${PILL} border-line bg-paper-2 text-ink-2`;
const BK = [
  ['T012', '华南建工团建', 20, '陈经理', '团建 A 套餐', '全部挂主'],
  ['T013', '读书会', 8, '林女士', '团建 B 套餐', '部分挂主'],
  ['T015', '物流公司年会', 24, '黄先生', '年会套餐', '全部挂主'],
];
/** 右边「在店已登记」换成「今日预订」，卡片照分组卡片的样子；got = T012 已到几位（写成「5 / 20」） */
function bookings(k, got) {
  const sec = k.tid('issue-groups'); if (!sec) return null;
  const head = sec.firstElementChild; const h2 = head.querySelector('h2');
  h2.textContent = '今日预订'; h2.nextElementSibling.textContent = '3 单';
  sec.querySelector('.overflow-y-auto').innerHTML = BK.map(([no, name, size, lead, pkg, pay], i) => `<div class="mb-1.5 rounded-[10px] border ${i === 0 ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2'}"><button type="button" aria-pressed="${i === 0}" class="flex w-full items-center gap-3 px-3 py-2 text-left" data-testid="booking-${no}" data-arrived="${i === 0 ? got : 0}" data-size="${size}"><span class="num w-[72px] shrink-0 text-[18px] font-bold">${no}</span><span class="min-w-0 flex-1"><span class="block truncate text-[13px] font-semibold">${name} · ${i === 0 ? got : 0} / ${size}</span><span class="block truncate text-[12px] text-ink-3">${lead} · ${pkg} · ${pay}</span></span></button></div>`).join('');
  k.mark(sec, 'I09');
  return sec;
}
/** 底部问一句：借发卡台真实的问话（F8 客人卡那一块）；options = 选项文字，没有就只留输入框 */
function ask(k, title, prompt, options, value) {
  const left = k.tid('issue-bar')?.firstElementChild; const row = left?.firstElementChild;
  const panel = k.from('r2d-fd-ask', '[data-testid="ask-panel"]'); const input = k.from('r2d-fd-ask', 'input[aria-label="客人卡"]');
  if (!left || !row || !panel || !input) return null;
  panel.setAttribute('aria-label', title);
  const head = panel.firstElementChild;
  head.children[0].textContent = title;
  if (prompt) head.children[1].textContent = prompt; else head.children[1].remove();
  const opts = panel.querySelector('.mt-2');
  if (options && options.length) {
    opts.innerHTML = options.map((l, i) => `<button type="button" aria-pressed="${i === 0}" class="flex min-h-9 items-center gap-2 rounded-[10px] border px-3 py-1 text-left text-[13px] ${i === 0 ? 'border-pine bg-pine-tint' : 'border-line bg-paper-2'}"><span class="num text-ink-3">${i + 1}</span><span><span class="block font-semibold">${l}</span></span></button>`).join('');
  } else { opts.remove(); k.swapText(panel, '或数字键选', '选'); }
  input.setAttribute('aria-label', title); input.setAttribute('value', value || ''); input.value = value || '';
  left.insertBefore(panel, row); row.replaceWith(input);
  return { panel, input };
}
/** 接待单（fd-plan 那张 7 位的）改成这一批：人数、牌号（first = 第一张标「主」）、团队那一块放在类别上面 */
function order(k, codes, teamHtml, first) {
  const n = codes.length; const od = k.tid('issue-order'); if (!od) return {};
  k.swapText(od.querySelector('h2').nextElementSibling, '7 位', `${n} 位`);
  k.swapText(k.tid('order-cats').firstElementChild, '其余 7', `其余 ${n}`);
  const male = k.tid('order-male'); k.swapText(male.firstElementChild, 'B 区 7 张', `B 区 ${n} 张`);
  const wrap = male.lastElementChild; const tpl = wrap.firstElementChild; wrap.innerHTML = '';
  codes.forEach((c) => { const b = tpl.cloneNode(true); b.setAttribute('data-testid', `order-tag-${c}`); b.innerHTML = `<span class="num font-bold">${c}</span>`; wrap.appendChild(b); });
  if (first) { wrap.firstElementChild.insertAdjacentHTML('beforeend', ` ${FD_LEAD}`); wrap.firstElementChild.setAttribute('data-lead', 'true'); k.mark(wrap.firstElementChild, 'I09'); }
  const go = k.tid('issue-go'); k.swapText(go, '发牌 7 张', `发牌 ${n} 张`);
  const team = k.html(teamHtml); k.tid('order-cats').before(team);
  // 男 / 女人数格、左上的区域说明跟着人数变
  const num = k.tid('count-male')?.querySelector('.num'); if (num) num.textContent = String(n);
  k.swapText(k.tid('issue-areas'), '这一单 7 位男宾', `这一单 ${n} 位男宾`);
  return { team, go };
}
/** 第一批：接待单上的团队那一块（团名、几位到了、套餐、付款方式、已签） */
const FIRST = `<div class="mt-1" data-testid="order-team" data-booking="T012"><p class="text-[12.5px] font-semibold text-ember-deep">T012 华南建工团建 · 0 / 20</p><div class="mt-2 flex flex-wrap items-center gap-1.5"><span class="text-[12.5px] font-bold">套餐</span><button type="button" aria-pressed="true" data-testid="order-team-pkg" class="${ON}">团建 A 套餐</button><span class="ml-2 text-[12.5px] font-bold">付款</span><button type="button" aria-pressed="true" data-testid="order-team-pay-all" class="${ON}">全部挂主</button><button type="button" aria-pressed="false" data-testid="order-team-pay-part" class="${OFF}">部分挂主</button><span class="ml-2 text-[12.5px] font-bold">签字</span><button type="button" aria-pressed="true" data-testid="order-team-signed" class="${ON}">已签</button></div></div>`;
/** 续发：团名、几位到了、加到哪一组（这一行是发卡台「加人」时真实的那一行）、第一批定好的套餐和付款（只显示） */
function teamMore(k, got) {
  const team = k.html(`<div class="mt-1" data-testid="order-team" data-booking="T012"><p class="text-[12.5px] font-semibold text-ember-deep">T012 华南建工团建 · ${got} / 20</p><p class="mt-1 text-[12.5px] text-ink-3">团建 A 套餐 · 全部挂主 · 已签</p></div>`);
  const join = k.from('r2d-fd-join', '[data-testid="issue-order"] p.text-ember-deep');
  if (join) team.firstElementChild.after(join);
  return team.outerHTML;
}
/** fd-plan 左上 B 区那张卡：过了一阵，不是「还没发过」了 */
function areaB(k, text, free) {
  const b = k.tid('area-male-B'); if (!b) return;
  k.swapText(b, '空闲 · 还没发过', text); k.swapText(b, '空 84', `空 ${free}`);
  k.swapText(k.tid('order-male')?.firstElementChild, '空闲 · 还没发过 · 空 84', `${text} · 空 ${free}`);
}
const F1 = ['B8186', 'B8187', 'B8188', 'B8189', 'B8190'];
const F2 = ['B8191', 'B8192', 'B8195'];
item({
  id: 'i09', wide: true, rev: 2, group: '发卡台', ids: ['I09'], short: '团队接待', kind: '新功能', side: '前后端',
  title: '团队接待：从今日预订调出这一团，先到几位发几张，第一张是主牌；后来的人报预定号接着发到同一组',
  now: [
    { img: 'img/now/fd-issued.png', note: '发卡台现在只有散客发牌：顶栏右边是异常手牌、找客人、自检，右边是在店已登记的组。没有团队入口、没有今日预订；一组里第一张叫「主牌」只在发完的提示里说一句，组上不标，也不记是哪个团、什么套餐、谁付钱。' },
  ],
  steps: [
    { label: '找团', snap: 'fd-plan', extra: ['r2d-fd-ask', 'fd-issued'],
      cap: '顶栏点「团队接待」：右边换成今日预订，底部敲预定号 T012 或负责人姓名调出这一团。',
      patch(k) {
        fdTeamTool(k, 'I09', true);
        const sec = bookings(k, 0);
        const a = ask(k, '团队接待', '', null, 'T012');
        if (a) { k.mark(a.panel, 'I09'); k.go(a.input, 1); }
        k.go(sec?.querySelector('[data-testid="booking-T012"]'), 1);
        // 演示：还没开始接待，接待单是空的、左上没有「本单」（照发完以后那一屏的真实样子）
        const empty = k.from('fd-issued', '[data-testid="issue-order"]'); if (empty) k.tid('issue-order').replaceWith(empty);
        const hint = k.tid('issue-hint'); if (hint) hint.textContent = '输入人数、刷卡，或直接点一张空牌 · ↑ ↓ 选右边的组，Delete 取消，+ 加人';
        const b = k.tid('area-male-B');
        if (b) { b.className = 'rounded-[12px] border px-3 py-2.5 text-left border-pine-soft bg-pine-tint'; const badge = b.querySelector('.bg-yuzu'); if (badge) badge.outerHTML = '<span class="rounded-sm bg-pine px-1 text-[12px] font-bold text-paper">推荐</span>'; }
        k.swapText(k.tid('issue-areas'), '这一单 7 位男宾', '推荐优先：空闲的、空位多的区域');
        k.swapText(k.tid('issue-areas'), '这一单没有女宾', '推荐优先：空闲的、空位多的区域');
      } },
    { label: '带出套餐', snap: 'fd-plan',
      cap: '调出 T012：接待单带出管家部配好的套餐、付款方式，点「已签」，敲这次来了几位（男 5），第一张 B8186 标「主」。',
      patch(k) {
        fdTeamTool(k, 'I09', true); bookings(k, 0);
        const { team, go } = order(k, F1, FIRST, true);
        k.mark(team, 'I09');
        k.go(go, 2);
      } },
    { label: '发出 5 张', snap: 'fd-issued',
      cap: '发出 5 张：这一组写「T012 · 5 / 20」，B8186 标「主」，这 5 位挂主的消费都记在它上面。',
      patch(k) {
        const t = fdTeamTool(k, 'I09', false); k.go(t, 3);
        fdTeamGroup(k, ['I09', 'I09'], F1);
        const b = k.tid('area-male-B'); k.swapText(b, '15 分钟发了 7 张', '15 分钟发了 5 张'); k.swapText(b, '空 77', '空 79');
        k.toast(`已发 5 张：${F1.join('、')}`, '同一组，主牌 B8186', 'success');
      } },
    { label: '又来 3 位', snap: 'fd-plan', extra: ['r2d-fd-join'],
      cap: '又来 3 位：再敲 T012，接待单写「加到主牌 B8186 这一组」，套餐、付款不用再选，敲男 3 发牌。',
      patch(k) {
        fdTeamTool(k, 'I09', true); bookings(k, 5);
        const { team, go } = order(k, F2, teamMore(k, 5), false);
        k.mark(team, 'I09');
        areaB(k, '空闲 40 分钟', 79);
        k.go(go, 4);
      } },
    { label: '并进同一组', snap: 'fd-issued',
      cap: '续发的 3 张并进同一组、同一张主牌：「T012 · 8 / 20」。',
      patch(k) {
        const t = fdTeamTool(k, 'I09', false); k.go(t, 5);
        fdTeamGroup(k, ['I09', 'I09'], [...F1, ...F2]);
        const b = k.tid('area-male-B'); k.swapText(b, '15 分钟发了 7 张', '15 分钟发了 3 张'); k.swapText(b, '空 77', '空 76');
        k.toast(`已发 3 张：${F2.join('、')}`, '加到主牌 B8186 这一组', 'success');
      } },
    { label: '超出预订', snap: 'fd-plan', extra: ['r2d-fd-ask', 'r2d-fd-join'],
      cap: '已到 18 位又来 4 位，超出预订 20：发牌前先问一句，按 1 确认后预订改成 22 人、接着发。',
      patch(k) {
        fdTeamTool(k, 'I09', true); bookings(k, 18);
        order(k, ['B8196', 'B8197', 'B8198', 'B8199'], teamMore(k, 18), false);
        areaB(k, '空闲 20 分钟', 76);
        const a = ask(k, '超出预订', 'T012 · 18 / 20 · 这次 4 位', ['跟负责人确认过，改成 22 人'], '');
        if (a) k.mark(a.panel, 'I09');
      } },
  ],
  why: [
    '按你的评审意见改（12-03）：做成整页的发卡台流程，按「T012 一团 20 人，先到 5 位、过一阵又来 3 位、最后来的人超出预订」一步步走；第一张发出的牌就是主牌，标「主」。',
    '团队和散客分开：顶栏点「团队接待」，右边看今日预订；套餐、付款方式管家部已经配好，前台只敲这次来了几位，不用当场一样样问。',
    '后来的人报同一个预定号，牌都并进同一组、挂在同一张主牌下，「已到」自动累加；前台不用记上次发到第几张。',
    '只加了一个入口、接待单上一块团队信息（团名、几位到了、套餐、付款、已签）、一个「主」字和超员时的一句问话，不写说明句；分区、配牌、男女人数格、键位都照旧。没预约的团敲不到预定号时，问一句「现场建一单？」，填团名、负责人、人数就能发（这次没画）。',
  ],
  decided: [
    '要主牌：一团一张，就是这一团发的第一张，组上标「主」；挂主的消费都记到主牌上（原来定的是不加主牌，这次改了）。',
    '团队的「挂主」记进系统；2 个人的散客代付照旧在收银台勾选，不走这套。',
    '主牌先离场：收预付款、账单挂起，手牌收回能再发给别人；只给团队开，收了预付款的单进「要关注」。',
    '签字先用纸质，系统里点一下「已签」。',
    '团队套餐由管家部在后台配，团队预约用 Excel 模板上传（页面见「管家部：团队预约与套餐」那张）。',
  ],
  bizAsk: [
    '团队到店怎么认：① 报预定号（或负责人姓名），收银按人数发牌；② 负责人出示二维码，扫一下调出这一团；③ 预约时留每个人的姓名，收银一个一个勾。我们建议先用 ①，最简单，不用另做二维码，也不用提前收名单；② ③ 要的话再加。',
    '来的人超过预订人数怎么处理：我们建议收银先问负责人，负责人确认后直接改单（预订人数改成实到的），不另找经理审批。',
  ],
  eng: [
    '要迁移（一份）：新建团队预约表（预定号唯一、团名、负责人、电话、预订人数、到店日期、套餐名、付款方式、自付项目、发到哪一组、点「已签」的人和时间），写表注释、外键同时建索引。编组表、来访表都不加列：主牌就是这一组最早发的那张（新版页面现在就是这么取的）；已到人数按这一组的来访现数（15 分钟内取消的不算），不另存。主牌离场要的「挂起」给来访状态追加一个值（在当时的约束上追加）。',
    '团队套餐不建表：存现有的键值设置（一个键，值是套餐清单：名称、每人价、含的项目、启用），用现成的规则保存（先取设置锁、记审计）。',
    '发牌：第一批走现有的发牌接口，多带预定号、付款方式、已签；续发走现有的「加人」（并进主牌那一组）。服务端在同一个事务里先锁这一行团队预约（和发牌带出预约同一个位置，在锁手牌之前，写进加锁文档第 1 节），已到 + 这次 > 预订人数又没带「负责人已确认」就拒绝；带了就把预订人数改成实到、记审计。',
    '主牌先离场：收银台对主牌收预付款（走现有收款，照收款规矩先锁班次），主牌这张来访改「挂起」、手牌空出来能再发，账单留着不结；同一事务里记一条异常待办（加一种「团队挂起」），这就是「要关注」，结完账结案。自检里「账单开着就该有在店来访」那条放过挂起的单。挂主的明细结账时转到主牌，复用现有的「转单」。',
    '测：① 同一团先发 5 张、再续发 3 张：已到 = 8，8 张同一组、主牌不变；② 已到 18 / 20 再发 4 张不带确认 → 拒绝、已到不变，带确认 → 预订改成 22、已到 22；③ 主牌离场收预付款：来访挂起、手牌空闲、账单还开着；④ 挂起后异常待办接口里多一条「团队挂起」。',
  ],
});
}
