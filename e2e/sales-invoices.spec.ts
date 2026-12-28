// 财务「开票」页的通联状态（#881，docs/ALLINPAY.md 第 13 节）：已交通联、没开成、已开、要红冲、重复开票各长什么样、能点什么；
// 没开成的重新交、要红冲的交通联冲红各点一次，核对发出去的内容。
// 演示库没接通联：读和写的接口都用合成数据接住，不写库；状态的说法用服务端同一个 allinpayStateLabel。服务端的规则在 tests/einvoice-allinpay.test.ts。
import { expect, test, type Page } from '@playwright/test';
import { allinpayStateLabel, DEFAULT_EINVOICE_RULES, type EinvoiceSettingsView, type SalesInvoice, type SalesInvoiceAllinpay, type SalesInvoiceList } from '../src/shared/sales-invoices';
import { expectFits } from './fits';
import { passPortal } from './portal';

const AT = '2026-12-19T04:00:00.000Z';
const FAILED = '通联说：购买方纳税人识别号不对';

/** 通联那边的进度；label 照服务端 toInvoice 的算法出 */
const state = (status: string, o: { sending?: boolean; issued?: boolean; reversing?: boolean; error?: string } = {}): SalesInvoiceAllinpay => ({
  orderNo: 'YZI202612190001',
  status,
  label: allinpayStateLabel({ status, reversing: !!o.reversing, sending: !!o.sending, issued: !!o.issued }),
  error: o.error ?? null,
  reversing: !!o.reversing,
  reverseReason: o.reversing ? 'E2E 反结账了' : null,
});

const invoice = (id: number, title: string, patch: Partial<SalesInvoice>): SalesInvoice => ({
  id,
  requestNo: `KP20261219-000${id}`,
  sourceType: 'checkout',
  sourceId: id,
  sourceNo: `JZ20261219-000${id}`,
  amountCents: 19_900 + id,
  titleType: 'company',
  title,
  taxNo: '91440300MA5XXXXXX1',
  email: 'e2e@example.com',
  phone: '',
  invoiceKind: 'normal',
  note: '',
  status: 'requested',
  invoiceNo: null,
  invoiceDate: null,
  hasFile: false,
  issuedVia: null,
  providerRef: null,
  rejectReason: null,
  voidReason: null,
  version: 1,
  requestedByName: 'E2E 前台',
  requestedAt: AT,
  handledByName: null,
  handledAt: null,
  voidedByName: null,
  voidedAt: null,
  sourceVoided: false,
  sourceReduced: false,
  requestedVia: 'staff',
  allinpay: null,
  ...patch,
});

const issued = (no: string): Partial<SalesInvoice> => ({
  status: 'issued',
  issuedVia: 'allinpay',
  invoiceNo: no,
  invoiceDate: '2026-12-19',
  hasFile: true,
  allinpay: state('ISSUED', { issued: true }),
});

