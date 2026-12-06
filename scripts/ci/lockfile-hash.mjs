// 计算 package-lock.json 的依赖摘要（SHA-256），忽略发版时每次都会变的根版本号（顶层 version 与 packages[""].version）。
// 用在 .github/actions/npm-ci 的缓存键：只改版本号发版时继续命中同一份 ~/.npm 缓存，避免每版复制 ~180 MB 顶满 GitHub 10 GiB 配额；
// 任何依赖版本、resolved、integrity、packages[""].dependencies 等变化都会算出新摘要；JSON 解析失败时回退到原文件全文摘要。
// 用法：node scripts/ci/lockfile-hash.mjs [package-lock.json]
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripPackageVersion } from '../plan-rules.mjs';

/** 传入 lockfile 原文，返回去掉根版本号后的 SHA-256 十六进制摘要（解析失败回退原文摘要） */
export function lockfileDepsHash(raw) {
  let payload = raw;
  try {
    const parsed = JSON.parse(raw);
    const normalized = stripPackageVersion('package-lock.json', parsed);
    if (normalized !== null) payload = JSON.stringify(normalized);
  } catch {
    // 非法 JSON：直接对原文算摘要，不误复用缓存
  }
  return createHash('sha256').update(payload).digest('hex');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const target = process.argv[2] ?? 'package-lock.json';
  console.log(lockfileDepsHash(readFileSync(target, 'utf8')));
}
