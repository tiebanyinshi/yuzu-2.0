// 线范围检查（8.1.0，docs/RELEASE_V810.md 第 3 节）：小程序线（店主 2026-11-15 起交给 Gemini）的 PR 只改小程序线自己的文件。
// 员工小程序线（店主 2026-11-27，docs/STAFF_MP.md 第 7 节）同样：标题【员工小程序线】开头或带「员工小程序线」标签的 PR 只改员工小程序线自己的文件。
// 前端线（店主 2026-12-01，docs/FRONTLINE.md 第 2 节）同样：标题【前端线】开头或带「前端线」标签的 PR 只改前端线自己的页面与登记处。
// 由 .github/workflows/line-scope.yml 在 pull_request_target 上运行：用的是 main 上的这份脚本与工作流，PR 自己改不了它们；
// 只读 PR 改了哪些文件（git diff --name-status），不执行 PR 里的任何代码。
//
// 用法：node scripts/check-line-scope.mjs --base <提交> --head <提交或引用>
//   分支名、标题、标签从环境变量 PR_BRANCH、PR_TITLE、PR_LABELS 读（标签用换行或逗号分开）；
//   有 GITHUB_STEP_SUMMARY 时把结果也写进检查的摘要页。退出码：0 通过，1 有不该改的文件，2 用法或 git 出错。

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MP_LINE_LABEL = '小程序线';
export const MP_LINE_TITLE = '【小程序线】';
export const MP_LINE_BRANCH = 'gemini/';

/** 小程序线自己的目录（docs/MINIPROGRAM.md 第 2、8 节） */
const FREE_DIRS = ['miniprogram/', 'src/gateway/', 'src/server/modules/mp/', 'src/client/features/mp/'];
/** 小程序线自己的单个文件：共用类型、网关的 Compose、小程序线的文档 */
const FREE_FILES = new Set(['src/shared/mp.ts', 'compose.mp.yaml', 'docs/MINIPROGRAM.md', 'docs/DEPLOY_GATEWAY.md']);
/** 小程序线自己的用例、文档与迁移回滚脚本（按文件名） */
const FREE_PATTERNS = [
  /^tests\/mp-[^/]+\.test\.ts$/,
  /^tests\/gateway[^/]*\.test\.ts$/,
  /^e2e\/mp-[^/]+\.ts$/,
  /^docs\/MP_[^/]+\.md$/,
  /^docs\/HANDOFF_MP[^/]*\.md$/,
  /^docs\/rollback\/(?:[0-9]{3}|[1-9][0-9]{3})_mp_[a-z0-9_]+\.down\.sql$/,
];
/** 名字像小程序线、其实是主线写给小程序线的入口与它们的用例（src/server/modules/mp-entries.ts、领券入口） */
const MAINLINE_LOOKALIKES = new Set(['tests/mp-entries.test.ts', 'tests/mp-claim-coupon.test.ts']);
/** 登记处：允许改，但只该是「加挂接的几行」，列出来请主线开发会话复核 */
export const REGISTRY = new Map([
  ['src/server/app.ts', '挂接路由'],
  ['src/shared/permissions.ts', '权限表'],
  ['src/client/App.tsx', '页面路由'],
  ['src/server/lib/audit.ts', '审计动作'],
  ['src/shared/admin.ts', '后台分区'],
  ['src/server/config.ts', '小程序线的环境变量'],
  ['src/shared/types.ts', '共用类型'],
  ['tests/helpers.ts', '用例的迁移清单'],
  ['.env.example', '环境变量样例'],
  ['docs/DATA_DICTIONARY.md', '新表的数据字典（scripts/gen-data-dictionary.mjs 重新生成，tests/schema-health.test.ts 核对）'],
  ['docs/ROADMAP.md', '迁移号登记与更新记录'],
  ['docs/PENDING_DECISIONS.md', '小程序线的待确认'],
  ['docs/DEPLOY_MAC_MINI.md', '部署手册里小程序端口、网关的几段'],
  ['docs/DEPLOY_TEST_SERVER.md', '部署手册里小程序端口、网关的几段'],
  ['GEMINI.md', 'Gemini 的说明'],
  ['.gemini/settings.json', 'Gemini 的项目设置'],
]);
/** 小程序线可以新加的迁移：<编号>_mp_<用途>.sql（号先在 ROADMAP 第 7 节登记） */
const MP_MIGRATION = /^src\/server\/migrations\/(?:[0-9]{3}|[1-9][0-9]{3})_mp_[a-z0-9_]+\.sql$/;

