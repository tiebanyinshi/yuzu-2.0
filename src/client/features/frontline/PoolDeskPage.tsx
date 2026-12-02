/**
 * 前端线第三波第 5–6 组：泡池新版，放在 /crm/new/pool，旧版 /crm/pool 不动（docs/FRONTLINE.md 第 5、9 节）。
 * 照「收银员工作台」demo 的泡池页整页重做，不弹窗；验收单 docs/FRONTLINE_POOL.md，要主线补的 docs/FRONTLINE_POOL_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 A 泡池技师单独一队用柚子现成的「技师类型」（「搓背·男汤」「搓背·女汤」，后台建）：页签就是这几队（poolDeskModel.ts）；
 *   2 A 照原型：第三步不刷工牌直接回车 = 轮钟派给轮到的；刷了工牌（或输工号）一律算点钟；
 *   3 C 「点钟不动牌」是全店钟房规则的一项设置，要店主确认，这一页不改设置：照服务端现在的规则排位，规则写在表头上面；
 *   4 A 照原型：选中在做的师傅回车或 F5 下钟；
 *   5 C 价目表「泡池」分类，每项一个价，输首字母选；没有这个分类时提示去价目表建；
 *   6 A 客人不是这一边的（男汤刷到女宾手牌）：右下问一句，回车确认才继续；
 *   7 A 这一页不放「绑工牌」，到技师管理绑（技师管理那边还没有绑工牌的入口，现在照旧在旧版泡池绑，接口清单第 3 项）；
 *   8 A 泡池自己的等候（派了才挂账）：柚子没有这个接口，入口留着（F9、右栏「等候」），写「暂未开放」。
 *
 * 版面：左边几队的页签、空闲 / 在做、规则一句、排位表；右边「刚刚」「选中的师傅」「这一单」「等候」；
 * 底部左是步骤（1 手牌 → 2 项目 → 3 技师）、整页唯一的输入框、提示一句和一排键，右是「就地问一句」与「结果待确认」。
 * 接口都是柚子现成的：看板 GET /api/clockroom（10 秒刷新）、认客人 GET /api/pool/guest、认工牌 GET /api/pool/technician、
 * 锁牌外出 GET /api/frontdesk/visits/:id 的 awayLock（有 frontdesk.read 的第一步就拦）、派钟 POST /api/clockroom/dispatch（马上上钟、挂到手牌，带操作编号走「结果待确认」）、
 * 下钟 POST /api/clockroom/sessions/:id/finish（没有操作编号，不走结果待确认；回话没收到的重取看板以表里为准）。
 * 认刷卡用新版共用的 deskCard.ts（useDeskCardSwipe），第一步认手牌、第三步认工牌，怎么分开见 poolDeskCard.ts。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import { PRICE_TIER_LABELS, type PriceTier } from '@shared/catalog';
import { techFilterOf, type BoardTechnician, type ClockroomBoard } from '@shared/clockroom';
import { normalizeTagCode, TAG_CODE_PATTERN, type VisitDetail } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { pinyinInitials } from '@shared/pinyin-initials';
import { POOL_SIDE_LABELS, type PoolGuest, type PoolTechnician } from '@shared/pool';
import { CALL_TYPE_LABELS, canServe, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { serverNowMs, useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Kbd, Notice, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { clockKey, useClockroom } from '../clockroom/ClockroomPage';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { AskPanel, useAsk } from './deskKit';
import { FrontlineLinks } from './FrontlineNav';
import { LEGACY_PATHS } from './frontlinePaths';
import { isBadgeCode, POOL_SWIPE_TEXT, poolCardLookup, poolCardProblem, poolSwipePaused, swipeMessageFor } from './poolDeskCard';
import {
  afterDispatchText,
  afterFinishText,
  JUST_MS,
  type PoolQueue,
  matchItems,
  needsTier,
  POOL_CATEGORY,
  poolItems,
  poolPrice,
  poolQueues,
  queueTechs,
  rotationPick,
  ruleText,
  techNoOf,
} from './poolDeskModel';
import { OrderBox, QueueTable, RecentBox, TechBox, WaitBox, type DeskAct, type PoolRecent } from './poolDeskSide';
import { createDigitHold } from './roomDeskModel';

const DISPATCH_URL = '/api/clockroom/dispatch';
/** 正在下的这一单：客人、项目（价格档），zoneOk 是「不是这一边的客人」问过、确认了的那一边 */
type Order = { guest: PoolGuest; zoneOk: PoolGuest['zone'] | null; itemId: number | null; tier: PriceTier | null };
type Hint = { text: string; tone: 'ok' | 'warn' | 'error' };
const label = (t: Pick<BoardTechnician, 'techNo' | 'name' | 'nickname'>) => `${t.techNo} ${t.nickname || t.name}`;
const itemsLine = (list: ServiceItem[]) =>
  list
    .slice(0, 6)
    .map((i) => `${pinyinInitials(i.name)} ${i.name}`)
    .join('、');

