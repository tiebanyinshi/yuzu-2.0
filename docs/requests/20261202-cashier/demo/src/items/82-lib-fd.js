/* 发卡台的改动：卡片（i08、i23、i10、i12、i11、i09）和页面块「发卡台」共用同一份。tag 是标注：卡片写 'I08'，页面块写 k.n(1) */

/** I08 儿童牌号是举例：真实库里没有儿童牌，后台建儿童手牌时定 */
const FD_KIDS = ['K001', 'K002'];
/** I23 男宾 B、C、D 区真实的空牌（board.json 里普通柜、可发）；A 区繁忙不分 */
const FD_SPREAD = ['B8195', 'B8212', 'B8257', 'C8517', 'C8559', 'D8616', 'D8658'];
/** I09「主」字照区域卡片上「推荐」那个小标 */
const FD_LEAD = '<span class="rounded-sm bg-pine px-1 text-[12px] font-bold text-paper" data-lead="true">主</span>';
/** I10 上 / 下 / 通按牌号造（真实读后台给每张牌标的；和后台手牌池 a-tags 同一个算法） */
const FD_SIDE = ['上', '下', '通'];
/** I11 取消原因：现成的「撤销接待的原因」字典加一条「换号」 */
const FD_CANCEL_REASONS = ['换号', '客人放弃入场', '其他'];

/** I09 顶栏右边那排工具按钮最前面加「团队接待」，同一个样子；on = 正在团队接待 */
function fdTeamTool(k, tag, on) {
  const tools = k.tid('issue-tools'); const first = tools && tools.firstElementChild; if (!first) return null;
  const b = first.cloneNode(true);
  b.textContent = '团队接待'; b.setAttribute('data-testid', 'tool-team'); b.setAttribute('aria-pressed', String(!!on));
  if (on) b.className = 'h-8 rounded-full border px-2.5 text-[12.5px] font-semibold border-pine bg-pine text-paper';
  tools.prepend(b);
  k.mark(b, tag);
  return b;
}

/** I08 人数：女后面加一格「儿童」（照「女」那一格拷）；male = 男改成几位（null 不动）；focus = 儿童这一格亮着 */
function fdKidCount(k, tag, male, kids, focus) {
  const m = k.tid('count-male'); const f = k.tid('count-female'); if (!m || !f) return null;
  if (male !== null) m.querySelector('.num').textContent = String(male);
  const c = f.cloneNode(true);
  c.setAttribute('data-testid', 'count-child');
  c.querySelector('span').textContent = '儿童';
  const n = c.querySelector('.num'); n.textContent = String(kids); n.classList.toggle('text-ink-4', kids === 0);
  if (focus) {
    for (const b of [m, k.tid('count-cats')]) if (b) { b.classList.remove('border-pine', 'ring-2', 'ring-pine'); b.classList.add('border-line-strong'); b.setAttribute('aria-pressed', 'false'); }
    c.classList.remove('border-line-strong'); c.classList.add('border-pine', 'ring-2', 'ring-pine'); c.setAttribute('aria-pressed', 'true');
  }
  f.after(c);
  k.mark(c, tag);
  // Tab 依次换的格子多了一格：原来的那句跟着改（只框，不另贴编号）
  const bar = k.tid('issue-bar');
  for (const el of [...(bar ? bar.querySelectorAll('span, p') : [])]) {
    if (!el.querySelector('span, p') && el.textContent.includes('换男 / 女 / 按类型')) { k.swapText(el, '换男 / 女 / 按类型', '换男 / 女 / 儿童 / 按类型'); k.mark(el); }
  }
  return c;
}

/** I08 接待单的类型里去掉「儿童」：照删掉的样子灰掉、划线 */
function fdKidCatOff(k, tag) {
  const cats = k.tid('order-cats'); if (!cats) return null;
  const kid = [...cats.children].find((b) => (b.textContent || '').trim().startsWith('儿童')); if (!kid) return null;
  kid.classList.remove('text-ink-2'); kid.classList.add('text-ink-4', 'line-through'); kid.setAttribute('aria-disabled', 'true');
  return k.mark(kid, tag);
}

