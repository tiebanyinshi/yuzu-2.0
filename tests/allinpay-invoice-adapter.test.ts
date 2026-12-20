// 通联全电发票的适配器（docs/ALLINPAY.md 第 13 节，店主 2026-12-19 TL28、TL34）：不要数据库，对着本机的仿通联发票服务
// （tests/allinpay-invoice-fake.ts）核对读配置、签名、回包怎么认（没受理 / 不知道）、单号唯一、1 分钟后才查得到、下载与冲红。
// 交、查、冲红、印码走这个适配器的门店流程在 tests/einvoice-allinpay.test.ts。
import { createSign, generateKeyPairSync } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { allinpaySignContent, type AllinpayConfig } from '../src/server/integrations/allinpay';
import { ALLINPAY_INVOICE_API_BASE, centsOfYuan, createAllinpayInvoiceApi, InvoiceRefused, loadAllinpayInvoiceConfig, yuanText, type InvoiceLine } from '../src/server/integrations/allinpay-invoice';
import { loadIntegrationsConfig, LIVE_ENV } from '../src/server/integrations/config';
import { startAllinpayInvoiceFake, type AllinpayInvoiceFake } from './allinpay-invoice-fake';

const line = (amountCents: number): InvoiceLine => ({ goodsName: '洗浴服务', taxCode: '3070599000000000000', ratePermyriad: 600, policyCode: null, unit: '次', amountCents });
const person = { type: 'INDIVIDUAL' as const, name: '王先生', taxNo: '', email: '', phone: '' };
let seq = 0;
const orderNo = () => `YZI261219${String(Date.now()).slice(-8)}${String((seq += 1)).padStart(6, '0')}`;

describe('金额', () => {
  it('分 ↔ 元：只认整数或最多两位小数', () => {
    expect(yuanText(29_900)).toBe('299.00');
    expect(yuanText(5)).toBe('0.05');
    expect(centsOfYuan('299.00')).toBe(29_900);
    expect(centsOfYuan('12.5')).toBe(1_250);
    expect(centsOfYuan('7')).toBe(700);
    for (const bad of ['', '1.234', '-1.00', '1e3', '¥1.00', undefined]) expect(centsOfYuan(bad), String(bad)).toBeNull();
  });
});

describe('读环境变量（TL34）', () => {
  const store = { env: 'test', cusid: '990440148166000', appid: '00000051', orgid: null, privateKey: {}, publicKey: {} } as unknown as AllinpayConfig;
  it('没写 ALLINPAY_EINVOICE 是不接；只认 on；写了 on 要有门店收银那套通联参数；地址只跟着 ALLINPAY_ENV 走', () => {
    expect(loadAllinpayInvoiceConfig({}, store)).toBeNull();
    expect(() => loadAllinpayInvoiceConfig({ ALLINPAY_EINVOICE: 'yes' }, store)).toThrow(/只能写 on/);
    expect(() => loadAllinpayInvoiceConfig({ ALLINPAY_EINVOICE: 'on' }, null)).toThrow(/门店收银那套通联参数/);
    expect(loadAllinpayInvoiceConfig({ ALLINPAY_EINVOICE: 'on' }, store)).toMatchObject({ env: 'test', apiBase: ALLINPAY_INVOICE_API_BASE.test, cusid: '990440148166000' });
    expect(loadAllinpayInvoiceConfig({ ALLINPAY_EINVOICE: 'on' }, { ...store, env: 'prod' })!.apiBase).toBe('https://cus.allinpay.com/cusapi/tlinvoice');
    expect(LIVE_ENV.allinpay_einvoice!.vars).toContain('ALLINPAY_EINVOICE');
  });

  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'yuzu-einvoice-'));
    const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    writeFileSync(join(dir, 'private.pem'), privateKey.export({ format: 'pem', type: 'pkcs8' }));
    writeFileSync(join(dir, 'public.pem'), publicKey.export({ format: 'pem', type: 'spki' }));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it('和门店收银一起读：配齐了是「已配置」，写了 on 但通联参数没配启动就报错', () => {
    const base = {
      ALLINPAY_ENV: 'test',
      ALLINPAY_CUSID: '990440148166000',
      ALLINPAY_APPID: '00000051',
      ALLINPAY_PRIVATE_KEY_PATH: join(dir, 'private.pem'),
      ALLINPAY_PUBLIC_KEY_PATH: join(dir, 'public.pem'),
      ALLINPAY_TERMNO: '00000001',
      ALLINPAY_DEVICE_IP: '203.0.113.9',
    };
    const off = loadIntegrationsConfig(base, 'development', 'dev');
    expect(off.allinpayInvoice).toBeNull();
    expect(off.liveConfigured).not.toContain('allinpay_einvoice');
    const on = loadIntegrationsConfig({ ...base, ALLINPAY_EINVOICE: 'on' }, 'development', 'dev');
    expect(on.liveConfigured).toContain('allinpay_einvoice');
    expect(on.allinpayInvoice).toMatchObject({ env: 'test', apiBase: ALLINPAY_INVOICE_API_BASE.test });
    expect(JSON.stringify(on.allinpayInvoice)).not.toMatch(/BEGIN|MII/);
    expect(() => loadIntegrationsConfig({ ALLINPAY_EINVOICE: 'on' }, 'development', 'dev')).toThrow(/门店收银那套通联参数/);
  });
});

