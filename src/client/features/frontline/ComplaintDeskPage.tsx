/**
 * 前端线第三波（docs/FRONTLINE.md 第 9 节）：客诉台账新版，放在 /crm/new/complaints，旧版 /crm/complaints 不动。
 * 照「收银员工作台」demo 的客诉台账页整页重做，不弹窗；验收单 docs/FRONTLINE_COMPLAINTS.md，要主线补的 docs/FRONTLINE_COMPLAINTS_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 B 前台都能看、能登记，处理仍要值班经理及以上（看台账要主线拆权限；拆以前看、打印照旧要 frontdesk.complaints，登记照前台备注的权限）；
 *   2 A 客诉 30 分钟没处理标红（前端按登记时间算）；派给值班经理（铃铛待办）暂未开放；
 *   3 A 处理完通知登记的人：暂未开放；
 *   4 A 保留柚子的范围（今天 / 近 7 天 / 近 30 天 + 自选起止）、状态、标签筛；
 *   5 A F9 打 A4，打现在筛的范围（旧版打印页 /print/complaints/:from/:to/:status）；
 *   6 A 补记：列这张牌今天结过账的来访（GET /api/frontdesk/checkouts?date=、/checkouts/:id），选一次记上；
 *   7 A 有同行也只记这一位（scope single）；
 *   8 A 客诉叫「待处理」、特殊关照叫「已知悉」。
 *
 * 版面：左边台账（统计、状态 / 范围 / 标签筛、表）；右边「刚刚」「选中这一条」「别的地方也能记」；
 * 底部左是整页唯一的输入框和一排键，右是「就地问一句」。接口都是柚子现成的：台账 GET /api/frontdesk/complaints，
 * 登记 POST /api/frontdesk/visits/:id/remarks（发卡台、收银台快记同一个），处理 POST /api/frontdesk/complaints/:id/resolve；
 * 这两个写操作不在柚子的「结果待确认」类型里，按同样的规矩在 complaintDeskPending.ts 记。
 * 认刷卡用新版共用的 deskCard.ts：登记第一步「哪张手牌」填进去；没在问的时候刷 = 在输入框敲了这个牌号（筛出这张牌的）。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import type { CheckoutDetail, CheckoutSummary } from '@shared/checkout';
import { normalizeTagCode, TAG_CODE_PATTERN, type FrontdeskBoard, type VisitDetail } from '@shared/frontdesk';
import { COMPLAINT_STATUS_LABELS, complaintsPath, DEFAULT_GUEST_RULES, type ComplaintLedger, type ComplaintRow, type ComplaintStatus, type GuestRules } from '@shared/frontdesk-v8223';
import { api, errorMessage } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { useBusinessToday } from '../../lib/revenue';
import { useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { DataTable, type DataColumn } from '../../components/DataTable';
import { useToast } from '../../components/Toast';
import { Badge, Kbd, Notice } from '../../components/ui';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { AskPanel, useAsk } from './deskKit';
import {
  complaintAccess,
  complaintSwipePaused,
  emptyText,
  filterRows,
  isComplaintTag,
  isOpen,
  JUST_MS,
  LATE_MINUTES,
  ledgerStats,
  looksLikeScan,
  NOTE_MAX,
  NOTE_MIN,
  parseRange,
  presetRange,
  RANGE_LABELS,
  RANGE_PRESETS,
  rangeText,
  resolveTagInput,
  statusOf,
  STATUS_ORDER,
  whenText,
  type RangeKey,
} from './complaintDeskModel';
import { readComplaintPending, useComplaintPending, type ComplaintOutcome } from './complaintDeskPending';
import { DetailBox, ElsewhereBox, RecentBox, type Recent } from './complaintDeskSide';
import { FrontlineLinks } from './FrontlineNav';
import { LEGACY_PATHS } from './frontlinePaths';
import { createDigitHold } from './roomDeskModel';

/** 底部一排键（照 demo） */
const KEYS = [
  { key: 'Enter', name: '处理' },
  { key: 'F2', name: '登记' },
  { key: 'F9', name: '打印台账' },
  { key: 'ArrowDown', label: '↑↓', name: '选一条' },
  { key: 'Tab', name: '换状态' },
  { key: 'Escape', label: 'Esc', name: '清空 / 返回' },
] as const;
const HELP = '这一页的键：Enter 处理、F2 登记、F9 打印台账、↑↓ 选一条、Tab 换状态、← → 换范围（输入框空着时）、Esc 清空 / 返回';
const NEED_SEE = '看台账要值班经理及以上（「客诉台账」权限）';
const PREF_KEY = 'yuzu.complaintDesk.view.v1';
const ledgerKey = ['frontdesk', 'complaints'] as const;

/** 登记记到哪一位客人 */
type Target = { visitId: number; code: string; guest: string; where: string; gone: boolean };
type View = { status: ComplaintStatus; range: Exclude<RangeKey, 'custom'> };

function loadView(): View {
  try {
    const v = JSON.parse(localStorage.getItem(PREF_KEY) ?? 'null') as Partial<View> | null;
    return {
      status: v?.status && STATUS_ORDER.includes(v.status) ? v.status : 'open',
      range: v?.range && (RANGE_PRESETS as readonly string[]).includes(v.range) ? v.range : '7',
    };
  } catch {
    return { status: 'open', range: '7' };
  }
}
function saveView(v: View) {
  try {
    localStorage.setItem(PREF_KEY, JSON.stringify(v));
  } catch {
    /* 存不了就不记 */
  }
}

