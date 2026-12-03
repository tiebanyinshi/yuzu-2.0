/* 后台 · 门店基本规则：「充值当日的储值消费比例」改成「充值后的储值消费比例」：基数定为本次充值本金 + 赠送，时间改成充值后 24 / 48 小时；I13、I15 算可扣要用 */
/** 同页「『待确认』标记」那种两段切换；pick 是选中的第几段（0 / 1） */
const aSpendSeg = (aria, a, b, pick) => `<div role="radiogroup" aria-label="${aria}" class="relative inline-flex rounded-md bg-paper-2 p-1 min-w-0 flex-1"><span aria-hidden="true" class="mo-indicator rounded-[9px] bg-card shadow-[0_1px_2px_rgb(28_35_31/0.1)]" data-settled="true" style="transform: translate3d(${pick ? 'calc(100% + 4px)' : '4px'}, 4px, 0px); width: calc(50% - 4px); height: 36px;"></span>${[a, b].map((t, i) => `<button type="button" role="radio" aria-checked="${i === pick}" class="tap relative flex-1 rounded-[9px] font-semibold whitespace-nowrap transition-colors duration-150 disabled:opacity-40 h-9 px-3.5 text-[13.5px] ${i === pick ? 'text-ink' : 'text-ink-3 hover:text-ink'}">${t}</button>`).join('')}</div>`;
/** 比例框下面原有的那行说明：长例子换成回显这一项现在的值（照四档下限「最低 9 折」那种） */
const A_SPEND_HINT = (h, pct) => `充值后 ${h} 小时内，最多用掉原余额 + 本次充值的 ${pct}%`;
/** pick = 0：充值后 24 小时；1：充值后 48 小时 */
function aSpendPatch(k, pick) {
  const main = k.q('main.scroll-thin'); if (main) main.scrollTop = 435;
  // 快照里下拉框的选中值丢了：照真实页面补回（营业日 6:00、撤销时限 2 天）
  for (const s of k.qa('select')) { if (s.id === 'r-window') s.value = '48'; else if ([...s.options].some((o) => o.textContent.includes('每天 06:00'))) s.value = '6'; }
  const inp = k.tid('rules-spend-pct');
  const field = inp.parentElement;
  const label = field.querySelector('label, span'); if (label && label.textContent.includes('充值当日')) { k.swapText(label, '充值当日', '充值后'); k.mark(label, 'I13'); }
  const row = k.html(`<div class="flex items-center gap-3"><span class="w-10 shrink-0 text-[13px] font-semibold text-ink-2">时间</span>${aSpendSeg('时间', '充值后 24 小时', '充值后 48 小时', pick)}</div>`);
  inp.after(row);
  row.querySelectorAll('button').forEach((b, i) => b.setAttribute('data-testid', `rules-spend-hours-${i ? 48 : 24}`));
  k.mark(row, 'I13');
  const hint = field.querySelector(':scope > p');
  hint.textContent = A_SPEND_HINT(pick ? 48 : 24, inp.value || 70); k.mark(hint, 'I13');
  return row;
}
item({
  id: 'a-spend', rev: 3, group: '后台配置', ids: ['I13', 'HY01'], short: '充值后的储值消费比例', kind: '改现有功能', side: '前后端',
  title: '经营规则：储值消费比例按「本次充值本金 + 赠送」算，限制时间改成充值后 24 小时或 48 小时',
  crop: [314, 186, 1024, 560],
  now: [
    { img: 'img/now/a-admin-rules.png', note: '后台「门店基本规则」：只有一个比例框 70（待确认），口径写死：当天第一笔充值前的余额 + 当天充值实收 × 比例，按营业日算，不算赠送。' },
  ],
  steps: [
    { label: '默认：充值后 24 小时', snap: 'a-admin-rules',
      cap: '比例框下面加「时间」两段：充值后 24 小时 / 48 小时，默认 24；原来那行长说明换成回显现在的值。',
      patch(k) { const row = aSpendPatch(k, 0); k.go(row.querySelector('button:last-of-type'), 1); } },
    { label: '选「充值后 48 小时」', snap: 'a-admin-rules',
      cap: '选 48 小时，回显跟着变。',
      patch(k) { const row = aSpendPatch(k, 1); k.go(row.querySelector('button'), 0); } },
  ],
  why: [
    '按你的评审意见改（12-03）：「按这一次充值」去掉，改成按时间限制：充值后 24 小时内或 48 小时内，后台二选一。',
    '基数按你定的「本次充值本金 + 赠送」，升级后所有门店都按这个算，所以不再留「只算实收」的选项，后台只多一个时间的选择。',
    '比例照旧在这一项里填（默认 70，待确认）；收银台办卡、余额不够时显示的「可扣多少」都照这里算。',
    '比例框下面原来那行长说明（带例子）换成一句回显：「充值后 24 小时内，最多用掉原余额 + 本次充值的 70%」，跟着填的数和选的时间变。',
  ],
  decided: [
    '基数：本次充值的本金 + 赠送；比例默认 70，以后台为准。',
    '已经在用的门店升级后直接换成新口径。',
    '限制时间：充值后 24 小时内或 48 小时内，后台二选一。',
  ],
  ask: ['默认选 24 小时还是 48 小时？我建议 24 小时，和原来的「按当天」最接近。'],
  eng: [
    '改现有功能（HY01），前后端。现在：上限 = 当天第一笔充值前的余额 + 当天充值实收 × 比例，按营业日算。',
    '改后：取最近 N 小时（24 / 48）里的充值；上限 = 这些充值里最早一笔之前的余额 + 这些充值（本金 + 赠送）× 比例；已用 = 从最早那笔起的储值消费。N 小时里没有充值就不限。',
    '设置是键值存的，比例那个键照旧，加一个「小时数」键（24 / 48），不用迁移；去掉旧口径（只算实收、按营业日）的分支，不留开关。算额度的函数在钱包扣款处调用，属高风险目录，要 Codex 独立审查；规则总表的说明一起改；比例框下面那行说明改成按当前值回显。',
    '比例和小时数一起下发给收银台（结账核对里的会员信息），收银台不写死 70%。',
    '测：充 1 万赠 500、比例 70 → 24 小时内可用 7,350，再扣超过就拒绝并返回剩余额度；过了 24 小时不再限；48 小时设置下第 30 小时仍限；24 小时内充两笔，上限按两笔合计算。',
  ],
});
