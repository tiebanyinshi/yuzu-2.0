// 测试计划（scripts/test-plan.mjs，docs/TESTING.md 第 6 节）：按改动与风险挑用例、按用时分组、迁移的数据风险。不要数据库。
// 这里核对的是「不会少跑」：高风险一定全量，拿不准一定扩大，分组一项不少、不重复。
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { test } from './steps';
// @ts-expect-error 脚本是 .mjs，没有类型声明
import * as planModule from '../scripts/test-plan.mjs';
// @ts-expect-error 同上
import * as shardsModule from '../scripts/ci/shards.mjs';
// @ts-expect-error 同上
import * as migrationsModule from '../scripts/check-migrations.mjs';
// @ts-expect-error 同上
import * as lanesModule from '../scripts/ci/e2e-plan.mjs';
// @ts-expect-error 同上
import * as lockHashModule from '../scripts/ci/lockfile-hash.mjs';
// @ts-expect-error 同上
import * as releaseModule from '../scripts/ci/next-release.mjs';

interface Unit {
  project: string;
  file: string;
}
interface Plan {
  mode: 'full' | 'selective' | 'draft';
  draft: boolean;
  risk: string;
  full: boolean;
  reasons: string[];
  dataWrites: string[];
  integration: { all: boolean; files: string[] };
  e2e: { all: boolean; units: Unit[]; skippedProjects?: string[] };
  jobs: { upgrade: boolean; demo: boolean; canteen: boolean };
}
interface PlanInput {
  changed: string[];
  diffs?: Record<string, string>;
  packageContents?: Record<string, { base: string | null; head: string | null }>;
  tests: string[];
  unitTests: string[];
  specs: string[];
  e2eUnits: Unit[];
  graph: Map<string, string[]> | (() => Map<string, string[]>);
  forceFull?: string;
  draft?: boolean;
  skipTabletOnBackend?: boolean;
}
interface Shard {
  id: string;
  name: string;
  files: string | string[];
  args?: string;
  seconds: number;
}
interface Job {
  id: string;
  name: string;
  lanes: string[];
  seconds: number;
}
const p = planModule as {
  commandsFor: (plan: Plan) => string[];
  globToRegExp: (glob: string) => RegExp;
  classifyFile: (file: string) => { level: string; why: string };
  moduleKeywords: (file: string) => string[];
  nameMatches: (testFile: string, keyword: string) => boolean;
  affectedBy: (changed: string[], graph: Map<string, string[]>, hubs?: string[], depth?: number) => Set<string>;
  hasDataWrite: (diff: string) => boolean;
  isVersionOnlyPackageChange: (file: string, baseContent: string | null, headContent: string | null) => boolean;
  affectsClientLayout: (perFile: { file: string; level: string; why?: string }[]) => boolean;
  TABLET_PROJECTS: string[];
  focusedTests: (input: PlanInput) => { file: string; reason: string; db: boolean }[];
  makePlan: (input: PlanInput) => Plan;
  describePlan: (plan: Plan) => string;
  shardPlan: (plan: Plan, timings: { vitest: Record<string, number>; e2e: Record<string, number> }) => { integration: Shard[]; e2e: Shard[]; e2eJobs: Job[] };
  buildExpectedE2eCounts: (
    plan: Plan,
    shards: { e2e: { id: string; projects: string[]; files: string[] }[] },
    catalog: { totalTests: number; unitCounts: Record<string, number> } | null,
  ) => { total: number; byUnit: Record<string, number>; byLane: Record<string, number>; laneUnits: Record<string, string[]> } | null;
  laneJobs: (lanes: { id: string; name: string; seconds: number }[], lanesPerJob?: number) => Job[];
  playwrightArgs: (projects: string[], files: string[]) => string;
};
const lockHash = lockHashModule as {
  lockfileDepsHash: (raw: string) => string;
};
const rel = releaseModule as {
  parseSemver: (raw: string) => [number, number, number] | null;
  computeNextPatchVersion: (pkgVersion: string, existingTags?: string[]) => string;
  isAutoReleaseCommitMessage: (message?: string) => boolean;
  isReleaseWorthyFile: (file: string, packageContents?: Record<string, { base: string | null; head: string | null }>) => boolean;
  shouldAutoBump: (input: { latestCommitMessage?: string; rangeCommitMessages?: string; changedFiles?: string[]; packageContents?: Record<string, { base: string | null; head: string | null }> }) => {
    bump: boolean;
    reason: string;
    files: string[];
  };
  applyVersionToPackageStrings: (pkgRaw: string, lockRaw: string, nextVersion: string) => { nextPkg: string; nextLock: string };
};
const s = shardsModule as {
  pack: (items: { key: string; seconds: number }[], n: number) => { keys: string[]; seconds: number }[];
  shardCount: (items: { key: string; seconds: number }[], target: number, max: number) => number;
  estimate: (keys: string[], table: Record<string, number>) => { key: string; seconds: number }[];
};
const lanes = lanesModule as {
  attendanceFixtureEnv: (files: string[], db: string) => Record<string, string>;
  browserAppMocks: (files: string[]) => Record<string, string>;
  laneDatabaseUrl: (base: string, k: number) => string;
  lanesOf: (plan: object, jobId: string, opts: { databaseUrl: string; port: number }) => { id: string; port: number; databaseUrl: string; args: string }[];
};
const m = migrationsModule as {
  splitStatements: (sql: string) => string[];
  findRisks: (sql: string) => { rule: string; acknowledged: boolean }[];
};

// 一个小仓库：两个模块、一个共用文件、一个登记处
const graph = new Map<string, string[]>([
  ['src/server/app.ts', ['src/server/modules/dishes.ts', 'src/server/modules/coupons.ts']],
  ['src/server/modules/dishes.ts', ['src/shared/dishes.ts']],
  ['src/server/modules/coupons.ts', []],
  ['src/client/features/dining/DishesPage.tsx', ['src/shared/dishes.ts']],
  ['src/shared/dishes.ts', []],
  ['tests/helpers.ts', ['src/server/app.ts']],
  ['tests/dishes.test.ts', ['tests/helpers.ts']],
  ['tests/coupons.test.ts', ['tests/helpers.ts']],
  ['tests/dishes-shared.test.ts', ['src/shared/dishes.ts']],
  ['tests/frontdesk.test.ts', ['tests/helpers.ts']],
  ['tests/acceptance.test.ts', ['tests/helpers.ts']],
]);
const base: PlanInput = {
  changed: [],
  tests: ['tests/acceptance.test.ts', 'tests/coupons.test.ts', 'tests/dishes-shared.test.ts', 'tests/dishes.test.ts', 'tests/frontdesk.test.ts'],
  unitTests: ['tests/dishes-shared.test.ts'],
  specs: ['e2e/dishes.spec.ts', 'e2e/flows.spec.ts', 'e2e/frontdesk.spec.ts', 'e2e/viewports.spec.ts'],
  e2eUnits: [
    { project: '门店电脑', file: 'e2e/dishes.spec.ts' },
    { project: '门店电脑', file: 'e2e/flows.spec.ts' },
    { project: '门店电脑', file: 'e2e/frontdesk.spec.ts' },
    { project: '门店电脑', file: 'e2e/viewports.spec.ts' },
    { project: '手机', file: 'e2e/viewports.spec.ts' },
  ],
  graph,
};
const plan = (changed: string[], extra: Partial<PlanInput> = {}) => p.makePlan({ ...base, changed, ...extra });

