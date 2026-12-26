// 8.0.17 浏览器验收：ERP 采购流程图（docs/FLOW_V8017.md）。
//   · 用接口造出店主那张图上的两种情形：流程 A——需求通过、采购单已下、过了到货期还没到（到货验收标超期）；
//     流程 B——需求通过、发起了询价、只收到 1 家报价（停在询价比价）；
//   · 流程停在对的环节（接口）；「流程进度」页 2026-12-09 拿掉了，旧地址回到采购单；
//   · 需求单、采购单详情里嵌着同一条流程（紧凑的一排，点环节看那一环、能去那张单）；
//   · 部门主管确认：部门设主管 → 部门同事提的需求单等主管确认 → 主管确认后采购才能通过，流程图多一环「部门确认」。
// 流程图是只读的；这条用例登记的需求单、采购单、询价单留在库里（不影响别的用例）。
// 依赖四套演示数据（仅独立演示库）；账号：店主 linlan，密码 yuzu2026。只在门店电脑尺寸执行。
import { randomUUID } from 'node:crypto';
import { expect, test, type APIRequestContext, type Page } from '@playwright/test';
import { passPortal } from './portal';
import { logoutByApi } from './session';

const PASSWORD = 'yuzu2026';

async function login(page: Page, username: string) {
  await page.goto('/login');
  await page.fill('#username', username);
  await page.fill('#password', PASSWORD);
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

async function getJson<T>(request: APIRequestContext, url: string): Promise<T> {
  const res = await request.get(url);
  expect(res.ok(), `${url} → ${res.status()}`).toBe(true);
  return (await res.json()) as T;
}
async function post<T>(request: APIRequestContext, url: string, data: Record<string, unknown>): Promise<T> {
  const res = await request.post(url, { data });
  expect(res.ok(), `${url} → ${res.status()} ${await res.text()}`).toBe(true);
  return (await res.json()) as T;
}

/** 门店的今天往前 n 天（门店时区 Asia/Shanghai） */
function daysAgo(n: number): string {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date());
  const [y, m, d] = today.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d - n)).toISOString().slice(0, 10);
}

interface Req {
  id: number;
  docNo: string;
  /** 8.1.10 核库：选了物料、总仓有货的先进待核库（演示库的提需核库默认开着） */
  stockCheck?: string;
  lines: { id: number }[];
}

