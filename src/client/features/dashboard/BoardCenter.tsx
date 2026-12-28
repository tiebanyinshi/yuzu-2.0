import { useLivePoll } from '../../lib/livePoll';
import { useState } from 'react';
import { useQuery, useQueryClient, type UseQueryResult } from '@tanstack/react-query';
import { History, ClipboardCheck, FileSpreadsheet, Link2 } from 'lucide-react';
import { BOARD_LABELS, type BoardHistory, type BoardAction, type BoardEvent, type BoardPreview, type BoardTicket } from '@shared/board-preview';
import { shiftDate } from '@shared/labels';
import { formatYuan } from '@shared/money';
import { Button, Card, ConfirmCheck, Input, Notice, Select, Skeleton, Textarea } from '../../components/ui';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { useCan, useSession } from '../../lib/session';
import { api, errorMessage } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { sendErpOp, useErpPending, type ErpPendingOp } from '../../lib/erpPending';
import { formatDateTime, uuid } from '../../lib/utils';
import { BoardPreviewTab, BoardSummary } from './BoardPreviewTab';

const root = '/api/erp/revenue/board';
const actions = ['board_release'] as const;
type Intent = { action: BoardAction; data: BoardPreview; expectedId: number; targetId?: number; ticket?: string };

function useMyPending() {
  const { store, staff } = useSession();
  const mine = (op: ErpPendingOp) => op.staffId === staff.id && (op.body as { storeId?: number } | null)?.storeId === store.id;
  const pending = useErpPending(actions);
  return { mine, blocked: pending.some(mine) };
}

export function BoardCenter() {
  const can = useCan();
  const finance = can('board.submit') || can('board.review');
  if (!finance) return <BoardPreviewTab />;
  return <BoardWorkspace />;
}

function BoardWorkspace() {
  const { store, staff } = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const { mine } = useMyPending();
  const toast = useToast();
  const canPublish = can('board.submit') || can('board.review');
  const [tab, setTab] = useState<'import' | 'pending' | 'history'>('import');
  const [date, select] = useState('');
  const historyQuery = useQuery({
    queryKey: ['boardHistory', store.id, staff.id, date],
    queryFn: () => api.get<BoardHistory>(`${root}/history?storeId=${store.id}${date ? '&day=' + date : ''}`),
    retry: false,
    gcTime: 0,
  });
  const pendingDays = (historyQuery.data?.days ?? []).filter((d) => d.pending);
  const showPendingTab = pendingDays.length > 0 || tab === 'pending';
  const show = (mode: typeof tab, day = '') => {
    select(day);
    setTab(mode);
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['boardHistory'] });
    void qc.invalidateQueries({ queryKey: ['boardFeed'] });
  };
  function finished(action: BoardAction, day: string) {
    refresh();
    show('history', day);
    toast({ tone: 'success', title: `${day} 已${BOARD_LABELS[action]}` });
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap gap-2">
        {(canPublish || can('erp.revenue')) && (
          <Button icon={<FileSpreadsheet className="size-4" />} variant={tab === 'import' ? 'primary' : 'secondary'} onClick={() => show('import')}>
            原表预检
          </Button>
        )}
        {showPendingTab && (
          <Button icon={<ClipboardCheck className="size-4" />} variant={tab === 'pending' ? 'primary' : 'secondary'} onClick={() => show('pending')}>
            {pendingDays.length > 0 ? `待复核 · ${pendingDays.length}` : '待复核'}
          </Button>
        )}
        <Button icon={<History className="size-4" />} variant={tab === 'history' ? 'primary' : 'secondary'} onClick={() => show('history')}>
          版本记录
        </Button>
        {can('board.read') && (
          <Button
            variant="ghost"
            icon={<Link2 className="size-4" />}
            onClick={async () => {
              const address = new URL('/admin/dashboard/board', window.location.origin).href;
              try {
                await navigator.clipboard.writeText(address);
                toast({ tone: 'success', title: '已复制董事会入口，访问需登录授权账号' });
              } catch {
                toast({ tone: 'info', title: '请复制董事会入口', body: address });
              }
            }}
          >
            复制董事会入口
          </Button>
        )}
      </div>
      <ErpPendingPanel types={actions} filter={mine} onFound={refresh} />
      {tab === 'import' ? (
        <BoardPreviewTab
          submit={
            canPublish
              ? (d, reset) => (
                  <DirectPublish
                    key={d.ticket}
                    data={d}
                    pending={pendingDays.some((p) => p.businessDate === d.businessDate)}
                    openPending={() => show('pending', d.businessDate)}
                    done={() => {
                      reset();
                      finished('publish', d.businessDate);
                    }}
                  />
                )
              : undefined
          }
        />
      ) : (
        <Timeline key={tab} pending={tab === 'pending'} date={date} select={select} query={historyQuery} finished={finished} />
      )}
    </div>
  );
}

