// 包房钟控面板免账号云端热页守卫（店主 2026-12-28，docs/ROOM_TERMINAL.md 第 12 节）：
//   · 已持有 yuzu_panel_device 且已绑定（bound）：不经 AuthGate（无需登录账号），直接渲染免账号钟控主屏；
//   · 带 ?panel=1（APK cloud_web 模式默认入口）或曾绑定但被解绑/待绑：显示 6 位设备码等待后台匹配，绑好后几秒内自动进入；
//   · 普通浏览器（不带 ?panel=1 且无 yuzu_panel_device）：立即交回传统 AuthGate + RoomTerminalPage，完全兼容历史终端号登录与全部旧流程。

import { useCallback, useRef, useState, type ReactNode } from 'react';
import { Link2, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { formatPairCode, GM_DEVICE_POLL_MS, type GuestMassageDeviceState } from '@shared/guest-massage-device';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useServerNow } from '../../lib/serverClock';
import { setDisplayTimeZone, uuid } from '../../lib/utils';
import { Spinner } from '../../components/ui';
import { RoomTerminalPanelView } from './RoomTerminalPage';

const PANEL_DEVICE_URL = '/api/room-terminal/panel-device';
const ADOPT_KEY_STORAGE = 'yuzu_panel_adopt_client_key';

function getOrCreateAdoptClientKey(): string | null {
  try {
    const existing = window.localStorage.getItem(ADOPT_KEY_STORAGE);
    if (existing && /^[0-9a-f-]{36}$/i.test(existing)) return existing;
    const created = uuid();
    window.localStorage.setItem(ADOPT_KEY_STORAGE, created);
    return window.localStorage.getItem(ADOPT_KEY_STORAGE) === created ? created : null;
  } catch {
    return null;
  }
}

function clearAdoptClientKey() {
  try {
    window.localStorage.removeItem(ADOPT_KEY_STORAGE);
  } catch {
    // 无本地存储时忽略
  }
}

export function RoomTerminalGate({ fallback }: { fallback: ReactNode }) {
  const [wantsPanel] = useState(() => new URLSearchParams(window.location.search).get('panel') === '1');
  const [mode, setMode] = useState<'checking' | 'panel' | 'legacy'>(() => (wantsPanel ? 'panel' : 'checking'));
  const [state, setState] = useState<GuestMassageDeviceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      let s = await api.get<GuestMassageDeviceState>(PANEL_DEVICE_URL, { cache: 'no-store' });
      // 普通浏览器未带 ?panel=1 且没有免登设备钥匙（none / legacy）：立即切回传统 AuthGate 登录守卫
      if (!wantsPanel && mode === 'checking' && (s.state === 'none' || s.state === 'legacy')) {
        setMode('legacy');
        setError(null);
        return;
      }

      if (s.state === 'legacy') {
        const clientKey = getOrCreateAdoptClientKey();
        if (!clientKey) {
          setMode('panel');
          setError('无法保存本机迁移编号，请检查浏览器存储权限后重试');
          return;
        }
        try {
          s = await api.post<GuestMassageDeviceState>(`${PANEL_DEVICE_URL}/adopt`, { clientKey });
          if (s.state === 'bound') clearAdoptClientKey();
        } catch (adoptErr) {
          if (!isRejected(adoptErr)) {
            // 结果待确认（断网/超时/5xx）：保留旧会话与同一 clientKey，绝不转去领新号，稍后原样重试
            setMode('panel');
            setError(errorMessage(adoptErr));
            return;
          }
          clearAdoptClientKey();
          s = await api.post<GuestMassageDeviceState>(`${PANEL_DEVICE_URL}/enroll`, {});
        }
      }

      const expired = s.state === 'pending' && Date.parse(s.expiresAt) <= Date.parse(s.serverTime);
      if (s.state === 'none' || s.state === 'ended' || expired) {
        s = await api.post<GuestMassageDeviceState>(`${PANEL_DEVICE_URL}/enroll`, {});
      }

      setDisplayTimeZone(s.timezone);
      setMode('panel');
      setState(s);
      setError(null);
    } catch (e) {
      if (!wantsPanel && mode === 'checking') {
        setMode('legacy');
        setError(null);
        return;
      }
      setMode('panel');
      setError(errorMessage(e));
    } finally {
      busy.current = false;
    }
  }, [wantsPanel, mode]);

  const waiting = mode !== 'legacy' && (!state || state.state !== 'bound' || error !== null);
  const pollMs = state?.state === 'pending' && !error ? GM_DEVICE_POLL_MS : 15_000;
  useLivePoll(
    async () => {
      if (waiting) await check();
    },
    [waiting, pollMs, check],
    { intervalMs: pollMs },
  );

  const onLost = useCallback(() => {
    setMode('panel');
    setState(null);
    void check();
  }, [check]);

  if (mode === 'legacy') return <>{fallback}</>;
  if (mode === 'checking') {
    return (
      <div className="flex h-dvh items-center justify-center bg-paper">
        <Spinner className="size-6" />
      </div>
    );
  }
  if (mode === 'panel' && state && !error && state.state === 'bound') {
    return <RoomTerminalPanelView key={`panel:${state.staffId}:${state.label}`} staffId={state.staffId} onLost={onLost} />;
  }
  return <PanelPairScreen state={state} error={error} onRetry={() => void check()} />;
}

