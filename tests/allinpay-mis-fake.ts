// 仿通联云MIS（用例用，docs/ALLINPAY.md 第 7 节）：本机起一个 HTTP 服务，照《云MIS 交易接口规范 v1.1》回答——
// 验请求签名（MD5(APP_ID + BUSINESS_ID + CUST_DATA + 激活码)）、款台号与分店号；回包按同样的规矩签名（RSP_DATA 代替 CUST_DATA）。
// 我们的代码违反哪条（签名不对、金额不是 12 位、查单没带原交易日期），这里记进 violations，用例断言它是空的。
//
// 推单（100100003）怎么走由用例排队（payScript），不排就刷成：
//   · 'paid' 刷成；{ rej, cn } POS 回了不成功（REJCODE 不是 00）；{ rsp } 云MIS 的返回码（E0001 没连上、E0002 处理中……）；
//   · 'hang' 一直不回（调用方超时），之后查询看 afterHang（默认刷成了）；'bad-sign' 回包签名是坏的（其实刷成了）；
//   · 'wrong-amount' 回包金额不对（其实刷成了）；'held' 等用例 release() 才回（这期间算客人还在刷卡），回的是刷成。
// 查单（600000002）：刷成了的回成功；没有、没刷成的回 REJCODE 25（没有原交易），queryScript 排了的按它回。
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MisConfig } from '../src/server/integrations/allinpay-mis';

export type PayStep = 'paid' | 'hang' | 'bad-sign' | 'wrong-amount' | 'held' | { rej: string; cn: string } | { rsp: string; desc?: string };
export type QueryStep = 'paid' | 'none' | { rsp: string };

interface Order {
  orderNo: string;
  amount: number;
  cashId: string;
  /** paid：刷成了；failed：没刷成；pending：还在刷 */
  state: 'paid' | 'failed' | 'pending';
  ref: string;
}

export interface MisFake {
  config: MisConfig;
  calls: { businessId: string; cashId: string; cust: Record<string, string> }[];
  violations: string[];
  payScript: PayStep[];
  queryScript: QueryStep[];
  /** 'hang' 之后查询时这一笔算什么 */
  afterHang: 'paid' | 'failed';
  orders: Map<string, Order>;
  /** 放行 'held' 的那一笔 */
  release: () => void;
  /** 在线的款台（握手用） */
  online: Set<string>;
  close: () => Promise<void>;
}

const md5 = (s: string) => createHash('md5').update(s, 'utf8').digest('hex');