/** 接住开票页的接口：列表照服务端的几个视图筛，写的两样改合成数据；返回收到的写请求 */
async function fakeInvoices(page: Page) {
  let rows = [
    invoice(1, 'E2E 已交通联', { issuedVia: 'sending', allinpay: state('submitted', { sending: true }) }),
    invoice(2, 'E2E 没开成', { allinpay: state('ISSUE_FAILED', { error: FAILED }) }),
    invoice(3, 'E2E 已开好', issued('26442000000000000003')),
    invoice(4, 'E2E 要红冲', { ...issued('26442000000000000004'), sourceVoided: true }),
  ];
  const inView: Record<string, (r: SalesInvoice) => boolean> = {
    requested: (r) => r.status === 'requested',
    failed: (r) => r.status === 'requested' && r.issuedVia === null && r.allinpay?.status === 'ISSUE_FAILED',
    issued: (r) => r.status === 'issued',
    red: (r) => r.status === 'issued' && (r.sourceVoided || r.sourceReduced),
    all: () => true,
  };
  const count = (pick: (r: SalesInvoice) => boolean) => rows.filter(pick).length;
  const settings: EinvoiceSettingsView = {
    rules: { ...DEFAULT_EINVOICE_RULES, enabled: true, service: { ...DEFAULT_EINVOICE_RULES.service, ratePermyriad: 600 } },
    configured: true,
    env: 'test',
    active: true,
    blockers: [],
    lateIssues: [{ requestNo: 'KP20261219-0042', orderNo: 'YZI202612190042OLD', detectedAt: '2026-12-19T12:30:00Z' }],
    duplicates: [{ qrId: 1, checkoutId: 3, checkoutNo: 'JZ20261219-0003', invoiceNo: '26442000000000000099', issuedCents: 19_903, activeRequestNo: 'KP20261219-0003', createdAt: AT }],
  };
  const sent: { path: string; body: unknown }[] = [];
  await page.route(
    (u) => u.pathname === '/api/erp/einvoice/settings',
    (r) => r.fulfill({ json: settings }),
  );
  await page.route(
    (u) => u.pathname === '/api/erp/sales-invoices',
    (r) => {
      const view = new URL(r.request().url()).searchParams.get('status') ?? 'requested';
      const json: SalesInvoiceList = {
        rows: rows.filter(inView[view]!),
        counts: {
          requested: count(inView.requested!),
          issued: count(inView.issued!),
          sending: count((x) => x.issuedVia === 'sending'),
          redFlag: count(inView.red!),
          providerFailed: count(inView.failed!),
          reversing: count((x) => !!x.allinpay?.reversing),
        },
        providerMode: 'live',
        provider: 'allinpay',
      };
      return r.fulfill({ json });
    },
  );
  await page.route(
    (u) => u.pathname.startsWith('/api/erp/sales-invoices/'),
    (r) => {
      const [, id, act] = /sales-invoices\/(\d+)(?:\/(\S+))?$/.exec(new URL(r.request().url()).pathname)!;
      const now = rows.find((x) => x.id === Number(id))!;
      if (r.request().method() !== 'POST') return r.fulfill({ json: now });
      sent.push({ path: `${id}/${act}`, body: r.request().postDataJSON() });
      const next: SalesInvoice =
        act === 'provider'
          ? { ...now, version: 2, issuedVia: 'sending', allinpay: state('queued', { sending: true }) }
          : { ...now, version: 2, allinpay: state('reverse_submitted', { issued: true, reversing: true }) };
      rows = rows.map((x) => (x.id === next.id ? next : x));
      return r.fulfill({ json: next });
    },
  );
  return sent;
}

const signIn = async (page: Page) => {
  await page.goto('/login');
  await page.fill('#username', 'linlan');
  await page.fill('#password', 'yuzu2026');
  await page.getByRole('button', { name: '登录' }).click();
  await passPortal(page);
  await expect(page.getByRole('navigation', { name: '主导航' })).toBeVisible({ timeout: 30_000 });
};

test('通联开票：已交通联、没开成、已开、要红冲、重复开票各写清楚；没开成的重新交，要红冲的交通联冲红', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '接口用合成数据，在门店电脑尺寸跑一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await signIn(page);
  const sent = await fakeInvoices(page);
  const view = (k: string) => page.getByTestId(`sales-invoice-view-${k}`);
  const row = (n: number) => page.getByTestId(`sales-invoice-row-KP20261219-000${n}`);
  const sheet = page.getByTestId('sales-invoice-sheet');
  const close = async () => {
    await page.keyboard.press('Escape');
    await expect(sheet).toHaveCount(0);
  };
  try {
    await page.goto('/erp/sales-invoices');
    // 重复开票：写清哪张结账单、客人开的哪张、前台的哪张
    await expect(page.getByTestId('einvoice-settings-card')).toContainText('在交通联');
    const late = page.getByTestId('einvoice-late-issues');
    await expect(late).toContainText('KP20261219-0042');
    await expect(late).toContainText('YZI202612190042OLD');
    await expect(late).toContainText('请财务核对');
    const dup = page.getByTestId('einvoice-duplicates');
    await expect(dup).toContainText('重复开票 1 张');
    for (const t of ['结账单 JZ20261219-0003', '客人开的 26442000000000000099 ¥199.03', '前台的 KP20261219-0003']) await expect(dup).toContainText(t);
    await expect(view('requested')).toHaveText('申请中2');
    await expect(view('failed')).toHaveText('通联没开成1');
    await expect(view('red')).toHaveText('要红冲1');
    await expectFits(page);

    // 已交通联：等它自己回来，没有登记已开、重新交、驳回、作废
    await expect(row(1)).toContainText('已交通联，等回话');
    await row(1).click();
    await expect(sheet.getByTestId('sales-invoice-allinpay')).toContainText('单号 YZI');
    await expect(sheet).toContainText('已交给通联，柚子每分钟去查');
    for (const id of ['issue', 'provider', 'reject', 'void']) await expect(sheet.getByTestId(`sales-invoice-${id}`), id).toHaveCount(0);
    await close();

    // 没开成：单列一页，写原因，能重新交
    await view('failed').click();
    await expect(row(1)).toHaveCount(0);
    await expect(row(2)).toContainText('申请中');
    await expect(row(2)).toContainText('通联开失败');
    await row(2).click();
    await expect(sheet.getByTestId('sales-invoice-allinpay-error')).toContainText(FAILED);
    const again = sheet.getByTestId('sales-invoice-provider');
    await expect(again).toHaveText('重新交通联开');
    await expect(again).toBeInViewport({ ratio: 1 });
    await again.click();
    await expect(sheet).toContainText('马上交给通联');
    await expect(sheet.getByTestId('sales-invoice-allinpay-error')).toHaveCount(0);
    await close();

    // 已开：写发票号码、通联已开，不写要红冲
    await view('issued').click();
    await expect(row(3)).toContainText('26442000000000000003');
    await expect(row(3)).toContainText('通联已开');
    await expect(row(3)).not.toContainText('要红冲');
    await row(3).click();
    await expect(sheet).toContainText('通联全电发票');
    await expect(sheet.getByRole('link', { name: '看发票 PDF' })).toBeVisible();
    await close();

    // 要红冲：来源已反结账，作废 = 交通联冲红；交了以后写冲红中，不能再点一次
    await view('red').click();
    await expect(row(3)).toHaveCount(0);
    await expect(row(4)).toContainText('来源已作废，要红冲');
    await row(4).click();
    await expect(sheet).toContainText('柚子交通联冲红');
    const voidIt = sheet.getByTestId('sales-invoice-void');
    await expect(voidIt).toHaveText('作废（交通联冲红）');
    await expect(voidIt).toBeInViewport({ ratio: 1 });
    await voidIt.click();
    const ask = page.getByRole('dialog', { name: '冲红这张通联发票' });
    await ask.locator('#reason-text').fill('E2E 反结账了');
    await ask.getByRole('button', { name: '交通联冲红', exact: true }).click();
    await expect(sheet.getByTestId('sales-invoice-allinpay')).toContainText('冲红中（已交通联）');
    await expect(sheet).toContainText('已交通联冲红，等通联回话');
    await expect(voidIt).toHaveCount(0);
    expect(sent).toEqual([
      { path: '2/provider', body: { version: 1 } },
      { path: '4/void', body: { version: 1, reason: 'E2E 反结账了' } },
    ]);
  } finally {
    await page.unrouteAll({ behavior: 'ignoreErrors' });
  }
});

