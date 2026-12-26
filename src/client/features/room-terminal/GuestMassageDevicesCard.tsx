// 包房终端管理页（/crm/room-terminals）内嵌卡片：对客按摩电视（包房按摩 / 休息按摩双 APK）的绑定（店主 2026-12-23，docs/ROOM_TERMINAL.md 第 11 节）。
//   电视上的 APK 不用登录：没绑的大字显示 6 位终端号。这里输入终端号 → 看一眼是哪只 APK、从哪个地址来的 → 手动选房间或床位 → 确认。
//   同一台电视上的两只 APK 各显示一个号，各绑一次（选同一个位置）。绑好以后电视凭设备钥匙认位置，不会因为久不打开、系统更新、改终端号密码掉线。
//   绑定带操作编号：断网、超时先存本机，只能原样重提（AGENTS.md「结果待确认」）。

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link2, MonitorSmartphone, Search, Unlink2 } from 'lucide-react';
import type { GuestMassageMode } from '@shared/guest-massage';
import {
  formatPairCode,
  GM_DEVICE_MODE_LABELS,
  GM_PAIR_CODE_PATTERN,
  normalizePairCode,
  type GuestMassageDeviceLookup,
  type GuestMassageDeviceRow,
  type GuestMassageDevicesView,
  type GuestMassagePositions,
} from '@shared/guest-massage-device';
import type { TerminalBindRoom } from '@shared/room-terminal';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { formatDateTime, relativeTime, uuid } from '../../lib/utils';
import { DataTable } from '../../components/DataTable';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle } from '../../components/ui';

const BIND_URL = '/api/guest-massage/devices/bind';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface BindBody {
  clientKey: string;
  code: string;
  spaceId: number;
  replace: boolean;
}

/** 本机待确认记录只认这一种请求（共用电脑上别人伪造的记录不列、不发） */
function bindOpOk(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>): boolean {
  const b = op.body as Record<string, unknown> | null;
  if (op.method !== 'POST' || op.url !== BIND_URL || !UUID_RE.test(op.key) || typeof b !== 'object' || b === null || Array.isArray(b)) return false;
  if (Object.keys(b).some((k) => !['clientKey', 'code', 'spaceId', 'replace'].includes(k))) return false;
  return b.clientKey === op.key && typeof b.code === 'string' && GM_PAIR_CODE_PATTERN.test(b.code) && Number.isInteger(b.spaceId) && (b.spaceId as number) > 0 && typeof b.replace === 'boolean';
}

const bindOps = createLocalOps('yuzu.guest-massage-devices.pending', { accept: bindOpOk });
const bindSummary = (b: BindBody, label: string) => `把终端号 ${formatPairCode(b.code)} 绑到 ${label}${b.replace ? '（换掉原来那台）' : ''}`;

