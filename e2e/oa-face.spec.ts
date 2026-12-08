// OA-07 浏览器验收：员工「办公 → 人脸录入」拍 3 张提交 → 后台「考勤设置 → 人脸审核」通过 → 员工在要人脸的考勤组打卡（先自拍）
// → 后台打卡记录看得到人脸结果（docs/OA.md 第 10 节）。
// 依赖演示数据（仅独立演示库），账号：店主 linlan，密码 yuzu2026。每次新开一个店员账号与一个要人脸、不要 GPS 的考勤组；收尾停用考勤组。
// 应用没带 INTEGRATIONS_MOCK=true 时人脸比对服务是「没配置」，打卡照常、记「人脸待人工核对」；带了是模拟，记「人脸通过」。
// 人脸 2.0（8.3.85）：录入前先看同意书、自己勾选同意；动态录入用浏览器的假摄像头（画面里不是真脸；没配 FACE_DATA_KEY 时服务端不判，交人事看）；
// 打卡页点「改拍一张自拍」走自拍（假摄像头画面在配了密钥时会认不出人）。
// 批量（店主 2026-12-08）：三位新员工用接口交录入，后台勾两位「通过选中的」、一位「退回选中的」写原因，员工那边看得到退回原因。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { FACE_CONSENT_VERSION } from '../src/shared/oa-face';
import { passPortal } from './portal';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await page.waitForURL((u) => !u.pathname.startsWith('/login'));
}

// 假摄像头：Chromium 自带的测试画面，自动允许用摄像头
test.use({
  launchOptions: {
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
    ...(process.env.PW_CHROMIUM_PATH ? { executablePath: process.env.PW_CHROMIUM_PATH } : {}),
  },
});

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const file = (name: string) => ({ name, mimeType: 'image/png', buffer: PNG });

