import { useState, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import { TITLES, STAGES, type Desk, type DeskAction, type PowerRun, type StaffTicket } from '@shared/netcafe-services';
import { useCan, useSession } from '../../lib/session';
import { Button, Card, Notice } from '../../components/ui';
import { LoadFailed } from '../../components/LoadFailed';
import { api, errorMessage } from '../../lib/api';
import { createLocalOps, type LocalOp } from '../../lib/localOps';
import { formatDateTime, uuid } from '../../lib/utils';
import { useLivePoll } from '../../lib/livePoll';

const path = '/api/netcafe/desk';
const number = (id: unknown) => typeof id === 'number' && Number.isSafeInteger(id) && id > 0;
type Change = DeskAction | PowerRun;
function valid(op: Pick<LocalOp, 'key' | 'method' | 'url' | 'body'>) {
  if (op.method !== 'POST' || !op.body || typeof op.body !== 'object' || !/^([a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12})$/i.test(op.key)) return false;
  const b = op.body as Change;
  if (b.clientKey !== op.key) return false;
  if ('action' in b) return op.url === path + '/handle' && Object.keys(b).length === 4 && number(b.id) && number(b.version) && ['accept', 'finish', 'cancel'].includes(b.action);
  return (
    op.url === path + '/power' &&
    Object.keys(b).length === 3 &&
    ['wake', 'shutdown'].includes(b.direction) &&
    Array.isArray(b.machines) &&
    b.machines.length > 0 &&
    b.machines.length <= 200 &&
    b.machines.every((m) => m && number(m.id) && number(m.version) && Object.keys(m).length === 2)
  );
}
const describe = (b: Change) =>
  'action' in b ? { accept: '接单', finish: '完成', cancel: '取消' }[b.action] + ' · 申请 ' + b.id : (b.direction === 'wake' ? '唤醒' : '闭店关机') + '模拟 · ' + b.machines.length + ' 台';
export function NetcafeDeskPage() {
  const s = useSession(),
    can = useCan();
  if (!s.netcafeDesk || !can('room.operate'))
    return (
      <main className="p-8">
        <Notice tone="warning">此门店或岗位未开放网吧值班看板。</Notice>
        <Link to="/">返回</Link>
      </main>
    );
  const slot = ['netcafe-desk', s.store.id, s.instance, s.staff.id].join('.');
  return <Duty key={slot} slot={slot} />;
}
function Duty({ slot }: { slot: string }) {
  const can = useCan(),
    { staff } = useSession();
  const [view, setView] = useState<'tasks' | 'power'>('tasks');
  const [busy, work] = useState(false),
    [message, say] = useState('');
  const saving = useRef(false);
  const ops = useMemo(() => createLocalOps(slot, { accept: valid }), [slot]);
  const pending = ops.useOps().find((o) => o.staffId === staff.id);
  const board = useQuery({ queryKey: ['netcafe-desk', slot], queryFn: () => api.get<Desk>(path) });
  useLivePoll(
    async () => {
      await board.refetch({ cancelRefetch: false });
    },
    [slot],
    { intervalMs: 5000, delayMs: 5000 },
  );
  const data = board.data;
  async function send(body: Change) {
    if (saving.current) return;
    saving.current = true;
    work(true);
    say('');
    try {
      const res = await ops.send<{ eligible?: number; skipped?: number }>({
        key: body.clientKey,
        staffId: staff.id,
        method: 'POST',
        url: path + ('action' in body ? '/handle' : '/power'),
        body,
        summary: describe(body),
      });
      say('action' in body ? '已处理申请 ' + body.id : '已模拟 ' + res.eligible + ' 台，跳过 ' + res.skipped + ' 台。未向真实电脑发指令。');
    } catch (e) {
      say(errorMessage(e));
    } finally {
      await board.refetch();
      saving.current = false;
      work(false);
    }
  }
  const tasks = data?.tickets.filter((t) => t.status === 'waiting' || t.status === 'accepted') ?? [];
  const recent = data?.tickets.filter((t) => t.status === 'done' || t.status === 'cancelled') ?? [];
  const powerAllowed = data?.features.includes('power') && can('settings.manage');
  return (
    <main className="min-h-dvh bg-paper px-4 py-6 text-ink lg:px-10">
      <div className="mx-auto max-w-6xl space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Link className="tap relative font-bold text-pine" to="/crm/leisure">
            返回休闲娱乐
          </Link>
          <span className="text-sm text-ink-2">隔离联测 · {data && formatDateTime(data.serverTime)}</span>
          <Button loading={board.isFetching} onClick={() => void board.refetch()}>
            刷新
          </Button>
        </div>
        <h1 className="text-2xl font-bold">网吧值班看板</h1>
        <nav className="flex flex-wrap gap-3">
          <Button variant={view === 'tasks' ? 'primary' : 'secondary'} onClick={() => setView('tasks')}>
            机位请求 · {tasks.length}
          </Button>
          {powerAllowed && (
            <Button variant={view === 'power' ? 'primary' : 'secondary'} onClick={() => setView('power')}>
              开关机演练
            </Button>
          )}
        </nav>
        {board.isPending && <p>正在读取机位…</p>}
        {board.error && (
          <LoadFailed title="机位申请读取失败" retrying={board.isFetching} onRetry={() => void board.refetch()}>
            {errorMessage(board.error)}
          </LoadFailed>
        )}
        {message && (
          <p role="status" className="rounded-xl bg-card px-4 py-3 font-semibold">
            {message}
          </p>
        )}
        {pending && (
          <Notice
            tone="warning"
            action={
              <Button disabled={busy} onClick={() => void send(pending.body as Change)}>
                原样重试
              </Button>
            }
          >
            {describe(pending.body as Change)} 的结果待核对。
          </Notice>
        )}
        {data && (
          <fieldset className="min-w-0 space-y-4" disabled={busy || !!pending || !!board.error}>
            {view === 'tasks' ? (
              <>
                <p className="text-sm text-ink-2">每 5 秒刷新。超过 {data.remindMinutes} 分钟只提醒。点餐请求由员工到机位确认，不自动挂账。</p>
                {!tasks.length && (
                  <Card>
                    <p className="p-5">目前没有待处理的请求。</p>
                  </Card>
                )}
                <div className="grid gap-4 lg:grid-cols-2">
                  {tasks.map((ticket) => (
                    <Task key={ticket.id} ticket={ticket} data={data} send={send} />
                  ))}
                </div>
                <h2 className="pt-3 text-lg font-semibold">近一小时已处理</h2>
                {recent.map((t) => (
                  <div key={t.id} className="flex flex-wrap gap-4 border-b border-line py-2">
                    <b>{t.code}</b>
                    <span>
                      {t.details.category ?? TITLES[t.kind]} {t.details.destination}
                    </span>
                    <span>{STAGES[t.status]}</span>
                    <span className="text-ink-2">{formatDateTime(t.createdAt)}</span>
                  </div>
                ))}
              </>
            ) : (
              powerAllowed && <Power data={data} send={send} />
            )}
          </fieldset>
        )}
      </div>
    </main>
  );
}
type Send = (body: Change) => Promise<void>;
function Task({ ticket: t, data, send }: { ticket: StaffTicket; data: Desk; send: Send }) {
  const elapsed = Math.max(0, Math.floor((Date.parse(data.serverTime) - Date.parse(t.createdAt)) / 60000));
  const transfer = t.kind === 'transfer',
    queued = t.status === 'waiting';
  const label = queued ? (transfer ? '通知原机锁屏' : '接单') : transfer ? '确认交接并放行' : t.kind === 'food' ? '已到机位确认' : '完成服务';
  const act = (action: DeskAction['action']) => void send({ action, version: t.version, id: t.id, clientKey: uuid() });
  return (
    <Card>
      <div className="space-y-3 p-4">
        <div className="flex flex-wrap items-center gap-3">
          <b className="text-xl">
            {t.code} {t.details.destination && '→ ' + t.details.destination}
          </b>
          <b>{t.details.category ?? TITLES[t.kind]}</b>
          <span className="text-sm text-ink-2">{t.mine ? '我已接单' : STAGES[t.status]}</span>
        </div>
        <p>
          申请 {t.id} · {elapsed} 分钟前 {elapsed >= data.remindMinutes && <b className="text-danger">　超时提醒</b>}
        </p>
        {t.stale ? (
          <Notice tone="warning">使用已结束或绑定有变，请核对后取消。</Notice>
        ) : (
          <>
            {t.tag && <p>手牌 {t.tag}</p>}
            {transfer && (
              <p>
                原开台时间不变。交接期间保留两台，仍按 {t.code} 原单结算。{queued ? '先确认客人已保存进度并退出账号。' : t.locked ? '原机已锁屏，请核对目标机。' : '等待原机锁屏回执，请勿放行。'}
              </p>
            )}
            {t.kind === 'food' && <p>请到机位确认餐品。确认后另走餐饮点单。</p>}
          </>
        )}
        <div className="flex flex-wrap gap-2">
          {!t.stale && (queued || t.mine) && (
            <Button
              disabled={transfer && !queued && !t.locked}
              onClick={() => {
                if (!transfer || window.confirm(t.code + ' → ' + t.details.destination + '，' + label + '？')) act(queued ? 'accept' : 'finish');
              }}
            >
              {label}
            </Button>
          )}
          <Button
            variant="secondary"
            onClick={() => {
              if (window.confirm('取消 ' + t.code + ' 的这条申请？不会结束计时或撤销餐饮单。')) act('cancel');
            }}
          >
            取消申请
          </Button>
        </div>
      </div>
    </Card>
  );
}
function Power({ data, send }: { data: Desk; send: Send }) {
  const [mode, choose] = useState<PowerRun['direction']>('shutdown');
  const rows = data.power.filter((m) => m.direction === mode);
  const ready = rows.filter((m) => m.eligible).slice(0, 200);
  const action = mode === 'wake' ? '唤醒' : '闭店关机';
  return (
    <>
      <Notice tone="warning">仅模拟，不向真机发送命令。开台自动核对唤醒条件，闭店只选择在线且已锁屏的空闲机。确认时再次核对。</Notice>
      <div className="flex flex-wrap gap-2">
        <Button variant={mode === 'shutdown' ? 'primary' : 'secondary'} onClick={() => choose('shutdown')}>
          闭店关机
        </Button>
        <Button variant={mode === 'wake' ? 'primary' : 'secondary'} onClick={() => choose('wake')}>
          开台唤醒
        </Button>
      </div>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {rows.map((row) => (
          <Card key={row.id}>
            <div className="space-y-2 p-4">
              <b>{row.code}</b>
              <p>{row.reason || '可模拟' + action}</p>
            </div>
          </Card>
        ))}
      </div>
      <Button
        disabled={!ready.length}
        onClick={() => {
          if (window.confirm('确认模拟' + action + '？共 ' + ready.length + ' 台，' + ready.map((r) => r.code).join('、')))
            void send({ clientKey: uuid(), direction: mode, machines: ready.map(({ id, version }) => ({ id, version })) });
        }}
      >
        确认模拟{action} · {ready.length} 台
      </Button>
      <h2 className="font-semibold">最近 30 条电源演练记录</h2>
      {data.history.map((r) => (
        <p key={r.id}>
          {formatDateTime(r.createdAt)}　{r.code}　{r.direction === 'wake' ? '唤醒' : '关机'}　{r.eligible ? '已模拟' : '跳过 · ' + r.reason}
        </p>
      ))}
    </>
  );
}
