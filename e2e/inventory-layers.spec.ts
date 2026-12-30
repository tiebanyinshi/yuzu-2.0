// ERP 供应链的浮层与小部件不压别的图层（店主 2026-12-14：「要求整洁不重叠其他图层」）：
//   ① 收货页「关联采购单」的小标签：单号折成两行、整块撑出格子压到右边的「入库仓库」过；现在收在自己那一格里，摘要放不下就截断；
//   ② 单据页的「添加物料」下拉：在明细最下面、1280 × 720 上往下开，被底部操作条盖住、被滚动区裁掉过；现在下面放不下就往上翻
//      （src/client/lib/dropPlacement.ts）；库存页的「全部分类」级联面板同样不被滚动区裁掉；
//   ③ 手机宽度（商米 V3，360 × 800）：ERP 顶栏的实例标识被挤成一列一个字、压在「ERP」标题上过（标识显示错是阻断项），
//      单据页底部操作条左边的说明被确认按钮挤成一列一个字过；部门小仓单据页的标题被切成「新建直接耗」、返回按钮被压到一半宽过；
//      物料发配记录的五个页签被卡片边缘切掉、「全部」点不到过。
//   ④ #555 扫描（四种尺寸、113 个弹窗与抽屉）找到的：布草收回单在手机上「品类」被挤没、下拉被「完好」盖住点不到；草稿箱的说明
//      被按钮组挤成一列一个字；登记报价的「/盒」在每种尺寸都上下拆开；采购单详情的收货记录单号、日期、状态折行；编辑物料的「商品图」折行。
//   ⑤ #555 扫描留下的五处不好看：手机上流程进度的环节名折成两行、最后一个字落单；宽屏新增供应商「适用门店」的说明最后剩一个「店」字；
//      手机上定标、登记对账弹窗标题里供应商名的「（模拟）」从中间拆开；补发弹窗的「1.5 箱」数和单位拆在两行。
//   ⑥ 店主 2026-12-24：物料下拉里 10 位的编码压在名称上（编码那一列只留了 48 像素，演示数据的 M001 刚好放得下，看不出来）；
//      手机上采购需求单、询价这些单据清单的摘要把单号挤没、两段字叠在一起；1024 宽的采购单、库存单据六列挤成一团。
// 依赖演示数据（seed-demo 与 seed-inventory-demo：店主 linlan，密码 yuzu2026）。① 用自己建的两张采购单（同 inventory-inbound 只用
// M006、M007），看完作废，不收货；②③ 只读；④ 自己建一张询价单、一份需求单草稿，用完撤销、删除，其余只读；⑤ 自己建一张需求单、
// 一张带两家报价的询价单，用完撤回、撤销；对账与补发的那一行由浏览器里换掉接口回包给出（不登记收货、不改供应商的对账方式），其余只读；⑥ 自己建一张需求单、
// 一张询价单，用完撤回、撤销，10 位编码由回包给出。
// 窗口大小在用例里自己设，只在门店电脑这一组执行一次。
import { expect, test, type Locator, type Page } from '@playwright/test';
import { expectFits, expectNoTextOverlap, settleAnimations } from './fits';
import { passPortal } from './portal';

const getJson = async <T>(page: Page, url: string) => (await (await page.request.get(url)).json()) as T;

async function login(page: Page) {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: /主导航|ERP 导航/ })).toBeVisible({ timeout: 30_000 });
}

const box = async (l: Locator) => {
  const b = await l.boundingBox();
  expect(b, '元素要在页面上').not.toBeNull();
  return b!;
};
const overlaps = (a: { x: number; y: number; width: number; height: number }, b: { x: number; y: number; width: number; height: number }) =>
  Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x) > 1 && Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y) > 1;

