/* 评审页的界面：目录、每条一张卡片（业务提的 / 现在 / 改后 / 思路 / 已定 / 要定 / 店主评审 / 业务评审），结论存进页面的数据库 */
'use strict';
const KIND_CLS = { 缺陷: 'k-bug', 改现有功能: 'k-chg', 新功能: 'k-new' };
const verdicts = {}; // 店主：verdicts/<条目>
const biz = {}; // 业务：biz/<人> 一人一份文档，字段是条目编号；这里按条目分组
let bizChain = Promise.resolve(); // 同一份文档一次只写一笔
let db = null, me = null, users = null, isOwner = false;
const names = {};
const marksOn = () => !document.documentElement.classList.contains('hide-marks');
/** 这条按意见改过（item 的 rev 比结论记下的 rev 新）：上次的结论作废，要重新评 */
const stale = (x) => { const v = verdicts[x.id]; return !!v && (v.rev || 1) < (x.rev || 1); };
const current = (x) => (stale(x) ? null : verdicts[x.id]);
const ownerPassed = (x) => current(x)?.verdict === 'pass';
const fmtTime = (t) => (t ? new Date(t).toLocaleString('zh-CN', { hour12: false, month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
const ul = (xs, cls = '') => `<ul class="${cls}">${xs.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`;

function navHtml() {
  const groups = [...new Set(ITEMS.map((x) => x.group))];
  const pg = PAGES.length ? `<div class="g"><b>按页面</b>${PAGES.map((p) => `<a href="#${p.id}" data-id="${p.id}"><span class="nm">${esc(p.title)}</span></a>`).join('')}</div>` : '';
  return pg + groups.map((g) => `<div class="g"><b>${esc(g)}</b>${ITEMS.filter((x) => x.group === g).map((x) => { const v = current(x); return `<a href="#${x.id}" data-id="${x.id}"><span class="dot ${v ? (v.verdict === 'pass' ? 'pass' : 'fail') : stale(x) ? 'redo' : ''}" aria-hidden="true"></span><span class="ids">${esc(x.ids.join(' '))}</span><span class="nm">${esc(x.short)}</span></a>`; }).join('')}</div>`).join('');
}
function progress() {
  const done = ITEMS.filter((x) => current(x)).length, pass = ITEMS.filter(ownerPassed).length, redo = ITEMS.filter(stale).length;
  const bdone = ITEMS.filter((x) => (biz[x.id] || []).length).length;
  $('#progress').textContent = `店主已评 ${done} / ${ITEMS.length} · 通过 ${pass} · 不通过 ${done - pass}${redo ? ` · 改过待重评 ${redo}` : ''} · 业务已评 ${bdone}`;
}
function origHtml(x) {
  if (typeof ORIG === 'undefined') return '';
  const rows = x.ids.filter((i) => ORIG[i]).map((i) => `<p><b>${esc(i)}</b> ${esc(ORIG[i])}</p>`);
  return rows.length ? `<section class="orig"><h3>业务提的</h3>${rows.join('')}</section>` : '';
}
/** 一条需求的评审状态（给页面块的清单用） */
function statusOf(id) { const x = ITEMS.find((y) => y.id === id); if (!x) return ''; const v = current(x); return v ? (v.verdict === 'pass' ? 'pass' : 'fail') : stale(x) ? 'redo' : ''; }
function legendHtml(p, i) {
  return (p.states[i].notes || []).map((n, j) => `<li data-n="${j + 1}"><a href="#${esc(n.card)}"><span class="cn">${CIRC[j]}</span><b>${esc(n.req)}</b><span class="what">${esc(n.what)}</span><span class="dot ${statusOf(n.card)}" data-dot="${esc(n.card)}"></span></a></li>`).join('');
}
/** 页面块：同一个页面上几条需求的改动合在一张图上；状态按钮 · 图 · 图下编号清单（悬停高亮，点了到那条的评审） */
function pageHtml(p) {
  const reqs = [...new Set(p.states.flatMap((st) => (st.notes || []).map((n) => n.req)))];
  const steps = p.states.map((st, i) => `<button class="stp" data-step="${i}" type="button"><span class="n">${i + 1}</span>${esc(st.label)}</button>`).join('');
  return `<article class="card pg" id="${p.id}">
    <header class="ch"><div class="tags"><span class="tag t-pg">页面</span>${reqs.map((r) => `<span class="tag t-id">${esc(r)}</span>`).join('')}</div><h2>${esc(p.title)}</h2></header>
    ${p.states.length > 1 ? `<div class="steps" role="tablist">${steps}</div>` : ''}
    <div class="pgv"><div class="screen after" tabindex="0" aria-label="${esc(p.title)}"></div><ol class="pgl" aria-label="改了什么"></ol></div>
  </article>`;
}
async function mountPage(card, p, i) {
  const st = p.states[i]; const host = $('.screen.after', card);
  $$('.stp', card).forEach((b, j) => { b.classList.toggle('on', j === i); b.setAttribute('aria-selected', String(j === i)); });
  card.dataset.cur = String(i);
  $('.pgl', card).innerHTML = legendHtml(p, i);
  const sc = await renderScreen(host, { snap: st.snap, patch: st.patch, crop: st.crop || p.crop, extra: st.extra, notes: st.notes }, (n) => mountPage(card, p, n));
  sc.setMarks(marksOn()); card._sc = sc;
}
function bindPage(card, p) {
  card.addEventListener('click', (e) => { const st = e.target.closest('button.stp[data-step]'); if (st) mountPage(card, p, +st.dataset.step); });
  const list = $('.pgl', card);
  const lit = (e) => { const li = e.target.closest('li[data-n]'); card._sc?.lit(li ? +li.dataset.n : null); };
  list.addEventListener('mouseover', lit); list.addEventListener('focusin', lit);
  list.addEventListener('mouseleave', () => card._sc?.lit(null)); list.addEventListener('focusout', () => card._sc?.lit(null));
}
function cardHtml(x) {
  const steps = x.steps.map((s, i) => `<button class="stp" data-step="${i}" type="button"><span class="n">${i + 1}</span>${esc(s.label)}</button>`).join('');
  const nows = (x.now || []).map((n, i) => `<figure class="shot"><div class="screen now" data-now="${i}"></div><figcaption>${esc(n.note)}</figcaption></figure>`).join('');
  const side = [
    x.decided && x.decided.length ? `<section><h3>已定</h3>${ul(x.decided, 'decided')}</section>` : '',
    x.ask && x.ask.length ? `<section><h3>要店主定</h3><ol>${x.ask.map((w) => `<li>${esc(w)}</li>`).join('')}</ol></section>` : '',
    x.bizAsk && x.bizAsk.length ? `<section class="bizask"><h3>要和业务确认</h3><ol>${x.bizAsk.map((w) => `<li>${esc(w)}</li>`).join('')}</ol></section>` : '',
  ].join('');
  return `<article class="card" id="${x.id}">
    <header class="ch"><div class="tags">${x.ids.map((i) => `<span class="tag t-id">${esc(i)}</span>`).join('')}</div><h2>${esc(x.title)}</h2>
      ${x.tweak ? `<p class="tweak">${esc(x.tweak)}</p>` : ''}</header>
    ${origHtml(x)}
    <div class="cmp${!nows || x.wide ? ' wide' : ''}">
      ${nows ? `<section class="col"><h3>现在</h3>${nows}</section>` : ''}
      <section class="col"><h3>改后</h3>
        ${x.steps.length > 1 ? `<div class="steps" role="tablist">${steps}</div>` : ''}
        <div class="screen after" tabindex="0" aria-label="改后 demo"></div>
        <div class="stepbar">${x.steps.length > 1 ? '<button type="button" class="btn" data-prev>上一步</button>' : ''}<p class="cap"></p>${x.steps.length > 1 ? '<button type="button" class="btn" data-next>下一步</button>' : ''}</div>
      </section>
    </div>
    <div class="think"><section><h3>为什么这样改</h3>${ul(x.why)}
        ${x.eng && x.eng.length ? `<details class="eng"><summary>工程说明（开发看）</summary>${ul(x.eng)}</details>` : ''}</section>
      ${side ? `<div class="side">${side}</div>` : ''}</div>
    <footer class="vd" data-vd>
      <div class="row"><b>店主评审</b><button type="button" class="btn vbtn" data-v="pass">通过</button><button type="button" class="btn vbtn" data-v="fail">不通过</button><span class="saved" aria-live="polite"></span></div>
      <p class="prev" data-prev-note hidden></p>
      <label class="note"><span>意见</span><textarea rows="2" data-note></textarea></label>
      <div class="row"><button type="button" class="btn primary" data-save>保存</button><span class="muted small dbstate"></span></div>
    </footer>
    <footer class="vd biz" data-biz>
      <div class="row"><b>业务评审</b><button type="button" class="btn bbtn" data-b="ok">没问题</button><button type="button" class="btn bbtn" data-b="issue">有问题</button></div>
      <label class="note"><span>意见</span><textarea rows="2" data-bnote></textarea></label>
      <div class="row"><button type="button" class="btn primary" data-bsave>保存业务意见</button><span class="muted small bstate"></span></div>
      <ul class="blist" data-blist></ul>
    </footer>
  </article>`;
}
async function mountNow(card, x) {
  for (const [i, n] of (x.now || []).entries()) {
    const host = $(`[data-now="${i}"]`, card);
    const [cx, cy, cw, ch] = n.crop || x.crop || [0, 0, SCREEN_W, SCREEN_H];
    host.innerHTML = `<img src="${esc(n.img)}" alt="${esc(n.note)}" loading="lazy" style="position:absolute;left:0;top:0;width:${SCREEN_W}px;height:${SCREEN_H}px;max-width:none;transform-origin:0 0">`;
    host.style.position = 'relative'; host.style.overflow = 'hidden';
    const img = $('img', host);
    const fit = () => { const s = host.clientWidth / cw; img.style.transform = `scale(${s}) translate(${-cx}px, ${-cy}px)`; host.style.height = `${Math.round(ch * s)}px`; };
    fit(); new ResizeObserver(fit).observe(host);
  }
}
async function mountAfter(card, x, i) {
  const s = x.steps[i]; const host = $('.screen.after', card);
  $$('.stp', card).forEach((b, j) => { b.classList.toggle('on', j === i); b.setAttribute('aria-selected', String(j === i)); });
  $('.cap', card).textContent = s.cap || '';
  if (x.steps.length > 1) { $('[data-prev]', card).disabled = i === 0; $('[data-next]', card).disabled = i === x.steps.length - 1; }
  card.dataset.cur = String(i); // 当前第几步；不能叫 data-step，否则整张卡片都被当成步骤按钮
  const sc = await renderScreen(host, { snap: s.snap, patch: s.patch, crop: s.crop || x.crop, extra: s.extra }, (n) => mountAfter(card, x, n));
  sc.setMarks(marksOn());
}
function paintVerdict(card, x) {
  const v = current(x); const old = stale(x) ? verdicts[x.id] : null;
  if (!card.dataset.dirty) $$('.vbtn', card).forEach((b) => b.classList.toggle('on', !!v && v.verdict === b.dataset.v));
  const ta = $('[data-note]', card); if (v && document.activeElement !== ta && !card.dataset.dirty) ta.value = v.note || '';
  const pn = $('[data-prev-note]', card);
  pn.hidden = !old; pn.textContent = old ? `上次（${old.verdict === 'pass' ? '通过' : '不通过'}）的意见：${old.note || '没写'}` : '';
  // 不是店主：只看店主的结论，不出按钮
  const ro = !!db && !isOwner;
  $$('.vbtn, [data-save], [data-note]', card).forEach((e) => { e.closest('.note') ? (e.closest('.note').hidden = ro) : (e.hidden = ro); });
  $('.saved', card).textContent = v ? `${ro ? '店主：' : '已保存：'}${v.verdict === 'pass' ? '通过' : '不通过'}${v.at ? ' · ' + fmtTime(v.at) : ''}${ro && v.note ? ' · ' + v.note : ''}` : '';
  card.classList.toggle('redo', !!old);
  // 业务评审：店主通过以后才开
  const open = ownerPassed(x);
  $('[data-biz]', card).hidden = !open;
  const list = $('[data-blist]', card); list.replaceChildren();
  for (const b of biz[x.id] || []) {
    const li = document.createElement('li');
    const who = document.createElement('b'); who.textContent = names[b.by] || (b.by === me ? '我' : '业务');
    const tag = document.createElement('span'); tag.className = b.verdict === 'ok' ? 'bok' : 'bissue'; tag.textContent = b.verdict === 'ok' ? '没问题' : '有问题';
    const note = document.createElement('span'); note.textContent = (b.note ? ' ' + b.note : '') + ` · ${fmtTime(b.at)}${(b.rev || 1) < (x.rev || 1) ? ' · 针对改之前那一版' : ''}`;
    li.append(who, ' ', tag, note); list.append(li);
    if (b.by === me && !card.dataset.bdirty) { $$('.bbtn', card).forEach((e) => e.classList.toggle('on', e.dataset.b === b.verdict)); const bt = $('[data-bnote]', card); if (document.activeElement !== bt) bt.value = b.note || ''; }
  }
}
function bindCard(card, x) {
  let pick = null, bpick = null;
  card.addEventListener('click', async (e) => {
    const st = e.target.closest('button.stp[data-step]'); if (st) return mountAfter(card, x, +st.dataset.step);
    if (e.target.closest('[data-prev]')) return mountAfter(card, x, Math.max(0, +card.dataset.cur - 1));
    if (e.target.closest('[data-next]')) return mountAfter(card, x, Math.min(x.steps.length - 1, +card.dataset.cur + 1));
    const vb = e.target.closest('[data-v]'); if (vb) { pick = vb.dataset.v; $$('.vbtn', card).forEach((b) => b.classList.toggle('on', b === vb)); card.dataset.dirty = '1'; return; }
    const bb = e.target.closest('[data-b]'); if (bb) { bpick = bb.dataset.b; $$('.bbtn', card).forEach((b) => b.classList.toggle('on', b === bb)); card.dataset.bdirty = '1'; return; }
    if (e.target.closest('[data-save]')) {
      const verdict = pick || current(x)?.verdict; const note = $('[data-note]', card).value.trim();
      if (!verdict) { $('.dbstate', card).textContent = '先选「通过」或「不通过」'; return; }
      if (verdict === 'fail' && !note) { $('.dbstate', card).textContent = '不通过的请写一下要怎么改'; return; }
      if (!db) { $('.dbstate', card).textContent = '这个页面现在存不了结论（需要登录 claude.ai 打开）；请把结论发给整理会话'; return; }
      $('.dbstate', card).textContent = '正在保存…';
      try { await db.collection('verdicts').doc(x.id).set({ verdict, note, at: Date.now(), by: me || '', rev: x.rev || 1 }); delete card.dataset.dirty; $('.dbstate', card).textContent = '已保存'; }
      catch (err) { $('.dbstate', card).textContent = '没保存上：' + (err && err.message ? err.message : '请稍后再试'); }
    }
    if (e.target.closest('[data-bsave]')) {
      const mine = (biz[x.id] || []).find((b) => b.by === me);
      const verdict = bpick || mine?.verdict; const note = $('[data-bnote]', card).value.trim();
      if (!verdict) { $('.bstate', card).textContent = '先选「没问题」或「有问题」'; return; }
      if (verdict === 'issue' && !note) { $('.bstate', card).textContent = '有问题的请写一下哪里不对'; return; }
      if (!db || !me) { $('.bstate', card).textContent = '这个页面现在存不了意见（需要登录 claude.ai 打开）'; return; }
      $('.bstate', card).textContent = '正在保存…';
      const entry = { [x.id]: { verdict, note, at: Date.now(), rev: x.rev || 1 } };
      const ref = db.collection('biz').doc(me);
      bizChain = bizChain.catch(() => {}).then(async () => { try { await ref.update(entry); } catch (err) { if (err && err.code === 'invalid_argument') await ref.set(entry); else throw err; } });
      try { await bizChain; delete card.dataset.bdirty; $('.bstate', card).textContent = '已保存'; }
      catch (err) { $('.bstate', card).textContent = err && (err.code === 'not_granted' || err.code === 'permission_denied') ? '你现在只有查看权限，存不了意见；请店主把分享权限改成可参与' : '没保存上：' + (err && err.message ? err.message : '请稍后再试'); }
    }
  });
  $('[data-note]', card).addEventListener('input', () => { card.dataset.dirty = '1'; });
  $('[data-bnote]', card).addEventListener('input', () => { card.dataset.bdirty = '1'; });
}
function applyFilter() {
  const f = $('#filter').value;
  for (const p of PAGES) { document.getElementById(p.id).hidden = f !== 'all'; const a = $(`#nav a[data-id="${p.id}"]`); if (a) a.hidden = f !== 'all'; }
  for (const x of ITEMS) {
    const show = f === 'all' || (f === 'owner' && !current(x)) || (f === 'biz' && ownerPassed(x));
    document.getElementById(x.id).hidden = !show;
    const a = $(`#nav a[data-id="${x.id}"]`); if (a) a.hidden = !show;
  }
}
function repaintAll() {
  for (const x of ITEMS) paintVerdict(document.getElementById(x.id), x);
  $$('[data-dot]').forEach((d) => { d.className = `dot ${statusOf(d.dataset.dot)}`; });
  $('#nav').innerHTML = navHtml(); applyFilter(); progress();
  const id = location.hash.slice(1); $$('#nav a').forEach((a) => a.classList.toggle('on', a.dataset.id === id));
}
async function loadNames(ids) {
  const want = ids.filter((i) => i && !(i in names));
  if (!users || !want.length) return;
  try { const ps = await users.profiles(want); for (const p of ps || []) if (p && p.id) names[p.id] = p.name || ''; repaintAll(); } catch (e) { /* 名字拿不到就显示「业务」 */ }
}
async function boot() {
  $('#nav').innerHTML = navHtml();
  $('#cards').innerHTML = PAGES.map(pageHtml).join('') + ITEMS.map(cardHtml).join('');
  progress();
  const io = new IntersectionObserver((ents) => ents.forEach((en) => {
    if (!en.isIntersecting || en.target.dataset.ready) return;
    en.target.dataset.ready = '1';
    const p = PAGES.find((y) => y.id === en.target.id); if (p) return mountPage(en.target, p, 0);
    const x = ITEMS.find((y) => y.id === en.target.id); mountNow(en.target, x); mountAfter(en.target, x, 0);
  }), { rootMargin: '600px 0px' });
  for (const p of PAGES) { const card = document.getElementById(p.id); bindPage(card, p); io.observe(card); }
  for (const x of ITEMS) { const card = document.getElementById(x.id); bindCard(card, x); paintVerdict(card, x); io.observe(card); }
  $('#marks').addEventListener('change', (e) => { document.documentElement.classList.toggle('hide-marks', !e.target.checked); $$('.screen.after > div').forEach((f) => f.classList.toggle('no-marks', !e.target.checked)); });
  $('#filter').addEventListener('change', applyFilter);
  const nav = $('#nav');
  const onHash = () => { const id = location.hash.slice(1); $$('a', nav).forEach((a) => a.classList.toggle('on', a.dataset.id === id)); };
  window.addEventListener('hashchange', onHash); onHash();
  // 结论存在页面的数据库里；打不开（没登录、预览里）时页面照样能看
  const timer = setTimeout(() => { $$('.dbstate').forEach((e) => { if (!e.textContent) e.textContent = '结论存储没连上：可以先看，结论请发给整理会话'; }); }, 10000);
  try {
    const [d, u] = await Promise.all([window.claude?.use?.('db'), window.claude?.use?.('user')]);
    db = d || null; users = u || null;
    if (u) { try { me = await u.id(); } catch (e) { me = null; } try { isOwner = await u.isOwner(); } catch (e) { isOwner = false; } }
    if (!db) return;
    db.collection('verdicts').onSnapshot((snap) => {
      clearTimeout(timer);
      for (const doc of snap.docs) { const v = doc.data(); if (v && (v.verdict === 'pass' || v.verdict === 'fail')) verdicts[doc.id] = { verdict: v.verdict, note: typeof v.note === 'string' ? v.note : '', at: typeof v.at === 'number' ? v.at : 0, rev: typeof v.rev === 'number' ? v.rev : 1 }; }
      repaintAll();
    }, () => { clearTimeout(timer); });
    db.collection('biz').onSnapshot((snap) => {
      for (const k of Object.keys(biz)) delete biz[k];
      const known = new Set(ITEMS.map((x) => x.id));
      for (const doc of snap.docs) {
        const d = doc.data() || {};
        for (const [item, v] of Object.entries(d)) {
          if (!known.has(item) || !v || (v.verdict !== 'ok' && v.verdict !== 'issue')) continue;
          (biz[item] ||= []).push({ verdict: v.verdict, note: typeof v.note === 'string' ? v.note : '', at: typeof v.at === 'number' ? v.at : 0, by: doc.id, rev: typeof v.rev === 'number' ? v.rev : 1 });
        }
      }
      repaintAll(); loadNames(Object.values(biz).flat().map((b) => b.by));
    }, () => {});
  } catch (e) { clearTimeout(timer); }
}
