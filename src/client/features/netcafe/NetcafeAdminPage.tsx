import { useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router';
import type { GameEdit, GameEntry, MachineRow, NetcafeView } from '@shared/netcafe-games';
import { TITLES } from '@shared/netcafe-services';
import { DemoPair } from './DemoPair';
import { NETCAFE_INDICATORS, netcafeIndicator } from '@shared/netcafe-monitor';
import { Button, Card, Field, Input, Notice, Select, Textarea } from '../../components/ui';
import { EmptyState } from '../../components/EmptyState';
import { LoadFailed } from '../../components/LoadFailed';
import { createLocalOps } from '../../lib/localOps';
import { actionSummary, restoreAction, type Action } from './netcafeOps';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useCan, useSession } from '../../lib/session';
import { formatDateTime, uuid } from '../../lib/utils';

type Save = (action: Action) => Promise<boolean>;

export function NetcafeAdminPage() {
  const session = useSession();
  const can = useCan();
  if (!can('settings.manage') || !session.netcafeEnabled)
    return (
      <div className="p-8">
        <Notice tone="warning">此门店或岗位未开放机位管理。</Notice>
        <Link to="/">回到工作台</Link>
      </div>
    );
  const slot = ['netcafe', session.instance, session.store.id, session.staff.id].join('.');
  return <Management key={slot} slot={slot} />;
}