function PanelPairScreen({ state, error, onRetry }: { state: GuestMassageDeviceState | null; error: string | null; onRetry: () => void }) {
  const pending = state?.state === 'pending' ? state : null;
  const now = useServerNow(pending?.serverTime, 1000);
  const leftMin = pending ? Math.max(0, Math.ceil((Date.parse(pending.expiresAt) - now) / 60_000)) : 0;

  return (
    <div className="flex h-dvh w-full flex-col items-center justify-center bg-gm-bg px-8 text-gm-ink select-none" data-testid="rt-panel-pair-screen">
      <div className="flex items-center gap-3 text-[18px] text-gm-gold">
        <MonitorSmartphone className="size-6" aria-hidden />
        包房钟控 · 免账号设备配对
      </div>
      {error ? (
        <div className="mt-10 max-w-xl text-center" role="alert">
          <h1 className="text-[26px] font-medium">暂时连不上门店系统</h1>
          <p className="mt-3 text-[16px] text-gm-muted">{error}</p>
          <p className="mt-1 text-[15px] text-gm-muted">房间配对不会丢失，连上以后自动恢复。</p>
          <button type="button" onClick={onRetry} className="tap relative mt-8 inline-flex items-center gap-2 rounded-full border border-gm-gold/30 bg-gm-card px-6 py-3 text-[16px] text-gm-ink-2">
            <RefreshCw className="size-4" aria-hidden />
            重试
          </button>
        </div>
      ) : state?.state === 'account_off' ? (
        <div className="mt-10 max-w-xl text-center" role="alert">
          <h1 className="text-[26px] font-medium">这台包房钟控面板暂时不能用</h1>
          <p className="mt-3 text-[16px] text-gm-muted">背后的终端号账号停用了，请联系店长在后台处理。</p>
        </div>
      ) : pending ? (
        <div className="mt-10 flex flex-col items-center text-center">
          <h1 className="text-[26px] font-medium">这台包房钟控面板还没绑房间</h1>
          <p className="mt-3 text-[17px] text-gm-ink-3">请管理员在电脑或手机上打开后台「包房终端」页，输入下面的 6 位设备码并选择所在房间</p>
          <div className="mt-10 rounded-3xl border border-gm-gold/30 bg-gm-card px-14 py-8">
            <div className="text-[15px] tracking-[0.3em] text-gm-muted">6 位设备码</div>
            <div className="mt-2 font-mono text-[76px] leading-none font-semibold tracking-[0.12em] text-gm-gold-pale tabular-nums" data-testid="rt-panel-pair-code">
              {formatPairCode(pending.code)}
            </div>
          </div>
          <p className="mt-8 flex items-center gap-2 text-[15px] text-gm-muted">
            <Link2 className="size-4" aria-hidden />
            后台匹配后几秒内自动进入，无需账号登录；{leftMin} 分钟后自动刷新新码
          </p>
        </div>
      ) : (
        <div className="mt-10 text-[17px] text-gm-muted">正在连接门店系统…</div>
      )}
    </div>
  );
}