describe('对着仿通联', () => {
  let fake: AllinpayInvoiceFake;
  beforeAll(async () => {
    fake = await startAllinpayInvoiceFake({ timeoutMs: 800 });
  });
  afterAll(() => fake.close());

  it('开具：交上去回申请单号；单号重复是「没受理」；1 分钟内按单号查不到、之后查得到；开好以后有发票号码、能下 PDF', async () => {
    const api = createAllinpayInvoiceApi(fake.config);
    const no = orderNo();
    const { applyId } = await api.issue({
      orderNo: no,
      amountCents: 12_350,
      lines: [line(12_350)],
      title: { type: 'ORGANIZATION', name: '某某公司', taxNo: '91440300MA5XXXXX1A', email: 'a@b.cn', phone: '' },
      special: true,
      remark: '',
    });
    expect(applyId).toMatch(/^ait\d+$/);
    const sent = fake.calls.at(-1)!.fields;
    expect(sent).toMatchObject({ amt: '123.50', fapiaobilltype: 'VAT_FAPIAO', version: '11', signtype: 'RSA', cusid: fake.config.cusid });
    expect(sent.remark).toBeUndefined();
    await expect(api.issue({ orderNo: no, amountCents: 12_350, lines: [line(12_350)], title: person, special: false, remark: '' })).rejects.toBeInstanceOf(InvoiceRefused);
    expect(await api.status({ orderNo: no })).toEqual({ status: 'none', error: '' });
    fake.advance(61_000);
    expect((await api.status({ orderNo: no })).status).toBe('ISSUE_ACCEPTED');
    fake.settle(applyId);
    const d = await api.detail({ applyId });
    expect(d).toMatchObject({ status: 'ISSUED', applyId, totalCents: 12_350, billType: 'VAT_FAPIAO', title: { type: 'ORGANIZATION', name: '某某公司', taxNo: '91440300MA5XXXXX1A', email: 'a@b.cn' } });
    expect(d.invoiceNo).toBe(fake.invoice(applyId)!.invoiceNo);
    const pdf = await api.download(applyId);
    expect(pdf.subarray(0, 4).toString('latin1')).toBe('%PDF');
    fake.downloadFailures = 1;
    await expect(api.download(applyId)).rejects.toThrow(/HTTP 503/);
    // 冲红：受理以后再冲是「没受理」
    await api.reverse(applyId);
    expect((await api.status({ applyId })).status).toBe('REVERSE_ACCEPTED');
    await expect(api.reverse(applyId)).rejects.toBeInstanceOf(InvoiceRefused);
    expect(fake.violations).toEqual([]);
  });

  it('开票码：回 https 链接和申请单号；客人扫了以后查得到抬头', async () => {
    const api = createAllinpayInvoiceApi(fake.config);
    const no = `YZQ261219${String(Date.now()).slice(-6)}${String((seq += 1)).padStart(5, '0')}`;
    const r = await api.qr({ orderNo: no, amountCents: 49_900, lines: [line(49_900)], remark: '柚子' });
    expect(r.qrUrl).toMatch(/^https:\/\//);
    expect((await api.status({ applyId: r.applyId })).status).toBe('scan');
    fake.customerScan(r.applyId, { type: 'INDIVIDUAL', name: '李女士', phone: '13800000000' });
    expect(await api.detail({ applyId: r.applyId })).toMatchObject({ status: 'ISSUED', totalCents: 49_900, title: { type: 'INDIVIDUAL', name: '李女士', phone: '13800000000' } });
    expect((await api.openStatus()).opened).toBe(true);
    fake.openCode = '1';
    expect((await api.openStatus()).opened).toBe(false);
  });

  it('不知道结果的不当「没受理」：连不上、超时、回包签名不对都抛普通的错', async () => {
    const api = createAllinpayInvoiceApi(fake.config);
    fake.issueScript.push('lost');
    const lost = api.issue({ orderNo: orderNo(), amountCents: 100, lines: [line(100)], title: person, special: false, remark: '' });
    await expect(lost).rejects.toThrow(/连不上通联/);
    await expect(lost).rejects.not.toBeInstanceOf(InvoiceRefused);
    fake.issueScript.push('lost-done');
    await expect(api.issue({ orderNo: orderNo(), amountCents: 100, lines: [line(100)], title: person, special: false, remark: '' })).rejects.toThrow(/没有回应/);
    // 回包验签用的不是通联的公钥：不认这个结果
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const wrong = createAllinpayInvoiceApi({ ...fake.config, publicKey: other.publicKey });
    const bad = wrong.issue({ orderNo: orderNo(), amountCents: 100, lines: [line(100)], title: person, special: false, remark: '' });
    await expect(bad).rejects.toThrow(/签名不对/);
    await expect(bad).rejects.not.toBeInstanceOf(InvoiceRefused);
    // 请求签名不对：通联回 SIGNAUTHERR，是明确没受理
    const badKey = createAllinpayInvoiceApi({ ...fake.config, privateKey: other.privateKey });
    await expect(badKey.status({ applyId: 'x' })).rejects.toBeInstanceOf(InvoiceRefused);
  });
});

describe('回包里的数字', () => {
  // 通联的回包可能把金额写成 JSON 数字（12.50）：签名按原文算，读成 12.5 就验不过
  let server: Server;
  let base: string;
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  beforeAll(async () => {
    server = createServer((_req, res) => {
      const fields = {
        retcode: 'SUCCESS',
        cusid: '990440148166000',
        applyid: 'ait1',
        status: 'ISSUED',
        errmsg: '无',
        fapiaono: '26440000000000000001',
        totalamt: '12.50',
        fapiaobilltype: 'COMM_FAPIAO',
      };
      const sign = createSign('RSA-SHA1').update(allinpaySignContent(fields), 'utf8').sign(keys.privateKey, 'base64');
      // totalamt 写成数字 12.50（不加引号）
      const json = JSON.stringify({ ...fields, sign }).replace('"totalamt":"12.50"', '"totalamt":12.50');
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(json);
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/tlinvoice`;
  });
  afterAll(() => new Promise<void>((r) => server.close(() => r())));

  it('数字按原文验签、按原文读金额', async () => {
    const api = createAllinpayInvoiceApi({ env: 'test', apiBase: base, cusid: '990440148166000', appid: '00000051', orgid: null, privateKey: merchant.privateKey, publicKey: keys.publicKey });
    expect(await api.detail({ applyId: 'ait1' })).toMatchObject({ status: 'ISSUED', totalCents: 1_250, invoiceNo: '26440000000000000001', error: '' });
  });
});
