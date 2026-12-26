// 费用报销、备用金集成用例共用的两步。都走接口，成没成由用例自己核对。

import { randomUUID } from 'node:crypto';
import { api, type TestContext } from './helpers';

/** 登记一张报销单：没另写的按公司付款、办公用、开收据、不含税 */
export const postClaim = (ctx: TestContext, cookie: string, body: Record<string, unknown>) =>
  api(ctx.app, cookie, 'POST', '/api/erp/expenses', { clientKey: randomUUID(), purpose: '办公', paySource: 'company', invoiceType: 'receipt', taxRateBp: 0, ...body });

/** 登记一笔备用金打款：没另写的按微信转账 */
export const postAdvance = (ctx: TestContext, cookie: string, body: Record<string, unknown>) =>
  api(ctx.app, cookie, 'POST', '/api/erp/petty/advances', { clientKey: randomUUID(), method: 'wechat', evidence: '转账尾号 0001', ...body });
