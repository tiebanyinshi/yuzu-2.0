// main 全量 CI 通过后的自动递增版本号决策与写入（店主 2026-12-06，docs/TESTING.md 第 8.4 节、docs/COLLAB.md）：
//   · 日常 PR 不再手动改 package.json / package-lock.json 版本号，避免多分支并行撞号顺延与连环重跑 CI；
//   · 若 PR 已主动把 package.json 改到尚未打标的新版本（如中版本 8.4.0 或在途旧 PR），release-tag.yml 照旧直接打标；
//   · 若当前 package.json 的版本号已存在标签，由本脚本判断距上一版本标签以来是否有可部署代码/配置/依赖改动：
//       - 纯文档、发版记录（docs/releases/）、小程序包（各自独立版本）、纯测试或 CI 改动不递增服务端版本号（防止发版记录无限自循环）；
//       - 含 src/**、Dockerfile、compose*.yaml、运维/构建脚本或非纯版本号依赖改动时，递增末位 patch 版本（大于 package.json 与同 X.Y 已有最高标签）；
//       - 支持最新提交写 [skip release] / [no release] 暂缓，或区间提交写 [release] 强制递增。
// 用法（供 .github/workflows/release-tag.yml 调用）：
//   node scripts/ci/next-release.mjs decide --base <上一标签或空> --head <SHA>   # 输出 JSON：{ bump, reason, nextVersion, files }
//   node scripts/ci/next-release.mjs apply <X.Y.Z>                              # 同步更新 package.json 与 package-lock.json 并自检仅改版本号
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isVersionOnlyPackageChange, matchAny } from '../plan-rules.mjs';

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

/** 变动会进入服务端镜像/运行环境/部署脚本的路径（纯文档、小程序包、纯测试与 CI 不在内） */
const RELEASE_WORTHY_GLOBS = [
  'src/**',
  'Dockerfile',
  'compose*.yaml',
  'scripts/*.sh',
  'scripts/lib/**',
  'scripts/build-server.mjs',
  'scripts/compress-assets.mjs',
  'scripts/check-ocr-assets.mjs',
  'tsconfig*.json',
  'vite.config.ts',
];

/** 解析严格 X.Y.Z 版本号（支持可选前导 v），不合法返回 null */
export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const m = SEMVER_RE.exec(raw.trim().replace(/^v/, ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** 比较两个 [major, minor, patch] 三元组 */
function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i] ? 1 : -1;
  }
  return 0;
}

/** 计算下一个末位版本号：取 package.json 与所有已有同 major.minor（及更高）vX.Y.Z 标签的最大值后 patch + 1 */
export function computeNextPatchVersion(pkgVersion, existingTags = []) {
  const base = parseSemver(pkgVersion);
  if (!base) throw new Error(`非法 package.json 版本号：${JSON.stringify(pkgVersion)}`);
  let best = base;
  for (const tag of existingTags) {
    const parsed = parseSemver(tag);
    if (parsed && parsed[0] === base[0] && parsed[1] === base[1] && compareSemver(parsed, best) > 0) {
      best = parsed;
    }
  }
  return `${best[0]}.${best[1]}.${best[2] + 1}`;
}

/** 是否为工作流自己创建的自动发版提交 */
export function isAutoReleaseCommitMessage(message = '') {
  return /^chore\(release\): v\d+\.\d+\.\d+\b/m.test(String(message));
}

/** 单个改动文件是否属于应触发服务端自动发版的范围 */
export function isReleaseWorthyFile(file, packageContents = {}) {
  if (file === 'package.json' || file === 'package-lock.json') {
    const pair = packageContents[file];
    if (pair && isVersionOnlyPackageChange(file, pair.base, pair.head)) return false;
    return true;
  }
  return matchAny(file, RELEASE_WORTHY_GLOBS);
}

/**
 * 纯函数：判断本次 main CI 通过后是否需要自动递增末位版本号。
 * latestCommitMessage：本次 HEAD 提交信息（用于识别自动发版提交与 [skip release]）；
 * rangeCommitMessages：距上一版本标签之间全部提交信息（用于识别 [release]，防止前一次被取消后丢失标记）。
 */