/** 是不是小程序线的 PR：分支 gemini/…、标题【小程序线】开头、带「小程序线」标签，有一样就算 */
export function isMpLinePr({ branch = '', title = '', labels = [] } = {}) {
  return branch.startsWith(MP_LINE_BRANCH) || title.trim().startsWith(MP_LINE_TITLE) || labels.some((l) => l.trim() === MP_LINE_LABEL);
}

/** Git 用 -z 保留中文、制表符和换行，已存的纯文本清单仍可读。 */
export function parseNameStatus(text) {
  const zero = text.includes('\0');
  const fields = zero
    ? text.split('\0')
    : text
        .split('\n')
        .filter(Boolean)
        .flatMap((line) => line.split('\t'));
  if (zero && fields.pop() !== '') throw new Error('变更清单不完整');
  const changes = [];
  for (let i = 0; i < fields.length; ) {
    const code = fields[i++];
    if (!/^(?:[AMDT]|[RC]\d*)$/.test(code)) throw new Error('Git 变更类型无效');
    const status = code[0];
    const moved = status === 'R' || status === 'C';
    const from = moved ? fields[i++] : undefined;
    const path = fields[i++];
    if (!path || (moved && !from) || path.includes('\uFFFD') || from?.includes('\uFFFD')) throw new Error('变更清单的路径不完整');
    changes.push(moved ? { status, from, path } : { status, path });
  }
  return changes;
}

/** 路径在终端和检查摘要里只占一行，文件归属仍按原值判断。 */
export const showPath = (path) => JSON.stringify(path).slice(1, -1).replaceAll('`', '\\u0060');

function isFree(path) {
  if (MAINLINE_LOOKALIKES.has(path)) return false;
  return FREE_DIRS.some((d) => path.startsWith(d)) || FREE_FILES.has(path) || FREE_PATTERNS.some((p) => p.test(path));
}

/**
 * 一个改动归哪一类：
 *   free 小程序线自己的；registry 登记处（列出来复核）；migration 新加的小程序线迁移（核对号登记过）；
 *   blocked 不该改的（reason 写为什么、该怎么办）
 */
export function classify(change) {
  const { status, path, from } = change;
  if (path.startsWith('src/server/migrations/') || from?.startsWith('src/server/migrations/')) {
    if (status === 'A' && MP_MIGRATION.test(path)) return { kind: 'migration' };
    if (status === 'A') return { kind: 'blocked', reason: '小程序线的新迁移要叫 NNN_mp_<用途>.sql（号先在 docs/ROADMAP.md 第 7 节登记）' };
    return { kind: 'blocked', reason: '迁移只增不改：已有的迁移不能改、删、改名，新变化写新的迁移' };
  }
  // 改名、复制：两头都得是小程序线自己的
  const paths = from && status === 'R' ? [from, path] : [path];
  if (paths.every(isFree)) return { kind: 'free' };
  if (paths.length === 1 && REGISTRY.has(path)) {
    if (status === 'D') return { kind: 'blocked', reason: '登记处的文件不能删' };
    return { kind: 'registry', note: REGISTRY.get(path) };
  }
  if (MAINLINE_LOOKALIKES.has(path)) return { kind: 'blocked', reason: '这是主线给小程序线的入口的用例；要改入口请在主线开着的 PR 上留言，由主线改' };
  return { kind: 'blocked', reason: '不在小程序线的范围里（会员、钱包、券、结账、前台等核心只由主线改）；要核心加能力，在主线开着的 PR 上留言写清需求' };
}

// ───────────── 员工小程序线（店主 2026-11-27，docs/STAFF_MP.md 第 7 节） ─────────────

export const STAFF_LINE_LABEL = '员工小程序线';
export const STAFF_LINE_TITLE = '【员工小程序线】';

