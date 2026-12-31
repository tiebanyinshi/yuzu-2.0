// 水吧 / 果吧页右栏「本机 USB 出单机」（店主 2026-12-31 方案一）：
// 商米 D3 用谷歌浏览器打开水吧页后，一键授权本机 USB 爱普生小票机并勾选负责的档口（如「水吧-咖啡」或「水吧-奶茶 + 包房/平板总单」），
// 前台保持常亮自动接单秒吐纸；短暂切屏、断网或拔插 USB 线后自动重连补打，绝不漏单。

import { useCallback, useEffect, useRef, useState } from 'react';
import { RotateCw, Usb } from 'lucide-react';
import { WEBUSB_POLL_INTERVAL_MS, type BarWebUsbHardwareInfo, type BarWebUsbPollResponse, type BarWebUsbStatus } from '@shared/kitchen-webusb';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { useSession } from '../../lib/session';
import { cn, formatTime, uuid } from '../../lib/utils';
import { Badge, Button } from '../../components/ui';
import {
  clearPendingWebUsbAck,
  isWebUsbSupported,
  loadPendingWebUsbAck,
  loadStoredWebUsbPref,
  reconnectSavedWebUsbPrinter,
  requestAndOpenWebUsbPrinter,
  savePendingWebUsbAck,
  saveStoredWebUsbPref,
  subscribeWebUsbHotplug,
  useScreenWakeLock,
  useTabUsbLeader,
  WebUsbWriteError,
  writeWebUsbBase64,
  type OpenWebUsbHandle,
  type PendingWebUsbAck,
} from './webUsbTransport';

const card = 'rounded-[14px] border border-line bg-card px-4 py-3';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BIND_URL = '/api/kitchen/webusb/bind';
const TEST_URL = '/api/kitchen/webusb/test';

interface BindOpBody {
  clientKey: string;
  clientId: string;
  expectedVersion: number;
  stationIds: number[];
  barMaster: boolean;
  enabled: boolean;
  hardware?: BarWebUsbHardwareInfo;
}

interface TestOpBody {
  clientKey: string;
  clientId: string;
}

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isHardware = (x: unknown): x is BarWebUsbHardwareInfo => {
  if (!isObj(x)) return false;
  const allowed = new Set(['vid', 'pid', 'product', 'serial']);
  return Object.keys(x).every((k) => allowed.has(k) && (x[k] === undefined || (typeof x[k] === 'string' && (x[k] as string).length <= 64)));
};

export function isBarWebUsbOp(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): boolean {
  if (op.method !== 'POST' || !UUID_RE.test(op.key) || !isObj(op.body)) return false;
  if (op.body.clientKey !== op.key || typeof op.body.clientId !== 'string' || !UUID_RE.test(op.body.clientId)) return false;
  if (op.url === TEST_URL) {
    return Object.keys(op.body).sort().join(',') === 'clientId,clientKey';
  }
  if (op.url === BIND_URL) {
    const allowed = new Set(['barMaster', 'clientId', 'clientKey', 'enabled', 'expectedVersion', 'hardware', 'stationIds']);
    if (!Object.keys(op.body).every((k) => allowed.has(k))) return false;
    if (!Number.isInteger(op.body.expectedVersion) || (op.body.expectedVersion as number) < 0) return false;
    if (typeof op.body.barMaster !== 'boolean' || typeof op.body.enabled !== 'boolean') return false;
    if (!Array.isArray(op.body.stationIds) || op.body.stationIds.length > 32) return false;
    if (!op.body.stationIds.every((n) => Number.isInteger(n) && (n as number) > 0)) return false;
    if (op.body.hardware !== undefined && !isHardware(op.body.hardware)) return false;
    return true;
  }
  return false;
}

const webUsbOps = createLocalOps('yuzu.barWebUsbOps.v1', { accept: isBarWebUsbOp });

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
  pendingOps: LocalOp[];
  resendingKey: string | null;
  error: string | null;
  lastPrinted: { at: number; label: string } | null;
  printedCount: number;
  toggleStation: (id: number) => void;
  setDraftMaster: (v: boolean) => void;
  connectUsb: () => Promise<void>;
  saveBinding: (enable?: boolean) => Promise<void>;
  printTest: () => Promise<void>;
  resendOp: (op: LocalOp) => Promise<void>;
  describeOp: (op: LocalOp) => string;
  nudge: () => void;
}

