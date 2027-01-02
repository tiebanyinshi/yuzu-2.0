// 连接状态（8.1.3，docs/RESILIENCE_V813.md 第 3.2 节，WL3、WL4）。
//
// 浏览器自己的「在线 / 离线」只看网卡：连着 Wi-Fi 但到不了服务器时照样说在线，页面一次次等满 15 秒。这里改成问服务器：
// - 平时不额外发请求：每个请求收到服务器的回应就记「刚连上过」（noteResponse）；发不出去、超时时马上问一次（noteNetworkFailure）。
// - 问的是 GET /api/ping（不查数据库、不读会话），5 秒超时；连续两次问不到才算断了，之后 2、4、8、15 秒（带随机）再问；
//   断网后网卡恢复、切回页面自动错峰，点「立即重试」马上问；页面开着、在前台时每 60 秒问一次（顺便看系统有没有更新）。
// - 断了告诉 React Query 离线（数据先停着不取，不一次次报错，照 TanStack Query 的 onlineManager）；按收款、普通工作台、客屏分批唤醒查询与原单查回（onReconnect）。

import { useEffect, useState, useSyncExternalStore } from 'react';
import { onlineManager } from '@tanstack/react-query';
import { UPGRADE_TTL_MS, type PingReply } from '@shared/resilience';
import { noteProblem, PAGE_ENTRY } from './clientLog';
import { reconnectDelay } from './reconnectDelay';
import { noteServerTime, onClockJump } from './serverClock';

export type LinkState = 'online' | 'checking' | 'offline' | 'upgrading';

export interface ConnectionSnapshot {
  state: LinkState;
  /** 最近一次问到服务器的时间 */
  lastOkAt: number | null;
  /** 从什么时候开始没有新数据（最近一次连上服务器的时间，「数据截至」用） */
  downSince: number | null;
  /** 确认进入离线状态的时刻（用于计算持续断连是否满 60 秒） */
  offlineSince: number | null;
  /** 断了以后已经重新问了几次 */
  attempts: number;
  /** 最近一次问服务器的往返时间（毫秒） */
  rttMs: number | null;
  /** 服务器的版本（最近一次问到的） */
  server: { version: string; commit: string; client: string | null } | null;
  /** 系统更新过：服务器上这一版页面的入口和这一页的不一样（提示条告诉员工；页面空闲时自己刷新，lib/autoRefresh.ts） */
  updated: boolean;
  /** 刚恢复的时间（提示条显示几秒「网络恢复了」） */
  recoveredAt: number | null;
}

// 店主 2027-01-02：5 秒超时在门店弱 Wi-Fi 环境下偏短、容易误判，放宽到 10 秒
export const PROBE_TIMEOUT_MS = 10_000;
const RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 15_000];
const HEARTBEAT_MS = 60_000;
// 只有本页实际在核对的记录才提早恢复，不从其他账号或标签页读取单据。
let pendingOwners = 0;
export function prioritizePending() {
  pendingOwners++;
  return () => {
    pendingOwners--;
  };
}
const pageDelay = () => reconnectDelay(typeof location === 'undefined' ? '' : location.pathname, pendingOwners > 0);

let snap: ConnectionSnapshot = { state: 'online', lastOkAt: null, downSince: null, offlineSince: null, attempts: 0, rttMs: null, server: null, updated: false, recoveredAt: null };
const listeners = new Set<() => void>();
const reconnectListeners = new Set<() => void>();
let failures = 0;
/** 最近一次收到服务器回应的时间（每个请求都会更新，不通知页面；断开时记成「数据截至」） */
let lastContact: number | null = null;
let probing: Promise<boolean> | null = null;
let retryTimer: ReturnType<typeof setTimeout> | null = null;
let rqSetOnline: ((online: boolean) => void) | null = null;
// 页面已经连上时，查询和待确认仍可能在等错峰。短暂的 checking 不应丢掉这次恢复。
type Timer = ReturnType<typeof setTimeout> | null;
let pendingReconnect: { timer: Timer; wake: Timer; resumed: Promise<boolean>; resolve: (ok: boolean) => void } | null = null;
export const isRecovering = () => pendingReconnect !== null;
/**
 * 断网信号的序号：请求发不出去、网卡断了、检查问不到，各加一。页面请求发出去时记下当时的序号，
 * 回来时序号已经变了，说明它是信号以前发出去的：在「检查中 / 断了」的时候不拿它当连上了的证据——
 * 断网时还在路上的回应可能这时才送到，当成连上会把计数清零、取消重试，要等 60 秒的心跳才发现断了。
 */
