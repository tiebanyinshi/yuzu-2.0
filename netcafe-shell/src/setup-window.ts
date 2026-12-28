import { BrowserWindow, dialog, ipcMain, type IpcMainInvokeEvent } from 'electron';
import { existsSync } from 'node:fs';
import { hostname, networkInterfaces } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { settings } from './windows';
import { adapters, checkStation, createSiteFiles, prepareSeat, readJson, readSite, saveSeat, SetupError, type Site, type SiteForm } from './setup';

export const stationPath = join(process.env.ProgramData ?? 'C:\\ProgramData', 'TangqiSeat', 'station.local.json');
const local = () => adapters(networkInterfaces());
const name = () => hostname().toUpperCase();
const summary = ({ origin, instance, storeId }: Partial<Site>) => ({ origin, instance, storeId });

export async function openSetup() {
  if (process.platform !== 'win32') throw new Error();
  const page = pathToFileURL(join(__dirname, 'setup.html')).href;
  const win = new BrowserWindow({
    width: 960,
    height: 840,
    minWidth: 660,
    minHeight: 620,
    backgroundColor: '#f7f4eb',
    webPreferences: { preload: join(__dirname, 'setup-preload.cjs'), partition: 'tangqi-setup', sandbox: true, contextIsolation: true, devTools: false, nodeIntegration: false, webSecurity: true },
  });
  win.removeMenu();
  const web = win.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-navigate', (event) => event.preventDefault());
  web.on('will-redirect', (event) => event.preventDefault());
  web.session.setPermissionCheckHandler(() => false);
  web.session.setPermissionRequestHandler((_web, _permission, allow) => allow(false));
  let selected: Site | undefined;
  let busy = false;
  const handle = <T>(channel: string, run: (input: T) => unknown) => {
    ipcMain.handle('lab:' + channel, async (e: IpcMainInvokeEvent, input: T) => {
      if (e.sender !== web || !e.senderFrame || e.senderFrame !== web.mainFrame || e.senderFrame.url !== page || busy) return { error: '请在本机配置窗口中依次操作。' };
      busy = true;
      try {
        return { value: await run(input) };
      } catch (error) {
        return { error: error instanceof SetupError ? error.message : '请检查文件格式、目录写入权限和本机已有配置。工具不会覆盖原文件。' };
      } finally {
        busy = false;
      }
    });
  };
  handle('status', () => {
    const saved = existsSync(stationPath);
    const pc = { saved, hostname: name(), cards: local() };
    if (!saved) return pc;
    try {
      const config = settings(readJson(stationPath));
      return { ...pc, ...summary(config), mac: config.mac, mode: config.mode };
    } catch {
      return { ...pc, invalid: true };
    }
  });
  handle('create', async (input: SiteForm) => {
    const choice = await dialog.showOpenDialog(win, { title: '请选择管理员保管的私有文件夹', properties: ['openDirectory', 'createDirectory'] });
    if (!choice.canceled && choice.filePaths[0]) return createSiteFiles(choice.filePaths[0], input);
  });
  handle('pick', async () => {
    const choice = await dialog.showOpenDialog(win, { title: '选择管理员提供的 TangqiLab.private.json', properties: ['openFile'], filters: [{ name: '场地文件', extensions: ['json'] }] });
    if (choice.canceled || !choice.filePaths[0]) return;
    selected = readSite(choice.filePaths[0]);
    return summary(selected);
  });
  handle('install', async (input: { mac: string; root: string }) => {
    if (!selected || existsSync(stationPath)) throw new SetupError('请先导入场地文件。已有机位仅能检测。');
    const config = prepareSeat(selected, input.mac, input.root, local());
    const result = await checkStation(config, name());
    saveSeat(dirname(stationPath), config);
    selected = undefined;
    return { ...result, disk: existsSync(config.gamesRoot) };
  });
  handle('check', async () => {
    const config = settings(readJson(stationPath));
    if (!local().some((c) => c.mac === config.mac.toUpperCase())) throw new SetupError('本机没有配置中的主网卡。请核对是否克隆了另一台电脑的配置。');
    return { ...(await checkStation(config, name())), disk: existsSync(config.gamesRoot) };
  });
  await win.loadURL(page);
}
