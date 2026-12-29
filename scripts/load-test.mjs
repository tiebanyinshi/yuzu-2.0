// 压测：N 个人同时开着页面、另有几个收银台在开牌挂账结账，看有没有被拒、慢不慢（docs/CAPACITY.md）。
//   npm run build && npm run verify -- --serve        # 起一次性演示库与应用，屏幕上有地址
//   DATABASE_URL=<那个库> node scripts/load-test.mjs --base http://127.0.0.1:<端口> [--users 1000] [--ramp 25] [--secs 20] [--tills 10]
// 每人一个独立会话，照真实页面的首屏请求与轮询间隔取数（下面的 PAGES 是 2026-12-24 用浏览器逐页录的）；长轮询照真的等。
// 会写会话与来访，只连本机的库和应用。退出码：0 达标（请求和每个收银台都办完，没有错误，普通请求 P95 在 1 秒内），1 没达标。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { parseArgs } from 'node:util';
import postgres from 'postgres';
import { gunzip } from 'node:zlib';
import { checkoutMatches, loadResults, reconcileCheckouts, loadDish } from './load-results.mjs';

const { values: opt } = parseArgs({
  options: {
    'till-pause-ms': { type: 'string', default: '1500' },
    seed: { type: 'string', default: '1046' },
    json: { type: 'boolean', default: false },
    base: { type: 'string', default: 'http://127.0.0.1:8080' },
    users: { type: 'string', default: '1000' },
    ramp: { type: 'string', default: '25' },
    secs: { type: 'string', default: '20' },
    tills: { type: 'string', default: '10' },
  },
});
const [users, ramp, secs, tills] = [opt.users, opt.ramp, opt.secs, opt.tills].map(Number);
if (![users, ramp, secs, tills].every((n) => Number.isSafeInteger(n) && n >= 0) || secs === 0 || users + tills === 0)
  throw new Error('人数与时间用非负整数，持续秒数要大于零，至少有一个在线用户或收银台');
const tillPauseMs = Number(opt['till-pause-ms']);
if (!/^\d+$/.test(opt['till-pause-ms']) || !Number.isSafeInteger(tillPauseMs) || tillPauseMs > 60000) throw new Error('收银间隔上限要填 0 到 60000 之间的整数毫秒');
const base = new URL(opt.base);
const db = new URL(process.env.DATABASE_URL ?? '');
for (const u of [base, db]) if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error(`只连本机，不连 ${u.hostname}`);

if (db.search || base.protocol !== 'http:' || !['postgres:', 'postgresql:'].includes(db.protocol) || !/^\/yuzu_verify_run_\d+_\d+$/.test(db.pathname))
  throw new Error('请用 npm run verify -- --serve 启动本机一次性演示库');