export function shouldAutoBump({ latestCommitMessage = '', rangeCommitMessages = '', changedFiles = [], packageContents = {} }) {
  if (isAutoReleaseCommitMessage(latestCommitMessage)) {
    return { bump: false, reason: '当前提交本身是自动发版提交，跳过', files: [] };
  }
  if (/\[(skip|no)[ -]release\]/i.test(latestCommitMessage)) {
    return { bump: false, reason: '最新提交包含 [skip release] / [no release]，暂缓发版', files: [] };
  }
  if (/\[release\]/i.test(rangeCommitMessages || latestCommitMessage)) {
    return { bump: true, reason: '提交信息包含 [release]，按要求递增末位版本号', files: changedFiles };
  }
  const hit = changedFiles.filter((f) => isReleaseWorthyFile(f, packageContents));
  if (hit.length) {
    return { bump: true, reason: `距上一版本标签有 ${hit.length} 个应用代码/构建/运维/依赖改动`, files: hit };
  }
  return { bump: false, reason: '距上一版本标签仅改动文档、小程序包、测试或 CI，不递增服务端版本号', files: [] };
}

/** 纯函数：更新 package.json 与 package-lock.json 的根版本号并自检仅改动版本号字段 */
export function applyVersionToPackageStrings(pkgRaw, lockRaw, nextVersion) {
  if (!parseSemver(nextVersion)) throw new Error(`非法目标版本号：${JSON.stringify(nextVersion)}`);
  const pkg = JSON.parse(pkgRaw);
  const lock = JSON.parse(lockRaw);
  pkg.version = nextVersion;
  lock.version = nextVersion;
  if (lock.packages && typeof lock.packages === 'object' && lock.packages[''] && typeof lock.packages[''] === 'object') {
    lock.packages[''].version = nextVersion;
  }
  const nextPkg = `${JSON.stringify(pkg, null, 2)}\n`;
  const nextLock = `${JSON.stringify(lock, null, 2)}\n`;
  if (!isVersionOnlyPackageChange('package.json', pkgRaw, nextPkg)) {
    throw new Error('自检失败：package.json 更新后出现除 version 外的非预期差异');
  }
  if (!isVersionOnlyPackageChange('package-lock.json', lockRaw, nextLock)) {
    throw new Error('自检失败：package-lock.json 更新后出现除根 version 外的非预期差异');
  }
  return { nextPkg, nextLock };
}

function git(args, cwd) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
}

function gitShowSafe(ref, file, cwd) {
  try {
    return git(['show', `${ref}:${file}`], cwd);
  } catch {
    return null;
  }
}

function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  const root = process.cwd();
  if (cmd === 'decide') {
    let base = '';
    let head = 'HEAD';
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--base') base = rest[++i] ?? '';
      else if (rest[i] === '--head') head = rest[++i] ?? 'HEAD';
    }
    const pkgRaw = git(['show', `${head}:package.json`], root);
    const pkgVersion = JSON.parse(pkgRaw).version;
    const tags = git(['tag', '--list', 'v[0-9]*'], root)
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const diffBase = base || `${head}^1`;
    const changedFiles = git(['diff', '--name-only', `${diffBase}..${head}`], root)
      .split('\n')
      .map((s) => s.trim())
      .filter(Boolean);
    const packageContents = {};
    for (const f of ['package.json', 'package-lock.json']) {
      if (changedFiles.includes(f)) packageContents[f] = { base: gitShowSafe(diffBase, f, root), head: gitShowSafe(head, f, root) };
    }
    const latestCommitMessage = git(['log', '-1', '--format=%B', head], root);
    const rangeCommitMessages = git(['log', '--format=%B', `${diffBase}..${head}`], root);
    const decision = shouldAutoBump({ latestCommitMessage, rangeCommitMessages, changedFiles, packageContents });
    const nextVersion = decision.bump ? computeNextPatchVersion(pkgVersion, tags) : pkgVersion;
    console.log(JSON.stringify({ ...decision, currentVersion: pkgVersion, nextVersion, sampleFiles: decision.files.slice(0, 10) }));
    return;
  }
  if (cmd === 'apply') {
    const nextVersion = rest[0];
    if (!nextVersion) {
      console.error('用法：node scripts/ci/next-release.mjs apply <X.Y.Z>');
      process.exit(2);
    }
    const pkgPath = resolve(root, 'package.json');
    const lockPath = resolve(root, 'package-lock.json');
    const { nextPkg, nextLock } = applyVersionToPackageStrings(readFileSync(pkgPath, 'utf8'), readFileSync(lockPath, 'utf8'), nextVersion);
    writeFileSync(pkgPath, nextPkg);
    writeFileSync(lockPath, nextLock);
    console.log(`已同步更新 package.json 与 package-lock.json 版本号为 ${nextVersion}`);
    return;
  }
  console.error('用法：node scripts/ci/next-release.mjs <decide|apply> ...');
  process.exit(2);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