test.describe('8.0.17 ERP 采购流程图', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '会登记单据的流程只在门店电脑尺寸执行一次');

  test('流程：流程 A 到货超期、流程 B 询价缺报价（接口）；流程进度页的旧地址回到采购单；需求单、采购单、询价单详情里嵌着同一条流程', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const api = page.request;
    const rules = await getJson<{ quoteThresholdCents: number; minQuotes: number; arrivalOverdueDays: number }>(api, '/api/inventory/purchase-rules');
    let depts = await getJson<{ id: number; name: string }[]>(api, '/api/inventory/departments');
    if (depts.length === 0) {
      await api.post('/api/inventory/departments', { data: { name: '采购部' } });
      depts = await getJson<{ id: number; name: string }[]>(api, '/api/inventory/departments');
    }
    const dept = depts[0]!;
    const mat = (await getJson<{ id: number; code: string; name: string }[]>(api, '/api/inventory/materials?all=1')).find((m) => m.code === 'M016')!;
    const suppliers = await getJson<{ id: number; code: string; name: string }[]>(api, '/api/inventory/suppliers?all=1');
    const supplier = suppliers.find((s) => s.code === 'S004')!;
    const newRequest = async (qty: number) => {
      const r = (
        await post<{ request: Req }>(api, '/api/erp/requests', {
          clientKey: randomUUID(),
          departmentId: dept.id,
          lines: [{ materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: qty * 1000, unit: '箱', refPriceCents: 900 }],
        })
      ).request;
      // 8.1.10：在待核库的先核库（这里都转采购），再审核
      if (r.stockCheck === 'pending') {
        await post(api, `/api/erp/requests/${r.id}/stock-check`, { clientKey: randomUUID(), lines: r.lines.map((l) => ({ lineId: l.id, decision: 'purchase' })) });
      }
      await post(api, `/api/erp/requests/${r.id}/approve`, {});
      return r;
    };

    // 流程 A：1 箱 × ¥9（小于询价门槛），下单日写在「到货超期天数 + 3 天」以前 → 超期 3 天
    const reqA = await newRequest(1);
    let po = (
      await post<{ po: { id: number; docNo: string; status: string } }>(api, '/api/purchase-orders', {
        clientKey: randomUUID(),
        supplierId: supplier.id,
        orderDate: daysAgo(rules.arrivalOverdueDays + 3),
        action: 'submit',
        lines: [{ materialId: mat.id, purchaseQtyMilli: 1000, priceCents: 900, requestLineIds: [reqA.lines[0]!.id] }],
      })
    ).po;
    if (po.status === 'submitted') po = await post(api, `/api/purchase-orders/${po.id}/approve`, {});
    expect(po.status).toBe('approved');

    // 流程 B：发起询价，只登记 1 家报价
    const reqB = await newRequest(2);
    const ev = (
      await post<{ event: { id: number; docNo: string; lines: { id: number }[] } }>(api, '/api/purchase-sourcing', {
        clientKey: randomUUID(),
        title: `E2E 流程图 ${reqB.docNo}`,
        lines: [{ materialId: mat.id, purchaseQtyMilli: 2000, requestLineIds: [reqB.lines[0]!.id] }],
      })
    ).event;
    await post(api, `/api/purchase-sourcing/${ev.id}/quotes`, { clientKey: randomUUID(), supplierId: supplier.id, payTerms: '月结 30 天', prices: [{ lineId: ev.lines[0]!.id, priceCents: 900 }] });

    // ① 「流程进度」页 2026-12-09 拿掉（《ERP 供应链模块优化》需求 2）：旧地址回到采购单、没有那个页签；接口与单据里嵌的流程照旧
    await page.goto('/purchasing/flow');
    await expect(page).toHaveURL(/\/purchasing$/);
    await expect(page.getByTestId('purchasing-tabs')).toBeVisible();
    await expect(page.getByTestId('flow-link')).toHaveCount(0);
    type Flow = { variant: string; stage: string | null; nodes: { key: string; state: string; text: string; alert: string | null }[] };
    const flowA = await getJson<Flow>(api, `/api/purchase-flow/one?kind=po&id=${po.id}`);
    expect(flowA.variant).toBe('A');
    expect(flowA.stage).toBe('receive');
    const receiveA = flowA.nodes.find((n) => n.key === 'receive')!;
    expect(receiveA.state).toBe('current');
    expect(receiveA.text).toContain('供应商送货中');
    expect(receiveA.alert).toContain('超期 3 天');
    expect(flowA.nodes.find((n) => n.key === 'pay')?.state).toBe('pending');
    // 流程 B：九个环节，停在询价比价（报价不够家数）；规则只要 1 家时报价已齐、停在定标
    const stageB = rules.minQuotes > 1 ? 'sourcing' : 'award';
    const flowB = await getJson<Flow>(api, `/api/purchase-flow/one?kind=request&id=${reqB.id}`);
    expect(flowB.variant).toBe('B');
    expect(flowB.nodes).toHaveLength(9);
    expect(flowB.stage).toBe(stageB);

    // ② 需求单详情里嵌着同一条流程（紧凑的一排，默认选中正在等的那一环）
    await page.goto(`/erp/requests?request=${reqA.id}`);
    const sheet = page.getByTestId('request-sheet');
    const panel = sheet.getByTestId('purchase-flow');
    await expect(panel).toBeVisible();
    await expect(panel).toHaveAttribute('data-stage', 'receive');
    await expect(panel.getByTestId('flow-track')).toHaveAttribute('data-density', 'compact');
    // 环节之间的连线不压在圆点上：每个圆点右半边、连线那个高度上，最上面的是这个环节自己（2026-12-24：线从上一个圆点的正中画起，压住了里面的字）
    const struck = await panel
      .getByTestId('flow-track')
      .locator('ol > li')
      .evaluateAll((items) =>
        items.slice(0, -1).flatMap((li, i) => {
          li.scrollIntoView({ block: 'nearest', inline: 'center' });
          const node = li.querySelector('[data-testid^="flow-node-"]')!;
          const dot = node.querySelector('span > span')!.getBoundingClientRect();
          const line = items[i + 1]!.querySelector(':scope > span[aria-hidden]')!.getBoundingClientRect();
          const top = document.elementFromPoint(dot.left + dot.width * 0.75, line.top + line.height / 2);
          return node.contains(top) ? [] : [node.getAttribute('data-testid')];
        }),
      );
    expect(struck).toEqual([]);
    const picked = panel.getByTestId('flow-selected');
    await expect(picked).toHaveAttribute('data-node', 'receive');
    await expect(picked).toContainText('超期 3 天');
    // 点「采购下单」：下面换成这一环，能去采购单
    await panel.getByTestId('flow-node-order').click();
    await expect(picked).toHaveAttribute('data-node', 'order');
    await expect(picked).toContainText(`${po.docNo} 已下单`);
    await picked.getByTestId('flow-selected-open').click();
    await expect(page).toHaveURL(new RegExp(`/purchasing\\?po=${po.id}$`));
    // ③ 采购单详情里也是这一条；指向自己的环节不给「去看这张单」，别的给
    const poPanel = page.getByTestId('purchase-flow');
    await expect(poPanel).toBeVisible();
    await expect(poPanel.getByTestId('flow-selected')).toHaveAttribute('data-node', 'receive');
    await expect(poPanel.getByTestId('flow-selected-open')).toHaveCount(0);
    await poPanel.getByTestId('flow-node-request').click();
    await expect(poPanel.getByTestId('flow-selected')).toContainText('已提交');
    await expect(poPanel.getByTestId('flow-selected-open')).toBeVisible();
    // 「全部流程」的链接跟着流程进度页一起拿掉
    await expect(poPanel.getByTestId('flow-all-link')).toHaveCount(0);

    // ④ 询价单详情里也嵌着
    await page.goto(`/purchasing/sourcing/${ev.id}`);
    await expect(page.getByTestId('sourcing-detail').getByTestId('purchase-flow')).toHaveAttribute('data-stage', stageB);
  });

  test('部门主管确认：部门设了主管 → 部门同事提的需求单等主管确认 → 主管在需求单页看到「等你确认」→ 确认后采购才能通过；流程图多一环「部门确认」', async ({ page, playwright, baseURL }) => {
    test.setTimeout(120_000);
    await login(page, 'linlan');
    const api = page.request;
    // 这里走的是照旧审批的那条路：常规物资免审批（docs/DEPT_ASSETS.md 第 7 节）先关掉，新流程见 dept-request-hold.spec.ts
    expect((await api.put('/api/inventory/purchase-rules', { data: { approvalFreeDays: 0 } })).ok()).toBe(true);
    const tag = String(Date.now()).slice(-7);
    const rules = await getJson<{ deptConfirm: string }>(api, '/api/inventory/purchase-rules');
    type Dept = { id: number; name: string; active: boolean; sortOrder: number; head: { id: number } | null };
    // 专门建一个部门，不动别的用例用的部门
    const deptName = `流程${tag}`;
    await post(api, '/api/inventory/departments', { name: deptName });
    const dept = (await getJson<Dept[]>(api, '/api/inventory/departments')).find((d) => d.name === deptName)!;
    const mat = (await getJson<{ id: number; code: string; name: string }[]>(api, '/api/inventory/materials?all=1')).find((m) => m.code === 'M016')!;
    // 主管：采购经办 zhouyi（演示账号）；提单人：新建一个只有「部门申购」职责的账号（第一次登录先改密码）
    const heads = await getJson<{ id: number; name: string }[]>(api, '/api/inventory/department-head-options');
    const staffList = await getJson<{ id: number; username: string; displayName: string }[]>(api, '/api/staff');
    const zhouyi = staffList.find((x) => x.username === 'zhouyi')!;
    expect(heads.some((h) => h.id === zhouyi.id)).toBe(true);
    const requester = `rq${tag}`;
    const password = `Rq-${tag}-flow`;
    await post(api, '/api/staff', { username: requester, displayName: `申购${tag}`, role: 'backoffice', duties: ['request'], departmentId: dept.id, password });
    const asRequester = await playwright.request.newContext({ baseURL });
    try {
      // 规则临时改成「全部需求单」都要主管确认（别的用例把询价门槛改成多少都不影响这一条），结束时改回去
      await api.put('/api/inventory/purchase-rules', { data: { deptConfirm: 'all' } });

      // ① 信息管理 → 部门档案（2026-12-09 起；原「库存 → 档案 → 部门」）：给这个部门选主管
      await page.goto('/erp/info/departments');
      await expect(page.getByTestId('department-head-hint')).toBeVisible();
      await page.getByTestId(`department-head-${deptName}`).selectOption(String(zhouyi.id));
      await expect.poll(async () => (await getJson<Dept[]>(api, '/api/inventory/departments')).find((d) => d.id === dept.id)!.head?.id).toBe(zhouyi.id);

      // ② 部门同事提一张需求单：等主管确认
      expect((await asRequester.post('/api/auth/login', { data: { username: requester, password } })).ok()).toBe(true);
      expect((await asRequester.post('/api/auth/change-password', { data: { currentPassword: password, newPassword: `${password}9` } })).ok()).toBe(true);
      const made = await asRequester.post('/api/erp/requests', {
        // 标「急」：8.1.10 起急的不核库，主管确认以后直接待审核（核库另有 e2e/erp-8110.spec.ts）
        data: { clientKey: randomUUID(), priority: 'urgent', lines: [{ materialId: mat.id, name: mat.name, purpose: '客用消耗', qtyMilli: 1000, unit: '箱', refPriceCents: 900 }] },
      });
      expect(made.status(), await made.text()).toBe(201);
      const r = ((await made.json()) as { request: { id: number; docNo: string; deptConfirm: { state: string } } }).request;
      expect(r.deptConfirm.state).toBe('pending');

      // ③ 主管（zhouyi，同时是采购）登录：需求单页顶上「等你确认」，点进去是「待主管确认」，流程停在「部门确认」，「通过」点不了
      await logoutByApi(page);
      await login(page, 'zhouyi');
      await page.goto('/erp/requests');
      await expect(page.getByTestId('requests-head-notice')).toContainText('等你（部门主管）确认');
      await expect(page.getByTestId(`request-status-${r.id}`)).toHaveText('待主管确认');
      await page.getByTestId(`requests-head-open-${r.id}`).click();
      const sheet = page.getByTestId('request-sheet');
      await expect(page.getByTestId('request-sheet-status')).toHaveText('待主管确认');
      await expect(sheet.getByTestId('request-dept-pending')).toContainText(zhouyi.displayName);
      const panel = sheet.getByTestId('purchase-flow');
      await expect(panel).toHaveAttribute('data-stage', 'confirm');
      await expect(panel.getByTestId('flow-node-confirm')).toHaveAttribute('data-state', 'current');
      await expect(panel.getByTestId('flow-node-review')).toHaveAttribute('data-state', 'pending');
      await expect(panel.getByTestId('flow-selected')).toContainText('待主管确认');
      await expect(page.getByTestId('request-approve')).toBeDisabled();

      // ④ 主管确认：变成「待审核」，流程走到「需求审核」；采购通过
      await page.getByTestId('request-dept-confirm').click();
      await expect(page.getByTestId('request-sheet-status')).toHaveText('待审核');
      await expect(sheet.getByTestId('request-dept-confirmed')).toContainText(zhouyi.displayName);
      await expect(panel).toHaveAttribute('data-stage', 'review');
      await expect(panel.getByTestId('flow-node-confirm')).toHaveAttribute('data-state', 'done');
      await expect(page.getByTestId('request-dept-confirm')).toHaveCount(0);
      await page.getByTestId('request-approve').click();
      await expect(page.getByTestId('request-sheet-status')).toHaveText('已通过');
      await expect(panel).toHaveAttribute('data-stage', 'order');
    } finally {
      await asRequester.dispose();
      await logoutByApi(page);
      const owner = await playwright.request.newContext({ baseURL });
      await owner.post('/api/auth/login', { data: { username: 'linlan', password: PASSWORD } });
      await owner.put('/api/inventory/purchase-rules', { data: { deptConfirm: rules.deptConfirm } });
      await owner.put(`/api/inventory/departments/${dept.id}`, { data: { name: dept.name, active: false, sortOrder: dept.sortOrder, headId: null } });
      await owner.dispose();
    }
  });

  test('采购规则里有「流程图里一个环节等了几天标红」「哪些需求单要部门主管先确认」两项；付款规则里有「固定付款日」（只读）', async ({ page }) => {
    await login(page, 'linlan');
    await page.goto('/purchasing/rules');
    await expect(page.getByTestId('pr-stall')).toBeVisible();
    await expect(page.getByTestId('pr-stall')).toHaveValue(/^\d+$/);
    await expect(page.getByTestId('pr-dept-confirm')).toHaveValue(/^(off|threshold|all)$/);
    await page.goto('/erp/payments?tab=rules');
    await expect(page.getByTestId('pay-rules-days')).toBeVisible();
    await expect(page.getByTestId('pay-rules-days')).toHaveValue(/^(\d+(、\d+)*)?$/);
  });
});
