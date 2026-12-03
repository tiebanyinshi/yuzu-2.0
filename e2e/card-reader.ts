import type { Page } from '@playwright/test';

/** 慢刷按读卡器的时间戳发键（同 frontline-tables），避免浏览器繁忙时把 80 毫秒拉长到识别范围外。 */
export async function swipe(page: Page, uid: string, gapMs = 8, first?: { gapMs: number; beforeSecondKey: () => Promise<void> }) {
  if (!first && gapMs <= 20) {
    await page.keyboard.type(uid, { delay: gapMs });
    await page.keyboard.press('Enter');
    return;
  }
  const cdp = await page.context().newCDPSession(page);
  try {
    const t0 = Date.now() + 20;
    const keys = [...uid, 'Enter'];
    for (let i = 0; i < keys.length; i++) {
      const at = i === 0 ? t0 : t0 + (first?.gapMs ?? gapMs) + (i - 1) * gapMs;
      const wait = at - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait));
      if (i === 1 && first) await first.beforeSecondKey();
      const k = keys[i]!;
      const key = k === 'Enter' ? { key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 13, text: '\r' } : { key: k, text: k, windowsVirtualKeyCode: k.toUpperCase().charCodeAt(0) };
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', ...key, timestamp: at / 1000 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key: key.key, windowsVirtualKeyCode: key.windowsVirtualKeyCode, timestamp: (at + 5) / 1000 });
    }
  } finally {
    await cdp.detach();
  }
}