/** I08 接待单：男宾只留前 5 张；照「男宾」那一段拷一段「儿童」，配两张儿童牌（牌上写类别 cat） */
function fdKidOrder(k, tag, cat) {
  const male = k.tid('order-male'); if (!male) return null;
  for (const c of ['B8191', 'B8192']) k.remove(k.tid(`order-tag-${c}`));
  k.swapText(male.querySelector('.text-ink-3'), 'B 区 7 张', 'B 区 5 张');
  k.swapText(k.tid('issue-areas'), '这一单 7 位男宾', '这一单 5 位男宾');
  const kid = male.cloneNode(true);
  kid.setAttribute('data-testid', 'order-child');
  kid.querySelector('.font-bold').textContent = '儿童';
  kid.querySelector('.text-ink-3').textContent = 'K 区 2 张';
  const box = kid.querySelector('[data-testid^="order-tag-"]').parentElement;
  const proto = box.firstElementChild;
  box.innerHTML = '';
  for (const code of FD_KIDS) {
    const b = proto.cloneNode(true);
    b.setAttribute('data-testid', `order-tag-${code}`); b.setAttribute('data-zone', 'child'); b.setAttribute('data-category', cat);
    b.querySelector('.num').textContent = code;
    const s = b.querySelector('.ml-1\\.5');
    if (s) s.textContent = cat; else b.appendChild(k.html(`<span class="ml-1.5 text-[12px] font-semibold">${cat}</span>`));
    box.appendChild(b);
  }
  male.after(kid);
  return k.mark(kid, tag);
}

/** I08 接待单上每张牌都写类别（默认那一类也写，照牌上已有的小字）；标在第一张上 */
function fdCatEach(k, tag, codes, cat) {
  for (const c of codes) {
    const b = k.tid(`order-tag-${c}`); if (!b) continue;
    b.setAttribute('data-category', cat);
    const s = b.querySelector('.ml-1\\.5');
    if (s) s.textContent = cat; else b.appendChild(k.html(`<span class="ml-1.5 text-[12px] font-semibold">${cat}</span>`));
  }
  return k.mark(k.tid(`order-tag-${codes[0]}`), tag);
}

/** I08 左边区域加一行「儿童区」（照「女宾区」那一段拷）；o = { from: 照哪一格的样子, used, free, note, text, bar } */
function fdKidArea(k, tag, o) {
  const fem = k.tid('area-female-C'); const sec0 = fem && fem.closest('.mb-5'); const src = k.tid(o.from);
  if (!sec0 || !src) return null;
  const sec = sec0.cloneNode(true);
  sec.querySelector('h2').textContent = '儿童区';
  const [used, note] = sec.querySelectorAll('h2 ~ span');
  if (used) used.textContent = `在用 ${o.used} / 20`;
  if (note && o.note) note.textContent = o.note;
  const grid = sec.querySelector('.grid'); grid.innerHTML = '';
  const card = src.cloneNode(true);
  card.setAttribute('data-testid', 'area-child-K');
  card.querySelector('.text-\\[15px\\]').textContent = 'K 区';
  const nums = card.querySelectorAll('.num'); nums[nums.length - 1].textContent = `空 ${o.free}`;
  if (o.text) card.querySelector('.truncate').textContent = o.text;
  if (o.bar != null) { const bar = card.querySelector('[style*="width"]'); if (bar) bar.style.width = `${o.bar}%`; }
  grid.appendChild(card);
  sec0.after(sec);
  return k.mark(sec, tag);
}

/** I08 「手牌」视图的区块里加「儿童 · K 区」（照「女 · B 区」那一个拷） */
function fdKidChip(k, tag) {
  const src = k.qa('button[aria-pressed]').find((b) => (b.textContent || '').trim().startsWith('女 · B 区')); if (!src) return null;
  const c = src.cloneNode(true);
  c.setAttribute('data-testid', 'area-tab-child-K'); c.setAttribute('aria-pressed', 'false');
  c.firstChild.nodeValue = '儿童 · K 区 ';
  c.querySelector('.num').textContent = '空 20';
  src.after(c);
  return k.mark(c, tag);
}