function Management({ slot }: { slot: string }) {
  const [games, showGames] = useState(false);
  const [message, say] = useState('');
  const [saved, setSaved] = useState({ key: '', active: true });
  const tab = (isGames: boolean) => {
    if (games === isGames) return;
    say('');
    showGames(isGames);
  };
  const { staff } = useSession();
  const ops = useMemo(() => createLocalOps(slot, { accept: (op) => !!restoreAction(op) }), [slot]);
  const waiting = ops
    .useOps()
    .filter((op) => op.staffId === staff.id)
    .map(restoreAction)
    .find((op) => op !== null);
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const view = useQuery({ queryKey: ['netcafe', slot], queryFn: () => api.get<NetcafeView>('/api/admin/netcafe') });
  useLivePoll(
    async () => {
      await view.refetch({ cancelRefetch: false });
    },
    [slot],
    { intervalMs: 15_000, delayMs: 15_000 },
  );
  const save: Save = async (action) => {
    if (saving.current) return false;
    saving.current = true;
    setBusy(true);
    say('');
    try {
      const url = action.path === 'bind' ? '/api/admin/netcafe/bind' : '/api/admin/netcafe/games';
      await ops.send({ key: action.body.clientKey, staffId: staff.id, url, method: 'POST', body: action.body, summary: actionSummary(action) });
      await view.refetch();
      if (action.path === 'games') {
        // 重试由表单外的提示发起。收到回执也要关闭旧表单，避免再用新编号添加同一款游戏。
        setSaved({ key: action.body.clientKey, active: action.body.active });
        showGames(true);
      }
      say('已保存');
      return true;
    } catch (error) {
      say(errorMessage(error));
      await view.refetch();
      return false;
    } finally {
      saving.current = false;
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto min-h-dvh max-w-6xl space-y-5 bg-paper px-5 py-8 text-ink">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Link className="tap relative font-semibold text-pine" to="/crm/leisure">
          返回休闲娱乐
        </Link>
        <span className="text-sm text-ink-2">网吧管理 · 隔离联测</span>
        <Button loading={view.isFetching} onClick={() => void view.refetch()}>
          刷新
        </Button>
      </div>
      <nav aria-label="网吧管理" className="flex gap-3">
        <Button variant={games ? 'secondary' : 'primary'} aria-pressed={!games} onClick={() => tab(false)}>
          机位电脑
        </Button>
        <Button variant={games ? 'primary' : 'secondary'} aria-pressed={games} onClick={() => tab(true)}>
          游戏库
        </Button>
      </nav>
      {view.error && (
        <LoadFailed title="机位资料加载失败" retrying={view.isFetching} onRetry={() => void view.refetch()}>
          {errorMessage(view.error)}
        </LoadFailed>
      )}
      {message && (
        <div role="status">
          <Notice tone={message === '已保存' ? 'success' : 'warning'}>{message}</Notice>
        </div>
      )}
      {waiting && !busy && (
        <Notice tone="warning" action={<Button onClick={() => void save(waiting)}>按原请求重试</Button>}>
          上一次{actionSummary(waiting)}的结果待核对。重复提交同一请求不会再次写入。
        </Notice>
      )}
      {view.isPending && <p>正在读取本店资料…</p>}
      {view.data && (
        <fieldset disabled={busy || !!waiting || !!view.error} className="min-w-0 space-y-4">
          <div className="space-y-1 text-sm" role="status">
            <p className="font-semibold">网吧联测已开启 · {view.data.pairing === 'ready' ? '场地已配对' : view.data.pairing === 'restore' ? '需恢复原场地配置' : '等待场地配对'}</p>
            <p>
              已开启项目 · {view.data.features.map((f) => (f === 'power' ? '开关机演练' : TITLES[f])).join('、') || '基础机位'} · {view.data.endEnabled ? '允许客机下机' : '前台办理下机'}
            </p>
          </div>
          {view.data.pairing === 'waiting' && <DemoPair refresh={() => view.refetch()} />}
          {games ? <Games key={saved.key} view={view.data} save={save} initialActive={saved.active} onEdit={() => say('')} /> : <Machines view={view.data} save={save} />}
        </fieldset>
      )}
    </main>
  );
}

function Machines({ view, save }: { view: NetcafeView; save: Save }) {
  return (
    <>
      <h1 className="text-xl font-bold">机位电脑 · {view.machines.length} 台</h1>
      <p className="text-sm text-ink-2">请按电脑名与网卡地址逐台核对后绑定。正在计时的台位不能改绑。{!view.endEnabled ? '下机经办账号未配置或不可用，结束计时请由员工操作。' : ''}</p>
      {!view.spaces.length && <Notice tone="warning">还没有可绑定的台位。请在价格表确认娱乐价格，再在休闲娱乐设置中创建网吧台位。</Notice>}
      {!view.machines.length && <EmptyState title="还没有电脑报到" description="请先核对隔离联测实例与外壳配置。" />}
      {view.machines.map((machine) => (
        <Machine key={machine.id + '-' + machine.bindingVersion} machine={machine} view={view} save={save} />
      ))}
    </>
  );
}

function Machine({ machine: m, view, save }: { machine: MachineRow; view: NetcafeView; save: Save }) {
  const bound = view.spaces.find((s) => s.id === m.spaceId);
  const free = view.spaces.filter((s) => !s.occupied && !view.machines.some((row) => row.spaceId === s.id));
  const proposed = free.find((s) => s.code.toUpperCase() === m.hostname);
  const [pick, choose] = useState(proposed?.id ?? 0);
  const target = free.find((s) => s.id === pick);
  const [confirm, setConfirm] = useState(false);
  const state = NETCAFE_INDICATORS[netcafeIndicator(m, !!bound?.occupied, Date.parse(view.serverTime))];
  const label = m.spaceId ? '解绑' : '绑定';
  const disabled = m.spaceId ? !!bound?.occupied : !target;
  const submit = () => save({ path: 'bind', body: { id: m.id, bindingVersion: m.bindingVersion, spaceId: m.spaceId ? null : pick, clientKey: uuid() } });
  return (
    <Card className="flex flex-wrap items-center justify-between gap-4 p-5">
      <div>
        <h2 className="text-lg font-bold">
          {m.hostname} <span className={state.warning ? 'text-clay' : 'text-pine'}>{state.text}</span>
        </h2>
        <p className="text-sm text-ink-2">
          {m.mac.match(/../g)?.join(':')} · {m.lastIp} · 外壳 {m.shellVersion}
        </p>
        <p className="text-sm text-ink-2">上次报到 {m.lastSeenAt ? formatDateTime(m.lastSeenAt) : '未知'}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {m.spaceId ? (
          <b>
            {bound?.code ?? '原台位已停用'}
            {bound?.occupied ? ' · 计时中' : ''}
          </b>
        ) : (
          <Select aria-label={m.hostname + ' 绑定台位'} fullWidth={false} value={target?.id ?? 0} disabled={confirm} onChange={(e) => choose(Number(e.target.value))}>
            <option value={0}>请选择空闲台位</option>
            {free.map((s) => (
              <option value={s.id} key={s.id}>
                {s.businessType} · {s.code}
              </option>
            ))}
          </Select>
        )}
        {confirm ? (
          <>
            <Button onClick={() => setConfirm(false)}>取消</Button>
            <Button disabled={disabled} variant="primary" onClick={() => void submit()}>
              确认{label} {bound?.code ?? target?.code}
            </Button>
          </>
        ) : (
          <Button disabled={disabled} onClick={() => setConfirm(true)}>
            {label}
          </Button>
        )}
      </div>
    </Card>
  );
}

async function thumbnail(file: File) {
  if (!['image/jpeg', 'image/webp', 'image/png'].includes(file.type) || file.size > 8 * 1024 * 1024) throw new Error('请选择 8 MB 以内的 JPEG、PNG 或 WebP 图片');
  const source = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 480;
    canvas.height = 360;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法读取封面');
    const scale = Math.max(canvas.width / source.width, canvas.height / source.height);
    const w = source.width * scale,
      h = source.height * scale;
    ctx.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h);
    for (const quality of [0.86, 0.7, 0.5, 0.35]) {
      const image = canvas.toDataURL('image/jpeg', quality);
      if (image.length <= 131072) return image;
    }
    throw new Error('封面过大，请换一张较小的图片');
  } finally {
    source.close();
  }
}
const blank: GameEdit = { version: 0, name: '', category: '网游', cover: '', executable: '', launchArgs: [], sortOrder: 0, active: false, recommended: false };