export function GuestMassageDevicesCard() {
  const [view, setView] = useState<GuestMassageDevicesView | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [codeInput, setCodeInput] = useState('');
  const [found, setFound] = useState<GuestMassageDeviceLookup | null>(null);
  const [positions, setPositions] = useState<GuestMassagePositions | null>(null);
  const [typeKey, setTypeKey] = useState('');
  const [picked, setPicked] = useState<TerminalBindRoom | null>(null);
  /** 这个位置已经绑了同种 APK：等确认换成这台 */
  const [askReplace, setAskReplace] = useState(false);
  const pending = bindOps.useOps();

  const load = useCallback(async () => {
    try {
      setView(await api.get<GuestMassageDevicesView>('/api/guest-massage/devices'));
    } catch {
      // 没有看这一块的权限：不显示，不挡包房终端主列表
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const reset = () => {
    setFound(null);
    setPicked(null);
    setAskReplace(false);
    setCodeInput('');
  };

  const lookup = async () => {
    const code = normalizePairCode(codeInput);
    setMsg(null);
    setFound(null);
    setPicked(null);
    setAskReplace(false);
    if (!GM_PAIR_CODE_PATTERN.test(code)) {
      setMsg({ tone: 'error', text: '终端号是 6 位字母和数字：请照电视上显示的输入' });
      return;
    }
    setBusy(true);
    try {
      const [d, p] = await Promise.all([
        api.get<GuestMassageDeviceLookup>(`/api/guest-massage/devices/lookup?code=${encodeURIComponent(code)}`, { cache: 'no-store' }),
        api.get<GuestMassagePositions>('/api/guest-massage/devices/positions', { cache: 'no-store' }),
      ]);
      setFound(d);
      setPositions(p);
      setTypeKey((cur) => (cur && p.types.some((t) => t.key === cur) ? cur : (p.types[0]?.key ?? '')));
    } catch (e) {
      setMsg({ tone: 'error', text: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const send = async (op: Omit<LocalOp, 'createdAt'>, label: string) => {
    setBusy(true);
    setMsg(null);
    try {
      const row = await bindOps.send<GuestMassageDeviceRow>(op);
      setMsg({ tone: 'success', text: `已把「${GM_DEVICE_MODE_LABELS[row.mode]}」绑到 ${row.spaceLabel}：电视几秒内自动进入，不用登录` });
      reset();
      void load();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'GM_DEVICE_TAKEN' && !(op.body as BindBody).replace) {
        setAskReplace(true);
        setMsg({ tone: 'warning', text: errorMessage(e) });
      } else if (isRejected(e)) {
        setMsg({ tone: 'error', text: errorMessage(e) });
      } else {
        setMsg({ tone: 'warning', text: `没收到结果（${errorMessage(e)}）：${label} 可能已经绑上，请在下方「结果待确认」原样重提核对` });
      }
    } finally {
      setBusy(false);
    }
  };

  const bind = (replace: boolean) => {
    if (!found || !picked) return;
    const key = uuid();
    const body: BindBody = { clientKey: key, code: found.code, spaceId: picked.id, replace };
    void send({ key, method: 'POST', url: BIND_URL, body, summary: bindSummary(body, picked.label) }, picked.label);
  };

  const unbind = async (d: GuestMassageDeviceRow) => {
    setBusy(true);
    setMsg(null);
    try {
      setView(await api.post<GuestMassageDevicesView>(`/api/guest-massage/devices/${d.id}/unbind`, {}));
      setMsg({ tone: 'success', text: `已解绑 ${d.spaceLabel} 的「${GM_DEVICE_MODE_LABELS[d.mode]}」：那台电视会重新显示终端号` });
    } catch (e) {
      setMsg({ tone: 'error', text: isRejected(e) ? errorMessage(e) : `没收到结果（${errorMessage(e)}）：解绑可以再点一次` });
    } finally {
      setBusy(false);
    }
  };

  const activeType = positions?.types.find((t) => t.key === typeKey) ?? positions?.types[0] ?? null;
  const boundModes = useMemo(() => {
    const m = new Map<number, GuestMassageMode[]>();
    for (const b of positions?.bound ?? []) m.set(b.spaceId, [...(m.get(b.spaceId) ?? []), b.mode]);
    return m;
  }, [positions]);

  if (!view) return null;

  return (
    <Card className="space-y-4 p-4" data-testid="gm-devices-card">
      <div>
        <SectionTitle>对客按摩电视（包房按摩 / 休息按摩）· 绑定位置</SectionTitle>
        <p className="text-[12.5px] text-ink-3">
          电视上的 APK 不用登录：没绑的会显示 6 位终端号。在这里输入终端号、选房间或床位就绑好了；同一台电视上的两只 APK 各显示一个号，各绑一次。电视的 IP 会变，只作核对参考。
        </p>
      </div>

      {msg && <Notice tone={msg.tone}>{msg.text}</Notice>}

      {pending.length > 0 && (
        <div className="space-y-2 rounded-lg border border-yuzu/40 bg-yuzu/5 p-3" data-testid="gm-devices-pending">
          <div className="text-[13.5px] font-semibold">结果待确认（{pending.length}）</div>
          {pending.map((op) => (
            <div key={op.key} className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
              <span>{op.summary}</span>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => void send(op, '这台电视')}>
                原样重提
              </Button>
            </div>
          ))}
        </div>
      )}

      {view.canManage && (
        <div className="space-y-3 rounded-lg border border-line bg-paper/60 p-3.5">
          <div className="grid grid-cols-1 gap-3 md:grid-cols-[260px_auto] md:items-end">
            <Field label="电视上显示的终端号" htmlFor="gm-device-code">
              <Input
                id="gm-device-code"
                value={codeInput}
                maxLength={9}
                autoComplete="off"
                spellCheck={false}
                className="font-mono tracking-[0.2em] uppercase"
                placeholder="如 K7Q 3MF"
                onChange={(e) => setCodeInput(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void lookup();
                }}
                data-testid="gm-device-code"
              />
            </Field>
            <Button
              variant="primary"
              loading={busy && !found}
              disabled={!codeInput.trim()}
              icon={<Search className="size-4" aria-hidden />}
              onClick={() => void lookup()}
              data-testid="gm-device-lookup"
            >
              查找这台电视
            </Button>
          </div>

          {found && positions && (
            <div className="space-y-3" data-testid="gm-device-found">
              <div className="flex flex-wrap items-center gap-2 text-[13.5px]">
                <MonitorSmartphone className="size-4 text-ink-2" aria-hidden />
                <span className="font-semibold">「{GM_DEVICE_MODE_LABELS[found.mode]}」</span>
                <span className="text-ink-3">
                  终端号 {formatPairCode(found.code)} · {formatDateTime(found.createdAt)} 领的号 · 来源地址 {found.firstIp || '未知'}
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {positions.types.map((t) => (
                  <Button
                    key={t.key}
                    size="sm"
                    variant={t.key === activeType?.key ? 'primary' : 'ghost'}
                    aria-pressed={t.key === activeType?.key}
                    data-testid={`gm-device-type-${t.key}`}
                    onClick={() => {
                      setTypeKey(t.key);
                      setPicked(null);
                      setAskReplace(false);
                    }}
                  >
                    {t.label}（{t.rooms.length}）
                  </Button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2 sm:grid-cols-5 lg:grid-cols-8">
                {(activeType?.rooms ?? []).map((r) => {
                  const modes = boundModes.get(r.id) ?? [];
                  const same = modes.includes(found.mode);
                  const selected = picked?.id === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => {
                        setPicked(r);
                        setAskReplace(false);
                      }}
                      aria-pressed={selected}
                      data-testid={`gm-device-room-${r.code}`}
                      className={`tap relative rounded-lg border px-3 py-2 text-left transition ${selected ? 'border-pine bg-pine/10' : 'border-line bg-paper hover:border-ink-3'}`}
                    >
                      <span className="block text-[15px] font-semibold">{r.code}</span>
                      <span className="block truncate text-[12px] text-ink-3">{r.displayName || r.businessType}</span>
                      {modes.length > 0 && <span className={`mt-1 block text-[12px] ${same ? 'text-clay' : 'text-ink-3'}`}>已绑{modes.map((m) => GM_DEVICE_MODE_LABELS[m]).join('、')}</span>}
                    </button>
                  );
                })}
              </div>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <span className="mr-auto text-[13px] text-ink-3">{picked ? `绑到 ${picked.label}` : '请选这台电视所在的房间或床位'}</span>
                <Button variant="ghost" disabled={busy} onClick={reset}>
                  取消
                </Button>
                {askReplace ? (
                  <Button variant="danger" loading={busy} disabled={!picked} icon={<Link2 className="size-4" aria-hidden />} onClick={() => bind(true)} data-testid="gm-device-replace">
                    换成这台（原来那台解绑）
                  </Button>
                ) : (
                  <Button variant="primary" loading={busy} disabled={!picked} icon={<Link2 className="size-4" aria-hidden />} onClick={() => bind(false)} data-testid="gm-device-bind">
                    确认绑定
                  </Button>
                )}
              </div>
            </div>
          )}
        </div>
      )}

      {view.devices.length === 0 ? (
        <p className="text-[13px] text-ink-3">还没有绑好的对客按摩电视。</p>
      ) : (
        <DataTable
          variant="plain"
          testId="gm-devices"
          caption="对客按摩电视"
          rows={view.devices}
          rowKey={(d) => d.id}
          rowTestId={(d) => `gm-device-${d.id}`}
          tableClassName="w-full min-w-[640px]"
          columns={[
            { key: 'space', header: '位置', cell: (d) => <span className="font-semibold">{d.spaceLabel}</span> },
            { key: 'app', header: 'APK', cell: (d) => GM_DEVICE_MODE_LABELS[d.mode] },
            {
              key: 'online',
              header: '在线',
              cell: (d) => (
                <>
                  <Badge tone={d.online ? 'pine' : 'clay'}>{d.online ? '在线' : '离线'}</Badge>
                  <span className="mt-0.5 block text-[12px] text-ink-3">
                    {d.lastSeenAt ? relativeTime(d.lastSeenAt) : '还没打开过'}
                    {d.lastIp ? ` · ${d.lastIp}` : ''}
                  </span>
                </>
              ),
            },
            {
              key: 'bound',
              header: '绑定',
              cell: (d) => (
                <span className="text-[12.5px] text-ink-3">
                  {formatDateTime(d.boundAt)} {d.boundByName}
                </span>
              ),
            },
            {
              key: 'actions',
              header: '操作',
              align: 'right',
              cell: (d) =>
                view.canManage ? (
                  <Button size="sm" variant="ghost" disabled={busy} icon={<Unlink2 className="size-3.5" aria-hidden />} onClick={() => void unbind(d)} data-testid={`gm-device-unbind-${d.id}`}>
                    解绑
                  </Button>
                ) : null,
            },
          ]}
        />
      )}
    </Card>
  );
}
