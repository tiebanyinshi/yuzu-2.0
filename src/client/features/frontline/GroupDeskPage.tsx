/**
 * 发卡台的「团队」页签（8.3.38 I09，docs/CASHIER_V8326.md 第 29 节；/crm/frontdesk?tab=groups），和散客发牌分开：
 *   · 左：没结束的团队（1205-07：跨天到店的也在；按团队名、负责人、预订号、电话搜），「现场新建团队」；
 *   · 右：选中的那个团——负责人、买单方式、套餐、特殊要求，预订 / 已发 / 还能发；负责人签字；按实到的人分批发牌、续发
 *     （1205-05：男宾女宾按手牌自己认；1205-06：主手牌单独点选，发了以后也能换）；已发的牌（主手牌标出来）；调人数、结束接待。
 *     结束接待先问一句（写明还有几位没到）；结束早了在原地点「重新打开」接着发（试营业前排查，2026-12-31）；
 *     切走再回来，左边最下面「今天结束的」里还找得到它（还有人在店、或没到齐的），搜团名也出来。
 * 发牌走接待发牌（/api/frontdesk/checkins 带 groupBookingId），「结果待确认」与散客发牌是同一套（类型 checkin）：没收到结果的那一笔先在这里处理完。
 * 子手牌挂主离场、部分自付分账在收银台（8.3.39）。
 * 右边的详情按预订 id 换一个（key）：扫了一半的牌、签字与调人数的对话框都跟着那个团，换团清空，不会把 A 团扫的牌按 B 团发出去（Codex 审查 c9f0843）。
 * 现场新建、签字没收到结果的在页头下面列出来原样重提（groupOps.ts）。
 * 前台体验 03（店主 2026-12-15）：搜了别的、选中的团不在搜索结果里时右边只能看——不能录牌、发牌、签字、调人数（原来搜不到新来的团，照样能把牌录给上一个团）；
 * 扫了一半的牌按团记着（drafts），换团不带过去，选回原团带回来接着发；切去「发牌」给散客发一张再回来也还在。
 */
import { useEffect, useMemo, useState, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MAX_CHECKIN_GUESTS, normalizeTagCode, TAG_CODE_PATTERN, ZONE_LABELS, type CheckinResult, type TagZone } from '@shared/frontdesk';
import { useBoard } from '../frontdesk/queries';
import {
  GROUP_BOOKING_SOURCE_LABELS,
  GROUP_BOOKING_STATUS_LABELS,
  GROUP_PAY_MODE_LABELS,
  groupBookingShownStatus,
  remainingOf,
  type GroupBookingDetail,
  type GroupBookingSummary,
} from '@shared/group-reception';
import { api, errorMessage, UncertainError } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Dialog } from '../../components/Overlay';
import { useToast } from '../../components/Toast';
import { Badge, Button, Input, Notice, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp } from '../frontdesk/pending';
import { BookingDialog, CountDialog, GroupOpsPanel, groupKeys, SignatureView, SignDialog } from '../frontdesk/groupKit';
import { closeOp, useGroupOp } from '../frontdesk/groupOps';
import { FrontdeskTabs } from './FrontdeskTabs';
import { useDeskCardSwipe } from './deskCard';
import { useHeldKeys } from './deskHeldKeys';
import { LeaderReturn } from './groupDeskLeaderReturn';

/** 一批最多几张：服务端接待发牌的上限（店主 2026-12-16 取消原来的 12 张，现在 = 团队人数上限，一个团一批就发得完） */
const MAX_BATCH = MAX_CHECKIN_GUESTS;
type Sex = 'male' | 'female';
/** 扫了一半、还没发的一批（按团记着，前台体验 03） */
type Draft = { codes: { code: string; zone: Sex }[]; masterCode: string | null };
/** 记在页面外面：原来跟着这一页走，切到「发牌」页签再回来就没了，也不提示（试营业前排查，2026-12-31）。换了人、换了门店另记一份 */
const kept = { owner: '', drafts: new Map<number, Draft>() };
const draftsOf = (owner: string) => {
  if (kept.owner !== owner) Object.assign(kept, { owner, drafts: new Map<number, Draft>() });
  return kept.drafts;
};

