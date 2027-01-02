// 记录查询的入口（店主 2026-12-13，docs/CRM_ROOM_FLOW.md 第 48 节）浏览器验收，可重复跑：
//   ①②④ 只看不改，门店电脑与平板都跑；③ 要一间自己的房间（空间台账里没有专用的 Q387 就导入，留着下次沿用），只在门店电脑跑。
//   不靠别的用例留下的房间：CI 分通道跑，这一组的演示库里康美养生可能一间房都没有。
//   ① 房态页页头常驻「记录查询」：点开是盖在房态页上的窗口（全店查：四种记录、营业日起止、房号、手牌、操作人、导出），地址不变；
//      窗口里敲的字进窗口的框、不进房态页底部的输入框；Esc 关掉还在房态页；
//   ② 没选中房间时输 cx：同一个全店查询的窗口（以前是跳到 /crm/room-records）；
//   ③ 选中一间房点「房态记录」：不跳页，窗口只看这一间——标题旁「只看 <房间>」，请求带 kind=all 与这间的空间编号；
//      页签 全部 / 排房 / 下单 / 提醒 / 清扫，今天 / 近 7 天 / 近 31 天；「查全部房间的记录」换到全店查询；关掉以后选中的还是那间房；
//      选中房间时输 cx 也是只看这一间；
//   ④ /crm/room-records 这一页的地址照旧能打开（标题改叫「记录查询」）。
// 依赖演示数据（seed-demo、seed-frontdesk-demo：店主 linlan，密码 yuzu2026；仅独立演示库）。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import type { SpaceLedger } from '../src/shared/spaces';
import { expectFits, settleAnimations } from './fits';
import { loginToMain as login } from './portal';

const DESK_URL = '/crm/room-center';
/** 这条用例专用的技师房（三层；别的用例用 Q371–Q373、Q381–Q384、Q396） */
const ROOM = 'Q387';
/** 人手敲字的间隔（毫秒）：比读卡器慢，房态页不当成刷卡 */
const HAND_DELAY = 90;

/** 在房态页底部的输入框里敲命令 */
async function command(page: Page, text: string) {
  await page.getByTestId('room-input').focus();
  await page.keyboard.type(text, { delay: HAND_DELAY });
  await page.keyboard.press('Enter');
}

const stillOnDesk = (page: Page) => expect(page).toHaveURL(new RegExp(`${DESK_URL}(\\?|$)`));

