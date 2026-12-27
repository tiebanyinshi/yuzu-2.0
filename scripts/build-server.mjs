// 打包后端为单文件 ESM，依赖保持外部引用（生产镜像中 npm ci --omit=dev 安装）。
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile } from 'node:fs/promises';

const common = {
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  packages: 'external',
  sourcemap: true,
  alias: { '@shared': './src/shared' },
  logLevel: 'info',
};

await build({ ...common, entryPoints: ['src/server/index.ts'], outfile: 'dist/server/index.js' });
await build({ ...common, entryPoints: ['src/server/cli.ts'], outfile: 'dist/server/cli.js' });
// 底图转换进程（RQ-004 第二段）：单独的入口，应用与命令行起子进程跑它
await build({ ...common, entryPoints: ['src/server/floorplan/worker.ts'], outfile: 'dist/server/floorplan-worker.js' });
// 人脸模型进程（人脸 2.0，docs/FACE_V2.md 第 3 节）：应用用到才起它，闲置停掉；模型文件按 models.sha256.json 核对后拷到 dist/server/face-models
await build({ ...common, entryPoints: ['src/server/face/worker.ts'], outfile: 'dist/server/face-worker.js' });
// 表格的解析与生成独立运行
await build({ ...common, entryPoints: ['src/server/spreadsheets/worker.ts'], outfile: 'dist/server/spreadsheet-worker.js' });
// 微信小程序网关（小程序线，docs/MINIPROGRAM.md）：只在网关服务器上跑，门店 Mac mini 不跑
await build({ ...common, entryPoints: ['src/gateway/index.ts'], outfile: 'dist/gateway/index.js' });
await mkdir('dist/server/migrations', { recursive: true });
await cp('src/server/migrations', 'dist/server/migrations', { recursive: true });
// 学堂的内置课件包（docs/ACADEMY.md 第 6 节）：运行时按 import.meta.url 找同目录下的 academy-packs/
await cp('src/server/academy-packs', 'dist/server/academy-packs', { recursive: true });
{
  const dir = 'src/server/face/models';
  const { files } = JSON.parse(await readFile(`${dir}/models.sha256.json`, 'utf8'));
  for (const f of files) {
    const data = await readFile(`${dir}/${f.path}`);
    if (data.length !== f.bytes || createHash('sha256').update(data).digest('hex') !== f.sha256) throw new Error(`人脸模型文件不对：${f.path}（大小或 SHA-256 与 models.sha256.json 不一致）`);
  }
  await cp(dir, 'dist/server/face-models', { recursive: true });
}
