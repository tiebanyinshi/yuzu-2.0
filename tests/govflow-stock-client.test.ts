// 用合成会话、真实接口返回值和 React 组件核对不同人员能看到的操作与公示内容。
import { randomUUID } from 'node:crypto';
import { createElement as el, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { SessionProvider } from '../src/client/lib/session';
import { PettyActions } from '../src/client/features/govflow/PettyStock';
import { useQuotaWeeks } from '../src/client/features/govflow/PettyWeeks';
import { sendPettyWeekly } from '../src/server/modules/govflow/petty';
import { setup, api, type TestContext } from './helpers';
import { setupPeople, act, type People } from './govflow-helpers';
import { stockFixture, prepareReceipt } from './govflow-stock-helpers';

let ctx: TestContext, p: People;
beforeAll(async () => {
  ctx = await setup();
  p = await setupPeople(ctx);
});
afterAll(async () => {
  await ctx.close();
});
const get = async (cookie: string, path: string) => {
  const r = await api(ctx.app, cookie, 'GET', path);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  return r.body;
};
async function render(cookie: string, page: (cache: QueryClient, user: number, store: number) => Promise<ReactNode>) {
  const session = await get(cookie, '/api/auth/me');
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  try {
    const content = await page(client, session.staff.id, session.store.id);
    return renderToStaticMarkup(el(QueryClientProvider, { client }, el(MemoryRouter, { initialEntries: ['/oa/gov?box=petty'] }, el(SessionProvider, { value: session, children: content }))));
  } finally {
    client.clear();
  }
}

it('41 经办人可改派，收货人可录实物。验收后仅经办人或授权财务可补票，冲抵后不再显示补票按钮', async () => {
  const buyer = p.cookies.gf_head!,
    receiver = p.cookies.gf_clerk2!;
  const r = await api(ctx.app, buyer, 'POST', '/api/gf/petty', { clientKey: randomUUID(), departmentId: p.deptId, supplierName: '合成文具商户', qty: 2, amountCents: 5000, items: '纸' });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const id = r.body.docId as number;
  expect((await act(ctx, p.cookies.gf_fin!, id, 2)).body.status).toBe('to_execute');
  const { payload } = await prepareReceipt(ctx, p, id, await stockFixture(ctx, p, p.deptId), 4800);
  const url = `/api/gf/petty/${id}`;
  const html = (cookie: string) =>
    render(cookie, async (cache, user, store) => {
      const doc = await get(cookie, `/api/gf/docs/${id}`);
      if (!doc.payload.acceptance && cookie === buyer) cache.setQueryData(['gf', 'delivery-options', id, user, store, doc.version], await get(cookie, url + '/delivery-options'));
      if (!doc.payload.acceptance && cookie === receiver) cache.setQueryData(['gf', 'receipt-materials', id, doc.payload.delivery.id, user, store], await get(cookie, url + '/materials'));
      return el(PettyActions, { doc, onDone: () => {} });
    });
  const assignment = await html(buyer);
  expect(assignment).toContain('改派并通知验收');
  expect(assignment).not.toContain('验收并入部门小仓');
  expect(assignment).not.toContain('petty-material');
  const form = await html(receiver);
  expect(form).toContain('验收并入部门小仓');
  // 实收物料点开弹窗才列（components/ItemPicker）：名单取到了按钮才点得开，名单里有这样东西
  const picker = /<button[^>]*data-testid="petty-material"[^>]*>/.exec(form)?.[0];
  expect(picker).toBeDefined();
  expect(picker).not.toMatch(/ disabled=/);
  expect(form).toContain('请选择物料');
  expect((await get(receiver, url + '/materials')).map((m: { name: string }) => m.name)).toContainEqual(expect.stringContaining('合成纸'));
  expect(form).not.toContain('改派并通知验收');
  expect((await api(ctx.app, receiver, 'POST', url + '/accept', payload)).status).toBe(200);
  expect(await html(buyer)).toContain('补发票');
  expect(await html(receiver)).not.toContain('补发票');
  expect((await api(ctx.app, buyer, 'POST', url + '/invoice', { clientKey: randomUUID(), invoiceNo: 'ST-CLIENT' })).status).toBe(200);
  const result = await html(buyer);
  expect(result).toContain('已冲抵，不再报销');
  expect(result).toContain('收货单');
  expect(result).not.toContain('补发票');
});

it('42 员工只显示本部门公示，内控显示跨部门的站内信统计', async () => {
  await sendPettyWeekly(ctx.sql, 'Asia/Shanghai', new Date('2027-01-04T01:00:00Z'));
  const Panel = () => useQuotaWeeks().panel;
  const view = (cookie: string) =>
    render(cookie, async (cache, user, store) => {
      cache.setQueryData(['gf', 'petty-weeks', user, store, ''], await get(cookie, '/api/gf/petty/weeks'));
      return el(Panel);
    });
  const own = await view(p.cookies.gf_clerk!);
  expect(own).toContain('合成业务部');
  expect(own).not.toContain('合成采购部');
  expect(own).toContain('站内信已发给我');
  const oversight = await view(p.cookies.gf_ic!);
  expect(oversight).toContain('合成采购部');
  expect(oversight).toContain('人 · 已读');
});