export function ComplaintDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const today = useBusinessToday();
  const nowMs = useServerNow(undefined, 30_000);
  const access = complaintAccess(can);
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const pend = useComplaintPending(session.staff.id);

  const [view, setViewState] = useState<View>(loadView);
  const setView = (v: Partial<View>) =>
    setViewState((old) => {
      const next = { ...old, ...v };
      saveView(next);
      return next;
    });
  const [custom, setCustom] = useState<{ from: string; to: string } | null>(null);
  const range = custom ?? presetRange(view.range, today);
  const rangeKey: RangeKey = custom ? 'custom' : view.range;
  const [tagFilter, setTagFilter] = useState('');
  const [text, setText] = useState('');
  const [selId, setSelId] = useState<number | null>(null);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [pendHidden, setPendHidden] = useState(false);

  const tagQ = tagFilter ? `&tag=${encodeURIComponent(tagFilter)}` : '';
  const listQ = useQuery({
    queryKey: [...ledgerKey, range.from, range.to, view.status, tagFilter],
    queryFn: () => api.get<ComplaintLedger>(`${complaintsPath(range.from, range.to, view.status)}${tagQ}`),
    enabled: access.see && range.from <= range.to,
  });
  // 三个状态各几条、上面的统计：同一个范围、标签的「全部」（状态选了全部时就是同一份）
  const allQ = useQuery({
    queryKey: [...ledgerKey, range.from, range.to, 'all', tagFilter],
    queryFn: () => api.get<ComplaintLedger>(`${complaintsPath(range.from, range.to, 'all')}${tagQ}`),
    enabled: access.see && range.from <= range.to,
  });
  // 别的台（收银台、发卡台快记）记的、别人处理的：20 秒取一次（后台、断网时不取，回到页面马上取）
  useLivePoll(
    async (isLive) => {
      if (!access.see || !isLive()) return;
      await Promise.all([listQ.refetch({ cancelRefetch: false }), allQ.refetch({ cancelRefetch: false })]);
    },
    [access.see, range.from, range.to, view.status, tagFilter],
    { intervalMs: 20_000 },
  );
  // 登记时选哪一种：进客诉台账的标签（后台「手牌与前台 → 客人与提醒」）；台账读回来的优先
  const rulesQ = useQuery({ queryKey: ['frontdesk', 'guest-rules'], queryFn: () => api.get<GuestRules>('/api/frontdesk/guest-rules'), enabled: access.register });
  const tags = listQ.data?.tags ?? rulesQ.data?.complaintTags ?? DEFAULT_GUEST_RULES.complaintTags;

  const rows = useMemo(() => filterRows(listQ.data?.rows ?? [], kit.ask ? '' : text), [listQ.data, text, kit.ask]);
  const sel = rows.find((r) => r.remarkId === selId) ?? rows[0] ?? null;
  const allRows = allQ.data?.rows ?? [];
  const stats = ledgerStats(allRows, nowMs);
  const counts: Record<ComplaintStatus, number> = { open: allRows.filter(isOpen).length, resolved: allRows.filter((r) => r.resolved).length, all: allRows.length };
  const merged = useMemo(() => (listQ.data?.rows ?? []).some((r) => r.storeName !== session.storeName), [listQ.data, session.storeName]);
  const fresh = recent[0] && nowMs - recent[0].at < JUST_MS ? recent[0] : null;

  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const bad = (title: string, body?: string) => toast({ tone: 'error', title, body });
  const say = (r: Omit<Recent, 'id' | 'at'>) => {
    setRecent((list) => [{ ...r, id: Date.now() + Math.random(), at: Date.now() }, ...list].slice(0, 6));
    toast({ tone: r.tone === 'ok' ? 'success' : r.tone === 'warn' ? 'info' : 'error', title: r.title, body: r.sub });
  };
  const refresh = () => void qc.invalidateQueries({ queryKey: ledgerKey });

  // ── 就地问一句有选项时按的单个数字先等一下（读卡器打卡号时头几个字先进页面，照 LeisureDeskPage） ──
  const digitHold = useRef(createDigitHold()).current;
  const digitHeld = useRef<string | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (digitHold.pending() && e.key.length === 1) digitHold.cancel();
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [digitHold]);
  useEffect(() => {
    digitHeld.current = null;
    digitHold.cancel();
  }, [kit.ask, digitHold]);

  /** 正在问「哪张手牌」（读卡器刷到的牌只在这时填进去） */
  const askingTag = useRef(false);
  /** 这一次登记在处理哪张手牌：选好手牌起到记上（或 Esc 不记）为止；这中间再刷这一张只提示「本次已刷」 */
  const flowTag = useRef<string | null>(null);
  /** 这一次登记的编号（认刷卡的 opKey：换了一次登记，已刷的清空） */
  const flowId = useRef(0);
  const [flowOn, setFlowOn] = useState(0);

  // ── 结果待确认 ──
  /** 有一笔待确认：先处理它（打开右下那一问），别的写操作都不做 */
  const blocked = () => {
    if (!readComplaintPending()) return false;
    no('先处理右下「结果待确认」那一步', '查回、按原内容重提；处理完之前不能登记、处理别的');
    void resolvePending();
    return true;
  };
  const afterWrite = (out: ComplaintOutcome | null) => {
    if (!out) return;
    const op = out.op;
    const what = op?.summary ?? '这一笔';
    if (out.kind === 'done') {
      refresh();
      if (out.op.kind === 'remark') {
        const complaint = isComplaintTag(out.op.tag);
        say({
          tone: 'ok',
          title: `${out.how === 'sent' ? '登记了' : '核对过了，已经记上：'}${out.op.tag}：手牌 ${out.op.tagCode}`,
          sub: complaint ? `进了台账；${LATE_MINUTES} 分钟没处理会标红。派给值班经理（铃铛待办）暂未开放，先当面告诉值班经理` : '进了台账；全店刷手牌能看到（点单、派钟、房态、发卡台、收银台）',
          remarkId: null,
        });
        pickNew.current = { visitId: out.op.visitId, note: out.op.note, tag: out.op.tag };
        void showNew(out.op.visitId, out.op.tag);
      } else {
        say({
          tone: 'ok',
          title: `${out.how === 'sent' ? '' : '核对过了：'}${isComplaintTag(out.op.tag) ? '客诉' : out.op.tag}处理完了：手牌 ${out.op.tagCode}`,
          sub: `${out.op.note}；标了以后不能改。通知登记的人暂未开放`,
          remarkId: out.op.remarkId ?? null,
        });
      }
      return;
    }
    if (out.kind === 'other') {
      refresh();
      return say({ tone: 'warn', title: `手牌 ${out.op.tagCode} 这一条别人先标了已处理`, sub: `${out.byName}：${out.note}；你写的没有记上`, remarkId: out.op.remarkId ?? null });
    }
    if (out.kind === 'rejected') return say({ tone: 'error', title: `${what}没成`, sub: out.message, remarkId: op?.remarkId ?? null });
    if (out.kind === 'uncertain') {
      setPendHidden(false);
      say({ tone: 'warn', title: `结果待确认：${what}`, sub: `${out.message}。查回、按原内容重提，都在右下`, remarkId: out.op.remarkId ?? null });
      return void resolvePending();
    }
    say({ tone: 'warn', title: `查回：还没查到「${what}」`, sub: '不能断定没生效；可以按原内容重提（同一笔不会记成两条）', remarkId: out.op.remarkId ?? null });
    void resolvePending();
  };
  /** 待确认那一笔：就地问查回 / 按原内容重提 / 确认作废（暂未开放） */
  const resolving = useRef(false);
  /** 问句开着没有（异步流程里读最新的，不用渲染时取到的 kit.ask） */
  const askOpen = useRef(false);
  askOpen.current = !!kit.ask;
  const resolvePending = async () => {
    const p = readComplaintPending();
    if (!p || resolving.current || askOpen.current) return;
    resolving.current = true;
    setPendHidden(false);
    let v: string | null;
    try {
      v = await kit.askFor({
        title: `结果待确认 · ${p.summary}`,
        prompt: `${formatTime(p.createdAt)} 提交后网络断了，不知道服务器收到没有。这一笔处理完之前不能登记、处理别的`,
        options: [
          { label: '查回', sub: p.kind === 'remark' ? '读这位客人的备注，看记上没有' : '读台账，看这一条标上没有', value: 'check' },
          { label: '按原内容重提', sub: p.kind === 'remark' ? '同一个编号，不会记成两条' : '标过了服务器会说「已经标过」', value: 'retry' },
          { label: '确认作废', sub: '暂未开放', value: 'abandon' },
        ],
      });
    } finally {
      resolving.current = false;
      // 问句刚关上，页面还没重画：下面接着再问（作废暂未开放、查回没查到）不能被「问句开着」挡住
      askOpen.current = false;
    }
    if (v === null) {
      setPendHidden(true);
      return no('这一笔还待确认', '点「刚刚」里那一行，或再登记、处理时会再问');
    }
    if (v === 'check') return afterWrite(await pend.check());
    if (v === 'retry') return afterWrite(await pend.retry());
    if (v === 'abandon') no('确认作废暂未开放', '先查回；查不到可以按原内容重提，同一笔不会记成两条');
    // 敲了字回车（不是选项）：不发请求，提示一句、重新问（审稿：原来敲什么都当「按原内容重提」）
    else bad(`没有「${v.trim() || '空着'}」这一项`, '按 1 查回、2 按原内容重提；敲字回车不会提交');
    return void resolvePending();
  };
  // 打开页面时有一笔上次没确认的：「刚刚」写一句（开发环境 StrictMode 会跑两次 effect，用 ref 只写一次）
  const toldPending = useRef(false);
  useEffect(() => {
    if (toldPending.current) return;
    toldPending.current = true;
    if (pend.pending) say({ tone: 'warn', title: `结果待确认：${pend.pending.summary}`, sub: '上次提交以后没收到结果；查回、按原内容重提都在右下', remarkId: pend.pending.remarkId ?? null });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * 登记完换到看得到新记那一条的范围：台账按来访的营业日筛，过夜的客人、事后补记的来访营业日可能早于现在的范围
   * （审稿：范围停在「今天」时过夜客人新记的那条不在列表里）。来访的营业日读来访详情；读不到的照今天算
   */
  const showNew = async (visitId: number, tag: string) => {
    let day = today;
    try {
      day = (await api.get<VisitDetail>(`/api/frontdesk/visits/${visitId}`)).businessDate;
    } catch {
      /* 读不到照今天算 */
    }
    if (day < range.from || day > range.to) {
      if (day >= presetRange('7', today).from) {
        setCustom(null);
        setView({ range: '7' });
      } else if (day >= presetRange('30', today).from) {
        setCustom(null);
        setView({ range: '30' });
      } else setCustom({ from: day, to: today });
      // 只弹一句，不进「刚刚」：「刚刚」顶上那一行留给登记本身（读回来以后补上是哪一条）
      no('范围换成了看得到新记那一条的', `这位客人来访的营业日是 ${day}，台账按来访的营业日列`);
    }
    if (view.status === 'resolved') setView({ status: 'open' });
    if (tagFilter && tagFilter !== tag) setTagFilter('');
  };

  /** 写完以后选中新记的那一条（台账读回来以后找） */
  const pickNew = useRef<{ visitId: number; note: string; tag: string } | null>(null);
  useEffect(() => {
    const want = pickNew.current;
    if (!want || !listQ.data) return;
    const hit = listQ.data.rows.find((r) => r.visitId === want.visitId && r.note === want.note && r.tag === want.tag);
    if (!hit) return;
    pickNew.current = null;
    setSelId(hit.remarkId);
    setRecent((list) => (list[0] && list[0].remarkId === null ? [{ ...list[0], remarkId: hit.remarkId }, ...list.slice(1)] : list));
  }, [listQ.data]);

  // ── 登记（F2）：手牌 →（今天来过几次的选一次）→ 类型 → 内容；Esc 一步步退回 ──
  /** 敲进来的牌号是哪一位客人：在店的直接用；不在店的找今天结过账的来访（不止一次的问选哪一次） */
  const findTargets = async (raw: string): Promise<Target[] | string> => {
    let board: FrontdeskBoard;
    try {
      board = await api.get<FrontdeskBoard>('/api/frontdesk/board');
    } catch (e) {
      return `在店的手牌没取到（${errorMessage(e)}）`;
    }
    const inStore = board.tags.filter((t) => t.visit);
    const hit =
      resolveTagInput(
        raw,
        inStore.map((t) => t.code),
      ) ??
      resolveTagInput(
        raw,
        board.tags.map((t) => t.code),
      );
    if (!hit) return `没有牌号「${raw.trim()}」：牌号是字母加数字，例如 ${board.tags[0]?.code ?? 'A8061'}`;
    if ('ambiguous' in hit) return `「${raw.trim()}」对得上好几张：${hit.ambiguous.slice(0, 4).join('、')}，敲完整的牌号`;
    const code = hit.code;
    const t = board.tags.find((x) => x.code === code);
    if (t?.visit) return [{ visitId: t.visit.id, code, guest: t.visit.memberName ?? (t.visit.guestLabel || '散客'), where: `在店，${formatTime(t.visit.checkedInAt)} 进场`, gone: false }];
    // 不在店：今天结过账的来访（需求方第 6 条选 A）
    let list: CheckoutSummary[];
    try {
      list = await api.get<CheckoutSummary[]>(`/api/frontdesk/checkouts?date=${today}`);
    } catch (e) {
      return `今天的结账单没取到（${errorMessage(e)}）`;
    }
    const mine = list.filter((c) => c.status === 'completed' && c.tagCodes.includes(code)).sort((a, b) => a.id - b.id);
    const out: Target[] = [];
    for (const c of mine) {
      let d: CheckoutDetail;
      try {
        d = await api.get<CheckoutDetail>(`/api/frontdesk/checkouts/${c.id}`);
      } catch (e) {
        return `结账单 ${c.checkoutNo} 没取到（${errorMessage(e)}）`;
      }
      for (const b of d.bills) {
        if (b.tagCode !== code || b.visitId === null || out.some((x) => x.visitId === b.visitId)) continue;
        const outAt = Date.parse(d.createdAt);
        const inAt = new Date(outAt - b.stayMinutes * 60_000).toISOString();
        out.push({
          visitId: b.visitId,
          code,
          guest: b.memberName ?? (b.guestLabel || '散客'),
          where: `已离店：${formatTime(inAt)} 进场 · ${formatTime(d.createdAt)} 结账（${b.visitNo}）`,
          gone: true,
        });
      }
    }
    if (!out.length) return t ? `手牌 ${code} 现在没有在店的客人，今天也没有结过账的来访` : `没有牌号 ${code}`;
    return out;
  };

  const register = async () => {
    if (!access.register) return bad('登记要前台接待或前台结账的权限', '可以在收银台、发卡台找有权限的同事记');
    if (blocked()) return;
    const typed = normalizeTagCode(text);
    const preset = TAG_CODE_PATTERN.test(typed) ? typed : null;
    setText('');
    flowId.current += 1;
    setFlowOn(flowId.current);
    let target: Target | null = null;
    let kind: string | null = null;
    try {
      for (;;) {
        if (!target) {
          flowTag.current = null;
          askingTag.current = true;
          const v = await kit
            .askFor({
              title: '登记 · 1/3 手牌',
              prompt: `哪张手牌的客人？刷卡或敲牌号回车（只敲数字也行，例如 8061）${preset ? `；空着回车 = ${preset}` : ''}`,
              placeholder: '牌号',
              fallback: preset ?? undefined,
            })
            .finally(() => {
              askingTag.current = false;
            });
          if (v === null) return no('没有登记');
          if (!v.trim()) continue;
          const found = await findTargets(v);
          if (typeof found === 'string') {
            bad(found, '看看牌号对不对；没结账就撤销的来访记不了');
            continue;
          }
          if (found.length > 1) {
            flowTag.current = found[0]!.code;
            const shown = found.slice(0, 9);
            for (;;) {
              const pick = await kit.askFor({
                title: '登记 · 选哪一次来访',
                prompt: `手牌 ${found[0]!.code} 今天发过 ${found.length} 次，客人都已离店。记到哪一次？`,
                options: shown.map((x) => ({ label: x.where.replace(/^已离店：/, ''), sub: x.guest, value: String(x.visitId) })),
              });
              if (pick === null) break;
              target = shown.find((x) => String(x.visitId) === pick) ?? null;
              if (target) break;
              // 敲了不是选项的字回车：提示一句、重新问这一问（审稿：原来一声不响退回问手牌）
              bad(`没有「${pick.trim() || '空着'}」这一次`, `按数字键选第几次来访（1–${shown.length}）`);
            }
            if (!target) continue;
          } else target = found[0]!;
          flowTag.current = target.code;
        }
        if (!kind) {
          const v = await kit.askFor({
            title: '登记 · 2/3 类型',
            prompt: `手牌 ${target.code} · ${target.guest} · ${target.where}${target.gone ? '（事后补记）' : ''}`,
            options: tags.slice(0, 9).map((t) => ({
              label: t,
              sub: isComplaintTag(t) ? `进台账，${LATE_MINUTES} 分钟没处理标红` : '全店刷手牌能看到（忌口、力度、身体情况）',
              value: t,
            })),
          });
          if (v === null) {
            target = null;
            continue;
          }
          if (!tags.includes(v)) {
            bad(`没有「${v}」这一种`, `按数字键选：${tags.join('、')}`);
            continue;
          }
          kind = v;
        }
        const note = await kit.askFor({
          title: '登记 · 3/3 内容',
          prompt: `手牌 ${target.code} · ${kind}：${isComplaintTag(kind) ? '客人说了什么' : '要注意什么'}（至少 ${NOTE_MIN} 个字，最多 ${NOTE_MAX} 字），回车记下`,
          placeholder: isComplaintTag(kind) ? '例如 嫌水温低，已道歉' : '例如 腿脚不便，安排近的柜',
        });
        if (note === null) {
          kind = null;
          continue;
        }
        const t = note.trim();
        if (t.length < NOTE_MIN) {
          bad(`写清楚一点，至少 ${NOTE_MIN} 个字`);
          continue;
        }
        if (t.length > NOTE_MAX) {
          bad(`最多 ${NOTE_MAX} 字`, `现在 ${t.length} 字`);
          continue;
        }
        if (looksLikeScan(t)) {
          bad('这像是刷到的卡号，不是内容', '用字写客人说了什么，再回车');
          continue;
        }
        const to: Target = target;
        const tag: string = kind;
        if (blocked()) return;
        afterWrite(
          await pend.submit((key) => ({
            kind: 'remark',
            url: `/api/frontdesk/visits/${to.visitId}/remarks`,
            // 需求方第 7 条选 A：有同行也只记这一位
            body: { clientKey: key, scope: 'single', tag, note: t },
            summary: `登记${tag} · 手牌 ${to.code}`,
            visitId: to.visitId,
            tagCode: to.code,
            tag,
            note: t,
          })),
        );
        return;
      }
    } finally {
      flowTag.current = null;
      setFlowOn(0);
    }
  };

  // ── 处理（Enter）：写处理结果，标了不能改 ──
  const handle = async (r: ComplaintRow | null) => {
    if (!access.see) return bad(NEED_SEE, '可以按 F2 登记');
    if (!r) return no('先用 ↑↓ 选一条', rows.length ? undefined : '这个范围里没有；要登记按 F2');
    setSelId(r.remarkId);
    if (r.removed) return no('这条已经撤下了，不用处理', '撤下原因、谁撤的看右边');
    if (r.resolved) return no(`这条已处理：${r.resolved.note}`, '标了以后不能改');
    const complaint = isComplaintTag(r.tag);
    const word = complaint ? '处理客诉' : '标已处理';
    if (!access.handle) return bad(`${word}要值班经理及以上`, '派给值班经理（铃铛待办）暂未开放：先当面告诉值班经理');
    if (blocked()) return;
    setText('');
    for (;;) {
      const v = await kit.askFor({
        title: `${complaint ? '处理客诉' : `${r.tag}标已处理`} · 手牌 ${r.tagCode}`,
        prompt: `「${r.note.slice(0, 30)}」怎么处理的？标了以后不能改，只能看；处理结果通知登记的 ${r.createdByName} 暂未开放`,
        placeholder: complaint ? '例如 换了包厢，送一张水吧券' : '例如 客人已离店',
      });
      if (v === null) return no(complaint ? '没有处理' : '没有标');
      const t = v.trim();
      if (t.length < NOTE_MIN) {
        bad(`写一下处理结果，至少 ${NOTE_MIN} 个字`);
        continue;
      }
      if (t.length > NOTE_MAX) {
        bad(`最多 ${NOTE_MAX} 字`, `现在 ${t.length} 字`);
        continue;
      }
      if (looksLikeScan(t)) {
        bad('这像是刷到的卡号，不是处理结果', '没有标；用字写怎么处理的，再回车');
        continue;
      }
      if (blocked()) return;
      afterWrite(
        await pend.submit(() => ({
          kind: 'resolve',
          url: `/api/frontdesk/complaints/${r.remarkId}/resolve`,
          body: { note: t },
          summary: `${word} · 手牌 ${r.tagCode}`,
          visitId: r.visitId,
          tagCode: r.tagCode,
          tag: r.tag,
          note: t,
          remarkId: r.remarkId,
          businessDate: r.businessDate,
        })),
      );
      return;
    }
  };

  // ── 范围：预设、自选起止（就地问一句） ──
  const askRange = async () => {
    if (!access.see) return bad(NEED_SEE);
    for (;;) {
      const v = await kit.askFor({
        title: '自选营业日',
        prompt: '起止两个营业日，空格隔开，例如 11-01 11-30；只查一天就写一个。结束不能晚于今天，一次最多 366 天',
        placeholder: '例如 11-01 11-30',
      });
      if (v === null) return no('范围没改');
      const r = parseRange(v, today);
      if ('error' in r) {
        bad(r.error, '范围没改');
        continue;
      }
      setCustom(r);
      return;
    }
  };
  const turnRange = (delta: number) => {
    const i = custom ? (delta > 0 ? -1 : RANGE_PRESETS.length) : RANGE_PRESETS.indexOf(view.range);
    const next = RANGE_PRESETS[(i + delta + RANGE_PRESETS.length) % RANGE_PRESETS.length]!;
    setCustom(null);
    setView({ range: next });
  };
  const turnStatus = (delta: number) => setView({ status: STATUS_ORDER[(STATUS_ORDER.indexOf(view.status) + delta + STATUS_ORDER.length) % STATUS_ORDER.length]! });

  // ── 打印（F9）：A4，打现在筛的范围、状态（照旧版打印页；标签筛旧版打印页也不带） ──
  const print = () => {
    if (!access.print) return bad('打印台账要值班经理及以上（「客诉台账」权限）');
    const w = window.open(`/print/complaints/${range.from}/${range.to}/${view.status}?auto=1`, '_blank', 'popup,width=900,height=1000');
    if (!w) return bad('打印窗口被浏览器拦下了', '请在地址栏右侧允许本站弹出窗口，再按一次 F9');
    say({
      tone: 'ok',
      title: `打印台账（A4）：营业日 ${rangeText(range, today)} · ${COMPLAINT_STATUS_LABELS[view.status]}`,
      sub: `${listQ.data?.rows.length ?? 0} 条${tagFilter ? `；标签「${tagFilter}」不带进打印页（照旧版），打的是全部标签` : ''}`,
      remarkId: null,
    });
  };

  const moveSel = (delta: number) => {
    if (!rows.length) return;
    const i = Math.max(
      0,
      rows.findIndex((r) => r.remarkId === sel?.remarkId),
    );
    setSelId(rows[Math.max(0, Math.min(rows.length - 1, i + delta))]!.remarkId);
  };
  const enter = () => {
    if (kit.ask) return kit.enter();
    if (!access.see) return text ? register() : bad(NEED_SEE, '按 F2 登记客诉、特殊关照');
    if (text.trim()) {
      if (!rows.length) return no(`没有对得上「${text.trim()}」的`, '要登记按 F2');
      setText('');
      return void handle(rows[0]!);
    }
    return void handle(sel);
  };

  // ── 认刷卡（共用部件 deskCard.ts，需求方 2026-12-01）：登记第一步「哪张手牌」填进去；没在问的时候刷 = 敲了这个牌号（筛出这张牌的）。
  //    这一次登记正在处理的这张再刷只提示「本次已刷」；问别的（类型、内容、处理结果、日期、待确认）时不读，只提示一句 ──
  const onReader = (m: CardMessage) => toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  useDeskCardSwipe<{ text: string; askText: string }>({
    active: access.enter,
    paused: kit.ask && !askingTag.current && !flowTag.current ? complaintSwipePaused(kit.ask.title) : null,
    opKey: flowOn ? `reg:${flowOn}` : 'idle',
    isDuplicate: (c) => flowTag.current === c || (!kit.ask && normalizeTagCode(text) === c),
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digitHold.cancel();
      digitHeld.current = null;
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !/^[1-9]$/.test(x.askText)) kit.onInput(x.askText);
    },
    onTag: (hit) => {
      if (kit.ask && askingTag.current) {
        kit.done(hit.code);
        return true;
      }
      if (kit.ask) {
        onReader({ tone: 'warn', text: complaintSwipePaused(kit.ask.title) });
        return false;
      }
      // 没在问：等于在输入框敲了这个牌号——筛出这张牌的；F2 给它登记（问手牌时空着回车就是它）
      setText(hit.code);
      inputRef.current?.focus();
      no(`手牌 ${hit.code}`, access.see ? '筛出了这张牌的；按 F2 给它登记' : '按 F2 给它登记');
      return true;
    },
    onMessage: onReader,
  });

  /** 问一句的输入框：有选项时敲了单个数字先等一下（卡号以 1–9 开头时不能把选项按下去）；接着又敲了字就连起来当一串 */
  const onAskInput = (v: string) => {
    const held = digitHeld.current;
    digitHeld.current = null;
    digitHold.cancel();
    const value = held !== null && v !== '' ? held + v : v;
    const a = kit.ask;
    if (a?.options?.length && !kit.text && /^[1-9]$/.test(value) && a.options[Number(value) - 1]) {
      digitHeld.current = value;
      return digitHold.defer(() => {
        digitHeld.current = null;
        kit.onInput(value);
      });
    }
    kit.onInput(value);
  };
  const onAskKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (digitHold.pending() && e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      return digitHold.flush();
    }
    if (e.key === 'Escape') {
      digitHeld.current = null;
      digitHold.cancel();
    }
    void kit.onInputKey(e);
  };

  // 全页按键（照 demo）：直接敲字进输入框；Enter 处理；F2 登记；F9 打印；↑↓ 选；Tab 换状态；← → 换范围；Esc 一层层退
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
        if (e.key === 'F2') return void register();
        if (e.key === 'F9') return print();
        return no(`${e.key} 在这一页没有用`, HELP);
      }
      const plain = !e.metaKey && !e.ctrlKey && !e.altKey;
      if (kit.ask && digitHeld.current !== null && e.target !== inputRef.current) {
        if (e.key.length === 1 && plain) {
          e.preventDefault();
          const v = digitHeld.current + e.key;
          digitHeld.current = null;
          digitHold.cancel();
          inputRef.current?.focus();
          return kit.onInput(v);
        }
        if (e.key === 'Enter' && digitHold.pending()) {
          e.preventDefault();
          return digitHold.flush();
        }
        digitHeld.current = null;
        digitHold.cancel();
      }
      const opt = kit.ask && e.target !== inputRef.current && plain && /^[1-9]$/.test(e.key) ? kit.ask.options?.[Number(e.key) - 1] : undefined;
      if (opt) {
        e.preventDefault();
        digitHeld.current = e.key;
        return digitHold.defer(() => {
          digitHeld.current = null;
          kit.done(opt.value);
        });
      }
      if (kit.ask && e.key === 'Tab') return e.preventDefault();
      if (kit.onWindowKey(e)) return;
      if (!plain) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        enter();
      } else if (e.key === 'Escape') {
        if (text) setText('');
      } else if (e.key === 'Tab') {
        e.preventDefault();
        if (!access.see) return bad(NEED_SEE);
        turnStatus(e.shiftKey ? -1 : 1);
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSel(e.key === 'ArrowDown' ? 1 : -1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !text) {
        e.preventDefault();
        if (access.see) turnRange(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setText((x) => (x + e.key).slice(0, 40));
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((x) => x.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    if (sel) document.querySelector(`[data-testid="complaint-${sel.remarkId}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.remarkId]); // eslint-disable-line react-hooks/exhaustive-deps

  // 侧栏的导航表里没有这一页（新版先放新地址），门店外壳不会替它按权限拦，这里自己拦：能看台账或能登记的才进来
  if (!access.enter) return <Navigate to="/crm" replace />;
  const compact = typeof window !== 'undefined' && window.innerHeight < 800;
  const placeholder = kit.ask ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车') : access.see ? '输手牌、内容找；F2 登记，Enter 处理；刷卡筛出这张牌的' : '按 F2 登记客诉、特殊关照（刷卡或敲牌号）';
  const chip = (on: boolean, label: string, onClick: () => void, testId: string, n?: number) => (
    <button
      key={testId}
      type="button"
      aria-pressed={on}
      onClick={() => {
        if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
        onClick();
        inputRef.current?.focus();
      }}
      className={cn('tap relative h-8 rounded-full px-3 text-[13px] font-semibold', on ? 'bg-pine text-paper' : 'bg-paper-2 text-ink-2 hover:bg-paper-3')}
      data-testid={testId}
    >
      {label}
      {n !== undefined && <span className="num ml-1 opacity-80">{n}</span>}
    </button>
  );

  /** 状态那一格：超时的整块红底白字（Badge 的色调里没有实心的红） */
  const statusBadge = (r: ComplaintRow) => {
    const st = statusOf(r, nowMs);
    if (st.late) return <span className="inline-flex h-[22px] shrink-0 items-center rounded-full bg-clay px-2 text-[12px] leading-none font-semibold whitespace-nowrap text-paper">{st.text}</span>;
    return <Badge tone={st.tone}>{st.text}</Badge>;
  };
  const typeBadge = (r: ComplaintRow) => <Badge tone={isComplaintTag(r.tag) ? 'clay' : 'lake'}>{r.tag}</Badge>;
  const whenOf = (r: ComplaintRow) => (
    <>
      {whenText(r, formatTime(r.createdAt), session.timezone, nowMs)}
      {fresh?.remarkId === r.remarkId && <span className="ml-1 font-bold text-pine">刚刚</span>}
    </>
  );
  // 窄屏（商米 V3）只留两列：手牌（下面写时间）、内容（下面写类型和状态）；类型列需求方要求各宽度都看得到，窄屏放在内容下面
  const columns: DataColumn<ComplaintRow>[] = [
    { key: 'when', header: '时间', className: 'hidden pl-4 whitespace-nowrap sm:table-cell', cell: (r) => <span className="num text-[13px] text-ink-2">{whenOf(r)}</span> },
    ...(merged ? [{ key: 'store', header: '门店', className: 'hidden md:table-cell whitespace-nowrap', cell: (r: ComplaintRow) => r.storeName }] : []),
    {
      key: 'guest',
      header: '手牌 · 客人',
      className: 'whitespace-nowrap max-sm:pl-4',
      cell: (r) => (
        <>
          <b className="num">{r.tagCode}</b>
          <span className="block text-[12px] text-ink-3">{r.guest}</span>
          <span className="num block text-[12px] text-ink-3 sm:hidden">{whenOf(r)}</span>
        </>
      ),
    },
    { key: 'tag', header: '类型', className: 'hidden sm:table-cell', cell: typeBadge },
    {
      key: 'note',
      header: '内容',
      cell: (r) => (
        <>
          <span className={cn('block max-w-[28rem] min-w-[7rem] break-words whitespace-normal', r.removed && 'text-ink-3 line-through')}>{r.note}</span>
          <span className="block max-w-[28rem] truncate text-[12px] text-ink-3">{r.removed ? '已撤下 · 选中看原因、谁撤的' : r.resolved ? `处理：${r.resolved.note}` : `${r.createdByName} 登记`}</span>
          <span className="mt-1 flex flex-wrap gap-1 sm:hidden">
            {typeBadge(r)}
            {statusBadge(r)}
          </span>
        </>
      ),
    },
    { key: 'status', header: '状态', align: 'right', className: 'hidden pr-4 last:pr-4 sm:table-cell', cellTestId: (r) => `complaint-status-${r.remarkId}`, cell: statusBadge },
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="complaints-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">客诉台账</h1>
        <span className="text-[12.5px] text-ink-3" data-testid="complaints-who">
          {session.storeName} · {session.staff.displayName}
          {!access.see && ' · 只能登记'}
        </span>
        <NavLink to={LEGACY_PATHS.complaints} className="text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="complaints-old">
          旧版客诉台账
        </NavLink>
        <FrontlineLinks current="complaints" />
      </header>
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：统计、筛选、台账 */}
        <section className="flex min-h-[320px] min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="complaints-main">
          <div className="shrink-0 space-y-1.5 border-b border-line px-4 py-2">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <h2 className="text-[15px] font-bold">客诉与特殊关照</h2>
              {access.see && (
                <span className="flex flex-wrap gap-x-3 text-[13px] text-ink-2" data-testid="complaints-stats">
                  <span>
                    客诉待处理 <b className="num text-ink">{stats.waiting}</b>
                  </span>
                  <span>
                    超时 <b className={cn('num', stats.late ? 'text-clay' : 'text-ink')}>{stats.late}</b>
                  </span>
                  <span>
                    特殊关照没标 <b className="num text-ink">{stats.care}</b>
                  </span>
                </span>
              )}
            </div>
            <p className="hidden text-[12.5px] text-ink-3 sm:block">客诉 30 分钟没处理标红；特殊关照也在这本台账里，全店刷手牌能看到，办完一样标已处理。收银台、发卡台的快记也进这里。</p>
            {access.see && (
              <div className="flex flex-wrap items-center gap-1.5" data-testid="complaints-filters">
                {STATUS_ORDER.map((s) =>
                  chip(view.status === s, s === 'open' ? '没处理' : COMPLAINT_STATUS_LABELS[s], () => setView({ status: s }), `complaints-status-${s}`, allQ.data ? counts[s] : undefined),
                )}
                <span className="mx-1 h-5 w-px bg-line" />
                {RANGE_PRESETS.map((k) =>
                  chip(
                    rangeKey === k,
                    RANGE_LABELS[k],
                    () => {
                      setCustom(null);
                      setView({ range: k });
                    },
                    `complaints-range-${k}`,
                  ),
                )}
                {chip(rangeKey === 'custom', custom ? `自选 ${rangeText(custom, today)}` : '自选…', () => void askRange(), 'complaints-range-custom')}
                <span className="mx-1 h-5 w-px bg-line" />
                {chip(!tagFilter, '全部标签', () => setTagFilter(''), 'complaints-tag-all')}
                {(listQ.data?.tags ?? tags).map((t) => chip(tagFilter === t, t, () => setTagFilter(t), `complaints-tag-${t}`))}
                <span className="hidden text-[12px] text-ink-3 md:inline">
                  <Kbd>Tab</Kbd> 换状态 · <Kbd>←</Kbd>
                  <Kbd>→</Kbd> 换范围
                </span>
              </div>
            )}
            {listQ.data?.truncated && <Notice tone="warning" title="超过 500 条，只列了最近的 500 条，请缩短日期范围" data-testid="complaints-truncated" />}
          </div>
          <div className="min-h-0 flex-1 overflow-auto" data-testid="complaints-table">
            {access.see ? (
              <DataTable
                columns={columns}
                rows={rows}
                rowKey={(r) => r.remarkId}
                variant="plain"
                stickyHeader
                loading={listQ.isPending}
                failed={listQ.isError && !listQ.data}
                onRetry={() => void listQ.refetch()}
                onRowClick={(r) => {
                  setSelId(r.remarkId);
                  inputRef.current?.focus();
                }}
                rowLabel={(r) => `${r.tag}，手牌 ${r.tagCode}，${r.note}`}
                rowClassName={(r) =>
                  cn(statusOf(r, nowMs).late && 'bg-clay-soft/50', r.remarkId === sel?.remarkId && 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu', r.removed && 'opacity-70')
                }
                rowTestId={(r) => `complaint-${r.remarkId}`}
                empty={text.trim() && !kit.ask ? `没有对得上「${text.trim()}」的；Esc 清空` : emptyText(range, today, view.status)}
                caption="客诉台账"
                tableClassName="w-full"
              />
            ) : (
              <div className="p-4">
                <Notice tone="info" title={`${NEED_SEE}；前台能看台账暂未开放`} data-testid="complaints-no-see">
                  你可以按 F2 登记客诉、特殊关照（刷卡或敲牌号；客人走了的也能补记），登记了在右边「刚刚」写清；处理要值班经理及以上。
                </Notice>
              </div>
            )}
          </div>
        </section>

        {/* 右：刚刚、选中这一条、别的地方也能记 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 lg:w-[400px] lg:shrink-0 lg:overflow-y-auto" data-testid="complaints-side">
          <RecentBox
            list={recent}
            pending={pend.pending?.summary ?? null}
            onPending={() => void resolvePending()}
            onPick={(r) => {
              if (r.remarkId !== null && rows.some((x) => x.remarkId === r.remarkId)) setSelId(r.remarkId);
            }}
          />
          {access.see && sel && <DetailBox row={sel} nowMs={nowMs} canHandle={access.handle} merged={merged} compact={compact} />}
          <ElsewhereBox />
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="complaints-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="complaints-input-label">
              {kit.ask ? (kit.ask.title.startsWith('结果待确认') ? '待确认' : kit.ask.title.startsWith('登记') ? '登记' : kit.ask.title.startsWith('自选') ? '日期' : '处理') : '客诉'}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return onAskInput(e.target.value);
                setText(e.target.value.slice(0, 40));
              }}
              onKeyDown={onAskKey}
              placeholder={placeholder}
              aria-label={kit.ask ? kit.ask.title : '找手牌、内容'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="complaints-input"
            />
          </div>
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:overflow-visible md:pb-0" data-testid="complaints-keys">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => {
                  if (k.key === 'ArrowDown') return no('输入框空着时 ↑↓ 选一条，Enter 处理它');
                  window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }));
                }}
                className="tap relative flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
                data-testid={`complaints-key-${k.key}`}
              >
                <Kbd>{'label' in k ? k.label : k.key}</Kbd> {k.name}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="complaints-ask">
          <AskPanel kit={kit} />
          {!kit.ask && pend.pending && pendHidden && (
            <button
              type="button"
              onClick={() => void resolvePending()}
              className="tap relative w-full rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-3.5 py-2 text-left text-[13px] font-semibold"
              data-testid="complaints-pending-reopen"
            >
              还有一笔结果待确认（{pend.pending.summary}），点这里处理
            </button>
          )}
          {!kit.ask && !(pend.pending && pendHidden) && (
            <p className="hidden rounded-[14px] border border-line bg-card px-3.5 py-2.5 text-[12.5px] text-ink-3 lg:block" data-testid="complaints-ask-idle">
              <span className="mb-0.5 block font-semibold text-ink-2">就地问一句</span>
              F2 登记、Enter 处理时，在这里一步一步问；数字键选，回车确定，Esc 回上一步。
            </p>
          )}
        </div>
      </footer>
    </div>
  );
}
