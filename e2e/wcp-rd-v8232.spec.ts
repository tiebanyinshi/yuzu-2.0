// WCP 需求文档（店主 2026-11-29，RD-01–RD-06，docs/V8232_WCP.md）的浏览器验收：
//   RD-01 冲正二次确认：取消不变、确认才冲、双击只弹一个框；
//   RD-02 分摊表冻格：横向滚到最右编号与冲正列仍看得见，已冲正的行按钮禁用带原因；
//   RD-05 打卡围栏：拒绝定位 / 范围外置灰、走进范围自动变深色；
//   RD-06 移动端排版（375 宽）：顶部无搜索框、日历只显班次名、班次信息、无横向滚动。
// 依赖演示数据（seed-demo：店主 linlan，密码 yuzu2026）。会登记数据（名字带时间），只在门店电脑这一个项目跑一次，手机尺寸在用例里自己设。
import { randomUUID } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { passPortal } from './portal';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
}

async function json<T>(page: Page, method: 'get' | 'post' | 'put', url: string, data?: unknown): Promise<T> {
  const res = await page.request[method](url, data === undefined ? undefined : { data });
  expect(res.ok(), `${method.toUpperCase()} ${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记数据，只在门店电脑尺寸跑一次（手机尺寸在用例里自己设）');

type Run = { id: number; kind: string; reversesRunId: number | null; amountCents: number; lines: { departmentName: string; cents: number }[] };

/** 建一条两个部门的分摊规则，执行一次分摊，返回这次分摊 */
async function allocRun(page: Page, stamp: string, amountCents: number): Promise<Run> {
  const meta = await json<{ departments: { id: number; name: string }[] }>(page, 'get', '/api/gf/meta');
  expect(meta.departments.length).toBeGreaterThanOrEqual(2);
  const rules = await json<{ id: number; name: string }[]>(page, 'post', '/api/gf/alloc-rules', {
    name: `冲正验收${stamp}`,
    splits: [
      { departmentId: meta.departments[0]!.id, bp: 6000 },
      { departmentId: meta.departments[1]!.id, bp: 4000 },
    ],
  });
  const rule = rules.find((r) => r.name === `冲正验收${stamp}`)!;
  return json<Run>(page, 'post', '/api/gf/alloc-runs', { clientKey: randomUUID(), ruleId: rule.id, amountCents });
}

const runsOf = (page: Page) => json<Run[]>(page, 'get', '/api/gf/alloc-runs');

test.describe('RD-01 冲正二次确认', () => {
  test('单击只弹框不冲；取消不变；双击只弹一个框；确认后生成冲正记录', async ({ page }) => {
    await login(page, 'linlan');
    const stamp = Date.now().toString(36).slice(-5);
    const run = await allocRun(page, stamp, 123_456);
    await page.goto('/oa/gov?box=hr');
    const btn = page.getByTestId(`gf-alloc-reverse-${run.id}`);
    await expect(btn).toBeVisible();

    // 单击：弹框，框里的编号与金额与列表行一致，数据没变
    await btn.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toContainText('冲正后该笔分摊将被撤销并生成冲正记录，是否确认？');
    await expect(dialog).toContainText('此操作影响付款与分摊数据，请仔细核对编号');
    await expect(page.getByTestId('gf-alloc-reverse-no')).toHaveText(`#${run.id}`);
    await expect(page.getByTestId('gf-alloc-reverse-amount')).toContainText('1,234.56');
    await expect(page.getByTestId('gf-alloc-reverse-depts')).toContainText(`${run.lines[0]!.departmentName} ¥${(run.lines[0]!.cents / 100).toFixed(2)}`);
    // 「取消」默认聚焦
    await expect(page.getByTestId('gf-alloc-reverse-cancel')).toBeFocused();
    expect((await runsOf(page)).some((r) => r.reversesRunId === run.id)).toBe(false);

    // 取消：框关掉、数据不变、没有残留的加载
    await page.getByTestId('gf-alloc-reverse-cancel').click();
    await expect(dialog).toHaveCount(0);
    expect((await runsOf(page)).some((r) => r.reversesRunId === run.id)).toBe(false);
    await expect(btn).toBeEnabled();

    // Esc 也等于取消
    await btn.click();
    await expect(dialog).toHaveCount(1);
    await page.waitForTimeout(600);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);

    // 双击：只弹一个框，且框没被第二下关掉
    await btn.dblclick();
    await expect(dialog).toHaveCount(1);
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(1);

    // 确认（连点两下）：只冲一笔
    const confirm = page.getByTestId('gf-alloc-reverse-confirm');
    await confirm.click({ clickCount: 2 });
    await expect(dialog).toHaveCount(0);
    await expect.poll(async () => (await runsOf(page)).filter((r) => r.reversesRunId === run.id).length).toBe(1);
    await expect(page.getByTestId('gf-alloc')).toContainText(`（冲正 #${run.id}）`);
  });
});
