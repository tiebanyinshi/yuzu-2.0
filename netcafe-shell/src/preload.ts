import { contextBridge, ipcRenderer } from 'electron';
import type { NetcafeBridge } from '../../src/shared/netcafe-games';
const bridge: NetcafeBridge = {
  options: () => ipcRenderer.invoke('seat:options'),
  request: (intent) => ipcRenderer.invoke('seat:request', intent),
  screen: (menuVersion) => ipcRenderer.invoke('seat:screen', menuVersion),
  end: () => ipcRenderer.invoke('seat:end'),
  launch: (id) => ipcRenderer.invoke('seat:launch', id),
};
contextBridge.exposeInMainWorld('netcafe', bridge);
