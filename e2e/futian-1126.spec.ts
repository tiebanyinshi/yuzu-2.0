// 福田店整改（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）浏览器验收：
//   批次 2：后台房态中心规则（撤房时限改了看板跟着变）。
// 8.3.23 起旧版房态删了（店主 2026-12-03 QM9、QM10）：在旧版房态上做的那几条（FT-01 至 FT-19 的页面部分）随之删掉——
//   新版房态的输编号即选、括单、换技师、撤房、补单、留宿、大厅开单、加项目、零售与点餐、右键改房态在 frontline-rooms.spec.ts；
//   时限、房费、同类型换房、业绩归属、括单、补单、留宿确认单、康美部只看房态、分区与大厅开单、虫洞的服务端规则在 tests/futian-1126.test.ts。
// 点单页的 CY-01 同组汇总、CY-02 已点菜品、CY-03 侧边栏能滚是在旧版点单上测的，8.3.24 随旧版删了（店主 2026-12-03 QM10；
//   同组汇总的接口见 tests/futian-1126.test.ts，新版点单的下单按钮在屏幕里见 frontline-order.spec.ts 的三台目标设备）。
// 只在独立演示库跑，可以重复跑。账号：店主 linlan，密码 yuzu2026。
import { expect, test, type Page } from '@playwright/test';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录', exact: true }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
}

async function getJson<T>(page: Page, url: string): Promise<T> {
  const res = await page.request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}

test.describe('福田店整改 2026-11-26', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会写数据的流程只在门店电脑尺寸执行一次');
  test.setTimeout(180_000);

  test('批次 2：后台规则——撤房时限改了，房态中心看板跟着变', async ({ page }) => {
    await login(page, 'linlan');

    // 后台「房态中心规则」：默认 15 分钟；改成 20 保存，房态中心看板跟着变；再改回 15
    await page.goto('/admin/spaces/room-categories');
    const rulesCard = page.getByTestId('room-center-rules');
    await expect(rulesCard).toBeVisible();
    await expect(rulesCard.getByTestId('rc-rule-revokeMinutes')).toHaveValue('15');
    await rulesCard.getByTestId('rc-rule-revokeMinutes').fill('20');
    await rulesCard.getByTestId('rc-rules-save').click();
    await expect(page.getByText('房态中心规则已保存')).toBeVisible();
    expect((await getJson<RoomCenterBoard>(page, '/api/room-center')).limits.revokeMinutes).toBe(20);
    await rulesCard.getByTestId('rc-rule-revokeMinutes').fill('15');
    await rulesCard.getByTestId('rc-rules-save').click();
    await expect.poll(async () => (await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).revokeMinutes).toBe(15);
  });
});
