// 福田店整改（2026-11-26《福田店餐饮与房态中心整改需求文档》，docs/FUTIAN_1126.md）浏览器验收：
//   批次 2：后台房态中心规则（撤房时限改了看板跟着变）；第 3 批 3b 的「新房费计价」开关（打开记下时刻、关掉清空）。
// 8.3.23 起旧版房态删了（店主 2026-12-03 QM9、QM10）：在旧版房态上做的那几条（FT-01 至 FT-19 的页面部分）随之删掉——
//   新版房态的输编号即选、括单、换技师、撤房、补单、留宿、大厅开单、加项目、零售与点餐、右键改房态在 frontline-rooms.spec.ts；
//   时限、房费、同类型换房、业绩归属、括单、补单、留宿确认单、康美部只看房态、分区与大厅开单、虫洞的服务端规则在 tests/futian-1126.test.ts。
// 点单页的 CY-01 同组汇总、CY-02 已点菜品、CY-03 侧边栏能滚是在旧版点单上测的，8.3.24 随旧版删了（店主 2026-12-03 QM10；
//   同组汇总的接口见 tests/futian-1126.test.ts，新版点单的下单按钮在屏幕里见 frontline-order.spec.ts 的三台目标设备）。
// 只在独立演示库跑，可以重复跑。账号：店主 linlan，密码 yuzu2026。
import { expect, test } from '@playwright/test';
import { getJson } from './api';
import type { RoomCenterBoard } from '../src/shared/room-center';
import type { RoomCenterRules } from '../src/shared/room-center-rules';
import { loginToMain as login } from './portal';

test.describe('福田店整改 2026-11-26', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会写数据的流程只在门店电脑尺寸执行一次');
  test.setTimeout(180_000);

  test('批次 2：后台规则——撤房时限改了，房态中心看板跟着变', async ({ page }) => {
    await login(page, 'linlan');

    // 后台「房间 → 规则 → 开房与计费」（店主 2026-12-15 FJ1 从「空间台账 → 房态规则」搬来）：默认 15 分钟；改成 20 保存，房态中心看板跟着变；再改回 15
    await page.goto('/admin/rooms/rules');
    const rulesCard = page.getByTestId('room-center-rules');
    await expect(rulesCard).toBeVisible();
    // 店主 2026-12-15（FJ20）：「归休闲娱乐的业态」清单去掉了，板块只看房型上设的
    await expect(page.getByTestId('room-center-arrange-rules')).toBeVisible();
    await expect(page.getByTestId('rc-rule-leisure')).toHaveCount(0);
    await expect(rulesCard.getByTestId('rc-rule-revokeMinutes')).toHaveValue('15');
    await rulesCard.getByTestId('rc-rule-revokeMinutes').fill('20');
    await rulesCard.getByTestId('rc-rules-save').click();
    await expect(page.getByText('开房与计费规则已保存')).toBeVisible();
    expect((await getJson<RoomCenterBoard>(page, '/api/room-center')).limits.revokeMinutes).toBe(20);
    await rulesCard.getByTestId('rc-rule-revokeMinutes').fill('15');
    await rulesCard.getByTestId('rc-rules-save').click();
    await expect.poll(async () => (await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).revokeMinutes).toBe(15);

    // 第 3 批 3b（FJ47）：「新房费计价」开关默认关；打开保存，服务端记下打开的时刻、卡片写出来；关掉留着那个时刻（做完关回去，不影响别的用例）
    const newFee = rulesCard.getByTestId('rc-rule-new-fee');
    const box = newFee.getByRole('checkbox', { name: /新房费计价/ });
    await expect(box).not.toBeChecked();
    // 打开以前存着的时段（重跑时有上一次的），关掉以后在它后面多一段（#692）
    const periodsBefore = (await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).newRoomFee.periods;
    let onSince: string | null = null;
    try {
      await newFee.getByText('新房费计价：', { exact: false }).click();
      await expect(box).toBeChecked();
      await rulesCard.getByTestId('rc-rules-save').click();
      await expect.poll(async () => (await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).newRoomFee.enabled).toBe(true);
      await expect(newFee).toContainText('打开。在这之前开的房照原来的规矩结算');
      onSince = (await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).newRoomFee.since;
      expect(onSince).not.toBeNull();
    } finally {
      const now = await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules');
      if (now.newRoomFee.enabled) {
        const off = await page.request.put('/api/admin/room-center-rules', { data: { ...now, newRoomFee: { enabled: false } } });
        expect(off.ok(), await off.text()).toBe(true);
      }
    }
    await page.reload();
    await expect(page.getByTestId('rc-rule-new-fee').getByRole('checkbox', { name: /新房费计价/ })).not.toBeChecked();
    // 关掉时记下打开着的那一段：开着时开的房关掉以后照新规矩收完（#692）
    expect((await getJson<RoomCenterRules>(page, '/api/admin/room-center-rules')).newRoomFee).toEqual({
      enabled: false,
      since: onSince,
      periods: [...periodsBefore, { from: onSince, to: expect.any(String) }],
    });
  });
});
