// 水吧 / 果吧页右栏「本机 USB 出单机」（店主 2026-12-31 方案一）：
// 商米 D3 用谷歌浏览器打开水吧页后，一键授权本机 USB 爱普生小票机并勾选负责的档口（如「水吧-咖啡」或「水吧-奶茶 + 包房/平板总单」），
// 前台保持常亮自动接单秒吐纸；短暂切屏、断网或拔插 USB 线后自动重连补打，绝不漏单。

import { useCallback, useEffect, useRef, useState } from 'react';
import { Usb } from 'lucide-react';
import { WEBUSB_POLL_INTERVAL_MS, type BarWebUsbPollResponse, type BarWebUsbStatus } from '@shared/kitchen-webusb';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { cn, formatTime, uuid } from '../../lib/utils';
import { Badge, Button } from '../../components/ui';
import {
  isWebUsbSupported,
  loadStoredWebUsbPref,
  reconnectSavedWebUsbPrinter,
  requestAndOpenWebUsbPrinter,
  saveStoredWebUsbPref,
  subscribeWebUsbHotplug,
  useScreenWakeLock,
  useTabUsbLeader,
  WebUsbWriteError,
  writeWebUsbBase64,
  type OpenWebUsbHandle,
} from './webUsbTransport';

const card = 'rounded-[14px] border border-line bg-card px-4 py-3';

export interface BarWebUsbController {
  supported: boolean;
  expanded: boolean;
  setExpanded: (v: boolean) => void;
  active: boolean;
  leader: boolean;
  awake: boolean;
  usbHandle: OpenWebUsbHandle | null;
  status: BarWebUsbStatus | null;
  draftStations: number[];
  draftMaster: boolean;
  dirty: boolean;
  busy: boolean;
  error: string | null;
  lastPrinted: { at: number; label: string } | null;
  printedCount: number;
  toggleStation: (id: number) => void;
  setDraftMaster: (v: boolean) => void;
  connectUsb: () => Promise<void>;
  saveBinding: (enable?: boolean) => Promise<void>;
  printTest: () => Promise<void>;
  nudge: () => void;
}

