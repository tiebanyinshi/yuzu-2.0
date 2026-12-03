/* I07 左栏在店手牌：头部那一行加「会员」「散客」两个带张数的筛选，和「风险」放一起（同样子、同用法：点一下只看这一类，再点回到全部） */
const I07_MEMBERS = ['A8091', '8001', '9058', 'A6020', '9001'];
/** 同「风险」按钮的样式（左右留白收窄一点，三个放得进一行）；按下的用左栏当前手牌那套松绿 */
const i07Pill = (label, n, on, id) => `<button type="button" aria-pressed="${on}" data-testid="${id}" class="h-7 shrink-0 rounded-full border px-2 text-[12px] font-semibold whitespace-nowrap ${on ? 'border-pine bg-pine-tint text-pine' : 'border-line text-ink-3'}">${label} <span class="num">${n}</span></button>`;
/** pick：member / guest / null（全部） */
function i07Head(k, pick) {
  const risk = k.tid('risk-toggle');
  const box = k.html(`<span class="ml-auto flex shrink-0 items-center gap-1">${i07Pill('会员', 5, pick === 'member', 'queue-filter-member')}${i07Pill('散客', 13, pick === 'guest', 'queue-filter-guest')}</span>`);
  risk.before(box);
  return box;
}
item({
  id: 'i07', rev: 2, group: '收银台', ids: ['I07'], short: '在店会员筛选与上客率', kind: '新功能', side: '前端',
  title: '左栏在店手牌：按会员 / 散客筛选，筛选上直接写在场几张',
  crop: [76, 56, 960, 690],
  now: [
    { img: 'img/now/cs-team7-next.png', note: '左栏「在店手牌」18 张，头部只有一个「风险 0」开关；会员和散客混在一起，看不出在场几位会员。' },
  ],
  steps: [
    { label: '头部加「会员」「散客」', snap: 'cs-team7-next',
      cap: '左栏头部「风险 0」前面多两个筛选「会员 5」「散客 13」，样子和「风险」一样，不另起一行。',
      patch(k) {
        const box = i07Head(k, null);
        k.mark(box, 'I07');
        k.go(box.children[0], 1);
      } },
    { label: '点「会员」：只剩在场会员', snap: 'cs-team7-next',
      cap: '「会员 5」按下：列表只剩在场的 5 位会员，点哪张照旧打开哪张；再点一下回到全部。',
      patch(k) {
        const box = i07Head(k, 'member');
        k.qa('[data-testid^="queue-"]').forEach((b) => { if (b.closest('ul') && !I07_MEMBERS.includes(b.dataset.testid.slice(6))) b.closest('li').remove(); });
        k.mark(k.tid('team-tags').querySelector('ul'), 'I07');
        k.go(box.children[0], 0);
      } },
  ],
  why: [
    '按新规矩改（12-03）：「会员占 28%」那段字去掉；在场会员几张直接写在筛选上（会员 5），两个筛选并进头部那一行、和「风险」放一起，不另起一行，「全部」也去掉了（再点一下就回到全部）。',
    '收银台左栏一点就能只看在场的会员或散客，在场会员几张看筛选上的数。',
    '列表、风险开关、点牌打开都不动。',
  ],
  decided: [
    '上客率按在场会员手牌数算；结账时才记上会员的、当天新办卡的不在这里体现。',
    '这里只看在场手牌；买单人数里的会员总数去营业报表看。',
    '筛选先只分会员 / 散客。',
  ],
  ask: [
    '上客率不单写百分比：看「会员 5」和顶上「在店 18」就知道。行不行？我们建议这样；要百分比就写进「会员」那个筛选里（会员 5 · 28%），不另起一处。',
  ],
  eng: [
    '新功能，纯前端，不用加接口：手牌板接口每张在店的牌已经带会员编号，页面自己就能分会员 / 散客、数张数。',
    '两个筛选照「风险」按钮（aria-pressed 写按没按下），data-testid 用 queue-filter-member / queue-filter-guest；会员、散客同时只能按下一个，再点按下的那个回到全部；「风险」照旧。不动后端、不用迁移。',
    '测：组件级单测：18 张里 5 张有会员编号 → 「会员 5」「散客 13」；点「会员」只剩 5 张，再点回到 18 张。',
  ],
});