/** 浮层露出来的几个点上，最上面的都是它自己（没被别的图层盖住），且整块在屏幕里 */
async function expectUncovered(page: Page, pop: Locator) {
  const b = await box(pop);
  const vp = page.viewportSize()!;
  expect(b.y, '浮层上边在屏幕里').toBeGreaterThanOrEqual(0);
  expect(b.y + b.height, '浮层下边在屏幕里').toBeLessThanOrEqual(vp.height);
  const covered = await pop.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const out: string[] = [];
    for (const fy of [0.08, 0.5, 0.92])
      for (const fx of [0.1, 0.5, 0.9]) {
        const top = document.elementFromPoint(r.left + r.width * fx, r.top + r.height * fy);
        if (top && !el.contains(top)) out.push(`${top.tagName.toLowerCase()}.${(top.getAttribute('class') ?? '').split(' ').slice(0, 3).join('.')}`);
      }
    return out;
  });
  expect(covered, '浮层没被别的图层盖住').toEqual([]);
}

/** 一段字只占一行：里面的字上沿相差不超过 6px（不被挤成一列一个字、不在半截处折行） */
async function expectOneLine(l: Locator, what: string) {
  await expect(l).toBeVisible();
  const spread = await l.evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    const tops = [...range.getClientRects()].filter((r) => r.width > 0).map((r) => r.top);
    return tops.length ? Math.max(...tops) - Math.min(...tops) : 0;
  });
  expect(spread, `${what}一行`).toBeLessThanOrEqual(6);
}

/** 一段字里每个字（不算空白）的上沿，按先后排 */
const charTops = (l: Locator) =>
  l.evaluate((el) => {
    const out: { ch: string; top: number }[] = [];
    const range = document.createRange();
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode() as Text | null; n; n = walker.nextNode() as Text | null)
      for (let i = 0; i < n.data.length; i++) {
        if (/\s/.test(n.data[i]!)) continue;
        range.setStart(n, i);
        range.setEnd(n, i + 1);
        out.push({ ch: n.data[i]!, top: range.getBoundingClientRect().top });
      }
    return out;
  });

/** 一段字里的这几个字在同一行（括号里的整段不从中间拆开、数和单位不拆开） */
async function expectKeptTogether(l: Locator, phrase: string, what: string) {
  await expect(l).toBeVisible();
  const chars = await charTops(l);
  const at = chars
    .map((c) => c.ch)
    .join('')
    .indexOf(phrase.replace(/\s/g, ''));
  expect(at, `${what}里有「${phrase}」`).toBeGreaterThanOrEqual(0);
  const tops = chars.slice(at, at + phrase.replace(/\s/g, '').length).map((c) => c.top);
  expect(Math.max(...tops) - Math.min(...tops), `${what}：「${phrase}」在同一行`).toBeLessThanOrEqual(6);
}

/** 一段字折行时，最后一行不只剩一个字 */
async function expectNoOrphan(l: Locator, what: string) {
  await expect(l).toBeVisible();
  const chars = await charTops(l);
  const lastTop = Math.max(...chars.map((c) => c.top));
  const last = chars.filter((c) => c.top > lastTop - 6).map((c) => c.ch);
  expect(last.length === chars.length || last.length > 1, `${what}：折行后最后一行「${last.join('')}」不只一个字`).toBe(true);
}

/** 正中间最上面的是它自己（没被别的格子盖住），点得到 */
async function expectOnTop(l: Locator, what: string) {
  const hit = await l.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return top && el.contains(top) ? 'self' : `${top?.tagName.toLowerCase()}.${(top?.getAttribute('class') ?? '').split(' ').slice(0, 2).join('.')}`;
  });
  expect(hit, `${what}没被盖住`).toBe('self');
}

