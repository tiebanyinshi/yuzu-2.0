// 公共选物料、选供应商部件（src/client/components/ItemPicker）：点开按钮，搜或者一级一级点，点那一样。
import { expect, type Locator, type Page } from '@playwright/test';

/** 弹窗挂在页面最外层，所以按钮所在的弹窗与名单分开找 */
async function openList(scope: Page | Locator, testId: string): Promise<Locator> {
  const page = 'page' in scope ? scope.page() : scope;
  await scope.getByTestId(testId).click();
  const list = page.getByTestId(`${testId}-dialog`);
  await expect(list).toBeVisible();
  return list;
}

/** 名单停在哪都先退回大类；没有分类的名单本来就直接列出来 */
async function atRoot(list: Locator, testId: string): Promise<Locator> {
  const majors = list.locator(`[data-testid^="${testId}-cat-"]`);
  const root = list.getByTestId(`${testId}-root`);
  await expect(
    majors
      .or(root)
      .or(list.locator(`[data-testid^="${testId}-opt-"]`))
      .first(),
  ).toBeVisible();
  if (await root.count()) await root.click();
  return majors;
}

/** 进第几个大类，把整个大类列出来 */
async function enter(list: Locator, testId: string, major: Locator): Promise<void> {
  await major.click();
  const whole = list.getByTestId(`${testId}-whole`);
  await expect(whole.or(list.locator(`[data-testid^="${testId}-opt-"]`)).first()).toBeVisible();
  if (await whole.count()) await whole.click();
}

/** who 给编码或名称就搜出来选（要一字不差的那一样），给编号就一个大类一个大类翻到那一行点它 */
export async function pickItem(scope: Page | Locator, testId: string, who: string | number): Promise<void> {
  const list = await openList(scope, testId);
  if (typeof who === 'number') {
    const option = list.getByTestId(`${testId}-opt-${who}`);
    const more = list.getByTestId(`${testId}-more`);
    const majors = await atRoot(list, testId);
    for (let n = await majors.count(), i = 0; i < Math.max(n, 1); i += 1) {
      if (n) await enter(list, testId, majors.nth(i));
      while ((await option.count()) === 0 && (await more.count()) > 0) await more.click();
      if ((await option.count()) > 0) break;
      if (n) await list.getByTestId(`${testId}-root`).click();
    }
    await option.click();
  } else {
    await list.getByTestId(`${testId}-search`).fill(who);
    await list
      .locator(`[data-testid^="${testId}-opt-"]`)
      .filter({ has: list.page().getByText(who, { exact: true }) })
      .first()
      .click();
  }
  await expect(list).toHaveCount(0);
}

/** 随便选一样：第几个大类里的头一样（从 0 数）；没有分类的就是名单里的第几个 */
export async function pickNth(scope: Page | Locator, testId: string, nth = 0): Promise<void> {
  const list = await openList(scope, testId);
  const majors = await atRoot(list, testId);
  const leveled = (await majors.count()) > 0;
  if (leveled) await enter(list, testId, majors.nth(nth));
  await list
    .locator(`[data-testid^="${testId}-opt-"]:enabled`)
    .nth(leveled ? 0 : nth)
    .click();
  await expect(list).toHaveCount(0);
}
