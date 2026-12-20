// 通联云MIS 适配器（docs/ALLINPAY.md 第 7 节，店主 2026-12-19 TL2）：签名照文档附录 1 的例子算、读配置的规矩、
// 回包怎么认（刷成、明确没刷、不知道）。对着本机的仿云MIS（tests/allinpay-mis-fake.ts）跑，不要数据库。
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createAllinpayMis, loadAllinpayMisConfig, misSign, misTime, type PosTerminalAdapter } from '../src/server/integrations/allinpay-mis';
import { startMisFake, type MisFake } from './allinpay-mis-fake';

describe('签名（附录 1）', () => {
  it('照文档的例子：MD5(APP_ID + BUSINESS_ID + CUST_DATA + 激活码)', () => {
    const cust = '{"BUSINESS_ID":"100000003","AMOUNT":"000000000002","ORDER_NO":"123123213"}';
    expect(misSign('app_id_001', '100000003', cust, '9a432306-b93d-4d0d-aa7d-ac2bb89dee25-20200208002855')).toBe('e2c6637abe8ea3cbb5ec64246c2ff82e');
  });
});

describe('POS 回来的日期时间（北京时间、没有年份）', () => {
  it('同一年里照北京时间换算', () => {
    const now = Date.UTC(2026, 11, 19, 6, 0, 0); // 北京 14:00
    expect(misTime('1219', '135959', now)?.toISOString()).toBe('2026-12-19T05:59:59.000Z');
  });
  it('元旦收到 12 月 31 日的：算去年', () => {
    const now = Date.UTC(2026, 11, 31, 16, 1, 0); // 北京 2027-01-01 00:01
    expect(misTime('1231', '235930', now)?.toISOString()).toBe('2026-12-31T15:59:30.000Z');
    expect(misTime('0101', '000010', now)?.toISOString()).toBe('2026-12-31T16:00:10.000Z');
  });
  it('写错的不认', () => {
    expect(misTime('12', '1200', Date.now())).toBeUndefined();
    expect(misTime(undefined, undefined, Date.now())).toBeUndefined();
  });
});

describe('读配置', () => {
  const dir = mkdtempSync(join(tmpdir(), 'yuzu-mis-'));
  const file = (name: string, body: string) => {
    const p = join(dir, name);
    writeFileSync(p, body);
    return p;
  };
  const good = file('ok.json', JSON.stringify([{ cashId: 'C01', name: '前台 POS', license: 'secret-licence-01' }]));
  const env = (extra: Record<string, string> = {}) => ({ ALLINPAY_MIS_APP_ID: 'app01', ALLINPAY_MIS_STORE_ID: 'S01', ALLINPAY_MIS_TERMINALS_FILE: good, ...extra });

  it('一样都没配：没接 POS 推单', () => {
    expect(loadAllinpayMisConfig({}, 'prod')).toBeNull();
  });
  it('只配了一部分：启动就报，说缺哪几样', () => {
    expect(() => loadAllinpayMisConfig({ ALLINPAY_MIS_APP_ID: 'app01' }, 'prod')).toThrow(/ALLINPAY_MIS_STORE_ID、ALLINPAY_MIS_TERMINALS_FILE/);
  });
  it('只有生产环境：开发、演示、影子实例不许配', () => {
    for (const inst of ['dev', 'demo', 'shadow', 'test'] as const) expect(() => loadAllinpayMisConfig(env(), inst)).toThrow(/只能配在正式服或试用实例/);
    expect(loadAllinpayMisConfig(env(), 'trial')?.terminals).toEqual([{ cashId: 'C01', name: '前台 POS', license: 'secret-licence-01' }]);
    expect(loadAllinpayMisConfig(env(), 'prod')?.url).toBe('https://cloudmiscash.allinpay.com/cloudMis-transaction/api/v2/process');
  });
  it('款台文件读不到、不是 JSON：报错里不带文件内容（有激活码）', () => {
    const bad = file('bad.json', '{secret-licence-02');
    expect(() => loadAllinpayMisConfig(env({ ALLINPAY_MIS_TERMINALS_FILE: bad }), 'prod')).toThrow(/读不到或不是 JSON/);
    try {
      loadAllinpayMisConfig(env({ ALLINPAY_MIS_TERMINALS_FILE: bad }), 'prod');
    } catch (e) {
      expect(String(e)).not.toContain('secret-licence-02');
    }
    expect(() => loadAllinpayMisConfig(env({ ALLINPAY_MIS_TERMINALS_FILE: join(dir, 'missing.json') }), 'prod')).toThrow(/读不到/);
  });
  it('款台写错：空列表、款台号重复、没写激活码', () => {
    const t = (v: unknown) => loadAllinpayMisConfig(env({ ALLINPAY_MIS_TERMINALS_FILE: file(`t${Math.random()}.json`, JSON.stringify(v)) }), 'prod');
    expect(() => t([])).toThrow(/至少一台 POS/);
    expect(() =>
      t([
        { cashId: 'C01', name: 'A', license: 'x' },
        { cashId: 'C01', name: 'B', license: 'y' },
      ]),
    ).toThrow(/写了两次/);
    expect(() => t([{ cashId: 'C01', name: 'A' }])).toThrow(/激活码/);
    expect(() => t([{ cashId: 'C 01', name: 'A', license: 'x' }])).toThrow(/款台号/);
  });
});

