// verify：把这次改动真正跑起来（docs/VERIFICATION.md 第 2 节；店主 2026-12-05：要有，但不能拖慢开发）。
// 一条命令：按测试计划挑出和这次改动最近的几条浏览器用例 → 一次性演示库 → 起应用 → 跑 → cli check → 一行结论（贴进 PR 说明）。
//
//   npm run verify                              相对 origin/main 的改动（含没提交的）
//   npm run verify -- --spec e2e/flows.spec.ts  指定用例文件（可以写几个）
//   npm run verify -- --budget 180              挑用例时的估计用时上限（秒，默认 60）
//   npm run verify -- --plan                    只看会跑哪些，不跑
//   npm run verify -- --serve                   只起一次性演示库和应用，留给人或 AI 自己操作；Ctrl-C 结束并删库
//   npm run verify -- --keep                    跑完不删库（排查用）
//   npm run verify -- --trace --spec <文件>     打开 Playwright 追踪重跑（没过时看过程；平时关着省时间）
//
// 怎么做到不拖慢：
//   · 测试计划没有挑出浏览器用例（只改文档、小程序包等）时直接结束，不起应用；
//   · 只跑门店电脑这一个尺寸、估计用时加起来不超过上限的几条；其余的照旧交给 CI（一条不删，只是不在本机等）；
//   · 构建按源码内容记了摘要，没变就不重新构建；演示库从灌好的模板库整库复制（约 0.3 秒），模板也按内容缓存；
//   · 不是门禁：CI 不看它；退出码 3（没跑成）记「受阻未测」，不拦提交。
//
// 红线：只连本机的 PostgreSQL，库名固定以 yuzu_verify_ 开头、每次新建，应用固定 APP_ENV=development；不碰试用库、演练库、正式库。
// 退出码：0 通过（或这次改动不用起应用）；1 有用例没过或自检没过；3 没跑成（连不上数据库、超时）。