const STATUS_TONE = { reserved: 'lake', in_progress: 'pine', completed: 'neutral', cancelled: 'neutral' } as const;

export function GroupDeskPage() {
  const session = useSession();
  const can = useCan();
  const today = useBusinessToday();
  const qc = useQueryClient();
  const toast = useToast();
  useHeldKeys(); // 敲完牌号按住回车：自动重复的那几下不把这一批发出去（内测复盘，2027-01-01）
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<number | null>(null);
  const [creating, setCreating] = useState(false);
  const list = useQuery({
    queryKey: [...groupKeys.bookings(today, q.trim(), false), 'open'],
    // 1205-07：全部没结束的团（跨天到店的也在）；人都发齐、都结账离场了，或点了「结束接待」的不列
    // ended = 今天点了「结束接待」、还有人在店或没到齐的（升级前的服务端不带，当没有）
    queryFn: () => api.get<{ date: string; bookings: GroupBookingSummary[]; ended?: GroupBookingSummary[] }>(`/api/group-bookings?date=${today}&open=1&q=${encodeURIComponent(q.trim())}`),
  });
  // 别的前台也在发同一个团：每 15 秒取一次列表与打开的这张（后台、断网不取）
  useLivePoll(() => qc.invalidateQueries({ queryKey: ['group-bookings'] }), [qc], { intervalMs: 15_000 });
  const bookings = list.data?.bookings ?? [];
  const ended = list.data?.ended ?? [];
  // 没点过哪个团时右边默认是清单第一个：看到了就认定是它（按搜的字记），清单自己变了（别处新建了团、这个团在别处结束了）也不换成另一个团，
  // 不然接着滴的牌就发进那个团了（内测复盘，2027-01-01）；它结束了就停在它上面，同点过的一样
  const term = q.trim();
  const top = bookings[0]?.id ?? null;
  const [first, setFirst] = useState<{ term: string; id: number } | null>(null);
  useEffect(() => {
    if (top !== null) setFirst((f) => (f?.term === term ? f : { term, id: top }));
  }, [top, term]);
  const current = picked ?? (first?.term === term ? first.id : top);
  // 前台体验 03：搜着别的（还在找也算）、选中的团不在结果里：右边只能看，不能录牌发牌
  const offList = picked !== null && q.trim() !== '' && ![...bookings, ...ended].some((b) => b.id === picked);
  const drafts = draftsOf(`${session.store.id}:${session.staff.id}`);
  const refresh = (b?: GroupBookingDetail) => {
    if (b) {
      qc.setQueryData(groupKeys.booking(b.id), b);
      // 停在这个团上：结束了的左边不再列，不停住就换成了别的团，看不到结果，也点不到「重新打开」
      setPicked(b.id);
    }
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
        <section className="flex min-h-[320px] w-full flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:w-[clamp(230px,27cqw,340px)] lg:shrink-0" aria-label="没结束的团队">
          <div className="grid gap-2 border-b border-line px-4 py-3">
            <div className="flex items-center gap-2">
              <span className="text-[15px] font-bold">没结束的团队</span>
              <span className="text-[12.5px] text-ink-3">{list.data ? `${bookings.length} 个` : ''}</span>
              <span className="flex-1" />
              {can('frontdesk.operate') && (
                <Button size="sm" variant="primary" onClick={() => setCreating(true)} data-testid="group-walkin">
                  现场新建团队
                </Button>
              )}
            </div>
            <Input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              // 搜到了按回车选第一个（原来只能点）；没结束的里没有、今天结束的里有，选那一个
              onKeyDown={(e) => {
                const first = bookings[0] ?? (q.trim() ? ended[0] : undefined);
                if (e.key === 'Enter' && first) setPicked(first.id);
              }}
              placeholder="团队名 / 负责人 / 预订号 / 电话"
              data-testid="group-search"
            />
          </div>
          <div className="scroll-thin min-h-0 flex-1 overflow-y-auto p-2">
            {list.isPending ? (
              <Skeleton className="h-24" />
            ) : list.isError && !list.data ? (
              <LoadFailed title="团队预订没取回来" onRetry={() => void list.refetch()} retrying={list.isFetching} />
            ) : bookings.length === 0 ? (
              <p className="px-2 py-6 text-center text-[13px] text-ink-3">
                {!q.trim() ? '没有没结束的团队；现场来的点「现场新建团队」' : ended.length > 0 ? '没结束的里没有对得上的，下面今天结束的里有' : '没有对得上的团队'}
              </p>
            ) : (
              bookings.map((b) => <BookingRow key={b.id} b={b} today={today} on={b.id === current} onPick={() => setPicked(b.id)} />)
            )}
            {/* 今天结束的（试营业前排查，2026-12-31）：结束早了、切走再回来，原来左边没有它、点不到「重新打开」 */}
            {ended.length > 0 && (
              <div className="mt-2 border-t border-line pt-2" data-testid="group-ended">
                <p className="px-3 pb-1 text-[12.5px] text-ink-3">
                  <b className="text-ink-2">今天结束的</b> {ended.length} 个 · 又来人了，点开按「重新打开」
                </p>
                {ended.map((b) => (
                  <BookingRow key={b.id} b={b} today={today} on={b.id === current} onPick={() => setPicked(b.id)} />
                ))}
              </div>
            )}
          </div>
        </section>
        <section className="min-h-[320px] min-w-0 flex-1 overflow-y-auto rounded-[14px] border border-line bg-card" aria-label="团队详情">
          {current === null ? (
            <p className="p-6 text-[13px] text-ink-3">选一个团队，按实到的人发牌</p>
          ) : (
            <GroupDetail
              key={current}
              id={current}
              onChanged={refresh}
              offList={offList ? (list.isPending ? 'finding' : 'out') : null}
              backToList={() => setQ('')}
              draft={drafts.get(current)}
              saveDraft={(d) => (d.codes.length ? drafts.set(current, d) : drafts.delete(current))}
            />
          )}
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
          setQ(''); // 新建的团不一定对得上正在搜的字：清掉，免得它一建好就「不在搜索结果里」
          setPicked(b.id);
          refresh(b);
          toast({ tone: 'success', title: `已建团队「${b.teamName}」`, body: '请负责人签字，然后按实到的人发牌' });
        }}
      />
    </div>
  );
}

