// 通联收银宝 · 付款码收款的适配器（docs/ALLINPAY.md 第 4 节，店主 2026-12-19 TL1、TL8–TL12）：不要数据库，对着本机的仿通联服务
// （tests/allinpay-fake.ts，照《统一下单 API》回答）核对签名、回包怎么认、5 分钟的两条规矩、退款编号怎么用。
// 门店流程（扫码 → 入账 → 退回）走这个适配器的用例在 tests/allinpay-scan.test.ts。
import { generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ALLINPAY_API_BASE,
  ALLINPAY_CLOSE_AFTER_MS,
  ALLINPAY_REFUND_AFTER_MS,
  allinpaySign,
  allinpaySignContent,
  allinpayTime,
  allinpayVerify,
  createAllinpayTerminal,
  loadAllinpayConfig,
} from '../src/server/integrations/allinpay';
import { loadIntegrationsConfig, modeOf } from '../src/server/integrations/config';
import { payTerminalAdapter, type PayTerminal } from '../src/server/integrations/pay-terminal';
import { startAllinpayFake, type AllinpayFake } from './allinpay-fake';

describe('签名', () => {
  it('待签名串：除 sign 以外的非空字段按字段名排序，k=v 用 & 连（文档 3.2 的例子）；签了能验，改一个字就验不过', () => {
    const fields = { version: '11', trxid: '112094120001088317', signtype: 'RSA', randomstr: '82712208', cusid: '990581007426001', appid: '00000051', remark: '', sign: 'x' };
    expect(allinpaySignContent(fields)).toBe('appid=00000051&cusid=990581007426001&randomstr=82712208&signtype=RSA&trxid=112094120001088317&version=11');
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const sign = allinpaySign(fields, privateKey);
    expect(allinpayVerify({ ...fields, sign }, publicKey)).toBe(true);
    expect(allinpayVerify({ ...fields, sign, trxid: '112094120001088318' }, publicKey)).toBe(false);
    expect(allinpayVerify({ ...fields, sign: '' }, publicKey)).toBe(false);
    expect(allinpayVerify({ ...fields, sign: '不是 base64 的签名' }, publicKey)).toBe(false);
    // 中文按 UTF-8 签；值里的 & = 不转义（通联的示例代码就是这样拼的）
    const cn = { body: '浴场消费', appid: '1' };
    expect(allinpaySignContent(cn)).toBe('appid=1&body=浴场消费');
    expect(allinpayVerify({ ...cn, sign: allinpaySign(cn, privateKey) }, publicKey)).toBe(true);
  });

  it('通联的时间是北京时间', () => {
    expect(allinpayTime('20261219120000')?.toISOString()).toBe('2026-12-19T04:00:00.000Z');
    expect(allinpayTime('20261219003000')?.toISOString()).toBe('2026-12-18T16:30:00.000Z');
    expect(allinpayTime('')).toBeUndefined();
    expect(allinpayTime('2026-12-19')).toBeUndefined();
  });
});

