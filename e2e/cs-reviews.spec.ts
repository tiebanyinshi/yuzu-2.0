// WCP 应用工作台 · 差评公示（docs/CS_REVIEWS.md；迁移 912、968）：
//   · 从 WCP 应用工作台（/admin/apps）进入「差评公示」（/admin/cs-reviews）；旧地址 /crm/cs-reviews 自动跳转；
//   · 多部门勾选登记差评 → 实时预览多部门负责人抄送 → 导入图片后单张删除、删除模式与清空 → 公示栏与领奖台展示；
//   · 实时评查按顺序改成「已核实」、多选责任人同步部门负责人、评查结论下方导入图片并验证删除模式与大图预览；
//   · 设置页签切换应用总开关（关闭与恢复开启）；
//   · 全店差评公示页（/crm/cs-board）可看改进关注榜与实时动态。

import { expect, test, type Locator, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const TINY_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64');

/** 核对缩略图角标删除钮确实是绝对定位、尺寸可见，且中心点没有被父容器 overflow-hidden 裁掉 */
async function expectCornerRemoveClickable(btn: Locator) {
  await expect(btn).toBeVisible();
  await btn.scrollIntoViewIfNeeded();
  const check = await btn.evaluate((el) => {
    const style = getComputedStyle(el);
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return {
      position: style.position,
      width: r.width,
      height: r.height,
      hitSelf: !!hit && (hit === el || el.contains(hit)),
    };
  });
  expect(check.position).toBe('absolute');
  expect(check.width).toBeGreaterThanOrEqual(20);
  expect(check.height).toBeGreaterThanOrEqual(20);
  expect(check.hitSelf).toBe(true);
}

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

test.describe('WCP 应用工作台：差评公示', () => {
  test('应用工作台入口 → 多部门登记 → 实时评查多选责任人与导图 → 应用开关 → 差评公示', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '会登记差评，只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const content = `测试差评 ${Date.now() % 1_000_000}：水吧出餐慢且前厅指引不清`;

    // 从 WCP 应用工作台进入差评公示
    await page.goto('/admin/apps');
    await expect(page.getByTestId('apps-card-csReviews')).toContainText('差评公示');
    await page.getByTestId('apps-open-csReviews').click();
    await expect(page).toHaveURL(/\/admin\/cs-reviews/);

    // 登记差评：勾选多个部门联动 + 展开部门可看其余员工 + 导入图片并验证角标删除 / 删除图片模式 / 清空全部
    await page.getByTestId('cs-add').click();
    await page.getByTestId('cs-new-dept-front').click();
    await page.getByTestId('cs-new-dept-kitchen').click();
    await page.getByTestId('cs-new-expand-front').click();
    await expect(page.getByTestId('cs-new-members-front')).toBeVisible();
    await expect(page.getByTestId('cs-new-head')).toContainText(/抄送|提醒|没有负责人/);
    await page.locator('#cs-new-content').fill(content);

    const newImages = page.getByTestId('cs-new-images');
    await page.getByTestId('cs-new-images-input').setInputFiles([
      { name: 'bad-1.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'bad-2.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'bad-3.png', mimeType: 'image/png', buffer: TINY_PNG },
    ]);
    await expect(newImages.locator('img')).toHaveCount(3);
    // 常态右上角删除钮必须真正可见可点，不能被相对定位 + overflow-hidden 裁掉
    await expectCornerRemoveClickable(page.getByTestId('cs-new-images-remove-0'));
    await page.getByTestId('cs-new-images-remove-0').click();
    await expect(newImages.locator('img')).toHaveCount(2);
    // 进入删除图片模式：单张点图删除 + 清空全部自动退出删除模式
    await page.getByTestId('cs-new-images-delete-mode').click();
    await expect(newImages).toHaveAttribute('data-delete-mode', 'true');
    await page.getByTestId('cs-new-images-delete-item-0').click();
    await expect(newImages.locator('img')).toHaveCount(1);
    await page.getByTestId('cs-new-images-clear-all').click();
    await expect(newImages.locator('img')).toHaveCount(0);
    await expect(newImages).toHaveAttribute('data-delete-mode', 'false');
    // 重新导入 1 张正确图片再提交
    await page.getByTestId('cs-new-images-input').setInputFiles({
      name: 'bad-final.png',
      mimeType: 'image/png',
      buffer: TINY_PNG,
    });
    await expect(newImages.locator('img')).toHaveCount(1);
    await page.getByTestId('cs-submit').click();

    // 保存后跳到实时评查的这一条
    await expect(page).toHaveURL(/\/admin\/cs-reviews\/review\?review=\d+/);
    const panel = page.getByTestId('cs-review-panel');
    await expect(panel).toContainText(content);
    await expect(panel).toContainText('前厅部');
    await expect(panel).toContainText('出品部');
    await expect(panel.locator('img[alt^="差评图片 "]')).toHaveCount(1);

    // 未闭环允许修改差评信息，且状态下拉支持从待部门回复一步直接选择已闭环（3A + 4A）
    await expect(page.getByTestId('cs-edit-open')).toBeVisible();
    await page.getByTestId('cs-edit-open').click();
    await expect(page.locator('#cs-edit-content')).toHaveValue(content);
    await expect(page.getByTestId('cs-edit-dept-front')).toBeChecked();
    await expect(page.getByTestId('cs-edit-dept-kitchen')).toBeChecked();
    // 原图已占一个名额，只发剩余三张。不能先上传四张再丢掉最后一张。
    let uploads = 0;
    await page.route('**/api/oa/attachments', (route) => {
      if (route.request().method() === 'POST') uploads++;
      return route.continue();
    });
    await page.getByTestId('cs-edit-images-input').setInputFiles(Array.from({ length: 4 }, (_, i) => ({ name: `extra-${i}.png`, mimeType: 'image/png', buffer: TINY_PNG })));
    await expect(page.getByTestId('cs-edit-form')).toContainText('多的 1 张没加');
    await page.getByTestId('cs-edit-submit').click();
    await expect(panel.locator('img[alt^="差评图片 "]')).toHaveCount(4);
    expect(uploads).toBe(3);
    await page.unroute('**/api/oa/attachments');
    const options = await page.locator('#cs-status-next option').allTextContents();
    expect(options).toEqual(['待部门回复（不改）', '已核实', '整改中', '已闭环']);

    // 多选责任人（勾选前两位在职员工）+ 填写「对客回复」+ 导入对客回复图片并验证删除图片模式与预览删除
    await page.getByTestId('cs-owner-open').click();
    await page.getByTestId('cs-owner-dept-全部').click();
    const ownerBoxes = page.locator('[data-testid^="cs-owner-opt-"]');
    await ownerBoxes.nth(0).check();
    await ownerBoxes.nth(1).check();
    await page.getByTestId('cs-owner-done').click();
    await expect(page.getByTestId('cs-owner').getByRole('button', { name: /^去掉 / })).toHaveCount(2);

    await page.locator('#cs-note').fill('已致电客人致歉并附现场改善照片');
    const reviewImages = page.getByTestId('cs-review-images');
    await page.getByTestId('cs-review-images-input').setInputFiles([
      { name: 'review-wrong.png', mimeType: 'image/png', buffer: TINY_PNG },
      { name: 'review-proof.png', mimeType: 'image/png', buffer: TINY_PNG },
    ]);
    await expect(reviewImages.locator('img')).toHaveCount(2);
    await expectCornerRemoveClickable(page.getByTestId('cs-review-images-remove-0'));
    await page.getByTestId('cs-review-images-delete-mode').click();
    await expect(reviewImages).toHaveAttribute('data-delete-mode', 'true');
    await page.getByTestId('cs-review-images-delete-item-0').click();
    await expect(reviewImages.locator('img')).toHaveCount(1);
    await page.getByTestId('cs-review-images-delete-done').click();
    await expect(reviewImages).toHaveAttribute('data-delete-mode', 'false');
    // 正常态点缩略图可查看大图，且预览弹窗里也可删除
    await page.getByTestId('cs-review-images-preview-0').click();
    await expect(page.getByTestId('cs-review-images-preview-remove')).toBeVisible();
    await page.getByTestId('cs-review-images-preview-close').click();
    await expect(reviewImages.locator('img')).toHaveCount(1);

    // 点击「保存并抄送负责人闭环」一步直达已闭环，且闭环后仍可继续查看与修改最后一步对客回复
    await page.getByTestId('cs-review-submit').click();
    await expect(panel.getByText('已闭环').first()).toBeVisible();
    await expect(page.getByTestId('cs-closed-editable-banner')).toBeVisible();
    await expect(panel.locator('img[alt^="对客回复图片 "]')).toHaveCount(1);
    await expect(page.getByTestId('cs-timeline')).toContainText('已致电客人致歉并附现场改善照片');
    await expect(page.getByTestId('cs-activity')).toContainText(content.slice(0, 12));

    // 闭环后再次修改对客回复
    await page.locator('#cs-note').fill('已再次回访确认客人满意并完成归档');
    await page.getByTestId('cs-review-submit').click();
    await expect(page.getByTestId('cs-timeline')).toContainText('已再次回访确认客人满意并完成归档');

    // 公示栏：改进关注榜、日期快捷与表格筛选
    await page.getByRole('link', { name: '公示栏' }).click();
    await expect(page.getByTestId('cs-podium-1')).toBeVisible();
    await page.getByRole('radiogroup', { name: '日期范围' }).getByRole('radio', { name: '全部' }).click();
    await page.getByTestId('cs-filter-clear').click();
    await expect(page.getByTestId('cs-filter-clear')).toHaveCount(0);
    await page.locator('#cs-q').fill(content.slice(0, 12));
    const row = page.getByTestId('cs-table').locator('tr', { hasText: content });
    await expect(row).toBeVisible();
    await expect(row).toContainText('已闭环');

    // 设置页签：验证应用开关切换并恢复开启
    await page.getByTestId('subnav-settings').click();
    await expect(page.getByTestId('cs-settings-state')).toHaveText('已开启');
    await page.getByTestId('cs-settings-toggle').click();
    await expect(page.getByTestId('cs-settings-state')).toHaveText('已关闭');
    await expect(page.getByTestId('cs-closed-banner')).toBeVisible();
    await page.getByTestId('cs-settings-toggle').click();
    await expect(page.getByTestId('cs-settings-state')).toHaveText('已开启');

    // 旧地址 /crm/cs-reviews 自动重定向至 /admin/cs-reviews
    await page.goto('/crm/cs-reviews');
    await expect(page).toHaveURL(/\/admin\/cs-reviews/);

    // 全店差评公示页（/crm/cs-board）：可看关注榜、实时动态与差评
    await page.goto('/crm/cs-board');
    const podium = page.getByTestId('cs-podium');
    await expect(podium.getByTestId('cs-podium-1')).toBeVisible();
    await podium.getByRole('radiogroup', { name: '关注榜的时间范围' }).getByRole('radio', { name: '近 7 天' }).click();
    await expect(podium.getByRole('heading', { name: '近 7 天差评量 TOP 3' })).toBeVisible();
    await expect(page.getByTestId('cs-podium-updated')).toContainText('每分钟自动更新');
    await expect(page.getByTestId('cs-activity')).toContainText(content.slice(0, 12));
    const all = page.getByRole('radio', { name: '全店' });
    if (await all.isVisible()) await all.click();
    await page.locator('#cs-q').fill(content.slice(0, 12));
    await expect(page.getByTestId('cs-table').locator('tr', { hasText: content })).toBeVisible();
  });
});