let signalSeq = 0;
let started = false;
// 服务端给的是剩余时长，不依赖终端的墙钟。短暂停服期间仍然锁住，过期还连不上才转断网。
let upgradeUntil = 0;
let waking: Promise<boolean> | null = null;
let wakeSeq = 0;

/** 首次打开、切回页面先获取新心跳，避免后台错过通知后直接提交或刷新。 */
// 网卡同时在线时先错开轻量探活。重复事件不推迟已定的时间，旧重试不能抢在它前面。
function wakePage(event: Event) {
  const pending = pendingReconnect;
  if (!pending || (snap.state !== 'offline' && snap.state !== 'upgrading')) {
    checkOnWake();
    return;
  }
  if (pending.wake !== null) return;
  if (waking) {
    // 已等过本批。重复联网信号共用首探，重新回前台仍须取最新通知。
    if (event.type === 'visibilitychange') checkOnWake(true);
    return;
  }
  wakeSeq += 1;
  if (retryTimer) clearTimeout(retryTimer);
  retryTimer = null;
  pending.wake = setTimeout(() => {
    pending.wake = null;
    if (pendingReconnect === pending) checkOnWake(true);
  }, pageDelay());
}

function checkOnWake(spread = false) {
  wakeSeq += 1;
  const current = probe({ fresh: true, spread });
  waking = current;
  void current.finally(() => {
    if (waking !== current) return;
    waking = null;
    if (snap.state === 'online') scheduleReconnect(spread);
    if (readyToReload()) notify();
  });
}

/** 自动重新加载还要等切回页面的最新心跳、断网或升级后的错峰。 */
export const readyToReload = () => snap.state === 'online' && !waking && !pendingReconnect;

function notify() {
  listeners.forEach((fn) => fn());
}

function set(patch: Partial<ConnectionSnapshot>) {
  snap = { ...snap, ...patch };
  notify();
}

const jitter = (ms: number) => Math.round(ms * (0.7 + Math.random() * 0.6));

function scheduleRetry() {
  if (pendingReconnect?.wake != null) return;
  if (retryTimer) clearTimeout(retryTimer);
  const delay = jitter(RETRY_DELAYS_MS[Math.min(snap.attempts, RETRY_DELAYS_MS.length - 1)]!);
  retryTimer = setTimeout(() => {
    retryTimer = null;
    void probe();
  }, delay);
}

function cancelWake() {
  if (pendingReconnect?.wake != null) {
    clearTimeout(pendingReconnect.wake);
    pendingReconnect.wake = null;
  }
}

function pauseQueries() {
  cancelWake();
  if (pendingReconnect?.timer != null) clearTimeout(pendingReconnect.timer);
  pendingReconnect?.resolve(false);
  let resolve!: (ok: boolean) => void;
  const resumed = new Promise<boolean>((done) => {
    resolve = done;
  });
  pendingReconnect = { timer: null, wake: null, resumed, resolve };
  rqSetOnline?.(false);
}

// 首探已分批时只加少许抖动。后台重试或升级心跳先探通时，在恢复读取前排一轮。
function scheduleReconnect(spread: boolean) {
  const pending = pendingReconnect;
  if (!pending || pending.timer !== null) return;
  pending.timer = setTimeout(
    () => {
      pending.timer = null;
      // 到点时仍在检查，等下次连通再安排。重新断网或升级则由新的一轮接管。
      if (pendingReconnect !== pending || snap.state !== 'online' || waking) return;
      pendingReconnect = null;
      pending.resolve(true);
      rqSetOnline?.(true);
      reconnectListeners.forEach((fn) => fn());
      notify();
    },
    spread ? Math.round(200 * Math.random()) : pageDelay(),
  );
}

function markUpgrading(remaining: number) {
  upgradeUntil = performance.now() + remaining;
  failures = 0;
  lastContact = Date.now();
  if (snap.state !== 'upgrading') {
    signalSeq += 1;
    pauseQueries();
    set({ state: 'upgrading', recoveredAt: null, downSince: null, offlineSince: null, attempts: 0 });
  }
  scheduleRetry();
}