/** 专用的技师房：空间台账里没有就导入，返回空间编号 */
async function ensureRoom(page: Page): Promise<number> {
  const ledger = async () => {
    const res = await page.request.get('/api/admin/spaces');
    expect(res.ok(), `空间台账 → ${res.status()}`).toBe(true);
    return (await res.json()) as SpaceLedger;
  };
  let spaces = (await ledger()).spaces;
  if (!spaces.some((s) => s.code === ROOM)) {
    const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L3,Q,${ROOM},SPA,1,E2E 记录查询,,E2E 记录查询,E2E`].join('\r\n');
    const res = await page.request.post('/api/admin/spaces/imports', {
      data: { kind: 'spaces', fileName: 'e2e-room-records.csv', csv, encoding: 'UTF-8', clientKey: randomUUID() },
    });
    expect(res.ok(), `导入 ${ROOM} → ${res.status()} ${await res.text()}`).toBe(true);
    spaces = (await ledger()).spaces;
  }
  return spaces.find((s) => s.code === ROOM)!.id;
}

async function closed(page: Page) {
  await page.keyboard.press('Escape');
  await expect(page.locator('[role="dialog"]')).toHaveCount(0);
  await expect(page.getByTestId('room-desk')).toBeVisible();
  await stillOnDesk(page);
}

test.describe('前端线 · 房态 · 记录查询的入口（店主 2026-12-13）', () => {
  test('页头「记录查询」与没选房间输 cx 开全店查询的窗口，不跳页，Esc 关掉还在房态页；原地址照旧能打开（只读）', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto(DESK_URL);
    await expect(page.getByTestId('room-desk')).toBeVisible();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByTestId('rr-dialog-title');

    // ① 页头的入口：不用先选房间
    await page.getByTestId('room-records-open').click();
    await expect(title).toHaveText('记录查询');
    await expect(dialog.getByTestId('room-records')).toBeVisible();
    for (const id of ['rr-from', 'rr-to', 'rr-room', 'rr-tag', 'rr-operator', 'rr-search', 'rr-export']) await expect(dialog.getByTestId(id), id).toBeVisible();
    await expect(dialog.locator('[data-testid^="rr-table"]')).toBeVisible();
    // 店主 2026-12-14：平时不写「一次最多 31 天」，几个框齐平；选超了「到」旁边才写红字、先不让查
    await expect(dialog.getByTestId('rr-range-problem')).toHaveCount(0);
    // 等窗口打开的过场走完，再在同一帧里一次量三个框（以前一个一个量，过场中途会差 1 像素：#730 的 CI）
    await settleAnimations(page);
    const tops = await dialog.evaluate((el) => ['rr-from', 'rr-to', 'rr-room'].map((id) => Math.round(el.querySelector(`[data-testid="${id}"]`)!.getBoundingClientRect().top)));
    expect(new Set(tops).size, `三个框的上沿 ${tops.join(' / ')}`).toBe(1);
    const to = await dialog.getByTestId('rr-to').inputValue();
    const back = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
    await dialog.getByTestId('rr-from').fill(back(to, 40));
    await expect(dialog.getByTestId('rr-range-problem')).toHaveText('最多 31 天');
    await expect(dialog.getByTestId('rr-search')).toBeDisabled();
    await dialog.getByTestId('rr-from').fill(back(to, 30));
    await expect(dialog.getByTestId('rr-range-problem')).toHaveCount(0);
    await expect(dialog.getByTestId('rr-search')).toBeEnabled();
    await dialog.getByTestId('rr-from').fill(to);
    await expect(dialog.getByTestId('rr-only-room')).toHaveCount(0);
    await stillOnDesk(page);
    // 窗口开着时敲的字进窗口的框，不进房态页底部的输入框
    await dialog.getByTestId('rr-room').click();
    await page.keyboard.type('zzq', { delay: HAND_DELAY });
    await expect(dialog.getByTestId('rr-room')).toHaveValue('zzq');
    await expect(page.getByTestId('room-input')).toHaveValue('');
    await page.keyboard.press('Enter');
    await expect(dialog.getByTestId('rr-table-empty')).toBeVisible();
    await expectFits(page);
    await closed(page);

    // ② 没选中房间输 cx：全店查询的窗口（< 1024px 右栏为收起抽屉，只核对未选中房间）
    if ((page.viewportSize()?.width ?? 1440) >= 1024) await expect(page.getByTestId('room-idle')).toBeVisible();
    else await expect(page.getByTestId('room-detail')).toHaveCount(0);
    await command(page, 'cx');
    await expect(title).toHaveText('记录查询');
    await expect(dialog.getByTestId('room-records')).toBeVisible();
    await closed(page);

    // ④ 原来的地址照旧能打开
    await page.goto('/crm/room-records');
    await expect(page.getByRole('heading', { name: '记录查询' })).toBeVisible();
    await expect(page.getByTestId('room-records')).toBeVisible();
    await expectFits(page);
  });

  test('选中房间点「房态记录」只看这一间；换到全店；关掉以后选中的还是那间；选中时输 cx 也只看这一间', async ({ page }, testInfo) => {
    test.skip(testInfo.project.name !== '门店电脑', '要导入一间专用的房间（改数据），只在门店电脑尺寸跑一次');
    await login(page, 'linlan');
    const spaceId = await ensureRoom(page);
    const code = ROOM;
    await page.goto(DESK_URL);
    await expect(page.getByTestId('room-desk')).toBeVisible();
    const dialog = page.getByRole('dialog');
    const title = dialog.getByTestId('rr-dialog-title');

    // ③ 选中这间，点「房态记录」
    const ofThisRoom = (url: string) => url.includes('/api/room-center/records/list') && url.includes('kind=all') && new URL(url).searchParams.get('space') === String(spaceId);
    await page.getByTestId(`room-${code}`).click();
    await expect(page.getByTestId('room-detail').locator('h2')).toContainText(code);
    const asked = page.waitForRequest((q) => ofThisRoom(q.url()));
    await page
      .getByTestId('room-acts')
      .getByRole('button', { name: /房态记录/ })
      .click();
    await asked;
    await expect(title).toContainText('房态记录');
    await expect(dialog.getByTestId('rr-only-room')).toContainText(`只看 ${code}`);
    await expect(dialog.getByTestId('room-records-one')).toBeVisible();
    await expect(dialog.getByTestId('room-records')).toHaveCount(0);
    for (const k of ['all', 'arrange', 'order', 'remind', 'clean']) await expect(dialog.getByTestId(`rr-kind-${k}`), k).toBeVisible();
    await expect(dialog.getByTestId('rr-days-1')).toHaveAttribute('aria-pressed', 'true');
    // 2027-01-02 起默认按轮次分段展示，也支持切换到平铺表格视图
    await expect(dialog.locator('[data-testid="rr-cycles"], [data-testid="rr-empty"]')).toBeVisible();
    await dialog.getByTestId('rr-view-toggle').click();
    await expect(dialog.locator('[data-testid^="rr-table"]')).toBeVisible();
    await dialog.getByTestId('rr-view-toggle').click();
    // 近 7 天：再按这一间查一次
    const week = page.waitForRequest((q) => ofThisRoom(q.url()));
    await dialog.getByTestId('rr-days-7').click();
    await week;
    await expect(dialog.getByTestId('rr-days-7')).toHaveAttribute('aria-pressed', 'true');
    await expect(dialog.getByTestId('rr-days-1')).toHaveAttribute('aria-pressed', 'false');
    await expect(dialog.getByTestId('rr-days-31')).toBeVisible();
    await stillOnDesk(page);
    await expectFits(page);
    // 「查全部房间的记录」：换到全店查询
    await dialog.getByTestId('rr-all-rooms').click();
    await expect(title).toHaveText('记录查询');
    await expect(dialog.getByTestId('room-records')).toBeVisible();
    await expect(dialog.getByTestId('rr-only-room')).toHaveCount(0);
    await closed(page);
    // 关掉以后选中的还是那间房；输 cx 也是只看这一间，点「只看 …」换到全店
    await expect(page.getByTestId('room-detail').locator('h2')).toContainText(code);
    await command(page, 'cx');
    await expect(dialog.getByTestId('rr-only-room')).toContainText(`只看 ${code}`);
    await dialog.getByTestId('rr-only-room').click();
    await expect(title).toHaveText('记录查询');
    await closed(page);
  });
});