/** 员工小程序线自己的目录与文件 */
const STAFF_FREE_DIRS = ['staff-miniprogram/', 'src/server/modules/staffmp/', 'src/client/features/staffmp/'];
const STAFF_FREE_FILES = new Set(['src/shared/staffmp.ts', 'compose.staffmp.yaml']);
const STAFF_FREE_PATTERNS = [
  /^tests\/staffmp-[^/]+\.test\.ts$/,
  /^docs\/STAFF_MP[^/]*\.md$/,
  /^docs\/HANDOFF_STAFFMP[^/]*\.md$/,
  /^docs\/rollback\/(?:[0-9]{3}|[1-9][0-9]{3})_staffmp_[a-z0-9_]+\.down\.sql$/,
];
/** 员工小程序线的登记处：小程序线的那些（Gemini 自己的说明除外），加上开端口、后台页面、领域入口的导出、加锁登记、CI 里员工小程序的 job */
export const STAFF_REGISTRY = new Map([
  ...[...REGISTRY].filter(([path]) => !path.startsWith('GEMINI') && !path.startsWith('.gemini/')),
  ['src/server/index.ts', '开员工小程序端口'],
  ['src/client/features/admin/AdminPage.tsx', '后台页面路由'],
  ['src/client/features/admin/AdminShell.tsx', '后台分区的图标'],
  ['src/server/modules/oa/index.ts', 'WCP 领域入口的导出（挂接员工端接口）'],
  ['src/server/modules/canteen/index.ts', '员工食堂领域入口的导出'],
  ['src/server/modules/patrol/index.ts', '安保巡场领域入口的导出'],
  ['docs/LOCKING.md', '加锁顺序登记（「员工小程序」一节）'],
  ['docs/README.md', '文档索引'],
  ['.github/workflows/ci.yml', 'CI 里员工小程序的类型检查与单元测试'],
  ['knip.json', '员工小程序的目录不进死代码检查'],
]);
const STAFF_MIGRATION = /^src\/server\/migrations\/(?:[0-9]{3}|[1-9][0-9]{3})_staffmp_[a-z0-9_]+\.sql$/;

/** 是不是员工小程序线的 PR：标题【员工小程序线】开头、带「员工小程序线」标签，有一样就算（分支照旧是 claude/*，不按分支认） */
export function isStaffLinePr({ title = '', labels = [] } = {}) {
  return title.trim().startsWith(STAFF_LINE_TITLE) || labels.some((l) => l.trim() === STAFF_LINE_LABEL);
}

const isStaffFree = (path) => STAFF_FREE_DIRS.some((d) => path.startsWith(d)) || STAFF_FREE_FILES.has(path) || STAFF_FREE_PATTERNS.some((p) => p.test(path));

/** 员工小程序线的 PR 里一个改动归哪一类（分类与小程序线一样：free / registry / migration / blocked） */
export function classifyStaff(change) {
  const { status, path, from } = change;
  if (path.startsWith('src/server/migrations/') || from?.startsWith('src/server/migrations/')) {
    if (status === 'A' && STAFF_MIGRATION.test(path)) return { kind: 'migration' };
    if (status === 'A') return { kind: 'blocked', reason: '员工小程序线的新迁移要叫 NNN_staffmp_<用途>.sql（号先在 docs/ROADMAP.md 第 7 节登记，预留 650–659）' };
    return { kind: 'blocked', reason: '迁移只增不改：已有的迁移不能改、删、改名，新变化写新的迁移' };
  }
  const paths = from && status === 'R' ? [from, path] : [path];
  if (paths.every(isStaffFree)) return { kind: 'free' };
  if (paths.length === 1 && STAFF_REGISTRY.has(path)) {
    if (status === 'D') return { kind: 'blocked', reason: '登记处的文件不能删' };
    return { kind: 'registry', note: STAFF_REGISTRY.get(path) };
  }
  if (paths.some((p) => isFree(p))) return { kind: 'blocked', reason: '这是（顾客）小程序线的文件，由 Gemini 改；要它加能力在小程序线开着的 PR 上留言' };
  return { kind: 'blocked', reason: '不在员工小程序线的范围里（WCP、员工培训、饭堂、巡场的规则与接口归主线）；要主线加能力，在主线开着的 PR 上留言写清需求' };
}

/** 别的 PR 改到了员工小程序线的目录：只提醒，不拦 */
export function staffFilesTouched(changes) {
  return changes.filter((c) => [c.path, c.from].some((p) => p && (STAFF_FREE_DIRS.some((d) => p.startsWith(d)) || p === 'src/shared/staffmp.ts'))).map((c) => c.path);
}