function markReachable(reply?: PingReply, rttMs?: number, spread = false) {
  cancelWake();
  failures = 0;
  const now = Date.now();
  lastContact = now;
  const wasOffline = snap.state === 'offline';
  const patch: Partial<ConnectionSnapshot> = { state: 'online', lastOkAt: now, attempts: 0, downSince: null, offlineSince: null };
  if (reply) {
    patch.server = { version: reply.version, commit: reply.commit, client: reply.client };
    if (rttMs !== undefined) patch.rttMs = rttMs;
    if (!snap.updated && reply.client && PAGE_ENTRY && reply.client !== PAGE_ENTRY) {
      patch.updated = true;
      noteProblem('update', `系统已更新到 ${reply.version}（这一页还是更新前打开的）`);
    }
  }
  if (wasOffline) {
    patch.recoveredAt = now;
    const downFor = snap.downSince ? Math.round((now - snap.downSince) / 1000) : 0;
    noteProblem('online', `网络恢复了（断了约 ${downFor} 秒）`);
  }
  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }
  set(patch);
  scheduleReconnect(spread);
}

function markUnreachable() {
  signalSeq += 1;
  failures += 1;
  if (snap.state === 'upgrading') {
    if (performance.now() < upgradeUntil) {
      scheduleRetry();
      return;
    }
    // 通知失效时仍须拿到正常心跳才能恢复操作，不能因为过期就宣布升级成功。
    failures = Math.max(failures, 2);
  }
  if (failures >= 2 && snap.state !== 'offline') {
    pauseQueries();
    const now = Date.now();
    set({ state: 'offline', downSince: lastContact ?? now, offlineSince: now, attempts: 0 });
    noteProblem('offline', '连不上服务器（网络断了或很慢）');
  } else if (snap.state === 'offline') {
    set({ attempts: snap.attempts + 1 });
  } else {
    set({ state: 'checking' });
  }
  scheduleRetry();
}

/**
 * 现在问一次服务器（同时只问一次，几处一起叫共用一个结果）。
 * fresh：断网、恢复、请求发不出去这几个信号之后，要的是信号以后的答案。这时还在路上的那一次是信号以前发出去的，
 * 等它回来再问一次。不然它在断网以后才回来、还是成功的话，会把断网吞掉，要等 60 秒的心跳才发现（8.1.5）。
 */
export function probe(opts: { fresh?: boolean; spread?: boolean } = {}): Promise<boolean> {
  if (probing) {
    if (!opts.fresh) return probing;
    // 排队期间可能又断网或已安排分批首探。只让最新信号续探。
    const requested = wakeSeq;
    return probing.then(() => (requested === wakeSeq ? probe({ spread: opts.spread }) : false));
  }
  probing = (async () => {
    const wakeAtStart = wakeSeq;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), PROBE_TIMEOUT_MS);
    const started = performance.now();
    try {
      const res = await fetch('/api/ping', { cache: 'no-store', credentials: 'same-origin', signal: controller.signal });
      const receivedMono = performance.now();
      const receivedWall = Date.now();
      const reply = res.ok ? ((await res.json()) as PingReply) : null;
      if (reply?.ok !== true) throw new Error(`ping ${res.status}`);
      const rtt = Math.round(Math.max(0, receivedMono - started));
      // 顺带按门店系统的钟校正本机时钟（来回各算一半路上的时间）：每个页面不用自己的接口带 serverTime，
      // 开着一分钟以内 serverNowMs() 就是门店系统的钟（店主 2026-12-15，docs/CONVENTIONS.md 第 7 节）
      if (typeof reply.time === 'string') noteServerTime(reply.time, receivedWall - rtt / 2, { rttMs: rtt, sampleMonoMs: receivedMono - rtt / 2 });
      const left = reply.upgradeRemainingMs;
      if (typeof left === 'number' && Number.isInteger(left) && left > 0 && left <= UPGRADE_TTL_MS) {
        markUpgrading(left);
        return false;
      }
      // 切回页面时已排了新心跳。旧的正常回包不能先解锁，升级通知则仍要及时处理。
      if (wakeAtStart !== wakeSeq) return false;
      markReachable(reply, rtt, opts.spread);
      return true;
    } catch {
      markUnreachable();
      return false;
    } finally {
      clearTimeout(timer);
      probing = null;
    }
  })();
  return probing;
}

/** 页面请求发出去时记下的断网信号序号（交给 noteResponse） */
export const requestSeq = (): number => signalSeq;

/**
 * 请求收到了服务器的回应（任何状态码，只要是服务器回的）。sentSeq：发出去时的 requestSeq()；
 * 发出去以后又有过断网信号的，在「检查中 / 断了」时不算连上（见 signalSeq），等下一次检查。
 */
