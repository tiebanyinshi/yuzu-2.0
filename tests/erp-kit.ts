// 费用报销、备用金集成用例共用的两步。都走接口，成没成由用例自己核对。

import { randomBytes, randomUUID } from 'node:crypto';
import { api, type TestContext } from './helpers';

/** 登记一张报销单：没另写的按公司付款、办公用、开收据、不含税 */
export const postClaim = (ctx: TestContext, cookie: string, body: Record<string, unknown>) =>
  api(ctx.app, cookie, 'POST', '/api/erp/expenses', { clientKey: randomUUID(), purpose: '办公', paySource: 'company', invoiceType: 'receipt', taxRateBp: 0, ...body });

/** 登记一笔备用金打款：没另写的按微信转账 */
export const postAdvance = (ctx: TestContext, cookie: string, body: Record<string, unknown>) =>
  api(ctx.app, cookie, 'POST', '/api/erp/petty/advances', { clientKey: randomUUID(), method: 'wechat', evidence: '转账尾号 0001', ...body });

/** 传一张报价截图（店主 2027-01-02，JD6），返回图片编号：登记报价时随单附上，或补附到已登记的报价；每次一张不同的图 */
export async function quoteImage(ctx: TestContext, cookie: string): Promise<number> {
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(64)]).toString('base64');
  const r = await api(ctx.app, cookie, 'POST', '/api/purchase-sourcing/quote-images', { mime: 'image/png', data: png });
  if (r.status !== 201) throw new Error(`上传报价截图没成功：${JSON.stringify(r.body)}`);
  return r.body.id;
}
