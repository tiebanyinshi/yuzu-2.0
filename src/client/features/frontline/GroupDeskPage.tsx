/**
 * 发卡台的「团队」页签（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节；/crm/frontdesk?tab=groups），和散客发牌分开：
 *   · 左：今天的团队预订（按团队名、负责人、预订号、电话搜），「现场新建团队」；
 *   · 右：选中的那个团——负责人、买单方式、套餐、特殊要求，预订 / 已发 / 还能发；负责人签字；按实到的人分批发牌、续发（第一批的第一位是主手牌）；
 *     已发的牌（主手牌标出来）；调人数、结束接待。
 * 发牌走接待发牌（/api/frontdesk/checkins 带 groupBookingId），「结果待确认」与散客发牌是同一套（类型 checkin）：没收到结果的那一笔先在这里处理完。
 * 子手牌挂主离场、部分自付分账在收银台（8.3.39）。
 * 右边的详情按预订 id 换一个（key）：扫了一半的牌、签字与调人数的对话框都跟着那个团，换团清空，不会把 A 团扫的牌按 B 团发出去（Codex 审查 c9f0843）。
 * 现场新建、签字没收到结果的在页头下面列出来原样重提（groupOps.ts）。
 */
import { useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { normalizeTagCode, TAG_CODE_PATTERN, ZONE_LABELS, type CheckinResult } from '@shared/frontdesk';
import { GROUP_BOOKING_SOURCE_LABELS, GROUP_BOOKING_STATUS_LABELS, GROUP_PAY_MODE_LABELS, remainingOf, type GroupBookingDetail, type GroupBookingSummary } from '@shared/group-reception';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Notice, Segmented, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { BookingDialog, CountDialog, GroupOpsPanel, groupKeys, SignatureView, SignDialog } from '../frontdesk/groupKit';
import { FrontdeskTabs } from './FrontdeskTabs';
import { useDeskCardSwipe } from './deskCard';

/** 一次接待最多 12 位（服务端同样的上限） */
const MAX_BATCH = 12;
type Sex = 'male' | 'female';

const STATUS_TONE = { reserved: 'lake', in_progress: 'pine', completed: 'neutral', cancelled: 'neutral' } as const;

export function GroupDeskPage() {
  const session = useSession();
  const can = useCan();
  const today = useBusinessToday();
  const qc = useQueryClient();
  const toast = useToast();
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: groupKeys.bookings(today, q.trim(), false),
    queryFn: () => api.get<{ date: string; bookings: GroupBookingSummary[] }>(`/api/group-bookings?date=${today}&q=${encodeURIComponent(q.trim())}`),
  });
  // 别的前台也在发同一个团：每 15 秒取一次列表与打开的这张（后台、断网不取）
  useLivePoll(() => qc.invalidateQueries({ queryKey: ['group-bookings'] }), [qc], { intervalMs: 15_000 });
  const bookings = list.data?.bookings ?? [];
  const current = picked ?? bookings[0]?.id ?? null;
  const refresh = (b?: GroupBookingDetail) => {
    if (b) qc.setQueryData(groupKeys.booking(b.id), b);
    void qc.invalidateQueries({ queryKey: ['group-bookings'] });
  };

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="group-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">团队接待</h1>
        <FrontdeskTabs current="groups" />
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
      </header>
      <GroupOpsPanel className="mx-4 mt-3 shrink-0 lg:mx-6" />
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        <section className="flex min-h-[320px] w-full flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:w-[clamp(230px,27cqw,340px)] lg:shrink-0" aria-label="今天的团队预订">
          <div className="grid gap-2 border-b border-line px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-bold">今天的团队</span>
              <span className="text-[12.5px] text-ink-3">{list.data ? `${bookings.length} 个` : ''}</span>
              <span className="flex-1" />
              {can('frontdesk.operate') && (
                <Button size="sm" variant="primary" onClick={() => setCreating(true)} data-testid="group-walkin">
                  现场新建团队
                </Button>
              )}
            </div>
            <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder="团队名 / 负责人 / 预订号 / 电话" data-testid="group-search" />
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
            {list.isPending ? (
              <Skeleton className="h-24" />
            ) : list.isError && !list.data ? (
              <LoadFailed title="团队预订没取回来" onRetry={() => void list.refetch()} retrying={list.isFetching} />
            ) : bookings.length === 0 ? (
              <p className="px-2 py-6 text-center text-[13px] text-ink-3">{q.trim() ? '没有对得上的团队' : '今天没有团队预订；现场来的点「现场新建团队」'}</p>
            ) : (
              bookings.map((b) => (
                <button
                  key={b.id}
                  type="button"
                  onClick={() => setPicked(b.id)}
                  className={cn('tap grid w-full gap-0.5 rounded-lg px-3 py-2 text-left', b.id === current ? 'bg-pine/10 ring-1 ring-pine/40' : 'hover:bg-paper-2')}
                  data-testid={`group-item-${b.bookingNo}`}
                >
                  <span className="flex items-center gap-2">
                    <b className="truncate text-[14px]">{b.teamName}</b>
                    <Badge tone={STATUS_TONE[b.status]}>{GROUP_BOOKING_STATUS_LABELS[b.status]}</Badge>
                    {b.source === 'walkin' && <Badge tone="yuzu">现场</Badge>}
                  </span>
                  <span className="text-[12.5px] text-ink-3">
                    {b.leaderName} · {b.bookingNo} · 已发 <b className="num text-ink">{b.issuedCount}</b> / {b.expectedCount}
                  </span>
                </button>
              ))
            )}
          </div>
        </section>
        <section className="min-h-[320px] min-w-0 flex-1 overflow-y-auto rounded-[14px] border border-line bg-card" aria-label="团队详情">
          {current === null ? <p className="p-6 text-[13px] text-ink-3">选一个团队，按实到的人发牌</p> : <GroupDetail key={current} id={current} onChanged={refresh} />}
        </section>
      </main>
      <BookingDialog
        open={creating}
        mode="walkin"
        date={today}
        editing={null}
        onClose={() => setCreating(false)}
        onSaved={(b) => {
          setCreating(false);
          setPicked(b.id);
          refresh(b);
          toast({ tone: 'success', title: `已建团队「${b.teamName}」`, body: '请负责人签字，然后按实到的人发牌' });
        }}
      />
    </div>
  );
}

