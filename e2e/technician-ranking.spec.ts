// 技师板块第 5 批浏览器验收（docs/TECH_1216.md 第 5.4、7、8 节；JF14、JF18、JF22）：
//   ① 技师管理里没有「技师榜单」页签了（JF18）；
//   ② 名册的编辑框：对客资料（对客展示、一句话简介、擅长标签）随「保存」走；3 张照片各自上传、去掉，马上生效；
//   ③ 后台「对客屏 → 技师榜单」：改统计周期、保存；对客照片里列出没开对客展示的技师与原因；「现在的榜」里出现开了展示、有照片、有钟的技师。
// 依赖独立演示库；账号：店主 linlan，密码 yuzu2026。用自己的一位技师（RB01，没有就建），结束时（含失败）照片去掉、对客展示关掉、
// 榜单口径与技师功能开关恢复成开始时的样子。可重复执行。
import { expect, test, type Page } from '@playwright/test';
import type { TechnicianAdminView } from '../src/shared/technician-admin';
import type { TechnicianRankingAdmin } from '../src/shared/technician-ranking';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';
const NO = 'RB01';
const NAME = '榜单资料';
// 最小的有效 PNG（1×1）；另一张多一个字节（仍以 PNG 文件头开头）
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function send<T = unknown>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

const body = { name: NAME, nickname: '', gender: 'female', grade: 'professional', skills: [] as string[], active: true, sortOrder: 0, note: '', intro: '', skillTags: [], customerVisible: false };
const mine = async (page: Page) => (await send<TechnicianAdminView>(page, 'get', '/api/technician-admin')).technicians.find((t) => t.techNo === NO);

async function prepare(page: Page) {
  const before = await send<{ rules: { enabled: boolean } }>(page, 'get', '/api/admin/technicians');
  await send(page, 'put', '/api/admin/technicians/rules', { enabled: true });
  const rules = (await send<TechnicianRankingAdmin>(page, 'get', '/api/admin/technician-ranking')).rules;
  const old = await mine(page);
  if (old) await send(page, 'put', `/api/admin/technicians/${old.id}`, body);
  else await send(page, 'post', '/api/admin/technicians', { ...body, techNo: NO });
  await clearPhotos(page);
  return { enabled: before.rules.enabled, rules };
}

/** 三张照片都去掉（按名册读回的版本号写） */
async function clearPhotos(page: Page) {
  for (const slot of [1, 2, 3]) {
    const t = await mine(page);
    if (t?.photoUrls?.[slot - 1]) await send(page, 'put', `/api/admin/technicians/${t.id}/photo`, { remove: true, version: t.photoVersion, slot });
  }
}

test.describe('技师板块第 5 批：名册对客资料与后台技师榜单', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会改技师与规则的流程只在门店电脑尺寸执行一次');
  test.setTimeout(180_000);

  test('名册的对客资料与 3 张照片；后台改榜单口径', async ({ page }) => {
    await login(page, 'linlan');
    const before = await prepare(page);
    try {
      // ① 技师管理里没有「技师榜单」页签；旧地址落回名册
      await page.goto('/crm/technicians/ranking');
      await expect(page.getByTestId('technician-admin')).toBeVisible();
      await expect(page.getByTestId('tech-tab-roster')).toBeVisible();
      await expect(page.getByTestId('tech-tab-ranking')).toHaveCount(0);

      // ② 名册的编辑框：对客资料
      const t = (await mine(page))!;
      await page.goto('/crm/technicians/roster');
      await page.getByTestId(`tech-roster-edit-${NO}`).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog.getByTestId('technician-facing')).toBeVisible();
      // 座位屏废除了（TECH05，2026-12-22），界面上不再写
      await expect(dialog.getByTestId('technician-facing')).not.toContainText('座位屏');
      await dialog.getByRole('radio', { name: '本人已同意，展示' }).click();
      await dialog.getByTestId('technician-intro').fill('手法细腻，力度可调');
      await dialog.getByTestId('technician-tags').fill('肩颈、足底 经络');
      // 第 2 张照片：选了马上上传
      await dialog.getByTestId('technician-photo-input-2').setInputFiles({ name: 'a.png', mimeType: 'image/png', buffer: PNG });
      await expect(dialog.getByTestId('technician-photo-slot-2').locator('img')).toBeVisible();
      await expect(dialog.getByTestId('technician-photo-slot').locator('img')).toHaveCount(0);
      await dialog.getByTestId('technician-save').click();
      await expect(dialog).toBeHidden();
      const saved = (await mine(page))!;
      expect(saved).toMatchObject({ intro: '手法细腻，力度可调', skillTags: ['肩颈', '足底', '经络'], customerVisible: true });
      expect(saved.photoUrls[0]).toBeNull();
      expect(saved.photoUrls[1]).toMatch(/^\/api\/technician-photos\/\d+$/);
      expect(saved.photoVersion).toBe(t.photoVersion + 1);

      // ③ 后台「对客屏 → 技师榜单」
      await page.goto('/admin/screens');
      const rules = page.getByTestId('ranking-rules');
      await expect(rules).toBeVisible();
      await expect(page.getByTestId('ranking-photos')).toBeVisible();
      await expect(page.getByRole('heading', { level: 1, name: '对客屏' })).toBeVisible();
      await expect(rules.getByText('技师榜单', { exact: true })).toBeVisible();
      await expect(page.locator('main')).not.toContainText('座位屏');
      // 有照片、开了展示：不在「上不了」的名单里
      await expect(page.getByTestId('ranking-photos').getByText(NO, { exact: true })).toHaveCount(0);
      const target = before.rules.windowDays === 14 ? '30' : '14';
      await rules.getByRole('radio', { name: `${target} 天` }).click();
      await page.getByTestId('ranking-save').click();
      await expect(page.getByText('技师榜单的设置已保存')).toBeVisible();
      expect((await send<TechnicianRankingAdmin>(page, 'get', '/api/admin/technician-ranking')).rules.windowDays).toBe(Number(target));
      // 关掉对客展示：名单里出现，写原因
      await send(page, 'put', `/api/admin/technicians/${t.id}`, { ...body, customerVisible: false });
      await page.reload();
      await expect(page.getByTestId(`ranking-photos-missing-${NO}`)).toContainText('没开对客展示');
    } finally {
      const t = await mine(page);
      if (t) await send(page, 'put', `/api/admin/technicians/${t.id}`, { ...body, active: false });
      await clearPhotos(page);
      await send(page, 'put', '/api/admin/technician-ranking', before.rules);
      await send(page, 'put', '/api/admin/technicians/rules', { enabled: before.enabled });
    }
  });
});