/** 左边的一行团队：没结束的、今天结束的同一个样子 */
function BookingRow({ b, today, on, onPick }: { b: GroupBookingSummary; today: string; on: boolean; onPick: () => void }) {
  const shown = groupBookingShownStatus(b);
  return (
    <button
      type="button"
      onClick={onPick}
      className={cn('tap relative grid w-full gap-0.5 rounded-lg px-3 py-2 text-left', on ? 'bg-pine/10 ring-1 ring-pine/40' : 'hover:bg-paper-2')}
      data-testid={`group-item-${b.bookingNo}`}
    >
      <span className="flex items-center gap-2">
        <b className="truncate text-[14px]">{b.teamName}</b>
        <Badge tone={STATUS_TONE[shown]}>{GROUP_BOOKING_STATUS_LABELS[shown]}</Badge>
        {b.source === 'walkin' && <Badge tone="yuzu">现场</Badge>}
      </span>
      <span className="text-[12.5px] text-ink-3">
        {b.leaderName} · {b.bookingNo} · 已发 <b className="num text-ink">{b.issuedCount}</b> / {b.expectedCount}
        {b.businessDate !== today && <span className="ml-1 text-ember-deep">· {b.businessDate.slice(5)} 起</span>}
      </span>
    </button>
  );
}

