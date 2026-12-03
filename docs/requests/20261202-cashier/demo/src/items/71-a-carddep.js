/* 后台 · 会员体系 → 渠道与标签 → 建档表单：实体卡押金下面加一项「匿名卡配实体卡」收不收押金，默认不收（I13 评审定的） */
/** 同页「显示 / 不显示」那种小两段切换，铺满一行；pick 是选中的第几段（0 / 1） */
const aDepSeg = (a, b, pick) => `<div role="radiogroup" aria-label="匿名卡配实体卡收不收押金" class="relative inline-flex rounded-md bg-paper-2 p-1 w-full"><span aria-hidden="true" class="mo-indicator rounded-[9px] bg-card shadow-[0_1px_2px_rgb(28_35_31/0.1)]" data-settled="true" style="transform: translate3d(${pick ? 'calc(100% + 4px)' : '4px'}, 4px, 0px); width: calc(50% - 4px); height: 28px;"></span>${[a, b].map((t, i) => `<button type="button" role="radio" aria-checked="${i === pick}" class="tap relative flex-1 rounded-[9px] font-semibold whitespace-nowrap transition-colors duration-150 disabled:opacity-40 h-7 px-2.5 text-[12.5px] ${i === pick ? 'text-ink' : 'text-ink-3 hover:text-ink'}">${t}</button>`).join('')}</div>`;
item({
  id: 'a-carddep', group: '后台配置', ids: ['I13'], short: '匿名卡配卡不收押金', kind: '改现有功能', side: '前后端',
  title: '建档表单：匿名卡配实体卡单独设收不收押金，默认不收',
  crop: [240, 300, 1024, 600],
  now: [
    { img: 'img/now/a-admin-memberform.png', note: '后台「会员体系 → 渠道与标签 → 建档表单」（店主账号）：只有一个「实体卡押金」¥20（待确认），实名实体卡和匿名卡配的卡都按它收。' },
  ],
  steps: [
    { label: '加「匿名卡配实体卡」，默认不收', snap: 'a-admin-memberform',
      cap: '「实体卡押金」照旧（实名实体卡按它收），下面只加一项「匿名卡配实体卡」：不收押金 / 照上面的押金收，默认不收。前厅「充值 / 续充」里当场办的实体匿名卡也照这一项。',
      patch(k) {
        const main = k.q('main.scroll-thin'); if (main) main.scrollTop = 1100;
        const dep = k.q('#member-card-deposit').closest('.mt-4');
        const add = k.html(`<div class="mt-4 max-w-[320px]"><div class="flex flex-col gap-1.5"><div class="flex items-baseline justify-between gap-3"><label class="text-[13px] font-semibold text-ink-2">匿名卡配实体卡</label></div>${aDepSeg('不收押金', '照上面的押金收', 0)}</div></div>`);
        add.querySelectorAll('button').forEach((b, i) => b.setAttribute('data-testid', `member-anon-card-deposit-${i ? 'charge' : 'free'}`));
        dep.after(add);
        k.mark(add, 'I13');
      } },
  ],
  why: [
    '照 I13 的评审结论加的：你定了实体匿名卡不收押金。现在押金只有一个金额，实名实体卡和匿名卡配的卡都按它收；改成 0 会连实名实体卡也不收，所以单独加一项。',
    '只加一项两段切换（不收押金 / 照上面的押金收），默认不收；押金金额、别的字段都不动。',
  ],
  decided: [
    '匿名卡配实体卡不收押金。',
  ],
  eng: [
    '改现有功能，前后端。建档表单的设置是键值存的一份 JSON，加一个字段不用迁移；建档接口按卡类型取押金：匿名卡配卡时看这一项，实名实体卡照旧。会员工作台建档和 I13 当场办卡走同一个接口。',
    '谁能改照旧：这一页只有店主能改。',
    '测：接口级：设成不收时，匿名卡配实体卡建档押金为 0、实名实体卡照旧收；设成照收时两种都收。',
  ],
});
