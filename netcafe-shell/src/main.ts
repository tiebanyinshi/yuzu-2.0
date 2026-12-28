import { app, BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, renameSync, existsSync, unlinkSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { EndRequest } from '../../src/shared/netcafe-games';
import { Refused, Station, type Host } from './station';
import { gameFile, launchInfo, settings } from './windows';
import { openSetup, stationPath } from './setup-window';
import { readJson } from './setup';
import type { Intent } from '../../src/shared/netcafe-services';

const preview = process.argv.includes('--preview');
const setup = process.argv.includes('--setup');
const standby = pathToFileURL(join(__dirname, 'standby.html')).href;
let exiting = false;
function startFile(file: string, args: string[], cwd: string) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(file, args, { cwd, shell: false, windowsHide: false, stdio: 'ignore' });
    child.once('error', () => reject(new Error('启动失败')));
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

async function start() {
  if (setup) return openSetup();
  const load = () => settings(readJson(stationPath));
  const test = preview ? load() : null;
  if (test && (test.mode !== 'simulate' || process.platform !== 'win32')) throw new Error();
  const win = new BrowserWindow({
    backgroundColor: '#122e2a',
    width: 1250,
    height: 820,
    kiosk: !preview,
    fullscreen: !preview,
    alwaysOnTop: !preview,
    autoHideMenuBar: true,
    show: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      partition: 'tangqi-seat',
      nodeIntegration: false,
      webSecurity: true,
      contextIsolation: true,
      sandbox: true,
      devTools: false,
      webviewTag: false,
    },
  });
  win.removeMenu();
  win.on('close', (event) => {
    if (!exiting && !preview) event.preventDefault();
  });
  const web = win.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-navigate', (e) => e.preventDefault());
  web.on('will-redirect', (e) => e.preventDefault());
  web.on('will-attach-webview', (e) => e.preventDefault());
  web.session.setPermissionCheckHandler(() => false);
  web.session.setPermissionRequestHandler((_w, _p, callback) => callback(false));
  web.session.on('will-download', (e) => e.preventDefault());
  await win.loadURL(standby);
  if (process.platform !== 'win32') return;
  const config = test ?? load();
  const mac = config.mac.toUpperCase();
  if (
    !Object.values(networkInterfaces())
      .flat()
      .some((card) => card && !card.internal && card.mac.toUpperCase() === mac)
  ) {
    if (preview) throw new Error();
    return;
  }
  const page = config.origin + '/netcafe/seat';
  web.session.webRequest.onBeforeRequest((details, callback) => {
    const url = new URL(details.url);
    const displayAsset = ['image', 'font', 'stylesheet', 'script'].includes(details.resourceType);
    const sameStore = url.origin === config.origin;
    const allowed =
      details.url === page ||
      details.url === standby ||
      (displayAsset && (sameStore || url.protocol === 'data:' || url.href === new URL('./Tangqi.svg', standby).href)) ||
      (sameStore && url.pathname === '/api/ping' && details.method === 'GET');
    callback({ cancel: !allowed });
  });
  const check = (e: IpcMainInvokeEvent) => {
    if (e.sender !== web || !e.senderFrame || e.senderFrame !== web.mainFrame || e.senderFrame.url !== page) throw new Error('请使用机位菜单');
  };
  const boot = randomBytes(32).toString('hex');
  const pending = join(app.getPath('userData'), 'end.json');
  const serviceFile = join(app.getPath('userData'), 'service.local.json');
  const windows = process.env.SystemRoot ?? 'C:\\Windows';
  const simulation = config.mode !== 'windows-lab';
  let desktop = false;
  let locked = true;
  const host: Host = {
    report: { hostname: hostname().toUpperCase(), mac, shellVersion: app.getVersion() },
    simulation,
    serviceFile: {
      archive: () => renameSync(serviceFile, join(app.getPath('userData'), 'service-unresolved-' + randomUUID() + '.local.json')),
      read: () => (existsSync(serviceFile) ? readJson(serviceFile) : null),
      write: (value) => {
        if (value === null) {
          if (existsSync(serviceFile)) unlinkSync(serviceFile);
          return;
        }
        const encoded = JSON.stringify(value);
        if (Buffer.byteLength(encoded) > 8192) throw new Error('申请内容过长');
        writeFileSync(serviceFile + '.tmp', encoded, { mode: 0o600, flush: true });
        renameSync(serviceFile + '.tmp', serviceFile);
      },
    },
    instance: config.instance,
    now: () => performance.now(),
    key: randomUUID,
    async post(path, body) {
      const response = await fetch(config.origin + '/api/netcafe/seat/' + path, {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(3500),
        headers: { 'content-type': 'application/json', authorization: 'Bearer ' + config.siteKey, 'x-netcafe-boot': boot, 'x-netcafe-device': config.deviceKey, 'x-netcafe-instance': config.instance },
        body: JSON.stringify(body),
      });
      if ([400, 401, 403, 404, 409, 422].includes(response.status)) throw new Refused();
      if (!response.ok) throw new Error('网络连接异常');
      return await response.json();
    },
    installed: async (g) => !!gameFile(config.gamesRoot, g),
    run: async (g) => {
      const { file, args, cwd } = launchInfo(config.gamesRoot, g);
      if (simulation || locked) return;
      await startFile(file, args, cwd);
    },
    read: () => {
      if (!existsSync(pending)) return null;
      const p: EndRequest = JSON.parse(readFileSync(pending, 'utf8'));
      if (!Number.isSafeInteger(p.usageId) || !Number.isSafeInteger(p.bindingVersion) || typeof p.clientKey !== 'string' || !/^[0-9a-f-]{36}$/.test(p.clientKey)) throw new Error('下机记录需核实');
      return { usageId: p.usageId, bindingVersion: p.bindingVersion, clientKey: p.clientKey };
    },
    write: (value) => {
      if (value === null) {
        if (existsSync(pending)) unlinkSync(pending);
        return;
      }
      writeFileSync(pending + '.tmp', JSON.stringify(value), { flush: true, mode: 0o600 });
      renameSync(pending + '.tmp', pending);
    },
    lock: (value) => {
      locked = value;
      if (preview) return;
      win.setKiosk(value);
      win.setAlwaysOnTop(value);
      win.setFullScreen(true);
      win.setMinimizable(!value);
      if (value) {
        win.restore();
        win.show();
        win.focus();
      } else if (!desktop && !simulation && config.startDesktop) {
        desktop = true;
        void startFile(join(windows, 'explorer.exe'), [], windows).catch(() => {
          desktop = false;
        });
      }
    },
    restart:
      !simulation && config.reboot
        ? () => {
            void startFile(join(windows, 'System32', 'shutdown.exe'), ['/r', '/t', '0'], windows).catch(() => {
              void win.loadURL(standby);
            });
          }
        : undefined,
  };

  const station = new Station(host);
  ipcMain.handle('seat:options', async (e) => {
    check(e);
    return station.options();
  });
  ipcMain.handle('seat:request', async (e, intent: Intent | null) => {
    check(e);
    return station.request(intent);
  });
  ipcMain.handle('seat:screen', (e, version: unknown) => {
    check(e);
    return station.screen(version);
  });
  ipcMain.handle('seat:end', async (e) => {
    check(e);
    await station.end();
  });
  ipcMain.handle('seat:launch', async (e, id: unknown) => {
    check(e);
    if (typeof id === 'number' && Number.isSafeInteger(id) && id > 0) await station.launch(id);
  });
  // 门店页面或渲染进程出错，锁屏、报到和下机后的计时仍然由这里管。
  let loading = false;
  async function open() {
    if (loading) return;
    loading = true;
    try {
      await win.loadURL(page);
    } catch {
      await win.loadURL(standby);
    } finally {
      loading = false;
    }
  }
  web.on('render-process-gone', () => {
    void open();
  });
  web.on('unresponsive', () => {
    web.forcefullyCrashRenderer();
  });
  const poll = () =>
    station.poll().catch(() => {
      host.lock(true);
    });
  setInterval(() => {
    void poll();
    if (web.getURL() !== page) void open();
  }, 4000);
  setInterval(() => station.tick(), 500);
  void poll();
  await open();
}
app.on('before-quit', () => {
  exiting = true;
});
if (preview || setup) app.on('window-all-closed', () => app.quit());
if (!app.requestSingleInstanceLock()) app.quit();
else
  void app
    .whenReady()
    .then(start)
    .catch(() => {
      if (preview || setup) {
        dialog.showErrorBox('汤崎机位', '请在 Windows 联测机运行 Setup.cmd 并检测配置。窗口预览仅支持本机模拟配置。');
        app.quit();
      } else console.error('机位未能启动，请管理员检查配置和网络。');
    });