describe('对着仿云MIS', () => {
  let fake: MisFake;
  let a: PosTerminalAdapter;
  const order = (n: number) => `YZP261219${String(n).padStart(8, '0')}ABCDEF`;
  beforeAll(async () => {
    fake = await startMisFake();
    a = createAllinpayMis(fake.config);
  });
  afterAll(async () => fake?.close());
  beforeEach(() => {
    fake.calls.length = 0;
    fake.payScript.length = 0;
    fake.queryScript.length = 0;
    fake.afterHang = 'paid';
  });

  it('刷成：参考号、到账时间、凭证（卡号只留后四位）；请求签名对、金额 12 位', async () => {
    const r = await a.pay({ cashId: 'C01', orderNo: order(1), amountCents: 12345 });
    expect(r.status).toBe('paid');
    expect(r.providerTradeNo).toMatch(/^R\d+$/);
    expect(r.paidAt).toBeInstanceOf(Date);
    expect(r.detail).toMatchObject({ cardTail: '1234', traceNo: '000123', batchNo: '000001', terId: '10086001', issuer: '农业银行', cardKind: 'debit' });
    expect(JSON.stringify(r)).not.toContain('622848');
    expect(fake.calls[0]).toMatchObject({ businessId: '100100003', cashId: 'C01', cust: { AMOUNT: '000000012345', ORDER_NO: order(1) } });
    expect(fake.violations).toEqual([]);
  });

  it('POS 没连上（E0001）：明确没刷，算通道故障；处理中（E0002）、超时（E0006）、系统故障：不知道', async () => {
    fake.payScript.push({ rsp: 'E0001', desc: '终端绑定失败' });
    const r = await a.pay({ cashId: 'C01', orderNo: order(2), amountCents: 100 });
    expect(r).toMatchObject({ status: 'failed', fault: true });
    expect(r.error).toContain('POS 没连上');
    for (const rsp of ['E0002', 'E0006', 'E0007', 'E00FF']) {
      fake.payScript.push({ rsp });
      await expect(a.pay({ cashId: 'C01', orderNo: order(3), amountCents: 100 })).rejects.toThrow(rsp);
    }
  });

  it('POS 上没刷成（卡被拒、余额不足）：明确失败；交易超时（98）这类不能断定的：不知道', async () => {
    fake.payScript.push({ rej: '51', cn: '余额不足' });
    expect(await a.pay({ cashId: 'C01', orderNo: order(4), amountCents: 100 })).toMatchObject({ status: 'failed', error: 'POS 上没刷成：余额不足' });
    fake.payScript.push({ rej: '98', cn: '交易超时' });
    await expect(a.pay({ cashId: 'C01', orderNo: order(5), amountCents: 100 })).rejects.toThrow(/没有确定的结果/);
  });

  it('回包签名不对、金额对不上：不认（不知道），不记成刷成', async () => {
    fake.payScript.push('bad-sign');
    await expect(a.pay({ cashId: 'C01', orderNo: order(6), amountCents: 100 })).rejects.toThrow(/签名不对/);
    fake.payScript.push('wrong-amount');
    await expect(a.pay({ cashId: 'C01', orderNo: order(7), amountCents: 100 })).rejects.toThrow(/金额/);
  });

  it('等不到回包：按超时抛（不知道）', async () => {
    fake.payScript.push('hang');
    await expect(a.pay({ cashId: 'C01', orderNo: order(8), amountCents: 100 })).rejects.toThrow(/没有回应/);
  });

  it('查单：刷成了的回成功；查不到、没刷成的都回不知道（文档没给返回码表，不改状态）；带原交易日期', async () => {
    fake.payScript.push('hang');
    await expect(a.pay({ cashId: 'C02', orderNo: order(9), amountCents: 500 })).rejects.toThrow();
    const q = await a.query({ cashId: 'C02', orderNo: order(9), amountCents: 500, createdAt: new Date() });
    expect(q).toMatchObject({ status: 'paid' });
    // 查不到刷成的：回「不知道」（不改状态），调用本身算回了话
    expect(await a.query({ cashId: 'C02', orderNo: order(99), amountCents: 500, createdAt: new Date() })).toMatchObject({
      status: 'unknown',
      error: expect.stringMatching(/查不到刷成的这一笔（25）/),
      info: { rejCode: '25' },
    });
    fake.queryScript.push({ rsp: 'E0030' });
    await expect(a.query({ cashId: 'C02', orderNo: order(9), amountCents: 500, createdAt: new Date() })).rejects.toThrow(/E0030/);
    expect(fake.violations).toEqual([]);
  });

  it('握手：在线的通，不在线的不通', async () => {
    expect(await a.handshake('C01')).toBe(true);
    fake.online.delete('C02');
    expect(await a.handshake('C02')).toBe(false);
    fake.online.add('C02');
  });

  it('配置里没有的款台：直接报错，不发请求', async () => {
    await expect(a.pay({ cashId: 'C09', orderNo: order(10), amountCents: 100 })).rejects.toThrow(/没有款台号 C09/);
    expect(fake.calls).toEqual([]);
  });
});
