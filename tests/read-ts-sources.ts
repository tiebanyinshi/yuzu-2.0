import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

function sourcePaths(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory() || (entry.isSymbolicLink() && statSync(path).isDirectory())) return sourcePaths(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

// 源码检查读取工作树里的实际内容。分批保留目录顺序，避免逐个等磁盘或同时打开几千个文件。
export async function readTsSources(roots: string[], include: (path: string) => boolean = () => true) {
  const paths = roots.flatMap(sourcePaths).filter(include);
  const sources: { path: string; text: string }[] = [];
  const batch = 24;
  for (let i = 0; i < paths.length; i += batch) {
    const files = paths.slice(i, i + batch);
    const loaded = await Promise.all(files.map(async (path) => ({ path, text: await readFile(path, 'utf8') })));
    sources.push(...loaded);
  }
  return sources;
}