describe('本机按改动选测', () => {
  const focus = (changed: string[], extra: Partial<PlanInput> = {}) => p.focusedTests({ ...base, changed, ...extra });

  it('编辑用例时只跑它本身，空选择不会变成全量', () => {
    expect(focus(['tests/dishes.test.ts'])).toEqual([{ file: 'tests/dishes.test.ts', reason: '改动文件', db: true }]);
    expect(focus(['tests/no-longer-here.test.ts'])).toEqual([]);
    expect(focus([])).toEqual([]);
    expect(focus(['README.md'])).toEqual([]);
  });
  it('沿导入链找单元测试，按模块名找接口测试，多种命中只跑一次', () => {
    const picked = focus(['src/shared/dishes.ts', 'src/server/modules/dishes.ts']);
    expect(picked).toContainEqual({ file: 'tests/dishes-shared.test.ts', db: false, reason: '导入关系' });
    expect(picked).toContainEqual({ file: 'tests/dishes.test.ts', db: true, reason: '模块名' });
    expect(picked.filter((r) => r.file === 'tests/dishes.test.ts')).toHaveLength(1);
    expect(picked.some((r) => r.file === 'tests/acceptance.test.ts')).toBe(false);
  });
  it('模块名未命中时可按业务清单找到跨模块用例', () => {
    const picked = focus(['src/server/modules/inventory/docs.ts'], { tests: ['tests/stock-usage.test.ts'] });
    expect(picked).toEqual([{ file: 'tests/stock-usage.test.ts', reason: '业务清单', db: true }]);
  });
  it('开发选测与高风险的正式计划相互独立', () => {
    const changed = ['src/server/app.ts', 'tests/dishes.test.ts'];
    const official = plan(changed);
    expect(focus(changed).map((r) => r.file)).toContain('tests/dishes.test.ts');
    expect(official.full).toBe(true);
    expect(plan(changed)).toEqual(official);
  });
});

describe('改动分级', () => {
  it('交接前点出顾客小程序专属文件与不可改的 OCR 资源，主线用例和形似的目录不受影响', () => {
    const paths = ['src/server/modules/mp/rules.ts', 'miniprogram/顾客端.ts', 'src/gateway/a.ts', 'src/client/features/mp/admin.tsx', 'src/shared/mp.ts'];
    const text = p.describePlan(plan([...paths, 'src/client/public/concierge/ocr/worker.js']));
    expect(text).toContain('主线禁改');
    for (const file of paths) expect(text).toContain(file);
    expect(text).toContain('第三方 OCR');
    expect(p.describePlan(plan(['tests/mp-entries.test.ts', 'src/server/modules/mp-entries.ts', 'src/shared/mp-other.ts']))).not.toContain('主线禁改');
  });

  it('glob：** 跨目录、* 不跨目录', () => {
    expect(p.globToRegExp('src/server/migrations/**').test('src/server/migrations/200_x.sql')).toBe(true);
    expect(p.globToRegExp('scripts/*.sh').test('scripts/lib/common.sh')).toBe(false);
    expect(p.globToRegExp('src/server/modules/wallet*').test('src/server/modules/wallet-online.ts')).toBe(true);
    expect(p.globToRegExp('tests/**').test('tests/regression/a.test.ts')).toBe(true);
  });

  it('资金、迁移、权限、测试与 CI 本身是高风险；文档、小程序包、代码各归各的；认不出的按高风险', () => {
    for (const f of [
      'src/server/migrations/200_x.sql',
      'src/server/modules/wallet.ts',
      'src/server/modules/frontdesk/visits.ts',
      'src/shared/permissions.ts',
      '.github/workflows/ci.yml',
      'tests/helpers.ts',
      'e2e/nav.ts',
      'package-lock.json',
      'scripts/test-plan.mjs',
      'tests/test-db-mode.ts',
      'scripts/workspace/lab.mjs',
      'scripts/compress-assets.mjs',
      '.dockerignore',
      'src/server/lib/http-kit.ts',
      'mystery.toml',
    ])
      expect(p.classifyFile(f).level, f).toBe('high');
    expect(p.classifyFile('e2e/flows.spec.ts').level).toBe('code');
    expect(p.classifyFile('docs/TESTING.md').level).toBe('docs');
    expect(p.classifyFile('miniprogram/pages/index.ts').level).toBe('mp');
    expect(p.classifyFile('src/server/modules/dishes.ts').level).toBe('code');
  });

  it('共用执行器、步骤、时限或初始数据单独修改也跑全量', () => {
    for (const file of [
      'scripts/workspace/run-lab.mjs',
      'tests/steps.ts',
      'tests/upgrade-timeout.ts',
      'tests/setup-timeouts.ts',
      'tests/setup-database.ts',
      'tests/setup-worker.ts',
      'tests/store-fixture.ts',
    ]) {
      expect(p.classifyFile(file).level, file).toBe('high');
    }
  });

  it('模块名：目录与文件两层、去掉版本后缀、连字符取第一段；mp 这样的短词只认文件名开头', () => {
    expect(p.moduleKeywords('src/server/modules/dining-v8117.ts')).toEqual(expect.arrayContaining(['dining-v8117', 'dining']));
    expect(p.moduleKeywords('src/server/modules/mp/recharge.ts')).toEqual(expect.arrayContaining(['mp', 'recharge']));
    expect(p.moduleKeywords('src/server/modules/coupon-campaigns.ts')).toEqual(expect.arrayContaining(['coupon-campaigns', 'coupon']));
    expect(p.moduleKeywords('docs/TESTING.md')).toEqual([]);
    expect(p.nameMatches('tests/mp-recharge.test.ts', 'mp')).toBe(true);
    expect(p.nameMatches('tests/ai-mask.test.ts', 'mp')).toBe(false);
    expect(p.nameMatches('tests/coupon-campaigns.test.ts', 'coupons')).toBe(true);
  });

  it('受影响的文件：沿「谁引了我」往上找，不经过登记处，至多给定的层数', () => {
    const hit = p.affectedBy(['src/shared/dishes.ts'], graph, ['src/server/app.ts', 'tests/helpers.ts'], 3);
    expect(hit.has('src/server/modules/dishes.ts')).toBe(true);
    expect(hit.has('tests/dishes-shared.test.ts')).toBe(true);
    expect(hit.has('src/server/app.ts')).toBe(true); // 登记处本身算受影响，但不再往上
    expect(hit.has('tests/helpers.ts')).toBe(false);
    expect(p.affectedBy(['src/shared/dishes.ts'], graph, [], 1).has('src/server/app.ts')).toBe(false);
  });

  it('改动里有写数据的语句（增删的行），才算数据写入', () => {
    expect(p.hasDataWrite('+  await tx`UPDATE dishes SET price = ${x} WHERE id = ${id}`')).toBe(true);
    expect(p.hasDataWrite('-  SELECT * FROM members FOR UPDATE')).toBe(true);
    expect(p.hasDataWrite('   await tx`DELETE FROM x`')).toBe(false); // 上下文行，不是改动
    expect(p.hasDataWrite('+  const label = "更新"')).toBe(false);
  });
});

