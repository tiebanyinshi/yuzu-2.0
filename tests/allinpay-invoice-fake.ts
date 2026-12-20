// 仿通联全电发票（用例用，docs/ALLINPAY.md 第 13 节）：本机起一个 HTTP 服务，照《电子发票能力服务》2.5 节的规矩回答——
// 验请求签名（商户公钥）、回包签名（「通联」私钥）、本店单号唯一（重复回 FAIL）、金额与商品行合计对得上、抬头齐全、
// 开具后 1 分钟内按单号查不到（文档：发起开具后 1 分钟可查）、只有已开的能冲红、能下载。我们的代码违反哪条，记进 violations（用例断言它是空的）。
//
// 开具、冲红怎么走由用例排队（issueScript、reverseScript），不排就受理；受理了的由用例 settle() 推到开好 / 冲好（或失败）。
// 小票上的码：generateInvoiceQR 记成「客人还没扫」（scan），用例 customerScan() 仿客人扫码开好。
import { createSign, createVerify, generateKeyPairSync, type KeyObject } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { allinpaySignContent } from '../src/server/integrations/allinpay';
import type { AllinpayInvoiceConfig } from '../src/server/integrations/allinpay-invoice';
import { mockPdf } from '../src/server/integrations/mock-pdf';

type Fields = Record<string, string>;

export type IssueStep =
  /** 受理（ISSUE_ACCEPTED），settle 以后开好 */
  | 'ok'
  /** 请求没到通联（连接断了，也没有这张） */
  | 'lost'
  /** 受理了，但回包发不回来 */
  | 'lost-done'
  /** 没受理（retcode FAIL），不留记录 */
  | 'reject'
  /** 受理了，settle 以后开失败（ISSUE_FAILED） */
  | 'fail-later';

export type ReverseStep = 'ok' | 'reject' | 'lost-done' | 'fail-later';

export interface FakeInvoice {
  applyId: string;
  orderNo: string;
  kind: 'issue' | 'qr';
  amountCents: number;
  status: string;
  error: string;
  invoiceNo: string;
  title: Record<string, string> | null;
  billType: string;
  createdAt: number;
  /** settle 以后变成什么 */
  next: 'ISSUED' | 'ISSUE_FAILED' | 'REVERSED' | 'REVERSE_FAILED' | null;
  prodcode: unknown;
}

export interface AllinpayInvoiceFake {
  config: AllinpayInvoiceConfig;
  advance(ms: number): void;
  now(): number;
  calls: { path: string; fields: Fields }[];
  violations: string[];
  issueScript: IssueStep[];
  reverseScript: ReverseStep[];
  /** 开通状态（2.5.2）回的 code：0 已开通 */
  openCode: string;
  invoice(applyIdOrOrderNo: string): FakeInvoice | undefined;
  all(): FakeInvoice[];
  /** 受理了的推到下一步（开好 / 开失败 / 冲好 / 冲红失败） */
  settle(applyId?: string): void;
  /** 客人扫小票上的码、填抬头开好 */
  customerScan(applyId: string, title: Record<string, string>): void;
  /** 在好老板 APP 里冲红（柚子不知道） */
  reverseInApp(applyId: string): void;
  /** 下载发票文件失败几次 */
  downloadFailures: number;
  /** 这些申请单号、本店单号的请求一律回 HTTP 500（仿一张一直查不成的） */
  failFor: Set<string>;
  close(): Promise<void>;
}

const RATES = new Set([0, 100, 150, 300, 500, 600, 900, 1000, 1100, 1300, 1600, 1700]);

const centsOf = (s: string) => {
  const m = /^(\d+)\.(\d{2})$/.exec(s);
  return m ? Number(m[1]) * 100 + Number(m[2]) : null;
};
const yuan = (c: number) => `${Math.trunc(c / 100)}.${String(c % 100).padStart(2, '0')}`;