export function useBarWebUsb(allowed: boolean, boardCount?: number): BarWebUsbController {
  const me = useSession().staff.id;
  const supported = isWebUsbSupported();
  const [pref, setPref] = useState(loadStoredWebUsbPref);
  const pendingOps = webUsbOps.useOps().filter((op) => op.staffId === me);
  const [expanded, setExpanded] = useState(() => pref.active);
  const [usbHandle, setUsbHandle] = useState<OpenWebUsbHandle | null>(null);
  const handleRef = useRef<OpenWebUsbHandle | null>(null);
  handleRef.current = usbHandle;

  const [status, setStatus] = useState<BarWebUsbStatus | null>(null);
  const [draftStations, setDraftStations] = useState<number[]>([]);
  const [draftMaster, setDraftMasterState] = useState(false);
  const [draftDirty, setDraftDirty] = useState(false);
  const draftSeqRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [resendingKey, setResendingKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [lastPrinted, setLastPrinted] = useState<{ at: number; label: string } | null>(null);
  const [printedCount, setPrintedCount] = useState(0);

  const shouldRun = allowed && supported && (pref.active || expanded || usbHandle !== null || pendingOps.length > 0);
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

  // 先持久化回执再上报服务端：USB 已出纸时哪怕网络断了也只重试 ok:true，绝不翻转成失败重打
  const sendAck = useCallback(async (ack: PendingWebUsbAck): Promise<boolean> => {
    savePendingWebUsbAck(ack);
    try {
      await api.post('/api/kitchen/webusb/ack', ack);
      clearPendingWebUsbAck(ack.clientId, ack.jobId);
      return true;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 400 || err.status === 404 || err.status === 422)) {
        clearPendingWebUsbAck(ack.clientId, ack.jobId);
        return true;
      }
      return false;
    }
  }, []);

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
        const unconfirmed = loadPendingWebUsbAck(pref.clientId);
        if (unconfirmed && !(await sendAck(unconfirmed))) break;

        const h = handleRef.current;
        const usbReady = Boolean(h && h.device.opened);
        const pollRes = await api.post<BarWebUsbPollResponse>('/api/kitchen/webusb/poll', { clientId: pref.clientId, usbReady });
        if (!pollRes.registered || !pollRes.job || !h) break;
        const job = pollRes.job;

        // 单独捕获物理 USB 传输错误，与网络回执错误严格分离
        try {
          await writeWebUsbBase64(h, job.payloadBase64);
        } catch (writeErr) {
          const beforeWrite = writeErr instanceof WebUsbWriteError ? writeErr.beforeWrite : false;
          const msg = errorMessage(writeErr);
          setUsbHandle(null);
          setError(`USB 出单异常：${msg}（插好或开机后将自动恢复补打）`);
          await sendAck({
            clientId: pref.clientId,
            jobId: job.jobId,
            ok: false,
            beforeWrite,
            errorCode: beforeWrite ? 'BRIDGE_OFFLINE' : 'DEVICE_INTERRUPTED',
            errorMessage: msg,
          });
          break;
        }

        // USB 已完整写出：先记成功回执再发网络确认，若回执遇网络中断则下一拍继续原样发 ok:true
        setLastPrinted({ at: Date.now(), label: job.label || (job.kind === 'test_page' ? '打印测试页' : `单据 #${job.jobId}`) });
        setPrintedCount((c) => c + 1);
        setError(null);
        const acked = await sendAck({ clientId: pref.clientId, jobId: job.jobId, ok: true });
        if (!acked || pollRes.remaining <= 0) break;
      }
    } catch {
      /* 网络抖动静默等下一拍重试 */
    } finally {
      pollingRef.current = false;
    }
  }, [allowed, supported, leader, pref.active, pref.clientId, pref.usb, sendAck, tryAutoReconnect]);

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

  const describeOp = useCallback(
    (op: LocalOp): string => {
      if (op.url === TEST_URL) return '试打本机 USB 测试页';
      if (op.url === BIND_URL && isObj(op.body)) {
        if (!op.body.enabled) return '停用本机 USB 自动接单';
        const byId = new Map((status?.stations ?? []).map((s) => [s.id, s.name]));
        const ids = Array.isArray(op.body.stationIds) ? (op.body.stationIds as number[]) : [];
        const names = ids.map((id) => byId.get(id) ?? `档口 #${id}`);
        if (op.body.barMaster) names.push('包房/平板总单');
        return `保存本机 USB 接单（${names.join('、') || '未选档口'}）`;
      }
      return '本机 USB 出单设置';
    },
    [status?.stations],
  );

  const applyBindResult = (res: BarWebUsbStatus, enable: boolean, seqAtSubmit?: number) => {
    setStatus(res);
    if (seqAtSubmit === undefined || draftSeqRef.current === seqAtSubmit) syncDraftFromStatus(res);
    const next = { ...pref, active: enable };
    setPref(next);
    saveStoredWebUsbPref(next);
    if (enable) setTimeout(() => void pollOnce(), 50);
  };

  const saveBinding = async (enable = true) => {
    if (pendingOps.length > 0) return;
    setBusy(true);
    setError(null);
    const seqAtSubmit = draftSeqRef.current;
    const sorted = [...draftStations].sort((a, b) => a - b);
    const key = uuid();
    const body: BindOpBody = {
      clientKey: key,
      clientId: pref.clientId,
      expectedVersion: status?.device?.version ?? 0,
      stationIds: sorted,
      barMaster: draftMaster,
      enabled: enable,
      ...(usbHandle ? { hardware: usbHandle.hardware } : {}),
    };
    try {
      const res = await webUsbOps.send<BarWebUsbStatus>({
        key,
        method: 'POST',
        url: BIND_URL,
        body,
        summary: enable ? '保存本机 USB 接单设置' : '停用本机 USB 自动接单',
        staffId: me,
      });
      applyBindResult(res, enable, seqAtSubmit);
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') void refreshStatus(true).catch(() => undefined);
      setError(err instanceof UncertainError ? `没收到结果：${errorMessage(err)}。请求已留在本机，请先在下方点「原样重提」核对` : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const printTest = async () => {
    if (pendingOps.length > 0) return;
    setBusy(true);
    setError(null);
    const key = uuid();
    const body: TestOpBody = { clientKey: key, clientId: pref.clientId };
    try {
      await webUsbOps.send({
        key,
        method: 'POST',
        url: TEST_URL,
        body,
        summary: '试打本机 USB 测试页',
        staffId: me,
      });
      await pollOnce();
    } catch (err) {
      setError(err instanceof UncertainError ? `没收到结果：${errorMessage(err)}。请求已留在本机，请先在下方点「原样重提」核对` : errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const resendOp = async (op: LocalOp) => {
    setResendingKey(op.key);
    setError(null);
    try {
      if (op.url === BIND_URL) {
        const res = await webUsbOps.send<BarWebUsbStatus>(op);
        const enable = isObj(op.body) ? Boolean(op.body.enabled) : true;
        applyBindResult(res, enable);
      } else {
        await webUsbOps.send(op);
        await pollOnce();
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'VERSION_CONFLICT') void refreshStatus(true).catch(() => undefined);
      setError(err instanceof UncertainError ? `仍未收到结果：${errorMessage(err)}。记录保留在本机，网络恢复后可继续原样重提` : errorMessage(err));
    } finally {
      setResendingKey(null);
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
    pendingOps,
    resendingKey,
    error,
    lastPrinted,
    printedCount,
    toggleStation,
    setDraftMaster,
    connectUsb,
    saveBinding,
    printTest,
    resendOp,
    describeOp,
    nudge: () => void pollOnce(),
  };
}

export function BarUsbPrinterCard({ controller: c }: { controller: BarWebUsbController }) {
  if (!c.expanded && !c.active && c.pendingOps.length === 0) {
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
  const hasPending = c.pendingOps.length > 0;
  const locked = c.busy || c.resendingKey !== null || hasPending;
  const toneErr = (c.active && (!usbConnected || !c.leader)) || hasPending;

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
                <Button size="sm" variant={usbConnected ? 'secondary' : 'primary'} loading={c.busy} disabled={locked} onClick={() => void c.connectUsb()} data-testid="bar-webusb-connect">
                  {usbConnected ? '换 USB' : '连接 USB 出单机'}
                </Button>
                {c.active && usbConnected && (
                  <Button size="sm" variant="ghost" loading={c.busy} disabled={locked} onClick={() => void c.printTest()} data-testid="bar-webusb-test">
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
                        disabled={locked}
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
                    disabled={locked}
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

          {hasPending && (
            <div className="rounded-[10px] border border-clay/30 bg-card px-2.5 py-2 text-[12.5px]" data-testid="bar-webusb-pending">
              <p className="font-semibold text-clay">{c.pendingOps.length} 笔本机 USB 设置还没收到结果：请先原样重提核对，确认前不覆盖</p>
              <ul className="mt-1 grid gap-1">
                {c.pendingOps.map((op) => (
                  <li key={op.key} className="flex flex-wrap items-center gap-2">
                    <span className="min-w-0 flex-1">{c.describeOp(op)}</span>
                    <Button
                      size="sm"
                      icon={<RotateCw className="size-3.5" />}
                      loading={c.resendingKey === op.key}
                      disabled={c.busy || c.resendingKey !== null}
                      onClick={() => void c.resendOp(op)}
                      data-testid="bar-webusb-resend"
                    >
                      原样重提
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="primary"
              loading={c.busy}
              disabled={locked || (c.draftStations.length === 0 && !c.draftMaster) || !c.dirty}
              onClick={() => void c.saveBinding(true)}
              data-testid="bar-webusb-save"
            >
              {c.active ? '更新接单设置' : '保存并开启自动出单'}
            </Button>
            {c.active ? (
              <Button size="sm" variant="ghost" loading={c.busy} disabled={locked} onClick={() => void c.saveBinding(false)} data-testid="bar-webusb-disable">
                停用本机接单
              </Button>
            ) : (
              <Button size="sm" variant="ghost" disabled={locked} onClick={() => c.setExpanded(false)} data-testid="bar-webusb-collapse">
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