// ───────────── 前端线（店主 2026-12-01，docs/FRONTLINE.md 第 2 节） ─────────────

export const FRONT_LINE_LABEL = '前端线';
export const FRONT_LINE_TITLE = '【前端线】';

/** 前端线自己的目录与文件：三页的页面与部件、自己的文档、用例 */
const FRONT_FREE_DIRS = ['src/client/features/frontline/'];
// changelog.d/<PR 号>.md：这个 PR 自己的变更记录碎片（2026-12-10，代替在 CHANGELOG.md 顶上加一段；说明那一份 README.md 不算）
const FRONT_FREE_PATTERNS = [
  /^docs\/FRONTLINE[^/]*\.md$/,
  /^docs\/HANDOFF_FRONTLINE[^/]*\.md$/,
  /^tests\/frontline-[^/]+\.test\.ts$/,
  /^e2e\/frontline-[^/]+\.spec\.ts$/,
  /^changelog\.d\/\d+[^/]*\.md$/,
];
/** 前端线的登记处：路由、侧栏、点单页签与扫码付的挂接，版本号与变更记录，排期与待确认；只加挂接的几行，主线复核 */
export const FRONT_REGISTRY = new Map([
  ['src/client/App.tsx', '页面路由'],
  ['src/client/components/StoreRail.tsx', '侧栏入口'],
  ['src/client/components/storeNav.ts', '侧栏入口'],
  ['src/client/features/dining/DiningPage.tsx', '点单页签的入口'],
  ['src/client/features/pay/ScanPay.tsx', '扫码付的挂接'],
  ['package.json', '版本号（只改 version，不加依赖）'],
  ['package-lock.json', '版本号（只改 version，不加依赖）'],
  ['CHANGELOG.md', '变更记录'],
  ['docs/ROADMAP.md', '排期与更新记录'],
  ['docs/PENDING_DECISIONS.md', '前端线的待确认'],
  ['docs/README.md', '文档索引'],
]);

/** 前端线可以自己合并的 PR 只动这几个登记处（店主 2026-12-01，docs/FRONTLINE.md 第 3 节）；动到其余登记处的由主线复核后合并 */
export const FRONT_SELF_MERGE_REGISTRY = new Set(['CHANGELOG.md', 'docs/ROADMAP.md', 'docs/README.md']);

/** 是不是前端线的 PR：标题【前端线】开头、带「前端线」标签，有一样就算（分支照旧是 claude/*，不按分支认） */
export function isFrontLinePr({ title = '', labels = [] } = {}) {
  return title.trim().startsWith(FRONT_LINE_TITLE) || labels.some((l) => l.trim() === FRONT_LINE_LABEL);
}

const isFrontFree = (path) => FRONT_FREE_DIRS.some((d) => path.startsWith(d)) || FRONT_FREE_PATTERNS.some((p) => p.test(path));

/** 前端线的 PR 里一个改动归哪一类（free / registry / blocked；前端线不加迁移） */
export function classifyFront(change) {
  const { status, path, from } = change;
  if (path.startsWith('src/server/migrations/') || from?.startsWith('src/server/migrations/')) return { kind: 'blocked', reason: '前端线只改页面，不加、不改迁移；要改库在主线开着的 PR 上留言' };
  const paths = from && status === 'R' ? [from, path] : [path];
  if (paths.every(isFrontFree)) return { kind: 'free' };
  if (paths.length === 1 && FRONT_REGISTRY.has(path)) {
    if (status === 'D') return { kind: 'blocked', reason: '登记处的文件不能删' };
    return { kind: 'registry', note: FRONT_REGISTRY.get(path) };
  }
  if (paths.some((p) => isFree(p) || isStaffFree(p))) return { kind: 'blocked', reason: '这是小程序线（顾客或员工）的文件，由那条线改；要它加能力在那条线开着的 PR 上留言' };
  return { kind: 'blocked', reason: '不在前端线的范围里（接口、规则、权限、库与旧版页面归主线）；要主线加接口或改部件，在主线开着的 PR 上留言写清需求' };
}