function DirectPublish({ data: d, pending, openPending, done }: { data: BoardTicket; pending: boolean; openPending: () => void; done: () => void }) {
  return (
    <Card className="space-y-3 p-4">
      <h3 className="font-bold">直接发布到董事会看板</h3>
      <p className="text-sm text-ink-3">
        {d.revision === null ? '未找到本店系统日结。请对照外部日结凭据核实营业日及门店。' : `本店日结第 ${d.revision} 版`} 预检凭据保留 20 分钟。确认后立即发布生效，无需二次复核。
      </p>
      {pending ? (
        <Notice tone="warning" title="本日存在历史待复核记录" action={<Button onClick={openPending}>去处理</Button>}>
          请先在待复核中直接发布或退回旧记录，再发布新版本。
        </Notice>
      ) : (
        !!d.expectedId && (
          <Notice tone="warning" title={`本日已有记录 V${d.expectedId}，请注明本次变更原因`}>
            确认发布后将立即生成新版本并替换当前生效数据。
          </Notice>
        )
      )}
      {d.categories && (
        <div className="flex flex-wrap gap-3 text-sm">
          {d.categories.map((c) => (
            <span key={c.name}>
              {c.name} {formatYuan(c.revenue)}
            </span>
          ))}
        </div>
      )}
      {!pending && <Control intent={{ action: 'publish', data: d, expectedId: d.expectedId!, ticket: d.ticket }} done={done} />}
    </Card>
  );
}

function Timeline({
  pending,
  date,
  select,
  query: res,
  finished,
}: {
  pending: boolean;
  date: string;
  select: (date: string) => void;
  query: UseQueryResult<BoardHistory>;
  finished: (a: BoardAction, d: string) => void;
}) {
  const { store, staff } = useSession();
  const can = useCan();
  useLivePoll(
    async () => {
      await res.refetch({ cancelRefetch: false });
    },
    [store.id, staff.id, date],
    { delayMs: 60000, intervalMs: 60000 },
  );
  if (res.isError) return <Notice tone="error" title={errorMessage(res.error)} action={<Button onClick={() => void res.refetch()}>重试</Button>} />;
  if (!res.data) return <Skeleton className="h-48" />;
  const { days, events } = res.data;
  const list = pending ? days.filter((d) => d.pending) : days;
  const selected = list.find((r) => r.businessDate === (date || list[0]?.businessDate));
  const head = events[0];
  const active = events.find((e) => e.id === selected?.current);
  const published = days
    .filter((d) => d.current)
    .map((d) => d.businessDate)
    .sort();
  const latest = published.at(-1);
  const gaps = published.slice(1).flatMap((day, i) => {
    const next = shiftDate(published[i]!, 1);
    return next === day ? [] : [next === shiftDate(day, -1) ? next : `${next} 至 ${shiftDate(day, -1)}`];
  });
  const prior = selected && latest && selected.businessDate < latest;
  const skipped = selected && latest && selected.businessDate > shiftDate(latest, 1);
  return (
    <div className="space-y-4">
      <Card className="flex flex-wrap items-end gap-3 p-4">
        <label className="min-w-0 text-sm">
          按日期查找
          <Input type="date" aria-label="查找营业日" className="mt-2" value={date} onChange={(e) => select(e.target.value)} />
        </label>
        <label className="max-w-full min-w-0 flex-1 basis-48 text-sm">
          营业日期 · {list.length} 日
          <Select aria-label="选择营业日" className="mt-2" value={selected?.businessDate ?? ''} onChange={(e) => select(e.target.value)}>
            {!selected && <option value="">请选择</option>}
            {list.map((d) => (
              <option key={d.head} value={d.businessDate}>
                {d.businessDate} · {d.pending ? '待复核' : d.current ? `生效 V${d.current}` : '未发布'}
              </option>
            ))}
          </Select>
        </label>
        <Button onClick={() => void res.refetch()}>刷新</Button>
      </Card>
      {latest && (
        <p className="text-sm text-ink-3">
          本店已发布至 {latest} · 共 {published.length} 个营业日
        </p>
      )}
      {gaps.length > 0 && (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">已发布期间有 {gaps.length} 处缺口，查看未发布日期</summary>
          <p className="mt-1 text-sm">{gaps.join('、')}</p>
        </details>
      )}
      {selected?.pending && prior && <Notice tone="warning" title="本次补录或更正历史日期，不替换其他营业日" />}
      {selected?.pending && skipped && <Notice tone="warning" title={`${shiftDate(latest!, 1)} 起有日期尚未发布，请核实缺口`} />}
      {!selected || !head ? (
        <Notice tone="info" title={date ? (pending ? '所选营业日没有待复核报表' : '所选营业日没有版本记录') : list.length ? '请选择营业日' : pending ? '暂无待复核报表' : '暂无版本记录'} />
      ) : (
        <>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="font-bold">
              {selected.businessDate} · {active ? `当前发布 V${active.id}` : '尚未发布'}
            </h3>
            {selected.pending && <span className="text-sm font-bold text-pine">V{head.id} 历史待复核</span>}
          </div>
          {(pending ? [head] : events).map((e) => (
            <Version
              key={e.id + '-' + head.id}
              event={e}
              current={active}
              head={head}
              canReview={can('board.review')}
              canHandlePending={can('board.review') || (staff.id === e.authorId && can('board.submit'))}
              done={(a) => finished(a, e.businessDate)}
            />
          ))}
        </>
      )}
    </div>
  );
}

