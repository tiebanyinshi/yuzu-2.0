/**
 * 前端线第三波第 5–6 组：柜况新版，放在 /crm/new/lockers，旧版 /crm/lockers 不动（docs/FRONTLINE.md 第 5 节）。
 * 照「收银员工作台」demo 的柜况页整页重做，不弹窗；验收单 docs/FRONTLINE_LOCKER.md，要主线补的 docs/FRONTLINE_LOCKER_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 A F4 = 暂停使用 / 恢复（柚子的 service 状态 paused）；
 *   2 B VIP 柜各级合成一个「VIP 柜」页签，卡片上标等级；
 *   3 B 客人在用的柜，值班经理及以上能开（照柚子：frontdesk.tags，开之前再确认一次客人在场）；
 *   4 A 空柜开柜值班经理及以上（照柚子，FD-31）；一键开空柜柚子没有接口，F6 暂未开放；
 *   5 B 解锁、修好了、恢复也都写原因；
 *   6 A 报修推给工程部（铃铛 / 待办）：暂未开放；
 *   7 A 保留发卡器（F9 读卡、F10 写卡、清卡）和「手机柜」页签。
 *
 * 版面：左边男宾 / 女宾（F8）、分区页签（Tab）、按状态筛（F12）、柜子卡片；右边「刚刚」「选中这个柜」「发卡器」「打扫」「这一页的规矩」；
 * 底部左是整页唯一的输入框和一排键，右是「就地问一句」与「结果待确认」。
 * 接口都是柚子现成的：手牌板 /api/frontdesk/board（10 秒）、手牌待处理 /api/frontdesk/tag-exceptions（谁锁的、谁标的）、
 * 锁定 / 解锁 / 报修暂停 /api/frontdesk/tags/:id/lock、/unlock、/service；柜锁 /api/lockers/*（lockerDeskHardware.ts）。服务端一行没动。
 * 锁定、报修、暂停这几个接口没有操作编号，「结果待确认」记在本机（lockerDeskPending.ts），手牌板刷新核对。
 * 认刷卡用新版共用的 deskCard.ts：滴手牌 = 找到这张牌的柜（同敲柜号回车）；发卡器读卡（F9）是写卡清卡用的，走柜锁桥，不是找柜。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { Navigate } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  CABINET_TIER_LABELS,
  cabinetTierOf,
  DEFAULT_FRONTDESK_RULES,
  isPlaceholderTag,
  TAG_ZONES,
  ZONE_LABELS,
  type BoardTag,
  type FrontdeskBoard,
  type TagException,
  type TagZone,
} from '@shared/frontdesk';
import { UNLOCK_PERMISSIONS } from '@shared/guest-pending';
import { liveLockerStatus, lockerHealth, lockerFaultNote, lockerState, LOCKER_STATE_LABELS } from '@shared/lockers';
import { maskMasterCardUid, MASTER_TAG_OPEN_REASONS, masterTagLabel } from '@shared/master-tags';
import { api, isRejected, notSentAsRejection } from '../../lib/api';
import { PENDING_STORAGE_HELP } from '../../lib/pendingStorage';
import { useLivePoll } from '../../lib/livePoll';
import { serverNowMs, useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, uuid } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { ErpPendingPanel } from '../../components/ErpPendingPanel';
import { useToast } from '../../components/Toast';
import { useErpPending } from '../../lib/erpPending';
import { Kbd, Notice, Skeleton } from '../../components/ui';
import { lockerPending } from '../frontdesk/lockerPending';
import { MasterSwipePendingBanner } from '../frontdesk/MasterSwipePendingBanner';
import { masterPendingOfStore, masterSwipePending, startMasterSwipe, useMasterSwipePending } from '../frontdesk/masterSwipePending';
import { fk, useBoard } from '../frontdesk/queries';
import { readPref, savePref } from './devicePref';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { useDigitPick } from './deskDigitPick';
import { useDeskKeys } from './deskKeys';
import { DeskInput, KeyChip, pressKey, typeIntoInput, useAsk } from './deskKit';
import { PendingReopen } from './deskSideParts';
import { swipePaused } from './deskTagText';
import { FrontdeskTabs } from './FrontdeskTabs';
import { LockerAskPanel, useReasonAsk } from './lockerDeskAsk';
import { useLockerHardware, type ControllerView } from './lockerDeskHardware';
import {
  afterText,
  countStates,
  countTiers,
  filterLabel,
  idleFirst,
  JUST_MS,
  LOCKER_FILTERS,
  LOCKER_TIER_FILTERS,
  PHONE_FILTER_LABELS,
  PHONE_FILTERS,
  PHONE_ZONE,
  phoneMatches,
  REASONS,
  resolveQuery,
  TAG_OP_LABELS,
  tagOpVerb,
  tagOpDone,
  tagOpRequest,
  zoneKeyOf,
  zonesOf,
  zoneTags,
  zoneTitle,
  type LockerFilter,
  type LockerTierFilter,
  type PhoneFilter,
  type TagOp,
  type ZoneKey,
} from './lockerDeskModel';
import { PICK_AGAIN, useLockerPick } from './lockerDeskPick';
import { canResend, lockerDeskPending, ofStore, resendable, useLockerDeskPending, type LockerDeskPending } from './lockerDeskPending';
import { CleanBox, EncoderBox, LockerCard, LockerDetail, PhoneCard, PhoneDetail, RecentBox, RulesBox, STATE_STYLE, TagPendingPanel, TaigeSyncBox, type Act, type Recent } from './lockerDeskSide';
import { LockerTriagePanel, type TriageTab } from './lockerDeskTriage';
import { buildOffShelfGroups, buildRecoveredList, classifyTriageScan, manualRepairGroups, resolveHardwareFault, type TriageScanEntry } from './lockerDeskTriageModel';
import { ASK_TAGS, NEED_TAGS } from './tagPoolAccess';
import { sendTagServiceOp } from './tagServicePending';
import { autoFocusField } from '../../lib/keysMode';

const exKey = ['frontdesk', 'tag-exceptions'] as const;
const sexText = (z: TagZone) => ZONE_LABELS[z].title;
const IDLE_SORT_PREF = 'yuzu.lockers.idleSort';

export function LockerDeskPage() {
  const can = useCan();
  // 店主 2026-12-27：柜况页仅限前厅部、总经办、技术支持部与总裁（frontdesk.lockers）进入
  if (!can('frontdesk.lockers')) return <Navigate to="/crm" replace />;
  return <LockerDesk />;
}

function LockerDesk() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const storeId = session.store.id;
  const canLock = can('frontdesk.operate');
  const canTags = can('frontdesk.tags');
  const canLockers = can('frontdesk.lockers');
  /** 解锁：前厅部负责人及以上，和维护手牌池的（店主 2026-12-27 GP4） */
  const canUnlock = UNLOCK_PERMISSIONS.some((p) => can(p));
  const inputRef = useRef<HTMLInputElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const kit = useAsk(inputRef);
  const [msg, setMsg] = useState<CardMessage | null>(null);
  const no = (title: string, body?: string) => {
    setMsg({ tone: 'warn', text: body ? `${title}：${body}` : title });
    toast({ tone: 'info', title, body });
  };
  const ra = useReasonAsk(kit, (t) => no(t));

  const boardQ = useBoard();
  const tags = useMemo(() => (boardQ.data?.tags ?? []).filter((t) => !isPlaceholderTag(t.code)), [boardQ.data]); // 离场占位牌（1205-11）不是柜子
  const boardRef = useRef<BoardTag[]>(tags);
  boardRef.current = tags;
  const exQ = useQuery({ queryKey: exKey, queryFn: () => api.get<{ tags: TagException[] }>('/api/frontdesk/tag-exceptions') });
  useLivePoll(
    async (isLive) => {
      if (isLive()) await exQ.refetch({ cancelRefetch: false });
    },
    [],
    { intervalMs: 30_000 },
  );
  const ctlQ = useQuery({ queryKey: ['lockers', 'controller'], queryFn: () => api.get<ControllerView>('/api/lockers/controller'), staleTime: 60_000 });
  const ctl = ctlQ.data ?? null;
  const now = useServerNow(boardQ.data?.serverTime, 10_000);
  // 轮询间隔内敲牌号不反复重排全店清单，实际滴卡时另取门店当前时刻。
  const tick = Math.floor(now / 10_000) * 10_000;

  // ── 分区、筛选、选中 ──
  const [sex, setSex] = useState<TagZone>('male');
  const [zone, setZone] = useState<ZoneKey | null>(null);
  const zones = useMemo(() => [...zonesOf(tags, sex), PHONE_ZONE], [tags, sex]);
  /** 手牌板取到了、这边（男宾 / 女宾）一个柜子都没有：左栏写清楚，不自己落到手机柜页签（点手机柜页签照样能看） */
  const noLockers = !!boardQ.data && zones.length === 1 && zone !== PHONE_ZONE;
  const cur = noLockers ? null : zone && zones.includes(zone) ? zone : zones[0]!;
  const isPhone = cur === PHONE_ZONE;
  const [filter, setFilter] = useState<LockerFilter>('all');
  const [tierFilter, setTierFilter] = useState<LockerTierFilter>('all');
  const [subFilter, setSubFilter] = useState<'none' | 'cleaning' | 'fault' | 'consumption'>('none');
  const [pfilter, setPfilter] = useState<PhoneFilter>('all');
  const inZone = useMemo(() => (!cur || isPhone ? [] : zoneTags(tags, cur)), [tags, cur, isPhone]);
  // 8.3.36 I10：闲置最久的排前面（推荐先发空得最久的）；本机记着，下次打开照旧
  const [idleSort, setIdleSort] = useState(() => readPref(IDLE_SORT_PREF) === '1');
  const parity = boardQ.data?.rules.cabinetParity ?? DEFAULT_FRONTDESK_RULES.cabinetParity;
  const zoneTierCounts = useMemo(() => countTiers(inZone, parity), [inZone, parity]);
  const hasTierChips = zoneTierCounts.upper + zoneTierCounts.lower + zoneTierCounts.full > 0;
  const [text, setText] = useState('');
  const [recent, setRecent] = useState<Recent[]>([]);
  const say = (r: Omit<Recent, 'at'>) => {
    setRecent((l) => [{ ...r, at: Date.now() }, ...l].slice(0, 6));
    setMsg(null);
    toast({ tone: r.tone === 'ok' ? 'success' : r.tone === 'warn' ? 'info' : 'error', title: r.title, body: r.body });
  };

  // ── 锁定、报修、暂停：没有操作编号的「结果待确认」（本机记着，手牌板刷新核对） ──
  const staffId = session.staff.id;
  const pend = useLockerDeskPending(storeId);
  const masterPend = useMasterSwipePending(storeId);
  const cleanPend = useErpPending(['locker_clean']);
  const myPending = () => ofStore(lockerDeskPending.list(), storeId);
  const myMasterPending = () => masterPendingOfStore(masterSwipePending.list(), storeId);
  const [pendHidden, setPendHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  const blocked = () => {
    if (cleanPend.length) {
      no('先处理右栏「结果待确认」的衣柜清洁刷新', '可查结果、按原内容重提或确认作废；处理完之前不能继续刷新清洁状态');
      return true;
    }
    if (!myPending().length && !myMasterPending().length) return false;
    setPendHidden(false);
    no('先处理右下「结果待确认」那一笔', '查回、按原内容重提，或核对过了点「已核对」；处理完之前柜子上不能做别的写操作');
    return true;
  };
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: fk.board });
    void qc.invalidateQueries({ queryKey: exKey });
  };
  /** 手牌板在这一笔之后取回来、柜子已经是要的样子：按做成了算，去掉 */
  const settle = (fresh: readonly BoardTag[], fetchedAt: number, report: boolean) => {
    for (const p of myPending()) {
      const t = fresh.find((x) => x.id === p.tagId);
      if (fetchedAt <= Date.parse(p.at) || !t) continue;
      if (tagOpDone(p.op, t)) {
        lockerDeskPending.remove(p.id);
        say({ title: `核对过了：${TAG_OP_LABELS[p.op]} ${p.code} 已经生效`, body: afterText(t), code: p.code, tone: 'ok' });
      } else if (report) {
        say({ title: `查回：${p.code} 还没${tagOpVerb(p.op)}`, body: '不能断定没生效（可能还在路上）；可以按原内容重提，或核对过了点「已核对」', code: p.code, tone: 'warn' });
      }
    }
  };
  useEffect(() => {
    if (boardQ.data && pend.length) settle(boardQ.data.tags, boardQ.dataUpdatedAt, false);
  }, [boardQ.dataUpdatedAt]); // eslint-disable-line react-hooks/exhaustive-deps

  /** 写之前先把这一笔改进手牌板（不等下一次取数），紧接着再按也认得 */
  const patchTag = (id: number, op: TagOp, reason: string) =>
    // 直接放：调它的三处写完都接着 refresh()，重取会取消在路上的那次
    qc.setQueryData<FrontdeskBoard>(fk.board, (b) =>
      b
        ? {
            ...b,
            tags: b.tags.map((t) =>
              t.id !== id
                ? t
                : op === 'lock'
                  ? { ...t, locked: true, lockReason: reason }
                  : op === 'unlock'
                    ? { ...t, locked: false, lockReason: null }
                    : { ...t, serviceStatus: op === 'repair' ? 'repair' : op === 'pause' ? 'paused' : 'normal', serviceNote: op === 'repair' || op === 'pause' ? reason : null },
            ),
          }
        : b,
    );
  const okText = (op: TagOp, t: BoardTag, reason: string): { title: string; body: string } => {
    // 从刚改过的手牌板（patchTag）里取：boardRef 要等下一次画才更新，照它写的话解开了还说「还锁定了，发卡台照旧不发」（试营业前排查，2026-12-31）
    const after = qc.getQueryData<FrontdeskBoard>(fk.board)?.tags.find((x) => x.id === t.id) ?? t;
    if (op === 'lock') return { title: `${t.code} 锁定了（${reason}）`, body: '发卡台不会发它；解锁再按 Enter' };
    if (op === 'repair') return { title: `${t.code} 报修了（${reason}）`, body: '修好前发卡台不发；修好了按 F3。推给工程部：暂未开放' };
    if (op === 'pause') return { title: `${t.code} 暂停使用（${reason}）`, body: '发卡台不发；恢复再按 F4' };
    return { title: `${t.code} ${tagOpVerb(op)}了（${reason}）`, body: afterText(after) };
  };
  const doTagOp = async (op: TagOp, t: BoardTag, reason: string) => {
    const req = tagOpRequest(op, t.id, reason);
    const p: LockerDeskPending = { id: uuid(), storeId, staffId, staffName: session.staff.displayName.slice(0, 40), tagId: t.id, code: t.code, op, reason, at: new Date().toISOString() };
    if (!lockerDeskPending.add(p)) return say({ title: `没有${tagOpVerb(op)} ${t.code}`, body: PENDING_STORAGE_HELP, code: t.code, tone: 'error' });
    setBusy(true);
    try {
      await api.post(req.url, req.body);
      lockerDeskPending.remove(p.id);
      patchTag(t.id, op, reason);
      say({ ...okText(op, t, reason), code: t.code, tone: 'ok' });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        lockerDeskPending.remove(p.id);
        say({ title: `${t.code} 没${tagOpVerb(op)}`, body: e.message, code: t.code, tone: 'error' });
      } else {
        setPendHidden(false);
        say({ title: `结果待确认：${TAG_OP_LABELS[op]} ${t.code}`, body: '网络断了，没收到结果；手牌板刷新后自动核对。查回、按原内容重提都在右下', code: t.code, tone: 'warn' });
      }
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const resend = async (shown: LockerDeskPending) => {
    if (busy) return;
    // 重提发的是页面内存里记下的原件，不用本机记录（谁都能改）里的内容；对不上就不重提（Codex 安全审查第 5 轮）
    const p = myPending().some((x) => x.id === shown.id) ? resendable(shown, staffId) : null;
    if (!p) return no('这一笔不能在这里按原内容重提', '只有这个页面这次打开以后你自己记的、内容没被改过的才能重提；先查回，核对过柜子点「已核对」，要改柜子再重新做一遍');
    // 只重提自己记的、本机记录里格式对的那一笔；按记下的「哪一项、哪个柜、原因」重新生成请求，柜号要和手牌板上这个柜对得上
    const now = tags.find((x) => x.id === p.tagId);
    if (!now || now.code !== p.code) return no(`对不上柜子：${p.code}`, '手牌板上找不到这个柜，或柜号变了；核对过柜子点「已核对」');
    const req = tagOpRequest(p.op, p.tagId, p.reason, p.expectedVersion);
    setBusy(true);
    lockerDeskPending.touch(p.id, new Date().toISOString());
    try {
      await api.post(req.url, req.body, { pendingRetry: true });
      lockerDeskPending.remove(p.id);
      say({ title: `按原内容重提：${TAG_OP_LABELS[p.op]} ${p.code} 做成了`, body: `原因：${p.reason}`, code: p.code, tone: 'ok' });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        // 重提被明确拒绝（或这次没发出去）：不能断定上一笔不会生效（AGENTS「原样重提被明确拒绝时同样不能断定」，Codex 审查 849d2e8）。
        // 只有在这一笔之后取回的手牌板上柜子已经是要的样子，才按做成了去掉；别的（取板失败、还没变）都留着，等核对或「已核对」
        const r = await boardQ.refetch();
        const fresh = r.data && r.dataUpdatedAt > Date.parse(p.at) ? r.data : null;
        const t = fresh?.tags.find((x) => x.id === p.tagId);
        if (t && tagOpDone(p.op, t)) {
          lockerDeskPending.remove(p.id);
          say({ title: `核对过了：${TAG_OP_LABELS[p.op]} ${p.code} 已经生效`, body: afterText(t), code: p.code, tone: 'ok' });
        } else
          say({
            title: `重提没做成：${TAG_OP_LABELS[p.op]} ${p.code}`,
            body: `${e.message}。不能断定上一笔没生效（这几项还没有操作编号，作废登记暂未开放）：这一笔留着，核对过柜子再点「已核对」`,
            code: p.code,
            tone: 'warn',
          });
      } else say({ title: `重提还是没收到结果：${TAG_OP_LABELS[p.op]} ${p.code}`, body: '这一笔留着，手牌板刷新后自动核对', code: p.code, tone: 'warn' });
    } finally {
      setBusy(false);
      refresh();
    }
  };
  const checkBack = async () => {
    const r = await boardQ.refetch();
    if (r.data) settle(r.data.tags, r.dataUpdatedAt, true);
  };

  // ── 柜锁：开柜、发卡器、手机柜 ──
  /** 去服务端重新取一次手牌板，再看这张牌此刻有没有客人；取不回来给 undefined */
  const freshTag = async (id: number) => {
    setMsg({ tone: 'ok', text: '再取一次手牌板，看客人还在不在用……' });
    const r = await boardQ.refetch();
    return r.isError || !r.data ? undefined : (r.data.tags.find((t) => t.id === id) ?? null);
  };
  const hw = useLockerHardware({
    kit,
    askReason: ra.askReason,
    say,
    no,
    storeId,
    staffName: session.staff.displayName,
    canTags,
    canLockers,
    controller: ctl,
    liveTag: (id) => boardRef.current.find((t) => t.id === id) ?? null,
    freshTag,
    liveCode: (code) => boardRef.current.find((t) => t.code === code) ?? null,
    blocked,
    phoneOn: isPhone,
  });
  const phones = hw.phones ?? [];
  const phoneList = phones.filter((s) => phoneMatches(s, pfilter));
  const phonePick = useLockerPick(phoneList.map((s) => s.no));
  const setSelNo = phonePick.set;
  const selPhone = phoneList[phonePick.row] ?? null;
  const holding = useMemo(() => new Map(phones.filter((s) => s.holder).map((s) => [s.holder!.code, s.no])), [phones]);
  const syncEnabled = hw.syncOverview?.enabled ?? ctl?.canSync ?? tags.some((t) => !!t.lockerReport);
  // 页面断网后轮询不再成功，旧快照也必须到期。
  const syncByTagId = useMemo(
    () =>
      new Map(
        (hw.syncOverview?.items ?? []).map((item) => {
          const status = liveLockerStatus(lockerHealth(syncEnabled, item, tick));
          return [item.tagId, status === item.remoteRunStatus ? item : { ...item, remoteRunStatus: status, issues: item.issues.filter((issue) => issue !== 'hardware_fault') }];
        }),
      ),
    [hw.syncOverview, syncEnabled, tick],
  );
  const [triageOpen, setTriageOpen] = useState(false);
  const [triageTab, setTriageTab] = useState<TriageTab>('off_shelf');
  const [triageScans, setTriageScans] = useState<TriageScanEntry[]>([]);
  const offShelfGroups = useMemo(() => buildOffShelfGroups(tags, syncByTagId, tick, syncEnabled), [tags, syncByTagId, tick, syncEnabled]);
  const manualGroups = useMemo(() => manualRepairGroups(tags, syncByTagId, tick, syncEnabled), [tags, syncByTagId, tick, syncEnabled]);
  const [restoreResults, setRestoreResults] = useState<string[]>([]);
  const offShelfCount = useMemo(() => offShelfGroups.reduce((s, g) => s + g.items.length, 0), [offShelfGroups]);
  const recoveredList = useMemo(() => buildRecoveredList(tags, syncByTagId, tick, syncEnabled), [tags, syncByTagId, tick, syncEnabled]);
  const zoneDirtyTags = useMemo(() => inZone.filter((t) => !t.visit && Boolean(syncByTagId.get(t.id)?.needsCleaning)), [inZone, syncByTagId]);
  const zoneFaultCount = useMemo(() => inZone.filter((t) => Boolean(syncByTagId.get(t.id)?.remoteRunStatus && syncByTagId.get(t.id)?.remoteRunStatus !== 'ok')).length, [inZone, syncByTagId]);
  const zoneConsumptionCount = useMemo(
    () => inZone.filter((t) => Boolean(t.visit && (syncByTagId.get(t.id)?.desiredMode === 'consumption' || syncByTagId.get(t.id)?.remoteMode === 'consumption'))).length,
    [inZone, syncByTagId],
  );
  const list = useMemo(() => {
    const byState = filter === 'all' ? inZone : inZone.filter((t) => lockerState(t) === filter);
    const byTier = tierFilter === 'all' ? byState : byState.filter((t) => cabinetTierOf(t, parity) === tierFilter);
    const bySub =
      subFilter === 'cleaning'
        ? byTier.filter((t) => !t.visit && Boolean(syncByTagId.get(t.id)?.needsCleaning))
        : subFilter === 'consumption'
          ? byTier.filter((t) => Boolean(t.visit && (syncByTagId.get(t.id)?.desiredMode === 'consumption' || syncByTagId.get(t.id)?.remoteMode === 'consumption')))
          : subFilter === 'fault'
            ? byTier.filter((t) => {
                const st = syncByTagId.get(t.id);
                return Boolean((st?.remoteRunStatus && st.remoteRunStatus !== 'ok') || st?.issues.length);
              })
            : byTier;
    return idleSort ? idleFirst(bySub, now) : bySub;
  }, [inZone, filter, tierFilter, subFilter, syncByTagId, parity, idleSort, now]);
  const tagPick = useLockerPick(list.map((t) => t.code));
  const setSelCode = tagPick.set;
  const sel = list[tagPick.row] ?? null;

  // ── 找柜子、换区 ──
  const goTo = (t: BoardTag) => {
    setSex(t.zone);
    setZone(zoneKeyOf(t));
    setFilter('all');
    setTierFilter('all');
    setSubFilter('none');
    setSelCode(t.code);
  };
  const turnZone = (d: number) => {
    const i = cur ? zones.indexOf(cur) : -1;
    setZone(zones[(i + d + zones.length) % zones.length]!);
    setFilter('all');
    setTierFilter('all');
    setSubFilter('none');
    setPfilter('all');
    setSelCode(null);
    setSelNo(null);
  };
  /** F8 换男宾 / 女宾（有儿童区的店轮到儿童） */
  const sexes = useMemo(() => TAG_ZONES.filter((z) => tags.some((t) => t.zone === z)), [tags]);
  const nextSex = sexes[(sexes.indexOf(sex) + 1) % Math.max(1, sexes.length)] ?? sex;
  const noLockersText = !tags.length
    ? { title: '这家店还没有柜子', body: '到后台「手牌」建牌（柜号就是手牌号）；接了手机柜的点「手机柜」页签看' }
    : { title: `${sexText(sex)}没有柜子`, body: `按 F8 看${sexText(nextSex)}` };
  const turnSex = () => {
    const next = nextSex;
    setSex(next);
    setZone(null);
    setFilter('all');
    setTierFilter('all');
    setSubFilter('none');
    setSelCode(null);
    setMsg({ tone: 'ok', text: `换到${sexText(next)}柜` });
  };
  const turnFilter = () => {
    if (isPhone) {
      setPfilter(PHONE_FILTERS[(PHONE_FILTERS.indexOf(pfilter) + 1) % PHONE_FILTERS.length]!);
      setSelNo(null);
    } else {
      setFilter(LOCKER_FILTERS[(LOCKER_FILTERS.indexOf(filter) + 1) % LOCKER_FILTERS.length]!);
      setSelCode(null);
    }
  };
  const query = (raw: string) => {
    const r = resolveQuery(raw, { tags, sex, phones: hw.phones });
    if (r.kind === 'tag') {
      goTo(r.tag);
      return setMsg({ tone: 'ok', text: `找到 ${r.tag.code}：${zoneTitle(zoneKeyOf(r.tag))}，${LOCKER_STATE_LABELS[lockerState(r.tag)]}` });
    }
    if (r.kind === 'zone') {
      setSex(r.sex);
      setZone(r.zone);
      setFilter('all');
      setTierFilter('all');
      setSubFilter('none');
      setSelCode(null);
      return setMsg({ tone: 'ok', text: `换到${zoneTitle(r.zone)}` });
    }
    if (r.kind === 'phone') {
      setZone(PHONE_ZONE);
      setPfilter('all');
      setSelNo(r.no);
      return setMsg({ tone: 'ok', text: r.no ? `找到手机柜 ${r.no}` : '换到手机柜' });
    }
    if (r.kind === 'clear') return void hw.clearCard();
    no(r.text);
  };

  // ── 柜子上的动作 ──
  const actMain = async (t: BoardTag) => {
    const s = lockerState(t);
    if (s === 'in_use') return no(`${t.code} 在用（客人拿着这张手牌）`, '要锁，先在发卡台给客人换牌并勾「锁定原手牌」');
    if (s === 'inactive') return no(`${t.code} 停用了`, '停用的柜在后台「手牌」启用');
    if (t.locked) {
      if (!canUnlock) return no('解锁归前厅部负责人及以上', '请前厅部负责人用自己的账号来解锁');
      if (blocked() || busy) return;
      const reason = await ra.askReason({ title: `解锁 ${t.code}`, pre: `锁的原因：${t.lockReason || '没写原因'}。`, options: REASONS.unlock });
      if (reason !== null) await doTagOp('unlock', t, reason);
      return;
    }
    if (!canLock) return no('锁定要「接待发牌」权限');
    if (blocked() || busy) return;
    const reason = await ra.askReason({ title: `锁定 ${t.code}`, pre: s === 'repair' || s === 'paused' ? `现在${LOCKER_STATE_LABELS[s]}。` : undefined, options: REASONS.lock });
    if (reason === null) return;
    if (boardRef.current.find((x) => x.id === t.id)?.visit) return no(`${t.code} 刚刚发出去了，没有锁`, '在用的柜不能锁');
    await doTagOp('lock', t, reason);
  };
  const actRepair = async (t: BoardTag) => {
    const s = lockerState(t);
    if (s === 'in_use') return no(`${t.code} 在用，客人退牌以后再报修`);
    if (!canTags) return no(`报修、修好了${NEED_TAGS}`, ASK_TAGS);
    if (blocked() || busy) return;
    if (t.serviceStatus === 'repair') {
      const reason = await ra.askReason({ title: `修好了 · ${t.code}`, pre: `报修原因：${t.serviceNote || '没写'}。`, options: REASONS.fixed });
      if (reason !== null) await doTagOp('fixed', t, reason);
      return;
    }
    const reason = await ra.askReason({
      title: `报修 ${t.code}`,
      pre: t.serviceStatus === 'paused' ? `现在暂停使用（${t.serviceNote || '没写'}），报修以后改成维修中。` : undefined,
      options: REASONS.repair,
    });
    if (reason !== null) await doTagOp('repair', t, reason);
  };
  const actPause = async (t: BoardTag) => {
    const s = lockerState(t);
    if (s === 'in_use') return no(`${t.code} 在用，客人退牌以后再暂停`);
    if (s === 'inactive') return no(`${t.code} 停用了`, '停用的柜在后台「手牌」启用');
    if (t.serviceStatus === 'repair') return no(`${t.code} 在维修`, '修好了（F3）再暂停');
    if (!canTags) return no(`暂停、恢复${NEED_TAGS}`, ASK_TAGS);
    if (blocked() || busy) return;
    if (t.serviceStatus === 'paused') {
      const reason = await ra.askReason({ title: `恢复 ${t.code}`, pre: `暂停的原因：${t.serviceNote || '没写'}。`, options: REASONS.resume });
      if (reason !== null) await doTagOp('resume', t, reason);
      return;
    }
    const reason = await ra.askReason({ title: `暂停使用 ${t.code}`, options: REASONS.pause });
    if (reason !== null) await doTagOp('pause', t, reason);
  };

  const runKey = (key: string) => {
    if (key === 'F8') return turnSex();
    if (key === 'F9') return void hw.readCard();
    if (key === 'F12') return turnFilter();
    if (key === 'F6') return no('本区一键开空柜打扫：暂未开放', '现在可以选中一个空柜按 F5 开（接了柜锁控制器才行）');
    if (key === 'F7') {
      if (isPhone || !cur) return no('手机柜页签不用刷新打扫状态', '切到普通柜或 VIP 柜分区再按 F7');
      return void hw.cleanZoneLockers(zoneTitle(cur), zoneDirtyTags);
    }
    if (isPhone) {
      if (key !== 'Enter' && key !== 'F5') return no(`${key} 在手机柜页签没有用`, '手机柜只有 Enter 释放、F5 远程开');
      if (!ctl?.canSelect) return no('这家店还没有接手机柜（自选柜）的锁');
      if (!selPhone) return phoneList.length ? no(...PICK_AGAIN) : no('先选一个手机柜：输柜号（P012），或用方向键选');
      return void (key === 'Enter' ? hw.phoneRelease(selPhone) : hw.phoneOpen(selPhone));
    }
    if (!['Enter', 'F3', 'F4', 'F5', 'F10'].includes(key)) return no(`${key} 在这一页没有用`, '看底下的快捷键');
    if (noLockers) return no(noLockersText.title, noLockersText.body);
    if (!sel) return list.length ? no(...PICK_AGAIN) : no('先选一个柜子：输柜号，或用方向键选');
    if (key === 'Enter') return void actMain(sel);
    if (key === 'F3') return void actRepair(sel);
    if (key === 'F4') return void actPause(sel);
    if (key === 'F5') return void hw.openLocker(sel);
    return void hw.writeCard(sel);
  };
  const runTriageScan = (raw: string) => {
    const entry = classifyTriageScan(raw, boardRef.current, syncByTagId, serverNowMs(), syncEnabled);
    setTriageScans((prev) => [entry, ...prev].slice(0, 100));
    setMsg({ tone: entry.verdict === 'ok' ? 'ok' : entry.verdict === 'fault_active' || entry.verdict === 'unknown' ? 'error' : 'warn', text: `${entry.headline}（${entry.detail}）` });
    const matched = entry.tagId ? boardRef.current.find((x) => x.id === entry.tagId) : null;
    if (matched) goTo(matched);
    return entry.verdict !== 'unknown';
  };
  const batchMarkRepair = async (targets: readonly BoardTag[], sourceLabel: string) => {
    if (!canTags) return no(`批量标为待修${NEED_TAGS}`, ASK_TAGS);
    if (blocked() || busy || !targets.length) return;
    const ok = await kit.askFor({
      title: `批量标为维修中（${targets.length} 个）`,
      prompt: `确认将「${sourceLabel}」共 ${targets.length} 个空闲异常手牌批量标为维修中吗？标记后发卡台不再发放，请同步把物理手牌抽入待修盒。`,
      options: [
        { label: `确认批量标为维修中（${targets.length} 个）`, sub: '修好后硬件恢复正常会自动进入「已修好待上架」清单', value: 'yes' },
        { label: '先不标', value: 'no' },
      ],
    });
    if (ok !== 'yes') return;
    setBusy(true);
    let done = 0;
    const failed: string[] = [];
    let halted: string | null = null;
    try {
      for (const t of targets) {
        const fault = resolveHardwareFault(t, syncByTagId.get(t.id), serverNowMs(), syncEnabled);
        if (!fault) {
          failed.push(`${t.code}（请重新核对锁况）`);
          continue;
        }
        const note = lockerFaultNote('triage', fault === 'comm_fault' ? 'comm_fault' : 'lock_fault', '已下架待修');
        const res = await sendTagServiceOp({ storeId, staffId, staffName: session.staff.displayName, tagId: t.id, code: t.code, op: 'repair', reason: note, expectedVersion: 'normal' });
        if (res.outcome === 'ok') {
          done += 1;
          patchTag(t.id, 'repair', note);
        } else if (res.outcome === 'rejected') {
          failed.push(`${t.code}（${res.message}）`);
        } else {
          // 存储失败、已有未决记录、或超时/5xx 不确定：立即停止本批后续写入并保留待确认记录
          if (res.outcome === 'uncertain') setPendHidden(false);
          halted = `${t.code}：${res.message}`;
          break;
        }
      }
      refresh();
      if (halted) {
        say({
          title: `已标 ${done} 个待修，批处理暂停（结果待确认）`,
          body: `${halted}。未决记录已留在右下，手牌板刷新后自动核对，请处理完再继续`,
          code: null,
          tone: 'warn',
        });
      } else {
        say({
          title: failed.length ? `已标 ${done} 个待修，${failed.length} 个被拒绝` : `已将 ${done} 个红牌批量标为维修中`,
          body: failed.length ? `被拒绝：${failed.slice(0, 6).join('；')}${failed.length > 6 ? ' 等' : ''}` : '请确认对应物理手牌已从发卡架抽入待修盒',
          code: null,
          tone: failed.length ? 'warn' : 'ok',
        });
      }
    } finally {
      setBusy(false);
    }
  };
  const batchRestoreTags = async (targets: readonly BoardTag[], manualZone?: string) => {
    if (!canTags) return no(`恢复上架${NEED_TAGS}`, ASK_TAGS);
    if (blocked() || busy || !targets.length) return;
    const ok = await kit.askFor({
      title: `恢复上架（${targets.length} 个）`,
      prompt: manualZone
        ? `${zoneTitle(manualZone)} · ${targets
            .slice(0, 6)
            .map((t) => t.code)
            .join('、')}${targets.length > 6 ? ' 等' : ''}，已逐柜验收并试锁，确认恢复可用？`
        : `确认将 ${targets.length} 个硬件已恢复正常的手牌恢复为「可用」吗？恢复后请同步从待修盒放回发卡架。`,
      options: [
        { label: `确认恢复可用（${targets.length} 个）`, sub: '恢复后发卡台即可正常发牌', value: 'yes' },
        { label: '先不恢复', value: 'no' },
      ],
    });
    if (ok !== 'yes') return;
    setBusy(true);
    let done = 0;
    const failed: string[] = [];
    let halted: string | null = null;
    const results: string[] = [];
    setRestoreResults([]);
    try {
      for (const t of targets) {
        if (halted) {
          results.push(`${t.code} 未提交`);
          continue;
        }
        const op = t.serviceStatus === 'repair' ? 'fixed' : 'resume';
        const note = manualZone ? '人工报修已逐柜验收并试锁，恢复上架' : '泰格柜锁已恢复正常，重新上架';
        if (!t.serviceVersion) {
          failed.push(t.code);
          results.push(`${t.code} 请刷新后重新核对报修记录`);
          continue;
        }
        const res = await sendTagServiceOp({ storeId, staffId, staffName: session.staff.displayName, tagId: t.id, code: t.code, op, reason: note, expectedVersion: t.serviceVersion });
        if (res.outcome === 'ok') {
          done += 1;
          patchTag(t.id, op, note);
          results.push(`${t.code} 已恢复`);
        } else if (res.outcome === 'rejected') {
          failed.push(t.code);
          results.push(`${t.code} 未恢复 · ${res.message}`);
        } else {
          const uncertain = res.outcome === 'uncertain';
          if (uncertain) setPendHidden(false);
          halted = `${t.code} ${uncertain ? '结果待确认' : '未提交'} · ${res.message}`;
          results.push(halted);
        }
      }
      setRestoreResults(results);
      refresh();
      say({
        title: `已恢复 ${done} 个${failed.length ? `，${failed.length} 个未恢复` : ''}${halted ? '，批处理暂停' : ''}`,
        body: halted ?? (failed.length ? `请核对 ${failed.join('、')}` : '请将已恢复的手牌放回发卡架'),
        code: null,
        tone: failed.length || halted ? 'warn' : 'ok',
      });
    } finally {
      setBusy(false);
    }
  };
  const enter = () => {
    const raw = text.trim();
    if (raw) {
      setText('');
      if (triageOpen && triageTab === 'scan') {
        runTriageScan(raw);
        return;
      }
      return query(raw);
    }
    if (triageOpen) {
      setMsg({ tone: 'warn', text: triageTab === 'scan' ? '直接连续滴回收手牌，或敲牌号回车分拣（按 Esc 返回柜况）' : '请点清单里的柜号或按钮操作（按 Esc 返回柜况）' });
      return;
    }
    runKey('Enter');
  };
  /** 方向键选柜：左右一个，上下一行（行宽按网格现在排了几列） */
  const moveSel = (key: string) => {
    const [pick, n] = isPhone ? [phonePick, phoneList.length] : [tagPick, list.length];
    // 选中的离开清单了：从它原来那个位置接着选
    if (pick.row < 0) return pick.move(key === 'ArrowRight' || key === 'ArrowDown' ? 1 : -1);
    const cols = gridRef.current ? Math.max(1, getComputedStyle(gridRef.current).gridTemplateColumns.split(' ').length) : 1;
    const d = key === 'ArrowRight' ? 1 : key === 'ArrowLeft' ? -1 : key === 'ArrowDown' ? cols : -cols;
    pick.pick(Math.max(0, Math.min(n - 1, pick.row + d)));
  };

  // ── 认刷卡：滴手牌 = 找到这张牌的柜（同敲柜号回车）；手机柜页签上，这张牌占着手机柜的选中那个手机柜 ──
  /** 刚刚滴卡找到的柜：还选着它时再滴同一张只提示「本次已刷」 */
  const swiped = useRef<string | null>(null);
  const selRef = useRef<string | null>(null);
  selRef.current = isPhone ? (selPhone ? `P:${selPhone.no}` : null) : (sel?.code ?? null);
  const onReader = (m: CardMessage) => {
    setMsg(m);
    toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  };
  /** 确认那几问敲了单个数字先等一下再选：读卡器打卡号的头几个字不能把选项按下去；写原因的数字留在框里，回车才算（deskDigitPick.ts） */
  const digits = useDigitPick(kit, inputRef, ra);
  useDeskCardSwipe<{ text: string; askText: string }>({
    active: !!boardQ.data,
    paused: kit.ask ? swipePaused(kit.ask.title) : null,
    opKey: triageOpen && triageTab === 'scan' ? 'triage:scan' : `${cur}:${selRef.current ?? ''}`,
    isDuplicate: (c) => (triageOpen && triageTab === 'scan' ? false : swiped.current === c && (selRef.current === c || selRef.current === `P:${holding.get(c)}`)),
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digits.forget();
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !(kit.ask.options?.length && /^[1-9]$/.test(x.askText))) kit.onInput(x.askText);
    },
    onTag: (hit) => {
      if (triageOpen && triageTab === 'scan') {
        return runTriageScan(hit.code);
      }
      const t = boardRef.current.find((x) => x.code === hit.code);
      if (!t) {
        onReader({ tone: 'error', text: `没有柜号 ${hit.code}（不在这家店的柜况里）` });
        return false;
      }
      swiped.current = t.code;
      const phoneNo = isPhone ? holding.get(t.code) : undefined;
      if (phoneNo) {
        setPfilter('all');
        setSelNo(phoneNo);
        setMsg({ tone: 'ok', text: `滴卡：手牌 ${t.code} 占着手机柜 ${phoneNo}` });
        return true;
      }
      goTo(t);
      setMsg({ tone: 'ok', text: `滴卡找到 ${t.code}：${zoneTitle(zoneKeyOf(t))}，${LOCKER_STATE_LABELS[lockerState(t)]}` });
      return true;
    },
    onMasterTag: async (hit) => {
      if (!canLock && !canTags) return no('万能卡开柜需要前台操作或维护手牌池权限');
      if (blocked() || busy) return;
      if (!hit.masterTag.active) {
        return no(`万能卡 ${masterTagLabel(hit.masterTag)} 已停用`, '已停用的万能卡不能开启锁柜，请在「万能卡」页签核对');
      }
      const targetCode = isPhone ? selPhone?.no : sel?.code;
      if (!targetCode) {
        return no(`已识别万能卡 ${masterTagLabel(hit.masterTag)}`, '先选中一个要开启的衣物柜、VIP 柜或手机柜，再刷万能卡即可开柜并实时记入独立日志');
      }
      const lockerKind = isPhone ? 'phone' : 'clothes';
      const willHwActuate = isPhone ? !!ctl?.canSelect : !!ctl?.canOpen;
      if (willHwActuate && !canTags) {
        return no(`触发联网柜锁控制器开柜${NEED_TAGS}`, `${ASK_TAGS}。或者在柜锁终端现场刷实体万能卡`);
      }
      const target = isPhone ? null : sel;
      const sure = async () => {
        const yes = await kit.askFor({
          title: `万能卡 ${hit.masterTag.code} 刷开在用的柜 ${targetCode}`,
          prompt: '柜里有客人的东西，请确认客人本人在场或经值班授权后再刷开（全程实时写入万能卡独立日志）。',
          options: [
            { label: '确认刷开在用锁柜', sub: `万能卡 ${masterTagLabel(hit.masterTag)}`, value: 'yes' },
            { label: '先不开', value: 'no' },
          ],
          settle: true,
        });
        if (yes !== 'yes') say({ title: `取消万能卡开柜：${targetCode}`, code: targetCode, tone: 'warn' });
        return yes === 'yes';
      };
      if (target?.visit && !(await sure())) return;
      const reason = await ra.askReason({
        title: `万能卡 ${hit.masterTag.code} 开启 ${targetCode}`,
        pre: `权限：全部锁柜 · 芯片号 ${maskMasterCardUid(hit.cardUid) ?? '—'}。`,
        options: [...MASTER_TAG_OPEN_REASONS],
      });
      if (reason === null) return;
      setBusy(true);
      try {
        // 写原因这一会儿发卡台可能刚把它发给客人（内测复盘，2027-01-01）：重新取一次手牌板，换成有客人的了就补问一遍
        if (target) {
          const now = await freshTag(target.id);
          if (now === undefined) return say({ title: `没有开 ${targetCode}：取不回最新的手牌板`, body: '看不准柜里有没有客人的东西，没有开；网络好了再刷一次万能卡', code: targetCode, tone: 'error' });
          if (now?.visit && now.visit.id !== target.visit?.id && !(await sure())) return;
        }
        const outcome = await startMasterSwipe({
          storeId,
          staffId,
          staffName: session.staff.displayName,
          masterTagId: hit.masterTag.id,
          masterLabel: masterTagLabel(hit.masterTag),
          cardUid: hit.cardUid,
          lockerCode: targetCode,
          lockerKind,
          source: 'reader',
          reason,
        });
        if (outcome.outcome === 'settled') {
          const res = outcome.result;
          void qc.invalidateQueries({ queryKey: ['frontdesk', 'master-tags'] });
          say({
            title: res.opened ? `万能卡 ${hit.masterTag.code} 已开 ${targetCode}` : `万能卡开柜未成功：${targetCode}`,
            body: `${res.message}（已实时记入万能卡独立日志）`,
            code: isPhone ? null : targetCode,
            tone: res.opened ? 'ok' : res.uncertain ? 'warn' : 'error',
          });
        } else if (outcome.outcome === 'rejected') {
          say({ title: `万能卡开柜失败：${targetCode}`, body: outcome.message, code: isPhone ? null : targetCode, tone: 'error' });
        } else {
          setPendHidden(false);
          say({
            title: `结果待确认：万能卡开柜 ${targetCode}`,
            body: `${outcome.message}；已保留原操作编号，请在右下「查回结果」或「原样重提」`,
            code: isPhone ? null : targetCode,
            tone: 'warn',
          });
        }
      } finally {
        setBusy(false);
      }
    },
    onMessage: onReader,
  });
  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (!kit.ask) return;
    if (e.key === 'Tab') {
      // 问着的时候光标不离开这个框（同框外按 Tab）
      e.preventDefault();
      return no('先完成右下这一步，或按 Esc 返回');
    }
    digits.onInputKey(e);
  };

  // 全页按键（照 demo）：直接敲字就进输入框；Enter 锁 / 解锁（敲了字是找柜）；F3–F12；方向键选柜；Tab 换区；Esc 一层层退
  useDeskKeys(kit, inputRef, {
    digits,
    fkey: (key) => {
      if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
      return runKey(key);
    },
    first: (e) => {
      if (!kit.ask || e.target === inputRef.current || e.key !== 'Tab') return false;
      e.preventDefault();
      no('先完成右下这一步，或按 Esc 返回');
      return true;
    },
    key: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        enter();
      } else if (e.key === 'Escape') {
        if ((pend.length || masterPend.length) && !pendHidden) setPendHidden(true);
        else if (text) setText('');
        else if (triageOpen) setTriageOpen(false);
        else if (filter !== 'all' || tierFilter !== 'all' || subFilter !== 'none' || pfilter !== 'all') {
          setFilter('all');
          setTierFilter('all');
          setSubFilter('none');
          setPfilter('all');
        } else setMsg(null);
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnZone(e.shiftKey ? -1 : 1);
      } else if (e.key.startsWith('Arrow') && !text) {
        e.preventDefault();
        moveSel(e.key);
      } else typeIntoInput(e, inputRef, setText, 40);
    },
  });
  const selKey = isPhone ? selPhone?.no : sel?.code;
  useEffect(() => {
    if (selKey) gridRef.current?.querySelector(`[data-selected="true"]`)?.scrollIntoView({ block: 'nearest' });
  }, [selKey, cur]);

  // ── 画 ──
  const total = useMemo(() => countStates(tags), [tags]);
  const zoneCounts = useMemo(() => countStates(inZone), [inZone]);
  const exOf = useMemo(() => new Map((exQ.data?.tags ?? []).map((x) => [x.tagId, x])), [exQ.data]);
  const freshAt = Date.now() - JUST_MS;
  const justCodes = new Set(recent.filter((r) => r.at > freshAt && r.code).map((r) => r.code!));
  const issues = phones.filter((s) => s.issue).length;
  const totalDirtyCount = hw.syncOverview?.summary.needsCleaning ?? 0;
  const tagActs = (t: BoardTag): Act[] => {
    const s = lockerState(t);
    const busyUse = s === 'in_use' ? '客人在用' : '';
    const acts: Act[] = [
      { key: 'Enter', name: t.locked ? '解锁' : '锁定', why: busyUse || (s === 'inactive' ? '停用了' : t.locked ? (canUnlock ? '' : '要前厅部负责人及以上') : canLock ? '' : '要前台权限') },
      { key: 'F3', name: t.serviceStatus === 'repair' ? '修好了' : '报修', why: busyUse || (canTags ? '' : NEED_TAGS) },
      {
        key: 'F4',
        name: t.serviceStatus === 'paused' ? '恢复使用' : '暂停使用',
        why: busyUse || (s === 'inactive' ? '停用了' : t.serviceStatus === 'repair' ? '先修好' : canTags ? '' : NEED_TAGS),
      },
      { key: 'F5', name: s === 'in_use' ? '开在用的柜（要再确认）' : '开柜', why: !ctl?.canOpen ? '没接柜锁控制器' : canLockers ? '' : '要柜况与远程开柜权限' },
      { key: 'F7', name: `本区打扫完（${zoneDirtyTags.length}）`, why: !canLockers ? '要柜况权限' : zoneDirtyTags.length === 0 ? '本区无待打扫' : '' },
    ];
    if (ctl?.canCard) {
      acts.push({ key: 'F10', name: '写卡', why: canTags ? '' : NEED_TAGS });
    }
    return acts;
  };
  const phoneActs = (s: NonNullable<typeof selPhone>): Act[] => [
    { key: 'Enter', name: '释放', why: !canTags ? NEED_TAGS : !s.uid ? '空着' : '' },
    { key: 'F5', name: '远程开（不释放）', why: !ctl?.canSelect ? '没接' : canTags ? '' : NEED_TAGS },
  ];
  /**
   * 点右栏的动作、底下一排键 = 按那个键。右下正在问的时候（写原因、确认开在用的柜、确认写卡、释放手机柜）除了 Esc 一律不派发：
   * 派发出去的 Enter 会落到「就地问一句」上，把光标停着的「确认」按下去（点一颗写着「锁定」的灰按钮就开了在用的柜）
   */
  const press = (key: string) => {
    if (kit.ask && key !== 'Escape') return no('先完成右下这一步，或按 Esc 返回', '要选哪一项，点右下那一块里的选项');
    pressKey(key);
  };
  const keys: { key: string; label?: string; name: string }[] = isPhone
    ? [
        { key: 'Enter', name: '释放' },
        { key: 'F5', name: '远程开' },
        { key: 'F8', name: `看${sexText(nextSex)}` },
        { key: 'F12', name: '按状态筛' },
        { key: 'Tab', name: '换区' },
        { key: 'Escape', label: 'Esc', name: '返回' },
      ]
    : [
        { key: 'Enter', name: sel?.locked ? '解锁' : '锁 / 解锁' },
        { key: 'F3', name: sel?.serviceStatus === 'repair' ? '修好了' : '报修' },
        { key: 'F4', name: sel?.serviceStatus === 'paused' ? '恢复' : '暂停' },
        { key: 'F5', name: '开柜' },
        { key: 'F6', name: '开空柜打扫' },
        { key: 'F7', name: '打扫完' },
        { key: 'F8', name: `看${sexText(nextSex)}` },
        { key: 'F9', name: '读卡' },
        { key: 'F10', name: '写卡' },
        { key: 'F12', name: '按状态筛' },
        { key: 'Tab', name: '换区' },
        { key: 'Escape', label: 'Esc', name: '返回' },
      ];
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车')
    : triageOpen && triageTab === 'scan'
      ? '直接连续滴回收手牌，或敲牌号回车快速分拣（无提示音）'
      : '输柜号或滴手牌找柜，输区名换区';
  const totalPend = pend.length + masterPend.length;
  const pendShown = !kit.ask && totalPend > 0 && !pendHidden;

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="locker-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">柜况</h1>
        <FrontdeskTabs current="tags" />
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
        <div className="flex flex-wrap items-center gap-1.5 lg:ml-auto">
          <button
            type="button"
            onClick={() => {
              setTriageOpen((x) => !x);
              autoFocusField(inputRef.current);
            }}
            aria-pressed={triageOpen}
            className={cn(
              'tap relative flex h-8 items-center gap-1.5 rounded-full border px-3 text-[12.5px] font-semibold',
              triageOpen ? 'border-clay bg-clay text-paper' : offShelfCount > 0 ? 'border-clay/60 bg-clay-soft/60 text-clay' : 'border-line bg-card text-ink-2',
            )}
            data-testid="locker-triage-toggle"
          >
            维修上架 · 扫牌分拣
            {offShelfCount > 0 && (
              <span className={cn('num rounded-full px-1.5 text-[12px] font-bold', triageOpen ? 'bg-card/20 text-paper' : 'bg-clay text-paper')} data-testid="locker-triage-off-count">
                {offShelfCount}
              </span>
            )}
            {recoveredList.length > 0 && (
              <span className="num rounded-full bg-pine px-1.5 text-[12px] font-bold text-paper" data-testid="locker-triage-rec-count">
                +{recoveredList.length}
              </span>
            )}
          </button>
          <button
            type="button"
            onClick={() => no('通知（报修推给工程部、没打扫的柜子待办）：暂未开放', '报修以后先当面告诉工程部')}
            className="tap relative h-8 rounded-full border border-line px-3 text-[12.5px] font-semibold text-ink-2"
            data-testid="locker-bell"
          >
            通知
          </button>
        </div>
      </header>
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：红牌清池/分拣工作视图 或 男宾/女宾分区柜子卡片 */}
        {triageOpen ? (
          <LockerTriagePanel
            storeName={session.storeName}
            tab={triageTab}
            setTab={setTriageTab}
            groups={offShelfGroups}
            recovered={recoveredList}
            manualGroups={manualGroups}
            restoreResults={restoreResults}
            scans={triageScans}
            canTags={canTags}
            busy={busy || !!kit.ask || hw.busy}
            onClose={() => setTriageOpen(false)}
            onPickTag={(t) => {
              goTo(t);
              autoFocusField(inputRef.current);
            }}
            onBatchMarkRepair={(targets, label) => void batchMarkRepair(targets, label)}
            onBatchRestore={(targets, key) => void batchRestoreTags(targets, key)}
            onClearScans={() => setTriageScans([])}
            onNotify={(tone, title, body) => say({ title, body, code: null, tone })}
          />
        ) : (
          <section className="flex min-h-[360px] min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="locker-main">
            <div className="shrink-0 space-y-2 border-b border-line px-4 py-2.5">
              <div className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <span className="text-[15px] font-bold" data-testid="locker-zone-title">
                  柜况{cur ? ` · ${zoneTitle(cur)}` : ''}
                </span>
                {boardQ.data && (
                  <span className="text-[12.5px] text-ink-2" data-testid="locker-summary">
                    全店 <b className="num text-ink">{tags.length}</b> 个 · 在用 <b className="num text-ink">{total.in_use}</b> · 空闲 <b className="num text-ink">{total.free}</b>
                    {totalDirtyCount > 0 ? (
                      <>
                        {' '}
                        · 待打扫 <b className="num text-yuzu-deep">{totalDirtyCount}</b>
                      </>
                    ) : null}{' '}
                    · 锁定 / 维修 / 暂停 / 停用 <b className="num text-ink">{total.locked + total.repair + total.paused + total.inactive}</b>
                  </span>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={turnSex}
                  className="tap relative flex h-10 items-center gap-1.5 rounded-[10px] border border-line px-2.5 text-[13px] font-bold text-ink-2"
                  data-testid="locker-sex"
                >
                  {sexText(sex)} <Kbd>F8</Kbd>
                </button>
                <div role="tablist" aria-label="分区" className="flex flex-wrap gap-1.5" data-testid="locker-tabs">
                  {zones.map((z) => {
                    const zt = z === PHONE_ZONE ? [] : zoneTags(tags, z);
                    const c = z === PHONE_ZONE ? null : countStates(zt);
                    const zDirty = z === PHONE_ZONE ? 0 : zt.filter((t) => !t.visit && Boolean(syncByTagId.get(t.id)?.needsCleaning)).length;
                    return (
                      <button
                        key={z}
                        type="button"
                        role="tab"
                        aria-selected={z === cur}
                        onClick={() => {
                          setZone(z);
                          setFilter('all');
                          setTierFilter('all');
                          setSubFilter('none');
                          setPfilter('all');
                          setSelCode(null);
                          setSelNo(null);
                          autoFocusField(inputRef.current);
                        }}
                        className={cn(
                          'tap relative flex min-h-10 flex-col justify-center rounded-[10px] border px-3 py-0.5 text-left',
                          z === cur ? 'border-pine bg-pine text-paper' : 'border-line bg-paper-2 text-ink-2',
                        )}
                        data-testid={`locker-tab-${z === PHONE_ZONE ? 'phone' : z.split(':')[1]}`}
                      >
                        <span className="text-[13px] leading-tight font-bold">{zoneTitle(z, true)}</span>
                        <span className="num text-[12px] leading-tight opacity-85">
                          {c
                            ? `空 ${c.free}${zDirty > 0 ? ` · 待扫 ${zDirty}` : ''}`
                            : !ctl?.canSelect
                              ? '没接'
                              : hw.phones
                                ? `占 ${phones.filter((s) => s.uid).length} / ${phones.length}${issues ? ` · 要处理 ${issues}` : ''}`
                                : '…'}
                        </span>
                      </button>
                    );
                  })}
                </div>
                <span className="text-[12px] text-ink-3">
                  <Kbd>Tab</Kbd> 换区
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5" data-testid="locker-filters">
                {isPhone
                  ? PHONE_FILTERS.map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => {
                          setPfilter(f);
                          setSelNo(null);
                        }}
                        className={cn('tap relative h-8 rounded-full px-3 text-[12.5px] font-semibold', f === pfilter ? 'bg-ink text-paper' : 'bg-paper-3 text-ink-2')}
                      >
                        {PHONE_FILTER_LABELS[f]} <span className="num">{phones.filter((s) => phoneMatches(s, f)).length}</span>
                      </button>
                    ))
                  : LOCKER_FILTERS.map((f) => {
                      const cnt = f === 'all' ? inZone.length : zoneCounts[f];
                      if ((f === 'repair' || f === 'paused' || f === 'inactive') && cnt === 0 && filter !== f) return null;
                      return (
                        <button
                          key={f}
                          type="button"
                          onClick={() => {
                            setFilter(f);
                            setSelCode(null);
                          }}
                          className={cn('tap relative h-8 rounded-full px-3 text-[12.5px] font-semibold', f === filter ? 'bg-ink text-paper' : 'bg-paper-3 text-ink-2')}
                          data-testid={`locker-filter-${f}`}
                        >
                          {f !== 'all' && <span className={cn('mr-1 inline-block size-2.5 rounded-sm border align-middle', STATE_STYLE[f])} />}
                          {filterLabel(f)} <span className="num">{cnt}</span>
                        </button>
                      );
                    })}
                {!isPhone && (zoneDirtyTags.length > 0 || ctl?.canSync || subFilter === 'cleaning') && (
                  <button
                    type="button"
                    aria-pressed={subFilter === 'cleaning'}
                    onClick={() => {
                      setSubFilter(subFilter === 'cleaning' ? 'none' : 'cleaning');
                      setSelCode(null);
                    }}
                    className={cn(
                      'tap relative h-8 rounded-full border px-3 text-[12.5px] font-semibold',
                      subFilter === 'cleaning' ? 'border-yuzu bg-yuzu text-on-bright' : 'border-yuzu/50 bg-yuzu-soft/60 text-yuzu-deep',
                    )}
                    data-testid="locker-filter-cleaning"
                  >
                    待打扫 <span className="num">{zoneDirtyTags.length}</span>
                  </button>
                )}
                {!isPhone && (ctl?.canSync || zoneFaultCount > 0 || subFilter === 'fault') && (
                  <button
                    type="button"
                    aria-pressed={subFilter === 'fault'}
                    onClick={() => {
                      setSubFilter(subFilter === 'fault' ? 'none' : 'fault');
                      setSelCode(null);
                    }}
                    className={cn(
                      'tap relative h-8 rounded-full border px-3 text-[12.5px] font-semibold',
                      subFilter === 'fault' ? 'border-clay bg-clay text-paper' : 'border-line bg-paper-2 text-ink-2',
                    )}
                    data-testid="locker-filter-fault"
                  >
                    锁离线/异常 <span className="num">{zoneFaultCount}</span>
                  </button>
                )}
                {!isPhone && (zoneConsumptionCount > 0 || subFilter === 'consumption') && (
                  <button
                    type="button"
                    aria-pressed={subFilter === 'consumption'}
                    onClick={() => {
                      setSubFilter(subFilter === 'consumption' ? 'none' : 'consumption');
                      setSelCode(null);
                    }}
                    className={cn(
                      'tap relative h-8 rounded-full border px-3 text-[12.5px] font-semibold',
                      subFilter === 'consumption' ? 'border-clay bg-clay text-paper' : 'border-clay/40 bg-clay-soft text-clay',
                    )}
                    data-testid="locker-filter-consumption"
                  >
                    消费禁开 <span className="num">{zoneConsumptionCount}</span>
                  </button>
                )}
                <span className="text-[12px] text-ink-3">
                  <Kbd>F12</Kbd> 按状态筛
                </span>
                {!isPhone && (
                  <button
                    type="button"
                    aria-pressed={idleSort}
                    onClick={() => {
                      setIdleSort(!idleSort);
                      savePref(IDLE_SORT_PREF, idleSort ? '0' : '1');
                      setSelCode(null);
                      autoFocusField(inputRef.current);
                    }}
                    className={cn('tap relative h-8 rounded-full border px-3 text-[12.5px] font-semibold lg:ml-auto', idleSort ? 'border-pine bg-pine-soft text-pine' : 'border-line text-ink-2')}
                    data-testid="locker-sort-idle"
                  >
                    闲置最久优先
                  </button>
                )}
              </div>
              {!isPhone && hasTierChips && (
                <div className="flex flex-wrap items-center gap-1.5" data-testid="locker-tier-filters">
                  <span className="text-[12px] font-semibold text-ink-3">柜子类型</span>
                  {LOCKER_TIER_FILTERS.map((tf) => {
                    const cnt = tf === 'all' ? inZone.length : zoneTierCounts[tf];
                    if (tf !== 'all' && cnt === 0) return null;
                    return (
                      <button
                        key={tf}
                        type="button"
                        onClick={() => {
                          setTierFilter(tf);
                          setSelCode(null);
                        }}
                        className={cn('tap relative h-7 rounded-full px-2.5 text-[12px] font-semibold', tf === tierFilter ? 'bg-pine text-paper' : 'bg-paper-3 text-ink-2')}
                        data-testid={`locker-tier-filter-${tf}`}
                      >
                        {tf === 'all' ? '全部' : CABINET_TIER_LABELS[tf]} <span className="num">{cnt}</span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
            <div className="min-h-0 flex-1 overflow-y-auto p-3">
              {boardQ.isError && !boardQ.data ? (
                <LoadFailed title="柜况取不回来，请检查网络" onRetry={() => void boardQ.refetch()} retrying={boardQ.isFetching} testId="locker-error" />
              ) : !boardQ.data ? (
                <Skeleton className="h-40" />
              ) : noLockers ? (
                <Notice tone="info" title={noLockersText.title} data-testid="locker-none">
                  {noLockersText.body}
                </Notice>
              ) : isPhone ? (
                !ctl?.canSelect ? (
                  <Notice tone="info" title="这家店还没有接手机柜（自选柜）的锁" data-testid="locker-phone-none">
                    接入自选柜后可查看占用情况、标记待处理的柜子，按 Enter 释放，按 F5 远程开柜。
                  </Notice>
                ) : hw.phoneFailed && !hw.phones ? (
                  <LoadFailed title={`手机柜取不回来：${hw.phoneFailed}`} onRetry={() => void hw.loadPhones()} testId="locker-phone-error" />
                ) : !hw.phones ? (
                  <Skeleton className="h-40" />
                ) : phoneList.length === 0 ? (
                  <p className="py-6 text-center text-[13px] text-ink-3">没有「{PHONE_FILTER_LABELS[pfilter]}」的手机柜</p>
                ) : (
                  <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-2" data-testid="locker-grid">
                    {phoneList.map((s) => (
                      <PhoneCard key={s.no} slot={s} selected={s.no === selPhone?.no} onPick={() => setSelNo(s.no)} />
                    ))}
                  </div>
                )
              ) : list.length === 0 || !cur ? (
                <p className="py-6 text-center text-[13px] text-ink-3" data-testid="locker-empty">
                  {cur ? zoneTitle(cur) : ''}没有「{filterLabel(filter)}
                  {tierFilter === 'all' ? '' : ` · ${CABINET_TIER_LABELS[tierFilter]}`}」的柜子；按 F12 或 Esc 看全部
                </p>
              ) : (
                <div ref={gridRef} className="grid grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-2" data-testid="locker-grid">
                  {list.map((t) => (
                    <LockerCard
                      key={t.id}
                      tag={t}
                      now={now}
                      parity={parity}
                      sync={syncByTagId.get(t.id)}
                      selected={t.code === sel?.code}
                      just={justCodes.has(t.code)}
                      onPick={() => {
                        setSelCode(t.code);
                        autoFocusField(inputRef.current);
                      }}
                    />
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        {/* 右：待确认清洁操作、刚刚、选中这个柜、发卡器、打扫、这一页的规矩 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[clamp(270px,32cqw,400px)] lg:shrink-0" data-testid="locker-side">
          <ErpPendingPanel types={['locker_clean']} className="space-y-2" onFound={() => void hw.loadSync()} />
          <RecentBox
            list={recent}
            onGo={() => {
              const t = tags.find((x) => x.code === recent[0]?.code);
              if (t) goTo(t);
            }}
          />
          {isPhone
            ? selPhone && <PhoneDetail slot={selPhone} acts={phoneActs(selPhone)} onAct={press} />
            : sel && (
                <LockerDetail
                  tag={sel}
                  ex={exOf.get(sel.id)}
                  phone={ctl?.canSelect && hw.phones ? (holding.get(sel.code) ?? null) : undefined}
                  parity={parity}
                  now={now}
                  sync={syncByTagId.get(sel.id)}
                  canSync={!!ctl?.canSync && syncEnabled}
                  canLockers={canLockers}
                  busy={hw.busy}
                  onSyncClothes={(mode) => void hw.syncClothes(sel, mode)}
                  onToggleClean={(dirty) => void hw.setLockerCleaning(sel, dirty)}
                  acts={tagActs(sel)}
                  onAct={press}
                />
              )}
          {ctl?.canSync && syncEnabled && (
            <TaigeSyncBox
              now={now}
              overview={hw.syncOverview}
              failedText={hw.syncFailed}
              busy={hw.busy}
              onReconcile={() => void hw.reconcileClothes(false)}
              onRetry={() => void hw.retryFailedSync()}
            />
          )}
          {(ctl?.canCard || hw.cardPending.length > 0) && (
            <EncoderBox
              canCard={!!ctl?.canCard}
              card={hw.card}
              canClear={canTags}
              pending={hw.cardPending}
              onClear={() => void hw.clearCard()}
              onDismiss={(id) => {
                const p = hw.cardPending.find((x) => x.id === id);
                lockerPending.remove(id);
                if (p) say({ title: `已核对：${p.op === 'write' ? `写卡 柜 ${p.code}` : '清卡'} · 芯片号 ${p.uid}`, body: '去掉了这一笔待确认', code: null, tone: 'warn' });
              }}
            />
          )}
          {isPhone && hw.selectPending.length > 0 && (
            <div className="rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-4 py-2.5 text-[12.5px]" data-testid="locker-phone-pending">
              <p className="font-bold">释放结果待确认：列表刷新后自动核对</p>
              {hw.selectPending.map((p) => (
                <p key={p.id}>
                  手机柜 {p.no}
                  {p.uid ? `（芯片号 ${p.uid}）` : ''}：柜子空了就是释放了；还占着的可以再释放一次
                </p>
              ))}
            </div>
          )}
          {!isPhone && (
            <CleanBox
              zoneLabel={cur ? zoneTitle(cur) : '本区'}
              zoneDirtyCount={zoneDirtyTags.length}
              totalDirtyCount={totalDirtyCount}
              canLockers={canLockers}
              remote={!!ctl?.canOpen}
              busy={hw.busy}
              onCleanZone={() => cur && void hw.cleanZoneLockers(zoneTitle(cur), zoneDirtyTags)}
            />
          )}
          <RulesBox />
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」与「结果待确认」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="locker-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <DeskInput
            id="locker"
            kit={kit}
            keys={{ onInput: digits.onInput, onInputKey }}
            inputRef={inputRef}
            label={kit.ask ? (ra.live ? '原因' : kit.ask.options?.length ? '确认' : '输入') : isPhone ? '手机柜' : '柜号'}
            text={text}
            onText={(v) => setText(v.slice(0, 40))}
            placeholder={placeholder}
            name="柜号、区名"
          />
          <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="locker-keys">
            {keys.map((k) => (
              <KeyChip key={k.key} k={k} onClick={() => press(k.key)} className="tap relative whitespace-nowrap" />
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="locker-ask">
          <LockerAskPanel kit={kit} ra={ra} />
          {pendShown && (
            <div className="space-y-2">
              {masterPend.length > 0 && (
                <MasterSwipePendingBanner
                  list={masterPend}
                  staffId={staffId}
                  canManage={canTags}
                  compact
                  onSettled={() => void qc.invalidateQueries({ queryKey: ['frontdesk', 'master-tags'] })}
                  onMessage={(m) => say({ title: m.title, body: m.body, code: null, tone: m.tone === 'success' ? 'ok' : m.tone === 'info' ? 'warn' : 'error' })}
                />
              )}
              {pend.length > 0 && (
                <TagPendingPanel
                  list={pend}
                  busy={busy}
                  onCheck={() => void checkBack()}
                  onResend={(p) => void resend(p)}
                  canResend={(p) => canResend(p, staffId)}
                  onVoid={() => no('确认作废：暂未开放', '锁定、报修、暂停没有操作编号，服务端还不能登记作废；核对过了点「已核对」')}
                  onDismiss={(p) => {
                    lockerDeskPending.remove(p.id);
                    say({ title: `已核对：${TAG_OP_LABELS[p.op]} ${p.code}`, body: '去掉了这一笔待确认', code: p.code, tone: 'warn' });
                  }}
                />
              )}
            </div>
          )}
          {!kit.ask && totalPend > 0 && pendHidden && (
            <PendingReopen testId="locker-pending-reopen" onClick={() => setPendHidden(false)}>
              还有 {totalPend} 笔结果待确认，点这里处理
            </PendingReopen>
          )}
          {!kit.ask && !pendShown && (
            <div
              className={cn(
                'rounded-[14px] border px-3.5 py-2.5 text-[13px]',
                msg?.tone === 'error' ? 'border-clay bg-clay-soft' : msg?.tone === 'warn' ? 'border-yuzu bg-yuzu-soft/40' : 'border-line bg-card',
              )}
              data-testid="locker-hint"
            >
              <span className="block text-[12px] font-semibold text-ink-3">就地问一句 · 提示</span>
              {msg ? msg.text : '要写原因、要确认的事在这里问：确认按数字键选；写原因输数字回车选常用的，或直接打字回车；Esc 返回。'}
            </div>
          )}
        </div>
      </footer>
    </div>
  );
}
