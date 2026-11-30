// 柚子饭堂 · 门口终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：登记饭堂门口的扫码终端，给配对码；
// 终端（商米收银机）的浏览器打开门店系统的 /canteen-terminal，输入配对码就换到一把只能核餐的设备钥匙。
// 终端换了、浏览器数据清了：「重新配对」（旧钥匙立即作废）；不用了：「停用」（扫过的记录保留）。

import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { TERMINAL_PAIR_MINUTES, TERMINAL_PATH, type CanteenTerminalPairCode, type CanteenTerminalRow } from '@shared/canteen-terminal';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { formatDateTime, relativeTime, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Card, Field, Input, Notice, SectionTitle, Skeleton } from '../../components/ui';

const KEY = ['canteen', 'terminals'];

export function TerminalsTab() {
  const qc = useQueryClient();
  const toast = useToast();
  const q = useQuery({ queryKey: KEY, queryFn: () => api.get<CanteenTerminalRow[]>('/api/erp/canteen/terminals') });
  const [creating, setCreating] = useState(false);
  const [code, setCode] = useState<CanteenTerminalPairCode | null>(null);
  const [busy, setBusy] = useState<number | null>(null);
  const refresh = () => void qc.invalidateQueries({ queryKey: KEY });
  const act = async (t: CanteenTerminalRow, what: 'repair' | 'revoke') => {
    const ask = what === 'repair' ? `给「${t.name}」重新配对？这台终端现在的钥匙会立即作废，要在终端上输入新的配对码。` : `停用「${t.name}」？停用以后这台终端不能再核餐，扫过的记录保留。`;
    if (!window.confirm(ask)) return;
    setBusy(t.id);
    try {
      if (what === 'repair') setCode(await api.post<CanteenTerminalPairCode>(`/api/erp/canteen/terminals/${t.id}/repair`));
      else {
        await api.post(`/api/erp/canteen/terminals/${t.id}/revoke`);
        toast({ tone: 'success', title: `已停用「${t.name}」` });
      }
      refresh();
    } catch (e) {
      toast({ tone: 'error', title: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="space-y-4" data-testid="canteen-terminals">
      <SectionTitle
        aside={
          <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setCreating(true)} data-testid="terminal-add">
            登记一台终端
          </Button>
        }
      >
        门口终端
      </SectionTitle>
      <p className="text-[13px] text-ink-2">
        饭堂门口的扫码终端（商米收银机）：浏览器打开 <b className="break-all">{`${window.location.origin}${TERMINAL_PATH}`}</b>，输入这里给的配对码，就只能扫员工的饭卡码核餐。
      </p>
      {q.isPending ? (
        <Skeleton className="h-32" />
      ) : q.error ? (
        <Notice tone="error" title={errorMessage(q.error)} />
      ) : !q.data.length ? (
        <Card className="p-6 text-center text-[14px] text-ink-3">还没有登记终端</Card>
      ) : (
        <div className="space-y-2">
          {q.data.map((t) => (
            <Card key={t.id} className="flex flex-wrap items-center gap-3 p-4" data-testid={`terminal-${t.id}`}>
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-2 text-[15px] font-semibold">
                  {t.name}
                  {t.revokedAt ? <Badge tone="neutral">已停用</Badge> : t.paired ? <Badge tone="pine">已配对</Badge> : <Badge tone="yuzu">等配对</Badge>}
                </p>
                <p className="text-[12.5px] text-ink-3">
                  {t.revokedAt
                    ? `停用于 ${formatDateTime(t.revokedAt)}`
                    : t.paired
                      ? `最近在线 ${t.lastSeenAt ? relativeTime(t.lastSeenAt) : '—'} · 今天扫了 ${t.todayCount} 人次`
                      : t.pairExpiresAt
                        ? `配对码 ${formatDateTime(t.pairExpiresAt)} 前有效`
                        : '配对码已过期：点「重新配对」再给一个'}
                  {` · ${t.createdByName} 登记于 ${formatDateTime(t.createdAt)}`}
                </p>
              </div>
              {!t.revokedAt && (
                <>
                  <Button size="sm" variant="secondary" loading={busy === t.id} onClick={() => void act(t, 'repair')} data-testid={`terminal-repair-${t.id}`}>
                    重新配对
                  </Button>
                  <Button size="sm" variant="ghost" disabled={busy === t.id} onClick={() => void act(t, 'revoke')} data-testid={`terminal-revoke-${t.id}`}>
                    停用
                  </Button>
                </>
              )}
            </Card>
          ))}
        </div>
      )}
      {creating && (
        <CreateDialog
          onClose={() => setCreating(false)}
          onCreated={(r) => {
            setCreating(false);
            setCode(r);
            refresh();
          }}
        />
      )}
      {code && <PairCodeDialog code={code} onClose={() => setCode(null)} />}
    </div>
  );
}

/**
 * 登记一台终端（Codex 审查 #94）：发之前把操作编号与名字存在这台电脑上（存不了就不发）；结果没收到的锁住名字、只能「原样重提」，
 * 关掉、刷新以后再打开照样接着核对（服务端按编号认得是同一台，换一个配对码），不会多登记一台。
 */
const CREATE_PENDING = 'yuzu_canteen_terminal_create';
interface PendingCreate {
  clientKey: string;
  name: string;
}
function readCreate(): PendingCreate | null {
  try {
    const v = JSON.parse(window.localStorage.getItem(CREATE_PENDING) ?? 'null') as PendingCreate | null;
    return v && typeof v.clientKey === 'string' && typeof v.name === 'string' ? v : null;
  } catch {
    return null;
  }
}
function saveCreate(v: PendingCreate): boolean {
  try {
    window.localStorage.setItem(CREATE_PENDING, JSON.stringify(v));
    return readCreate()?.clientKey === v.clientKey;
  } catch {
    return false;
  }
}
function clearCreate() {
  try {
    window.localStorage.removeItem(CREATE_PENDING);
  } catch {
    /* 清不掉的下次照样能原样重提 */
  }
}

function CreateDialog({ onClose, onCreated }: { onClose: () => void; onCreated: (r: CanteenTerminalPairCode) => void }) {
  const [restored] = useState(readCreate);
  const [name, setName] = useState(restored?.name ?? '饭堂门口');
  const [clientKey] = useState(() => restored?.clientKey ?? uuid());
  const [uncertain, setUncertain] = useState(restored !== null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async () => {
    const request = { clientKey, name: name.trim() };
    if (!uncertain && !saveCreate(request)) {
      setError('这台电脑存不了数据，没有发出去：请检查浏览器设置后再登记');
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api.post<CanteenTerminalPairCode>('/api/erp/canteen/terminals', request);
      clearCreate();
      onCreated(r);
    } catch (e) {
      if (e instanceof UncertainError) {
        setUncertain(true);
        setError('没收到结果：点「原样重提」核对，不会多登记一台');
      } else if (uncertain && !(e instanceof ApiError && e.code === 'TERMINAL_ALREADY_CREATED')) {
        // 之前那次可能已经登记上（Codex 审查 #94 第五轮）：被拒绝（模块关着、没权限……）不能说明第一次没成，留着、锁着，接着原样重提
        setError(`暂时核对不了（${errorMessage(e)}）：处理好以后再点「原样重提」，不会多登记一台`);
      } else {
        clearCreate();
        setUncertain(false);
        setError(e instanceof ApiError && e.code === 'TERMINAL_ALREADY_CREATED' ? '这台终端上次已经登记好了（已配对或停用）：关掉看列表，需要的话点「重新配对」' : errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open
      onClose={busy ? () => {} : onClose}
      title="登记一台门口终端"
      description="登记好以后给一个配对码，在终端上输入就配上了"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => void submit()} data-testid="terminal-create-submit">
            {uncertain ? '原样重提' : '登记'}
          </Button>
        </>
      }
    >
      {uncertain && !error && <Notice tone="warning" title={`上次登记「${name}」没收到结果：点「原样重提」核对，不会多登记一台`} className="mb-3" />}
      <Field label="名字" hint="核餐记录上写「终端：名字」">
        <Input value={name} maxLength={30} disabled={uncertain} onChange={(e) => setName(e.target.value)} data-testid="terminal-create-name" />
      </Field>
      {error && <Notice tone={uncertain ? 'warning' : 'error'} title={error} className="mt-3" />}
    </Dialog>
  );
}

function PairCodeDialog({ code, onClose }: { code: CanteenTerminalPairCode; onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      title={`「${code.terminal.name}」的配对码`}
      description={`${TERMINAL_PAIR_MINUTES} 分钟内有效、只能用一次；关掉以后就看不到了，没来得及配对就点「重新配对」再给一个`}
      footer={
        <Button variant="primary" onClick={onClose}>
          好了
        </Button>
      }
    >
      <div className="space-y-3 text-center">
        <p className="num text-[44px] font-black tracking-[0.25em]" data-testid="terminal-pair-code-shown">
          {code.pairCode.replace(/(.{4})/, '$1 ')}
        </p>
        <p className="text-[13px] text-ink-2">
          在终端的浏览器打开 <b className="break-all">{`${window.location.origin}${TERMINAL_PATH}`}</b>，输入上面的配对码
        </p>
        <p className="text-[12.5px] text-ink-3">{formatDateTime(code.expiresAt)} 前有效</p>
      </div>
    </Dialog>
  );
}