describe('读环境变量（TL8）', () => {
  let dir: string;
  let base: Record<string, string>;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'yuzu-allinpay-'));
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    // 私钥用通联商户后台给的那种一行 base64（PKCS#8），公钥用 PEM：两种都要读得了
    writeFileSync(join(dir, 'private.txt'), privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64'));
    writeFileSync(join(dir, 'public.pem'), publicKey.export({ format: 'pem', type: 'spki' }));
    writeFileSync(join(dir, 'garbage.txt'), '这不是密钥');
    const ec = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    writeFileSync(join(dir, 'ec.pem'), ec.privateKey.export({ format: 'pem', type: 'pkcs8' }));
    base = {
      ALLINPAY_ENV: 'test',
      ALLINPAY_CUSID: '990581007426001',
      ALLINPAY_APPID: '00000051',
      ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'private.txt'),
      ALLINPAY_PUBLIC_KEY_PATH: join(dir, 'public.pem'),
      ALLINPAY_TERMNO: '00000001',
      ALLINPAY_DEVICE_IP: '203.0.113.9',
    };
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('一样都没配是没接通联；配齐了读得出来，地址只会是通联的两个之一', () => {
    expect(loadAllinpayConfig({}, 'dev')).toBeNull();
    const cfg = loadAllinpayConfig(base, 'dev')!;
    expect(cfg).toMatchObject({ env: 'test', apiBase: ALLINPAY_API_BASE.test, cusid: '990581007426001', appid: '00000051', orgid: null, subbranch: null });
    expect(cfg.terminfo).toEqual({ termno: '00000001', devicetype: '11', deviceip: '203.0.113.9' });
    expect(cfg.privateKey.type).toBe('private');
    expect(cfg.publicKey.type).toBe('public');
    // 密钥不会跟着配置被打印、序列化出去
    expect(JSON.stringify(cfg)).not.toMatch(/BEGIN|MII/);
    const prod = loadAllinpayConfig({ ...base, ALLINPAY_ENV: 'prod', ALLINPAY_LONGITUDE: '+114.05786', ALLINPAY_LATITUDE: '+22.543096', ALLINPAY_DEVICE_IP: '' }, 'prod')!;
    expect(prod.apiBase).toBe('https://vsp.allinpay.com/apiweb');
    expect(prod.terminfo).toEqual({ termno: '00000001', devicetype: '11', longitude: '+114.05786', latitude: '+22.543096' });
  });

  it('只配了一部分、写错的启动就报错，报错里写缺哪样', () => {
    const { ALLINPAY_TERMNO: _t, ALLINPAY_APPID: _a, ...partial } = base;
    expect(() => loadAllinpayConfig(partial, 'dev')).toThrow(/还缺 ALLINPAY_APPID、ALLINPAY_TERMNO/);
    expect(() => loadAllinpayConfig({ ALLINPAY_SUBBRANCH: '0001' }, 'dev')).toThrow(/必填的环境变量一样都没配/);
    const bad = (patch: Record<string, string>) => () => loadAllinpayConfig({ ...base, ...patch }, 'dev');
    expect(bad({ ALLINPAY_ENV: 'production' })).toThrow(/只能是 prod/);
    expect(bad({ ALLINPAY_TERMNO: '1234' })).toThrow(/8 位数字/);
    expect(bad({ ALLINPAY_DEVICE_TYPE: '99' })).toThrow(/设备类型/);
    expect(bad({ ALLINPAY_DEVICE_TYPE: '10' })).toThrow(/必须配 ALLINPAY_TERMSN/);
    expect(bad({ ALLINPAY_DEVICE_IP: '' })).toThrow(/终端位置/);
    expect(bad({ ALLINPAY_LONGITUDE: '+114.05786' })).toThrow(/要一起配/);
    expect(bad({ ALLINPAY_LONGITUDE: '114.05786', ALLINPAY_LATITUDE: '+22.543096' })).toThrow(/ALLINPAY_LONGITUDE/);
    expect(bad({ ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'missing.pem') })).toThrow(/读不到/);
    expect(bad({ ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'garbage.txt') })).toThrow(/不是能用的 RSA 私钥/);
    expect(bad({ ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'ec.pem') })).toThrow(/不是 RSA 密钥/);
    // 公钥的位置放了私钥也读得成公钥（Node 会从私钥里取公钥）——不算错；放了不是密钥的才报
    expect(bad({ ALLINPAY_PUBLIC_KEY_PATH: join(dir, 'garbage.txt') })).toThrow(/不是能用的 RSA 公钥/);
  });

  it('正式服不能连测试环境；不作数的实例、没设标识的不能连正式环境', () => {
    expect(() => loadAllinpayConfig(base, 'prod')).toThrow(/正式服不能连通联测试环境/);
    for (const instance of ['dev', 'demo', 'test', 'shadow', 'unset'] as const) {
      expect(() => loadAllinpayConfig({ ...base, ALLINPAY_ENV: 'prod' }, instance), instance).toThrow(/只能用在正式服或试用实例/);
      expect(loadAllinpayConfig(base, instance)?.env, instance).toBe('test');
    }
    expect(loadAllinpayConfig({ ...base, ALLINPAY_ENV: 'prod' }, 'prod')?.env).toBe('prod');
    expect(loadAllinpayConfig({ ...base, ALLINPAY_ENV: 'prod' }, 'trial')?.env).toBe('prod');
    expect(loadAllinpayConfig(base, 'trial')?.env).toBe('test');
  });

  it('配好通联：扫码收款是正式模式、有能用的实现；只配了微信直连的还是「等联调」；和模拟不能同时配', () => {
    const live = loadIntegrationsConfig(base, 'development', 'dev');
    expect(live.liveConfigured).toEqual(['allinpay_scan']);
    expect(modeOf(live, 'pay_terminal')).toBe('live');
    const a = payTerminalAdapter(live);
    expect(a).toMatchObject({ mode: 'live', channel: 'allinpay' });
    expect(payTerminalAdapter(live)).toBe(a);

    const wx = loadIntegrationsConfig({ WXPAY_MICRO_MCH_ID: '1', WXPAY_MICRO_APP_ID: 'wx', WXPAY_MICRO_API_KEY: 'k' }, 'development', 'dev');
    expect(modeOf(wx, 'pay_terminal')).toBe('live');
    expect(payTerminalAdapter(wx)).toBeNull();
    expect(payTerminalAdapter(loadIntegrationsConfig({}, 'development', 'dev'))).toBeNull();
    expect(() => loadIntegrationsConfig({ ...base, INTEGRATIONS_MOCK: 'true' }, 'development', 'dev')).toThrow(/不能和正式接口的密钥同时配置/);
  });
});

