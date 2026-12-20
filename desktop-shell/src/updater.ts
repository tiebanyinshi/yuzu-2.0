// 外壳自己的自动更新（docs/STORE_APPS.md 第 6 节）：每 30 分钟看一次门店系统上的 /apps/windows/latest.yml（electron-builder 生成），
// 有新版就后台下载（electron-updater 核对 sha512），等这台电脑 10 分钟没人动（键盘鼠标）再静默装、装完自己重开。不用人点。
// 页面本身的更新不靠这里：页面每次从门店系统打开，发版后空闲时自动刷新。
import { powerMonitor } from 'electron';
import { autoUpdater } from 'electron-updater';

const CHECK_EVERY_MS = 30 * 60_000;
const IDLE_BEFORE_INSTALL_S = 10 * 60;

export class ShellUpdater {
  private status = '还没检查';
  private downloaded: string | null = null;
  private timers: NodeJS.Timeout[] = [];

  constructor(private enabled: () => boolean) {
    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.on('checking-for-update', () => (this.status = '正在检查'));
    autoUpdater.on('update-not-available', () => (this.status = `已是最新（${new Date().toLocaleTimeString('zh-CN', { hour12: false })} 检查）`));
    autoUpdater.on('update-available', (info) => (this.status = `正在下载新版 ${info.version}`));
    autoUpdater.on('download-progress', (p) => (this.status = `正在下载新版（${Math.round(p.percent)}%）`));
    autoUpdater.on('update-downloaded', (info) => {
      this.downloaded = info.version;
      this.status = `新版 ${info.version} 已下载，等这台电脑 10 分钟没人动时安装`;
    });
    autoUpdater.on('error', (e) => (this.status = `检查更新失败：${e.message}`));
  }

  start(origin: string): void {
    this.stop();
    if (!origin) return;
    autoUpdater.setFeedURL({ provider: 'generic', url: `${origin}/apps/windows/` });
    this.timers.push(setTimeout(() => this.check(), 30_000));
    this.timers.push(setInterval(() => this.check(), CHECK_EVERY_MS));
    this.timers.push(
      setInterval(() => {
        if (this.downloaded && this.enabled() && powerMonitor.getSystemIdleTime() >= IDLE_BEFORE_INSTALL_S) this.installNow();
      }, 60_000),
    );
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  check(manual = false): void {
    if (!manual && !this.enabled()) return;
    autoUpdater.checkForUpdates().catch((e: Error) => (this.status = `检查更新失败：${e.message}`));
  }

  installNow(): void {
    if (!this.downloaded) return;
    this.status = `正在安装新版 ${this.downloaded}`;
    // 静默安装、装完重开
    autoUpdater.quitAndInstall(true, true);
  }

  text(): string {
    return this.status;
  }
}
