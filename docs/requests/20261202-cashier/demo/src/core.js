/* 评审页的底座：把真实页面（本机演示库上抓下来的）装进 Shadow DOM，按需裁一块放大，再在上面打补丁做「改后」 */
'use strict';
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const SCREEN_W = 1440, SCREEN_H = 900;
const ITEMS = [];
const item = (o) => ITEMS.push(o);
/** 按页面合并：同一个页面上几条需求的改动放在一张图上，图下按编号列出改了什么、对应哪条需求 */
const PAGES = [];
const page = (o) => PAGES.push(o);
const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
/** 图上的标注只写需求编号（页面视图前面加圈号）；改了什么写在图下的清单或卡片说明里，不上图 */
const REQ_RE = /^[①-⑳]?(I\d{2}|HY\d{2})(?![\w])/;
let APP_CSS = null;
const snapCache = new Map();
async function loadCss() { if (APP_CSS === null) APP_CSS = await (await fetch('app.css')).text(); return APP_CSS; }
async function loadSnap(name) {
  if (!snapCache.has(name)) snapCache.set(name, fetch(`snaps/${name}.json`).then((r) => r.json()));
  return snapCache.get(name);
}
/** 改动处标黄色虚线框；顶上可以关掉 */
const CHG_CSS = `
.yz-chg{outline:2px dashed #e3a600 !important;outline-offset:2px;position:relative;border-radius:8px}
.yz-chg.yz-lit{outline:3px solid #c2410c !important;z-index:98}.yz-chg.yz-lit[data-chg]::after{background:#c2410c;color:#fff}
.yz-chg[data-chg]::after{content:attr(data-chg);position:absolute;top:-10px;right:4px;z-index:99;background:#e3a600;color:#1c231f;font:700 11px/16px system-ui,sans-serif;padding:0 6px;border-radius:4px;white-space:nowrap;pointer-events:none}
:host(.no-marks) .yz-chg{outline:none !important}:host(.no-marks) .yz-chg::after{display:none}
[data-go]{cursor:pointer !important}
.yz-hot{box-shadow:0 0 0 3px rgba(227,166,0,.55) !important;border-radius:10px;animation:yzpulse 1.6s ease-in-out infinite}
@keyframes yzpulse{50%{box-shadow:0 0 0 6px rgba(227,166,0,.15)}}
@media (prefers-reduced-motion:reduce){.yz-hot{animation:none}}
`;
/** 在 Shadow DOM 里改页面用的小工具 */
function kit(root, notes) {
  const q = (s) => root.querySelector(s);
  const qa = (s) => [...root.querySelectorAll(s)];
  const tid = (id) => root.querySelector(`[data-testid="${id}"]`);
  const k = {
    root, q, qa, tid,
    /** 按文字找元素：最里层、文字完全相等（或包含）的那个 */
    byText(text, { within = root, exact = true, tag = '*' } = {}) {
      const all = [...within.querySelectorAll(tag)].filter((e) => { const t = (e.textContent || '').trim(); return exact ? t === text : t.includes(text); });
      return all.filter((e) => !all.some((o) => o !== e && e.contains(o)))[0] || null;
    },
    /** 换掉一个元素里某段文字（只动文字节点） */
    swapText(el, from, to) {
      if (!el) return false; let done = false;
      const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      for (let n = w.nextNode(); n; n = w.nextNode()) { if (n.nodeValue.includes(from)) { n.nodeValue = n.nodeValue.split(from).join(to); done = true; } }
      return done;
    },
    html(markup) { const t = document.createElement('template'); t.innerHTML = markup.trim(); return t.content.firstElementChild; },
    /** 标出改动；label 只认需求编号（如 'I06'，页面视图用 k.n(1)），别的文字不显示 */
    mark(el, label) {
      if (!el) return el;
      el.classList.add('yz-chg');
      const m = label && REQ_RE.exec(label);
      if (m) {
        el.setAttribute('data-chg', label); el.setAttribute('data-req', m[1]);
        const i = CIRC.indexOf(label[0]); if (i >= 0) el.setAttribute('data-n', String(i + 1));
      }
      return el;
    },
    /** 页面视图：第 i 条（从 1 起）的标注文字，如「①I06」 */
    n(i) { const x = notes && notes[i - 1]; if (!x) throw new Error(`notes 里没有第 ${i} 条`); return CIRC[i - 1] + x.req; },
    /** 点这个元素跳到第 n 步（从 0 起），并让它亮一下 */
    go(el, n) { if (el) { el.setAttribute('data-go', String(n)); el.classList.add('yz-hot'); } return el; },
    remove(el) { if (el) el.remove(); },
    hide(sel) { qa(sel).forEach((e) => { e.style.display = 'none'; }); },
    /** 去掉抓图时屏幕上正好弹着的提示 */
    noToasts() { qa('[role="status"], [data-sonner-toaster], [aria-live="polite"]').forEach((e) => { if (e.closest('[data-testid]') === null || e.getAttribute('aria-live')) e.innerHTML = ''; }); },
  };
  return k;
}
/** 一块屏幕：host 是外面的容器，按宽度缩放；crop = [x, y, w, h]（1440×900 里的一块） */
async function renderScreen(host, { snap, patch, crop, extra, notes }, onGo) {
  const [css, data, ...more] = await Promise.all([loadCss(), loadSnap(snap), ...(extra || []).map(loadSnap)]);
  /** 别的状态里的真实片段：k.from('cs-team7-partial', '[data-testid="team-tags"]') 返回一份拷贝 */
  const others = Object.fromEntries((extra || []).map((n, i) => { const t = document.createElement('template'); t.innerHTML = more[i].html; return [n, t.content]; }));
  const [cx, cy, cw, ch] = crop || [0, 0, SCREEN_W, SCREEN_H];
  host.innerHTML = '';
  host.style.position = 'relative'; host.style.overflow = 'hidden';
  const frame = document.createElement('div');
  frame.style.cssText = `position:absolute;left:0;top:0;width:${SCREEN_W}px;height:${SCREEN_H}px;transform-origin:0 0`;
  host.appendChild(frame);
  const shadow = frame.attachShadow({ mode: 'open' });
  const inner = data.whole ? data.html : `<div id="root">${data.html}</div>`;
  // Tailwind 的 @property 初值在 Shadow DOM 里不生效（只写 border 的边框、阴影都会丢）：把样式表里给老浏览器的那份初值放回最低的 properties 层
  const props = /\*, ::before, ::after, ::backdrop \{([^}]*)\}/.exec(css);
  const propsCss = props ? `@layer properties{*,::before,::after,::backdrop{${props[1]}}}` : '';
  shadow.innerHTML = `<style>${css}</style><style>${propsCss}</style><style>${CHG_CSS}</style><div class="yz-body" style="--yz-w:${SCREEN_W}px;--yz-h:${SCREEN_H}px;width:${SCREEN_W}px;height:${SCREEN_H}px;overflow:hidden;position:relative;transform:translateZ(0)">${inner}</div>`;
  const body = shadow.querySelector('.yz-body');
  $$('#root', shadow).forEach((r) => { r.style.height = '100%'; });
  // 早先抓的 HTML 里勾选框的勾不在属性上：按旁边的提示（「这次结这张」）补回来
  $$('label[title^="这次结这张"] input[type="checkbox"]', shadow).forEach((i) => { i.checked = true; });
  // 抓图时正好弹着的提示默认不要；k.toast() 用真实提示的样式弹一条
  $$('[data-mo-out="toast"]', shadow).forEach((e) => e.remove());
  const k = kit(shadow, notes);
  k.toast = (title, text, tone = 'info') => {
    let box = shadow.querySelector('div.fixed[aria-live="polite"]');
    if (!box) { box = k.html('<div class="pointer-events-none fixed top-3 left-1/2 z-[60] flex w-[min(400px,calc(100vw-32px))] -translate-x-1/2 flex-col gap-2" aria-live="polite"></div>'); body.appendChild(box); }
    const color = tone === 'error' ? 'text-clay' : tone === 'success' ? 'text-pine' : 'text-lake';
    const t = k.html(`<div data-mo-out="toast" class="z-[60] flex gap-3 rounded-lg border bg-card px-4 py-3 shadow-pop border-line"><span class="mt-0.5 size-[18px] shrink-0 ${color}" aria-hidden="true">●</span><div class="min-w-0"><p class="text-[14px] font-bold">${esc(title)}</p>${text ? `<p class="mt-0.5 text-[13px] text-ink-2">${esc(text)}</p>` : ''}</div></div>`);
    box.appendChild(t); return t;
  };
  k.from = (name, sel) => { const src = others[name]; const el = src && src.querySelector(sel); if (!el) return null; const c = el.cloneNode(true); c.querySelectorAll('label[title^="这次结这张"] input[type="checkbox"]').forEach((i) => { i.checked = true; }); return c; };
  /** 页面视图：照搬卡片 id 第 step 步（从 0 起）的补丁。卡片里第 j 次 k.mark 标成清单第 nums[j] 条（不够就用最后一条）；卡片里的 k.go 不带过来 */
  k.use = (id, step, nums) => {
    const x = ITEMS.find((y) => y.id === id); const st = x && x.steps[step];
    if (!st) throw new Error(`没有 ${id} 第 ${step + 1} 步`);
    let j = 0;
    st.patch({ ...k, mark: (el) => { const num = nums[Math.min(j++, nums.length - 1)]; return k.mark(el, el ? k.n(num) : null); }, go: (el) => el });
  };
  if (patch) { try { patch(k); } catch (e) { console.error('patch', snap, e); } }
  const fit = () => { const s = host.clientWidth / cw; frame.style.transform = `scale(${s}) translate(${-cx}px, ${-cy}px)`; host.style.height = `${Math.round(ch * s)}px`; };
  fit();
  // 换一步就换一个监听：旧的不撤，几步的裁剪会来回改高度，画面一直抖
  host._yzRo?.disconnect(); host._yzRo = new ResizeObserver(fit); host._yzRo.observe(host);
  body.addEventListener('click', (e) => { const g = e.target.closest('[data-go]'); e.preventDefault(); e.stopPropagation(); if (g) onGo(+g.getAttribute('data-go')); }, true);
  body.addEventListener('keydown', (e) => e.stopPropagation(), true);
  return {
    frame, shadow, setMarks(on) { frame.classList.toggle('no-marks', !on); },
    /** 图下清单悬停第 n 条：图上对应的改动加深 */
    lit(n) { $$('.yz-chg', shadow).forEach((e) => e.classList.toggle('yz-lit', n != null && e.getAttribute('data-n') === String(n))); },
  };
}
