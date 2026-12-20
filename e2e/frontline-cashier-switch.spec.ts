// 收银台「操作时闪屏、选中乱跳」（店主 2026-12-12 截图）：在同组里换手牌，一帧一帧地看左栏。
// ① 敲牌号回车打开一组：左栏从「对上的手牌」直接到骨架、再到「本次结账」，中间不闪一帧整张「在店手牌」；
// ② 中栏取回同组的明细以后，点左栏同组的另一张、按 Tab：左栏一直是「本次结账」，勾选一帧都不变——滴过的那张一直勾着，点过、Tab 过的不自己勾上
//    （CX10：在组里换焦点不算滴）。原来换到还没取过的那张时整页先闪成在店手牌，回来时先滴的那张没了勾、点的那张被勾上。
// ③ 每张的金额（左栏、中栏区块头）：打开时从占位直接到结账核对的数，中间不先写一帧不含门票的账单数（#482）；换焦点时一帧都不变。
// 只读：不发牌、不挂账、不结账，挑演示库里此刻在店的一组（seed-demo：同行 01 三张）；只在门店电脑尺寸跑一次。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：前台 xiaozhou，密码 yuzu2026；仅独立演示库）。
import { expect, test, type Page } from '@playwright/test';
import type { CheckoutPreview } from '../src/shared/checkout';
import { formatYuan } from '../src/shared/money';
import { passPortal } from './portal';

/** 人手敲字的间隔：快于 50 毫秒的一串会被认成读卡器（同 frontline-cashier.spec.ts 的 HAND_DELAY） */
const HAND_DELAY = 90;

type Frame = { head: string; queue: number; checks: string; focus: string; amounts: string };

/** 每次 DOM 变了记一帧：左栏标题、列了几张在店 / 对上的手牌、每张勾没勾、焦点在哪张、左栏与中栏区块头每张的金额（占位记成「…」） */
async function record(page: Page) {
  await page.evaluate(() => {
    const w = window as unknown as { __frames: Frame[]; __rec?: MutationObserver };
    w.__frames = [];
    const snap = () => {
      const f: Frame = {
        head: document.querySelector('[data-testid="team-tags"] h2')?.textContent ?? '',
        queue: document.querySelectorAll('[data-testid^="queue-"]').length,
        checks: [...document.querySelectorAll<HTMLInputElement>('[data-testid^="team-check-"]')].map((c) => `${c.dataset.testid!.slice('team-check-'.length)}:${c.checked ? '勾' : '空'}`).join(' '),
        focus: document.querySelector<HTMLElement>('[data-testid^="team-tag-"][aria-pressed="true"]')?.dataset.testid?.slice('team-tag-'.length) ?? '',
        amounts: [...document.querySelectorAll<HTMLElement>('[data-testid^="team-amount-"], [data-testid^="mate-amount-"]')]
          .map((e) => `${e.dataset.testid}:${e.querySelector('[data-pending]') ? '…' : (e.textContent ?? '').trim()}`)
          .join(' '),
      };
      const last = w.__frames[w.__frames.length - 1];
      if (!last || JSON.stringify(last) !== JSON.stringify(f)) w.__frames.push(f);
    };
    w.__rec?.disconnect();
    w.__rec = new MutationObserver(snap);
    w.__rec.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    snap();
  });
}
/** 每一帧里和最后那个数对不上的金额；pending：占位算不算对得上（打开时算，换焦点时不算） */
function oddAmounts(seen: Frame[], finalOf: Map<string, string>, pending: boolean) {
  return seen.flatMap((f) =>
    f.amounts
      ? f.amounts.split(' ').flatMap((x) => {
          const [k, v] = [x.slice(0, x.lastIndexOf(':')), x.slice(x.lastIndexOf(':') + 1)];
          return (pending && v === '…') || v === finalOf.get(k) ? [] : [`${k} 写了 ${v}（最后是 ${finalOf.get(k)}）`];
        })
      : [],
  );
}
const frames = (page: Page) => page.evaluate(() => (window as unknown as { __frames: Frame[] }).__frames);