/** I08 右边分组里两张儿童牌（B8191、B8192 换成儿童牌），类别照「男」那个小字写「儿童」 */
function fdKidChips(k, tag) {
  const g = k.tid('group-B8186'); const card = g && g.parentElement; if (!card) return null;
  k.swapText(g, '男 7 女 0', '男 5 女 0 儿童 2');
  const kids = [...card.querySelector('.border-t .flex-wrap').children].filter((ch) => ['B8191', 'B8192'].includes(ch.querySelector('.num')?.textContent.trim()));
  kids.forEach((ch, i) => {
    ch.querySelector('.num').textContent = FD_KIDS[i];
    ch.querySelector('.text-ink-3').textContent = '儿童';
    ch.querySelector('button').setAttribute('aria-label', `取消手牌 ${FD_KIDS[i]}`);
    ch.setAttribute('data-zone', 'child');
    k.mark(ch, i ? null : tag);
  });
  return kids[0] || null;
}

/** I23 接待单男宾这一段：分到挨着的几个区（codes 是真实空牌），那一行只写各区几张；左边分到的区都亮「本单」。tags = [接待单, 左边] */
function fdSpread(k, tags, codes) {
  const male = k.tid('order-male'); if (!male) return null;
  const per = new Map(); for (const c of codes) per.set(c[0], (per.get(c[0]) || 0) + 1);
  male.querySelector('.text-ink-3').textContent = [...per].map(([z, n]) => `${z} 区 ${n} 张`).join(' · ');
  [...male.querySelectorAll('[data-testid^="order-tag-"]')].forEach((b, i) => {
    const c = codes[i]; if (!c) { b.remove(); return; }
    b.setAttribute('data-testid', `order-tag-${c}`); b.querySelector('.num').textContent = c;
  });
  k.mark(male, tags[0]);
  // 左边：分到的区照 B 区那一格「本单」的样子（分到的区本来就会亮，跟着变）
  const bCard = k.tid('area-male-B'); const badge = bCard && bCard.querySelector('.bg-yuzu');
  for (const z of per.keys()) {
    const card = k.tid(`area-male-${z}`); if (!card || !bCard || card === bCard) continue;
    card.className = bCard.className;
    const head = card.querySelector('span'); if (head && badge && !head.querySelector('.bg-yuzu')) head.appendChild(badge.cloneNode(true));
  }
  return k.mark(bCard && bCard.parentElement, tags[1]);
}

/** I10 空了多久按牌号造（真实取这张牌最近一次空出来的时间） */
function fdIdleOf(code) {
  const m = (+code.replace(/\D/g, '') * 37) % 290 + 4;
  return { m, text: m < 60 ? `${m} 分` : `${Math.floor(m / 60)} 小时` };
}
/** I10 「手牌」视图：可开的牌加一行空了多久、右上角上 / 下 / 通（只出值）；在用、不能发的不动，只跟着同一个高度 */
function fdIdle(k, tag) {
  const grid = k.tid('tag-grid'); if (!grid) return null;
  for (const b of grid.querySelectorAll('button')) {
    b.className = b.className.replace('h-9', 'h-12');
    const cls = b.className;
    if (cls.includes('bg-ink-3') || cls.includes('line-through') || cls.includes('border-yuzu')) continue;
    const code = (b.textContent || '').trim(); const { m, text } = fdIdleOf(code); const side = FD_SIDE[+code.replace(/\D/g, '') % 3];
    b.className = cls.replace('h-12', 'relative flex h-12 flex-col items-center justify-center leading-tight');
    b.setAttribute('data-idle-min', String(m)); b.setAttribute('data-side', side);
    b.innerHTML = `<span>${code}</span><span class="text-[11px] font-normal text-ink-3">${text}</span><span class="absolute top-0.5 right-1 text-[10px] font-normal text-ink-3">${side}</span>`;
  }
  return k.mark(grid, tag);
}