export function useBarWebUsb(allowed: boolean, boardCount?: number): BarWebUsbController {
  const supported = isWebUsbSupported();
  const [pref, setPref] = useState(loadStoredWebUsbPref);
  const [expanded, setExpanded] = useState(() => pref.active);
  const [usbHandle, setUsbHandle] = useState<OpenWebUsbHandle | null>(null);
  const handleRef = useRef<OpenWebUsbHandle | null>(null);
  handleRef.current = usbHandle;

  const [status, setStatus] = useState<BarWebUsbStatus | null>(null);
  const [draftStations, setDraftStations] = useState<number[]>([]);
  const [draftMaster, setDraftMasterState] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const draftSeqRef = useRef(0);
  const pendingBindRef = useRef<{ key: string; signature: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [lastPrinted, setLastPrinted] = useState<{ at: number; label: string } | null>(null);
  const [printedCount, setPrintedCount] = useState(0);

  const shouldRun = allowed && supported && (pref.active || expanded || usbHandle !== null);
  const leader = useTabUsbLeader(allowed && supported && pref.active);
  const awake = useScreenWakeLock(allowed && supported && pref.active && usbHandle !== null);

  const syncDraftFromStatus = useCallback((s: BarWebUsbStatus) => {
    setDraftStations(s.stations.filter((x) => x.mine).map((x) => x.id));
    setDraftMasterState(s.barMaster.mine);
    setDraftDirty(false);
  }, []);

  const refreshStatus = useCallback(
    async (forceSyncDraft = false) => {
      if (!allowed) return null;
      const res = await api.get<BarWebUsbStatus>(`/api/kitchen/webusb/status?clientId=${encodeURIComponent(pref.clientId)}`);
      setStatus(res);
      if (forceSyncDraft || !draftDirty) syncDraftFromStatus(res);
      if (res.device?.enabled && !pref.active) {
        const next = { ...pref, active: true };
        setPref(next);
        saveStoredWebUsbPref(next);
        setExpanded(true);
      }
      return res;
    },
    [allowed, pref, draftDirty, syncDraftFromStatus],
  );

  useEffect(() => {
    if (!shouldRun) return;
    void refreshStatus().catch(() => undefined);
  }, [shouldRun, refreshStatus]);

  // 页面加载及 USB 插拔时：自动免弹窗认领之前已授权过的 USB 出单机
  const tryAutoReconnect = useCallback(async () => {
    if (!allowed || !supported || !leader || !pref.usb) return;
    const cur = handleRef.current;
    if (cur && cur.device.opened) return;
    try {
      const reopened = await reconnectSavedWebUsbPrinter(pref.usb);
      setUsbHandle(reopened);
      if (reopened) setError(null);
    } catch {
      setUsbHandle(null);
    }
  }, [allowed, supported, leader, pref.usb]);

  useEffect(() => {
    if (!allowed || !supported || !leader || !pref.usb) return;
    void tryAutoReconnect();
    return subscribeWebUsbHotplug(() => {
      setUsbHandle(null);
      void tryAutoReconnect();
    });
  }, [allowed, supported, leader, pref.usb, tryAutoReconnect]);

  // 串行拉单与写 USB 循环（nudge 可随时立即触发一轮）
  const pollingRef = useRef(false);
  const pollOnce = useCallback(async () => {
    if (!allowed || !supported || !leader || !pref.active || pollingRef.current) return;
    pollingRef.current = true;
    try {
      if (!handleRef.current && pref.usb) {
        await tryAutoReconnect();
      }
      // 一次循环连续打空当前积压队列，无需每张等 2 秒
      for (let round = 0; round < 10; round += 1) {
        const h = handleRef.current;
        const usbReady = Boolean(h && h.device.opened);
        const pollRes = await api.post<BarWebUsbPollResponse>('/api/kitchen/webusb/poll', { clientId: pref.clientId, usbReady });
        if (!pollRes.registered || !pollRes.job || !h) break;
        const job = pollRes.job;
        try {
          await writeWebUsbBase64(h, job.payloadBase64);
          await api.post('/api/kitchen/webusb/ack', { clientId: pref.clientId, jobId: job.jobId, ok: true });
          setLastPrinted({ at: Date.now(), label: job.label || (job.kind === 'test_page' ? '打印测试页' : `单据 #${job.jobId}`) });
          setPrintedCount((c) => c + 1);
          setError(null);
        } catch (writeErr) {
          const beforeWrite = writeErr instanceof WebUsbWriteError ? writeErr.beforeWrite : false;
          const msg = errorMessage(writeErr);
          setUsbHandle(null);
          setError(`USB 出单异常：${msg}（插好或开机后将自动恢复补打）`);
          await api
            .post('/api/kitchen/webusb/ack', {
              clientId: pref.clientId,
              jobId: job.jobId,
              ok: false,
              beforeWrite,
              errorCode: beforeWrite ? 'BRIDGE_OFFLINE' : 'DEVICE_INTERRUPTED',
              errorMessage: msg,
            })
            .catch(() => undefined);
          break;
        }
        if (pollRes.remaining <= 0) break;
      }
    } catch {
      /* 网络抖动静默等下一拍重试 */
    } finally {
      pollingRef.current = false;
    }
  }, [allowed, supported, leader, pref.active, pref.clientId, pref.usb, tryAutoReconnect]);

  useLivePoll(
    async () => {
      await pollOnce();
    },
    [allowed, supported, leader, pref.active, boardCount, pollOnce],
    {
      intervalMs: allowed && supported && leader && pref.active ? WEBUSB_POLL_INTERVAL_MS : undefined,
      whenHidden: () => allowed && supported && leader && pref.active,
    },
  );

  const connectUsb = async () => {
    setBusy(true);
    setError(null);
    try {
      const { handle, identity } = await requestAndOpenWebUsbPrinter();
      setUsbHandle(handle);
      const next = { ...pref, usb: identity };
      setPref(next);
      saveStoredWebUsbPref(next);
      setExpanded(true);
      await refreshStatus();
      if (next.active) setTimeout(() => void pollOnce(), 50);
    } catch (err) {
      const name = err instanceof DOMException ? err.name : '';
      if (name !== 'NotFoundError') setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const saveBinding = async (enable = true) => {
    setBusy(true);
    setError(null);
    const seqAtSubmit = draftSeqRef.current;
    const sorted = [...draftStations].sort((a, b) => a - b);
    const signature = JSON.stringify({ sorted, draftMaster, enable });
    const clientKey = pendingBindRef.current?.signature === signature ? pendingBindRef.current.key : uuid();
    pendingBindRef.current = { key: clientKey, signature };
    try {
      const res = await api.post<BarWebUsbStatus>('/api/kitchen/webusb/bind', {
        clientKey,
        clientId: pref.clientId,
        stationIds: sorted,
        barMaster: draftMaster,
        enabled: enable,
        ...(usbHandle ? { hardware: usbHandle.hardware } : {}),
      });
      pendingBindRef.current = null;
      setStatus(res);
      if (draftSeqRef.current === seqAtSubmit) syncDraftFromStatus(res);
      const next = { ...pref, active: enable };
      setPref(next);
      saveStoredWebUsbPref(next);
      if (enable) setTimeout(() => void pollOnce(), 50);
    } catch (err) {
      if (!(err instanceof UncertainError)) pendingBindRef.current = null;
      setError(err instanceof UncertainError ? `结果待确认：${errorMessage(err)}，再点一次保存将按原编号核对，不会重复改动` : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const printTest = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/kitchen/webusb/test', { clientKey: uuid(), clientId: pref.clientId });
      await pollOnce();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const toggleStation = (id: number) => {
    draftSeqRef.current += 1;
    setDraftDirty(true);
    setDraftStations((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const setDraftMaster = (v: boolean) => {
    draftSeqRef.current += 1;
    setDraftDirty(true);
    setDraftMasterState(v);
  };

  const savedStations = status?.stations.filter((s) => s.mine).map((s) => s.id) ?? [];
  const savedMaster = status?.barMaster.mine ?? false;
  const sameSelection =
    savedStations.length === draftStations.length && savedStations.every((id) => draftStations.includes(id)) && savedMaster === draftMaster && Boolean(status?.device?.enabled) && pref.active;

  return {
    supported,
    expanded,
    setExpanded,
    active: pref.active && Boolean(status?.device?.enabled),
    leader,
    awake,
    usbHandle,
    status,
    draftStations,
    draftMaster,
    dirty: !sameSelection,
    busy,
    error,
    lastPrinted,
    printedCount,
    toggleStation,
    setDraftMaster,
    connectUsb,
    saveBinding,
    printTest,
    nudge: () => void pollOnce(),
  };
}

export function BarUsbPrinterCard({ controller: c }: { controller: BarWebUsbController }) {
  if (!c.expanded && !c.active) {
    return (
      <div className={card} data-testid="bar-webusb-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <Usb className="size-4 text-pine" aria-hidden />
            <h2 className="text-[13px] font-bold">本机 USB 出单机</h2>
          </div>
          <Button size="sm" variant="secondary" onClick={() => c.setExpanded(true)} data-testid="bar-webusb-expand">
            设置直连出单
          </Button>
        </div>
        <p className="mt-1 text-[12px] text-ink-3">商米 D3 用谷歌浏览器直连有线爱普生小票机自动出单（免装 App、免查 IP）。</p>
      </div>
    );
  }

  const usbConnected = Boolean(c.usbHandle);
  const toneErr = c.active && (!usbConnected || !c.leader);

  return (
    <div className={cn(card, toneErr && 'border-clay/40 bg-clay-soft/40')} data-testid="bar-webusb-card">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <Usb className="size-4 text-pine" aria-hidden />
          <h2 className="text-[13px] font-bold">本机 USB 出单机</h2>
        </div>
        {!c.leader ? (
          <Badge tone="clay">另一标签页接管中</Badge>
        ) : c.active && usbConnected ? (
          <Badge tone="pine">自动接单中{c.awake ? ' · 常亮' : ''}</Badge>
        ) : c.active ? (
          <Badge tone="clay">USB 未连{c.status?.device?.queuedCount ? ` · 待补 ${c.status.device.queuedCount} 张` : ''}</Badge>
        ) : (
          <Badge tone="neutral">未启用</Badge>
        )}
      </div>

      {!c.supported ? (
        <p className="mt-2 text-[12.5px] text-clay" data-testid="bar-webusb-unsupported">
          当前环境不支持浏览器直连 USB，请在商米 D3 上用谷歌浏览器（Chrome）打开正式网址（https）。
        </p>
      ) : (
        <div className="mt-2 space-y-2.5 text-[12.5px]">
          <div className="rounded-[10px] border border-line bg-paper-2 px-2.5 py-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className={cn('min-w-0 flex-1 font-medium', usbConnected ? 'text-ink' : 'text-clay')} data-testid="bar-webusb-device-label">
                {usbConnected ? `已连：${c.usbHandle!.label}` : '第 1 步：点右侧连接插在这台商米上的 USB 出单机'}
              </span>
              <div className="flex items-center gap-1.5">
                <Button size="sm" variant={usbConnected ? 'secondary' : 'primary'} loading={c.busy} onClick={() => void c.connectUsb()} data-testid="bar-webusb-connect">
                  {usbConnected ? '换 USB' : '连接 USB 出单机'}
                </Button>
                {c.active && usbConnected && (
                  <Button size="sm" variant="ghost" loading={c.busy} onClick={() => void c.printTest()} data-testid="bar-webusb-test">
                    试打
                  </Button>
                )}
              </div>
            </div>
          </div>

          <div className="space-y-1.5" data-testid="bar-webusb-stations">
            <p className="font-semibold text-ink-2">第 2 步：勾选这台出单机负责打印的单子</p>
            {!c.status ? (
              <p className="text-[12px] text-ink-3">正在读取水吧果吧档口…</p>
            ) : (
              <div className="grid gap-1.5">
                {c.status.stations.map((s) => {
                  const checked = c.draftStations.includes(s.id);
                  const other = !s.mine && s.boundDeviceName ? `（现由「${s.boundDeviceName}」接单）` : '';
                  return (
                    <label key={s.id} className="flex cursor-pointer items-center gap-2 rounded-md px-1.5 py-1 hover:bg-paper-2">
                      <input
                        type="checkbox"
                        className="size-4 accent-[var(--color-pine)]"
                        checked={checked}
                        disabled={c.busy}
                        onChange={() => c.toggleStation(s.id)}
                        data-testid={`bar-webusb-station-${s.id}`}
                      />
                      <span className="font-medium text-ink">{s.name}</span>
                      {other && <span className="text-[12px] text-ink-3">{other}</span>}
                    </label>
                  );
                })}
                <label className="flex cursor-pointer items-start gap-2 rounded-md border-t border-dashed border-line px-1.5 pt-2 pb-1 hover:bg-paper-2">
                  <input
                    type="checkbox"
                    className="mt-0.5 size-4 accent-[var(--color-pine)]"
                    checked={c.draftMaster}
                    disabled={c.busy}
                    onChange={(e) => c.setDraftMaster(e.target.checked)}
                    data-testid="bar-webusb-master"
                  />
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-ink">兼打「包房 / 平板水吧果吧总单」</span>
                    {!c.status.barMaster.mine && c.status.barMaster.boundDeviceName && <span className="ml-1 text-[12px] text-ink-3">（现由「{c.status.barMaster.boundDeviceName}」接单）</span>}
                    <span className="block text-[12px] text-ink-3">包房或平板点饮品、免费水果时合出一张送房总单（推荐勾在奶茶那台）</span>
                  </span>
                </label>
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              loading={c.busy}
              disabled={c.busy || (c.draftStations.length === 0 && !c.draftMaster) || !c.dirty}
              onClick={() => void c.saveBinding(true)}
              data-testid="bar-webusb-save"
            >
              {c.active ? '更新接单设置' : '保存并开启自动出单'}
            </Button>
            {c.active ? (
              <Button size="sm" variant="ghost" loading={c.busy} disabled={c.busy} onClick={() => void c.saveBinding(false)} data-testid="bar-webusb-disable">
                停用本机接单
              </Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={c.busy} onClick={() => c.setExpanded(false)} data-testid="bar-webusb-collapse">
                收起
              </Button>
            )}
          </div>

          {c.lastPrinted && (
            <p className="text-[12px] text-pine" data-testid="bar-webusb-last-printed">
              最近出单：{formatTime(new Date(c.lastPrinted.at).toISOString())} · {c.lastPrinted.label}（本页累计 {c.printedCount} 张）
            </p>
          )}
          {c.error && (
            <p role="alert" className="text-[12px] text-clay" data-testid="bar-webusb-error">
              {c.error}
            </p>
          )}
          <p className="text-[12px] text-ink-3">提示：开启后本页会自动保持屏幕常亮并秒接全店水吧单；请保持浏览器停在屏幕前台，勿长时间最小化或锁屏（短暂切出切回会自动补打，不丢单）。</p>
        </div>
      )}
    </div>
  );
}