import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { posix, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { attendanceFixtureEnv, browserAppMocks } from './ci/e2e-plan.mjs';
import { run, SEEDS, stop, waitHealthy } from './ci/e2e-lanes.mjs';
import { buildDigest, verifyCopy } from './workspace/verify-build.mjs';
import { estimate, loadTimings } from './ci/shards.mjs';
import { databaseUrl, DB_PREFIX, DEFAULT_BUDGET, isLocalDatabase, pickSpecs, PROJECT, runDbName, specArg, staleDatabases, summarize, templateDbName, timeBucket, verifyLine } from './verify-plan.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const CACHE = resolve(ROOT, '.cache/verify');
const DEFAULT_URL = 'postgres://yuzu:yuzu_dev_only@127.0.0.1:5432/postgres';

// ───────────────────────── 读仓库、算摘要 ─────────────────────────

function git(args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

function walkFiles(dir, out = []) {
  const abs = resolve(ROOT, dir);
  if (!existsSync(abs)) return out;
  for (const entry of readdirSync(abs, { withFileTypes: true })) {
    const rel = `${dir}/${entry.name}`;
    if (entry.isDirectory()) walkFiles(rel, out);
    else out.push(rel);
  }
  return out;
}

/** 这些文件内容的摘要（改一个字就变） */
function digest(paths) {
  const h = createHash('sha1');
  for (const p of [...paths].sort()) {
    const abs = resolve(ROOT, p);
    if (!existsSync(abs)) continue;
    h.update(p).update('\0').update(readFileSync(abs)).update('\0');
  }
  return h.digest('hex');
}

const BUILD_INPUTS = [
  'package.json',
  'package-lock.json',
  'vite.config.ts',
  'tsconfig.json',
  'index.html',
  'scripts/build-server.mjs',
  'scripts/compress-assets.mjs',
  'scripts/dvh-fallback.ts',
  'scripts/check-ocr-assets.mjs',
];
const DIST = resolve(ROOT, 'dist');

function stamps() {
  const src = walkFiles('src');
  return {
    build: digest([...src, ...BUILD_INPUTS]),
    // 演示数据由服务端代码写出来：服务端或共用规则变了，模板库就重建
    server: digest(src.filter((f) => f.startsWith('src/server/') || f.startsWith('src/shared/'))),
  };
}

/** 构建命中要同时满足源码与完整前后端产物一致。另一路写 dist 时绝不使用半份产物。 */
async function ensureBuild(buildStamp, log) {
  const file = resolve(CACHE, 'build.json');
  try {
    const last = JSON.parse(readFileSync(file, 'utf8'));
    if (last.stamp === buildStamp && last.output && last.output === buildDigest(DIST)) return { built: false, output: last.output };
  } catch {
    // 首次、旧格式、缓存失效或文件不全，重新构建。
  }
  const started = Date.now();
  const code = await run('npm', ['run', 'build'], { env: {}, log, prefix: '[构建]', echo: onlyProblems });
  if (code !== 0) throw new Stop('构建没过（npm run build），完整输出在 .cache/verify/verify.log', 'fail');
  const output = buildDigest(DIST);
  if (stamps().build !== buildStamp) throw new Stop('构建期间源码发生变化，请在独立工作树重试');
  writeFileSync(file, JSON.stringify({ stamp: buildStamp, output }));
  return { built: true, seconds: Math.round((Date.now() - started) / 1000), output };
}

// ───────────────────────── 数据库 ─────────────────────────

/** 中途停下：blocked = 没跑成（退出码 3，记「受阻未测」）；fail = 没过（退出码 1）；usage = 用法不对（退出码 2） */
class Stop extends Error {
  constructor(message, status = 'blocked') {
    super(message);
    this.status = status;
  }
}

/** 构建、灌演示数据、自检的输出几百行，屏幕上只留没过的与报错的；完整的在 .cache/verify/verify.log */
const onlyProblems = (line) => /✗|error|Error|失败|没过|拒绝/.test(line);

const quoteIdent = (name) => `"${name.replace(/"/g, '""')}"`;

async function connect(url) {
  const { default: postgres } = await import('postgres');
  return postgres(url, { max: 1, onnotice: () => {}, connect_timeout: 5 });
}

/**
 * 云端开发容器里 PostgreSQL 装着但没起：以 root 运行、地址是本机时替它起一下，并建好地址里的账号（一次性的开发容器才这样；
 * 别的环境照 docs/VERIFICATION.md 自己准备）。VERIFY_AUTOSTART=0 关掉。成功返回 true。
 */
function tryStartLocalPostgres(adminUrl) {
  if (process.env.VERIFY_AUTOSTART === '0' || process.platform !== 'linux' || process.getuid?.() !== 0) return false;
  const u = new URL(adminUrl);
  const port = u.port || '5432';
  const user = decodeURIComponent(u.username);
  const password = decodeURIComponent(u.password);
  if (!/^[a-z_][a-z0-9_]*$/.test(user) || !/^[\w.-]+$/.test(password)) return false;
  try {
    const clusters = execFileSync('pg_lsclusters', ['-h'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
      .split('\n')
      .map((l) => l.trim().split(/\s+/))
      .filter((c) => c.length >= 4 && c[2] === port);
    if (!clusters.length) return false;
    const [version, name, , status] = clusters[0];
    if (status !== 'online') execFileSync('pg_ctlcluster', [version, name, 'start'], { stdio: 'ignore' });
    const sql = `DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${user}') THEN CREATE ROLE ${user} LOGIN SUPERUSER PASSWORD '${password}'; END IF; END $$;`;
    for (let i = 0; i < 20; i++) {
      try {
        execFileSync('su', ['postgres', '-c', `psql -p ${port} -v ON_ERROR_STOP=1 -q -c "${sql.replace(/\$/g, '\\$')}"`], { stdio: 'ignore' });
        return true;
      } catch {
        execFileSync('sleep', ['0.5']);
      }
    }
    return false;
  } catch {
    return false;
  }
}

async function openAdmin(adminUrl) {
  const attempt = async () => {
    const sql = await connect(adminUrl);
    try {
      await sql`SELECT 1`;
      return sql;
    } catch (e) {
      await sql.end({ timeout: 2 }).catch(() => {});
      throw e;
    }
  };
  try {
    return await attempt();
  } catch (first) {
    if (tryStartLocalPostgres(adminUrl)) {
      try {
        return await attempt();
      } catch {
        /* 往下报第一次的原因 */
      }
    }
    throw new Stop(`连不上本机的 PostgreSQL（${first.code ?? first.message}）；VERIFY_DATABASE_URL 要指向本机的一个 PostgreSQL、账号能建库（docs/VERIFICATION.md 第 2.3 节）`);
  }
}

async function dropDatabase(admin, name) {
  if (!name.startsWith(DB_PREFIX)) throw new Error(`只删 ${DB_PREFIX} 开头的库，不删「${name}」`);
  await admin.unsafe(`DROP DATABASE IF EXISTS ${quoteIdent(name)} WITH (FORCE)`);
}

/** 灌好演示数据并自检过的模板库：按「服务端代码 + 时段」缓存，没有就建（约 12 秒） */
async function ensureTemplate(admin, adminUrl, key, log, runtime) {
  const find = async () => (await admin`SELECT datname FROM pg_database WHERE datname LIKE ${`${DB_PREFIX}tpl_${key}_%`} ORDER BY datname DESC LIMIT 1`)[0]?.datname ?? null;
  const existing = await find();
  if (existing) return { name: existing, built: false };
  // 两个会话同时建同一个模板：排队，后到的直接用先到的建好的
  await admin`SELECT pg_advisory_lock(hashtext(${`${DB_PREFIX}tpl`}))`;
  try {
    const again = await find();
    if (again) return { name: again, built: false };
    const started = Date.now();
    const building = `${DB_PREFIX}building_${Math.floor(started / 1000)}_${process.pid}`;
    await admin.unsafe(`CREATE DATABASE ${quoteIdent(building)}`);
    const env = { DATABASE_URL: databaseUrl(adminUrl, building), APP_ENV: 'development', STATIC_DIR: runtime.client };
    for (const cmd of [...SEEDS, 'check']) {
      const code = await run(process.execPath, [runtime.cli, cmd], { env, log, prefix: '[演示库]', echo: onlyProblems });
      if (code !== 0) {
        await dropDatabase(admin, building).catch(() => {});
        // 灌完演示数据自检没过是真问题（这次改动把演示数据或自检弄坏了）；灌不进去多半是环境
        if (cmd === 'check') throw new Stop('灌完演示数据后的自检（cli check）没过，完整输出在 .cache/verify/verify.log', 'fail');
        throw new Stop(
          `准备演示库没过（${cmd}），完整输出在 .cache/verify/verify.log；报 out of shared memory 时在这个 PostgreSQL 上 ALTER SYSTEM SET max_locks_per_transaction = 512 后重启（docs/TESTING.md 第 6.3 节）`,
        );
      }
    }
    const name = templateDbName(key, Date.now());
    await admin.unsafe(`ALTER DATABASE ${quoteIdent(building)} RENAME TO ${quoteIdent(name)}`);
    return { name, built: true, seconds: Math.round((Date.now() - started) / 1000) };
  } finally {
    await admin`SELECT pg_advisory_unlock(hashtext(${`${DB_PREFIX}tpl`}))`;
  }
}

function freePort() {
  return new Promise((ok, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => ok(port));
    });
  });
}

// ───────────────────────── 主流程 ─────────────────────────

function parseArgs(argv) {
  const args = { base: 'origin/main', specs: [], budget: DEFAULT_BUDGET, plan: false, serve: false, keep: false, trace: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--base') args.base = argv[++i];
    else if (a === '--spec') args.specs.push(argv[++i]);
    else if (a === '--budget') args.budget = Number(argv[++i]);
    else if (a === '--plan') args.plan = true;
    else if (a === '--serve') args.serve = true;
    else if (a === '--keep') args.keep = true;
    else if (a === '--trace') args.trace = true;
    else if (a.startsWith('e2e/')) args.specs.push(a);
    else throw new Stop(`不认识的参数「${a}」（用法见 scripts/verify.mjs 开头）`, 'usage');
  }
  if (!Number.isFinite(args.budget) || args.budget <= 0) throw new Stop('--budget 要一个正数（秒）', 'usage');
  for (const s of args.specs) if (!existsSync(resolve(ROOT, s)) || !/^e2e\/[\w./-]+\.spec\.ts$/.test(s)) throw new Stop(`没有这个浏览器用例文件：${s}`, 'usage');
  return args;
}

/** 这次跑哪些：指定了就用指定的；没指定按测试计划挑 */
async function choose(args) {
  if (args.specs.length) {
    const durations = estimate(
      args.specs.map((file) => PROJECT + '|' + file),
      loadTimings().e2e,
    );
    const run = args.specs.map((file, i) => ({ file, seconds: Math.max(1, Math.round(durations[i].seconds)), why: '指定的' }));
    return { run, left: [], reason: '' };
  }
  const { collectRepo, makePlan, moduleKeywords, specMatches } = await import('./test-plan.mjs');
  const repo = await collectRepo({ base: args.base, head: null });
  const plan = makePlan(repo);
  const units = plan.e2e.units.filter((u) => u.project === PROJECT);
  if (!units.length) {
    const why = repo.changed.length ? `测试计划没有挑出浏览器用例（风险：${plan.risk}，改到 ${repo.changed.length} 个文件）` : `相对 ${args.base} 没有改动`;
    return { run: [], left: [], reason: why };
  }
  const code = repo.changed.filter((f) => /^(src|e2e)\//.test(f));
  const picked = pickSpecs({
    units,
    changed: repo.changed,
    keywords: [...new Set(code.flatMap(moduleKeywords))],
    matches: specMatches,
    timings: loadTimings().e2e,
    budget: args.budget,
    all: plan.e2e.all,
  });
  return { ...picked, reason: '' };
}

async function main() {
  const started = Date.now();
  process.chdir(ROOT);
  const args = parseArgs(process.argv.slice(2));
  mkdirSync(CACHE, { recursive: true });
  const sha = git(['rev-parse', '--short', 'HEAD']);
  const dirty = git(['status', '--porcelain']).split('\n').filter(Boolean).length;
  const finish = (result) => {
    const line = verifyLine({ sha, dirty, seconds: Math.round((Date.now() - started) / 1000), ...result });
    writeFileSync(resolve(CACHE, 'last.json'), JSON.stringify({ ...result, sha, dirty, line, at: new Date().toISOString() }, null, 2));
    console.log(`\n${line}`);
    return result.status === 'pass' || result.status === 'skip' ? 0 : result.status === 'fail' ? 1 : 3;
  };

  const chosen = args.serve ? { run: [], left: [], reason: '' } : await choose(args);
  if (!args.serve) {
    if (!chosen.run.length) return finish({ status: 'skip', reason: chosen.reason });
    console.log(`本机跑 ${chosen.run.length} 个文件（${PROJECT}，估计 ${chosen.run.reduce((s, r) => s + r.seconds, 0)} 秒，上限 ${args.budget} 秒）：`);
    for (const r of chosen.run) console.log(`  · ${r.file}（${r.why}${r.seconds ? `，约 ${r.seconds} 秒` : ''}）`);
    if (chosen.left.length)
      console.log(
        `交给 CI 的 ${chosen.left.length} 个文件${chosen.left.length <= 12 ? `：${chosen.left.map((f) => posix.basename(f, '.spec.ts')).join('、')}` : '（测试计划里的其余用例，npm run test:plan 看全）'}`,
      );
    if (args.plan) return 0;
  }

  const adminUrl = databaseUrl(process.env.VERIFY_DATABASE_URL ?? process.env.TEST_DATABASE_URL ?? DEFAULT_URL, 'postgres');
  if (!isLocalDatabase(adminUrl)) return finish({ status: 'blocked', reason: 'VERIFY_DATABASE_URL 不是本机地址（verify 只连本机的 PostgreSQL，不碰门店、测试服、正式服的库）' });

  const log = createWriteStream(resolve(CACHE, 'verify.log'));
  let admin = null;
  let app = null;
  let runtime = null;
  let dbName = null;
  try {
    admin = await openAdmin(adminUrl);
    for (const name of staleDatabases(
      (await admin`SELECT datname FROM pg_database WHERE datname LIKE ${`${DB_PREFIX}%`}`).map((r) => r.datname),
      Date.now(),
    ))
      await dropDatabase(admin, name).catch(() => {});

    const stamp = stamps();
    let build;
    try {
      build = await ensureBuild(stamp.build, log);
      runtime = verifyCopy(DIST, CACHE, build.output);
    } catch (error) {
      if (error instanceof Stop) throw error;
      throw new Stop('构建文件不可读或复制时有变化，请检查工作树与磁盘后重试');
    }
    console.log(build.built ? `构建：${build.seconds} 秒` : '构建：源码没变，用上次的');
    const key = createHash('sha1').update(stamp.server).update(timeBucket(Date.now())).digest('hex').slice(0, 12);
    const template = await ensureTemplate(admin, adminUrl, key, log, runtime);
    console.log(template.built ? `演示库：新灌一份模板（${template.seconds} 秒）` : '演示库：用缓存的模板');
    dbName = runDbName(Date.now(), process.pid);
    await admin.unsafe(`CREATE DATABASE ${quoteIdent(dbName)} TEMPLATE ${quoteIdent(template.name)}`);

    const port = await freePort();
    const env = { DATABASE_URL: databaseUrl(adminUrl, dbName), PORT: String(port), APP_ENV: 'development', STATIC_DIR: runtime.client };
    const files = chosen.run.map((r) => r.file);
    const mock = args.serve ? {} : browserAppMocks(files);
    const appLog = createWriteStream(resolve(CACHE, 'app.log'));
    app = spawn(process.execPath, [runtime.app], { cwd: ROOT, env: { ...process.env, ...env, ...mock }, stdio: ['ignore', 'pipe', 'pipe'] });
    app.stdout.pipe(appLog);
    app.stderr.pipe(appLog);
    const base = `http://127.0.0.1:${port}`;
    if (!(await waitHealthy(base))) throw new Stop('应用没起来，日志在 .cache/verify/app.log', 'fail');

    if (args.serve) {
      console.log(`\n应用开着：${base}（一次性演示库 ${dbName}；演示账号见 docs/EVALUATION.md 第 2 节，例如店主 linlan / yuzu2026）`);
      console.log(`自己跑用例：E2E_BASE_URL=${base} npx playwright test e2e/<文件>.spec.ts --project=${PROJECT}`);
      console.log('Ctrl-C 结束并删库。');
      await new Promise((done) => {
        process.once('SIGINT', done);
        process.once('SIGTERM', done);
      });
      return 0;
    }

    const results = resolve(CACHE, 'results.json');
    rmSync(results, { force: true });
    // 时限：估计用时的两倍，至少 3 分钟；到点还没跑完算「没跑成」，不在本机干等
    const limitMs = Math.max(180, chosen.run.reduce((s, r) => s + r.seconds, 0) * 2) * 1000;
    const pwArgs = [
      'node_modules/@playwright/test/cli.js',
      'test',
      `--project=${PROJECT}`,
      ...files.map(specArg),
      '--reporter=list,json',
      `--output=${resolve(CACHE, 'test-results')}`,
      `--trace=${args.trace ? 'on' : 'off'}`,
    ];
    let timedOut = false;
    const child = spawn(process.execPath, pwArgs, {
      cwd: ROOT,
      env: { ...process.env, ...attendanceFixtureEnv(files, env.DATABASE_URL), E2E_BASE_URL: base, PLAYWRIGHT_JSON_OUTPUT_FILE: results },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (d) => {
        log.write(d);
        process.stdout.write(d);
      });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, limitMs);
    const code = await new Promise((done) => child.on('close', (c, sig) => done(c ?? (sig ? 1 : 0))));
    clearTimeout(timer);
    if (timedOut) return finish({ status: 'blocked', reason: `超过时限 ${Math.round(limitMs / 1000)} 秒还没跑完（交给 CI；要在本机看用 --spec 单独跑）`, files, left: chosen.left });

    let stats = { passed: 0, failed: code === 0 ? 0 : 1, flaky: 0, skipped: 0, failures: [] };
    try {
      stats = summarize(JSON.parse(readFileSync(results, 'utf8')));
    } catch {
      /* 没写出报告：按退出码算 */
    }
    // 与 CI 的每条通道一样：应用开着时自检（会员、营业口径、库存、前台全部 ✓）
    const check = (await run(process.execPath, [runtime.cli, 'check'], { env, log, prefix: '[自检]', echo: onlyProblems })) === 0;
    const ok = code === 0 && stats.failed === 0 && stats.flaky === 0 && check;
    for (const f of stats.failures) {
      console.log(`\n✗ ${f.title}（${f.file}）${f.flaky ? '——重试后才过' : ''}\n  ${f.error}`);
      for (const a of f.attachments) console.log(`  现场：${a}`);
    }
    if (!ok) console.log('\n要看过程：追踪默认关着（省时间），单独重跑那一个文件并打开——npm run verify -- --trace --spec <文件>');
    return finish({ status: ok ? 'pass' : 'fail', files, stats, check, left: chosen.left });
  } catch (e) {
    if (!(e instanceof Stop) || e.status === 'usage') throw e;
    return finish({ status: e.status, reason: e.message });
  } finally {
    try {
      if (app) await stop(app);
    } finally {
      runtime?.close();
    }
    if (admin) {
      if (dbName && !args.keep) await dropDatabase(admin, dbName).catch(() => {});
      else if (dbName) console.log(`库留着：${dbName}（用完 DROP DATABASE）`);
      await admin.end({ timeout: 5 }).catch(() => {});
    }
    log.end();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
    .then((code) => process.exit(code))
    .catch((e) => {
      if (e instanceof Stop) {
        console.error(`✗ ${e.message}`);
        process.exit(e.status === 'usage' ? 2 : e.status === 'fail' ? 1 : 3);
      }
      console.error(e);
      process.exit(3);
    });
}