test.describe('ERP 供应链：浮层与小部件不压别的图层（2026-12-14）', () => {
  test.skip(({ viewport }) => (viewport?.width ?? 0) < 1280, '窗口大小在用例里自己设，只在门店电脑这一组执行一次');

  test('① 收货页关联两张采购单：小标签收在自己那一格里，不压到「入库仓库」', async ({ page }) => {
    test.setTimeout(90_000);
    await login(page);
    const me = await getJson<{ calendarToday: string }>(page, '/api/auth/me');
    const supplier = (await getJson<{ id: number; code: string }[]>(page, '/api/inventory/suppliers')).find((s) => s.code === 'S001')!;
    const mats = await getJson<{ id: number; code: string }[]>(page, '/api/inventory/materials');
    const line = (code: string, priceCents: number) => ({ materialId: mats.find((m) => m.code === code)!.id, purchaseQtyMilli: 1000, priceCents });
    // 两行的采购单：摘要「棉签小包、一次性内裤」，加上单号比一格宽
    const makePo = async () => {
      const res = await page.request.post('/api/purchase-orders', {
        data: { clientKey: crypto.randomUUID(), supplierId: supplier.id, orderDate: me.calendarToday, approveNow: true, lines: [line('M006', 1250), line('M007', 2000)] },
      });
      expect(res.status(), await res.text()).toBe(201);
      return (await res.json()).po as { id: number; docNo: string };
    };
    const made: number[] = [];
    try {
      const a = await makePo();
      made.push(a.id);
      const b = await makePo();
      made.push(b.id);

      for (const size of [
        { width: 1440, height: 900 },
        { width: 1280, height: 720 },
      ]) {
        await page.setViewportSize(size);
        await page.goto(`/inventory/new/receipt?po=${a.id}`);
        // 再开链接会保留同一员工的未提交明细，先验证两张都在，再还原单张起点。
        if (size.width === 1280) {
          await expect(page.getByTestId('receipt-po-chip')).toHaveCount(2);
          await page.getByRole('button', { name: `移出采购单 ${b.docNo}` }).click();
        }
        await expect(page.getByTestId('receipt-po-chip')).toHaveCount(1);
        await page.getByTestId('receipt-po').selectOption(String(b.id));
        const chips = page.getByTestId('receipt-po-chip');
        await expect(chips).toHaveCount(2);
        await expect(chips.first()).toContainText('棉签小包');
        const cell = await box(page.getByTestId('receipt-po'));
        const warehouse = await box(page.getByTestId('receipt-doc-warehouse'));
        for (const [i, chip] of (await chips.all()).entries()) {
          const c = await box(chip);
          const no = await box(chip.getByText([a, b][i]!.docNo, { exact: true }));
          expect(no.height, '单号一行，不折成两行').toBeLessThanOrEqual(22);
          expect(c.x + c.width, '小标签不超出这一格').toBeLessThanOrEqual(cell.x + cell.width + 1);
          expect(overlaps(c, warehouse), '小标签不压到「入库仓库」').toBe(false);
        }
      }
    } finally {
      // 作废这两张（没收过货）；作废不了的关掉，不留给别的用例
      for (const id of made) {
        const res = await page.request.post(`/api/purchase-orders/${id}/cancel`, { data: { reason: '浏览器用例：只看布局，用完作废' } });
        if (!res.ok()) await page.request.post(`/api/purchase-orders/${id}/close`, { data: { reason: '浏览器用例：只看布局，用完关闭', kind: 'other' } });
      }
    }
  });

  test('② 1280 × 720：单据页的「添加物料」下拉、库存页的分类面板不被底部操作条盖住、不被裁掉', async ({ page }) => {
    test.setTimeout(90_000);
    await login(page);
    await page.setViewportSize({ width: 1280, height: 720 });
    for (const url of ['/inventory/new/issue', '/inventory/new/count', '/purchasing/urgent/new']) {
      await page.goto(url);
      const input = page.getByRole('combobox', { name: '添加物料' });
      await input.scrollIntoViewIfNeeded();
      await input.focus();
      if (url === '/purchasing/urgent/new') await input.fill('一次性');
      const list = page.getByRole('listbox');
      await expect(list).toBeVisible();
      await expect(list.getByRole('option').first()).toBeVisible();
      await expectUncovered(page, list);
      await page.keyboard.press('Escape');
    }
    // 耗用单 2026-12-25 起没有「添加物料」下拉，打开就列出现有的：搜索框、最后一行的数量框都不被盖住
    await page.goto('/inventory/new/direct_use');
    const rows = page.getByTestId('stock-fill').getByRole('listitem');
    await expect(rows.first()).toBeVisible();
    await rows.last().scrollIntoViewIfNeeded();
    await expectUncovered(page, rows.last());
    await expectUncovered(page, page.getByTestId('fill-search'));

    await page.goto('/inventory');
    await page.getByTestId('stock-category').click();
    const panel = page.getByTestId('stock-category-panel');
    await expect(panel).toBeVisible();
    await expectUncovered(page, panel);
  });

  test('③ 360 × 800：ERP 顶栏的实例标识一行、不压标题；单据页底部的说明不被按钮挤成一列', async ({ page }) => {
    test.setTimeout(60_000);
    await login(page);
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto('/inventory');
    const badge = page.getByTestId('erp-instance').getByTestId('instance-badge');
    await expect(badge).toBeVisible();
    const b = await box(badge);
    expect(b.height, '实例标识一行').toBeLessThanOrEqual(24);
    expect(b.width, '实例标识没被挤窄').toBeGreaterThanOrEqual(40);
    const title = await page
      .getByTestId('erp-shell')
      .locator('header p')
      .first()
      .evaluate((el) => {
        const r = document.createRange();
        r.selectNodeContents(el);
        const t = r.getBoundingClientRect();
        return { x: t.left, y: t.top, width: t.width, height: t.height };
      });
    expect(overlaps(b, title), '实例标识不压在标题上').toBe(false);
    await expect(page.getByRole('link', { name: '返回门店' })).toBeVisible();

    await page.goto('/inventory/new/issue');
    const note = page.getByText('提交即生效，库存立即更新');
    await expect(note).toBeVisible();
    const n = await box(note);
    expect(n.height, '说明一行，不被挤成一列').toBeLessThanOrEqual(24);

    // 部门小仓的单据页：标题放不下就换行，不在半个字处切掉；返回按钮不被压窄
    await page.goto('/erp/dept-stock');
    const href = await page.locator('a[href*="/erp/dept-assets/new/direct_use"]').first().getAttribute('href');
    await page.goto(href!);
    const h1 = page.getByRole('heading', { level: 1 });
    await expect(h1).toContainText('新建直接耗用');
    expect(await h1.evaluate((el) => el.scrollWidth - el.clientWidth), '标题没被切掉').toBeLessThanOrEqual(1);
    expect((await box(page.getByRole('link', { name: '返回部门资产' }))).width, '返回按钮没被压窄').toBeGreaterThanOrEqual(30);

    // 物料发配记录：五个页签在这一行里左右滑，「全部」滑得到；整页不横向溢出
    await page.goto('/inventory/dispatch');
    const all = page.getByRole('radiogroup', { name: '发配状态' }).getByRole('radio', { name: /^全部/ });
    await all.scrollIntoViewIfNeeded();
    await expect(all).toBeInViewport({ ratio: 1 });
    await expectFits(page);
  });
  test('④ #555 扫描：手机上布草收回单的品类点得到；草稿箱、采购单收货记录、编辑物料的字不被挤；登记报价的单位一行', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const mats = await getJson<{ id: number; code: string; name: string }[]>(page, '/api/inventory/materials');
    const m6 = mats.find((m) => m.code === 'M006')!;
    const m1 = mats.find((m) => m.code === 'M001')!;
    const dept = (await getJson<{ id: number }[]>(page, '/api/inventory/departments'))[0];
    expect(dept, '演示数据里有部门').toBeTruthy();
    // 一张询价单（看登记报价）、一份需求单草稿（看草稿箱）
    const made = await page.request.post('/api/purchase-sourcing', {
      data: { clientKey: crypto.randomUUID(), title: `浏览器用例 · 布局 ${Date.now() % 100_000}`, lines: [{ materialId: m6.id, purchaseQtyMilli: 20_000 }] },
    });
    expect(made.status(), await made.text()).toBe(201);
    const { event } = (await made.json()) as { event: { id: number; lines: { id: number }[] } };
    const eventId = event.id;
    const lineId = event.lines[0]!.id;
    const draftKey = crypto.randomUUID();
    const put = await page.request.put(`/api/erp/requests/drafts/${draftKey}`, {
      data: {
        rev: 0,
        saveId: crypto.randomUUID(),
        requestId: null,
        body: {
          departmentId: dept!.id,
          needBy: '',
          priority: 'normal',
          note: '',
          lines: [{ kind: 'new', materialId: null, name: '布局用例的草稿', purpose: '', qty: '1', unit: '', refPrice: '', link: '', details: '', note: '', imageIds: [] }],
        },
      },
    });
    expect(put.ok(), await put.text()).toBe(true);
    try {
      // 登记报价：单价框后面的「/单位」在宽屏和手机上都一行
      for (const size of [
        { width: 1280, height: 720 },
        { width: 360, height: 800 },
      ]) {
        await page.setViewportSize(size);
        await page.goto(`/purchasing/sourcing/${eventId}`);
        await page.getByTestId('quote-new').click();
        await expect(page.getByTestId(`qt-price-${lineId}`)).toBeVisible();
        await settleAnimations(page);
        await expectOneLine(page.getByTestId(`qt-unit-${lineId}`), `${size.width} 宽：单价后面的单位`);
        await page.keyboard.press('Escape');
      }

      await page.setViewportSize({ width: 360, height: 800 });
      // 布草收回单：品类单独一行、下拉够宽、没被「完好」盖住；三个数一行，每栏都写着名字
      await page.goto('/erp/linen');
      await page.getByTestId('linen-new-return').click();
      const dialog = page.getByTestId('linen-doc-dialog');
      await expect(dialog).toBeVisible();
      await settleAnimations(page);
      const pick = dialog.getByTestId('linen-doc-item-0');
      expect((await box(pick)).width, '品类下拉没被挤没').toBeGreaterThanOrEqual(200);
      await expectOnTop(pick, '品类下拉');
      for (const name of ['品类', '完好', '破损', '丢失']) await expectOneLine(dialog.getByText(name, { exact: true }), `「${name}」`);
      await page.keyboard.press('Escape');

      // 草稿箱：说明一栏够宽（按钮组换到下一行），「还有 N 天过期」不被挤成一列
      await page.goto('/erp/requests');
      await page.getByTestId('requests-draft-box').click();
      const card = page.getByTestId(`draft-${draftKey}`);
      await expect(card).toBeVisible();
      await settleAnimations(page);
      expect((await box(card.getByText(/保存于/))).width, '说明一栏没被挤窄').toBeGreaterThanOrEqual(200);
      await expectOneLine(card.getByText(/还有 \d+ 天过期|今天过期/), '「还有几天过期」');
      await page.keyboard.press('Escape');

      // 采购单详情的收货记录：单号、日期、状态各自一行（放不下时金额与状态换到第二行）
      let withReceipt: number | null = null;
      for (const po of (await getJson<{ id: number }[]>(page, '/api/purchase-orders')).slice(0, 40)) {
        const d = await getJson<{ receipts?: unknown[] }>(page, `/api/purchase-orders/${po.id}`);
        if ((d.receipts?.length ?? 0) > 0) {
          withReceipt = po.id;
          break;
        }
      }
      expect(withReceipt, '演示数据里有收过货的采购单').not.toBeNull();
      await page.goto(`/purchasing?po=${withReceipt}`);
      const rows = page.getByTestId('po-receipt-row');
      await expect(rows.first()).toBeVisible();
      await settleAnimations(page);
      for (const row of await rows.all()) for (const span of await row.locator(':scope > span').all()) await expectOneLine(span, `收货记录「${(await span.textContent())?.trim()}」`);

      // 编辑物料：「商品图」标题一行，说明在旁边换行
      await page.goto('/erp/info');
      await page.getByText(m1.name, { exact: true }).first().click();
      const images = page.getByTestId('shop-mat-images');
      await expect(images).toBeVisible();
      await settleAnimations(page);
      await expectOneLine(images.getByText('商品图', { exact: true }), '「商品图」');
    } finally {
      await page.request.post(`/api/purchase-sourcing/${eventId}/cancel`, { data: { reason: '浏览器用例：只看布局，用完撤销' } });
      await page.request.post(`/api/erp/requests/drafts/${draftKey}/delete`, { data: {} });
    }
  });

  test('⑤ #555 扫描留下的五处：手机上流程环节名、定标与对账标题的括号、补发的「1.5 箱」不拆开；宽屏供应商说明不剩一个字', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    const today = (await getJson<{ calendarToday: string }>(page, '/api/auth/me')).calendarToday;
    const m6 = (await getJson<{ id: number; code: string; name: string; purchaseUnit: string }[]>(page, '/api/inventory/materials')).find((m) => m.code === 'M006')!;
    const suppliers = await getJson<{ id: number; code: string; name: string }[]>(page, '/api/inventory/suppliers');
    const sup = (code: string) => suppliers.find((s) => s.code === code)!;
    const meta = await getJson<{ departments: { id: number; name: string }[]; purposes: string[] }>(page, '/api/erp/requests/meta');
    // 一张需求单（看流程进度）、一张两家报价的询价单（看定标）
    const req = await page.request.post('/api/erp/requests', {
      data: { clientKey: crypto.randomUUID(), departmentId: meta.departments[0]!.id, lines: [{ materialId: m6.id, name: m6.name, purpose: meta.purposes[0], qtyMilli: 2000, unit: m6.purchaseUnit }] },
    });
    expect(req.status(), await req.text()).toBe(201);
    const requestId = ((await req.json()) as { request: { id: number } }).request.id;
    const made = await page.request.post('/api/purchase-sourcing', {
      data: { clientKey: crypto.randomUUID(), title: `浏览器用例 · 布局 ${Date.now() % 100_000}`, lines: [{ materialId: m6.id, purchaseQtyMilli: 20_000 }] },
    });
    expect(made.status(), await made.text()).toBe(201);
    const { event } = (await made.json()) as { event: { id: number; lines: { id: number }[] } };
    try {
      for (const [i, code] of ['S001', 'S002'].entries()) {
        const quote = await page.request.post(`/api/purchase-sourcing/${event.id}/quotes`, {
          data: { clientKey: crypto.randomUUID(), supplierId: sup(code).id, payTerms: '月结 30 天', prices: event.lines.map((l) => ({ lineId: l.id, priceCents: 1200 + i * 100 })) },
        });
        expect(quote.ok(), await quote.text()).toBe(true);
      }

      // 宽屏：新增供应商「适用门店」的说明折行时，最后一行不只剩一个「店」字
      await page.setViewportSize({ width: 1280, height: 720 });
      await page.goto('/erp/info/suppliers');
      await page.getByRole('button', { name: '新增供应商' }).click();
      const supplierDialog = page.getByRole('dialog', { name: '新增供应商' });
      await expect(supplierDialog).toBeVisible();
      await settleAnimations(page);
      await expectNoOrphan(supplierDialog.getByText('多个用顿号分隔，如 宝安店；只作记录，别的店照样能选', { exact: true }), '「适用门店」的说明');
      await page.keyboard.press('Escape');

      await page.setViewportSize({ width: 360, height: 800 });
      // 需求单详情的流程进度：每个环节名一行、不出自己那一格（整条放不下就左右滑）
      const flow = await getJson<{ nodes: { key: string; title: string }[] }>(page, `/api/purchase-flow/one?kind=request&id=${requestId}`);
      await page.goto(`/erp/requests?request=${requestId}`);
      const track = page.getByTestId('request-sheet').getByTestId('flow-track');
      await expect(track).toBeVisible();
      await settleAnimations(page);
      for (const n of flow.nodes) {
        const node = track.getByTestId(`flow-node-${n.key}`);
        const title = node.getByText(n.title, { exact: true });
        await expectOneLine(title, `环节「${n.title}」`);
        const [t, b] = [await box(title), await box(node)];
        expect(t.x >= b.x - 1 && t.x + t.width <= b.x + b.width + 1, `环节「${n.title}」不出自己那一格`).toBe(true);
      }
      await page.keyboard.press('Escape');

      // 定标：供应商名后面的「（模拟）」不从中间拆开
      await page.goto(`/purchasing/sourcing/${event.id}`);
      await page.getByTestId('award-open').click();
      const award = page.getByRole('dialog', { name: '定标' });
      await expect(award).toBeVisible();
      await settleAnimations(page);
      const names = award.getByText(/^第 \d+ 名 · /);
      await expect(names).toHaveCount(2);
      for (const name of await names.all()) await expectKeptTogether(name, '（模拟）', `定标的「${(await name.textContent())?.trim()}」`);
      await page.keyboard.press('Escape');

      // 登记对账（按批次）：弹窗标题里供应商名的「（模拟）」不从中间拆开。待对账的那张收货单由回包给出，不改供应商的对账方式
      const s3 = sup('S003');
      const docNo = `RK${today.replace(/-/g, '')}-9555`;
      const batch = {
        supplierId: s3.id,
        supplierCode: s3.code,
        supplierName: s3.name,
        docId: 9_555_001,
        docNo,
        docDate: today,
        amountCents: 12_800,
        dueDate: today,
        overdue: false,
        state: 'pending',
        voided: false,
        reconciliationId: null,
      };
      await page.route('**/api/payables/cycles', async (route) => {
        const res = await route.fetch();
        await route.fulfill({ response: res, json: { ...((await res.json()) as object), canBatch: true, batch: [batch] } });
      });
      await page.goto('/payables?view=recon');
      await page.getByRole('checkbox', { name: `对账 ${docNo}` }).check();
      await page.getByTestId('recon-batch-register').click();
      const recon = page.getByRole('dialog', { name: /^登记已对账/ });
      await expect(recon).toBeVisible();
      await settleAnimations(page);
      await expectKeptTogether(recon.getByRole('heading', { level: 2 }), '（模拟）', '登记对账弹窗的标题');
      await page.keyboard.press('Escape');

      // 去补发：「还能补 1.5 箱」的数和单位一行。待补发的那一行由回包给出，不登记收货
      const line = {
        lineId: 9_555_001,
        lineNo: 1,
        requestId: 9_555_001,
        docNo: `XQ${today.replace(/-/g, '')}-9555`,
        name: '布局用例的拖鞋',
        unit: '箱',
        departmentId: meta.departments[0]!.id,
        departmentName: meta.departments[0]!.name,
        requesterName: '林岚',
        deliveryAddress: '',
        materialId: null,
        materialName: null,
        inventoryUnit: '条',
        unitMode: 'purchase',
        factorMilli: 100_000,
        // 下单以后物料档案改过装箱数（Issue #973）：弹窗写明照下单时的出库
        packChanged: true,
        stockMilli: 320_000,
        appliedMilli: 2000,
        stockLegMilli: 0,
        arrivedMilli: 1500,
        reissuedMilli: 0,
        issuedMilli: 0,
        pendingMilli: 1500,
        po: null,
        receipts: [{ id: 9_555_001, docNo, docDate: today }],
        completed: false,
        unsignedCount: 0,
      };
      await page.route('**/api/inventory/reissue', (route) => route.fulfill({ json: { lines: [line] } }));
      await page.goto('/inventory/dispatch?view=reissue');
      await page.getByTestId(`reissue-row-btn-${line.lineId}`).click();
      const reissue = page.getByTestId('request-reissue-modal');
      await expect(reissue).toBeVisible();
      await settleAnimations(page);
      await expectOneLine(reissue.getByTestId('reissue-summary').locator('b'), '「还能补 1.5 箱」的数和单位');
      await expect(reissue.getByTestId('reissue-pack-note')).toHaveText('下单时 1 箱 = 100 条，物料档案后来改过：照下单时的算，这次出 150 条。');
      await page.keyboard.press('Escape');
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      await page.request.post(`/api/purchase-sourcing/${event.id}/cancel`, { data: { reason: '浏览器用例：只看布局，用完撤销' } });
      await page.request.post(`/api/erp/requests/${requestId}/cancel`, { data: { reason: '浏览器用例：只看布局，用完撤回' } });
    }
  });

  test('⑥ 10 位的物料编码不压在名称上；单据清单在手机、1024 宽、小屏电脑上字不叠在一起', async ({ page }) => {
    test.setTimeout(120_000);
    await login(page);
    // 编码换成供应链在用的 10 位（只改浏览器收到的回包，不改库里的）
    await page.route(/\/api\/inventory\/materials(\?[^/]*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const res = await route.fetch();
      const list = (await res.json()) as { id: number; code: string }[];
      await route.fulfill({ response: res, json: list.map((m) => ({ ...m, code: `0101${String(m.id).padStart(6, '0')}` })) });
    });
    const mats = (await getJson<{ id: number; name: string; purchaseUnit: string }[]>(page, '/api/inventory/materials')).slice(0, 3);
    expect(mats, '演示数据里有三种物料').toHaveLength(3);
    const meta = await getJson<{ departments: { id: number }[]; purposes: string[] }>(page, '/api/erp/requests/meta');
    // 三样物料的需求单、询价单各一张：摘要比手机的一行长
    const req = await page.request.post('/api/erp/requests', {
      data: {
        clientKey: crypto.randomUUID(),
        departmentId: meta.departments[0]!.id,
        lines: mats.map((m) => ({ materialId: m.id, name: m.name, purpose: meta.purposes[0], qtyMilli: 2000, unit: m.purchaseUnit })),
      },
    });
    expect(req.status(), await req.text()).toBe(201);
    const requestId = ((await req.json()) as { request: { id: number } }).request.id;
    let eventId: number | null = null;
    try {
      const made = await page.request.post('/api/purchase-sourcing', {
        data: {
          clientKey: crypto.randomUUID(),
          title: `浏览器用例 · 汤泉区与客房一次性用品集中询价 ${Date.now() % 100_000}`,
          lines: mats.map((m) => ({ materialId: m.id, purchaseQtyMilli: 20_000 })),
        },
      });
      expect(made.status(), await made.text()).toBe(201);
      eventId = ((await made.json()) as { event: { id: number } }).event.id;

      for (const size of [
        { width: 1920, height: 1080 },
        { width: 360, height: 800 },
      ]) {
        await page.setViewportSize(size);
        for (const url of ['/inventory/new/issue', '/purchasing/new']) {
          await page.goto(url);
          const input = page.getByRole('combobox', { name: '添加物料' });
          await input.scrollIntoViewIfNeeded();
          await input.focus();
          const list = page.getByRole('listbox');
          await expect(list.getByText(/0101\d{6}/).first()).toBeVisible();
          await expectNoTextOverlap(list, `${size.width} 宽 ${url} 的物料下拉`);
          await page.keyboard.press('Escape');
        }
        // 报损单 2026-12-25 起打开就列出现有的，没有下拉
        await page.goto('/inventory/new/damage');
        const fill = page.getByTestId('stock-fill');
        await expect(fill.getByText(/0101\d{6}/).first()).toBeVisible();
        await expectNoTextOverlap(fill, `${size.width} 宽 报损单的列表`);
      }

      for (const size of [
        { width: 360, height: 800 },
        { width: 1024, height: 768 },
        { width: 1280, height: 720 },
      ]) {
        await page.setViewportSize(size);
        for (const [url, row] of [
          ['/erp/requests', page.getByTestId(`request-row-${requestId}`)],
          ['/purchasing/sourcing', page.getByTestId(`sourcing-row-${eventId}`)],
          ['/purchasing', page.getByTestId(/^po-row-\d+$/).first()],
          ['/inventory/docs', page.getByRole('main').getByRole('listitem').first()],
        ] as const) {
          await page.goto(url);
          await expect(row).toBeVisible();
          await expectNoTextOverlap(page.getByRole('main'), `${size.width} 宽 ${url}`);
          await expectFits(page);
        }
      }
    } finally {
      await page.unrouteAll({ behavior: 'ignoreErrors' });
      if (eventId) await page.request.post(`/api/purchase-sourcing/${eventId}/cancel`, { data: { reason: '浏览器用例：只看布局，用完撤销' } });
      await page.request.post(`/api/erp/requests/${requestId}/cancel`, { data: { reason: '浏览器用例：只看布局，用完撤回' } });
    }
  });
});