/** 别的 PR 改到了前端线的目录：只提醒，不拦 */
export function frontFilesTouched(changes) {
  return changes.filter((c) => [c.path, c.from].some((p) => p && FRONT_FREE_DIRS.some((d) => p.startsWith(d)))).map((c) => c.path);
}

/** 汇总：ok = 没有 blocked */
export function checkLineScope(changes, classifyFn = classify) {
  const result = { free: [], registry: [], migrations: [], blocked: [] };
  for (const c of changes) {
    const r = classifyFn(c);
    const shown = c.from && c.status === 'R' ? `${showPath(c.from)} → ${showPath(c.path)}` : showPath(c.path);
    if (r.kind === 'free') result.free.push(shown);
    else if (r.kind === 'registry') result.registry.push({ path: shown, note: r.note });
    else if (r.kind === 'migration') result.migrations.push(shown);
    else result.blocked.push({ path: shown, status: c.status, reason: r.reason });
  }
  return { ok: result.blocked.length === 0, ...result };
}

/** 主线等别的 PR 改到了小程序线的目录：只提醒，不拦（测试会话加用例、合并冲突时会碰到） */
export function mpFilesTouched(changes) {
  const paths = changes.flatMap(({ from, path }) => (from ? [from, path] : [path]));
  return [...new Set(paths.filter((p) => FREE_DIRS.some((d) => p.startsWith(d)) || p === 'src/shared/mp.ts'))];
}

/** 写给人看的结果（Markdown，检查的摘要页与日志共用） */
export function report(pr, changes) {
  const lines = [];
  if (isStaffLinePr(pr) && !isMpLinePr(pr)) return staffReport(changes);
  if (isFrontLinePr(pr) && !isMpLinePr(pr)) return frontReport(changes);
  if (!isMpLinePr(pr)) {
    lines.push(`不是小程序线的 PR（分支 \`${pr.branch || '—'}\`），这个检查不管，通过。`);
    const touched = mpFilesTouched(changes);
    if (touched.length) {
      lines.push('', `提醒：这个 PR 改到了顾客小程序线的文件（${touched.length} 个），主线禁改。请核对工作线，若为合并冲突等例外请在 PR 说明中写明依据：`);
      for (const p of touched.slice(0, 30)) lines.push(`- \`${showPath(p)}\``);
    }
    const staff = staffFilesTouched(changes);
    if (staff.length) {
      lines.push('', `提醒：这个 PR 改到了员工小程序线的文件（${staff.length} 个），请在 PR 说明里写明为什么：`);
      for (const p of staff.slice(0, 30)) lines.push(`- \`${showPath(p)}\``);
    }
    const front = frontFilesTouched(changes);
    if (front.length) {
      lines.push('', `提醒：这个 PR 改到了前端线的文件（${front.length} 个），请在 PR 说明里写明为什么：`);
      for (const p of front.slice(0, 30)) lines.push(`- \`${showPath(p)}\``);
    }
    return { ok: true, text: lines.join('\n') };
  }
  const r = checkLineScope(changes);
  lines.push(r.ok ? `**通过**：小程序线的 PR，改了 ${changes.length} 个文件，都在小程序线的范围里。` : `**不通过**：小程序线的 PR 改了 ${r.blocked.length} 个不该改的文件。`);
  if (r.blocked.length) {
    lines.push('', '### 不该改的（先撤掉，或在主线开着的 PR 上留言请主线改）');
    for (const b of r.blocked) lines.push(`- \`${b.path}\`（${b.status}）：${b.reason}`);
  }
  if (r.migrations.length) {
    lines.push('', '### 新加的迁移（核对号已在 docs/ROADMAP.md 第 7 节登记、只建小程序线自己的表）');
    for (const m of r.migrations) lines.push(`- \`${m}\``);
  }
  if (r.registry.length) {
    lines.push('', '### 登记处（允许，请主线开发会话复核只是加挂接的几行）');
    for (const g of r.registry) lines.push(`- \`${g.path}\`：${g.note}`);
  }
  lines.push('', `小程序线自己的文件：${r.free.length} 个。规则见 docs/RELEASE_V810.md 第 3 节、docs/COLLAB.md 第 2 节「四个 AI 按线协作」。`);
  return { ok: r.ok, text: lines.join('\n') };
}

