// 压测：N 个人同时开着页面、另有几个收银台在开牌挂账结账，看有没有被拒、慢不慢（docs/CAPACITY.md）。
//   npm run build && npm run verify -- --serve        # 起一次性演示库与应用，屏幕上有地址
//   DATABASE_URL=<那个库> node scripts/load-test.mjs --base http://127.0.0.1:<端口> [--users 1000] [--ramp 25] [--secs 20] [--tills 10]
// 每人一个独立会话，照真实页面的首屏请求与轮询间隔取数（下面的 PAGES 是 2026-12-24 用浏览器逐页录的）；长轮询照真的等。
// 会写会话与来访，只连本机的库和应用。退出码：0 达标（没有被拒、出错的，95% 的请求在 1 秒内），1 没达标。

import { createHash, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { parseArgs } from 'node:util';
import postgres from 'postgres';

const { values: opt } = parseArgs({
  options: {
    base: { type: 'string', default: 'http://127.0.0.1:8080' },
    users: { type: 'string', default: '1000' },
    ramp: { type: 'string', default: '25' },
    secs: { type: 'string', default: '20' },
    tills: { type: 'string', default: '10' },
  },
});
const [users, ramp, secs, tills] = [opt.users, opt.ramp, opt.secs, opt.tills].map(Number);
const base = new URL(opt.base);
const db = new URL(process.env.DATABASE_URL ?? '');
for (const u of [base, db]) if (!['127.0.0.1', 'localhost'].includes(u.hostname)) throw new Error(`只连本机，不连 ${u.hostname}`);

const day = new Date().toLocaleDateString('sv', { timeZone: 'Asia/Shanghai' });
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
const [dish] = await sql`SELECT id, price FROM service_items WHERE active AND category = '餐饮' AND NOT technician_required ORDER BY id LIMIT 1`;

const started = Date.now();
const end = started + (ramp + secs) * 1000;
const agent = new http.Agent({ keepAlive: true, maxSockets: Infinity });
const times = new Map();
const failed = new Map();
const sleep = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

/** 发一个请求，记下耗时；被拒（429、5xx）、断开的记成失败。长轮询的耗时不算 */
function call(cookie, method, path, body) {
  const data = body === undefined ? null : JSON.stringify(body);
  const label = `${method} ${path.split('?')[0].replace(/\/\d[\d-]*/g, '/:id')}`;
  const at = performance.now();
  return new Promise((resolve) => {
    const finish = (status, text) => {
      if (!path.includes('wait=1')) times.set(label, [...(times.get(label) ?? []), performance.now() - at]);
      if (status === 0 || status === 429 || status >= 500) failed.set(`${label} ${status}`, (failed.get(`${label} ${status}`) ?? 0) + 1);
      let json = null;
      if (text && status < 500) json = JSON.parse(text);
      resolve({ status, json });
    };
    const headers = { cookie, ...(data ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(data) } : { 'accept-encoding': 'gzip' }) };
    const req = http.request(new URL(path, base), { method, agent, headers }, (res) => {
      const zipped = res.headers['content-encoding'] === 'gzip';
      const chunks = [];
      res.on('data', (c) => zipped || chunks.push(c));
      res.on('end', () => finish(res.statusCode, zipped ? '' : Buffer.concat(chunks).toString()));
      res.on('error', () => finish(0));
    });
    req.on('error', () => finish(0));
    req.end(data ?? undefined);
  });
}

async function every(seconds, task) {
  await sleep(Math.random() * seconds * 1000);
  for (; Date.now() < end; await sleep(seconds * 1000)) await task();
}
async function longPoll(cookie, path) {
  for (let since = ''; Date.now() < end; ) {
    const r = await call(cookie, 'GET', `${path}?${since ? `wait=1&since=${since}` : 'wait=0'}`);
    since = r.json?.version ?? '';
    if (!since) await sleep(3000);
  }
}
async function person({ cookie, page: [, , once, polls, presence] }) {
  await sleep(Math.random() * ramp * 1000);
  for (const path of ['/api/ping', '/api/auth/me', '/api/business-day']) await call(cookie, 'GET', path);
  await Promise.all([...once, ...Object.keys(polls).filter((p) => polls[p])].map((path) => call(cookie, 'GET', path)));
  const report = { page: randomUUID(), seq: 0, device: '压测', items: [], holds: [] };
  await Promise.all([
    ...Object.entries(polls).map(([path, seconds]) => (seconds ? every(seconds, () => call(cookie, 'GET', path)) : longPoll(cookie, path))),
    ...(presence ? [every(presence, () => call(cookie, 'POST', '/api/frontdesk/presence', { ...report, seq: ++report.seq }))] : []),
  ]);
}
/** 一个收银台：开牌 → 挂一道菜 → 结账核对 → 现金结清（没开班的演示库结账会被拒，不算失败） */
async function till({ cookie }) {
  for (; Date.now() < end; await sleep(1500 * Math.random())) {
    const tag = freeTags.shift();
    if (!tag) return;
    const visit = (await call(cookie, 'POST', '/api/frontdesk/checkins', { clientKey: randomUUID(), guests: [{ tagCode: tag.code, zone: tag.zone }] })).json?.visits?.[0]?.id;
    if (!visit) continue;
    await call(cookie, 'POST', `/api/frontdesk/visits/${visit}/charges`, { clientKey: randomUUID(), lines: [{ itemId: dish.id, quantity: 1 }], expectedTotal: dish.price });
    const amount = (await call(cookie, 'GET', `/api/frontdesk/checkout-preview?ids=${visit}`)).json?.totalAmount;
    if (amount)
      await call(cookie, 'POST', '/api/frontdesk/checkouts', { clientKey: randomUUID(), visitIds: [visit], expectedTotal: amount, expectedLineDiscount: 0, payments: [{ method: 'cash', amount }] });
  }
}

console.log(`${users} 人在 ${ramp} 秒里陆续打开页面，再持续 ${secs} 秒；${tills} 个收银台同时写单`);
await Promise.race([Promise.all([...people.map(person), ...cashiers.map(till)]), sleep(end - Date.now() + 1000)]);
await sql.end();
const at = (list, p) => Math.round(list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] ?? 0);
const all = [...times.values()].flat();
const bad = [...failed.values()].reduce((a, b) => a + b, 0);
const slowest = [...times].map(([label, list]) => ({ 接口: label, 次数: list.length, p50: at(list, 0.5), p95: at(list, 0.95), p99: at(list, 0.99) }));
console.table(slowest.sort((a, b) => b.p95 - a.p95).slice(0, 12));
if (bad) console.log('失败的', Object.fromEntries(failed));
const ok = bad === 0 && at(all, 0.95) <= 1000;
console.log(
  `${ok ? '✓ 达标' : '✗ 没达标'}：${all.length} 个请求，每秒 ${Math.round(all.length / (ramp + secs))} 个，失败 ${bad}；毫秒 p50 ${at(all, 0.5)}、p95 ${at(all, 0.95)}、p99 ${at(all, 0.99)}`,
);
process.exit(ok ? 0 : 1);
