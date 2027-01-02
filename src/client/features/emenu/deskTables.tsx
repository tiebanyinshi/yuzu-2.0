// 选桌页：一个区域的桌（店主 2027-01-02，docs/EMENU_BUFFET_DRINKS.md 2.1–2.3 节）。按桌号首字母分区、直接输桌号；
// 空桌填手牌和人数进菜单，用餐中的问做哪一样，待清台的直接问清台，收银开的台点不了。一分钟没人碰清掉填了一半的，不锁屏。

import { Fragment, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { tableGroups, type TabletOrdered, type TabletResume, type TabletTable, type TabletTables, type TabletZone } from '@shared/emenu-menus';
import { LoadFailed } from '../../components/LoadFailed';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { serverNowMs } from '../../lib/serverClock';
import { cn } from '../../lib/utils';
import type { DeskProps } from './desk';
import { ActionSheet, ClearDialog, DirectDialog, GuestsDialog, SwapTagDialog, TagChoice, type DeskAction } from './deskActions';
import { diningText, offHint, sessionOfResume, tableTap, type DeskMenu } from './deskModel';
import { useIdle } from './deskPad';
import { SeatDialog } from './deskSeat';
import { DESK_BODY, DeskBar, DeskKey } from './deskZones';
import { loadDesk, parkedCount, saveDesk, type TableSession } from './store';

const STATE_LABEL: Record<TabletTable['state'], string> = { free: '空闲', dining: '用餐中', cashier: '收银开的台', dirty: '待清台' };

/** 开着的那一个弹窗。弹窗关了里面填的就没了：手牌、人数、密码、直进带出来的已下单都不留 */
type Step =
  | { kind: 'seat'; table: TabletTable; note?: string }
  | { kind: 'actions'; table: TabletTable }
  | { kind: 'tags'; table: TabletTable; info: TabletResume }
  | { kind: Exclude<DeskAction, 'continue'>; table: TabletTable };

export function DeskTables({
  zone,
  menu,
  sub,
  idleMs,
  noticed,
  onEnter,
  onChangeZone,
  onChangeMenu,
  onOffline,
  onExit,
}: {
  zone: TabletZone;
  menu: DeskMenu;
  /** 菜单名 · 午餐 */
  sub: string;
  idleMs: number;
  /** 顶上有一条提示 */
  noticed: boolean;
  /** 只有一个区域的没有 */
  onChangeZone?: () => void;
  /** 这一餐只有一份菜单的没有 */
  onChangeMenu?: () => void;
} & Pick<DeskProps, 'onEnter' | 'onOffline' | 'onExit'>) {
  // 下单、清台可能都在全局 5 秒缓存内完成。每次进来必须等这一次的桌单，不能点上一轮的空桌。
  // 订阅取消信号，离开后较慢的旧回包也不复用
  const q = useQuery({
    queryKey: ['emenu', 'desk', 'tables', zone.id],
    queryFn: async ({ signal }) => {
      const data = await api.get<TabletTables>(`/api/emenu/tables?zone=${zone.id}`);
      signal.throwIfAborted();
      return data;
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  const refresh = () => void q.refetch();
  // 别的平板下了单、收银开了台：10 秒跟上（正在取的那一次不打断）
  useLivePoll(
    async () => {
      await q.refetch({ cancelRefetch: false });
    },
    [zone.id],
    { intervalMs: 10_000 },
  );
  const current = q.isFetchedAfterMount && !q.isError && !q.isPaused ? q.data : undefined;
  const tables = useMemo(() => current?.tables ?? [], [current]);
  const groups = useMemo(() => tableGroups(tables.map((t) => t.name)), [tables]);
  const [group, setGroup] = useState(() => loadDesk().group);
  const active = groups.includes(group) ? group : '';
  const [typed, setTyped] = useState('');
  const needle = typed.trim().toLowerCase();
  const shown = tables.filter((t) => (needle ? t.name.toLowerCase().includes(needle) : !active || t.group === active));

  const [clearing, setClearing] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const close = () => setStep(null);
  useIdle(idleMs, () => {
    close();
    setClearing(false);
    setTyped('');
  });

  const enter = (table: TabletTable, session: TableSession, ordered?: TabletOrdered) => {
    close();
    onEnter({ session: { ...session, menuId: menu.id, menuSince: new Date(serverNowMs()).toISOString() }, since: table.since, ...(ordered ? { ordered } : {}) });
  };
  const late = (text?: string) => {
    if (text) setMessage(text);
    refresh();
  };
  const done = (text?: string) => {
    close();
    setClearing(false);
    late(text);
  };
  const tap = (table: TabletTable) => {
    setMessage(null);
    const kind = tableTap(table, clearing);
    if (kind !== 'off') setStep({ kind, table });
  };
  const resumed = (table: TabletTable, info: TabletResume) => {
    const [first, second] = info.tags;
    if (second) return setStep({ kind: 'tags', table, info });
    if (first) return enter(table, sessionOfResume(table, info, first, zone.name), first.ordered);
    setStep({ kind: 'seat', table, note: '这张桌还没记过手牌，先填客人的手牌。' });
  };
  const write = step && { table: step.table, onDone: done, onLate: late, onRefresh: refresh, onClose: close };

  return (
    <>
      <DeskBar title={zone.name} titleTestId="emenu-desk-zone-name" sub={sub} onExit={onExit} below={noticed}>
        {onChangeZone && (
          <DeskKey onClick={onChangeZone} testId="emenu-desk-change-zone">
            换区域
          </DeskKey>
        )}
        {onChangeMenu && (
          <DeskKey onClick={onChangeMenu} testId="emenu-desk-change-menu">
            换菜单
          </DeskKey>
        )}
        {onOffline && (
          <DeskKey variant="accent" onClick={onOffline} testId="emenu-desk-offline">
            断网点餐
          </DeskKey>
        )}
        <DeskKey variant={clearing ? 'danger' : undefined} pressed={clearing} onClick={() => setClearing((c) => !c)} testId="emenu-desk-clear-mode">
          {clearing ? '不清了' : '清台'}
        </DeskKey>
      </DeskBar>
      <div className="flex flex-wrap items-center gap-2 py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))]">
        <div className="flex flex-wrap gap-2" role="tablist" aria-label="桌号分区">
          {['', ...groups].map((g) => {
            const on = !needle && active === g;
            return (
              <button
                key={g || 'all'}
                type="button"
                role="tab"
                aria-selected={on}
                className={cn('h-11 min-w-11 rounded-md border px-3.5 text-[16px] font-semibold', on ? 'border-pine bg-pine text-paper' : 'border-line-strong bg-card text-ink active:bg-paper-2')}
                onClick={() => {
                  setTyped('');
                  setGroup(g);
                  saveDesk({ group: g });
                }}
                data-testid={`emenu-desk-group-${g || 'all'}`}
              >
                {g || '全部'}
              </button>
            );
          })}
        </div>
        <input
          className="ml-auto h-11 w-40 rounded-md border border-line-strong bg-card px-3.5 text-[16px] text-ink"
          placeholder="找桌号"
          autoComplete="off"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-label="找桌号"
          data-testid="emenu-desk-search"
        />
      </div>
      {clearing && (
        <p className="px-5 pb-3 text-[15px] text-clay" role="status">
          点要清的桌。灰着的不能在这里清。
        </p>
      )}
      {message && (
        <p className="mx-5 mb-3 rounded-md bg-clay-soft px-4 py-3 text-[15px] text-ink" role="alert" data-testid="emenu-desk-message">
          {message}
        </p>
      )}
      {!q.isError && !current && (
        <p className="px-5 text-[15px] text-ink-3" role="status" data-testid="emenu-desk-loading">
          {q.isPaused ? '网络断了，连上以后会自动重新取桌台' : '正在取桌台…'}
        </p>
      )}
      {q.isError && (
        <LoadFailed className="mx-5" title="桌台没取回来" onRetry={refresh} retrying={q.isFetching} testId="emenu-desk-tables-failed">
          {errorMessage(q.error)}
        </LoadFailed>
      )}
      <div className={cn(DESK_BODY, 'grid auto-rows-min grid-cols-3 gap-3 pt-1 sm:grid-cols-4 lg:grid-cols-6')} data-emenu-scroll="y">
        {current && shown.length === 0 && (
          <p className="col-span-full text-[15px] text-ink-3">{tables.length === 0 ? '这个区域还没有能点的桌。请店长在后台「餐饮 → 桌台」里建。' : `${zone.name}没有这个桌号，换个号再找。`}</p>
        )}
        {shown.map((t) => (
          <TableCard key={t.id} table={t} off={tableTap(t, clearing) === 'off'} clearing={clearing} onTap={() => tap(t)} />
        ))}
      </div>
      {step?.kind === 'seat' && <SeatDialog table={step.table} zone={zone.name} note={step.note} onSeat={(session) => enter(step.table, session)} onTableGone={done} onClose={close} />}
      {step?.kind === 'actions' && <ActionSheet table={step.table} onPick={(a) => setStep({ kind: a === 'continue' ? 'seat' : a, table: step.table })} onClose={close} />}
      {step?.kind === 'direct' && <DirectDialog table={step.table} onResume={(info) => resumed(step.table, info)} onTableGone={done} onClose={close} />}
      {step?.kind === 'tags' && (
        <TagChoice table={step.table} info={step.info} onPick={(tag) => enter(step.table, sessionOfResume(step.table, step.info, tag, zone.name), tag.ordered)} onClose={close} />
      )}
      {step?.kind === 'guests' && <GuestsDialog {...write!} />}
      {step?.kind === 'tag' && <SwapTagDialog {...write!} />}
      {step?.kind === 'clear' && <ClearDialog {...write!} />}
    </>
  );
}

/** 一张桌。未下单几道只有这台平板看得到（菜留在这台平板上） */
function TableCard({ table: t, off, clearing, onTap }: { table: TabletTable; off: boolean; clearing: boolean; onTap: () => void }) {
  const parked = parkedCount(t.name);
  const hint = off ? (clearing ? '' : offHint(t)) : t.state === 'dirty' ? '客人已离店，点一下清台' : '';
  return (
    <button
      type="button"
      disabled={off}
      className={cn(
        'flex min-h-28 flex-col items-start gap-0.5 rounded-xl border p-3 text-left',
        off
          ? 'border-line bg-paper-2 text-ink-3'
          : t.state === 'dining'
            ? 'border-ember bg-ember-soft text-ink active:opacity-80'
            : t.state === 'dirty'
              ? 'border-clay bg-clay-soft text-ink active:opacity-80'
              : 'border-line-strong bg-card text-ink active:bg-paper-2',
      )}
      onClick={onTap}
      data-testid={`emenu-desk-table-${t.name}`}
      data-state={t.state}
    >
      <span className="num text-[20px] font-bold">{t.name}</span>
      <span className="text-[14px]">{STATE_LABEL[t.state]}</span>
      {t.state === 'dining' && (
        <span className="num text-[13px] text-ink-2">
          {/* 放不下换行时断在「·」那里，「2 单」不拆开；几张手牌连着写的可以断 */}
          {diningText(t, serverNowMs())
            .split(' · ')
            .map((part, i) => (
              <Fragment key={i}>
                {i > 0 && ' · '}
                <span className={part.includes('、') ? undefined : 'whitespace-nowrap'}>{part}</span>
              </Fragment>
            ))}
        </span>
      )}
      {hint && <span className="text-[13px]">{hint}</span>}
      {parked > 0 && <span className="mt-auto rounded-sm bg-yuzu-soft px-1.5 py-0.5 text-[13px] font-semibold text-ink">未下单 {parked} 道</span>}
    </button>
  );
}