function Version({
  event: e,
  head,
  current,
  canReview,
  canHandlePending,
  done,
}: {
  event: BoardEvent;
  head: BoardEvent;
  current?: BoardEvent;
  canReview: boolean;
  canHandlePending: boolean;
  done: (a: BoardAction) => void;
}) {
  const [choice, choose] = useState<BoardAction>();
  const waiting = head.action === 'submit';
  const live = current?.id === e.id;
  const delta = current && !live ? e.summary.revenue - current.summary.revenue : null;
  const options: BoardAction[] = waiting
    ? e.id === head.id && canHandlePending
      ? ['publish', 'reject']
      : []
    : !canReview
      ? []
      : live
        ? ['withdraw']
        : e.action === 'publish' || e.action === 'restore'
          ? ['restore']
          : [];
  return (
    <Card className="space-y-3 p-4">
      <div className="flex flex-wrap justify-between gap-2">
        <strong>
          V{e.id} · {BOARD_LABELS[e.action]}
          {e.targetId ? ` V${e.targetId}` : ''}
          {live ? ' · 生效中' : ''}
        </strong>
        <span className="text-sm text-ink-3">
          {e.actorName} · {formatDateTime(e.createdAt)}
        </span>
      </div>
      <p className="break-all text-sm">{e.note}</p>
      <p className="break-all text-sm text-ink-3">
        {e.settlementRev === null ? '外部日结凭据' : `系统日结第 ${e.settlementRev} 版`} · {e.evidence}
      </p>
      <div className="flex flex-wrap gap-3 text-sm tabular-nums">
        <strong>{formatYuan(e.summary.revenue)}</strong>
        <span>{e.summary.visits} 人次</span>
        <span>{e.summary.orders} 单</span>
      </div>
      {delta !== null && current && (
        <p className="text-sm text-pine">
          较生效版　收入 {formatYuan(delta)}　人次 {e.summary.visits - current.summary.visits}　订单 {e.summary.orders - current.summary.orders}
        </p>
      )}
      <details open={waiting && head.id === e.id} className="space-y-3">
        <summary className="cursor-pointer text-sm font-semibold">核对汇总与异常</summary>
        <BoardSummary data={e.summary} historical />
        <p className="text-sm">
          团队 {e.summary.team.orders} 单 · {e.summary.team.visits} 人次 · {formatYuan(e.summary.team.revenue)}
        </p>
        <p className="text-sm">金额分档 {e.summary.tiers.map((t, i) => `${['不足 500', '500 至不足 1,000', '1,000 及以上'][i]} 元 ${t.visits} 人次`).join(' · ')}</p>
        {e.summary.categories ? (
          <p className="text-sm">{e.summary.categories.map((c) => c.name + ' ' + formatYuan(c.revenue)).join(' · ')}</p>
        ) : (
          <p className="text-sm">缺少分类，董事端仅展示全店指标。</p>
        )}
      </details>
      {options.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {options.map((a) => (
            <Button key={a} variant={a === 'publish' ? 'primary' : 'secondary'} onClick={() => choose(a)}>
              {a === 'restore' ? '回退到此版' : BOARD_LABELS[a]}
            </Button>
          ))}
        </div>
      )}
      {choice && options.includes(choice) && (
        <Control key={choice} intent={{ data: e.summary, action: choice, targetId: e.id, expectedId: head.id }} cancel={() => choose(undefined)} done={() => done(choice)} />
      )}
    </Card>
  );
}

