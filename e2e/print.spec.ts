// R1.3 打印：80mm 结账单与交班表。依赖 seed-frontdesk-demo + seed-billing-demo（仅独立演示库），预期见 src/server/demo/billing-expected.json。
// 打印页直接打开（不带 ?auto=1，不调出打印）核对内容；切到打印样式后工具栏隐藏、纸宽 72mm 不溢出；交班页、日结页的入口在新窗口打开打印页。
import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { clickNav } from './nav';
import { loginToMain as login } from './portal';

/** 交班表的金额以固定预期为准（资金轨改了交班口径时随演示数据一起更新） */
const expectedShift = (
  JSON.parse(readFileSync(new URL('../src/server/demo/billing-expected.json', import.meta.url), 'utf8')) as {
    shift: { openingCash: number; expectedCash: number; countedCash: number; diff: number };
  }
).shift;
const yuan = (cents: number) => `¥${(cents / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

interface Summary {
  id: number;
  checkoutNo: string;
  status: 'completed' | 'voided';
  tagCodes: string[];
}

const dayBefore = (date: string) => new Date(Date.parse(`${date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * 演示单据所在的营业日：演示数据按执行时刻生成，结账单在灌数据前 30 分钟以内，营业日切换（06:00）后半小时内执行时部分或全部落在前一个营业日。
 * 按演示手牌 A8066 认：今天可能已有其他用例（如完整收银）新建的结账单
 */
async function checkouts(page: Page) {
  const me = (await (await page.request.get('/api/auth/me')).json()) as { today: string; storeName: string };
  for (const date of [me.today, dayBefore(me.today)]) {
    // 店员只能看本营业日的结账记录（R1.2）：前一个营业日对店员是 403，跳过
    const res = await page.request.get(`/api/frontdesk/checkouts?date=${date}`);
    if (!res.ok()) continue;
    const list = (await res.json()) as Summary[];
    if (list.some((c) => c.tagCodes.includes('A8066'))) return { me, date, list };
  }
  throw new Error('找不到结账演示数据（seed-billing-demo）');
}

/** 按手牌找演示单据（② 会员储值 + 团购 + 微信是 A8066，⑤ 反结账是 A8071）：同一营业日里可能还有其他用例新建的结账单 */
function demoCheckout(list: Summary[], tag: string, status: Summary['status']) {
  const found = list.find((c) => c.status === status && c.tagCodes.includes(tag));
  expect(found, `演示单据 ${tag}（${status}）`).toBeTruthy();
  return found!;
}

/**
 * 演示单据可能分在两个营业日：⑤ 的原单在灌数据前 30 分钟结账、25 分钟前反结账，② A8066 在 15 分钟前结账，
 * 营业日切换后半小时内灌的数据，⑤ 落在前一个营业日、② 落在当天（main 定时测试报告，2026-11-03 06:12 起的复测）。
 * 每张单据各自在今天与前一个营业日里找
 */
async function demoCheckoutAnyDay(page: Page, today: string, tag: string, status: Summary['status']) {
  for (const date of [today, dayBefore(today)]) {
    const res = await page.request.get(`/api/frontdesk/checkouts?date=${date}`);
    if (!res.ok()) continue;
    const found = ((await res.json()) as Summary[]).find((c) => c.status === status && c.tagCodes.includes(tag));
    if (found) return found;
  }
  return demoCheckout([], tag, status);
}

/** 打印样式下：工具栏隐藏，纸宽 72mm（272px），内容不横向溢出 */
async function expectPrintLayout(page: Page) {
  await page.emulateMedia({ media: 'print' });
  await expect(page.getByTestId('print-now')).toBeHidden();
  const box = await page.getByTestId('print-paper').evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
  expect(Math.abs(box.width - 272)).toBeLessThanOrEqual(1);
  expect(box.scroll).toBeLessThanOrEqual(box.width);
  await page.emulateMedia({ media: 'screen' });
}

test.describe('打印', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '打印在门店电脑尺寸执行一次');

  test('结账单：明细、各收款方式、储值扣前扣后余额、签字栏；反结账的单标明作废', async ({ page }) => {
    await login(page, 'linlan');
    const { me, list } = await checkouts(page);
    const wallet = demoCheckout(list, 'A8066', 'completed');

    await page.goto(`/print/checkout/${wallet.id}`);
    const slip = page.getByTestId('print-checkout');
    await expect(slip).toBeVisible();
    await expect(slip).toContainText(me.storeName);
    await expect(slip).toContainText(wallet.checkoutNo);
    await expect(slip).toContainText('门票 · 全日自助餐（24 小时档）');
    await expect(slip).toContainText('应收合计¥2,396.00');
    await expect(page.getByTestId('print-payment-wallet')).toContainText('扣前 本金 ¥2,000.00 / 赠金 ¥300.00');
    await expect(page.getByTestId('print-payment-wallet')).toContainText('扣后 本金 ¥800.00 / 赠金 ¥300.00');
    await expect(page.getByTestId('print-payment-coupon')).toContainText('券码尾号 0001');
    await expect(slip).toContainText('客人签字');
    // 演示库不是正式服：小票上醒目标出
    await expect(page.getByTestId('print-instance')).toBeVisible();
    await expectPrintLayout(page);

    const voided = await demoCheckoutAnyDay(page, me.today, 'A8071', 'voided');
    await page.goto(`/print/checkout/${voided.id}`);
    await expect(page.getByTestId('print-voided')).toContainText('已反结账（本单作废）');
    await expect(page.getByTestId('print-voided')).toContainText('收款方式记错');
    await expect(page.getByTestId('print-checkout')).toContainText('门票 · 不含餐（12 小时档）');
  });

  test('交班表：备用金、各收款方式、应有与实点现金、短款、交接签字', async ({ page }) => {
    await login(page, 'linlan');
    const { date } = await checkouts(page);
    // 演示里陈茵的班次在灌数据前 5 小时开班：06:00–11:00 之间灌数据时，班次落在结账单的前一个营业日
    let closed: { id: number; shiftNo: string } | undefined;
    for (const d of [date, dayBefore(date)]) {
      const shifts = (await (await page.request.get(`/api/shifts?date=${d}`)).json()) as { id: number; shiftNo: string; status: string; staffName: string }[];
      closed = shifts.find((s) => s.status === 'closed' && s.staffName === '陈茵');
      if (closed) break;
    }
    expect(closed, '演示交班（陈茵，seed-billing-demo）').toBeTruthy();
    const shift = closed!;
    await page.goto(`/print/shift/${shift.id}`);
    const slip = page.getByTestId('print-shift');
    await expect(slip).toContainText(shift.shiftNo);
    await expect(slip).toContainText(`备用金${yuan(expectedShift.openingCash)}`);
    await expect(slip).toContainText(`= 应有现金${yuan(expectedShift.expectedCash)}`);
    await expect(slip).toContainText(`实点现金${yuan(expectedShift.countedCash)}`);
    await expect(page.getByTestId('print-shift-diff')).toContainText(`短款${yuan(-expectedShift.diff)}`);
    await expect(slip).toContainText('交班人签字');
    await expect(slip).toContainText('接班人签字');
    await expectPrintLayout(page);
  });

  test('日结单（A4）：营业口径分列应收、优惠、净营业额、实收，核对一致，签字栏；打印样式下不横向溢出', async ({ page }) => {
    await login(page, 'linlan');
    const found = await checkouts(page);
    // 异常栏要列出「反结账」：演示的反结账（⑤ A8071，灌数据前 25 分钟）可能落在 A8066 的前一个营业日（见 demoCheckoutAnyDay），
    // 按实际有反结账的那个营业日打开日结单（其余核对每个营业日都成立）
    let date = found.date;
    for (const d of [found.date, dayBefore(found.date)]) {
      const s = (await (await page.request.get(`/api/settlements/${d}`)).json()) as { business?: { voids: { count: number } } };
      if ((s.business?.voids.count ?? 0) > 0) {
        date = d;
        break;
      }
    }
    await page.goto(`/print/settlement/${date}`);
    const sheet = page.getByTestId('print-settlement');
    await expect(sheet).toContainText('日结单');
    await expect(sheet).toContainText(`营业日 ${date}`);
    const business = page.getByTestId('print-settlement-business');
    // v0.7.20 起净营业额还减券抵扣与退款，实收减去退款；v0.7.25 起还减会员折扣
    for (const label of ['应收（结账 − 反结账）', '优惠 / 免单（当场授权，不是收款）', '净营业额（应收 − 优惠 − 券抵扣 − 会员折扣 − 退款）', '实收（现金、扫码、银行卡、其他，减去退款）']) {
      await expect(business).toContainText(label);
    }
    await expect(page.getByTestId('print-settlement-received')).toContainText('合计');
    await expect(page.getByTestId('print-settlement-checks')).toContainText('项核对全部一致');
    await expect(page.getByTestId('print-settlement-anomalies')).toContainText('反结账');
    for (const label of ['日结人', '值班经理', '店主']) await expect(sheet).toContainText(`${label}：`);
    await expect(page.getByTestId('print-instance')).toBeVisible();
    await page.emulateMedia({ media: 'print' });
    await expect(page.getByTestId('print-now')).toBeHidden();
    const box = await page.getByTestId('print-paper').evaluate((el) => ({ width: el.clientWidth, scroll: el.scrollWidth }));
    expect(box.scroll).toBeLessThanOrEqual(box.width);
    await page.emulateMedia({ media: 'screen' });

    // CX71：日结页「敏感操作汇总」带 ?sensitive= 的直接展开那一类的完整清单，点一下收起；下面按经办人分一节
    await page.goto(`/crm/settlement/${date}?sensitive=checkout_void`);
    const voids = page.getByTestId('sensitive-items-checkout_void');
    await expect(voids).toContainText('反结账');
    await expect(page.getByTestId('sensitive-staff')).toContainText('笔');
    await page.getByTestId('sensitive-group-checkout_void').getByRole('button').click();
    await expect(voids).toBeHidden();

    // 入口：日结页的「打印」在新窗口打开 A4 日结单
    await page.goto('/crm/settlement');
    const [popup] = await Promise.all([page.waitForEvent('popup'), page.getByTestId('settlement-print').click()]);
    expect(popup.url()).toMatch(/\/print\/settlement\/\d{4}-\d{2}-\d{2}\?auto=1$/);
    await popup.close().catch(() => {});
  });

  // 旧版收银台结账记录里的「打印」8.3.23 随旧版收银台删了（店主 2026-12-03 QM9）
  test('入口：交班页的「打印」在新窗口打开打印页', async ({ page }) => {
    await login(page, 'chenyin');
    const found = await checkouts(page).catch(() => null);
    test.skip(!found || found.date !== found.me.today, '演示单据落在前一个营业日，交班页只列今天的');

    await clickNav(page, '交班');
    // 交班页只列本营业日的班次与仍未交班的班次：陈茵的演示班次落在前一个营业日时，用列表里的第一个班次。
    // 营业日切换后不久灌的数据，这个营业日可能还没有班次（列表为空）：没有可打印的交班表，只核对上面结账记录的入口（测试会话复测 v0.7.3）
    const shiftList = page.getByTestId('shift-list');
    await expect(shiftList.or(page.getByText('今天还没有班次'))).toBeVisible();
    if (!(await shiftList.isVisible())) return;
    const rows = shiftList.locator('li');
    await expect(rows.first()).toBeVisible();
    const row = (await rows.filter({ hasText: '陈茵' }).count()) ? rows.filter({ hasText: '陈茵' }).first() : rows.first();
    await row.getByRole('button').first().click();
    const [shiftPopup] = await Promise.all([page.waitForEvent('popup'), row.getByTestId('shift-print').click()]);
    expect(shiftPopup.url()).toMatch(/\/print\/shift\/\d+\?auto=1$/);
    await shiftPopup.close().catch(() => {});
  });
});