export function PoolDeskPage() {
  const session = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const canRead = session.technicians && can('technician.dispatch');
  // 派钟要「前台操作」（服务端 guard technician.dispatch + frontdesk.operate）；只有派钟权限的岗位能看、能下钟
  const canDispatch = can('frontdesk.operate');

  const boardQ = useClockroom();
  const board = boardQ.data ?? null;
  const catalog = useCatalog();
  const now = useServerNow(board?.serverTime, 15_000);
  const tierByGrade = board?.techRules.tierByGrade ?? false;

  const queues = useMemo(() => (board ? poolQueues(board.kinds, board.technicians) : []), [board]);
  const [kind, setKind] = useState('');
  const cur = queues.find((q) => q.kind === kind) ?? queues[0] ?? null;
  const side = cur?.side ?? 'male';
  const rows = useMemo(() => (board && cur ? queueTechs(board.technicians, cur.kind) : []), [board, cur]);
  const [selId, setSelId] = useState<number | null>(null);
  const sel = rows.find((t) => t.id === selId) ?? rows[0] ?? null;
  const sessionOf = (t: BoardTechnician) => (t.busy ? (board?.sessions.find((s) => s.id === t.busy!.sessionId) ?? null) : null);

  const [order, setOrder] = useState<Order | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const items = useMemo(() => poolItems(catalog.data?.items ?? [], side), [catalog.data, side]);
  // 项目只从这一边能做的里取（换了一队、那一项不在这一边的就当没选，turnQueue 里清掉并提示）
  const item = order?.itemId ? (items.find((i) => i.id === order.itemId) ?? null) : null;
  const next = rotationPick(rows, item, tierByGrade);
  const [text, setText] = useState('');
  const [hint, setHint] = useState<Hint | null>(null);
  const [recent, setRecent] = useState<PoolRecent | null>(null);
  const [ruleOpen, setRuleOpen] = useState(false);
  /** 正在认客人（GET /api/pool/guest）：这时刷卡不读 */
  const [looking, setLooking] = useState(false);
  const say = (title: string, body: string | undefined, tech: BoardTechnician | null, tone: PoolRecent['tone'] = 'ok') => {
    setRecent({ title, body, techId: tech?.id ?? null, techLabel: tech ? tech.techNo : null, tone, at: serverNowMs() });
    setHint({ text: title, tone });
  };
  const no = (text: string, tone: Hint['tone'] = 'error') => setHint({ text, tone });

  /**
   * 就地问一句有选项时按的单个数字先等一下再选（roomDeskModel 的 createDigitHold，150 毫秒，照休闲娱乐）：
   * 键盘式读卡器打卡号时头几个字先进页面，卡号以 1–9 开头就会把选项按下去；等的这一下里又来了字就不算
   */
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

  // ── 结果待确认：派钟（bill_post，地址是派钟接口）有一笔没收到结果就先处理它，别的写操作都先不做 ──
  const allPending = useFrontdeskPending();
  const waiting = useMemo(() => allPending.find((p) => p.type === 'bill_post' && p.url === DISPATCH_URL) ?? null, [allPending]);
  const op = useFrontdeskOp<ClockroomBoard | true>({
    type: 'bill_post',
    visitId: waiting?.visitId ?? order?.guest.visitId ?? null,
    staffName: session.staff.displayName,
    pick: () => true,
  });
  const [pendHidden, setPendHidden] = useState(false);
  const refresh = (b?: ClockroomBoard | true | null) => {
    if (b && b !== true) qc.setQueryData(clockKey, b);
    void boardQ.refetch();
  };
  useEffect(() => {
    if (op.state.phase !== 'error') return;
    say('派钟没成', op.state.message, null, 'error');
    op.clearError();
  }, [op.state]); // eslint-disable-line react-hooks/exhaustive-deps
  const lastWait = useRef<string | null>(null);
  const resolvedKey = useRef<string | null>(null);
  useEffect(() => {
    const key = waiting?.key ?? null;
    const prev = lastWait.current;
    lastWait.current = key;
    if (key && key !== prev) {
      setPendHidden(false);
      say(`结果待确认：${waiting!.tagCodes.join('、')} ${waiting!.summary}`, '网络断了，没收到结果。查回、按原内容重提、确认作废，都在右下', null, 'warn');
    } else if (!key && prev) {
      refresh();
      // 查回、重提生效的由处理区回调写「核对过了」；等一下还没回调的，就是确认作废了：这一单还在手上，可以重新派
      const timer = window.setTimeout(() => {
        if (resolvedKey.current !== prev)
          say('那一笔待确认处理完了：确认作废，没有派钟、没挂账', orderRef.current ? '这一单还在手上，回车可以重新派，或 Esc 取消' : '可以重新刷手牌派钟', null, 'warn');
      }, 800);
      return () => window.clearTimeout(timer);
    }
  }, [waiting?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  const blocked = () => {
    if (!waiting) return false;
    setPendHidden(false);
    no('先处理右下「结果待确认」那一步：查回、按原内容重提或确认作废；处理完之前不能派钟、下钟');
    return true;
  };

  const stepHint = (o: Order | null, it: ServiceItem | null): string => {
    if (!o) return '刷客人手牌或输牌号，回车';
    if (!it) return items.length ? `手牌 ${o.guest.tagCode}：输项目首字母（${itemsLine(items)}）` : `价目表里还没有「${POOL_CATEGORY}」分类的项目：请在价目表建「${POOL_CATEGORY}」分类，每项一个价`;
    const n = rotationPick(rows, it, tierByGrade);
    return `${it.name}：刷技师工牌点钟，或直接回车按轮钟派${n ? `（轮到 ${label(n)}）` : '（现在没有空闲的师傅）'}`;
  };

  // ── 第一步：认客人 ──
  const takeTag = async (code: string) => {
    if (orderRef.current?.guest.tagCode === code) return no(`${code} 本次已刷`, 'warn');
    setLooking(true);
    let g: PoolGuest;
    try {
      g = await api.get<PoolGuest>(`/api/pool/guest?code=${encodeURIComponent(code)}`);
      // 锁牌外出：PoolGuest 不带锁牌状态，有前台查看权限的读一次这次来访（同收银台、餐厅入口），锁着就不开单；
      // 没有这个权限的（或读不到的）照旧到派钟时由服务端拦（TAG_AWAY_LOCKED，写原话）
      const lock = can('frontdesk.read')
        ? await api.get<VisitDetail>(`/api/frontdesk/visits/${g.visitId}`).then(
            (v) => v.awayLock ?? null,
            () => null,
          )
        : null;
      if (lock) return no(`手牌 ${g.tagCode} 锁牌外出中（锁到 ${formatTime(lock.lockUntil)}），不能下单；客人回来先到收银台解锁`);
    } catch (e) {
      return no(errorMessage(e));
    } finally {
      setLooking(false);
    }
    const o: Order = { guest: g, zoneOk: null, itemId: null, tier: null };
    if (g.zone !== side) {
      const v = await kit.askFor({
        title: `手牌 ${g.tagCode} 是${g.zone === 'female' ? '女宾' : '男宾'}，这里是${POOL_SIDE_LABELS[side]}`,
        prompt: '确认是这位客人？回车接着下单；刷错了按 Esc 重刷',
        options: [
          { label: '是这位客人，接着下单', sub: '回车', value: 'yes' },
          { label: '刷错了，重刷', sub: 'Esc', value: 'no' },
        ],
      });
      if (v !== 'yes') return no('重新刷客人手牌', 'warn');
      o.zoneOk = side;
    }
    setOrder(o);
    setHint({ text: stepHint(o, null), tone: items.length ? 'ok' : 'error' });
  };

  // ── 第二步：项目（输首字母；有几档价的先问档） ──
  const pickItem = async (o: Order, it: ServiceItem) => {
    let tier: PriceTier | null = null;
    if (needsTier(it, tierByGrade)) {
      const v = await kit.askFor({
        title: `${it.name} · 选价格档`,
        prompt: '这一项有几档价（价格不跟技师等级时要选）',
        options: it.prices.map((p) => ({ label: `${PRICE_TIER_LABELS[p.tier]} ${formatYuan(p.price)}`, value: p.tier })),
      });
      if (v === null) return;
      tier = v as PriceTier;
    }
    const n: Order = { ...o, itemId: it.id, tier };
    setOrder(n);
    setHint({ text: stepHint(n, it), tone: 'ok' });
  };
  const takeItem = async (o: Order, raw: string): Promise<boolean> => {
    const hits = matchItems(raw, items);
    if (!hits.length) return false;
    let it = hits[0]!;
    if (hits.length > 1) {
      const v = await kit.askFor({
        title: `「${raw}」对上 ${hits.length} 项`,
        prompt: '是哪一项？',
        options: hits.slice(0, 9).map((h) => ({ label: h.name, sub: formatYuan(h.prices[0]?.price ?? 0), value: String(h.id) })),
      });
      if (v === null) return true;
      it = hits.find((h) => String(h.id) === v) ?? it;
    }
    await pickItem(o, it);
    return true;
  };

  // ── 第三步：派钟（tech 为 null = 不刷工牌直接回车，轮钟派给轮到的；刷了工牌、输了工号 = 点钟） ──
  const dispatch = async (tech: BoardTechnician | null) => {
    const o = orderRef.current;
    if (!o || !item || !board || !cur) return;
    if (blocked()) return;
    if (!canDispatch) return no('只能看、下钟：派钟要前台「接待、挂账」权限');
    if (o.guest.zone !== side && o.zoneOk !== side) {
      const v = await kit.askFor({
        title: `手牌 ${o.guest.tagCode} 是${o.guest.zone === 'female' ? '女宾' : '男宾'}，这里是${POOL_SIDE_LABELS[side]}`,
        prompt: '确认给这位客人派？回车继续；Esc 不派',
        options: [
          { label: '是这位客人，接着派', sub: '回车', value: 'yes' },
          { label: '不派了', sub: 'Esc', value: 'no' },
        ],
      });
      if (v !== 'yes') return;
      setOrder({ ...o, zoneOk: side });
    }
    let t = tech;
    let call: CallType = 'designated';
    if (!t) {
      t = rotationPick(rows, item, tierByGrade);
      call = 'rotation';
      if (!t) return no(`现在没有空闲、会做「${item.name}」的师傅。等候（派了才挂账）暂未开放：先请客人稍等，有人下钟再派；客人点名的刷那位师傅的工牌`);
    } else {
      if (t.kind.trim() !== cur.kind) return no(`${label(t)} 是「${t.kind.trim() || '没设类型'}」的，不在这一队（${cur.kind}）`);
      if (t.busy) return no(`${label(t)} 在做，做完才能接；直接回车按轮钟派别人`);
      const why = canServe(t, item, tierByGrade);
      if (why) return no(`${label(t)} ${why}，换一位`);
    }
    const p = poolPrice(item, t, tierByGrade, o.tier);
    if (p.unit === null) return no(`「${item.name}」没有这一档的价格，请到价目表核对`);
    const picked = t;
    const done = await op.submit((key) => ({
      url: DISPATCH_URL,
      body: {
        clientKey: key,
        visitId: o.guest.visitId,
        itemId: item.id,
        tier: p.sendTier,
        quantity: 1,
        technicianId: picked.id,
        callType: call,
        startNow: true,
        expectedTotal: p.unit!,
      },
      tagCodes: [o.guest.tagCode],
      summary: `泡池 ${item.name}（${label(picked)} · ${CALL_TYPE_LABELS[call]}）`,
      amount: p.unit,
    }));
    if (!done) return;
    refresh(done);
    setOrder(null);
    setSelId(picked.id);
    say(
      `${POOL_SIDE_LABELS[side]}：手牌 ${o.guest.tagCode} ${item.name} 派给 ${label(picked)}（${CALL_TYPE_LABELS[call]}）`,
      `已上钟计时，${afterDispatchText(call, board.rules)}；${formatYuan(p.unit)} 挂到手牌，记进技师业绩`,
      picked,
    );
  };

  // ── 下钟（选中在做的回车，或 F5） ──
  const finish = async (t: BoardTechnician | null) => {
    if (!t) return no('这一队还没有技师');
    if (blocked()) return;
    const s = sessionOf(t);
    if (!t.busy || !s) return no(`${label(t)} 没有在做的`);
    if (s.status === 'waiting') return no(`${label(t)} 的「${s.itemName}」还没上钟（派了没上）：到钟房或房态处理`);
    // 下钟接口没有操作编号（同钟房），不走「结果待确认」：被服务端明确拒绝的写「没下钟」；回话没收到的（断网、超时、服务器出错）可能已经下了，重取看板以表里为准
    try {
      const b = await api.post<ClockroomBoard>(`/api/clockroom/sessions/${s.id}/finish`);
      refresh(b);
      // 今天做了几个照服务端（当天有效、带技师的明细合计，派钟挂账那一刻已经算进去，下钟不再加）
      const done = b.technicians.find((x) => x.id === t.id)?.todayClocks ?? t.todayClocks;
      say(`${label(t)} 下钟（手牌 ${s.tagCode} ${s.itemName}）`, `${afterFinishText(s.callType, b.rules)}；今天做了 ${done} 个`, t);
    } catch (e) {
      refresh();
      if (isRejected(e)) say(`${label(t)} 没下钟`, errorMessage(e), t, 'error');
      else say(`${label(t)} 下钟结果没收到`, `${errorMessage(e)}；已重取看板，以表里为准，还在做的再按一次`, t, 'warn');
    }
  };

  /** 敲了工号：在全部技师里找（不只这一队，找到别队的提示不在这一队） */
  const techByNo = (no: string) => board?.technicians.find((t) => t.active && t.techNo.toUpperCase() === no) ?? null;
  /** 换到一队；选好的项目不在新一边能做的里（例如只限女宾的换到男汤）就清掉，返回要提示的那一句 */
  const switchQueue = (q: PoolQueue): string | null => {
    setKind(q.kind);
    const o = orderRef.current;
    if (!o?.itemId || poolItems(catalog.data?.items ?? [], q.side).some((x) => x.id === o.itemId)) return null;
    setOrder({ ...o, itemId: null, tier: null });
    return `「${item?.name ?? '刚才那一项'}」不在${POOL_SIDE_LABELS[q.side]}这一边，重新输项目（手牌 ${o.guest.tagCode} 还在）`;
  };
  const locate = (t: BoardTechnician): string | null => {
    const q = queues.find((x) => x.kind === t.kind.trim());
    setSelId(t.id);
    return q ? switchQueue(q) : null;
  };

  const enter = async () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    const o = order;
    if (raw) {
      setText('');
      const tag = normalizeTagCode(raw);
      const asTag = TAG_CODE_PATTERN.test(tag);
      if (!o) {
        if (raw.startsWith('#')) {
          const t = techNoOf(raw) ? techByNo(techNoOf(raw)!) : null;
          if (!t) return no(`没有工号 ${raw.slice(1)} 的在职技师`);
          locate(t);
          return no(`选中了 ${label(t)}`, 'ok');
        }
        if (asTag) return takeTag(tag);
        if (matchItems(raw, items).length) return no('先刷客人手牌，再输项目');
        return no(`没有找到「${raw}」：手牌输 A8061 这样的牌号，项目输首字母，技师输 #工号`);
      }
      if (!item) {
        if (await takeItem(o, raw)) return;
        if (asTag) return takeTag(tag);
        return no(items.length ? `没有对得上「${raw}」的项目：输项目首字母（${itemsLine(items)}）` : stepHint(o, null));
      }
      const no_ = techNoOf(raw);
      const t = no_ ? techByNo(no_) : null;
      if (t) return dispatch(t);
      if (asTag) return no(POOL_SWIPE_TEXT.notBadge(tag));
      if (await takeItem(o, raw)) return;
      return no(`没有找到「${raw}」：第三步刷技师工牌或输工号（点钟），直接回车按轮钟派`);
    }
    if (o && item) return dispatch(null);
    if (o) return no(stepHint(o, null));
    if (sel?.busy) return finish(sel);
    no('先刷客人手牌（或输牌号）；选中在做的师傅回车是下钟', 'warn');
  };
  const back = () => {
    if (waiting && !pendHidden) return setPendHidden(true);
    if (text) return setText('');
    if (order?.itemId) {
      setOrder({ ...order, itemId: null, tier: null });
      return no(`退回到选项目：${stepHint(order, null)}`, 'warn');
    }
    if (order) {
      setOrder(null);
      return no('已取消这一单', 'warn');
    }
    no('没有要退回的', 'warn');
  };
  const turnQueue = (delta: number) => {
    if (queues.length < 2 || !cur) return;
    const i = queues.findIndex((q) => q.kind === cur.kind);
    const q = queues[(i + delta + queues.length) % queues.length]!;
    setSelId(null);
    const cleared = switchQueue(q);
    if (cleared) return no(`换到 ${q.kind}：${cleared}`, 'warn');
    no(`换到 ${q.kind}${order ? `（手上这一单还在：手牌 ${order.guest.tagCode}）` : ''}`, 'ok');
  };
  const moveSel = (delta: number) => {
    if (!rows.length) return;
    const i = Math.max(
      0,
      rows.findIndex((t) => t.id === sel?.id),
    );
    setSelId(rows[Math.max(0, Math.min(rows.length - 1, i + delta))]!.id);
  };

  // 认刷卡（共用部件 deskCard.ts）：第一步认手牌；手上有单时先认工牌（poolDeskCard.ts 的 lookup），刷到工牌算点钟
  const badges = useRef(new Map<string, PoolTechnician>()).current;
  const mode = () => (orderRef.current ? 'tech' : 'guest');
  useDeskCardSwipe<{ text: string; askText: string }>({
    active: canRead && !!board,
    paused: kit.ask ? poolSwipePaused(kit.ask.title) : null,
    lookup: poolCardLookup({ mode, canFrontdesk: can('frontdesk.read'), badges }),
    opKey: order ? `order:${order.guest.tagCode}` : 'idle',
    // 同一单（这张手牌）再刷不读：「A8061 本次已刷」
    isDuplicate: (c) => orderRef.current?.guest.tagCode === c,
    check: poolCardProblem,
    snapshot: () => ({ text, askText: kit.text }),
    restore: (x) => {
      digitHold.cancel();
      digitHeld.current = null;
      setText(x.text);
      if (kit.ask && kit.text !== x.askText && !/^[1-9]$/.test(x.askText)) kit.onInput(x.askText);
    },
    onTag: (hit) => {
      if (op.busy || looking) {
        no('正在认客人或派钟，刷卡没有读；等这一步做完再刷', 'warn');
        return false;
      }
      const o = orderRef.current;
      if (isBadgeCode(hit.code)) {
        const b = badges.get(hit.code);
        const t = b ? (board?.technicians.find((x) => x.id === b.id) ?? null) : null;
        if (!t) {
          no(`刷到工牌（${b ? label(b) : hit.code}），钟房的名单里还没有这位，稍等再刷`, 'warn');
          return false;
        }
        if (!o) return false;
        if (!item) {
          no(POOL_SWIPE_TEXT.badgeTooEarly(label(t)), 'warn');
          return false;
        }
        void dispatch(t);
        return true;
      }
      // 手牌：第一步认客人；第二步（还没选项目）换一位客人；第三步提示这是手牌，不是工牌
      if (o && item) {
        no(POOL_SWIPE_TEXT.notBadge(hit.code));
        return false;
      }
      void takeTag(hit.code);
      return true;
    },
    onMessage: (m: CardMessage) => no(swipeMessageFor(m, mode()).text, m.tone),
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

  // 全页按键（照 demo）：直接敲字就进输入框；Enter 确定 / 派钟 / 下钟；F5 下钟；F9 派等候（暂未开放）；Tab 换一队；↑↓ 选师傅；Esc 一层层退
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return no('先完成右下这一步，或按 Esc 返回', 'warn');
        if (e.key === 'F5') return void finish(sel);
        if (e.key === 'F9') return no('等候（没有空闲师傅时排队，派了才挂账）暂未开放：有人下钟再派', 'warn');
        return no(`${e.key} 在这一页没有用：F5 下钟；这一页不绑工牌（店长在旧版泡池右上绑）`, 'warn');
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
      if (kit.onWindowKey(e)) return;
      if (!plain) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void enter();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        back();
      } else if (e.key === 'Tab') {
        e.preventDefault();
        turnQueue(e.shiftKey ? -1 : 1);
      } else if ((e.key === 'ArrowUp' || e.key === 'ArrowDown') && !text) {
        e.preventDefault();
        moveSel(e.key === 'ArrowDown' ? 1 : -1);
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

  if (!canRead) return <Navigate to="/crm" replace />;
  const fresh = recent && recent.tone !== 'error' && now - recent.at < JUST_MS ? recent : null;
  const freeCount = rows.filter((t) => t.position !== null && techFilterOf(t) === 'idle' && !t.booking?.locked).length;
  const busyCount = rows.filter((t) => t.busy).length;
  const ready = !!order && !!item;
  const price = item ? poolPrice(item, null, tierByGrade, order?.tier ?? null) : null;
  const shownNext = ready ? next : rotationPick(rows, null, tierByGrade);
  const step = !order ? 0 : !item ? 1 : 2;
  const otherSide = queues.find((q) => q.side !== side);
  const keys = [
    { key: 'Enter', name: ready ? '派钟上钟' : !order && sel?.busy ? '下钟' : '确定', on: true },
    { key: 'F5', name: '下钟', on: !!sel?.busy },
    { key: 'F9', name: '派等候（暂未开放）', on: false },
    { key: 'Escape', label: 'Esc', name: '退一步', on: true },
    { key: 'Tab', name: queues.length > 1 ? `换${otherSide ? POOL_SIDE_LABELS[otherSide.side] : '一队'}` : '换一队', on: queues.length > 1 },
    { key: 'ArrowDown', label: '↑↓', name: '选师傅', on: rows.length > 1 },
  ];
  const acts: DeskAct[] = sel
    ? [
        { key: 'Enter', name: ready ? '派钟上钟' : sel.busy ? '下钟' : '刷手牌开单', on: ready || !!sel.busy || !order },
        { key: 'F5', name: '下钟', on: !!sel.busy, why: '没有在做的' },
        { key: 'F9', name: '派等候的第一位（暂未开放）', on: false, why: '暂未开放' },
      ]
    : [];
  const techLine =
    !order || !item
      ? shownNext
        ? `轮钟 · 轮到 ${label(shownNext)}`
        : '现在没有空闲的师傅'
      : next
        ? `轮钟 · 轮到 ${label(next)}（直接回车）；刷工牌算点钟`
        : '没有空闲、会做的师傅（等候暂未开放）；刷工牌点钟';
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车')
    : step === 0
      ? '刷客人手牌或输牌号（例如 A8061）'
      : step === 1
        ? `项目首字母：${itemsLine(items) || `价目表还没有「${POOL_CATEGORY}」分类`}`
        : '刷技师工牌或输工号（点钟）；直接回车按轮钟派';
  const shownHint = hint ?? { text: stepHint(order, item), tone: 'ok' as const };

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="pool-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold" data-testid="pool-title">
          泡池 · {POOL_SIDE_LABELS[side]}
        </h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
          {!canDispatch && ' · 只能看、下钟'}
        </span>
        <NavLink to={LEGACY_PATHS.pool} className="text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="pool-old">
          旧版泡池
        </NavLink>
        <FrontlineLinks current="pool" />
      </header>
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-2 overflow-y-auto p-2 sm:gap-4 sm:p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：几队的页签、空闲 / 在做、规则、排位表 */}
        <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="pool-main">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
            <div role="tablist" aria-label="泡池的队" className="flex flex-wrap gap-1" data-testid="pool-tabs">
              {queues.map((q) => {
                const list = board ? queueTechs(board.technicians, q.kind) : [];
                return (
                  <button
                    key={q.kind}
                    type="button"
                    role="tab"
                    aria-selected={q.kind === cur?.kind}
                    onClick={() => {
                      setSelId(null);
                      const cleared = switchQueue(q);
                      if (cleared) no(`换到 ${q.kind}：${cleared}`, 'warn');
                      inputRef.current?.focus();
                    }}
                    className={cn('tap relative h-9 rounded-full px-3.5 text-[14px] font-semibold', q.kind === cur?.kind ? 'bg-pine text-paper' : 'text-ink-2 hover:bg-paper-3')}
                    data-testid={`pool-tab-${q.kind}`}
                  >
                    {q.kind} <span className="num ml-1 opacity-80">{list.length} 位</span>
                  </button>
                );
              })}
            </div>
            {cur && (
              <span className="flex flex-wrap items-center gap-1.5 text-[13px]" data-testid="pool-stats">
                <span className="rounded-full bg-pine-tint px-2.5 py-0.5 font-semibold text-pine">
                  空闲 <b className="num">{freeCount}</b>
                </span>
                <span className="rounded-full bg-lake-soft px-2.5 py-0.5 font-semibold text-lake">
                  在做 <b className="num">{busyCount}</b>
                </span>
                <span className="rounded-full bg-paper-3 px-2.5 py-0.5 font-semibold text-ink-3 max-sm:hidden">等候 暂未开放</span>
              </span>
            )}
            {queues.length > 1 && (
              <span className="text-[12px] text-ink-3 max-sm:hidden">
                <Kbd>Tab</Kbd> 换一队
              </span>
            )}
          </div>
          {cur && board && (
            // 窄屏（商米 V3）收成一行，点开看全句；宽屏照常折行
            <p
              className={cn('shrink-0 border-b border-line px-4 py-1.5 text-[12.5px] text-ink-2', !ruleOpen && 'max-sm:truncate')}
              onClick={() => (setRuleOpen((x) => !x), inputRef.current?.focus())}
              title={ruleOpen ? undefined : '点开看全句'}
              data-testid="pool-rule"
            >
              泡池队：技师类型「{cur.kind}」 · {ruleText(board.rules)}（钟房规则，全店一条；改成「点钟不动牌」要店主确认后在后台改）
            </p>
          )}
          <div className="min-h-0 flex-1 overflow-y-auto p-2">
            {boardQ.isError ? (
              <LoadFailed title="排位没取到" onRetry={() => void boardQ.refetch()} />
            ) : boardQ.isPending ? (
              <Skeleton className="h-40" />
            ) : !cur ? (
              <Notice tone="info" title="还没有泡池的技师队" data-testid="pool-empty">
                请在「技师管理」建「搓背·男汤」「搓背·女汤」两个技师类型，把搓背师傅设成这个类型（类型名里带「男汤」「女汤」的就是泡池的队，各排各的）。
              </Notice>
            ) : rows.length === 0 ? (
              <Notice tone="info" title={`「${cur.kind}」这一队还没有技师`} data-testid="pool-empty">
                在「技师管理」把搓背师傅的类型设成「{cur.kind}」，再到钟房上牌。
              </Notice>
            ) : (
              <QueueTable
                rows={rows}
                selId={sel?.id ?? null}
                justId={fresh?.techId ?? null}
                nextId={shownNext?.id ?? null}
                sessionOf={sessionOf}
                now={now}
                onPick={(t) => (setSelId(t.id), inputRef.current?.focus())}
              />
            )}
          </div>
        </section>

        {/* 右：刚刚、选中的师傅、这一单、等候 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[400px] lg:shrink-0" data-testid="pool-side">
          <RecentBox
            recent={recent}
            onGo={() => {
              const t = board?.technicians.find((x) => x.id === recent?.techId);
              if (!t) return;
              const cleared = locate(t);
              no(`选中了刚才那一位：${label(t)}${cleared ? `；${cleared}` : ''}`, cleared ? 'warn' : 'ok');
              // 焦点回到输入框：接着按回车是对选中的这位（下钟），不是再点一次「刚刚」
              inputRef.current?.focus();
            }}
          />
          {sel && cur && <TechBox t={sel} s={sessionOf(sel)} queue={cur.kind} isNext={sel.id === shownNext?.id} now={now} acts={acts} />}
          <OrderBox
            guest={order?.guest ?? null}
            side={side}
            item={item}
            unit={price?.unit ?? null}
            tierLabel={item && order?.tier && needsTier(item, tierByGrade) ? PRICE_TIER_LABELS[order.tier] : null}
            techLine={techLine}
            itemsHint={items.length ? `${itemsLine(items)}（价目表「${POOL_CATEGORY}」分类，一项一个价）` : `价目表还没有「${POOL_CATEGORY}」分类的项目：请在价目表建「${POOL_CATEGORY}」分类`}
            noItems={!items.length && !!catalog.data}
          />
          <WaitBox freeCount={freeCount} />
        </aside>
      </main>

      {/* 底部：左步骤、输入框、提示、一排键；右「就地问一句」与「结果待确认」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-2 pb-2 sm:pt-3 sm:pb-4 lg:px-6" data-testid="pool-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold sm:mb-2" data-testid="pool-steps">
            {[
              ['手牌', order?.guest.tagCode],
              ['项目', item?.name],
              ['技师', null],
            ].map(([name, v], i) => (
              <span key={name} className="flex items-center gap-1.5">
                <span className={cn('rounded-full px-2.5 py-0.5', v ? 'bg-pine-tint text-pine' : i === step ? 'bg-yuzu-soft text-yuzu-deep ring-1 ring-yuzu' : 'bg-paper-3 text-ink-3')}>
                  {i + 1} {name}
                  {v ? `：${v}` : ''}
                </span>
                <span className="text-ink-4">→</span>
              </span>
            ))}
            <span className="text-ink-3 max-sm:hidden">Enter 派钟上钟</span>
          </div>
          <div className={cn('flex h-12 items-center gap-3 rounded-[14px] border bg-card px-4 sm:h-14', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="pool-input-label">
              {kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : ['手牌', '项目', '技师'][step]}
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
              aria-label={kit.ask ? kit.ask.title : ['客人手牌号', '项目首字母', '技师工号'][step]}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="pool-input"
            />
          </div>
          <p
            className={cn('mt-1.5 min-h-[18px] text-[13px] font-semibold', shownHint.tone === 'error' ? 'text-clay' : shownHint.tone === 'warn' ? 'text-yuzu-deep' : 'text-ink-2')}
            role={shownHint.tone === 'error' ? 'alert' : 'status'}
            data-testid="pool-hint"
            data-tone={shownHint.tone}
          >
            {shownHint.text}
          </p>
          {/* 窄屏（商米 V3）一排键排成一行、横着滑，让排位表多露出几行 */}
          <div className="mt-1.5 flex flex-wrap items-center gap-1.5 max-sm:flex-nowrap max-sm:overflow-x-auto sm:mt-2" data-testid="pool-keys">
            {keys.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
                className={cn(
                  'tap relative flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold',
                  k.on ? 'text-ink-2 hover:border-line-strong' : 'text-ink-4',
                )}
              >
                <Kbd>{k.label ?? k.key}</Kbd> {k.name}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="pool-ask">
          <AskPanel kit={kit} />
          {!kit.ask && waiting && !pendHidden && (
            <div className="max-h-[45vh] overflow-y-auto rounded-[14px] border border-yuzu bg-card px-3.5 py-3 shadow-lift" data-testid="pool-pending">
              <p className="text-[14px] font-bold">
                结果待确认 · {waiting.tagCodes.join('、')} {waiting.summary}
              </p>
              <p className="mb-2 text-[12.5px] text-ink-2">网络断了，没收到结果。原编号已存在本机；不要换编号重做，免得派两次。这一步处理完之前不能派钟、下钟。按 Esc 先收起。</p>
              <PendingPanel
                op={op}
                onResolved={(b) => {
                  resolvedKey.current = waiting.key;
                  refresh(b);
                  setOrder(null);
                  say(`那一笔核对过了：已经派了（${waiting.summary}）`, `手牌 ${waiting.tagCodes.join('、')} 已上钟，挂到手牌`, null);
                }}
              />
              {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
            </div>
          )}
          {!kit.ask && waiting && pendHidden && (
            <button
              type="button"
              onClick={() => setPendHidden(false)}
              className="tap relative w-full rounded-[14px] border border-yuzu bg-yuzu-soft/40 px-3.5 py-2 text-left text-[13px] font-semibold"
              data-testid="pool-pending-reopen"
            >
              还有一笔结果待确认（{waiting.tagCodes.join('、')}），点这里处理
            </button>
          )}
        </div>
      </footer>
    </div>
  );
}