function GroupDetail({
  id,
  onChanged,
  offList,
  backToList,
  draft,
  saveDraft,
}: {
  id: number;
  onChanged: (b?: GroupBookingDetail) => void;
  /** 前台体验 03：选中的这个团不在左边的搜索结果里（finding = 还在找，out = 没有它）：只能看 */
  offList: 'finding' | 'out' | null;
  backToList: () => void;
  /** 这个团上次扫了一半、还没发的一批（换团以前记下的） */
  draft: Draft | undefined;
  saveDraft: (d: Draft) => void;
}) {
  const allowed = useCan();
  // 不在搜索结果里：录牌、发牌、签字、调人数、换主手牌这些都先不给办
  const can: typeof allowed = (p) => !offList && allowed(p);
  const session = useSession();
  const toast = useToast();
  const detail = useQuery({ queryKey: groupKeys.booking(id), queryFn: () => api.get<GroupBookingDetail>(`/api/group-bookings/${id}`) });
  const [signing, setSigning] = useState(false);
  const [counting, setCounting] = useState(false);
  const [codes, setCodes] = useState<Draft['codes']>(() => draft?.codes ?? []);
  const [restored] = useState(() => draft?.codes.length ?? 0);
  const [input, setInput] = useState('');
  // 1205-06：主手牌单独点选（不默认第一位）；1205-05：男宾女宾按手牌的分区自己认，不用手选
  const [masterCode, setMasterCode] = useState<string | null>(() => draft?.masterCode ?? null);
  // 扫了一半的记到页面上（按团）：换去别的团再回来还在
  useEffect(() => {
    saveDraft({ codes, masterCode });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [codes, masterCode]);
  const [mastering, setMastering] = useState<number | null>(null);
  const board = useBoard();
  const [closing, setClosing] = useState(false);
  const [ending, setEnding] = useState(false);
  const op = useFrontdeskOp<CheckinResult>({ type: 'checkin', visitId: null, staffName: session.staff.displayName, pick: (found) => ('checkin' in found ? found.checkin : null) });
  // 换主手牌带操作编号（group_master）：超时、断网、5xx 进「结果待确认」，处理完才能再换（Codex #245）
  const masterOp = useFrontdeskOp<unknown>({ type: 'group_master', visitId: null, staffName: session.staff.displayName, pick: (found) => ('visit' in found ? found.visit : null) });
  const b = detail.data;
  const remaining = b ? remainingOf(b) : 0;
  const open = b ? b.status === 'reserved' || b.status === 'in_progress' : false;
  const latestSig = useMemo(() => (b?.signatures.length ? b.signatures[b.signatures.length - 1]! : null), [b]);
  /** 加进这一批（敲的牌号、滴卡查到的都走这里）；男宾女宾照这张牌的分区（滴卡查到的、手牌板上的）。没加进去回 false */
  const tryAdd = (code: string, zoneHint?: TagZone): boolean => {
    if (!TAG_CODE_PATTERN.test(code)) return (toast({ tone: 'error', title: '牌号格式不对', body: '例如 A023、1088；滴卡的照常滴' }), false);
    if (codes.some((c) => c.code === code)) return (setInput(''), false);
    if (codes.length >= Math.min(MAX_BATCH, remaining)) return (toast({ tone: 'error', title: remaining <= codes.length ? `还能发 ${remaining} 张` : `一次最多 ${MAX_BATCH} 张，先发这一批` }), false);
    const zone = zoneHint ?? board.data?.tags.find((t) => t.code === code)?.zone;
    if (!zone) return (toast({ tone: 'error', title: board.data ? `没有牌号 ${code}` : '手牌清单还没取回来，稍等再滴' }), false);
    if (zone !== 'male' && zone !== 'female') return (toast({ tone: 'error', title: `${code} 是${ZONE_LABELS[zone].title}的牌`, body: '团队只发男宾、女宾的牌' }), false);
    setCodes((x) => (x.some((y) => y.code === code) ? x : [...x, { code, zone }]));
    setInput('');
    return true;
  };
  // 2026-12-04 收银需求 02：团队接待滴手牌（M1 卡）按芯片号查到牌号加进这一批，可以连续滴；读卡器打进框里的那串卡号不留在框里
  const swipe = useDeskCardSwipe({
    active: open && remaining > 0 && !op.pending && !offList,
    // 发完一批换一批：已滴过的清掉
    opKey: `${id}:${b?.issuedCount ?? 0}`,
    isDuplicate: (code) => codes.some((c) => c.code === code),
    onTag: (hit) => tryAdd(hit.code, hit.found?.tag.zone),
    onMessage: (m) => toast({ tone: m.tone === 'error' ? 'error' : 'info', title: m.text }),
  });

  // 结束接待（1206-02）：hook 放在下面几处提前返回之前（放在后面第二次渲染时 hook 个数对不上，整块崩掉）
  const sendOp = useGroupOp();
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
  // 这个团还没人在店：这一批里要点一张主手牌（只有一张就是它）；服务端把这一批的第一位记成主手牌，所以把选的那张排到最前面
  const needMaster = b.openCount === 0;
  const masterOfBatch = needMaster ? (codes.length === 1 ? codes[0]!.code : codes.some((c) => c.code === masterCode) ? masterCode : null) : null;
  const issue = async () => {
    if (!codes.length || offList || op.locked) return;
    if (needMaster && !masterOfBatch) return toast({ tone: 'info', title: '先点一张设为主手牌', body: '主手牌单独选，不默认第一位；发了以后在「已发的牌」里也能换' });
    const first = b.issuedCount === 0;
    const ordered = masterOfBatch ? [...codes.filter((c) => c.code === masterOfBatch), ...codes.filter((c) => c.code !== masterOfBatch)] : codes;
    const done = await op.submit((key) => ({
      url: '/api/frontdesk/checkins',
      body: {
        clientKey: key,
        joinVisitId: null,
        groupBookingId: b.id,
        guests: ordered.map((c) => ({ tagCode: c.code, zone: c.zone, ...(b.ticketTypeId ? { ticketTypeId: b.ticketTypeId } : {}) })),
      },
      tagCodes: ordered.map((c) => c.code),
      summary: `团队「${b.teamName}」${first ? '第一批' : '续发'} ${codes.length} 张：${ordered.map((c) => c.code).join('、')}${masterOfBatch ? `（主手牌 ${masterOfBatch}）` : ''}`,
      amount: null,
    }));
    if (done) settled(done);
  };
  const settled = (done: CheckinResult) => {
    // 只清掉发出去的：提交的时候又滴进来的还没发，留在这一批里（内测复盘，2027-01-01）
    const gone = new Set(done.visits.map((v) => v.tagCode));
    setCodes((x) => x.filter((c) => !gone.has(c.code)));
    setMasterCode((m) => (m && gone.has(m) ? null : m));
    onChanged();
    void detail.refetch();
    toast({
      tone: 'success',
      title: `已发 ${done.visits.length} 张：${done.visits.map((v) => v.tagCode).join('、')}`,
      body: `团队「${b.teamName}」${needMaster ? `，主手牌 ${done.visits[0]?.tagCode ?? ''}` : ''}`,
    });
  };
  /** 换主手牌（1205-06）：团里在店、没先离场的哪一张都行 */
  const makeMaster = async (visitId: number, tagCode: string) => {
    setMastering(visitId);
    try {
      const done = await masterOp.submit((key) => ({
        url: `/api/group-bookings/${b.id}/master`,
        body: { clientKey: key, visitId },
        tagCodes: [tagCode],
        summary: `团队「${b.teamName}」换主手牌 → ${tagCode}`,
        amount: null,
      }));
      if (done) {
        void detail.refetch();
        toast({ tone: 'success', title: `主手牌改成 ${tagCode}`, body: '挂主的消费最后由这张手牌一起结' });
      }
    } finally {
      setMastering(null);
    }
  };
  const close = async (action: 'complete' | 'reopen') => {
    setClosing(true);
    try {
      // 带操作编号、发以前本机保存（1206-02，groupOps）：没收到结果的在上方「没收到结果」里原样重提核对
      const r = await sendOp<GroupBookingDetail>(closeOp(b.id, b.teamName, action));
      onChanged(r);
      if (action === 'reopen') toast({ tone: 'success', title: `团队「${b.teamName}」重新打开了`, body: '接着给后到的人发牌' });
      else toast({ tone: 'success', title: `团队「${b.teamName}」已结束接待`, body: '不再续发；在店的照旧在收银台结账。结束早了点「重新打开」；切走了，在左边最下面「今天结束的」里找' });
    } catch (e) {
      if (e instanceof UncertainError)
        toast({ tone: 'error', title: `不确定「${b.teamName}」${action === 'reopen' ? '重新打开' : '结束'}了没有`, body: `${errorMessage(e)}；上方「没收到结果」里点「原样重提」核对` });
      else toast({ tone: 'error', title: action === 'reopen' ? '没打开成' : '没结束成', body: errorMessage(e) });
    } finally {
      setClosing(false);
      setEnding(false);
    }
  };

  return (
    <div className="grid gap-4 p-4 lg:p-5" data-testid="group-detail">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-[18px] font-bold">{b.teamName}</h2>
        <Badge tone={STATUS_TONE[groupBookingShownStatus(b)]}>{GROUP_BOOKING_STATUS_LABELS[groupBookingShownStatus(b)]}</Badge>
        <Badge tone="neutral">{GROUP_BOOKING_SOURCE_LABELS[b.source]}</Badge>
        <span className="text-[12.5px] text-ink-3" data-testid="group-detail-no">
          {b.bookingNo} · {b.businessDate}
        </span>
        <span className="flex-1" />
        {open && can('frontdesk.operate') && (
          <>
            <Button size="sm" onClick={() => setCounting(true)} data-testid="group-count">
              调人数
            </Button>
            {/* 1206-02：发齐了、人都结账走了的已经显示「已结束」，不用再点；又来人了点「调人数」接着发 */}
            {groupBookingShownStatus(b) !== 'completed' && (
              <Button size="sm" variant="ghost" loading={closing} onClick={() => setEnding(true)} data-testid="group-complete">
                结束接待
              </Button>
            )}
          </>
        )}
        {b.status === 'completed' && can('frontdesk.operate') && (
          <Button size="sm" loading={closing} onClick={() => void close('reopen')} title="后面还有人来：回到接待中，接着发牌" data-testid="group-reopen">
            重新打开
          </Button>
        )}
      </div>
      <Dialog
        open={ending}
        onClose={() => setEnding(false)}
        title={`结束接待 · ${b.teamName}`}
        description={remaining > 0 ? `预订 ${b.expectedCount} 人，已发 ${b.issuedCount} 张，还有 ${remaining} 位没到。` : `${b.issuedCount} 张都发齐了。`}
        footer={
          <>
            <Button onClick={() => setEnding(false)}>先不结束</Button>
            <Button variant="primary" loading={closing} onClick={() => void close('complete')} data-testid="group-complete-yes">
              结束接待
            </Button>
          </>
        }
      >
        <p className="text-[14px]">
          {remaining > 0 ? '结束以后，后到的人发不进这个团，也不算在团队的人数里。' : '结束以后不再续发。'}
          {b.openCount > 0 ? `在店的 ${b.openCount} 位不受影响，照旧在收银台结账。` : ''}
        </p>
      </Dialog>
      {offList && (
        <Notice
          tone="warning"
          title={offList === 'finding' ? `正在搜索，先不能给「${b.teamName}」录牌、发牌` : `「${b.teamName}」不在现在的搜索结果里，不能给它录牌、发牌`}
          action={
            <Button size="sm" onClick={backToList} data-testid="group-off-list-back">
              清空搜索，回到这个团
            </Button>
          }
          data-testid="group-off-list"
        >
          {codes.length > 0 ? `这个团扫了 ${codes.length} 张还没发（${codes.map((c) => c.code).join('、')}），留着；回到这个团再发。` : '新来的团在左边选中再发；搜不到的点「现场新建团队」。'}
        </Notice>
      )}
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
        {latestSig ? <SignatureView sig={latestSig} /> : <p className="text-[13px] text-ink-3">还没签字。第一批发牌前请负责人确认人数与买单方式。签字暂不强制，待确认。</p>}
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
      {masterOp.pending && (
        <div className="rounded-[14px] border border-yuzu px-4 py-3" data-testid="group-master-pending">
          <p className="text-[13px] font-bold">上一次换主手牌还没收到结果，先在这里处理完</p>
          <PendingPanel op={masterOp} onResolved={() => void detail.refetch()} />
        </div>
      )}
      {masterOp.state.phase === 'error' && <Notice tone="error" title={masterOp.state.message} />}

      {open && can('frontdesk.operate') && (
        <section className="grid gap-2" aria-label="按实到的人发牌">
          <h3 className="text-[14px] font-bold">{needMaster ? '发第一批（点一张设为主手牌）' : '续发'}</h3>
          <div className="flex flex-wrap items-center gap-2">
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
            <span className="text-[12px] text-ink-3">男宾女宾按手牌自己认</span>
          </div>
          {needMaster && codes.length > 1 && !masterOfBatch && <p className="text-[12.5px] font-semibold text-ember-deep">点一张牌上的「设为主」，选主手牌</p>}
          {restored > 0 && codes.length > 0 && (
            <p className="text-[12.5px] font-semibold text-lake" data-testid="group-draft-back">
              带回了这个团上次扫了没发的 {restored} 张；核对团名、日期和还能发几张再发
            </p>
          )}
          {codes.length > 0 && (
            <div className="flex flex-wrap gap-1.5" data-testid="group-batch">
              {codes.map((c) => (
                <span
                  key={c.code}
                  className={cn(
                    'flex items-center gap-1 rounded-full border py-0.5 pr-1 pl-2.5 text-[12.5px] font-semibold',
                    masterOfBatch === c.code ? 'border-pine bg-pine/10' : 'border-line bg-paper-2',
                  )}
                  data-testid={`group-batch-${c.code}`}
                >
                  {masterOfBatch === c.code && <Badge tone="pine">主</Badge>}
                  {c.code} · {ZONE_LABELS[c.zone].short}
                  {needMaster && masterOfBatch !== c.code && (
                    <button type="button" onClick={() => setMasterCode(c.code)} className="tap relative rounded-full px-1.5 text-pine hover:bg-pine/10" data-testid={`group-batch-master-${c.code}`}>
                      设为主
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setCodes((x) => x.filter((y) => y.code !== c.code));
                      swipe.forget(c.code);
                    }}
                    aria-label={`拿掉 ${c.code}`}
                    className="tap relative grid size-6 place-items-center rounded-full text-ink-3 hover:bg-paper"
                  >
                    ×
                  </button>
                </span>
              ))}
            </div>
          )}
        </section>
      )}

      <section className="grid gap-1.5" aria-label="已发的牌">
        <h3 className="text-[14px] font-bold">已发的牌</h3>
        {/* 主手牌撤销了、团里还有人在店（试营业前排查，2026-12-31）：原来不说，到收银台团员的消费没人挂 */}
        {open && b.openCount > 0 && !b.visits.some((v) => v.master && v.status === 'open') && (
          <Notice tone="warning" title="这个团现在没有主手牌" data-testid="group-no-master">
            在下面给负责人那张点「设为主手牌」；没有主手牌时团员的消费没人挂，各结各的。
          </Notice>
        )}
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
                {open && !v.master && v.status === 'open' && !v.leftEarly && can('frontdesk.operate') && (
                  <button
                    type="button"
                    disabled={mastering !== null || !!masterOp.pending}
                    onClick={() => void makeMaster(v.visitId, v.tagCode)}
                    className="tap relative rounded-full px-2 py-0.5 text-[12px] font-semibold text-pine hover:bg-pine/10 disabled:opacity-50"
                    data-testid={`group-set-master-${v.tagCode}`}
                  >
                    设为主手牌
                  </button>
                )}
                <span className="text-[12px] text-ink-3">{v.status === 'open' ? (v.leftEarly ? '先离场' : formatTime(v.checkedInAt)) : v.status === 'settled' ? '已离场' : '已撤销'}</span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* 收银台改版 CX25：负责人先离场以后又回来了，在原预订下按普通客人另发一张牌 */}
      {can('frontdesk.operate') && (
        <LeaderReturn
          booking={b}
          op={op}
          onDone={() => {
            onChanged();
            void detail.refetch();
          }}
        />
      )}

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
