// USB 打印中继（服务器直连，docs/HARDWARE.md 第 11.2 节）：外壳替人开着主线的 usb-print-relay.ps1（随安装包带着，与网页上下载的同一份），
// 掉了 5 秒后重开。约定（心跳只回状态、交给打印队列成功才算打出、交不出复位连接）都在脚本里，这里不另写一份。
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

/** PowerShell 单引号字符串：里面的单引号写两个 */
const psQuote = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** 拼启动命令（-EncodedCommand：先把输出编码设成 UTF-8，免得中文 Windows 上日志乱码） */
export function relayCommand(script: string, map: string, allow: string): string[] {
  const cmd = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; & ${psQuote(script)} -Map ${psQuote(map)}${allow.trim() ? ` -AllowFrom ${psQuote(allow.trim())}` : ''}`;
  return ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', Buffer.from(cmd, 'utf16le').toString('base64')];
}

export class PrintRelaySupervisor {
  private child: ChildProcess | null = null;
  private stopped = true;
  private lines: string[] = [];
  private restart: NodeJS.Timeout | null = null;

  constructor(private resourcesPath: string) {}

  script(): string {
    return join(this.resourcesPath, 'usb-print-relay.ps1');
  }

  start(map: string, allow: string): void {
    this.stop();
    if (!map.trim()) return;
    if (process.platform !== 'win32') {
      this.note('打印中继只在 Windows 上开（macOS / Linux 用 device-usb-relay）');
      return;
    }
    if (!existsSync(this.script())) {
      this.note(`安装包里没有 ${this.script()}`);
      return;
    }
    this.stopped = false;
    this.spawn(map, allow);
  }

  private spawn(map: string, allow: string): void {
    const child = spawn('powershell.exe', relayCommand(this.script(), map, allow), { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.child = child;
    const onData = (buf: Buffer) => {
      for (const line of buf.toString('utf8').split(/\r?\n/)) if (line.trim()) this.note(line.trim());
    };
    child.stdout?.on('data', onData);
    child.stderr?.on('data', onData);
    child.on('exit', (code) => {
      this.child = null;
      if (this.stopped) return;
      this.note(`中继退出了（${code ?? '?'}），5 秒后重开`);
      this.restart = setTimeout(() => this.spawn(map, allow), 5000);
    });
    child.on('error', (e) => this.note(`开不了 PowerShell：${e.message}`));
  }

  stop(): void {
    this.stopped = true;
    if (this.restart) clearTimeout(this.restart);
    this.restart = null;
    if (this.child) this.child.kill();
    this.child = null;
  }

  running(): boolean {
    return this.child !== null;
  }

  private note(line: string): void {
    this.lines.push(line);
    if (this.lines.length > 30) this.lines.shift();
  }

  log(): string[] {
    return [...this.lines];
  }
}