// 只固定负载节奏。会话、操作编号仍各自独立。每位用户的初始相位不受其他用户先后完成影响。
function delay(name, seconds) {
  return (
    (createHash('sha256')
      .update(opt.seed + '|' + name)
      .digest()
      .readUInt32LE(0) /
      2 ** 32) *
    seconds *
    1000
  );
}
const day = '{营业日}';
const DINING = { '/api/dining/tables': 10, '/api/dining/menu': 10 };
const CLOCK = { '/api/clockroom': 10 };
/** [百分之几的人, 账号, 首屏另外要的, { 轮询的地址: 几秒一次 }, 报到几秒一次] */
const PAGES = [
  [
    20,
    'ajie',
    ['/api/catalog', '/api/frontdesk/rules', '/api/frontdesk/ticket-types', '/api/membership/rules'],
    { '/api/frontdesk/board': 10, [`/api/frontdesk/checkouts?date=${day}`]: 15, '/api/shifts/current': 30 },
    10,
  ],
  [14, 'zhangjl', ['/api/catalog'], { '/api/room-center': 10, '/api/clockroom': 20, '/api/room-terminals/calls/live': 0, '/api/guest-massage/orders/live': 0 }, 3],
  [12, 'zhangjl', ['/api/catalog', '/api/clockroom/call-log'], { ...CLOCK, '/api/clockroom/events': 15, '/api/seat-orders': 10 }, 3],
  [8, 'zhangjl', ['/api/leisure/park'], { '/api/usages/board': 5, '/api/room-center': 10 }, 3],
  [16, 'xiaozhou', ['/api/shifts/current', '/api/dining/tables/parked'], DINING, 3],
  [10, 'ajie', [], { ...DINING, '/api/kitchen': 5, '/api/dining/pickups': 5 }, 0],
  [3, 'zhangjl', ['/api/guide'], { '/api/clockroom': 4, '/api/tech-board': 5 }, 0],
  [5, 'linlan', ['/api/members?q=', '/api/member-tags', '/api/dashboard'], { '/api/ledger': 15, [`/api/settlements/${day}`]: 15 }, 0],
  [7, 'xiaozhou', ['/api/oa/im/conversations'], { '/api/oa/im/sync': 2, '/api/oa/notifications/unread-count?breakdown=1': 30 }, 0],
  [3, 'lixiao', ['/api/inventory/materials', '/api/inventory/warehouses', '/api/inventory/overview'], {}, 0],
  [2, 'zhouyi', ['/api/purchase-orders', '/api/purchase-suggestions', '/api/inventory/suppliers?all=1'], {}, 0],
];

const sql = postgres(db.href, { max: 2, onnotice: () => {} });
const staff = new Map((await sql`SELECT username, id FROM staff`).map((r) => [r.username, r.id]));
const slots = PAGES.flatMap((p) => Array(p[0]).fill(p));
const newSession = (username) => {
  const token = randomBytes(32).toString('base64url');
  return {
    cookie: `yuzu_sid=${token}`,
    row: { token_hash: createHash('sha256').update(token).digest('hex'), staff_id: staff.get(username), expires_at: new Date(Date.now() + 3_600_000), ip: '127.0.0.1', user_agent: '压测' },
  };
};
const people = Array.from({ length: users }, (_, i) => ({ page: slots[(i * 37) % 100], ...newSession(slots[(i * 37) % 100][1]) }));
const cashiers = Array.from({ length: tills }, () => newSession('xiaozhou'));
await sql`INSERT INTO sessions ${sql([...people, ...cashiers].map((p) => p.row))}`;
const freeTags = await sql`
  SELECT code, zone FROM hand_tags t WHERE active AND NOT locked AND kind <> 'vip' AND service_status = 'normal'
    AND NOT EXISTS (SELECT 1 FROM visits v WHERE v.tag_id = t.id AND v.status = 'open') ORDER BY code`;
const [sample] = await sql`SELECT id, price FROM service_items WHERE active AND category = '餐饮' AND NOT technician_required ORDER BY id LIMIT 1`;

const dish = tills ? loadDish(sample) : null;
if (tills && freeTags.length < tills) throw new Error('演示库里没有可用的餐饮项目或手牌不够');
// 演示库里的收银员要先按正常入口开班。排在计时窗口外，不把未开班拒绝算成完成了一单。
if (cashiers.length) {
  const headers = { cookie: cashiers[0].cookie, 'content-type': 'application/json' };
  const current = await fetch(new URL('/api/shifts/current', base), { headers, redirect: 'error', signal: AbortSignal.timeout(15000) });
  if (!current.ok) throw new Error('未能读取演示收银员的班次，请确认应用与一次性演示库对应');
  const { shift } = await current.json();
  if (shift === null) {
    const opened = await fetch(new URL('/api/shifts', base), { method: 'POST', headers, body: JSON.stringify({ openingCash: 0 }), redirect: 'error', signal: AbortSignal.timeout(15000) });
    if (!opened.ok || (await opened.json()).status !== 'open') throw new Error('一次性演示库收银员开班失败，停止压测');
  } else if (shift?.status !== 'open') throw new Error('收银员班次不明，停止压测');
}

