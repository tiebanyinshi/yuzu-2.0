// 座位屏照片墙与刷手牌下单（技师板块第 6 批，店主 2026-12-16，docs/TECH_1216.md 第 5 节；JF14–JF17、JF21、JF23–JF25）：
// 终端号在 1920 × 1080 的触屏上登录，选「座位屏 · …排」里的床位绑定 → 自动进照片墙（固定浅色）→ 点照片 → 选这位做项目 → 选项目 →
// 刷手牌（键盘式读卡器：很快打进一串芯片号带回车）→ 确认 → 完成；钟房顶上出「座位屏新单」，2 分钟内能撤销（写原因）。
// 另有一条后台「预览座位屏」（#733）：店员看照片墙、选到项目为止。
// 用例自己建一张休息大厅床位、一位带照片的技师（上牌）、一个只在这张床位做的项目、一位在店客人（手牌绑合成芯片号），都带随机后缀，重跑不受影响。
import { randomInt, randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import type { TerminalBindOptions } from '../src/shared/room-terminal';
import type { SpaceLedger } from '../src/shared/spaces';
import { swipe } from './card-reader';
import { passPortal } from './portal';

const PASSWORD = 'seat-screen-e2e-2026';
/** 1 × 1 的 PNG（合成照片） */
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function request<T>(ctx: APIRequestContext, method: 'get' | 'post' | 'put', path: string, data?: unknown): Promise<T> {
  const response = await ctx[method](path, data === undefined ? undefined : { data });
  expect(response.ok(), `${method} ${path} → ${response.status()} ${response.ok() ? '' : await response.text()}`).toBe(true);
  return response.json();
}

async function login(page: Page, username: string, password: string) {
  await page.goto('/login');
  await page.locator('#username').fill(username);
  await page.locator('#password').fill(password);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

test('座位屏：绑床位、照片墙选技师、选项目、刷手牌下单；钟房 2 分钟内撤销', async ({ page, browser, baseURL }, info) => {
  test.skip(info.project.name !== '门店电脑', '有写入的流程只跑一次，座位屏另开 1920 × 1080 的触屏浏览器');
  test.setTimeout(120_000);
  const owner = page.request;
  const suffix = String(randomInt(100, 1000));
  // 床位编码带「E」再跟五位随机数：演示库里本来有 Q3xx 这一段，三位随机数会撞上已有编码（导入就说没有要新建的）
  const bed = `QE${randomInt(10000, 100000)}`;
  const uid = `E2E5EA7${suffix}`;
  await login(page, 'linlan', 'yuzu2026');
  await passPortal(page);

  // 休息大厅的床位
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L2,Q,${bed},休息大厅,1,E2E 座位屏 ${bed},,E2E 座位屏,E2E`].join('\r\n');
  await request(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: `e2e-seat-${bed}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
  const bedId = (await request<SpaceLedger>(owner, 'get', '/api/admin/spaces')).spaces.find((s) => s.code === bed)!.id;
  // 技师：带照片、上牌；项目只在这张床位做
  await request(owner, 'put', '/api/admin/technicians/rules', { enabled: true });
  const techNo = `S${suffix}`;
  const techs = await request<{ technicians: { id: number; techNo: string }[] }>(owner, 'post', '/api/admin/technicians', {
    techNo,
    name: `座位屏${suffix}`,
    gender: 'female',
    grade: 'professional',
    customerVisible: true,
  });
  const techId = techs.technicians.find((t) => t.techNo === techNo)!.id;
  await request(owner, 'put', `/api/admin/technicians/${techId}/photo`, { mime: 'image/png', data: PNG, version: 0 });
  await request(owner, 'post', `/api/clockroom/technicians/${techId}/state`, { action: 'sign_in' });
  const itemName = `E2E 座位足疗 ${suffix}`;
  await request(owner, 'post', '/api/items', { name: itemName, category: '足疗', durationMinutes: 60, technicianRequired: true, price: 15800, roomSpaceIds: [bedId] });
  // 在店客人：女宾空牌从八分之一处挑，绑合成芯片号
  const board = await request<{ tags: { id: number; code: string; zone: string; kind: string; active: boolean; locked: boolean; serviceStatus: string; visit: unknown }[] }>(
    owner,
    'get',
    '/api/frontdesk/board',
  );
  const free = board.tags.filter((t) => t.zone === 'female' && t.kind === 'normal' && t.active && !t.locked && t.serviceStatus === 'normal' && !t.visit).sort((a, b) => a.code.localeCompare(b.code));
  const tag = free[Math.floor(free.length / 8)]!;
  await request(owner, 'put', `/api/frontdesk/tags/${tag.id}/card`, { cardUid: uid });
  await request(owner, 'post', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: 'female', guestLabel: 'E2E 座位屏' }] });
  // 终端号
  const username = `e2est${randomUUID().slice(0, 6)}`;
  const { temporaryPassword } = await request<{ temporaryPassword: string }>(owner, 'post', '/api/staff', { username, displayName: `E2E 座位屏 ${username}`, role: 'room_terminal', duties: [] });

  const context = await browser.newContext({ baseURL, viewport: { width: 1920, height: 1080 }, hasTouch: true, locale: 'zh-CN', colorScheme: 'dark' });
  const seat = await context.newPage();
  try {
    await login(seat, username, temporaryPassword);
    await seat.locator('#cur').fill(temporaryPassword);
    await seat.locator('#new').fill(PASSWORD);
    await seat.locator('#confirm').fill(PASSWORD);
    await seat.getByRole('button', { name: '保存新密码' }).click();
    await expect(seat).toHaveURL(/\/room-terminal$/, { timeout: 30_000 });
    // 床位在「座位屏 · Q… 排」那一组
    const options = await request<TerminalBindOptions>(seat.request, 'get', '/api/room-terminal/rooms');
    const type = options.types.find((t) => t.rooms.some((r) => r.code === bed))!;
    expect(type.label).toMatch(/^座位屏/);
    await seat.getByTestId(`rt-bind-type-${type.key}`).click();
    await seat.getByTestId(`rt-bind-room-${bed}`).click();
    await seat.getByTestId('rt-bind-confirm').click();

    // 绑上以后进照片墙：对客固定浅色（这台浏览器偏好深色也一样）
    await expect(seat).toHaveURL(/\/seat-screen$/, { timeout: 30_000 });
    await expect(seat.locator('html')).toHaveAttribute('data-theme', 'light');
    await expect(seat.getByTestId('seat-bed')).toContainText(bed);
    await seat.getByRole('radio', { name: '全部技师' }).click();
    const card = seat.getByTestId(`seat-card-${techNo}`);
    await expect(card).toContainText('空闲');
    await card.click();
    await seat.getByTestId('seat-choose').click();
    await seat.getByTestId('seat-items').getByText(itemName).click();
    await expect(seat.getByTestId('seat-swipe')).toBeVisible();
    // 键盘式读卡器：一串很快打进来、带回车
    await swipe(seat, uid);
    await expect(seat.getByTestId('seat-confirm')).toContainText(tag.code.slice(-2));
    await expect(seat.getByTestId('seat-confirm')).toContainText('¥158.00');
    await seat.screenshot({ path: info.outputPath('seat-confirm.png') });
    await seat.getByTestId('seat-submit').click();
    await expect(seat.getByTestId('seat-done')).toContainText('下好了');
    await seat.getByRole('button', { name: '回照片墙' }).click();
    // 回到首页（人气榜；演示库里这位新技师还没有人气，可能不在榜上）
    await expect(seat.getByTestId('seat-detail')).toHaveCount(0);
    await expect(seat.getByTestId('seat-boards')).toBeVisible();
    await seat.screenshot({ path: info.outputPath('seat-wall.png') });

    // 钟房：顶上「座位屏新单」，写原因撤销
    await page.goto('/crm/clockroom');
    const alerts = page.getByTestId('seat-order-alerts');
    const row = alerts.locator('li', { hasText: tag.code });
    await expect(row).toContainText(itemName);
    await row.getByRole('button', { name: '撤销' }).click();
    await page.getByRole('button', { name: '客人改主意了' }).click();
    await page.getByTestId('seat-order-cancel').click();
    await expect(alerts.locator('li', { hasText: tag.code })).toHaveCount(0);
  } finally {
    await context.close();
  }
});