/** 员工小程序线的 PR 的结果 */
function staffReport(changes) {
  const lines = [];
  const r = checkLineScope(changes, classifyStaff);
  lines.push(r.ok ? `**通过**：员工小程序线的 PR，改了 ${changes.length} 个文件，都在员工小程序线的范围里。` : `**不通过**：员工小程序线的 PR 改了 ${r.blocked.length} 个不该改的文件。`);
  if (r.blocked.length) {
    lines.push('', '### 不该改的（先撤掉，或在对应的线开着的 PR 上留言）');
    for (const b of r.blocked) lines.push(`- \`${b.path}\`（${b.status}）：${b.reason}`);
  }
  if (r.migrations.length) {
    lines.push('', '### 新加的迁移（核对号已在 docs/ROADMAP.md 第 7 节登记、只建员工小程序线自己的表）');
    for (const m of r.migrations) lines.push(`- \`${m}\``);
  }
  if (r.registry.length) {
    lines.push('', '### 登记处（允许，请主线开发会话复核只是加挂接的几行）');
    for (const g of r.registry) lines.push(`- \`${g.path}\`：${g.note}`);
  }
  lines.push('', `员工小程序线自己的文件：${r.free.length} 个。规则见 docs/STAFF_MP.md 第 7 节。`);
  return { ok: r.ok, text: lines.join('\n') };
}

/** 前端线的 PR 的结果 */
function frontReport(changes) {
  const lines = [];
  const r = checkLineScope(changes, classifyFront);
  lines.push(r.ok ? `**通过**：前端线的 PR，改了 ${changes.length} 个文件，都在前端线的范围里。` : `**不通过**：前端线的 PR 改了 ${r.blocked.length} 个不该改的文件。`);
  if (r.blocked.length) {
    lines.push('', '### 不该改的（先撤掉，或在主线开着的 PR 上留言请主线改）');
    for (const b of r.blocked) lines.push(`- \`${b.path}\`（${b.status}）：${b.reason}`);
  }
  if (r.registry.length) {
    lines.push('', '### 登记处（允许，请主线开发会话复核只是加挂接的几行、旧页面原来的行为没变）');
    for (const g of r.registry) lines.push(`- \`${g.path}\`：${g.note}`);
  }
  if (r.ok) {
    const needMainline = r.registry.filter((g) => !FRONT_SELF_MERGE_REGISTRY.has(g.path)).map((g) => g.path);
    lines.push(
      '',
      needMainline.length
        ? `**要主线合并**：改到了 ${needMainline.map((p) => `\`${p}\``).join('、')}，等主线开发会话复核以后由主线合（docs/FRONTLINE.md 第 3 节）。`
        : '**前端线可以自己合并**：只改了前端线自己的文件（登记处只动 CHANGELOG.md、docs/ROADMAP.md、docs/README.md）；还要最后一个提交上 CI 全绿、Codex 审查没有问题（docs/FRONTLINE.md 第 3 节）。',
    );
  }
  lines.push('', `前端线自己的文件：${r.free.length} 个。规则见 docs/FRONTLINE.md 第 2、3 节。`);
  return { ok: r.ok, text: lines.join('\n') };
}

function argOf(name) {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const base = argOf('--base');
  const head = argOf('--head');
  if (!base || !head) {
    console.error('用法：node scripts/check-line-scope.mjs --base <提交> --head <提交或引用>');
    process.exit(2);
  }
  let diff;
  try {
    // 三个点：从两边的分叉点算起，只看 PR 这边改了什么
    diff = execFileSync('git', ['diff', '--name-status', '-z', '--no-ext-diff', '--no-textconv', '-M', `${base}...${head}`, '--'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    console.error(`✗ git diff 出错：${e instanceof Error ? e.message : String(e)}`);
    process.exit(2);
  }
  const pr = {
    branch: process.env.PR_BRANCH ?? '',
    title: process.env.PR_TITLE ?? '',
    labels: (process.env.PR_LABELS ?? '')
      .split(/[\n,]/)
      .map((s) => s.trim())
      .filter(Boolean),
  };
  const { ok, text } = report(pr, parseNameStatus(diff));
  console.log(text);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## 线范围检查\n\n${text}\n`);
  process.exit(ok ? 0 : 1);
}