describe('对着仿通联', () => {
  let fake: AllinpayFake;
  let a: PayTerminal;
  let n = 0;
  const no = (prefix: 'YZP' | 'YZR') => `${prefix}261219${String((n += 1)).padStart(8, '0')}AB12CD`;
  const code = (tail = '8888') => `1345${String(Date.now()).slice(-10)}${tail}`;
  const pay = (tail?: string, amountCents = 6800, outTradeNo = no('YZP')) =>
    a.pay({ provider: 'wechat', outTradeNo, amountCents, authCode: code(tail), subject: '浴场消费' }).then((r) => ({ ...r, outTradeNo, amountCents }));
  const paths = () => fake.calls.map((c) => c.path);
  /** 把钟拨到北京时间当天中午（当天整笔退走撤销的用例不受半夜跑的影响） */
  const toNoon = () => {
    const day = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10);
    fake.advance(Date.parse(`${day}T04:00:00.000Z`) - fake.now());
  };

  beforeEach(async () => {
    fake = await startAllinpayFake();
    a = createAllinpayTerminal(fake.config);
    toNoon();
  });
  afterEach(async () => {
    expect(fake.violations).toEqual([]);
    await fake.close();
  });

  describe('收款', () => {
    it('到账：记通联的交易流水号与完成时间；请求里带终端信息、RSA 签名，不带通知地址', async () => {
      const r = await pay();
      expect(r).toMatchObject({ status: 'paid', info: { trxcode: 'VSP501', trxstatus: '0000' } });
      expect(r.providerTradeNo).toBe(fake.trx(r.outTradeNo)!.trxid);
      expect(Math.abs(r.paidAt!.getTime() - fake.now())).toBeLessThan(2000);
      const sent = fake.calls[0]!;
      expect(sent.path).toBe('/unitorder/scanqrpay');
      expect(sent.fields).toMatchObject({ version: '11', trxamt: '6800', reqsn: r.outTradeNo, body: '浴场消费', signtype: 'RSA', cusid: fake.config.cusid, appid: fake.config.appid });
      expect(JSON.parse(sent.fields.terminfo!)).toEqual({ termno: '00000001', devicetype: '11', deviceip: '203.0.113.9' });
      expect(sent.fields).not.toHaveProperty('notify_url');
      expect(sent.fields).not.toHaveProperty('orgid');
    });

    it('客人余额不足是明确没收（不算通道故障）；要输密码的先是支付中，查到第二次到账', async () => {
      const poor = await pay('0000');
      expect(poor).toMatchObject({ status: 'failed', error: '余额不足' });
      expect(poor.fault).toBeUndefined();
      const pin = await pay('1111');
      expect(pin.status).toBe('paying');
      const q = { provider: 'wechat' as const, outTradeNo: pin.outTradeNo, amountCents: pin.amountCents };
      expect((await a.query(q)).status).toBe('paying');
      expect(await a.query(q)).toMatchObject({ status: 'paid', providerTradeNo: fake.trx(pin.outTradeNo)!.trxid });
    });

    it('通联没受理（FAIL）、单号重复（3888）：明确没收，并且算通道故障', async () => {
      expect(await pay('4444')).toMatchObject({ status: 'failed', fault: true, error: expect.stringContaining('商户未开通该产品') });
      const first = await pay();
      const dup = await pay('8888', 6800, first.outTradeNo);
      expect(dup).toMatchObject({ status: 'failed', fault: true, error: expect.stringContaining('3888') });
      // 重复的那一次不把前一笔的结果认过来
      expect(dup.providerTradeNo).toBeUndefined();
    });

    it('回包没回来、请求没到、系统异常：都抛错（结果不知道）；之后查回——到了的是到账，没到的是「没有这笔」', async () => {
      const lost = no('YZP');
      await expect(pay('5555', 6800, lost)).rejects.toThrow(/没有回应/);
      expect(await a.query({ provider: 'wechat', outTradeNo: lost, amountCents: 6800 })).toMatchObject({ status: 'paid' });
      const never = no('YZP');
      await expect(pay('6666', 6800, never)).rejects.toThrow(/连不上通联/);
      expect(await a.query({ provider: 'wechat', outTradeNo: never, amountCents: 6800 })).toMatchObject({ status: 'unknown', error: '通联没有这笔交易' });
      await expect(pay('9990')).rejects.toThrow(/SYSTEMERR/);
    });

    it('回包签名不对、金额对不上、查回来的金额和这一笔不一样：都不认（抛错），不记到账（TL12）', async () => {
      await expect(pay('7777')).rejects.toThrow(/签名不对/);
      await expect(pay('8880')).rejects.toThrow(/金额.*不一样/);
      const ok = await pay();
      await expect(a.query({ provider: 'wechat', outTradeNo: ok.outTradeNo, amountCents: 6900 })).rejects.toThrow(/金额.*不一样/);
      // 另一把公钥验不过正常的回包
      const other = createAllinpayTerminal({ ...fake.config, publicKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).publicKey });
      await expect(other.query({ provider: 'wechat', outTradeNo: ok.outTradeNo, amountCents: 6800 })).rejects.toThrow(/签名不对/);
      // 我们的私钥不对：通联不受理（查询没受理是「不知道」，抛错）
      const wrongKey = createAllinpayTerminal({ ...fake.config, privateKey: generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey });
      await expect(wrongKey.query({ provider: 'wechat', outTradeNo: ok.outTradeNo, amountCents: 6800 })).rejects.toThrow(/签名错误/);
      expect(await wrongKey.pay({ provider: 'wechat', outTradeNo: no('YZP'), amountCents: 100, authCode: code(), subject: '浴场消费' })).toMatchObject({ status: 'failed', fault: true });
    });
  });

  describe('撤单（TL9）', () => {
    const closeOf = (t: { outTradeNo: string; amountCents: number }, createdAt: number) =>
      a.close({ provider: 'wechat', outTradeNo: t.outTradeNo, amountCents: t.amountCents, createdAt: new Date(createdAt) });

    it('下单不满 5 分钟不去通联撤（只告诉收银员还要等多久）；满了先查、再撤、撤完再查', async () => {
      const t = await pay('2222');
      const at = fake.now();
      const early = await closeOf(t, at);
      expect(early.closed).toBe(false);
      expect(early.error).toMatch(/下单满 5 分钟才能撤单，还要等 5 分 \d+ 秒/);
      expect(paths()).toEqual(['/unitorder/scanqrpay']);
      fake.advance(ALLINPAY_CLOSE_AFTER_MS - 1000);
      expect((await closeOf(t, at)).closed).toBe(false);
      expect(paths()).not.toContain('/tranx/close');
      fake.advance(2000);
      expect(await closeOf(t, at)).toEqual({ closed: true });
      expect(paths().slice(1)).toEqual(['/tranx/query', '/tranx/close', '/tranx/query']);
      expect(fake.calls[2]!.fields).toMatchObject({ version: '12', oldreqsn: t.outTradeNo });
      expect(fake.trx(t.outTradeNo)!.status).toBe('3088');
      // 撤掉以后查回是「没付成」
      expect((await a.query({ provider: 'wechat', outTradeNo: t.outTradeNo, amountCents: t.amountCents })).status).toBe('failed');
    });

    it('客人已经付了的不撤；通联根本没有这笔的（请求当时没到）满 5 分钟按没收处理，不调关单', async () => {
      const lost = no('YZP');
      await expect(pay('5555', 6800, lost)).rejects.toThrow();
      const at = fake.now();
      fake.advance(ALLINPAY_CLOSE_AFTER_MS + 1000);
      expect(await closeOf({ outTradeNo: lost, amountCents: 6800 }, at)).toMatchObject({ closed: false, error: expect.stringContaining('已经付了') });
      const never = no('YZP');
      expect(await closeOf({ outTradeNo: never, amountCents: 6800 }, at)).toEqual({ closed: true });
      expect(paths()).not.toContain('/tranx/close');
    });

    it('查不了的时候（通联不通）不当成撤掉了：抛错', async () => {
      const t = await pay('2222');
      const at = fake.now();
      fake.advance(ALLINPAY_CLOSE_AFTER_MS + 1000);
      fake.notFoundAsFail = true;
      await expect(closeOf({ outTradeNo: no('YZP'), amountCents: 1 }, at)).rejects.toThrow(/查询没有结果/);
      fake.notFoundAsFail = false;
      expect((await closeOf(t, at)).closed).toBe(true);
    });
  });

  describe('原路退回（TL10、TL11）', () => {
    const refundOf = (t: { outTradeNo: string; amountCents: number; providerTradeNo?: string; paidAt?: Date }, amountCents: number, outRefundNo: string, full = amountCents === t.amountCents) =>
      a.refund({
        provider: 'wechat',
        outTradeNo: t.outTradeNo,
        providerTradeNo: t.providerTradeNo ?? null,
        outRefundNo,
        amountCents,
        totalCents: t.amountCents,
        reason: '客人不要了',
        paidAt: t.paidAt ?? null,
        full,
      });
    const refundCalls = () => fake.calls.filter((c) => c.path === '/tranx/refund' || c.path === '/tranx/cancel');

    it('当天、整笔退：走撤销，当场退（不用等 5 分钟），带通联的原交易流水号', async () => {
      const t = await pay();
      expect(a.refundWaitMs!({ paidAt: t.paidAt!, full: true })).toBe(0);
      const rn = no('YZR');
      const r = await refundOf(t, 6800, rn);
      expect(r).toMatchObject({ status: 'done', providerRefundNo: fake.trx(rn)!.trxid, info: { trxcode: 'VSP502' } });
      expect(refundCalls()).toHaveLength(1);
      expect(refundCalls()[0]).toMatchObject({ path: '/tranx/cancel', fields: { reqsn: rn, trxamt: '6800', oldtrxid: t.providerTradeNo } });
      expect(refundCalls()[0]!.fields).not.toHaveProperty('oldreqsn');
      expect(refundCalls()[0]!.fields).not.toHaveProperty('reason');
    });

    it('部分退：到账不满 5 分钟不发（留在退款中），满了走退款接口', async () => {
      const t = await pay();
      expect(a.refundWaitMs!({ paidAt: t.paidAt!, full: false })).toBeGreaterThan(ALLINPAY_REFUND_AFTER_MS - 3000);
      const rn = no('YZR');
      expect(await refundOf(t, 500, rn, false)).toEqual({ status: 'pending' });
      expect(refundCalls()).toHaveLength(0);
      fake.advance(ALLINPAY_REFUND_AFTER_MS + 1000);
      expect(a.refundWaitMs!({ paidAt: t.paidAt!, full: false })).toBe(0);
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'done', info: { trxcode: 'VSP503' } });
      expect(refundCalls()).toHaveLength(1);
      expect(refundCalls()[0]).toMatchObject({ path: '/tranx/refund', fields: { reqsn: rn, trxamt: '500', oldtrxid: t.providerTradeNo } });
      // 剩下的再退一笔（另一个退款编号）：不是「整笔」，照旧走退款
      expect(await refundOf(t, 6300, no('YZR'), false)).toMatchObject({ status: 'done' });
      expect(refundCalls()[1]!.path).toBe('/tranx/refund');
      expect(fake.trx(t.outTradeNo)!.refunded).toBe(6800);
    });

    it('隔天的整笔退、离零点不到 10 分钟的整笔退：不走撤销，走退款', async () => {
      const t = await pay();
      fake.advance(24 * 3_600_000);
      expect(await refundOf(t, 6800, no('YZR'))).toMatchObject({ status: 'done' });
      expect(refundCalls()[0]!.path).toBe('/tranx/refund');

      // 北京时间 23:55 到账、当场整笔退：等满 5 分钟（那时已经是第二天）走退款
      fake.advance(11 * 3_600_000 + 55 * 60_000);
      const late = await pay();
      expect(a.refundWaitMs!({ paidAt: late.paidAt!, full: true })).toBeGreaterThan(0);
      const rn = no('YZR');
      expect(await refundOf(late, 6800, rn)).toEqual({ status: 'pending' });
      fake.advance(ALLINPAY_REFUND_AFTER_MS + 1000);
      expect(await refundOf(late, 6800, rn)).toMatchObject({ status: 'done' });
      expect(refundCalls().map((c) => c.path)).toEqual(['/tranx/refund', '/tranx/refund']);
    });

    it('「当天」是通联的日子（北京时间），不是 UTC 的：早上 8 点前后是同一天，夜里 0 点前后是两天', async () => {
      // 北京时间 07:30 到账（UTC 还是前一天 23:30），08:30 整笔退（UTC 已经是第二天）：北京时间同一天，走撤销
      fake.advance(19.5 * 3_600_000);
      const morning = await pay();
      fake.advance(3_600_000);
      expect(new Date(fake.now()).toISOString().slice(0, 10)).not.toBe(morning.paidAt!.toISOString().slice(0, 10));
      expect(await refundOf(morning, 6800, no('YZR'))).toMatchObject({ status: 'done' });
      expect(refundCalls()[0]!.path).toBe('/tranx/cancel');

      // 北京时间 23:30 到账，第二天 00:30 整笔退（UTC 是同一天的 15:30、16:30）：北京时间隔天了，走退款
      fake.advance(15 * 3_600_000);
      const night = await pay();
      fake.advance(3_600_000);
      expect(new Date(fake.now()).toISOString().slice(0, 10)).toBe(night.paidAt!.toISOString().slice(0, 10));
      expect(await refundOf(night, 6800, no('YZR'))).toMatchObject({ status: 'done' });
      expect(refundCalls()[1]!.path).toBe('/tranx/refund');
    });

    it('退成了但回包没回来：抛错（不知道）；用同一个编号再来，通联说重复，按通联那边的结果记已退——只退了一次', async () => {
      const t = await pay();
      const rn = no('YZR');
      fake.refundScript.push('lost-done');
      await expect(refundOf(t, 6800, rn)).rejects.toThrow(/没有回应/);
      expect(await refundOf(t, 6800, rn)).toMatchObject({ status: 'done', providerRefundNo: fake.trx(rn)!.trxid });
      expect(fake.trx(t.outTradeNo)!.refunded).toBe(6800);
      expect(fake.trx(`${rn}R1`)).toBeUndefined();
    });

    it('请求没到通联：抛错；再来一次才真的退。通联还在处理：留在退款中，下一次查到退成', async () => {
      const t = await pay();
      const rn = no('YZR');
      fake.refundScript.push('lost');
      await expect(refundOf(t, 6800, rn)).rejects.toThrow(/连不上通联/);
      expect(fake.trx(rn)).toBeUndefined();
      fake.refundScript.push('processing');
      expect(await refundOf(t, 6800, rn)).toMatchObject({ status: 'pending' });
      expect(await refundOf(t, 6800, rn)).toMatchObject({ status: 'done' });
      expect(fake.trx(t.outTradeNo)!.refunded).toBe(6800);
    });

    it('通联明确说没退成（余额不足）：记失败；重试时原编号不能再用，换 R1 重发', async () => {
      const t = await pay();
      fake.advance(ALLINPAY_REFUND_AFTER_MS + 1000);
      const rn = no('YZR');
      fake.refundScript.push('fail-3008');
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'failed', error: '商户余额不足' });
      expect(fake.trx(t.outTradeNo)!.refunded).toBe(0);
      // 重试：还是余额不足（R1 也失败）；再重试用 R2 退成
      fake.refundScript.push('ok', 'fail-3008');
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'failed', error: '商户余额不足' });
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'done', providerRefundNo: fake.trx(`${rn}R2`)!.trxid });
      expect(fake.trx(t.outTradeNo)!.refunded).toBe(500);
      expect([fake.trx(rn)!.status, fake.trx(`${rn}R1`)!.status, fake.trx(`${rn}R2`)!.status]).toEqual(['3008', '3008', '0000']);
      // 已经退成以后再来：照通联那边的结果，不再多退
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'done' });
      expect(fake.trx(`${rn}R3`)).toBeUndefined();
      expect(fake.trx(t.outTradeNo)!.refunded).toBe(500);
    });

    it('退款繁忙（3024）：留在退款中，下一次自动换编号再发', async () => {
      const t = await pay();
      fake.advance(ALLINPAY_REFUND_AFTER_MS + 1000);
      const rn = no('YZR');
      fake.refundScript.push('busy-3024');
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'pending' });
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'done' });
      expect(fake.trx(`${rn}R1`)!.status).toBe('0000');
    });

    it('撤销异常（3089，可能已经动了钱）：记失败并写明先核对；重试也不换编号、不再发', async () => {
      const t = await pay();
      const rn = no('YZR');
      fake.refundScript.push('fail-3089');
      const r = await refundOf(t, 6800, rn);
      expect(r).toMatchObject({ status: 'failed', error: expect.stringContaining('3089') });
      const before = refundCalls().length;
      expect(await refundOf(t, 6800, rn)).toMatchObject({ status: 'failed', error: expect.stringContaining('别再重试') });
      // 重试只多了一次「撞编号」的请求，没有换编号重发
      expect(refundCalls().length).toBe(before + 1);
      expect(fake.trx(`${rn}R1`)).toBeUndefined();
    });

    it('通联没受理（FAIL）、那边也没有这笔退款：记失败；编号没被占用，重试照原编号发', async () => {
      const t = await pay();
      const rn = no('YZR');
      fake.refundScript.push('reject');
      expect(await refundOf(t, 6800, rn)).toMatchObject({ status: 'failed', error: expect.stringContaining('请求频繁') });
      expect(await refundOf(t, 6800, rn)).toMatchObject({ status: 'done', providerRefundNo: fake.trx(rn)!.trxid });
    });

    it('被拒以后查不了通联那边有没有这笔（查询也不通）：抛错，不记失败', async () => {
      const t = await pay();
      const rn = no('YZR');
      fake.refundScript.push('reject');
      fake.notFoundAsFail = true;
      await expect(refundOf(t, 6800, rn)).rejects.toThrow(/查询没有结果/);
    });

    it('退款编号在通联那边是别的金额（不是这一笔）：不认，抛错', async () => {
      const t = await pay();
      fake.advance(ALLINPAY_REFUND_AFTER_MS + 1000);
      const rn = no('YZR');
      expect(await refundOf(t, 500, rn, false)).toMatchObject({ status: 'done' });
      await expect(refundOf(t, 700, rn, false)).rejects.toThrow(/金额.*不一样/);
    });
  });
});