const stats = loadResults();
const receipts = [];
const checkoutKeys = [];
let stopped = false;
const started = Date.now();
const end = started + (ramp + secs) * 1000;
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, Math.min(end - Date.now(), ms))));

/** 收银台要用核价回包里的金额，长轮询要用回包里的版本。压缩回复也要读，不能当空数据跳过后续步骤。 */
function call(cookie, method, path, body) {
  if (stopped) return Promise.resolve({ status: 0, json: null, ok: false });
  const data = body === undefined ? null : JSON.stringify(body);
  const label = `${method} ${path.split('?')[0].replace(/\/\d[\d-]*/g, '/:id')}`;
  const finish = stats.begin(label, path.includes('wait=1'));
  return new Promise((resolve) => {
    function done(status, bytes) {
      let json = null;
      let problem = status >= 200 && status < 300 ? undefined : String(status || '断开');
      if (status >= 400 && bytes) {
        try {
          const code = JSON.parse(bytes.toString())?.error?.code;
          if (typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code)) problem += ' ' + code;
        } catch {
          /* 只按 HTTP 状态计数，不记录回复内容 */
        }
      }
      if (!problem && status !== 204) {
        try {
          json = JSON.parse(bytes.toString());
        } catch {
          problem = '无效回复';
        }
      }
      finish(problem);
      resolve({ status, json, ok: !problem });
    }
    const headers = { cookie, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : { 'accept-encoding': 'gzip' }) };
    const req = http.request(new URL(path, base), { method, agent, headers }, (res) => {
      const zipped = res.headers['content-encoding'] === 'gzip';
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        if (zipped) gunzip(bytes, (err, raw) => done(res.statusCode, err ? null : raw));
        else done(res.statusCode, bytes);
      });
      res.on('error', () => done(0));
    });
    req.on('error', () => done(0));
    req.end(data ?? undefined);
  });
}

