/* 后台配置 · 手牌池（I10 上 / 下 / 通，I12 专属只读）：/admin/tags/pool */
/** 抓图时手牌池滚到了男宾 C 区（cap-e2.js 记下的位置），补丁里滚到同一处，和「现在」的截图对得上 */
const A_TAGS_SCROLL = 759;
const A_TAGS_BTN = 'tap relative inline-flex shrink-0 select-none items-center justify-center font-semibold whitespace-nowrap transition-[background-color,border-color,color,box-shadow,transform] duration-150 ease-out active:scale-[0.975] disabled:active:scale-100 bg-card text-ink border border-line-strong hover:border-ink-3 hover:bg-paper disabled:text-ink-4 h-8 px-3 text-[13px] gap-1.5 rounded-sm';
/** 示例：上 / 下 / 通按牌号造（和 I10 发卡台的角标一样） */
const aTagsSide = (code) => ['上', '下', '通'][+code.replace(/\D/g, '') % 3];
item({
  id: 'a-tags', group: '后台配置', ids: ['I10', 'I12'], short: '手牌池：上下柜', kind: '改现有功能', side: '前后端',
  title: '后台手牌池：每张牌标上 / 下 / 通，能一批一批设；专属牌在编辑框里只读',
  tweak: '通过后按你的意见补了：上下柜改成上 / 下 / 通三种，批量设、单张编辑框都改；专属那一行写明是专号专柜。按新规矩去掉了：牌格子上的「专属」小字（专属只在编辑框里显示）、编辑框里「在管家部改」那句（不用重评）。',
  crop: [315, 125, 1025, 250],
  now: [
    { img: 'img/now/adm-tags-pool.png', note: '后台「手牌与前台 → 手牌池」：按分区、区、VIP 级列出每张牌，点一张可改牌号、分区、柜型、启用、柜子状态、芯片号、锁定。没有上 / 下 / 通，也看不出哪张是专属。' },
    { img: 'img/now/adm-tag-dialog.png', note: '点一张牌的编辑框：牌号、分区、柜型、启用、柜子状态、芯片号、锁定、删除。', crop: [464, 36, 512, 828] },
  ],
  steps: [
    { label: '手牌池：每张牌标上 / 下 / 通，勾一批再设', snap: 'adm-tags-pool', cap: '每张牌后面一个小字「上」「下」「通」（举例）。区标题后面多一个「批量设上下柜」：勾一批牌，点「设为上柜」「设为下柜」或「设为通柜」。专属的 C8568 和别的牌一样显示，点开看专属。',
      patch(k) {
        const main = k.q('main'); if (main) main.scrollTop = A_TAGS_SCROLL;
        const first = k.tid('admin-tag-C8510'); if (!first) return;
        const box = first.parentElement; const group = box.parentElement; const head = group.firstElementChild;
        [...box.querySelectorAll('button')].forEach((b, i) => {
          const code = b.textContent.trim();
          if (i < 13) b.className = b.className.replace('border-line bg-card text-ink-2', 'border-pine bg-pine-tint text-ink');
          b.appendChild(k.html(`<span class="text-[12px] font-semibold text-ink-3">${aTagsSide(code)}</span>`));
          if (code === 'C8568') { b.setAttribute('data-reserved', 'member'); k.go(b, 1); }
        });
        head.appendChild(k.html(`<span class="ml-auto flex items-center gap-1.5"><span class="num">已选 13 张</span><button type="button" class="${A_TAGS_BTN}">设为上柜</button><button type="button" class="${A_TAGS_BTN}">设为下柜</button><button type="button" class="${A_TAGS_BTN}">设为通柜</button><button type="button" class="${A_TAGS_BTN}">退出批量</button></span>`));
        k.mark(group, 'I10');
      } },
    { label: '单张牌：编辑框多一项「上下柜」，专属只读', snap: 'adm-tag-dialog', crop: [464, 36, 512, 828], cap: '编辑框在「柜型」下面加一项「上下柜」（上柜 / 下柜 / 通柜，和「柜型」一样的选择块），再加一行只读的「专属」。其余各项不动。',
      patch(k) {
        const main = k.q('main'); if (main) main.scrollTop = A_TAGS_SCROLL;
        const field = [...k.qa('label')].find((l) => l.textContent.trim() === '柜型')?.closest('.flex.flex-col'); if (!field) return;
        const side = field.cloneNode(true);
        side.querySelector('label').textContent = '上下柜';
        const group = side.querySelector('[role="radiogroup"]'); const proto = group.querySelector('button');
        group.querySelectorAll('button').forEach((b) => b.remove());
        ['上柜', '下柜', '通柜'].forEach((t, i) => { const b = proto.cloneNode(true); b.textContent = t; b.setAttribute('aria-checked', String(i === 0)); b.className = b.className.replace(/ text-ink(-3 hover:text-ink)?$/, i === 0 ? ' text-ink' : ' text-ink-3 hover:text-ink'); group.appendChild(b); });
        field.after(side);
        // 选中块底下那块白底跟着选中的那一项
        const on = group.querySelectorAll('button')[0]; const ind = group.querySelector('.mo-indicator');
        if (on && ind) ind.style.cssText = `transform: translate3d(${on.offsetLeft}px, 4px, 0px); width: ${on.offsetWidth}px; height: 36px;`;
        const own = k.html('<div class="flex flex-col gap-1.5"><div class="flex items-baseline justify-between gap-3"><label class="text-[13px] font-semibold text-ink-2">专属</label></div><p class="text-[13.5px] text-ink">演示会员·邀请人 · 专号专柜</p></div>');
        side.after(own);
        k.mark(side, 'I10'); k.mark(own, 'I12');
      } },
  ],
  why: [
    '后台只在现有的手牌池上加两处：每张牌后面一个小字「上」「下」「通」，区标题后面「批量设上下柜」；单张牌的编辑框多一项。不新开页面。',
    '在店的牌也能设，只改柜位，不影响客人。',
    '专属手牌在管家部配（见 I12），这里只在单张牌的编辑框里只读显示，免得两处都能改、对不上。',
  ],
  eng: [
    '迁移只给 hand_tags 加一列 tier（up / down / through，可空 = 还没标；CHECK 先 NOT VALID 再 VALIDATE），不建表。发卡台「手牌」视图（I10）的角标读它，没标的不显示角标。',
    '后端：单张编辑沿用现有的手牌编辑接口多收一项；批量设加一个接口（一批牌号 + 上 / 下 / 通，带操作编号，记审计），权限和手牌池一样（维护手牌池）。',
    '前端：手牌池每张牌后面一个小字、区标题后面一个批量设的入口；单张编辑框照「柜型」的选择块多一项。专属（I12 的两列）只在编辑框里只读显示；牌格子带 data-reserved，不加字。',
    '测：批量设上 / 下 / 通后手牌板带出新值；没有「维护手牌池」权限的被拒；同一个操作编号重提不重复改、不重复记审计。',
  ],
  decided: [
    '上下柜谁能改：和手牌池一样，有「维护手牌池」权限的（店主、值班经理）能改。',
    '先只分上 / 下 / 通三种，不分排；以后换智能鞋柜再说。',
  ],
});
