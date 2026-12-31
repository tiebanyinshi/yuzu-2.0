#!/usr/bin/env node
// Node 22 + Git 就能交接。仅 test 子命令需要依赖和 Docker。
import { readFileSync, statSync } from 'node:fs';
import { compareHandoff, handoff, portable, revision, status } from './workspace/source.mjs';
import { probe } from './workspace/probe.mjs';

const usage = [
  '柚子系统 · 在项目根目录执行 node scripts/yuzu.mjs <命令>',
  '  status [--json]                 本地快照，离线，不更新远端引用',
  '  dispatch <队列.json> [--night]   核对工作树与 PR，列出可并行任务，夜间至多选一项',
  '  handoff <基线>                   干净工作树 → 交接 JSON，重定向到仓库外',
  '  check <基线> <交接.json>         在目标提交重算并比较，不执行交接内容',
  '  probe <源站> <实例> <正式标签> [--timezone=Asia/Shanghai]    核对页面与服务版本，升级中报未就绪，指定时区时加查时钟',
  '  test --all [--list]           全部单元和集成，使用一次性数据库，不依赖 Git 差异',
  '  test --changed [--list] [--base=HEAD]    按本地改动选测并给出原因',
  '  test [--workers=1] [--timezone=Asia/Shanghai] <测试文件…>    临时 PostgreSQL 16，限独立工作树',
  '  pack <新目录>                    仅 main。完整主线历史、最近标签与 SHA-256',
].join('\n');
const output = (v) => console.log(JSON.stringify(v, null, 2));
const [command = 'status', ...args] = process.argv.slice(2);

async function main() {
  if (command === 'help' || command === '--help') return console.log(usage);
  if (command === 'status' && (!args.length || (args.length === 1 && args[0] === '--json'))) {
    const s = status();
    if (args.length) return output(s);
    console.log(
      [
        '柚子系统   ' + s.repository + '   Node ' + s.node,
        '来源      ' + (s.officialOrigin ? 'GitHub 官方仓库' : '离线包或其他来源，请独立核对提交'),
        '本地      ' + (s.branch ?? '独立检出') + '   ' + s.commit + '   ' + (s.dirty ? '有未提交内容' : '干净'),
        '远端缓存   ' + (s.upstream ?? '未知') + '   ' + (s.upstream === s.commit ? '一致' : '需核对'),
        '最近标签   ' + (s.tag ?? '未知') + '   ' + (s.taggedCommit ?? '') + '   线上状态另查',
        '下一步    ' +
          (!s.nodeOk ? '先按 package.json 的 engines 切换 Node' : s.branch === 'main' ? '在独立工作树运行 npm ci' : s.dependencies ? 'npm run test:plan' : 'npm ci') +
          '   ·   node scripts/yuzu.mjs help',
      ].join('\n'),
    );
    return;
  }
  if (command === 'dispatch' && (args.length === 1 || (args.length === 2 && args[1] === '--night'))) {
    const { dispatch } = await import('./workspace/dispatch.mjs');
    return output(dispatch(args[0], args.length === 2));
  }
  if (command === 'handoff' && args.length === 1) return output(handoff(args[0]));
  if (command === 'check' && args.length === 2) {
    const expected = handoff(args[0]);
    let received;
    try {
      const file = statSync(args[1]);
      if (!file.isFile() || file.size > 4 * 1024 * 1024) throw new Error();
      received = JSON.parse(readFileSync(args[1], 'utf8'));
    } catch {
      throw new Error('无法读取交接 JSON');
    }
    return output(compareHandoff(expected, received));
  }
  if (command === 'probe' && (args.length === 3 || (args.length === 4 && args[3].startsWith('--timezone='))) && /^v\d+\.\d+\.\d+$/.test(args[2])) {
    const [origin, instance, tag, option] = args;
    return output(await probe(origin, { instance, version: tag.slice(1), commit: revision('refs/tags/' + tag), timezone: option?.slice('--timezone='.length) }));
  }
  if (command === 'pack' && args.length === 1) return output(await portable(args[0]));
  if (command === 'test' && args[0] === '--all') return (await import('./test-tiers.mjs')).allTests(args.slice(1));
  if (command === 'test' && args[0] === '--changed') return (await import('./test-tiers.mjs')).changedTests(args.slice(1));
  if (command === 'test') return (await import('./workspace/lab.mjs')).lab(args);
  throw new Error(usage);
}
main().catch((e) => {
  // 不回显子进程参数、环境或上游错误正文。
  console.error(e?.cmd ? '外部命令失败。核对 Git 基线、Docker 与本机 postgres:16-alpine 镜像。' : (e?.message ?? '运行失败'));
  process.exitCode = 1;
});
