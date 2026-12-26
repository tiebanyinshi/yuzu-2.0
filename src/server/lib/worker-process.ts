// 起单独的子进程干重活（图纸转换、人脸模型）时共用的两样：跑哪个文件、带哪些环境变量。

import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 打包后跑调用方（传 import.meta.url）同目录的 built；开发与测试没有打包，直接用 tsx 跑同目录的 worker.ts */
export function workerCommand(callerUrl: string, built: string): { file: string; execArgv: string[] } {
  const dir = dirname(fileURLToPath(callerUrl));
  const file = join(dir, built);
  return existsSync(file) ? { file, execArgv: [] } : { file: join(dir, 'worker.ts'), execArgv: ['--import', 'tsx'] };
}

/** 子进程只拿到运行需要的环境变量（不带数据库地址、密钥） */
export function workerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'TEMP', 'TMP', 'LANG', 'TZ', 'NODE_ENV', 'SYSTEMROOT']) {
    if (process.env[key] !== undefined) env[key] = process.env[key];
  }
  return env;
}