const checks: Record<BoardAction, string> = {
  submit: '已核实门店、完整日结、收入与退项，逐项确认预检提示',
  publish: '已核实门店、完整日结、收入与退项，确认对董事发布',
  reject: '退回历史待复核记录，保留现有发布版',
  restore: '用所选历史版生成新的发布记录，已核实当前日结与原版一致',
  withdraw: '撤下此日数据，董事将不再看到该日，其他日期不变',
};

function Control({ intent, done, cancel }: { intent: Intent; done: () => void; cancel?: () => void }) {
  const { staff, store } = useSession();
  const { blocked } = useMyPending();
  const [note, setNote] = useState('');
  const [evidence, setEvidence] = useState('');
  const [checked, setChecked] = useState(false);
  const { busy, error: failure, submit: run } = useSubmit();
  const { action, data, expectedId, targetId, ticket } = intent;
  const direct = action === 'publish' && targetId === undefined;
  const ok = checked && !blocked && note.trim().length >= 2 && (!direct || evidence.trim().length >= 2);
  async function save() {
    if (!ok || busy) return;
    const key = uuid();
    await run(async () => {
      await sendErpOp({
        key,
        type: 'board_release',
        staffId: staff.id,
        staffName: staff.displayName,
        summary: `${data.businessDate} · ${BOARD_LABELS[action]}报表`,
        url: root + '/actions',
        body: {
          clientKey: key,
          storeId: store.id,
          businessDate: data.businessDate,
          action,
          expectedId,
          targetId,
          ticket,
          note,
          checked,
          evidence: direct ? evidence : undefined,
        },
      });
      done();
    });
  }
  return (
    <div className="space-y-3 rounded-lg bg-paper p-4">
      <strong>
        {data.businessDate} · 确认{BOARD_LABELS[action]}
        {targetId ? ` V${targetId}` : ''}
      </strong>
      {direct && (
        <label className="block text-sm">
          日结凭据编号或核对依据
          <Input value={evidence} maxLength={100} onChange={(e) => setEvidence(e.target.value)} placeholder="请勿填写客人资料" />
        </label>
      )}
      <label className="block text-sm">
        核对意见或原因
        <Textarea value={note} rows={2} maxLength={300} onChange={(e) => setNote(e.target.value)} placeholder="至少两个字，注明异常或更正原因" />
      </label>
      <ConfirmCheck checked={checked} onChange={setChecked}>
        {checks[action]}
      </ConfirmCheck>
      {!!failure && <Notice tone="error" title={failure} />}
      <div className="flex flex-wrap gap-2">
        <Button disabled={!ok} loading={busy} variant={action === 'withdraw' ? 'danger' : 'primary'} onClick={() => void save()}>
          确认{BOARD_LABELS[action]}
        </Button>
        {cancel && (
          <Button disabled={busy} onClick={cancel}>
            取消
          </Button>
        )}
      </div>
    </div>
  );
}