test('开票防错：充值申请后流水上写「开票申请中」，对账表逐日列出、点一天看逐笔，手机宽度也放得下', async ({ page }, info) => {
  test.skip(info.project.name !== '门店电脑', '两个宽度在这里各看一次');
  await page.setViewportSize({ width: 1280, height: 720 });
  await signIn(page);
  // 演示库里找一笔今天还没开票、也没退过储值的充值，申请开票（同一条通道里先跑的用例会退掉几笔的一部分，那几笔开不了全额）
  type Row = { rechargeId: number; docNo: string; paidAmount: number; invoice?: { state: string } | null };
  const rows = (await (await page.request.get('/api/ledger?type=recharge')).json()) as Row[];
  let target: Row | undefined;
  for (const r of rows.filter((x) => x.invoice?.state === 'none')) {
    const source = (await (await page.request.get(`/api/invoice-requests/source?type=recharge&id=${r.rechargeId}`)).json()) as { invoiceableCents: number };
    if (source.invoiceableCents !== r.paidAmount) continue;
    target = r;
    break;
  }
  expect(target, '演示库今天要有一笔没开票、没退过的充值').toBeTruthy();
  const asked = await page.request.post('/api/invoice-requests', {
    data: { clientKey: crypto.randomUUID(), sourceType: 'recharge', sourceId: target!.rechargeId, amountCents: target!.paidAmount, titleType: 'personal', title: 'E2E 开票' },
  });
  expect(asked.status(), await asked.text()).toBe(201);

  await page.goto('/ledger?type=recharge');
  await expect(page.getByRole('row').filter({ hasText: target!.docNo }).getByTestId('invoice-mark-requested')).toHaveText('开票申请中');

  await page.goto('/erp/sales-invoices?view=recon');
  const day = page.getByTestId('invoice-recon-days').locator('tbody tr').first();
  await expect(day).toBeVisible();
  await expect(page.getByTestId('invoice-recon-totals')).toContainText('合计');
  await expectFits(page);
  await day.click();
  const items = page.getByTestId('invoice-recon-items');
  await expect(items.getByRole('row').filter({ hasText: target!.docNo }).getByTestId('invoice-mark-requested')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(items).toHaveCount(0);
  await page.setViewportSize({ width: 360, height: 800 });
  await expect(day).toBeVisible();
  await expectFits(page);
});