describe('挑用例', () => {
  it('高风险：全量，四个 job 都跑', () => {
    for (const file of ['src/server/modules/wallet.ts', 'src/server/cli.ts', 'src/server/cli/arguments.ts', 'src/server/cli/database.ts', 'src/server/cli/demo.ts']) {
      const r = plan([file]);
      expect(r.full, file).toBe(true);
      expect(r.integration.all && r.e2e.all).toBe(true);
      expect(r.integration.files).not.toContain('tests/dishes-shared.test.ts'); // 秒级的在静态检查里跑
      expect(r.e2e.units).toHaveLength(base.e2eUnits.length);
      expect(r.jobs).toEqual({ upgrade: true, demo: true, canteen: true });
    }
  });

  test('显式全量与纯文档改动', async ({ step }) => {
    await step('要全量（main 上、ci:full、[ci full]）：照全量', () => {
      const full = plan(['docs/TESTING.md'], { forceFull: 'main 上的推送' });
      expect(full.full).toBe(true);
      expect(p.commandsFor(full)).toEqual(['npm run test:quick -- --all', expect.stringContaining('npx playwright test')]);
    });

    await step('只改文档：不跑集成测试与浏览器验收', () => {
      const r = plan(['docs/TESTING.md']);
      expect(r.risk).toBe('docs');
      expect(p.commandsFor(r)).toEqual(['npm run test:unit']);
      expect(r.integration.files).toEqual([]);
      expect(r.e2e.units).toEqual([]);
    });
  });

  it('只有按影响挑选时才构建导入图，挑出的范围不变', () => {
    let calls = 0;
    const lazy = {
      graph: () => {
        calls++;
        return graph;
      },
    };
    const file = ['src/server/modules/dishes.ts'];
    plan(file, { ...lazy, draft: true });
    plan(file, { ...lazy, forceFull: 'main' });
    plan(['scripts/test-plan.mjs'], lazy);
    plan(['docs/TESTING.md'], lazy);
    expect(calls).toBe(0);
    expect(plan(file, lazy)).toEqual(plan(file));
    expect(calls).toBe(1);
  });

  it('一般代码：受影响的 + 模块名对上的 + 核心回归；浏览器用例按模块名找，加完整收银流程', () => {
    const r = plan(['src/server/modules/dishes.ts']);
    expect(r.full).toBe(false);
    expect(r.integration.files).toEqual(['tests/acceptance.test.ts', 'tests/dishes.test.ts']);
    expect(p.commandsFor(r).slice(0, 2)).toEqual(['npm run test:unit', 'npx vitest run tests/acceptance.test.ts tests/dishes.test.ts']);
    expect(r.e2e.units.map((u) => u.file).sort()).toEqual(['e2e/dishes.spec.ts', 'e2e/flows.spec.ts']); // 只改服务端：不加页面布局冒烟
    expect(r.jobs.upgrade).toBe(false);
  });

  test('数据写入、跨模块与页面改动的选测范围', async ({ step }) => {
    await step('数据写入：单列出来，另加数据一致性的用例', () => {
      const r = plan(['src/server/modules/dishes.ts'], { diffs: { 'src/server/modules/dishes.ts': '+ await tx`INSERT INTO dishes (name) VALUES (${n})`' } });
      expect(r.risk).toBe('data');
      expect(r.dataWrites).toEqual(['src/server/modules/dishes.ts']);
      expect(r.reasons.join()).toContain('数据写入');
    });

    await step('拿不准就扩大：改了服务端却对不上集成测试 → 集成测试全量；改了页面却对不上浏览器用例 → 浏览器验收全量', () => {
      const g = new Map(graph).set('src/server/modules/linen.ts', []).set('src/client/features/linen/LinenPage.tsx', []);
      const server = plan(['src/server/modules/linen.ts'], { graph: g });
      expect(server.integration.all).toBe(true);
      const client = plan(['src/client/features/linen/LinenPage.tsx'], { graph: g });
      expect(client.e2e.all).toBe(true);
    });

    await step('影响面太广（模块数超过上限）：真按全量——mode、full、四个 job 与说明一致（本机运维 2026-12-11：说明写「全量」、结果却是挑选）', () => {
      const ab = 'abcdefghijklmnopqrstuvwxyz';
      const files = Array.from({ length: 30 }, (_, i) => `src/server/modules/q${ab[i % 26]}${ab[Math.floor(i / 26)]}z.ts`);
      const r = plan(files, { graph: new Map([...graph, ...files.map((f) => [f, []] as [string, string[]])]) });
      expect(r.reasons.join()).toContain('影响面太广');
      expect(r).toMatchObject({ mode: 'full', full: true, jobs: { upgrade: true, demo: true, canteen: true } });
      expect(r.integration.all && r.e2e.all).toBe(true);
      expect(r.e2e.units).toHaveLength(base.e2eUnits.length);
      expect(p.makePlan({ ...base, changed: files, draft: true }).mode).toBe('draft'); // 草稿照旧只快检
    });

    await step('员工食堂有自己的浏览器验收（门口终端、staff 域名提示页）：改到就跑那个 job（Codex 审查 001ebb4；8.2.47 起巡场、设计台不在里面）', () => {
      for (const f of [
        'src/server/modules/canteen/portal.ts',
        'src/client/features/canteen-terminal/CanteenTerminalPage.tsx',
        'src/client/canteen-kit/voice.ts',
        'src/shared/canteen.ts',
        'e2e-canteen/retired.spec.ts',
      ])
        expect(plan([f]).jobs.canteen, f).toBe(true);
      for (const f of ['src/server/modules/dishes.ts', 'src/server/modules/patrol/routes.ts', 'src/client/features/studio/StudioPage.tsx']) expect(plan([f]).jobs.canteen, f).toBe(false);
    });

    await step('文件名对不上的用例靠对照表补上：改预约页要跑 requests-1114（Codex 审查 a88acd1）', () => {
      const extra = { specs: [...base.specs, 'e2e/requests-1114.spec.ts'], e2eUnits: [...base.e2eUnits, { project: '门店电脑', file: 'e2e/requests-1114.spec.ts' }] };
      const r = plan(['src/client/features/bookings/BookingsPage.tsx'], extra);
      expect(r.e2e.units.map((u) => u.file)).toContain('e2e/requests-1114.spec.ts');
    });

    await step('改建档表单要跑建档渠道与目标设备的浏览器用例（Codex 审查 a28c2c9）', () => {
      const more = ['e2e/admin-v060.spec.ts', 'e2e/target-devices.spec.ts'];
      const extra = { specs: [...base.specs, ...more], e2eUnits: [...base.e2eUnits, ...more.map((file) => ({ project: '门店电脑', file }))] };
      const files = plan(['src/client/features/workbench/MemberFormDialog.tsx'], extra).e2e.units.map((u) => u.file);
      expect(files).toEqual(expect.arrayContaining(more));
    });

    await step('改了页面：另加目标设备与视口冒烟（各尺寸都跑）', () => {
      const units = plan(['src/client/features/dining/DishesPage.tsx']).e2e.units;
      expect(units.filter((u) => u.file === 'e2e/viewports.spec.ts')).toHaveLength(2);
      expect(units.map((u) => u.file)).toContain('e2e/dishes.spec.ts');
    });
  });

  it('改了用例文件本身：跑它', () => {
    const r = plan(['tests/frontdesk.test.ts', 'e2e/viewports.spec.ts']);
    expect(r.integration.files).toContain('tests/frontdesk.test.ts');
    expect(r.e2e.units.filter((u) => u.file === 'e2e/viewports.spec.ts')).toHaveLength(2); // 两个尺寸都跑
  });

  it('package.json / package-lock.json 仅改根版本号时不触发全量；改依赖、脚本、缺内容或非法 JSON 一律仍按全量', () => {
    const pkgOld = JSON.stringify({ name: 'yuzu', version: '8.3.84', scripts: { build: 'vite' }, dependencies: { fastify: '5.0.0' } });
    const pkgBump = JSON.stringify({ name: 'yuzu', version: '8.3.85', scripts: { build: 'vite' }, dependencies: { fastify: '5.0.0' } });
    const pkgDep = JSON.stringify({ name: 'yuzu', version: '8.3.85', scripts: { build: 'vite' }, dependencies: { fastify: '5.1.0' } });
    const pkgScript = JSON.stringify({ name: 'yuzu', version: '8.3.85', scripts: { build: 'vite && echo 1' }, dependencies: { fastify: '5.0.0' } });
    const lockOld = JSON.stringify({
      name: 'yuzu',
      version: '8.3.84',
      lockfileVersion: 3,
      packages: { '': { name: 'yuzu', version: '8.3.84', dependencies: { fastify: '5.0.0' } }, 'node_modules/fastify': { version: '5.0.0' } },
    });
    const lockBump = JSON.stringify({
      name: 'yuzu',
      version: '8.3.85',
      lockfileVersion: 3,
      packages: { '': { name: 'yuzu', version: '8.3.85', dependencies: { fastify: '5.0.0' } }, 'node_modules/fastify': { version: '5.0.0' } },
    });
    const lockDep = JSON.stringify({
      name: 'yuzu',
      version: '8.3.85',
      lockfileVersion: 3,
      packages: { '': { name: 'yuzu', version: '8.3.85', dependencies: { fastify: '5.0.0' } }, 'node_modules/fastify': { version: '5.0.1' } },
    });
    const lockDropRootVer = JSON.stringify({
      name: 'yuzu',
      version: '8.3.85',
      lockfileVersion: 3,
      packages: { '': { name: 'yuzu', dependencies: { fastify: '5.0.0' } }, 'node_modules/fastify': { version: '5.0.0' } },
    });

    expect(p.isVersionOnlyPackageChange('package.json', pkgOld, pkgBump)).toBe(true);
    expect(p.isVersionOnlyPackageChange('package-lock.json', lockOld, lockBump)).toBe(true);
    expect(p.isVersionOnlyPackageChange('package.json', pkgOld, pkgDep)).toBe(false);
    expect(p.isVersionOnlyPackageChange('package.json', pkgOld, pkgScript)).toBe(false);
    expect(p.isVersionOnlyPackageChange('package-lock.json', lockOld, lockDep)).toBe(false);
    expect(p.isVersionOnlyPackageChange('package-lock.json', lockOld, lockDropRootVer)).toBe(false);
    expect(p.isVersionOnlyPackageChange('package.json', null, pkgBump)).toBe(false);
    expect(p.isVersionOnlyPackageChange('package.json', '{bad', pkgBump)).toBe(false);
    expect(p.isVersionOnlyPackageChange('other.json', pkgOld, pkgBump)).toBe(false);

    // 文档 + 纯版本号：不跑集成与 E2E
    const docsBump = plan(['CHANGELOG.md', 'package.json', 'package-lock.json'], {
      packageContents: { 'package.json': { base: pkgOld, head: pkgBump }, 'package-lock.json': { base: lockOld, head: lockBump } },
    });
    expect(docsBump.full).toBe(false);
    expect(docsBump.risk).toBe('docs');
    expect(docsBump.integration.files).toEqual([]);
    expect(docsBump.e2e.units).toEqual([]);
    expect(docsBump.reasons.join(' ')).toContain('仅改版本号');

    // 一般代码 + 纯版本号：按改动挑选
    const codeBump = plan(['src/server/modules/dishes.ts', 'package.json', 'package-lock.json'], {
      packageContents: { 'package.json': { base: pkgOld, head: pkgBump }, 'package-lock.json': { base: lockOld, head: lockBump } },
    });
    expect(codeBump.full).toBe(false);
    expect(codeBump.risk).toBe('code');
    expect(codeBump.integration.files).toEqual(['tests/acceptance.test.ts', 'tests/dishes.test.ts']);

    // 未传原文（fail-closed）或改了依赖：照旧全量
    expect(plan(['package.json']).full).toBe(true);
    expect(plan(['package.json'], { packageContents: { 'package.json': { base: pkgOld, head: pkgDep } } }).full).toBe(true);
    expect(plan(['package-lock.json'], { packageContents: { 'package-lock.json': { base: lockOld, head: lockDep } } }).full).toBe(true);

    // npm 缓存摘要：仅改根版本号哈希不变，改依赖即变，非法 JSON 回退原文哈希
    expect(lockHash.lockfileDepsHash(lockOld)).toBe(lockHash.lockfileDepsHash(lockBump));
    expect(lockHash.lockfileDepsHash(lockOld)).not.toBe(lockHash.lockfileDepsHash(lockDep));
    expect(lockHash.lockfileDepsHash('{a')).not.toBe(lockHash.lockfileDepsHash('{b'));
  });
});