// 后台「对客屏 → 预览座位屏」（#733）：店员登录就能看客人看到的照片墙（固定浅色），只读到选项目为止：没有呼叫按钮、不进刷手牌。
test('后台预览座位屏：店员看照片墙、选到项目为止，不能下单', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '要建技师与项目，只跑一次');
  test.setTimeout(90_000);
  const owner = page.request;
  const suffix = String(randomInt(100, 1000));
  await login(page, 'linlan', 'yuzu2026');
  await passPortal(page);
  // 至少有一张休息大厅床位（预览的项目按店里排在最前的那张算）
  const bed = `PE${randomInt(10000, 100000)}`;
  const csv = ['楼层,区域字母,编码,业态,容量(人),建议显示名,面积,编码图原始标注,备注', `L2,P,${bed},休息大厅,1,E2E 预览床位 ${bed},,E2E 预览,E2E`].join('\r\n');
  await request(owner, 'post', '/api/admin/spaces/imports', { kind: 'spaces', fileName: `e2e-seat-preview-${bed}.csv`, csv, encoding: 'UTF-8', clientKey: randomUUID() });
  await request(owner, 'put', '/api/admin/technicians/rules', { enabled: true });
  const techNo = `V${suffix}`;
  const techs = await request<{ technicians: { id: number; techNo: string }[] }>(owner, 'post', '/api/admin/technicians', {
    techNo,
    name: `预览${suffix}`,
    gender: 'female',
    grade: 'professional',
    customerVisible: true,
  });
  const techId = techs.technicians.find((t) => t.techNo === techNo)!.id;
  await request(owner, 'put', `/api/admin/technicians/${techId}/photo`, { mime: 'image/png', data: PNG, version: 0 });
  await request(owner, 'post', `/api/clockroom/technicians/${techId}/state`, { action: 'sign_in' });
  const preview = await request<{ bed: { spaceId: number; label: string } }>(owner, 'get', '/api/seat-screen/preview');
  expect(preview.bed.spaceId).toBeGreaterThan(0);
  const itemName = `E2E 预览足疗 ${suffix}`;
  await request(owner, 'post', '/api/items', { name: itemName, category: '足疗', durationMinutes: 60, technicianRequired: true, price: 15800, roomSpaceIds: [preview.bed.spaceId] });

  await page.goto('/admin/screens');
  await page.getByTestId('ranking-seat-preview').click();
  await expect(page).toHaveURL(/\/seat-screen\/preview$/);
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.getByTestId('seat-preview')).toContainText(`项目按座位 ${preview.bed.label}`);
  await expect(page.getByTestId('seat-call')).toHaveCount(0);
  await page.getByRole('radio', { name: '全部技师' }).click();
  await page.getByTestId(`seat-card-${techNo}`).click();
  await page.getByTestId('seat-choose').click();
  await page.getByTestId('seat-items').getByText(itemName).click();
  await expect(page.getByRole('alert')).toContainText('预览到这里为止');
  await expect(page.getByTestId('seat-swipe')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('seat-preview.png') });
  // 回后台
  await page.keyboard.press('Escape');
  await page.getByTestId('seat-preview-back').click();
  await expect(page).toHaveURL(/\/admin\/screens$/);
});