function GroupDetail({ id, onChanged }: { id: number; onChanged: (b?: GroupBookingDetail) => void }) {
  const can = useCan();
  const session = useSession();
  const toast = useToast();
  const detail = useQuery({ queryKey: groupKeys.booking(id), queryFn: () => api.get<GroupBookingDetail>(`/api/group-bookings/${id}`) });
  const [signing, setSigning] = useState(false);
  const [counting, setCounting] = useState(false);
  const [codes, setCodes] = useState<{ code: string; zone: Sex }[]>([]);
  const [input, setInput] = useState('');
  const [sex, setSex] = useState<Sex>('male');
  const [closing, setClosing] = useState(false);
  const op = useFrontdeskOp<CheckinResult>({ type: 'checkin', visitId: null, staffName: session.staff.displayName, pick: (found) => ('checkin' in found ? found.checkin : null) });
  const b = detail.data;
  const remaining = b ? remainingOf(b) : 0;
  const open = b ? b.status === 'reserved' || b.status === 'in_progress' : false;
  const latestSig = useMemo(() => (b?.signatures.length ? b.signatures[b.signatures.length - 1]! : null), [b]);
  /** 加进这一批（敲的牌号、滴卡查到的都走这里）；没加进去回 false */
  const tryAdd = (code: string): boolean => {
    if (!TAG_CODE_PATTERN.test(code)) return (toast({ tone: 'error', title: '牌号格式不对', body: '例如 A023、1088；滴卡的照常滴' }), false);
    if (codes.some((c) => c.code === code)) return (setInput(''), false);
    if (codes.length >= Math.min(MAX_BATCH, remaining)) return (toast({ tone: 'error', title: remaining <= codes.length ? `还能发 ${remaining} 张` : `一次最多 ${MAX_BATCH} 张，先发这一批` }), false);
    setCodes((x) => (x.some((y) => y.code === code) ? x : [...x, { code, zone: sex }]));
    setInput('');
    return true;
  };
  // 2026-12-04 收银需求 02：团队接待滴手牌（M1 卡）按芯片号查到牌号加进这一批，可以连续滴；读卡器打进框里的那串卡号不留在框里
  const swipe = useDeskCardSwipe({
    active: open && remaining > 0 && !op.pending,
    // 发完一批换一批：已滴过的清掉
    opKey: `${id}:${b?.issuedCount ?? 0}`,
    isDuplicate: (code) => codes.some((c) => c.code === code),
    onTag: (hit) => tryAdd(hit.code),
    onMessage: (m) => toast({ tone: m.tone === 'error' ? 'error' : 'info', title: m.text }),
  });

  if (detail.isPending) return <Skeleton className="m-4 h-40" />;
  if (detail.isError && !b) return <LoadFailed className="m-4" title="这个团队没取回来" onRetry={() => void detail.refetch()} retrying={detail.isFetching} />;
  if (!b) return null;

  const add = () => {
    const code = normalizeTagCode(input);
    // 慢的读卡器、手敲进来的一长串芯片号：当刷卡查一次
    if (!TAG_CODE_PATTERN.test(code) && code.length >= 8) {
      setInput('');
      return swipe.read(code);
    }
    tryAdd(code);
  };
  const onKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (input.trim()) add();
      else if (codes.length) void issue();
    }
  };
  const issue = async () => {
    if (!codes.length) return;
    const first = b.issuedCount === 0;
    const done = await op.submit((key) => ({
      url: '/api/frontdesk/checkins',
      body: {
        clientKey: key,
        joinVisitId: null,
        groupBookingId: b.id,
        guests: codes.map((c) => ({ tagCode: c.code, zone: c.zone, ...(b.ticketTypeId ? { ticketTypeId: b.ticketTypeId } : {}) })),
      },
      tagCodes: codes.map((c) => c.code),
      summary: `团队「${b.teamName}」${first ? '第一批' : '续发'} ${codes.length} 张：${codes.map((c) => c.code).join('、')}`,
      amount: null,
    }));
    if (done) settled(done);
  };
  const settled = (done: CheckinResult) => {
    setCodes([]);
    onChanged();
    void detail.refetch();
    toast({
      tone: 'success',
      title: `已发 ${done.visits.length} 张：${done.visits.map((v) => v.tagCode).join('、')}`,
      body: `团队「${b.teamName}」${b.issuedCount === 0 ? `，主手牌 ${done.visits[0]?.tagCode ?? ''}` : ''}`,
    });
  };
  const close = async () => {
    setClosing(true);
    try {
      const r = await api.post<GroupBookingDetail>(`/api/group-bookings/${b.id}/close`, { action: 'complete' });
      onChanged(r);
      toast({ tone: 'success', title: `团队「${b.teamName}」已结束接待`, body: '不再续发；在店的照旧在收银台结账' });
    } catch (e) {
      toast({ tone: 'error', title: '没结束成', body: errorMessage(e) });
    } finally {
      setClosing(false);
    }
  };

  return (
    <div className="grid gap-4 p-4 lg:p-5" data-testid="group-detail">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[18px] font-bold">{b.teamName}</h2>
        <Badge tone={STATUS_TONE[b.status]}>{GROUP_BOOKING_STATUS_LABELS[b.status]}</Badge>
        <Badge tone="neutral">{GROUP_BOOKING_SOURCE_LABELS[b.source]}</Badge>
        <span className="text-[12.5px] text-ink-3">{b.bookingNo}</span>
        <span className="flex-1" />
        {open && can('frontdesk.operate') && (
          <>
            <Button size="sm" onClick={() => setCounting(true)} data-testid="group-count">
              调人数
            </Button>
            <Button size="sm" variant="ghost" loading={closing} onClick={() => void close()} data-testid="group-complete">
              结束接待
            </Button>
          </>
        )}
      </div>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1.5 text-[13px] sm:grid-cols-4">
        <Info label="负责人">
          {b.leaderName}
          {b.leaderPhone ? ` · ${b.leaderPhone}` : ''}
        </Info>
        <Info label="买单方式">{GROUP_PAY_MODE_LABELS[b.payMode]}</Info>
        <Info label="套餐">{b.packageName ?? '没选'}</Info>
        <Info label="票种">{b.ticketTypeName ?? '默认票种'}</Info>
      </dl>
      {b.specialRequirements && <Notice tone="warning" title={`特殊要求：${b.specialRequirements}`} />}
      <div className="flex flex-wrap gap-6 rounded-lg bg-paper-2 px-4 py-3 text-[13px]" data-testid="group-counts">
        <span>
          预订 <b className="num text-[18px]">{b.expectedCount}</b> 人
        </span>
        <span>
          已发 <b className="num text-[18px]">{b.issuedCount}</b> 张
        </span>
        <span>
          还能发 <b className={cn('num text-[18px]', remaining === 0 && 'text-clay')}>{remaining}</b> 张
        </span>
        <span>
          在店 <b className="num text-[18px]">{b.openCount}</b> 位
        </span>
        {b.masterTagCode && (
          <span>
            主手牌 <b className="num text-[18px] text-pine">{b.masterTagCode}</b>
          </span>
        )}
      </div>

      <section className="grid gap-2" aria-label="负责人签字">
        <h3 className="text-[14px] font-bold">负责人签字</h3>
        {latestSig ? <SignatureView sig={latestSig} /> : <p className="text-[13px] text-ink-3">还没签字。第一批发牌前请负责人确认人数与买单方式（GR02 待确认：先不强制）</p>}
        {b.status !== 'cancelled' && can('frontdesk.operate') && (
          <div>
            <Button size="sm" onClick={() => setSigning(true)} data-testid="group-sign">
              {latestSig ? '重新签字' : '负责人签字'}
            </Button>
          </div>
        )}
      </section>

      {op.pending && (
        <div className="rounded-[14px] border border-yuzu px-4 py-3" data-testid="group-pending">
          <p className="text-[13px] font-bold">上一笔发牌还没收到结果，先在这里处理完</p>
          <PendingPanel op={op} onResolved={settled} />
        </div>
      )}
      {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} />}

      {open && can('frontdesk.operate') && (
        <section className="grid gap-2" aria-label="按实到的人发牌">
          <h3 className="text-[14px] font-bold">{b.issuedCount === 0 ? '发第一批（第一位是主手牌）' : '续发'}</h3>
          <div className="flex flex-wrap items-center gap-2">
            <Segmented value={sex} onChange={setSex} options={(['male', 'female'] as const).map((z) => ({ value: z, label: ZONE_LABELS[z].title }))} ariaLabel="男宾或女宾" size="sm" />
            <Input
              value={input}
              onChange={(e) => setInput(e.target.value)}
              onKeyDown={onKey}
              placeholder={remaining ? '滴手牌或输牌号，Enter 加进这一批' : '已发满，人多了先调人数'}
              disabled={!remaining || !!op.pending}
              fullWidth={false}
              className="w-[260px]"
              data-testid="group-tag-input"
            />
            <Button variant="primary" disabled={!codes.length || !!op.pending} loading={op.state.phase === 'busy'} onClick={() => void issue()} data-testid="group-issue">
              发牌（{codes.length} 张）
            </Button>
          </div>
          {codes.length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="group-batch">
              {codes.map((c, i) => (
                <button
                  key={c.code}
                  type="button"
                  onClick={() => {
                    setCodes((x) => x.filter((y) => y.code !== c.code));
                    swipe.forget(c.code);
                  }}
                  className="tap rounded-full border border-line bg-paper-2 px-2.5 py-1 text-[12.5px] font-semibold"
                  title="点一下拿掉"
                >
                  {b.issuedCount === 0 && i === 0 ? '主 ' : ''}
                  {c.code} · {ZONE_LABELS[c.zone].short}
                </button>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="grid gap-1.5" aria-label="已发的牌">
        <h3 className="text-[14px] font-bold">已发的牌</h3>
        {b.visits.length === 0 ? (
          <p className="text-[13px] text-ink-3">还没发</p>
        ) : (
          <ul className="grid gap-1 sm:grid-cols-2 xl:grid-cols-3" data-testid="group-visits">
            {b.visits.map((v) => (
              <li key={v.visitId} className={cn('flex items-center gap-2 rounded-md border border-line px-3 py-1.5 text-[13px]', v.status !== 'open' && 'opacity-60')}>
                <b className="num">{v.tagCode}</b>
                {v.master && <Badge tone="pine">主手牌</Badge>}
                <span className="text-ink-3">{ZONE_LABELS[v.zone].short}</span>
                {v.memberName && <span className="truncate">{v.memberName}</span>}
                <span className="flex-1" />
                <span className="text-[12px] text-ink-3">{v.status === 'open' ? formatTime(v.checkedInAt) : v.status === 'settled' ? '已离场' : '已撤销'}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <SignDialog
        booking={b}
        open={signing}
        onClose={() => setSigning(false)}
        onDone={(r) => {
          setSigning(false);
          onChanged(r);
          toast({ tone: 'success', title: '负责人已签字' });
        }}
      />
      <CountDialog
        booking={b}
        open={counting}
        onClose={() => setCounting(false)}
        onDone={(r) => {
          setCounting(false);
          onChanged(r);
          toast({ tone: 'success', title: `人数改成 ${r.expectedCount} 人` });
        }}
      />
    </div>
  );
}

function Info({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-[12px] text-ink-3">{label}</dt>
      <dd className="truncate font-semibold">{children}</dd>
    </div>
  );
}