describe('分组', () => {
  test('分组用时与文件覆盖', async ({ step }) => {
    await step('最长的先放、放进最空的一组；同样的输入分法一样；组数不超过项数', () => {
      const items = [
        { key: 'a', seconds: 10 },
        { key: 'b', seconds: 9 },
        { key: 'c', seconds: 5 },
        { key: 'd', seconds: 4 },
        { key: 'e', seconds: 1 },
      ];
      const g = s.pack(items, 2);
      expect(g.map((x) => x.seconds).sort()).toEqual([14, 15]);
      expect(g.flatMap((x) => x.keys).sort()).toEqual(['a', 'b', 'c', 'd', 'e']);
      expect(s.pack(items, 2)).toEqual(g);
      expect(s.pack(items.slice(0, 1), 4)).toHaveLength(1);
      expect(s.shardCount(items, 10, 4)).toBe(3);
      expect(s.shardCount(items, 1, 4)).toBe(4);
      expect(s.estimate(['a', 'z'], { a: 3, b: 7, c: 5 })).toEqual([
        { key: 'a', seconds: 3 },
        { key: 'z', seconds: 5 },
      ]);
    });

    await step('全量时各组合起来一项不少、不重复；一条通道只跑一个尺寸；文件名转义并锚在结尾', () => {
      const r = plan(['src/server/modules/wallet.ts']);
      const sh = p.shardPlan(r, { vitest: {}, e2e: {} });
      const files = sh.integration.flatMap((x) => String(x.files).split(' '));
      expect(files.sort()).toEqual([...r.integration.files].sort());
      expect(new Set(files).size).toBe(files.length);
      // 用时表是空的：每个尺寸一条通道，全量时只写尺寸不列文件（新加的用例文件一定跑到）
      expect(sh.e2e.map((x) => [x.id, x.args])).toEqual([
        ['s1', "'--project=门店电脑'"],
        ['o1', "'--project=手机'"],
      ]);
      expect(sh.e2eJobs).toEqual([{ id: 'b1', name: '1/1：门店电脑、手机', lanes: ['s1', 'o1'], seconds: 4 }]);
      expect(p.playwrightArgs(['门店电脑'], ['e2e/erp.spec.ts'])).toBe("'--project=门店电脑' 'e2e/erp\\.spec\\.ts$'");
    });

    await step('一个尺寸要分成几条通道时逐个列文件，合起来一项不少、不重复；两条通道放一台机器', () => {
      const r = plan(['src/server/modules/wallet.ts']);
      const e2e = {
        '门店电脑|e2e/dishes.spec.ts': 300,
        '门店电脑|e2e/flows.spec.ts': 250,
        '门店电脑|e2e/frontdesk.spec.ts': 200,
        '门店电脑|e2e/viewports.spec.ts': 100,
        '手机|e2e/viewports.spec.ts': 50,
      };
      const sh = p.shardPlan(r, { vitest: {}, e2e });
      const store = sh.e2e.filter((x) => x.id.startsWith('s'));
      expect(store.length).toBeGreaterThan(1);
      const storeFiles = store.flatMap((x) => x.files as string[]);
      expect(storeFiles.sort()).toEqual(['e2e/dishes.spec.ts', 'e2e/flows.spec.ts', 'e2e/frontdesk.spec.ts', 'e2e/viewports.spec.ts']);
      for (const lane of sh.e2e) expect(String(lane.args).match(/--project=/g)).toHaveLength(1);
      expect(store.every((x) => String(x.args).startsWith("'--project=门店电脑' "))).toBe(true);
      // 每条通道正好在一台机器上；每台至多 2 条
      const placed = sh.e2eJobs.flatMap((j) => j.lanes);
      expect(placed.sort()).toEqual(sh.e2e.map((x) => x.id).sort());
      expect(sh.e2eJobs.every((j) => j.lanes.length <= 2)).toBe(true);
      expect(p.shardPlan(r, { vitest: {}, e2e })).toEqual(sh);
    });

    await step('通道放上机器：按用时从长到短蛇形配对，最长的几条不在同一台，且最重通道优先配最轻或独占', () => {
      const lanes = [300, 290, 280, 100, 90].map((seconds, i) => ({ id: `l${i + 1}`, name: `L${i + 1}`, seconds }));
      const jobs = p.laneJobs(lanes, 2);
      expect(jobs.map((j) => j.lanes)).toEqual([['l1'], ['l2', 'l5'], ['l3', 'l4']]);
      expect(jobs.map((j) => j.seconds)).toEqual([300, 290, 280]);
      const even = [320, 310, 300, 290, 120, 100].map((seconds, i) => ({ id: `l${i + 1}`, name: `L${i + 1}`, seconds }));
      expect(p.laneJobs(even, 2).map((j) => j.lanes)).toEqual([
        ['l1', 'l6'],
        ['l2', 'l5'],
        ['l3', 'l4'],
      ]);
      expect(p.laneJobs(lanes, 3).map((j) => j.lanes.length)).toEqual([3, 2]);
      expect(p.laneJobs([], 2)).toEqual([]);
    });
  });

  it('文件名里有不能放进命令行的字符：拒绝', () => {
    const bad = { ...plan(['README.md']), integration: { all: false, files: ["tests/x';rm -rf /;'.test.ts"] } };
    expect(() => p.shardPlan(bad, { vitest: {}, e2e: {} })).toThrow('不能放进命令行');
  });
});