test.describe('OA-07 人脸录入与审核', () => {
  test('动态录入 → 后台通过 → 要人脸的组先自拍再打卡 → 打卡记录有人脸结果', async ({ page, browser }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    const me = (await (await page.request.get('/api/auth/me')).json()) as { store: { id: number } };
    const username = `fc${stamp}`;
    const name = `人脸员${stamp}`;
    const hired = await page.request.post('/api/staff', { data: { username, displayName: name, position: 'front.staff', password: 'yuzu2026' } });
    expect(hired.status(), await hired.text()).toBe(201);
    const empId = ((await hired.json()) as { id: number }).id;
    const g = await page.request.post('/api/oa/attendance/groups', {
      data: { clientKey: randomUUID(), storeId: me.store.id, name: `人脸${stamp}`, gpsRequired: false, faceRequired: true, memberIds: [empId] },
    });
    expect(g.status(), await g.text()).toBe(201);
    const group = ((await g.json()) as { groups: { id: number; name: string; version: number }[] }).groups.find((x) => x.name === `人脸${stamp}`)!;

    // 员工：人脸录入
    const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
    const emp = await ctx.newPage();
    expect((await emp.request.post('/api/auth/login', { data: { username, password: 'yuzu2026' } })).status()).toBe(200);
    expect((await emp.request.post('/api/auth/change-password', { data: { currentPassword: 'yuzu2026', newPassword: `Face-${stamp}-2026` } })).status()).toBe(200);
    await emp.goto('/oa/face');
    await expect(emp.getByTestId('face-status')).toContainText('还没录');
    await expect(emp.getByTestId('face-consent')).toContainText('人脸信息处理说明');
    await expect(emp.getByTestId('face-consent-agree')).toBeDisabled();
    await emp.getByText('我已看过上面的说明').click();
    await emp.getByTestId('face-consent-agree').click();
    await expect(emp.getByTestId('face-consent-revoke')).toBeVisible();
    await expect(emp.getByTestId('face-submit')).toBeDisabled();
    await emp.getByTestId('face-enroll-start').click();
    await expect(emp.getByTestId('face-capture-prompt')).toContainText('正对镜头');
    await expect(emp.getByTestId('face-enroll-result')).toBeVisible({ timeout: 30_000 });
    await expect(emp.getByTestId('face-submit')).toBeEnabled();
    await emp.getByTestId('face-submit').click();
    await expect(emp.getByTestId('face-status')).toContainText('待审核');

    // 打卡页：还没通过，不能打
    await emp.goto('/oa/punch');
    await expect(emp.getByTestId('punch-face-missing')).toContainText('还在等审核');
    await expect(emp.getByTestId('punch-button')).toBeDisabled();

    // 后台：人脸审核 → 通过
    await page.goto('/admin/attendance/faces');
    await page.getByTestId(`face-approve-${empId}`).click();
    await expect(page.getByTestId(`face-row-${empId}`)).toHaveCount(0);

    // 员工：自拍一张再打卡
    await emp.reload();
    await expect(emp.getByTestId('punch-face')).toBeVisible();
    await expect(emp.getByTestId('punch-button')).toBeDisabled();
    await emp.getByTestId('punch-face-selfie-mode').click();
    await emp.getByTestId('punch-selfie-input').setInputFiles(file('selfie.png'));
    await emp.getByTestId('punch-button').click();
    await expect(emp.getByTestId('punch-last')).toContainText('刚才');
    await ctx.close();

    // 后台：打卡记录里有人脸结果（没配置比对服务时待人工核对，模拟时通过）
    await page.goto('/admin/attendance/punches');
    const grid = page.getByTestId('att-punches-grid');
    await expect(grid).toContainText(name);
    await expect(grid).toContainText(/人脸(通过|待人工核对)/);

    const off = await page.request.put(`/api/oa/attendance/groups/${group.id}`, { data: { name: `人脸${stamp}`, gpsRequired: false, faceRequired: true, active: false, version: group.version } });
    expect(off.status(), await off.text()).toBe(200);
  });

  test('批量：勾选两份「通过选中的」、一份「退回选中的」写原因，员工看到退回原因', async ({ page, browser }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01]).toString('base64');
    const emps: { id: number; ctx: Awaited<ReturnType<typeof browser.newContext>> }[] = [];
    for (const n of [1, 2, 3]) {
      const username = `fb${stamp}${n}`;
      const hired = await page.request.post('/api/staff', { data: { username, displayName: `批量${stamp}${n}`, position: 'front.staff', password: 'yuzu2026' } });
      expect(hired.status(), await hired.text()).toBe(201);
      const ctx = await browser.newContext({ baseURL: test.info().project.use.baseURL });
      const req = ctx.request;
      expect((await req.post('/api/auth/login', { data: { username, password: 'yuzu2026' } })).status()).toBe(200);
      expect((await req.post('/api/auth/change-password', { data: { currentPassword: 'yuzu2026', newPassword: `Face-${stamp}-2026` } })).status()).toBe(200);
      const photoIds: number[] = [];
      for (const fileName of ['正面.jpg', '左.jpg', '右.jpg']) {
        const up = await req.post('/api/oa/attachments', { data: { clientKey: randomUUID(), fileName, mime: 'image/jpeg', data: JPEG } });
        expect(up.status(), await up.text()).toBe(201);
        photoIds.push(((await up.json()) as { id: number }).id);
      }
      const en = await req.post('/api/oa/face/enroll', { data: { clientKey: randomUUID(), photoIds, consentVersion: FACE_CONSENT_VERSION } });
      expect(en.status(), await en.text()).toBe(200);
      emps.push({ id: ((await hired.json()) as { id: number }).id, ctx });
    }
    const [e1, e2, e3] = emps as [(typeof emps)[0], (typeof emps)[0], (typeof emps)[0]];

    await page.goto('/admin/attendance/faces');
    await expect(page.getByTestId('face-batch-bar')).toBeVisible();
    // 通过选中的两份（有「要先看照片」的，在确认框里勾上「看过照片」）
    await page.getByTestId(`face-select-${e1.id}`).check();
    await page.getByTestId(`face-select-${e2.id}`).check();
    await page.getByTestId('face-batch-approve').click();
    const include = page.getByTestId('face-batch-include-flagged');
    if (await include.isVisible()) await include.click();
    await expect(page.getByTestId('face-batch-confirm')).toHaveText(/通过 2 份/);
    await page.getByTestId('face-batch-confirm').click();
    await expect(page.getByTestId(`face-row-${e1.id}`)).toHaveCount(0);
    await expect(page.getByTestId(`face-row-${e2.id}`)).toHaveCount(0);

    // 退回选中的一份：选快捷原因
    await page.getByTestId(`face-select-${e3.id}`).check();
    await page.getByTestId('face-batch-reject').click();
    await page.getByRole('dialog').getByRole('button', { name: '不是本人' }).click();
    await page.getByTestId('face-batch-note-confirm').click();
    await expect(page.getByTestId(`face-row-${e3.id}`)).toHaveCount(0);

    for (const e of [e1, e2]) expect(((await (await e.ctx.request.get('/api/oa/face/me')).json()) as { status: string }).status).toBe('approved');
    const mine = (await (await e3.ctx.request.get('/api/oa/face/me')).json()) as { status: string; latest: { reviewNote: string } };
    expect(mine).toMatchObject({ status: 'rejected', latest: { reviewNote: '不是本人' } });
    const emp = await e3.ctx.newPage();
    await emp.goto('/oa/face');
    await expect(emp.getByTestId('face-status')).toContainText('被退回');
    await expect(emp.getByText('不是本人')).toBeVisible();
    for (const e of emps) await e.ctx.close();
  });
});
