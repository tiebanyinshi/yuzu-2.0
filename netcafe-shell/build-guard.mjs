// 仅打包 Windows 版时构建系统服务。普通 Web 开发和游戏库预览构建无需 Go。
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const env = { ...process.env, GOOS: 'windows', GOARCH: 'amd64', CGO_ENABLED: '0' };
const go = (...args) => execFileSync('go', args, { cwd: 'guard', env, encoding: 'utf8' }).trim();
mkdirSync('dist/guard', { recursive: true });
go('build', '-mod=readonly', '-trimpath', '-buildvcs=false', '-ldflags=-H=windowsgui', '-o', '../dist/guard/TangqiSeatGuard.exe', '.');
const license = (path, name) => {
  // Go 模块缓存中的许可证是只读的。重新打包时不要沿用复制过来的只读属性。
  const file = 'dist/guard/LICENSE-' + name + '.txt';
  rmSync(file, { force: true });
  writeFileSync(file, readFileSync(join(path, 'LICENSE')));
};
license(go('env', 'GOROOT'), 'Go');
for (const module of ['github.com/Microsoft/go-winio', 'golang.org/x/sys']) {
  license(go('list', '-mod=readonly', '-m', '-f', '{{.Dir}}', module), module.split('/').at(-1));
}