describe('浏览器验收的通道（scripts/ci/e2e-plan.mjs）', () => {
  it('每条通道自己的库与端口：第一条用 DATABASE_URL 本身，其余库名加 _l2、_l3，端口往后加 1', () => {
    const base = 'postgres://yuzu:x@127.0.0.1:5432/yuzu_e2e';
    expect(lanes.browserAppMocks(['e2e/dining.spec.ts'])).toEqual({});
    expect(lanes.browserAppMocks(['e2e/oa-attendance-setup.spec.ts'])).toEqual({ GEO_PROVIDER: 'mock' });
    expect(lanes.browserAppMocks(['e2e/platform-verify.spec.ts'])).toEqual({});
    expect(lanes.browserAppMocks(['e2e/oa-attendance-setup.spec.ts', 'e2e/platform-verify.spec.ts'])).toEqual({ GEO_PROVIDER: 'mock' });
    for (const file of ['e2e/oa-attendance.spec.ts', 'e2e/oa-mobile.spec.ts']) {
      const second = lanes.laneDatabaseUrl(base, 1);
      expect(lanes.attendanceFixtureEnv([file], second)).toEqual({ E2E_OA_FIXTURE_DB: second });
    }
    expect(lanes.attendanceFixtureEnv(['e2e/oa-attendance-setup.spec.ts'], base)).toEqual({ E2E_OA_FIXTURE_DB: '' });
    expect(lanes.laneDatabaseUrl(base, 0)).toBe(base);
    expect(lanes.laneDatabaseUrl(base, 1)).toBe('postgres://yuzu:x@127.0.0.1:5432/yuzu_e2e_l2');
    const r = plan(['src/server/modules/wallet.ts']);
    const shards = p.shardPlan(r, { vitest: {}, e2e: {} });
    const got = lanes.lanesOf({ shards }, 'b1', { databaseUrl: base, port: 8080 });
    expect(got.map((l) => [l.id, l.port, l.databaseUrl])).toEqual([
      ['s1', 8080, base],
      ['o1', 8081, 'postgres://yuzu:x@127.0.0.1:5432/yuzu_e2e_l2'],
    ]);
    expect(() => lanes.lanesOf({ shards }, 'b9', { databaseUrl: base, port: 8080 })).toThrow('没有浏览器验收的 job');
  });
});