/** I12 专属牌：照「不能发」那种格子（A8090 已锁定那样），不另加字；悬停照真实写法写给谁留的 */
function fdReserved(k, tag, code) {
  const b = k.tid(`tag-${code}`); if (!b) return null;
  b.className = 'num h-9 rounded-md border text-[12.5px] font-semibold border-line text-ink-4 line-through';
  b.title = `${code} 专属（演示会员·邀请人）`;
  b.setAttribute('data-reserved', 'tag_locker');
  return k.mark(b, tag);
}

/** I11 按「取消整组 Del」以后：底部照发卡台自己的问话（F8 客人卡那一种），选项就是原因 */
function fdCancelAsk(k, tag) {
  const row = k.tid('count-male') && k.tid('count-male').parentElement;
  const panel = k.from('r2d-fd-ask', '[data-testid="ask-panel"]'); const input = k.from('r2d-fd-ask', 'input[aria-label="客人卡"]');
  if (!row || !panel || !input) return null;
  panel.setAttribute('aria-label', '取消整组'); panel.setAttribute('data-ask', 'cancel-reason');
  const head = panel.firstElementChild;
  head.children[0].textContent = '取消整组';
  head.children[1].textContent = '主牌 B8186 这一组 7 张';
  const list = panel.querySelector('.mt-2'); const proto = list.firstElementChild;
  list.innerHTML = '';
  FD_CANCEL_REASONS.forEach((r, i) => {
    const b = proto.cloneNode(true);
    if (i) b.className = b.className.replace('border-pine bg-pine-tint', 'border-line bg-paper-2');
    b.setAttribute('data-testid', `cancel-reason-${i + 1}`); b.setAttribute('aria-pressed', String(i === 0));
    b.querySelector('.num').textContent = String(i + 1);
    b.querySelector('.num').nextElementSibling.innerHTML = `<span class="block font-semibold">${r}</span>`;
    list.appendChild(b);
  });
  input.setAttribute('aria-label', '取消整组');
  row.before(panel); row.replaceWith(input);
  return k.mark(panel, tag);
}

/** I09 右边 B8186 那一组：写「T012 · 已到 / 预订」，第一张标「主」；codes = 换成这几张（null 不换）。tags = [组上的人数, 主牌] */
function fdTeamGroup(k, tags, codes) {
  const g = k.tid('group-B8186'); const card = g && g.parentElement; if (!card) return null;
  const line = g.querySelector('.block'); const chips = card.querySelector('.border-t .flex-wrap');
  if (codes) {
    const tpl = chips.firstElementChild; chips.innerHTML = '';
    for (const c of codes) { const ch = tpl.cloneNode(true); ch.querySelector('.num').textContent = c; ch.querySelector('button').setAttribute('aria-label', `取消手牌 ${c}`); chips.appendChild(ch); }
    line.textContent = `${codes.length} 人 · 男 ${codes.length} 女 0`;
    // 顶栏在店人数、右边的张数跟着变（fd-issued：别的 14 组 15 张 + 这一组）
    k.swapText(k.tid('issue-groups').firstElementChild, '15 组 · 22 张', `15 组 · ${15 + codes.length} 张`);
    const hb = k.qa('header b').find((b) => b.textContent.trim() === '22'); if (hb) hb.textContent = String(15 + codes.length);
  }
  const n = chips.children.length;
  k.swapText(line, `${n} 人`, `T012 · ${n} / 20`);
  g.setAttribute('data-team', 'T012');
  k.mark(line.parentElement, tags[0]); // 那一行自己会截断，标在外面那一块上
  const lead = chips.firstElementChild;
  lead.querySelector('.num').insertAdjacentHTML('afterend', ` ${FD_LEAD}`);
  lead.setAttribute('data-lead', 'true');
  k.mark(lead, tags[1]);
  return card;
}