export function noteResponse(sentSeq?: number): void {
  // 旧服务仍会处理在途请求；业务结果照常交给调用方，只有下一次正常心跳能解锁。
  if (snap.state === 'upgrading') return;
  if (snap.state === 'online') {
    lastContact = Date.now();
    return;
  }
  if (sentSeq !== undefined && sentSeq !== signalSeq) return;
  markReachable();
}

/** 最近一次收到服务器回应的时间（「网络与同步」页显示） */
export const lastContactAt = (): number | null => lastContact;

/** 请求发不出去、超时、网关说连不上后面：马上问一次服务器 */
export function noteNetworkFailure(): void {
  signalSeq += 1;
  if (snap.state === 'online') set({ state: 'checking' });
  if (pendingReconnect?.wake != null) return;
  if (pendingReconnect) wakeSeq += 1;
  void probe({ fresh: true });
}

/**
 * 读请求遵守恢复批次。发写请求之前：已经判定断了的，当场再问一次（最多等 5 秒）；问不到就不发（调用方明确告诉员工这次没发出去）。
 * 在线或正在确认时照常发，交给请求自己的超时与「结果待确认」。
 */
export async function ensureReachable(read = false): Promise<boolean> {
  // 等待期间可能再次切回页面。每次等待结束都要重新看最新心跳和升级锁。
  while (snap.state !== 'upgrading') {
    if (waking) await waking;
    else if (read && pendingReconnect) {
      // 手写长轮询和定时 GET 也走同一批次。断了不额外探活，再次中断不补发旧读取。
      if (snap.state === 'offline' || !(await pendingReconnect.resumed)) return false;
    } else if (snap.state !== 'offline') return true;
    else if (!(await probe()) && !waking) return false;
  }
  return false;
}

export const connectionSnapshot = (): ConnectionSnapshot => snap;

/** 连接状态变了叫一下（React 外面用，例如系统更新后空闲自动刷新 lib/autoRefresh.ts） */
export function subscribeConnection(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useConnection(): ConnectionSnapshot {
  return useSyncExternalStore(subscribeConnection, () => snap);
}

/** 网络恢复（页面开始重新取数据）时叫一下 */
export function onReconnect(fn: () => void): () => void {
  reconnectListeners.add(fn);
  return () => reconnectListeners.delete(fn);
}

/** 「网络与同步」页的「重新查回」：不等网络恢复，现在就让各处待确认的再查一次 */
export function requestRecheck(): void {
  reconnectListeners.forEach((fn) => fn());
}

/** 每次网络恢复加一：放进 effect 的依赖里，恢复后重跑（例如重新查回待确认的） */
export function useReconnectTick(): number {
  const [tick, setTick] = useState(0);
  useEffect(() => onReconnect(() => setTick((n) => n + 1)), []);
  return tick;
}

/** 开始看连接（只做一次）：接管 React Query 的在线判断，听网卡、切回页面，前台时每 60 秒问一次 */
export function startConnectionWatch(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  onlineManager.setEventListener((setOnline) => {
    rqSetOnline = setOnline;
    setOnline(snap.state !== 'offline' && snap.state !== 'upgrading' && !pendingReconnect);
    return () => {
      rqSetOnline = null;
    };
  });
  window.addEventListener('online', wakePage);
  window.addEventListener('offline', () => {
    cancelWake();
    wakeSeq += 1;
    signalSeq += 1;
    if (snap.state === 'online') set({ state: 'checking' });
    void probe({ fresh: true });
  });
  // 先于各页面的 window 捕获监听注册。原生模态层会让下面的控件失活，但全局快捷键、扫码和指针捕获仍能收到事件。
  const blockOperation = (event: Event) => {
    if (snap.state !== 'upgrading') return;
    if (event.cancelable) event.preventDefault();
    event.stopImmediatePropagation();
  };
  for (const type of ['keydown', 'keyup', 'keypress', 'beforeinput', 'paste', 'submit', 'click', 'pointerdown', 'pointerup']) {
    window.addEventListener(type, blockOperation, { capture: true, passive: false });
  }
  document.addEventListener('visibilitychange', (event) => {
    if (document.visibilityState === 'visible') wakePage(event);
  });
  setInterval(() => {
    if (document.visibilityState === 'visible' && snap.state === 'online') void probe();
  }, HEARTBEAT_MS);
  // 本机墙钟跳变（如商米后台 NTP 自动对时、手动改表或休眠唤醒）时，立刻重探一次 /api/ping 对齐锚点
  onClockJump(() => {
    if (snap.state === 'online') void probe({ fresh: true });
  });
  checkOnWake();
}