test('迁移的数据风险', async ({ step }) => {
  await step('拆语句：跳过字符串、$$ 块与注释里的分号', () => {
    const sql = "-- a; b\nINSERT INTO t VALUES ('x;y');\nDO $$ BEGIN PERFORM 1; END $$;\nSELECT 1";
    expect(m.splitStatements(sql)).toHaveLength(3);
  });
  await step('删数据、整表改写、改账本、改类型、改名、加 NOT NULL、重建作废约束都报出来', () => {
    const rules = (sql: string) => m.findRisks(sql).map((f) => f.rule);
    expect(rules('ALTER TABLE x DROP COLUMN y;')).toEqual(['drop']);
    expect(rules('UPDATE dishes SET price = 0;')).toEqual(['unbounded-write']);
    expect(rules('UPDATE dishes SET price = 0 WHERE id = 1;')).toEqual([]);
    expect(rules('UPDATE ledger_entries SET amount = 0 WHERE id = 1;')).toEqual(['ledger-write']);
    // 带别名、schema、引号的也认（Codex 审查 001ebb4）；名字只是前缀相同的别的表不算
    expect(rules('UPDATE ledger_entries l SET amount_cents = 0 WHERE l.id = 1;')).toEqual(['ledger-write']);
    expect(rules('DELETE FROM public.ledger_entries WHERE id = 1;')).toEqual(['ledger-write']);
    expect(rules('UPDATE public."recharges" AS r SET note = 1 WHERE r.id = 1;')).toEqual(['ledger-write']);
    expect(rules('UPDATE ledger_entries_archive SET a = 1 WHERE id = 1;')).toEqual([]);
    // UPSERT 与 MERGE 会改已有行（Codex 审查 692dc3c）；只追加的 INSERT、DO NOTHING 不算
    expect(rules('INSERT INTO ledger_entries SELECT * FROM ledger_entries WHERE true ON CONFLICT (id) DO UPDATE SET principal_after = 0;')).toEqual(['ledger-write']);
    expect(rules('MERGE INTO public.recharges r USING x ON r.id = x.id WHEN MATCHED THEN UPDATE SET amount = 0;')).toEqual(['ledger-write']);
    expect(rules('INSERT INTO ledger_entries (id) VALUES (1) ON CONFLICT (id) DO NOTHING;')).toEqual([]);
    expect(rules('INSERT INTO ledger_entries (id) VALUES (1);')).toEqual([]);
    expect(rules('UPDATE dishes d SET price = 0;')).toEqual(['unbounded-write']);
    expect(rules('ALTER TABLE x ALTER COLUMN y TYPE bigint;')).toEqual(['type-change']);
    expect(rules('ALTER TABLE x RENAME COLUMN a TO b;')).toEqual(['rename']);
    expect(rules('ALTER TABLE x ALTER COLUMN y SET NOT NULL;')).toEqual(['not-null']);
    expect(rules('ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check;')).toEqual(['fence-constraint']);
    // 照 162 的写法读出原表达式再追加：不报
    expect(rules("DO $$ BEGIN SELECT pg_get_expr(conbin, conrelid) INTO e FROM pg_constraint; EXECUTE 'ALTER TABLE op_fences DROP CONSTRAINT op_fences_op_type_check'; END $$;")).toEqual([]);
    // 加表、加列、建索引：不报
    expect(rules('CREATE TABLE x (id int); ALTER TABLE x ADD COLUMN y text; CREATE INDEX ON x (y);')).toEqual([]);
  });
  await step('写了「-- 风险已知：原因」算说明过', () => {
    expect(m.findRisks('-- 风险已知：这张表 8.1.3 起没人写，先导出备份\nDROP TABLE old_drafts;').map((f) => f.acknowledged)).toEqual([true]);
    expect(m.findRisks('DROP TABLE old_drafts;').map((f) => f.acknowledged)).toEqual([false]);
  });
});

