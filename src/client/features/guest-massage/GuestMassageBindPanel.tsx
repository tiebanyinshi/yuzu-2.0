// 对客按摩 APK（包房按摩 / 休息按摩）设备绑房页：深色黑金外观，支持绑定技师房、休息大厅床位及客房；
// 同终端号下同一房间默认共绑（不踢掉同设备另一只 APK 或包房终端）。

import { useCallback, useEffect, useState } from 'react';
import { Check, DoorOpen, LogOut, RefreshCw } from 'lucide-react';
import { GUEST_MASSAGE_MODE_META, type GuestMassageMode } from '@shared/guest-massage';
import type { TerminalBindOptions, TerminalBindRoom } from '@shared/room-terminal';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useServerNow } from '../../lib/serverClock';

const relogin = () => void api.post('/api/auth/logout').finally(() => window.location.assign(window.location.pathname));

function randomDeviceKey(): string {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  let out = '';
  for (const b of bytes) out += String.fromCharCode(b);
  return btoa(out).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function GuestMassageBindPanel({ mode, currentLabel, onBound, onCancel }: { mode: GuestMassageMode; currentLabel?: string; onBound: () => void; onCancel?: () => void }) {
  const [opts, setOpts] = useState<TerminalBindOptions | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [typeKey, setTypeKey] = useState('');
  const [picked, setPicked] = useState<TerminalBindRoom | null>(null);
  const [busy, setBusy] = useState(false);
  const meta = GUEST_MASSAGE_MODE_META[mode];
  const now = useServerNow(opts?.serverTime, 1000);

  const load = useCallback(async () => {
    setErr(null);
    try {
      const o = await api.get<TerminalBindOptions>('/api/room-terminal/guest-massage/rooms');
      setOpts(o);
      setTypeKey((cur) => (cur && o.types.some((t) => t.key === cur) ? cur : (o.types[0]?.key ?? '')));
    } catch (e) {
      setErr(errorMessage(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const activeType = opts?.types.find((t) => t.key === typeKey) ?? opts?.types[0] ?? null;
  const elapsedSec = opts ? Math.max(0, Math.floor((now - new Date(opts.serverTime).getTime()) / 1000)) : 0;
  const leftSec = opts?.device.bindSecondsLeft != null ? Math.max(0, opts.device.bindSecondsLeft - elapsedSec) : 0;

  const confirmBind = async (replace: boolean) => {
    if (!picked) return;
    setBusy(true);
    setErr(null);
    try {
      await api.post('/api/room-terminal/guest-massage/bind', {
        deviceKey: randomDeviceKey(),
        spaceId: picked.id,
        replace,
        coBind: !replace,
      });
      onBound();
    } catch (e) {
      setErr(isRejected(e) ? errorMessage(e) : '未能收到绑定结果，请点右上角刷新后核对');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-dvh flex-col bg-gm-bg px-5 py-5 text-gm-ink 2xl:px-10 2xl:py-8" data-testid="gm-bind-panel">
      <div className="mb-4 flex items-center justify-between border-b border-gm-gold/15 pb-3 2xl:mb-6 2xl:pb-5">
        <div>
          <p className="text-[12px] tracking-[0.18em] text-gm-muted uppercase 2xl:text-[13px]">{meta.subtitle} · DEVICE BIND</p>
          <h1 className="mt-0.5 text-[22px] font-medium text-gm-ink 2xl:mt-1 2xl:text-[30px]">
            {meta.title} · 绑定房间 / 床位{currentLabel ? `（当前：${currentLabel}）` : ''}
          </h1>
        </div>
        <div className="flex items-center gap-3">
          {onCancel && (
            <button type="button" onClick={onCancel} className="tap relative rounded-full border border-gm-gold/20 bg-gm-card px-5 py-2.5 text-[15px] text-gm-ink-2 hover:border-gm-gold/50">
              返回界面
            </button>
          )}
          <button
            type="button"
            onClick={() => void load()}
            className="tap relative inline-flex items-center gap-2 rounded-full border border-gm-gold/20 bg-gm-card px-5 py-2.5 text-[15px] text-gm-ink-2 hover:border-gm-gold/50"
          >
            <RefreshCw className="size-4" aria-hidden />
            刷新
          </button>
          <button
            type="button"
            onClick={relogin}
            className="tap relative inline-flex items-center gap-2 rounded-full border border-gm-gold/20 bg-gm-card px-5 py-2.5 text-[15px] text-gm-ink-2 hover:border-gm-gold/50"
          >
            <LogOut className="size-4" aria-hidden />
            重新登录
          </button>
        </div>
      </div>

      {err && <div className="mb-5 rounded-xl border border-gm-danger/50 bg-gm-danger/15 px-5 py-3.5 text-[15px] text-gm-danger-ink">{err}</div>}

      {!opts ? (
        <div className="flex flex-1 items-center justify-center text-[17px] text-gm-muted">正在读取门店房型与床位…</div>
      ) : !opts.device.canBind || leftSec <= 0 ? (
        <div className="mx-auto my-auto max-w-xl rounded-2xl border border-gm-gold/20 bg-gm-card p-8 text-center">
          <DoorOpen className="mx-auto size-11 text-gm-gold" aria-hidden />
          <h2 className="mt-4 text-[22px] font-medium text-gm-ink">当前账号或登录窗口无法绑定房间</h2>
          <p className="mt-2 text-[15px] text-gm-muted">
            {opts.device.blocked === 'not_terminal_account'
              ? '请点击右上角「重新登录」，使用门店「包房终端」专用账号登录。'
              : opts.device.blocked === 'legacy'
                ? '该终端号存在旧版按账号绑定，请先在后台「包房终端」解绑。'
                : '登录绑定窗口已超时，请点击右上角「重新登录」后再选房绑定。'}
          </p>
        </div>
      ) : (
        <div className="flex flex-1 flex-col gap-5 overflow-hidden">
          <div className="flex flex-wrap items-center gap-2.5">
            {opts.types.map((t) => (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setTypeKey(t.key);
                  setPicked(null);
                }}
                className={`tap relative rounded-full px-5 py-2 text-[15px] transition ${
                  t.key === activeType?.key
                    ? 'bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo font-semibold text-gm-ink-dark'
                    : 'border border-gm-gold/15 bg-gm-card text-gm-ink-3 hover:border-gm-gold/40'
                }`}
              >
                {t.label}（{t.rooms.length}）
              </button>
            ))}
            <span className="ml-auto text-[14px] text-gm-muted">
              终端号 {opts.device.account} · 剩余绑定窗口 {Math.ceil(leftSec / 60)} 分钟
            </span>
          </div>

          <div className="grid flex-1 grid-cols-2 gap-3 overflow-y-auto pr-1 sm:grid-cols-4 lg:grid-cols-6">
            {(activeType?.rooms ?? []).map((r) => {
              const selected = picked?.id === r.id;
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setPicked(r)}
                  data-testid={`gm-bind-room-${r.code}`}
                  className={`flex flex-col items-start justify-between rounded-2xl border p-4 text-left transition ${
                    selected ? 'border-gm-gold-mid bg-gm-gold-mid/15 text-gm-gold-pale' : 'border-gm-gold/12 bg-gm-card text-gm-ink-2 hover:border-gm-gold/40'
                  }`}
                >
                  <div className="flex w-full items-center justify-between">
                    <span className="text-[20px] font-semibold">{r.code}</span>
                    {selected && <Check className="size-5 text-gm-gold" aria-hidden />}
                  </div>
                  <span className="mt-1 text-[13px] text-gm-muted">{r.displayName || r.businessType}</span>
                  <span className="mt-2 text-[12px] text-gm-ink-3">{r.taken ? (r.taken.online ? '已有终端在线（可共绑）' : '已有终端离线（可共绑）') : '未绑定'}</span>
                </button>
              );
            })}
          </div>

          <div className="flex items-center justify-between rounded-2xl border border-gm-gold/15 bg-gm-card px-6 py-4">
            <div className="text-[15px] text-gm-ink-3">
              {picked ? (
                <>
                  已选：<strong className="text-gm-ink">{picked.label}</strong>
                  {picked.taken ? '（将与同房已有终端共享绑定，不会踢出另一只 APK）' : ''}
                </>
              ) : (
                '请点选这台屏幕所属的房号或床位'
              )}
            </div>
            <div className="flex items-center gap-3">
              {picked?.taken && (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void confirmBind(true)}
                  className="tap relative rounded-full border border-gm-gold/25 bg-gm-card-hi px-5 py-3 text-[15px] text-gm-ink-2 disabled:opacity-40"
                >
                  仅保留本机（解绑旧终端）
                </button>
              )}
              <button
                type="button"
                disabled={!picked || busy}
                onClick={() => void confirmBind(false)}
                data-testid="gm-bind-confirm"
                className="tap relative rounded-full bg-gradient-to-br from-gm-gold-hi to-gm-gold-lo px-8 py-3 text-[16px] font-semibold text-gm-ink-dark disabled:opacity-40"
              >
                {busy ? '正在绑定…' : picked?.taken ? '确认共享绑定此房' : '确认绑定'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
