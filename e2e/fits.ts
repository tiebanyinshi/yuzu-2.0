// 页面在当前视口内放得下（视口冒烟 R1.6 起用，8.1.7 挪到这里给三台目标设备的用例共用，docs/DEVICES.md）：
// 页面不横向滚动；除了有意横向滚动的区域（表格、标签栏，带 overflow-x-auto / overflow-x-scroll），没有横向滚动区，也没有内容超出屏幕右边。
import { expect, type Locator, type Page } from '@playwright/test';

/**
 * 等弹出、滑入等动画结束（循环播放的加载动画除外）。量位置、比几个元素齐不齐之前先等：
 * 窗口打开时带 translateY + scale 的过场（`dialog-in`，260 毫秒），量到一半会差一两个像素；
 * 几个元素一个一个地量，还可能落在过场的不同帧上（docs/VERIFICATION.md 第 6 节，2026-12-17）
 */
export async function settleAnimations(page: Page) {
  await page.evaluate(async () => {
    // 换尺寸后要过一两帧才开始重排。逐帧看当前文档，离开页面的动画可能永远不再触发 finished。
    for (let quiet = 0; quiet < 2; ) {
      await new Promise((done) => requestAnimationFrame(done));
      const running = document.getAnimations().some((a) => a.effect?.getComputedTiming().iterations !== Infinity && a.playState !== 'finished');
      quiet = running ? 0 : quiet + 1;
    }
  });
}

/** 仅用于同一账号、相互独立的只读巡检。两页共用登录态，分别等数据和版面稳定。 */
export async function checkReadOnlyPages<T>(page: Page, items: readonly T[], check: (tab: Page, item: T) => Promise<void>) {
  const other = await page.context().newPage();
  try {
    for (let i = 0; i < items.length; i += 2) {
      await Promise.all(items.slice(i, i + 2).map((item, j) => check(j === 0 ? page : other, item)));
    }
  } finally {
    await other.close();
  }
}

/** 列出前几处横向滚动或超出屏幕右边的元素；没有才算过 */
export async function expectFits(page: Page) {
  await settleAnimations(page);
  const problems = await page.evaluate(() => {
    const vw = window.innerWidth;
    const scrollsOnPurpose = (el: Element | null) => {
      for (let e = el; e; e = e.parentElement) if (/\boverflow-x-(auto|scroll)\b/.test(e.getAttribute('class') ?? '')) return true;
      return false;
    };
    const name = (el: Element) => {
      const id = el.getAttribute('data-testid');
      return `<${el.tagName.toLowerCase()}${id ? ` data-testid="${id}"` : ''}>「${(el.textContent ?? '').trim().slice(0, 24)}」`;
    };
    const out: string[] = [];
    if (document.documentElement.scrollWidth > vw) out.push(`页面横向滚动：${document.documentElement.scrollWidth} > ${vw}`);
    for (const el of document.querySelectorAll('body *')) {
      const style = getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') continue;
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const scrollX = (style.overflowX === 'auto' || style.overflowX === 'scroll') && el.scrollWidth > el.clientWidth + 1;
      if (scrollX && !scrollsOnPurpose(el)) out.push(`横向滚动区 ${name(el)}：${el.scrollWidth} > ${el.clientWidth}`);
      else if (r.right > vw + 1 && !scrollsOnPurpose(el.parentElement)) out.push(`超出屏幕右边 ${name(el)}：right ${Math.round(r.right)} > ${vw}`);
    }
    return out.slice(0, 8);
  });
  expect(problems).toEqual([]);
}

/**
 * 这一块里的字互不压着：逐段量露出来的字（被截断、被裁掉的部分不算），两段字叠在一起就列出来。
 * expectFits 只看有没有超出屏幕，看不出「编码压在名称上」「摘要压在单号上」这一类（docs/VERIFICATION.md 第 6 节，2026-12-24）
 */
export async function expectNoTextOverlap(root: Locator, what: string) {
  await expect(root).toBeVisible();
  await settleAnimations(root.page());
  const problems = await root.evaluate((top) => {
    interface Piece {
      node: Text;
      text: string;
      l: number;
      t: number;
      r: number;
      b: number;
    }
    // 祖先里会裁剪的那几层合起来的框：截断的字只算露出来的一段
    const clip = (el: Element) => {
      const c = { l: -Infinity, t: -Infinity, r: Infinity, b: Infinity };
      for (let e: Element | null = el; e && e !== document.body; e = e.parentElement) {
        const s = getComputedStyle(e);
        if (s.overflowX === 'visible' && s.overflowY === 'visible') continue;
        const r = e.getBoundingClientRect();
        c.l = Math.max(c.l, r.left);
        c.t = Math.max(c.t, r.top);
        c.r = Math.min(c.r, r.right);
        c.b = Math.min(c.b, r.bottom);
      }
      return c;
    };
    const pieces: Piece[] = [];
    const walker = document.createTreeWalker(top, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null) {
      const el = n.parentElement!;
      const text = n.data.trim();
      if (!text || el.closest('.sr-only, svg, option')) continue;
      const style = getComputedStyle(el);
      if (style.visibility === 'hidden' || style.opacity === '0') continue;
      const c = clip(el);
      const range = document.createRange();
      range.selectNodeContents(n);
      for (const r of range.getClientRects()) {
        // 行框比字高，上下各去掉一截，只留字本身
        const pad = Math.max(0, (r.height - parseFloat(style.fontSize)) / 2);
        const p = { node: n, text, l: Math.max(r.left, c.l), t: Math.max(r.top + pad, c.t), r: Math.min(r.right, c.r), b: Math.min(r.bottom - pad, c.b) };
        if (p.r - p.l > 1 && p.b - p.t > 1) pieces.push(p);
      }
    }
    const out = new Set<string>();
    for (const [i, a] of pieces.entries())
      for (const b of pieces.slice(i + 1)) {
        if (a.node === b.node) continue;
        const [w, h] = [Math.min(a.r, b.r) - Math.max(a.l, b.l), Math.min(a.b, b.b) - Math.max(a.t, b.t)];
        if (w > 2 && h > 2) out.add(`「${a.text.slice(0, 24)}」和「${b.text.slice(0, 24)}」叠了 ${Math.round(w)} × ${Math.round(h)}`);
      }
    return [...out].slice(0, 8);
  });
  expect(problems, `${what}：字不叠在一起`).toEqual([]);
}
