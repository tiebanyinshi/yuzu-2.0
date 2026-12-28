import { contextBridge, ipcRenderer } from 'electron';
import type { SiteForm } from './setup';

const api = {
  status: () => ipcRenderer.invoke('lab:status'),
  create: (form: SiteForm) => ipcRenderer.invoke('lab:create', form),
  pick: () => ipcRenderer.invoke('lab:pick'),
  install: (form: { mac: string; root: string }) => ipcRenderer.invoke('lab:install', form),
  check: () => ipcRenderer.invoke('lab:check'),
};
export type SetupApi = typeof api;
contextBridge.exposeInMainWorld('lab', api);