async function every(name, seconds, task) {
  await sleep(delay(name, seconds));
  for (; Date.now() < end; await sleep(seconds * 1000)) await task();
}
async function longPoll(cookie, path) {
  for (let since = ''; Date.now() < end; ) {
    const r = await call(cookie, 'GET', `${path}?${since ? `wait=1&since=${since}` : 'wait=0'}`);
    since = r.json?.version ?? '';
    if (!since) await sleep(3000);
  }
}
async function person({ cookie, page: [, , once, polls, presence] }, index) {
  await sleep(delay('login/' + index, ramp));
  let ready = true;
  for (const path of ['/api/ping', '/api/auth/me']) if (!(await call(cookie, 'GET', path)).ok) ready = false;
  const today = (await call(cookie, 'GET', '/api/business-day')).json?.today;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(today)) return;
  const get = (path) => call(cookie, 'GET', path.replace(day, today));
  const initial = await Promise.all([...once, ...Object.keys(polls).filter((p) => polls[p])].map(get));
  if (ready && initial.every((r) => r.ok)) stats.pageReady();
  const report = { page: randomUUID(), seq: 0, device: '压测', items: [], holds: [] };
  await Promise.all([
    ...Object.entries(polls).map(([path, seconds]) => (seconds ? every(index + path, seconds, () => get(path)) : longPoll(cookie, path))),
    ...(presence ? [every('presence/' + index, presence, () => call(cookie, 'POST', '/api/frontdesk/presence', { ...report, seq: ++report.seq }))] : []),
  ]);
}
async function sale(cookie, tag) {
  const visit = (await call(cookie, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: tag.zone }] })).json?.visits?.[0]?.id;
  if (!Number.isSafeInteger(visit) || visit <= 0) return '开牌';
  const bill = await call(cookie, 'POST', `/api/frontdesk/visits/${visit}/charges`, { clientKey: randomUUID(), lines: [{ itemId: dish.id, quantity: 1 }], expectedTotal: dish.price });
  if (bill.json?.id !== visit) return '挂账';
  const preview = (await call(cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${visit}`)).json;
  const amount = preview?.totalAmount;
  if (!Number.isSafeInteger(amount) || amount <= 0 || preview?.visits?.[0]?.visitId !== visit) return '核价';
  if (stopped) return '结清';
  const key = randomUUID();
  checkoutKeys.push(key);
  const r = await call(cookie, 'POST', '/api/frontdesk/checkouts', {
    clientKey: key,
    visitIds: [visit],
    expectedTotal: amount,
    expectedLineDiscount: 0,
    payments: [{ method: 'cash', amount }],
  });
  if (!checkoutMatches(r.json, visit, amount)) return '结清';
  receipts.push({ key, id: r.json.id, visit, amount });
}

async function till({ cookie }, index) {
  for (let step = 0; Date.now() < end; step++) {
    const tag = freeTags.shift();
    const finish = stats.beginSale(index);
    if (!tag) return finish('没有可用手牌');
    const problem = await sale(cookie, tag);
    finish(problem);
    // 只有收到本人本次的结清确认，手牌才能归还给下一单。
    if (!problem) freeTags.push(tag);
    if (tillPauseMs) await sleep(delay('till/' + index + '/' + step, tillPauseMs / 1000));
  }
}

console.log(`${users} 人在 ${ramp} 秒里陆续打开页面，再持续 ${secs} 秒；${tills} 个收银台同时写单，单间随机等待上限 ${tillPauseMs} 毫秒`);
await Promise.race([Promise.all([...people.map(person), ...cashiers.map(till)]), new Promise((r) => setTimeout(r, Math.max(0, end - Date.now()) + 1000))]);
stopped = true;
const report = stats.summary(tills, users);
const elapsedMs = Date.now() - started;
agent.destroy();
const finished = receipts.slice();
const sent = checkoutKeys.slice();
const rows = sent.length
  ? await sql`SELECT c.id,c.client_key,c.status,c.total_amount,c.paid_amount,b.visit_id
  FROM checkouts c LEFT JOIN checkout_bills b ON b.checkout_id = c.id WHERE c.client_key=ANY(${sent}::uuid[])`
  : [];
await sql.end();
const ledger = reconcileCheckouts(sent, finished, rows);
const { consistent } = ledger;
if (tills) console.log(`结清发出 ${ledger.submitted} 笔，有效回包 ${finished.length} 笔，核对时已落库 ${ledger.stored} 笔，其中未收到有效回包 ${ledger.unacknowledged} 笔`);
const ok = report.ok && consistent;
const rate = Math.round((report.completed * 100000) / Math.max(1, elapsedMs)) / 100;
console.log(`首屏完成 ${report.acceptedPages}/${users}，收银回包与落库核对${consistent ? '相符' : '未对齐，需按操作编号复核'}，每秒结清 ${rate} 单（含进场和收尾）`);
console.table(report.routes.slice(0, 12));
if (Object.keys(report.errors).length) console.log('异常计数（请求和流程分开统计）', report.errors);
console.log(`普通请求发出 ${report.started}，完成 ${report.all?.count ?? 0}，未完成 ${report.pending}；长轮询完成 ${report.polls}，仍在等 ${report.waiting}`);
console.log(`收银台完成首单 ${report.tillsDone}/${tills}，尝试 ${report.attempts} 单，结清 ${report.completed} 单，途中 ${report.unfinished} 单`);
if (tills && elapsedMs > 0) console.log('收银台办单时间占比（含请求等待）', ((report.tillBusyMs * 100) / (tills * elapsedMs)).toFixed(2) + '%');
if (report.sales) console.log('整单毫秒', report.sales);
if (report.firstSales) console.log('每台首单毫秒', report.firstSales);
if (report.laterSales) console.log('后续整单毫秒', report.laterSales);
if (report.all) console.log('普通请求毫秒', report.all);
console.log(ok ? '✓ 达标' : '✗ 没达标');
if (opt.json) console.log(JSON.stringify({ ...report, ok, ...ledger, elapsedMs, rate, seed: opt.seed, users, tills, secs, ramp, tillPauseMs }));
process.exitCode = ok ? 0 : 1;