const runReport = (kind: 'vitest' | 'e2e') => (planJson: object, reports: Record<string, object>) => {
  const dir = mkdtempSync(join(tmpdir(), kind + '-summary-'));
  const results = join(dir, 'results');
  try {
    mkdirSync(results);
    writeFileSync(join(dir, 'plan.json'), JSON.stringify(planJson));
    for (const [name, r] of Object.entries(reports)) writeFileSync(join(results, `${name}.json`), JSON.stringify(r));
    execFileSync(process.execPath, [`scripts/ci/${kind}-summary.mjs`, join(dir, 'plan.json'), results], { encoding: 'utf8', stdio: 'pipe', env: { ...process.env, GITHUB_STEP_SUMMARY: '' } });
    return 0;
  } catch (e) {
    return (e as { status: number }).status;
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
};

describe('集成测试汇总', () => {
  const run = runReport('vitest');
  const planJson = { integration: { all: false, files: ['tests/a.test.ts', 'tests/b.test.ts'] }, shards: { integration: [{}, {}] } };
  const report = (files: string[], status = 'passed') => ({
    success: status === 'passed',
    numTotalTests: files.length,
    numFailedTests: status === 'passed' ? 0 : 1,
    numPassedTests: status === 'passed' ? files.length : 0,
    numPendingTests: 0,
    numTodoTests: 0,
    testResults: files.map((f) => ({ name: `${process.cwd()}/${f}`, status, assertionResults: [{ status }] })),
  });

  it('一项不少、没有失败：通过', () => {
    expect(run(planJson, { i1: report(['tests/a.test.ts']), i2: report(['tests/b.test.ts']) })).toBe(0);
  });
  it('同组步骤全部通过才计入场景，不能用成功的外层包装掩盖失败或缺项', () => {
    const left = report(['tests/a.test.ts']);
    const check = (r: object) => run(planJson, { i1: r, i2: report(['tests/b.test.ts']) });
    const detail = (assertionResults: object[]) => ({ ...left, testResults: [{ ...left.testResults[0], assertionResults }] });
    const group = (steps: unknown) => detail([{ status: 'passed', meta: { steps } }]);
    expect(check(group(['打款', '冲销']))).toBe(0);
    for (const r of [
      { ...left, numTotalTests: 2 },
      { ...left, numFailedTests: 1 },
      { ...left, numPendingTests: 1 },
      { ...left, numTodoTests: 1 },
      { ...left, numFailedTestSuites: 1 },
      { ...left, numPendingTestSuites: 1 },
      { ...left, testResults: {} },
      detail([{ status: 'passed', failureMessages: ['出错'] }]),
      detail([]),
      detail([{ status: 'skipped' }]),
      group([]),
      group(['打款', '打款']),
      group([' ']),
      group([false]),
      group('不是数组'),
    ])
      expect(check(r), JSON.stringify(r)).toBe(1);
  });
  it('少一组、少一个文件、有失败、跑了两次：都不通过', () => {
    expect(run(planJson, { i1: report(['tests/a.test.ts']) })).toBe(1);
    expect(run(planJson, { i1: report(['tests/a.test.ts']), i2: report([]) })).toBe(1);
    expect(run(planJson, { i1: report(['tests/a.test.ts']), i2: report(['tests/b.test.ts'], 'failed') })).toBe(1);
    expect(run(planJson, { i1: report(['tests/a.test.ts', 'tests/b.test.ts']), i2: report(['tests/b.test.ts']) })).toBe(1);
  });
});

describe('浏览器验收汇总（复用 plan 阶段 expectedCounts）', () => {
  const runSummary = runReport('e2e');
  const makeReport = (items: { project: string; file: string; count: number }[], overrides: Partial<{ expected: number; skipped: number; unexpected: number; flaky: number }> = {}) => {
    const total = items.reduce((a, b) => a + b.count, 0);
    return {
      stats: { expected: overrides.expected ?? total, skipped: overrides.skipped ?? 0, unexpected: overrides.unexpected ?? 0, flaky: overrides.flaky ?? 0, duration: 1000 },
      suites: items.map((it) => ({
        file: it.file.replace(/^e2e\//, ''),
        specs: Array.from({ length: it.count }, (_, i) => {
          const status = i < (overrides.skipped ?? 0) ? 'skipped' : 'passed';
          return { line: 1, column: 1, title: `场景 ${i}`, tests: [{ projectName: it.project, status: status === 'passed' ? 'expected' : 'skipped', expectedStatus: status, results: [{ status }] }] };
        }),
      })),
    };
  };
  const fullPlan = plan(['src/server/modules/wallet.ts']);
  const shards = {
    e2e: [
      { id: 's1', name: '门店电脑 1/2', projects: ['门店电脑'], files: ['e2e/dishes.spec.ts', 'e2e/flows.spec.ts'], seconds: 10 },
      { id: 's2', name: '门店电脑 2/2', projects: ['门店电脑'], files: ['e2e/frontdesk.spec.ts', 'e2e/viewports.spec.ts'], seconds: 10 },
      { id: 'o1', name: '手机', projects: ['手机'], files: [], seconds: 5 },
    ],
    e2eJobs: [{ id: 'b1' }, { id: 'b2' }],
  };
  const catalog = {
    totalTests: 10,
    unitCounts: {
      '门店电脑|e2e/dishes.spec.ts': 2,
      '门店电脑|e2e/flows.spec.ts': 3,
      '门店电脑|e2e/frontdesk.spec.ts': 1,
      '门店电脑|e2e/viewports.spec.ts': 2,
      '手机|e2e/viewports.spec.ts': 2,
    },
  };
  const expectedCounts = p.buildExpectedE2eCounts(fullPlan, shards, catalog)!;
  const planDoc = { ...fullPlan, e2e: { ...fullPlan.e2e, expectedCounts }, shards };
  const okReports = {
    s1: makeReport([
      { project: '门店电脑', file: 'e2e/dishes.spec.ts', count: 2 },
      { project: '门店电脑', file: 'e2e/flows.spec.ts', count: 3 },
    ]),
    s2: makeReport([
      { project: '门店电脑', file: 'e2e/frontdesk.spec.ts', count: 1 },
      { project: '门店电脑', file: 'e2e/viewports.spec.ts', count: 2 },
    ]),
    o1: makeReport([{ project: '手机', file: 'e2e/viewports.spec.ts', count: 2 }], { expected: 1, skipped: 1 }),
  };

  test('通道和用例完整性', async ({ step }) => {
    await step('通道齐全、逐单元精确一致、无失败无重试：通过', () => {
      expect(expectedCounts.byLane).toEqual({ s1: 5, s2: 3, o1: 2 });
      expect(runSummary(planDoc, okReports)).toBe(0);
    });
    await step('同一用例跨尺寸的行列不同仍能配对；分组不同或同一尺寸重复交同名结果不能抵数', () => {
      const reports = structuredClone(okReports);
      const phone = reports.o1.suites[0]!;
      Object.assign(phone.specs[0]!, { line: 44, column: 8 });
      expect(runSummary(planDoc, reports)).toBe(0);
      Object.assign(phone, { title: '另一组' });
      expect(runSummary(planDoc, reports)).toBe(1);
      const duplicate = structuredClone(okReports);
      const desktop = duplicate.s2.suites[1]!.specs;
      Object.assign(desktop[1]!, { title: desktop[0]!.title, line: 39 });
      expect(runSummary(planDoc, duplicate)).toBe(1);
    });
    await step('同一行的两项中，一项在全部尺寸跳过，计数齐全也不能放行全量', () => {
      // 手机上第一项跳过。让门店电脑也跳过第一项，同一行生成的第二项照常通过。
      const reports = structuredClone(okReports);
      const first = reports.s2.suites[1]!.specs[0]!.tests[0]!;
      Object.assign(first, { status: 'skipped', expectedStatus: 'skipped', results: [{ status: 'skipped' }] });
      reports.s2.stats.expected--;
      reports.s2.stats.skipped++;
      expect(runSummary(planDoc, reports)).toBe(1);
      expect(runSummary({ ...planDoc, e2e: { ...planDoc.e2e, all: false } }, reports)).toBe(0);
    });
    await step('少通道、少用例、多跑非计划文件、单元错配、有失败、有重试或总数对不上：全部拦截', () => {
      expect(runSummary(planDoc, { s1: okReports.s1, s2: okReports.s2 })).toBe(1);
      expect(runSummary(planDoc, { ...okReports, o1: makeReport([{ project: '手机', file: 'e2e/viewports.spec.ts', count: 1 }]) })).toBe(1);
      // 总数凑对（2+3=5）但文件错配：必须拦住
      expect(
        runSummary(planDoc, {
          ...okReports,
          s1: makeReport([
            { project: '门店电脑', file: 'e2e/dishes.spec.ts', count: 4 },
            { project: '门店电脑', file: 'e2e/flows.spec.ts', count: 1 },
          ]),
        }),
      ).toBe(1);
      expect(
        runSummary(planDoc, {
          ...okReports,
          o1: makeReport([
            { project: '手机', file: 'e2e/viewports.spec.ts', count: 2 },
            { project: '手机', file: 'e2e/extra.spec.ts', count: 1 },
          ]),
        }),
      ).toBe(1);
      expect(runSummary(planDoc, { ...okReports, o1: makeReport([{ project: '手机', file: 'e2e/viewports.spec.ts', count: 2 }], { expected: 1, unexpected: 1 }) })).toBe(1);
      expect(runSummary(planDoc, { ...okReports, o1: makeReport([{ project: '手机', file: 'e2e/viewports.spec.ts', count: 2 }], { expected: 1, flaky: 1 }) })).toBe(1);
      expect(runSummary({ ...planDoc, e2e: { ...planDoc.e2e, expectedCounts: { ...expectedCounts, total: 11 } } }, okReports)).toBe(1);
    });
  });
});

describe('草稿 PR 快检与纯后端 PR 跳过平板尺寸（2026-12-06）', () => {
  const unitsWithTablet: Unit[] = [
    ...base.e2eUnits,
    { project: '平板横屏', file: 'e2e/dishes.spec.ts' },
    { project: '平板竖屏', file: 'e2e/dishes.spec.ts' },
    { project: '平板横屏', file: 'e2e/flows.spec.ts' },
    { project: '平板竖屏', file: 'e2e/flows.spec.ts' },
    { project: '平板横屏', file: 'e2e/frontdesk.spec.ts' },
    { project: '平板竖屏', file: 'e2e/frontdesk.spec.ts' },
    { project: '平板横屏', file: 'e2e/viewports.spec.ts' },
    { project: '平板竖屏', file: 'e2e/viewports.spec.ts' },
  ];

  it('草稿 PR 有代码或高风险改动：只跑核心集成回归与门店电脑 flows，跳过 upgrade/demo/canteen；ci:full 覆盖回全量', () => {
    const r = plan(['src/server/modules/wallet.ts'], { draft: true, e2eUnits: unitsWithTablet });
    expect(r.mode).toBe('draft');
    expect(r.draft).toBe(true);
    expect(r.full).toBe(false);
    expect(r.risk).toBe('high');
    expect(r.integration).toEqual({ all: false, files: ['tests/acceptance.test.ts'] });
    expect(r.e2e).toEqual({ all: false, units: [{ project: '门店电脑', file: 'e2e/flows.spec.ts' }], skippedProjects: [] });
    expect(r.jobs).toEqual({ upgrade: false, demo: false, canteen: false });

    // 只改文档的草稿 PR 照旧 0 运行时用例，不标 draft 裁剪
    const docsDraft = plan(['docs/TESTING.md'], { draft: true, e2eUnits: unitsWithTablet });
    expect(docsDraft.mode).toBe('selective');
    expect(docsDraft.integration.files).toEqual([]);
    expect(docsDraft.e2e.units).toEqual([]);

    // forceFull（main / ci:full / [ci full]）覆盖草稿快检，跑全量含平板
    const forced = plan(['src/server/modules/wallet.ts'], { draft: true, skipTabletOnBackend: true, forceFull: 'PR 带 ci:full 标签：全量', e2eUnits: unitsWithTablet });
    expect(forced.mode).toBe('full');
    expect(forced.full).toBe(true);
    expect(forced.e2e.all).toBe(true);
    expect(forced.e2e.units).toHaveLength(unitsWithTablet.length);
  });

  it('纯后端 PR 跳过平板两套尺寸（高风险与挑选均生效），改前端/e2e/CI/依赖/未识别文件或 forceFull 时保留', () => {
    expect(p.TABLET_PROJECTS).toEqual(['平板横屏', '平板竖屏']);
    const hiBackend = plan(['src/server/modules/wallet.ts'], { skipTabletOnBackend: true, e2eUnits: unitsWithTablet });
    expect(hiBackend.mode).toBe('full');
    expect(hiBackend.integration.all).toBe(true);
    expect(hiBackend.jobs).toEqual({ upgrade: true, demo: true, canteen: true });
    expect(hiBackend.e2e.all).toBe(false);
    expect(hiBackend.e2e.skippedProjects).toEqual(['平板横屏', '平板竖屏']);
    expect(hiBackend.e2e.units.some((u) => u.project.startsWith('平板'))).toBe(false);
    expect(hiBackend.e2e.units).toHaveLength(base.e2eUnits.length);

    const selBackend = plan(['src/server/modules/dishes.ts'], {
      skipTabletOnBackend: true,
      e2eUnits: [...unitsWithTablet, { project: '小屏电脑', file: 'e2e/flows.spec.ts' }, { project: '手机', file: 'e2e/flows.spec.ts' }],
    });
    expect(selBackend.e2e.skippedProjects).toEqual(['平板横屏', '平板竖屏']);
    expect(selBackend.e2e.units.map((u) => `${u.project}|${u.file}`).sort()).toEqual([
      '小屏电脑|e2e/flows.spec.ts',
      '手机|e2e/flows.spec.ts',
      '门店电脑|e2e/dishes.spec.ts',
      '门店电脑|e2e/flows.spec.ts',
    ]);

    // 改前端、e2e、CI、依赖（非纯版本号）或未识别文件：全部保留平板尺寸
    for (const f of ['src/client/features/dining/DishesPage.tsx', 'e2e/dishes.spec.ts', '.github/workflows/ci.yml', 'package.json', 'mystery.toml']) {
      const keep = plan([f], { skipTabletOnBackend: true, e2eUnits: unitsWithTablet });
      expect(keep.e2e.skippedProjects, f).toEqual([]);
      expect(
        keep.e2e.units.some((u) => u.project === '平板横屏'),
        f,
      ).toBe(true);
    }
    expect(p.affectsClientLayout([{ file: 'src/server/modules/dishes.ts', level: 'code', why: '代码' }])).toBe(false);
    expect(p.affectsClientLayout([{ file: 'package.json', level: 'docs', why: '仅改版本号（依赖与脚本未变）' }])).toBe(false);
    expect(p.affectsClientLayout([{ file: 'package.json', level: 'high', why: '依赖' }])).toBe(true);
  });

  it.each(['src/shared/studio/emenu-templates.ts', 'src/shared/studio/surfaces.ts', 'src/shared/money.ts'])('共用前端代码 %s 保留原计划的横屏与竖屏', (file) => {
    const unfiltered = plan([file], { e2eUnits: unitsWithTablet });
    expect(unfiltered.e2e.units.map((u) => u.project)).toEqual(expect.arrayContaining(['平板横屏', '平板竖屏']));

    const ready = plan([file], { skipTabletOnBackend: true, e2eUnits: unitsWithTablet });
    expect(ready.e2e).toEqual(unfiltered.e2e);
  });
});

describe('合并后自动递增版本号（scripts/ci/next-release.mjs）', () => {
  it('semver 解析与末位递增：取 package.json 与同 X.Y 最高标签后 +1', () => {
    expect(rel.parseSemver('v8.3.92')).toEqual([8, 3, 92]);
    expect(rel.parseSemver('8.3.x')).toBeNull();
    expect(rel.computeNextPatchVersion('8.3.92', ['v8.3.90', 'v8.3.92'])).toBe('8.3.93');
    expect(rel.computeNextPatchVersion('8.3.90', ['v8.3.92', 'v8.3.94', 'v9.0.1'])).toBe('8.3.95');
    expect(() => rel.computeNextPatchVersion('bad')).toThrow('非法 package.json 版本号');
  });

  it('防发版记录自循环：纯文档/小程序包/纯测试/CI/自动发版提交/[skip release] 不递增；服务端/构建/依赖/[release] 递增', () => {
    expect(rel.isAutoReleaseCommitMessage('chore(release): v8.3.93 [skip ci]')).toBe(true);
    expect(rel.isAutoReleaseCommitMessage('feat: normal commit')).toBe(false);
    expect(rel.shouldAutoBump({ latestCommitMessage: 'chore(release): v8.3.93 [skip ci]', changedFiles: ['src/server/app.ts'] }).bump).toBe(false);
    expect(rel.shouldAutoBump({ latestCommitMessage: 'fix: x [skip release]', changedFiles: ['src/server/app.ts'] }).bump).toBe(false);
    expect(
      rel.shouldAutoBump({
        latestCommitMessage: 'docs: notes',
        changedFiles: ['docs/releases/README.md', 'CHANGELOG.md', 'staff-miniprogram/src/app.json', 'miniprogram/app.ts', 'tests/a.test.ts', '.github/workflows/ci.yml'],
      }).bump,
    ).toBe(false);
    expect(rel.shouldAutoBump({ latestCommitMessage: 'docs: force', rangeCommitMessages: 'chore: tag it [release]', changedFiles: ['docs/README.md'] }).bump).toBe(true);
    expect(rel.shouldAutoBump({ latestCommitMessage: 'fix: checkout', changedFiles: ['src/server/modules/frontdesk/checkout.ts'] }).bump).toBe(true);
    expect(rel.isReleaseWorthyFile('scripts/update.sh')).toBe(true);
    expect(rel.isReleaseWorthyFile('Dockerfile')).toBe(true);
    const pkgOld = JSON.stringify({ name: 'yuzu', version: '8.3.92', dependencies: { a: '1.0.0' } }, null, 2) + '\n';
    const pkgBump = JSON.stringify({ name: 'yuzu', version: '8.3.93', dependencies: { a: '1.0.0' } }, null, 2) + '\n';
    const pkgDep = JSON.stringify({ name: 'yuzu', version: '8.3.92', dependencies: { a: '2.0.0' } }, null, 2) + '\n';
    expect(rel.isReleaseWorthyFile('package.json', { 'package.json': { base: pkgOld, head: pkgBump } })).toBe(false);
    expect(rel.isReleaseWorthyFile('package.json', { 'package.json': { base: pkgOld, head: pkgDep } })).toBe(true);
  });

  it('applyVersionToPackageStrings 同步改 package.json 与 package-lock.json 两处 version 且通过纯版本号自检', () => {
    const pkgRaw = `${JSON.stringify({ name: 'yuzu', version: '8.3.92', dependencies: { a: '1.0.0' } }, null, 2)}\n`;
    const lockRaw = `${JSON.stringify({ name: 'yuzu', version: '8.3.92', lockfileVersion: 3, packages: { '': { name: 'yuzu', version: '8.3.92' } } }, null, 2)}\n`;
    const { nextPkg, nextLock } = rel.applyVersionToPackageStrings(pkgRaw, lockRaw, '8.3.93');
    expect(JSON.parse(nextPkg).version).toBe('8.3.93');
    expect(JSON.parse(nextLock).version).toBe('8.3.93');
    expect(JSON.parse(nextLock).packages[''].version).toBe('8.3.93');
    expect(() => rel.applyVersionToPackageStrings(pkgRaw, lockRaw, 'bad')).toThrow('非法目标版本号');
  });
});