test('收银台：在同组里换手牌，左栏不闪成在店手牌、勾选不跳', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '看一帧一帧的变化，只在门店电脑尺寸跑一次');
  await page.goto('/login');
  await page.fill('#username', 'xiaozhou');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  const res = await page.request.get('/api/frontdesk/board');
  expect(res.ok()).toBe(true);
  const board = (await res.json()) as { tags: { code: string; visit: { id: number; groupNo: string | null } | null }[] };
  const groups = new Map<string, string[]>();
  for (const t of board.tags) if (t.visit?.groupNo) groups.set(t.visit.groupNo, [...(groups.get(t.visit.groupNo) ?? []), t.code]);
  const group = [...groups.values()].find((g) => g.length >= 2);
  test.skip(!group, '库里此刻没有两张以上在店的同行手牌（只读的用例不自己发牌）');
  const [first, other] = group!;

  await page.goto('/crm/cashier');
  await expect(page.getByTestId('cashier-desk')).toBeVisible();
  await expect(page.getByTestId(`queue-${first}`)).toBeVisible();
  await page.keyboard.type(first!, { delay: HAND_DELAY });
  await expect(page.getByTestId('team-tags').locator('h2')).toHaveText('对上的手牌');

  // ① 回车打开：左栏不闪一帧整张在店手牌
  await record(page);
  await page.keyboard.press('Enter');
  await expect(page.getByTestId(`team-check-${first}`)).toBeChecked();
  await expect(page.getByTestId(`team-check-${other}`)).not.toBeChecked();
  const opened = await frames(page);
  expect(
    opened.filter((f) => f.head === '在店手牌'),
    '回车以后左栏闪成了在店手牌',
  ).toEqual([]);
  const steady = opened[opened.length - 1]!.checks;
  expect(steady).toContain(`${first}:勾`);
  // ③ 金额：等左栏、中栏的占位都换成数，再看每一帧——每张要么是占位、要么就是最后那个数（#482：原来先写不含门票的账单数，核对回来再跳）
  await expect(page.locator('[data-testid^="team-amount-"] [data-pending], [data-testid^="mate-amount-"] [data-pending]')).toHaveCount(0);
  await expect(page.locator('[data-testid^="mate-amount-"]')).toHaveCount(group!.length);
  const settled = (await frames(page)).at(-1)!.amounts;
  const finalOf = new Map(settled.split(' ').map((x) => [x.slice(0, x.lastIndexOf(':')), x.slice(x.lastIndexOf(':') + 1)]));
  expect(finalOf.size, settled).toBe(2 * group!.length);
  // 最后的数就是结账核对给的每张一个数（这一组整组核对，含门票）
  const ids = group!.map((c) => board.tags.find((t) => t.code === c)!.visit!.id);
  const check = await page.request.get(`/api/frontdesk/checkout-preview?ids=${ids.join(',')}`);
  expect(check.ok(), await check.text()).toBe(true);
  const rows = ((await check.json()) as CheckoutPreview).visits;
  for (const code of group!) {
    const row = rows.find((r) => r.tagCode === code)!;
    const want = formatYuan(row.amount - (row.lineDiscount ?? 0)); // 同收银台 cardDueOf（cashierDeskGoLabel.ts）
    expect(finalOf.get(`team-amount-${code}`), `左栏 ${code}`).toBe(want);
    expect(finalOf.get(`mate-amount-${code}`), `中栏 ${code}`).toBe(want);
  }
  const jumped = oddAmounts(await frames(page), finalOf, true);
  expect(jumped, '打开一组时金额先写了别的数再跳').toEqual([]);
  // 中栏把同组别的手牌的明细取回来以后（一次批量）再换：换过去的那张就用这一份先顶上。
  // 还没取回来就换（机器刚起来时），左栏是一下骨架、勾选照旧，不再闪成在店手牌
  for (const code of group!.filter((c) => c !== first)) {
    await expect(page.getByTestId(`mate-block-${code}`)).toBeVisible();
    await expect(page.getByTestId(`mate-block-${code}`)).not.toContainText('正在取这张手牌的明细');
  }

  // ② 点左栏同组的另一张、再按 Tab：每一帧左栏都是这一组，勾选不变
  for (const step of ['点左栏', 'Tab'] as const) {
    const before = (await frames(page)).at(-1)!.focus;
    await record(page);
    if (step === '点左栏') await page.getByTestId(`team-tag-${other}`).click();
    else await page.keyboard.press('Tab');
    await expect(page.locator('[data-testid^="team-tag-"][aria-pressed="true"]')).not.toHaveAttribute('data-testid', `team-tag-${before}`);
    // 等新焦点那张的完整详情取回来再看（原来勾选是取回来那一下跳的）：先顶上的那份不带操作记录，页签上不写条数，取回来才写
    await expect(page.getByTestId('mid-tab-trail').locator('.num')).toBeVisible();
    const seen = await frames(page);
    expect(
      seen.filter((f) => f.head !== '本次结账' || f.queue > 0),
      `${step}：左栏闪成了别的`,
    ).toEqual([]);
    expect(
      seen.filter((f) => f.checks !== steady),
      `${step}：勾选变了`,
    ).toEqual([]);
    // 换焦点不重取核对：每张的金额一帧都不放占位、不变（中栏区块头换位置时那一帧少一个不算）
    expect(oddAmounts(seen, finalOf, false), `${step}：金额变了`).toEqual([]);
  }
});