export async function startMisFake(): Promise<MisFake> {
  const appId = 'app_test_001';
  const storeId = 'S0001';
  const terminals = [
    { cashId: 'C01', name: '前台 POS', license: 'lic-c01-9a432306' },
    { cashId: 'C02', name: '吧台 POS', license: 'lic-c02-b93d4d0d' },
  ];
  let seq = 0;
  let held: (() => void) | null = null;
  const sockets = new Set<import('node:net').Socket>();
  const fake = {
    calls: [],
    violations: [],
    payScript: [],
    queryScript: [],
    afterHang: 'paid',
    orders: new Map(),
    online: new Set(['C01', 'C02']),
    release: () => {
      held?.();
      held = null;
    },
  } as unknown as MisFake;

  const reply = (
    res: import('node:http').ServerResponse,
    license: string,
    businessId: string,
    rspCode: string,
    data: Record<string, string> | null,
    opts: { badSign?: boolean; desc?: string } = {},
  ) => {
    const RSP_DATA = data ? JSON.stringify(data) : '';
    const body = {
      RSP_CODE: rspCode,
      RSP_DESC: opts.desc ?? (rspCode === 'Y0000' ? '调用成功' : '失败'),
      APP_ID: appId,
      BUSINESS_ID: businessId,
      RSP_DATA,
      SIGN_DATA: (opts.badSign ? md5(`x${RSP_DATA}`) : md5(`${appId}${businessId}${RSP_DATA}${license}`)).toUpperCase(),
    };
    res.writeHead(200, { 'content-type': 'application/json;charset=UTF-8' });
    res.end(JSON.stringify(body));
  };
  const paidData = (o: Order, amount = o.amount): Record<string, string> => ({
    REJCODE: '00',
    REJCODE_CN: '交易成功',
    BUSINESS_ID: '100100003',
    ORDER_NO: o.orderNo,
    AMOUNT: String(amount).padStart(12, '0'),
    ACTUALLY_AMOUNT: String(amount).padStart(12, '0'),
    REF_NO: o.ref,
    TRACE_NO: '000123',
    BATCH_NO: '000001',
    TER_ID: '10086001',
    CARDNO: '622848******1234',
    ISS_NAME: '农业银行',
    CARD_TYPE_IDENTY: '0',
    DATE: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(5, 10).replace('-', ''),
    TIME: new Date(Date.now() + 8 * 3_600_000).toISOString().slice(11, 19).replaceAll(':', ''),
    ClOUD_MIS_TRX_SSN: `SSN${o.ref}`,
  });

  const server: Server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      let b: Record<string, string>;
      try {
        b = JSON.parse(raw) as Record<string, string>;
      } catch {
        fake.violations.push('请求不是 JSON');
        return void res.writeHead(400).end();
      }
      const term = terminals.find((t) => t.cashId === b.CASH_ID);
      if (b.APP_ID !== appId || b.STORE_ID !== storeId || !term) return reply(res, term?.license ?? '', b.BUSINESS_ID ?? '', 'E0008', null, { desc: '商户信息不对' });
      if ((b.SIGN_DATA ?? '').toLowerCase() !== md5(`${b.APP_ID}${b.BUSINESS_ID}${b.CUST_DATA}${term.license}`)) {
        fake.violations.push(`签名不对：${b.BUSINESS_ID}`);
        return reply(res, term.license, b.BUSINESS_ID ?? '', 'E0013', null, { desc: '验签失败' });
      }
      const cust = b.CUST_DATA ? (JSON.parse(b.CUST_DATA) as Record<string, string>) : {};
      fake.calls.push({ businessId: b.BUSINESS_ID!, cashId: term.cashId, cust });
      if (b.BUSINESS_ID === 'CFFFFFFFF') return fake.online.has(term.cashId) ? reply(res, term.license, 'CFFFFFFFF', 'Y0000', null) : reply(res, term.license, 'CFFFFFFFF', 'E0001', null);
      if (cust.BUSINESS_ID !== b.BUSINESS_ID) fake.violations.push('CUST_DATA 里的 BUSINESS_ID 和外层不一样');
      if (!/^\d{12}$/.test(cust.AMOUNT ?? '')) fake.violations.push(`金额不是 12 位：${cust.AMOUNT}`);
      const amount = Number(cust.AMOUNT);
      if (b.BUSINESS_ID === '100100003') {
        const step = fake.payScript.shift() ?? 'paid';
        seq += 1;
        const o: Order = { orderNo: cust.ORDER_NO!, amount, cashId: term.cashId, state: 'pending', ref: `R${String(100000 + seq)}` };
        fake.orders.set(o.orderNo, o);
        if (step === 'paid') {
          o.state = 'paid';
          return reply(res, term.license, b.BUSINESS_ID, 'Y0000', paidData(o));
        }
        if (step === 'held') {
          held = () => {
            o.state = 'paid';
            reply(res, term.license, b.BUSINESS_ID!, 'Y0000', paidData(o));
          };
          return;
        }
        if (step === 'hang') {
          o.state = fake.afterHang;
          return; // 不回：调用方自己超时
        }
        if (step === 'bad-sign') {
          o.state = 'paid';
          return reply(res, term.license, b.BUSINESS_ID, 'Y0000', paidData(o), { badSign: true });
        }
        if (step === 'wrong-amount') {
          o.state = 'paid';
          return reply(res, term.license, b.BUSINESS_ID, 'Y0000', paidData(o, amount + 1));
        }
        if ('rej' in step) {
          o.state = 'failed';
          return reply(res, term.license, b.BUSINESS_ID, 'Y0000', { REJCODE: step.rej, REJCODE_CN: step.cn, ORDER_NO: o.orderNo, AMOUNT: cust.AMOUNT! });
        }
        o.state = step.rsp === 'E0002' || step.rsp === 'E0006' ? o.state : 'failed';
        return reply(res, term.license, b.BUSINESS_ID, step.rsp, null, { desc: step.desc });
      }
      if (b.BUSINESS_ID === '600000002') {
        if (!/^\d{4}$/.test(cust.ORIG_DATE ?? '')) fake.violations.push(`查单的原交易日期不对：${cust.ORIG_DATE}`);
        const step = fake.queryScript.shift();
        const o = fake.orders.get(cust.ORDER_NO ?? '');
        if (step && typeof step === 'object') return reply(res, term.license, b.BUSINESS_ID, step.rsp, null);
        if (step !== 'none' && o?.state === 'paid' && o.amount === amount) return reply(res, term.license, b.BUSINESS_ID, 'Y0000', { ...paidData(o), BUSINESS_ID: '600000002' });
        return reply(res, term.license, b.BUSINESS_ID, 'Y0000', { REJCODE: '25', REJCODE_CN: '找不到原始交易', ORDER_NO: cust.ORDER_NO ?? '', AMOUNT: cust.AMOUNT ?? '' });
      }
      fake.violations.push(`不认识的业务：${b.BUSINESS_ID}`);
      return reply(res, term.license, b.BUSINESS_ID ?? '', 'E0009', null);
    });
  });
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('close', () => sockets.delete(s));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as AddressInfo).port;
  fake.config = { url: `http://127.0.0.1:${port}/cloudMis-transaction/api/v2/process`, appId, storeId, terminals, timeouts: { pay: 1_500, query: 1_500, handshake: 800 } };
  fake.close = async () => {
    held = null;
    for (const s of sockets) s.destroy();
    await new Promise<void>((r) => server.close(() => r()));
  };
  return fake;
}