// 在浏览器中模拟 HTTPS 源和 Epson USB，所有页面和数据都从本机合成库读取。
test('安卓小票：主动绑定、刷新重连、中文出单、缺纸与拔线后改用系统打印', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '在 Chromium 里切换模拟设备');
  await login(page, 'linlan');
  const { list } = await checkouts(page);
  const order = demoCheckout(list, 'A8066', 'completed');
  const site = 'https://receipt.test';
  await page.route(site + '/**', async (route) => {
    const url = new URL(route.request().url());
    if (route.request().method() !== 'GET') return route.fulfill({ status: 204 });
    const response = await page.request.get(url.pathname + url.search);
    await route.fulfill({ response });
  });
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'userAgentData', { get: () => ({ platform: localStorage.platform || 'Android' }) });
    window.print = () => {
      localStorage.system = 'printed';
    };
    const printer = {
      vendorId: 0x04b8,
      productId: 0x0e28,
      serialNumber: 'TEST001',
      productName: 'EPSON TM-T82III',
      configuration: null,
      configurations: [
        {
          configurationValue: 2,
          interfaces: [
            {
              interfaceNumber: 1,
              alternates: [
                {
                  interfaceClass: 7,
                  alternateSetting: 0,
                  endpoints: [
                    { direction: 'out', type: 'bulk', endpointNumber: 3 },
                    { direction: 'in', type: 'bulk', endpointNumber: 4, packetSize: 64 },
                  ],
                },
              ],
            },
          ],
        },
      ],
      async open() {
        localStorage.steps = 'open';
      },
      async selectConfiguration(n: number) {
        localStorage.steps += ' config' + n;
      },
      async claimInterface(n: number) {
        localStorage.steps += ' claim' + n;
      },
      async close() {
        localStorage.steps += ' close';
      },
      async transferIn() {
        return { status: 'ok', data: new DataView(Uint8Array.of(localStorage.paper === 'empty' ? 0x72 : 0x12).buffer) };
      },
      async transferOut(n: number, data: Uint8Array) {
        if (data[0] !== 16) {
          localStorage.out = String(n);
          localStorage.bytes = JSON.stringify([...JSON.parse(localStorage.bytes || '[]'), ...data]);
        }
        return { status: 'ok', bytesWritten: data.length };
      },
    };
    Object.defineProperty(navigator, 'usb', {
      value: {
        async requestDevice(options: { filters: { vendorId: number }[] }) {
          if (options.filters[0]?.vendorId !== printer.vendorId || !navigator.userActivation.isActive) throw new Error();
          localStorage.requests = String(Number(localStorage.requests || 0) + 1);
          return printer;
        },
        async getDevices() {
          return localStorage.unplugged ? [{ ...printer, serialNumber: 'OTHER' }] : [printer];
        },
      },
    });
  });
  const setup = site + '/print/setup';
  const checkout = site + '/print/checkout/' + order.id;
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(checkout);
  await expect(page.getByTestId('print-now')).toHaveText('打印');
  await page.goto(setup);
  const connect = page.getByRole('button', { name: '连接 USB 打印机' });
  await connect.click();
  await expect(page.getByRole('button', { name: '测试打印', exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText(/EPSON TM-T82III/)).toBeVisible();
  await page.goto(checkout + '?auto=1');
  await expect(page.getByTestId('usb-print-status')).toContainText('已发送');
  const sent = await page.evaluate(() => ({ ...localStorage }));
  expect(sent.steps).toBe('open config2 claim1 close');
  expect(sent.out).toBe('3');
  expect(sent.system).toBeUndefined();
  const bytes = Buffer.from(JSON.parse(sent.bytes!));
  expect(bytes.subarray(0, 4)).toEqual(Buffer.from([27, 64, 28, 38]));
  expect(new TextDecoder('gb18030').decode(bytes)).toContain('应收合计');
  expect(bytes.includes(order.checkoutNo)).toBe(true);
  expect(bytes.subarray(-4)).toEqual(Buffer.from([29, 86, 66, 3]));
  await page.evaluate(() => {
    localStorage.paper = 'empty';
    localStorage.removeItem('bytes');
  });
  await page.getByTestId('print-now').click();
  await expect(page.getByRole('alert')).toContainText('缺纸');
  await page.evaluate(() => {
    localStorage.unplugged = '1';
  });
  await page.getByTestId('print-now').click();
  await expect(page.getByRole('alert')).toContainText('已断开');
  await page.getByRole('button', { name: '改用系统打印' }).click();
  expect(await page.evaluate(() => [localStorage.system, localStorage.requests, localStorage.getItem('bytes')])).toEqual(['printed', '1', null]);
  await page.goto(setup);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole('button', { name: '解除绑定' }).click();
  await expect(connect).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
  await page.evaluate(() => {
    localStorage.platform = 'iOS';
  });
  await page.reload();
  await expect(page.getByTestId('local-print-setup')).toBeVisible();
  await expect(connect).toHaveCount(0);
});