export async function startAllinpayInvoiceFake(opts: { timeoutMs?: number } = {}): Promise<AllinpayInvoiceFake> {
  const merchant = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const platform = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const cusid = '990440148166000';
  const appid = '00000051';
  let offset = 0;
  const now = () => Date.now() + offset;
  const invoices = new Map<string, FakeInvoice>();
  const byOrder = new Map<string, FakeInvoice>();
  const calls: AllinpayInvoiceFake['calls'] = [];
  const violations: string[] = [];
  const issueScript: IssueStep[] = [];
  const reverseScript: ReverseStep[] = [];
  const state = { openCode: '0', downloadFailures: 0 };
  let seq = 0;
  const nextApplyId = () => `ait${String((seq += 1)).padStart(12, '0')}`;
  let invoiceSeq = 0;
  const nextInvoiceNo = () => `2644${String(Date.now()).slice(-8)}${String((invoiceSeq += 1)).padStart(8, '0')}`;

  /** 回包：嵌套的对象、数组原样放进 JSON，签名时按紧凑 JSON 串算（和适配器的约定一样，联调时核对） */
  const ok = (f: Record<string, unknown>) => {
    const flat: Fields = {};
    const body: Record<string, unknown> = { retcode: 'SUCCESS', cusid, appid, randomstr: String(Math.random()).slice(2, 12), ...f };
    for (const [k, v] of Object.entries(body)) if (v !== undefined && v !== null) flat[k] = typeof v === 'string' ? v : JSON.stringify(v);
    body.sign = createSign('RSA-SHA1')
      .update(allinpaySignContent(flat), 'utf8')
      .sign(platform.privateKey as KeyObject, 'base64');
    return body;
  };
  const rejected = (retmsg: string) => ({ retcode: 'FAIL', retmsg });

  const parseLines = (f: Fields, amountCents: number): { ok: true; lines: unknown } | { ok: false; why: string } => {
    let lines: { goodsname?: string; taxcode?: string; rate?: number; samt?: number; quantity?: number; discount?: number; policycode?: number }[];
    try {
      lines = JSON.parse(f.prodcode ?? '');
    } catch {
      return { ok: false, why: 'prodcode 不是 JSON 数组' };
    }
    if (!Array.isArray(lines) || !lines.length || lines.length > 8) return { ok: false, why: 'prodcode 要 1–8 行' };
    let sum = 0;
    for (const l of lines) {
      if (!l.goodsname || l.goodsname.length > 128) return { ok: false, why: '商品名称不对' };
      if (!/^\d{19}$/.test(l.taxcode ?? '')) return { ok: false, why: '税收分类编码不对' };
      if (!RATES.has(l.rate ?? -1)) return { ok: false, why: '税率不对' };
      if (typeof l.samt !== 'number' || l.samt <= 0) return { ok: false, why: '单行金额不对' };
      if (l.discount !== 0) return { ok: false, why: 'discount 要填' };
      if ((l.policycode === 3 || l.policycode === 4) && l.rate !== 0) violations.push('免税、不征税的行税率不是 0');
      sum += Math.round(l.samt * 100);
    }
    if (sum !== amountCents) return { ok: false, why: `商品行合计 ${yuan(sum)} 与金额 ${yuan(amountCents)} 不一致` };
    return { ok: true, lines };
  };

  const statusFields = (i: FakeInvoice) => ({ applyid: i.applyId, status: i.status, errmsg: i.error || '无' });

  const failFor = new Set<string>();
  const handle = (path: string, f: Fields): Record<string, unknown> | null | 'hang' | 'http500' => {
    const verify = createVerify('RSA-SHA1').update(allinpaySignContent(f), 'utf8');
    if (!f.sign || !verify.verify(merchant.publicKey, f.sign, 'base64')) return { retcode: 'SIGNAUTHERR', retmsg: '签名错误' };
    if (f.cusid !== cusid || f.appid !== appid || f.signtype !== 'RSA' || !f.randomstr) return { retcode: 'PARAMERR', retmsg: '参数错误' };
    const name = path.replace(/^\/tlinvoice\//, '');
    if ((f.applyid && failFor.has(f.applyid)) || (f.cusorderid && failFor.has(f.cusorderid))) return 'http500';

    if (name === 'getInvoiceOpenStatus') return ok({ code: state.openCode, message: state.openCode === '0' ? '已开通' : '未开通' });

    if (name === 'openInvoiceBasic' || name === 'generateInvoiceQR') {
      const qr = name === 'generateInvoiceQR';
      const step: IssueStep = qr ? 'ok' : (issueScript.shift() ?? 'ok');
      if (step === 'lost') return null;
      if (step === 'reject') return rejected('开票信息校验不通过');
      const orderNo = f.cusorderid ?? '';
      if (!orderNo || orderNo.length > (qr ? 20 : 30)) return rejected('cusorderid 不对');
      if (byOrder.has(orderNo)) return rejected('商户订单号重复');
      const amountCents = centsOf(f.amt ?? '');
      if (amountCents === null || amountCents <= 0) return rejected('amt 不对');
      const lines = parseLines(f, amountCents);
      if (!lines.ok) return rejected(lines.why);
      let title: Record<string, string> | null = null;
      if (!qr) {
        try {
          title = JSON.parse(f.title ?? '');
        } catch {
          return rejected('title 不是 JSON');
        }
        if (!title || (title.type !== 'INDIVIDUAL' && title.type !== 'ORGANIZATION') || !title.name) return rejected('抬头不对');
        if (title.type === 'ORGANIZATION' && !title.taxpayer_id) return rejected('单位抬头要纳税人识别号');
        if (f.fapiaobilltype !== 'COMM_FAPIAO' && f.fapiaobilltype !== 'VAT_FAPIAO') return rejected('fapiaobilltype 不对');
        if (f.fapiaobilltype === 'VAT_FAPIAO' && title.type !== 'ORGANIZATION') violations.push('个人抬头交了专票');
      }
      const i: FakeInvoice = {
        applyId: nextApplyId(),
        orderNo,
        kind: qr ? 'qr' : 'issue',
        amountCents,
        status: qr ? 'scan' : 'ISSUE_ACCEPTED',
        error: '',
        invoiceNo: '',
        title,
        billType: qr ? 'COMM_FAPIAO' : f.fapiaobilltype!,
        createdAt: now(),
        next: qr ? null : step === 'fail-later' ? 'ISSUE_FAILED' : 'ISSUED',
        prodcode: lines.lines,
      };
      invoices.set(i.applyId, i);
      byOrder.set(orderNo, i);
      if (step === 'lost-done') return 'hang';
      return qr ? ok({ applyid: i.applyId, qrurl: `https://syb.allinpay.com/invoice/qr?id=${i.applyId}` }) : ok({ applyid: i.applyId });
    }

    if (name === 'getRecordStatus' || name === 'getRecordDetail') {
      if (!f.applyid && !f.cusorderid) return { retcode: 'PARAMERR', retmsg: 'applyid和cusorderid不能同时为空' };
      const i = f.applyid ? invoices.get(f.applyid) : byOrder.get(f.cusorderid!);
      // 文档：发起开具后 1 分钟可查（按本店单号查的，1 分钟内查不到）
      if (!i || (!f.applyid && now() - i.createdAt < 60_000)) return ok({ status: 'none', errmsg: '无' });
      if (name === 'getRecordStatus') return ok(statusFields(i));
      const issued = i.status === 'ISSUED' || i.status.startsWith('REVERSE');
      return ok({
        ...statusFields(i),
        fapiaono: issued ? i.invoiceNo : undefined,
        totalamt: yuan(i.amountCents),
        fapiaobilltype: i.billType,
        sourcetype: i.kind === 'qr' ? 'api' : 'apiauto',
        prodcode: i.prodcode,
        title: i.title ?? {},
      });
    }

    if (name === 'getInvoiceDownloadUrl') {
      const i = invoices.get(f.applyid ?? '');
      if (!i || !(i.status === 'ISSUED' || i.status.startsWith('REVERSE'))) return rejected('发票未开具');
      if (f.filetype && f.filetype !== 'PDF') violations.push(`下载要了 ${f.filetype}`);
      return ok({ downloadurl: `https://files.fake-allinpay.test/${i.applyId}.pdf` });
    }

    if (name === 'cancleInvoice') {
      const i = invoices.get(f.applyid ?? '');
      const step = reverseScript.shift() ?? 'ok';
      if (step === 'reject') return rejected('该发票不支持冲红');
      if (!i) return rejected('发票不存在');
      if (i.status === 'REVERSE_ACCEPTED' || i.status === 'REVERSED') return rejected('发票已冲红或冲红中');
      if (i.status !== 'ISSUED' && i.status !== 'REVERSE_FAILED') return rejected('发票未开具，不能冲红');
      Object.assign(i, { status: 'REVERSE_ACCEPTED', next: step === 'fail-later' ? 'REVERSE_FAILED' : 'REVERSED' });
      if (step === 'lost-done') return 'hang';
      return ok({ status: 'REVERSE_ACCEPTED' });
    }

    return rejected(`没有这个接口 ${name}`);
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let s = '';
      req.setEncoding('utf8');
      req.on('data', (c: string) => (s += c));
      req.on('end', () => resolve(s));
      req.on('error', reject);
    });

  const hanging = new Set<import('node:http').ServerResponse>();
  const server: Server = createServer((req, res) => {
    void (async () => {
      const fields = Object.fromEntries(new URLSearchParams(await readBody(req)));
      const path = (req.url ?? '').split('?')[0]!;
      calls.push({ path, fields });
      const r = handle(path, fields);
      if (r === null) {
        req.socket.destroy();
        return;
      }
      if (r === 'http500') {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end('internal error');
        return;
      }
      if (r === 'hang') {
        hanging.add(res);
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json;charset=UTF-8' });
      res.end(JSON.stringify(r));
    })();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;

  const fetchFile: typeof fetch = async (input) => {
    const url = String(input);
    const m = /^https:\/\/files\.fake-allinpay\.test\/(ait\d+)\.pdf$/.exec(url);
    if (!m) violations.push(`下载了不认识的地址 ${url}`);
    if (state.downloadFailures > 0) {
      state.downloadFailures -= 1;
      return new Response('busy', { status: 503 });
    }
    const i = m ? invoices.get(m[1]!) : undefined;
    if (!i) return new Response('not found', { status: 404 });
    return new Response(new Uint8Array(mockPdf(['FAKE ALLINPAY INVOICE', `No ${i.invoiceNo}`, `Amount ${yuan(i.amountCents)}`])), { status: 200, headers: { 'content-type': 'application/pdf' } });
  };

  const config: AllinpayInvoiceConfig = {
    env: 'test',
    apiBase: `http://127.0.0.1:${port}/tlinvoice`,
    cusid,
    appid,
    orgid: null,
    privateKey: merchant.privateKey,
    publicKey: platform.publicKey,
    timeoutMs: opts.timeoutMs ?? 1500,
    fetchFile,
  };

  return {
    config,
    advance: (ms) => void (offset += ms),
    now,
    calls,
    violations,
    issueScript,
    reverseScript,
    get openCode() {
      return state.openCode;
    },
    set openCode(v: string) {
      state.openCode = v;
    },
    get downloadFailures() {
      return state.downloadFailures;
    },
    set downloadFailures(v: number) {
      state.downloadFailures = v;
    },
    failFor,
    invoice: (k) => invoices.get(k) ?? byOrder.get(k),
    all: () => [...invoices.values()],
    settle(applyId) {
      for (const i of applyId ? [invoices.get(applyId)].filter((x): x is FakeInvoice => !!x) : invoices.values()) {
        if (i.status === 'ISSUE_ACCEPTED' && i.next === 'ISSUED') Object.assign(i, { status: 'ISSUED', invoiceNo: nextInvoiceNo(), next: null });
        else if (i.status === 'ISSUE_ACCEPTED' && i.next === 'ISSUE_FAILED') Object.assign(i, { status: 'ISSUE_FAILED', error: '购买方纳税人识别号校验不通过', next: null });
        else if (i.status === 'REVERSE_ACCEPTED' && i.next === 'REVERSED') Object.assign(i, { status: 'REVERSED', next: null });
        // 冲红失败：通联查状态是 REVERSE_FAILED（这张发票还是开着的）
        else if (i.status === 'REVERSE_ACCEPTED' && i.next === 'REVERSE_FAILED') Object.assign(i, { status: 'REVERSE_FAILED', error: '冲红失败：购买方已用于抵扣', next: null });
      }
    },
    customerScan(applyId, title) {
      const i = invoices.get(applyId);
      if (!i || i.kind !== 'qr' || i.status !== 'scan') throw new Error(`码 ${applyId} 扫不了`);
      Object.assign(i, { status: 'ISSUED', invoiceNo: nextInvoiceNo(), title });
    },
    reverseInApp(applyId) {
      const i = invoices.get(applyId);
      if (i) Object.assign(i, { status: 'REVERSED' });
    },
    async close() {
      for (const res of hanging) res.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