function Games({ view, save, initialActive, onEdit }: { view: NetcafeView; save: Save; initialActive: boolean; onEdit: () => void }) {
  const [draft, edit] = useState<GameEdit | null>(null);
  const [active, filterActive] = useState(initialActive);
  const shown = view.games.filter((g) => g.active === active);
  const [day, pickDay] = useState('');
  const { instance, store, staff } = useSession();
  const daily = useQuery({
    queryKey: ['netcafe-daily', instance, store.id, staff.id, day],
    enabled: !!day,
    queryFn: () => api.get<{ gameId: number; launches: number }[]>('/api/admin/netcafe/daily?date=' + encodeURIComponent(day)),
  });
  const counts = new Map(daily.data?.map((row) => [row.gameId, row.launches]));
  const open = (g: GameEntry | null) => {
    onEdit();
    if (!g) return edit(blank);
    const { id, version, name, category, cover, executable, launchArgs, sortOrder, active, recommended } = g;
    edit({ id, version, name, category, cover, executable, launchArgs, sortOrder, active, recommended });
  };
  return (
    <>
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-bold">游戏库 · {shown.length} 款</h1>
        {!draft && (
          <Button variant="primary" onClick={() => open(null)}>
            新增游戏
          </Button>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Select aria-label="游戏状态" value={active ? 'on' : 'off'} fullWidth={false} onChange={(e) => filterActive(e.target.value === 'on')}>
          <option value="on">已上架</option>
          <option value="off">已停用</option>
        </Select>
        <label htmlFor="nc-day">按门店自然日看启动次数</label>
        <Input id="nc-day" type="date" value={day} fullWidth={false} onChange={(e) => pickDay(e.target.value)} />
        {day && <Button onClick={() => pickDay('')}>回到今天</Button>}
      </div>
      {day && daily.error && <Notice tone="warning">{errorMessage(daily.error)}</Notice>}
      {draft && <EditGame initial={draft} cancel={() => edit(null)} save={save} />}
      {!shown.length && !draft && (
        <EmptyState
          title={active ? '目前没有上架的游戏' : '目前没有停用的游戏'}
          description={active ? '只有已上架且本机已安装的游戏才出现在菜单。新录入的游戏默认停用，可切换状态查看。' : undefined}
        />
      )}
      {shown.map((g) => {
        const bound = view.machines.filter((m) => m.spaceId);
        const missing = bound.filter((m) => m.installedGames && !m.installedGames.includes(g.id)).map((m) => m.hostname);
        const unknown = bound.filter((m) => !m.installedGames).length;
        return (
          <Card key={g.id} className="flex flex-wrap items-center gap-4 p-5">
            {g.cover && <img src={g.cover} alt="" className="w-24 rounded-md" />}
            <div className="min-w-0 flex-1 space-y-1 break-words">
              <h2 className="font-bold">
                {g.name} · {g.active ? '已上架' : '已停用'}
                {g.recommended ? ' · 推荐' : ''}
              </h2>
              <p className="text-sm text-ink-2">
                {g.category} · {g.executable} · 排序 {g.sortOrder}
              </p>
              {g.active && (
                <p className="text-sm">
                  最近核对未安装 {missing.join('、') || '暂无记录'} · 待报到 {unknown} 台
                </p>
              )}
            </div>
            <b>
              {day || '今日'} {day ? (daily.data ? (counts.get(g.id) ?? 0) : '—') : g.launches} 次
            </b>
            <Button disabled={!!draft} onClick={() => open(g)}>
              编辑
            </Button>
          </Card>
        );
      })}
    </>
  );
}

function EditGame({ initial, cancel, save }: { initial: GameEdit; cancel: () => void; save: Save }) {
  const [game, set] = useState(initial);
  const [args, changeArgs] = useState(initial.launchArgs.join('\n'));
  const [reading, setReading] = useState(false);
  const [error, warn] = useState('');
  const pick = async (file: File) => {
    setReading(true);
    warn('');
    try {
      const cover = await thumbnail(file);
      set((old) => ({ ...old, cover }));
    } catch (err) {
      warn(errorMessage(err));
    } finally {
      setReading(false);
    }
  };
  const submit = async () => {
    const body = {
      ...game,
      clientKey: uuid(),
      launchArgs: args
        .split('\n')
        .map((s) => s.trim())
        .filter(Boolean),
    };
    if (await save({ path: 'games', body })) cancel();
  };
  return (
    <Card className="p-5">
      <form
        className="grid gap-4 md:grid-cols-2"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <Field label="游戏名称" htmlFor="nc-name">
          <Input required id="nc-name" maxLength={100} value={game.name} onChange={(e) => set({ ...game, name: e.target.value })} />
        </Field>
        <Field label="分类" htmlFor="nc-cat">
          <Input required id="nc-cat" maxLength={40} value={game.category} onChange={(e) => set({ ...game, category: e.target.value })} />
        </Field>
        <Field label="启动程序" htmlFor="nc-path" hint="游戏根目录内的相对路径，例如 Play/Game.exe">
          <Input required id="nc-path" maxLength={512} value={game.executable} onChange={(e) => set({ ...game, executable: e.target.value })} />
        </Field>
        <Field label="启动参数" htmlFor="nc-args" hint="每行一个，可留空">
          <Textarea id="nc-args" rows={2} value={args} onChange={(e) => changeArgs(e.target.value)} />
        </Field>
        <Field label="封面" htmlFor="nc-cover" hint="建议横图，自动裁剪为 4 比 3">
          <Input
            id="nc-cover"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            disabled={reading}
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void pick(f);
            }}
          />
          {game.cover && (
            <div className="flex gap-3">
              <img className="w-24" src={game.cover} alt="游戏封面预览" />
              <Button onClick={() => set({ ...game, cover: '' })}>移除</Button>
            </div>
          )}
          {error && <Notice tone="error">{error}</Notice>}
        </Field>
        <Field label="排序" htmlFor="nc-sort" hint="数字小的排在前面">
          <Input id="nc-sort" required type="number" min={0} max={99999} value={game.sortOrder} onChange={(e) => set({ ...game, sortOrder: Number(e.target.value) })} />
        </Field>
        <div className="flex flex-wrap items-center gap-5">
          <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-5 shrink-0 accent-pine" checked={game.active} onChange={(e) => set({ ...game, active: e.target.checked })} />
            上架
          </label>
          <label className="inline-flex min-h-11 min-w-11 cursor-pointer items-center gap-2">
            <input type="checkbox" className="size-5 shrink-0 accent-pine" checked={game.recommended} onChange={(e) => set({ ...game, recommended: e.target.checked })} />
            推荐
          </label>
        </div>
        <div className="flex justify-end gap-3">
          <Button onClick={cancel}>取消</Button>
          <Button variant="primary" disabled={reading} type="submit">
            保存游戏
          </Button>
        </div>
      </form>
    </Card>
  );
}
