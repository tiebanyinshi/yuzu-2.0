// 对客按摩双 APK（包房按摩 / 休息按摩）的入口（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节）：
//   电视不用终端号登录。先问服务端这只 APK 认不认得（设备钥匙在 Cookie 里，脚本读不到）：
//   · 认得、已绑 → 直接进对客页面；系统更新后刷新页面也照样进，不用重新登录；
//   · 2026-12-23 以前用终端号登录绑好、登录还没过期 → 自己换成设备钥匙，位置不变；
//   · 不认得、待绑、被解绑 → 大字显示 6 位终端号，管理员在后台「包房终端」页输入、手动选位置；这里每几秒问一次，绑好自动进入。

import { useCallback, useRef, useState } from 'react';
import { Link2, MonitorSmartphone, RefreshCw } from 'lucide-react';
import { GUEST_MASSAGE_MODE_META, type GuestMassageMode } from '@shared/guest-massage';
import { formatPairCode, GM_DEVICE_POLL_MS, type GuestMassageDeviceState } from '@shared/guest-massage-device';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useServerNow } from '../../lib/serverClock';
import { setDisplayTimeZone } from '../../lib/utils';
import { GuestMassagePage } from './GuestMassagePage';
import { useDisablePinchZoom } from './useDisablePinchZoom';

const DEVICE_URL = '/api/room-terminal/guest-massage/device';

export function GuestMassageDeviceGate({ mode }: { mode: GuestMassageMode }) {
  useDisablePinchZoom();
  const [state, setState] = useState<GuestMassageDeviceState | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** 这次打开页面已经试过把旧登录换成设备钥匙（没换成的照旧用登录，不反复试） */
  const adoptTried = useRef(false);
  const busy = useRef(false);

  const check = useCallback(async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      let s = await api.get<GuestMassageDeviceState>(DEVICE_URL, { cache: 'no-store' });
      if (s.state === 'legacy' && !adoptTried.current) {
        adoptTried.current = true;
        try {
          s = await api.post<GuestMassageDeviceState>(`${DEVICE_URL}/adopt`, { mode });
        } catch {
          // 没换成（这个位置已有一台用钥匙的同种 APK、断网……）：这次照旧用登录
        }
      }
      // 没领过号、被解绑了、待绑的号过期了：领一个（钥匙不变的只换号）
      const expired = s.state === 'pending' && Date.parse(s.expiresAt) <= Date.parse(s.serverTime);
      if (s.state === 'none' || s.state === 'ended' || expired) s = await api.post<GuestMassageDeviceState>(`${DEVICE_URL}/enroll`, { mode });
      setDisplayTimeZone(s.timezone);
      setState(s);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      busy.current = false;
    }
  }, [mode]);

  // 还没进对客页面时（刚打开、待绑、连不上、账号停用）定时问：待绑几秒一次，管理员在后台绑好就自动进入；其余慢一点。
  // 进了对客页面就不问了，位置没了由页面交回来（onLost）
  const waiting = !state || state.state === 'pending' || state.state === 'account_off' || error !== null;
  const pollMs = state?.state === 'pending' && !error ? GM_DEVICE_POLL_MS : 15_000;
  useLivePoll(
    async () => {
      if (waiting) await check();
    },
    [waiting, pollMs, check],
    { intervalMs: pollMs },
  );

  // 页面里发现位置没了（后台解绑、换了一台）或登录过期：回到这里重新问
  const onLost = useCallback(() => {
    setState(null);
    void check();
  }, [check]);

  if (state && !error && (state.state === 'bound' || state.state === 'legacy')) {
    return <GuestMassagePage key={`${state.state}:${state.staffId}`} mode={mode} staffId={state.staffId} onLost={onLost} />;
  }
  return <PairScreen mode={mode} state={state} error={error} onRetry={() => void check()} />;
}

function PairScreen({ mode, state, error, onRetry }: { mode: GuestMassageMode; state: GuestMassageDeviceState | null; error: string | null; onRetry: () => void }) {
  const meta = GUEST_MASSAGE_MODE_META[mode];
  const pending = state?.state === 'pending' ? state : null;
  const now = useServerNow(pending?.serverTime, 1000);
  const leftMin = pending ? Math.max(0, Math.ceil((Date.parse(pending.expiresAt) - now) / 60_000)) : 0;

  return (
    <div className="gm-no-zoom-surface flex h-dvh w-full flex-col items-center justify-center bg-gm-bg px-8 text-gm-ink select-none" data-testid="gm-pair-screen">
      <div className="flex items-center gap-3 text-[18px] text-gm-gold">
        <MonitorSmartphone className="size-6" aria-hidden />
        {meta.title}
      </div>
      {error ? (
        <div className="mt-10 max-w-xl text-center" role="alert">
          <h1 className="text-[26px] font-medium">暂时连不上门店系统</h1>
          <p className="mt-3 text-[16px] text-gm-muted">{error}</p>
          <p className="mt-1 text-[15px] text-gm-muted">位置没有丢，连上以后自动恢复。</p>
          <button type="button" onClick={onRetry} className="tap relative mt-8 inline-flex items-center gap-2 rounded-full border border-gm-gold/30 bg-gm-card px-6 py-3 text-[16px] text-gm-ink-2">
            <RefreshCw className="size-4" aria-hidden />
            重试
          </button>
        </div>
      ) : state?.state === 'account_off' ? (
        <div className="mt-10 max-w-xl text-center" role="alert">
          <h1 className="text-[26px] font-medium">这台电视暂时不能用</h1>
          <p className="mt-3 text-[16px] text-gm-muted">背后的终端号账号停用了，请联系店长在后台处理。</p>
        </div>
      ) : pending ? (
        <div className="mt-10 flex flex-col items-center text-center">
          <h1 className="text-[26px] font-medium">这台电视还没绑位置</h1>
          <p className="mt-3 text-[17px] text-gm-ink-3">请管理员在电脑或手机上打开后台「包房终端」页，输入下面的终端号，再选择这台电视所在的房间或床位</p>
          <div className="mt-10 rounded-3xl border border-gm-gold/30 bg-gm-card px-14 py-8">
            <div className="text-[15px] tracking-[0.3em] text-gm-muted">终端号</div>
            <div className="mt-2 font-mono text-[76px] leading-none font-semibold tracking-[0.12em] text-gm-gold-pale tabular-nums" data-testid="gm-pair-code">
              {formatPairCode(pending.code)}
            </div>
          </div>
          <p className="mt-8 flex items-center gap-2 text-[15px] text-gm-muted">
            <Link2 className="size-4" aria-hidden />
            绑好以后自动进入，不用登录；{leftMin} 分钟后自动换一个新号
          </p>
        </div>
      ) : (
        <div className="mt-10 text-[17px] text-gm-muted">正在连接门店系统…</div>
      )}
    </div>
  );
}
