// 浏览器验收：一台 CI 机器上同时跑几条互不相干的「通道」（8.3.6，docs/TESTING.md 第 7 节）。
// 每条通道 = 自己的一个库（同一个 PostgreSQL 服务里另建）+ 自己的一个应用进程（自己的端口）+ 自己那份用例清单，
// 与原来「一个 job 一个库一个应用、按顺序跑一组用例」完全一样，只是几组挤在同一台机器上同时跑：
//   · 哪条通道跑哪些用例由测试计划定死（scripts/test-plan.mjs 的 shards.e2e，每条通道一项），不按运行时谁先空谁拿，能原样复现：
//     本机照着跑某一条通道 = 新库灌演示数据、起应用、`E2E_BASE_URL=… npx playwright test <这条通道的参数>`；
//   · 每条通道交回自己的 Playwright json（e2e-results/<通道编号>.json），「浏览器验收汇总」照旧逐条核对一项不少、没有失败；
//   · 每条通道跑完再 `cli check`（会员、营业口径、库存、前台全部 ✓），哪一条没过整个 job 失败。
// 用法：node scripts/ci/e2e-lanes.mjs <test-plan.json> <job 编号>
// 环境变量：DATABASE_URL 指向这台机器上的库（第一条通道就用它，第二条起库名加 _l2、_l3……，没有就建），PORT 第一条通道的端口（默认 8080，往后加 1）。
import { spawn } from 'node:child_process';
import { appendFileSync, createWriteStream, mkdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';
import { attendanceFixtureEnv, browserAppMocks, lanesOf } from './e2e-plan.mjs';
export { lanesOf, laneDatabaseUrl } from './e2e-plan.mjs';

export const SEEDS = ['seed-demo', 'seed-inventory-demo', 'seed-frontdesk-demo', 'seed-billing-demo', 'seed-legacy-demo'];

/** 跑一条命令：输出原样写进这条通道的日志，同时按行加上通道编号打到屏幕上（几条通道的输出交错时分得清）。echo 给了就只把它说要的行打到屏幕上（日志照旧全写） */
export function run(cmd, args, { env, log, prefix, shell = false, echo = null }) {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, { env: { ...process.env, ...env }, shell, stdio: ['ignore', 'pipe', 'pipe'] });
    for (const stream of [child.stdout, child.stderr]) {
      createInterface({ input: stream }).on('line', (line) => {
        log.write(`${line}\n`);
        if (line.trim() && (!echo || echo(line))) process.stdout.write(`${prefix} ${line}\n`);
      });
    }
    child.on('error', () => resolve(1));
    child.on('close', (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

export async function waitHealthy(url, seconds = 30) {
  for (let i = 0; i < seconds; i++) {
    try {
      if ((await fetch(`${url}/api/health`)).ok) return true;
    } catch {
      /* 还没起来 */
    }
    await new Promise((r) => setTimeout(r, 1000));
  }
  return false;
}

async function seed(cli) {
  for (const cmd of SEEDS) if ((await cli(cmd)) !== 0) throw new Error('写入演示数据（' + cmd + '）');
}

// 只复用本机 CI 一次性服务里的空库。应用还没启动时复制，随后每条通道各自自检、写入、再自检。
async function prepareCopies(lanes, logDir) {
  if (lanes.length < 2 || process.env.CI !== 'true' || process.env.APP_ENV !== 'development') return false;
  const first = new URL(lanes[0].databaseUrl);
  if (first.hostname !== '127.0.0.1' || first.pathname !== '/yuzu_e2e') return false;
  const targets = lanes.slice(1).map((lane) => decodeURIComponent(new URL(lane.databaseUrl).pathname.slice(1)));
  const admin = postgres(first.toString(), { max: 1, onnotice: () => {} });
  try {
    // 已有用户表或分库时，仍按原流程逐库准备。
    const [existing] = await admin`SELECT 1 FROM pg_database WHERE datname IN ${admin(targets)}
      UNION ALL SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' LIMIT 1`;
    if (existing) return false;
    const log = createWriteStream(`${logDir}/seed.log`);
    try {
      await seed((cmd) => run(process.execPath, ['dist/server/cli.js', cmd], { env: { DATABASE_URL: first.toString() }, log, prefix: '[seed]' }));
    } finally {
      log.end();
    }
    for (const name of targets) await admin`CREATE DATABASE ${admin(name)} TEMPLATE yuzu_e2e`.simple();
    return true;
  } finally {
    await admin.end({ timeout: 5 });
  }
}

async function ensureDatabase(adminUrl, url) {
  const name = decodeURIComponent(new URL(url).pathname.slice(1));
  const admin = postgres(adminUrl, { max: 1, onnotice: () => {} });
  try {
    const [found] = await admin`SELECT 1 AS hit FROM pg_database WHERE datname = ${name}`;
    if (!found) await admin`CREATE DATABASE ${admin(name)}`.simple();
  } finally {
    await admin.end({ timeout: 5 });
  }
}

/** 每条通道自检、起应用、跑用例、再自检。返回 { lane, ok, step } */
async function runLane(lane, { adminUrl, logDir, prepared }) {
  const log = createWriteStream(`${logDir}/${lane.id}.log`);
  const prefix = `[${lane.id}]`;
  const env = { DATABASE_URL: lane.databaseUrl, PORT: String(lane.port) };
  const cli = (cmd) => run(process.execPath, ['dist/server/cli.js', cmd], { env, log, prefix });
  const fail = (step) => ({ lane, ok: false, step });
  if (!prepared) {
    await ensureDatabase(adminUrl, lane.databaseUrl);
    await seed(cli);
  }
  if ((await cli('check')) !== 0) return fail('灌完演示数据后的自检');

  const appLog = createWriteStream(`${logDir}/${lane.id}-app.log`);
  const app = spawn(process.execPath, ['dist/server/index.js'], { env: { ...process.env, ...env, ...browserAppMocks(lane.files) }, stdio: ['ignore', 'pipe', 'pipe'] });
  app.stdout.pipe(appLog);
  app.stderr.pipe(appLog);
  const base = `http://127.0.0.1:${lane.port}`;
  try {
    if (!(await waitHealthy(base))) return fail(`启动应用（端口 ${lane.port}）`);
    // 参数原样交给 shell（测试计划里已经逐个加了单引号，与原来分组 job 的写法一样）；输出目录按通道分开，几个 Playwright 不互相清掉截图
    const code = await run(`npx playwright test ${lane.args} --reporter=list,json --output=test-results/${lane.id}`, [], {
      env: { ...attendanceFixtureEnv(lane.files, lane.databaseUrl), E2E_BASE_URL: base, PLAYWRIGHT_JSON_OUTPUT_FILE: `e2e-results/${lane.id}.json` },
      log,
      prefix,
      shell: true,
    });
    if (code !== 0) return fail('浏览器验收');
    // 与原来一样在应用开着时自检（不在每分钟任务跑到一半时停应用）
    if ((await cli('check')) !== 0) return fail('浏览器验收改过数据之后的自检');
    return { lane, ok: true, step: '' };
  } finally {
    await stop(app);
  }
}

/** 停应用：先 SIGTERM，10 秒没退再 SIGKILL */
export async function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((r) => child.once('exit', r));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(timer);
}

async function main() {
  const [planPath, jobId] = process.argv.slice(2);
  if (!planPath || !jobId) {
    console.error('用法：node scripts/ci/e2e-lanes.mjs <test-plan.json> <job 编号>');
    process.exit(2);
  }
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) throw new Error('缺少 DATABASE_URL');
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));
  const lanes = lanesOf(plan, jobId, { databaseUrl, port: Number(process.env.PORT ?? 8080) });
  const logDir = 'e2e-lanes';
  mkdirSync(logDir, { recursive: true });
  mkdirSync('e2e-results', { recursive: true });
  console.log(`这台机器同时跑 ${lanes.length} 条通道：${lanes.map((l) => `${l.id}（${l.name}，约 ${l.seconds} 秒，端口 ${l.port}）`).join('；')}`);
  const started = Date.now();
  const prepared = await prepareCopies(lanes, logDir);
  // 一条通道出了意外（建库失败等）只记这一条没过，别的照样跑完
  const results = await Promise.all(lanes.map((lane) => runLane(lane, { adminUrl: databaseUrl, logDir, prepared }).catch((e) => ({ lane, ok: false, step: `出错：${e.message}` }))));
  const minutes = ((Date.now() - started) / 60000).toFixed(1);
  const rows = results.map((r) => `| ${r.lane.id} | ${r.lane.name} | ${r.lane.seconds} | ${r.ok ? '✓' : `✗ ${r.step}`} |`);
  const summary = ['| 通道 | 用例 | 估计用时（秒） | 结果 |', '| --- | --- | --- | --- |', ...rows, '', `${lanes.length} 条通道同时跑，共 ${minutes} 分钟`].join('\n');
  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### 浏览器验收（${jobId}）\n\n${summary}\n`);
  const bad = results.filter((r) => !r.ok);
  for (const r of bad) console.error(`::error::通道 ${r.lane.id}（${r.lane.name}）没过：${r.step}（完整输出见 e2e-lanes/${r.lane.id}.log）`);
  process.exit(bad.length ? 1 : 0);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`::error::${e.message}`);
    process.exit(1);
  });
}
