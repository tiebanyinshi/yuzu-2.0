/**
 * 前端线第三波第 5–6 组：泡池新版；8.3.19 起换到原地址 /crm/pool，8.3.23 旧版删了（docs/FRONTLINE_MERGE.md，docs/FRONTLINE.md 第 9 节）。
 * 照「收银员工作台」demo 的泡池页整页重做，不弹窗；验收单 docs/FRONTLINE_POOL.md，要主线补的 docs/FRONTLINE_POOL_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 A 泡池技师单独一队用柚子现成的「技师类型」（「搓背·男汤」「搓背·女汤」，后台建）：页签就是这几队（poolDeskModel.ts）；
 *   2 A 照原型：第三步不刷工牌直接回车 = 轮钟派给轮到的；刷了工牌（或输工号）一律算点钟；
 *   3 C 「点钟不动牌」是全店钟房规则的一项设置，要店主确认，这一页不改设置：照服务端现在的规则排位，规则写在表头上面；
 *   4 A 照原型：选中在做的师傅回车或 F5 下钟；
 *   5 C 价目表「泡池」分类，每项一个价，输首字母选（合并时改了：见下）；
 *   6 A 客人不是这一边的（男汤刷到女宾手牌）：右下问一句，回车确认才继续；
 *   7 A 这一页不放「绑工牌」（合并时改了：见下）；
 *   8 A 泡池自己的等候（派了才挂账）：柚子没有这个接口，入口留着（F9、右栏「等候」），写「暂未开放」。
 *
 * 店主 2026-12-02 新老页面合并（docs/FRONTLINE_MERGE.md 第 3 节「泡池」），换到原地址之前补的（都只改页面，服务端照旧）：
 *   · 点选项目：「这一单」下面一排项目按钮，触屏不用打字（点了照 pickItem，几档价的照样问档）；
 *   · 项目：价目表里「需要技师」的都能下（同旧版），「泡池」分类排前面（poolItems；12-15 起只列助浴，见下）；
 *   · 男汤 / 女汤两个常驻按钮，不靠技师类型推：这一边没有泡池的队时轮钟派不了，点钟照样能派给任何在岗技师；
 *   · 绑工牌 / 解绑：选中师傅按 F6（「维护技师名册」权限），就地问一句，刷卡或手输芯片号回车绑上（PUT /api/technicians/:id/card）；
 *   · 点钟派给别队、别类型的技师：问一句确认（只能点钟，不能轮钟：刷工牌 = 点钟，需求方 2 A）；
 *   · 读卡器连接状态那一行（共用的 ReaderStatusLine）。
 *
 * 门店 2026-12-14《泡池系统点单逻辑优化详细需求》（docs/FRONTLINE_POOL.md 第 8 节）：技师不会拼音，取消输项目首字母——
 *   · 两级：一级「项目面板」（poolDeskMenu.tsx）按分类列全部能下的项目，点一下选上（几档价的点哪档就是哪档）；
 *     二级是原来的男汤 / 女汤页（排位表、右栏、底部一个输入框，样式与功能不变），只限一边的项目直接到那一边；
 *   · 固定四步：1 项目 → 2 手牌 → 3 技师 → 4 派钟上钟（原来是手牌在前）；派完回项目面板，「刚刚」写在面板上面；
 *   · 下钟、到岗、绑工牌照旧在二级：项目面板右上「排位 · 下钟」的男汤 / 女汤直接进二级（不选项目）。
 *
 * 店主 2026-12-15「项目里面只留助浴的项目，其余的不需要」（docs/FRONTLINE_POOL.md 第 9 节）：项目面板只列「助浴」分类（poolMenu），
 * 别的项目在钟房、康美养生下单；二级、派钟、下钟都不变。
 *
 * 版面（二级）：左边几队的页签、空闲 / 在做、规则一句、排位表；右边「刚刚」「选中的师傅」「这一单」「等候」；
 * 底部左是步骤（1 项目 → 2 手牌 → 3 技师 → 4 派钟上钟）、整页唯一的输入框、提示一句和一排键，右是「就地问一句」与「结果待确认」。
 * 接口都是柚子现成的：看板 GET /api/clockroom（10 秒刷新）、认客人 GET /api/pool/guest、认工牌 GET /api/pool/technician、
 * 锁牌外出 GET /api/frontdesk/visits/:id 的 awayLock（有 frontdesk.read 的第一步就拦）、派钟 POST /api/clockroom/dispatch（马上上钟、挂到手牌，带操作编号走「结果待确认」）、
 * 下钟 POST /api/clockroom/sessions/:id/finish（没有操作编号，不走结果待确认；回话没收到的重取看板以表里为准）、
 * 绑工牌 PUT /api/technicians/:id/card（写绝对值，原样重做不出错；回话没收到的按芯片号读回核对）。
 * 认刷卡用新版共用的 deskCard.ts（useDeskCardSwipe），第一步认手牌、第三步认工牌，怎么分开见 poolDeskCard.ts。
 */
import { useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronLeft } from 'lucide-react';
import { Navigate } from 'react-router';
import { awayUntilText } from '@shared/away-lock';
import type { PriceTier } from '@shared/catalog';
import { techFilterOf, type BoardSession, type BoardTechnician, type ClockroomBoard } from '@shared/clockroom';
import { normalizeTagCode, TAG_CODE_PATTERN } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { POOL_SIDE_LABELS, type PoolGuest, type PoolSide, type PoolTechnician } from '@shared/pool';
import { CALL_TYPE_LABELS, canServe, TECH_TIER_LABELS, type CallType } from '@shared/technicians';
import type { ServiceItem } from '@shared/types';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useCatalog } from '../../lib/queries';
import { serverNowMs, useServerNow } from '../../lib/serverClock';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Kbd, Notice, Skeleton } from '../../components/ui';
import { PendingPanel, useFrontdeskOp, useFrontdeskPending } from '../frontdesk/pending';
import { ReaderStatusLine } from '../frontdesk/TagCardInput';
import { clockroomKey, useClockroom } from './roomQueries';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { AskPanel, useAsk } from './deskKit';
import { bindCardLookup, bindUidOf, isBadgeCode, POOL_SWIPE_TEXT, poolCardLookup, poolCardProblem, poolSwipePaused, swipeMessageFor } from './poolDeskCard';
import {
  afterDispatchText,
  afterFinishText,
  JUST_MS,
  needsTier,
  nextStop,
  poolMenu,
  poolPrice,
  poolQueues,
  poolStops,
  type PoolStop,
  queueTechs,
  rotationPick,
  ruleText,
  techNoOf,
} from './poolDeskModel';
import { PoolMenu } from './poolDeskMenu';
import { OrderBox, QueueTable, RecentBox, TechBox, WaitBox, type DeskAct, type PoolRecent } from './poolDeskSide';
import { createDigitHold } from './roomDeskModel';
import { autoFocusField, autoFocusOn } from '../../lib/keysMode';

const DISPATCH_URL = '/api/clockroom/dispatch';
/**
 * 正在下的这一单：项目（价格档）、客人，zoneOk 是「不是这一边的客人」问过、确认了的那一边。
 * 门店 2026-12-14 起先选项目再刷手牌：选了项目、还没刷手牌时 guest 为 null；回项目面板换项目时手牌留着、itemId 为 null
 */
type Order = { itemId: number | null; tier: PriceTier | null; guest: PoolGuest | null; zoneOk: PoolGuest['zone'] | null };
/** 一级「项目面板」、二级「男汤 / 女汤」（原来的整页） */
type Level = 'menu' | 'desk';
type Hint = { text: string; tone: 'ok' | 'warn' | 'error' };
const label = (t: Pick<BoardTechnician, 'techNo' | 'name' | 'nickname'>) => `${t.techNo} ${t.nickname || t.name}`;
const BIND_PERM = '绑工牌要「维护技师名册」权限（店长）';
const BUSY_ASK = '先完成右下这一步，或按 Esc 返回';
const TO_MENU = '先回项目面板点选项目（Esc）';
const genderText = (g: PoolSide) => (g === 'female' ? '只限女宾' : '只限男宾');

export function PoolDeskPage() {
  const session = useSession();
  const can = useCan();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  // 「钟房派钟」或「泡池」（店主 2026-12-16，男宾部、女宾部只有泡池：服务端只给泡池的钟、只放助浴的项目）
  const canRead = session.technicians && (can('technician.dispatch') || can('technician.pool'));
  // 派钟要「前台操作」（服务端 guard 钟房派钟或泡池 + frontdesk.operate）；只有派钟（或泡池）权限的岗位能看、能下钟
  const canDispatch = can('frontdesk.operate');

  const boardQ = useClockroom();
  const board = boardQ.data ?? null;
  const catalog = useCatalog();
  const now = useServerNow(board?.serverTime, 15_000);
  const tierByGrade = board?.techRules.tierByGrade ?? false;

  // 男汤 / 女汤是两个常驻的按钮（合并前补的，不靠技师类型推）；每一边下面是这一边的几队（技师类型名带「男汤」「女汤」）
  const allQueues = useMemo(() => (board ? poolQueues(board.kinds, board.technicians) : []), [board]);
  const [level, setLevel] = useState<Level>('menu');
  const [side, setSide] = useState<PoolSide>('male');
  const queues = allQueues.filter((q) => q.side === side);
  const [kind, setKind] = useState('');
  const cur = queues.find((q) => q.kind === kind) ?? queues[0] ?? null;
  const [order, setOrder] = useState<Order | null>(null);
  /** 回项目面板换项目时，刚才选的那一项在面板上高亮 */
  const [prevItem, setPrevItem] = useState<number | null>(null);
  const orderRef = useRef(order);
  orderRef.current = order;
  const menu = useMemo(() => poolMenu(catalog.data?.items ?? []), [catalog.data]);
  const item = order?.itemId ? (menu.find((i) => i.id === order.itemId) ?? null) : null;
  // 只限一边的项目（只限女宾的牛奶浴）：Tab 只在那一边的几队里走，换不到另一边
  const stops = poolStops(allQueues).filter((s) => !item?.gender || s.side === item.gender);
  const here: PoolStop = { side, kind: cur?.kind ?? null };
  const rows = useMemo(() => (board && cur ? queueTechs(board.technicians, cur.kind) : []), [board, cur]);
  const [selId, setSelId] = useState<number | null>(null);
  // 选中的可以是别队、别类型的师傅（点钟派给了他、点了「刚刚」）：不在这一队的表里，右栏照样看得到、能下钟
  const sel = rows.find((t) => t.id === selId) ?? board?.technicians.find((t) => t.id === selId && t.active) ?? rows[0] ?? null;
  const sessionOf = (t: BoardTechnician) => (t.busy ? (board?.sessions.find((s) => s.id === t.busy!.sessionId) ?? null) : null);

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
    visitId: waiting?.visitId ?? order?.guest?.visitId ?? null,
    staffName: session.staff.displayName,
    pick: () => true,
  });
  const [pendHidden, setPendHidden] = useState(false);
  const refresh = (b?: ClockroomBoard | true | null) => {
    if (b && b !== true) qc.setQueryData(clockroomKey, b);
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
    if (!it) return o?.guest ? `手牌 ${o.guest.tagCode} 还在：${TO_MENU}接着下单` : `${TO_MENU}；选中在做的师傅回车是下钟`;
    if (!o?.guest) return `已选「${it.name}」（${POOL_SIDE_LABELS[side]}）：刷客人手牌或输牌号，回车；男汤 / 女汤点上面两个按钮换`;
    if (!cur) return `${it.name}：刷技师工牌或输工号点钟（${POOL_SIDE_LABELS[side]}这一边还没有泡池的技师队，轮钟派不了）`;
    const n = rotationPick(rows, it, tierByGrade);
    return `${it.name}：刷技师工牌点钟，或直接回车按轮钟派${n ? `（轮到 ${label(n)}）` : '（现在没有空闲的师傅）'}`;
  };

  // ── 第二步：认客人（门店 2026-12-14 起先选项目再刷手牌） ──
  const takeTag = async (code: string) => {
    const start = orderRef.current;
    if (!start?.itemId) return no(level === 'menu' ? '先点选项目，再刷客人手牌' : `${TO_MENU}，再刷客人手牌`, 'warn');
    if (start.guest?.tagCode === code) return no(`${code} 本次已刷`, 'warn');
    // 认客人、问男女的这一会儿这一单换过了（回了项目面板、取消、换了项目，Codex 审查 #562）：这张手牌是给原来那一单刷的，
    // 不落到新的一单（会挂到别的客人手牌上）；每次改单都换一个新对象，比对象本身就行
    const stale = (c: string) => {
      if (orderRef.current === start) return false;
      no(`手牌 ${c} 是在换单之前刷的，没用上：重新刷客人手牌`, 'warn');
      return true;
    };
    setLooking(true);
    let g: PoolGuest;
    try {
      g = await api.get<PoolGuest>(`/api/pool/guest?code=${encodeURIComponent(code)}`);
      // 锁牌外出：8.3.47 起 PoolGuest 带着（池4），只有派钟权限的岗位也看得到，锁着就不开单；刷完以后才锁的照旧到派钟时由服务端拦（TAG_AWAY_LOCKED，写原话）
      const lock = g.awayLock;
      if (lock) return no(`手牌 ${g.tagCode} 锁牌外出中（${awayUntilText(lock.lockUntil, formatTime)}），不能下单；客人回来先到收银台解锁`);
    } catch (e) {
      return no(errorMessage(e));
    } finally {
      setLooking(false);
    }
    if (stale(g.tagCode)) return;
    const o: Order = { ...start, guest: g, zoneOk: null };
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
      if (stale(g.tagCode)) return;
      o.zoneOk = side;
    }
    setOrder(o);
    setHint(null);
  };

  // ── 第一步：项目（一级「项目面板」点选；几档价的在面板上点哪档就是哪档，没带档的再问一句） ──
  const pickItem = async (it: ServiceItem, picked: PriceTier | null) => {
    if (kit.ask) return no(BUSY_ASK, 'warn');
    let tier = picked;
    if (!tier && needsTier(it, tierByGrade)) {
      const v = await kit.askFor({
        title: `${it.name} · 选价格档`,
        prompt: '这一项有几档价（价格不跟技师等级时要选）',
        options: it.prices.map((p) => ({ label: `${TECH_TIER_LABELS[p.tier]} ${formatYuan(p.price)}`, value: p.tier })),
      });
      if (v === null) return;
      tier = v as PriceTier;
    }
    const o = orderRef.current;
    // 二级是男汤还是女汤：只限一边的项目到那一边；回来换项目、手牌还在的到客人那一边；都不是的留在上一次那一边
    const guestSide = o?.guest && (o.guest.zone === 'male' || o.guest.zone === 'female') ? o.guest.zone : null;
    const to = it.gender ?? guestSide ?? side;
    if (to !== side) {
      setSide(to);
      setKind('');
    }
    setOrder({ itemId: it.id, tier, guest: o?.guest ?? null, zoneOk: o?.zoneOk ?? null });
    setText('');
    setHint(null);
    setLevel('desk');
  };
  /** 回一级「项目面板」：手上刷过的手牌留着（换个项目接着下），选的项目清掉 */
  const goMenu = () => {
    if (kit.ask) return no(BUSY_ASK, 'warn');
    const o = orderRef.current;
    setPrevItem(o?.itemId ?? null);
    setOrder(o?.guest ? { ...o, itemId: null, tier: null } : null);
    setText('');
    setLevel('menu');
    setHint(o?.guest ? { text: `手牌 ${o.guest.tagCode} 还在：点选新项目接着下单；Esc 取消这一单`, tone: 'ok' } : null);
  };
  /** 项目面板右上「排位 · 下钟」：不选项目，直接到这一边的二级（下钟、到岗、绑工牌） */
  const goBoard = (to: PoolSide) => {
    if (kit.ask) return no(BUSY_ASK, 'warn');
    if (to !== side) {
      setSide(to);
      setKind('');
    }
    setSelId(null);
    setLevel('desk');
    setHint({ text: `${POOL_SIDE_LABELS[to]}排位：选中在做的师傅回车下钟；要开单按 Esc 回项目面板点选项目`, tone: 'ok' });
  };

  // ── 第三步：派钟（tech 为 null = 不刷工牌直接回车，轮钟派给轮到的；刷了工牌、输了工号 = 点钟） ──
  const dispatch = async (tech: BoardTechnician | null) => {
    const o = orderRef.current;
    const guest = o?.guest;
    if (!o || !guest || !item || !board) return;
    if (blocked()) return;
    if (!canDispatch) return no('只能看、下钟：派钟要前台「接待、挂账」权限');
    if (guest.zone !== side && o.zoneOk !== side) {
      const v = await kit.askFor({
        title: `手牌 ${guest.tagCode} 是${guest.zone === 'female' ? '女宾' : '男宾'}，这里是${POOL_SIDE_LABELS[side]}`,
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
      if (!cur) return no(`${POOL_SIDE_LABELS[side]}这一边还没有泡池的技师队，轮钟派不了：刷工牌或输工号点钟`);
      t = rotationPick(rows, item, tierByGrade);
      call = 'rotation';
      if (!t) return no(`现在没有空闲、会做「${item.name}」的师傅。等候（派了才挂账）暂未开放：先请客人稍等，有人下钟再派；客人点名的刷那位师傅的工牌`);
    } else {
      if (t.busy) return no(`${label(t)} 在做，做完才能接；直接回车按轮钟派别人`);
      const why = canServe(t, item, tierByGrade);
      if (why) return no(`${label(t)} ${why}，换一位`);
      // 别队、别类型的师傅（合并前补的）：问一句，只按点钟派（服务端点钟不看类型；轮钟只按自己那一类排位，这里不提供）
      if (t.kind.trim() !== cur?.kind) {
        const v = await kit.askFor({
          title: `${label(t)} 是「${t.kind.trim() || '没设类型'}」的，不在这一队（${cur?.kind ?? POOL_SIDE_LABELS[side]}）`,
          prompt: '客人点名要他？回车按点钟派给他；Esc 不派',
          options: [
            { label: '是，点钟派给他', sub: '回车', value: 'yes' },
            { label: '不派了', sub: 'Esc', value: 'no' },
          ],
        });
        if (v !== 'yes') return;
      }
    }
    const p = poolPrice(item, t, tierByGrade, o.tier);
    if (p.unit === null) return no(`「${item.name}」没有这一档的价格，请到价目表核对`);
    const picked = t;
    const done = await op.submit((key) => ({
      url: DISPATCH_URL,
      body: {
        clientKey: key,
        visitId: guest.visitId,
        itemId: item.id,
        tier: p.sendTier,
        quantity: 1,
        technicianId: picked.id,
        callType: call,
        startNow: true,
        // 12.08 第 2 批：门店开着准备期时先进「准备中」，到岗回车确认才上钟（关着照旧马上上钟）
        prep: true,
        expectedTotal: p.unit!,
      },
      tagCodes: [guest.tagCode],
      summary: `泡池 ${item.name}（${label(picked)} · ${CALL_TYPE_LABELS[call]}）`,
      amount: p.unit,
    }));
    if (!done) return;
    refresh(done);
    setOrder(null);
    setSelId(picked.id);
    // 派完回项目面板（下一单从第一步开始）；「刚刚」写在面板上面，点它回到排位、选中这位
    setLevel('menu');
    // 查回核对过的（done 为 true）没带看板：照门店规则说
    const prep = done === true ? (board.rules.prepEnabled ? { prepUntil: null } : null) : done.sessions.find((x) => x.technicianId === picked.id && x.status === 'waiting' && x.prepUntil);
    say(
      `${POOL_SIDE_LABELS[side]}：手牌 ${guest.tagCode} ${item.name} 派给 ${label(picked)}（${CALL_TYPE_LABELS[call]}）`,
      `${prep ? `准备中${prep.prepUntil ? `，${formatTime(prep.prepUntil)} 前到岗` : ''}；到了选中他回车确认才上钟计时` : '已上钟计时'}，${afterDispatchText(call, board.rules)}；${formatYuan(p.unit)} 挂到手牌，记进技师业绩`,
      picked,
    );
  };

  // ── 下钟（选中在做的回车，或 F5） ──
  const finish = async (t: BoardTechnician | null) => {
    if (!t) return no('这一队还没有技师：输 #工号 选一位师傅');
    if (blocked()) return;
    const s = sessionOf(t);
    if (!t.busy || !s) return no(`${label(t)} 没有在做的`);
    if (s.status === 'waiting' && s.prepUntil) return arrive(t, s);
    if (s.status === 'waiting') return no(`${label(t)} 的「${s.itemName}」还没上钟（派了没上）：在房间里的到房态上钟；客人不做了到收银台退项`);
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

  // ── 确认到岗（12.08 第 2 批：选中准备中的师傅回车 = 上钟，从这一刻起计时）──
  // 上钟接口没有操作编号（同钟房），按回话处理：被拒绝的写原话；没收到回话的重取看板，以表里为准
  const arrive = async (t: BoardTechnician, s: BoardSession) => {
    try {
      const b = await api.post<ClockroomBoard>(`/api/clockroom/sessions/${s.id}/start`);
      refresh(b);
      const late = !!s.prepUntil && serverNowMs() > Date.parse(s.prepUntil);
      say(`${label(t)} 到岗上钟（手牌 ${s.tagCode} ${s.itemName}）`, `从现在起计时、计提成${late ? '；过了准备截止才到，记一次准备超时' : ''}`, t, late ? 'warn' : undefined);
    } catch (e) {
      refresh();
      if (isRejected(e)) say(`${label(t)} 没上钟`, errorMessage(e), t, 'error');
      else say(`${label(t)} 上钟结果没收到`, `${errorMessage(e)}；已重取看板，以表里为准，还在准备中的再按一次`, t, 'warn');
    }
  };

  // ── 绑工牌 / 解绑（F6，合并前补的；同旧版右上「绑工牌」，要「维护技师名册」权限）──
  // 不跟着「结果待确认」拦：这不是挂账的写操作。接口写绝对值（PUT），同一张卡给同一位原样重做不出错；
  // 回话没收到（断网、服务器出错）的按芯片号读回核对，读不到不能断定没绑，只说可以原样再绑一次
  /** 正在等刷卡 / 手输芯片号的那一位（刷卡这时不认手牌、工牌，原样的芯片号填进问句的框里） */
  const bindRef = useRef<number | null>(null);
  const bindCard = async (first: BoardTechnician | null) => {
    if (!can('technician.manage')) return no(BIND_PERM);
    if (!first) return no('先 ↑↓ 选中或输 #工号 选一位师傅，再按 F6');
    let t = first;
    let what: string | null = null;
    while (what === null) {
      const v = await kit.askFor({
        title: `工牌 · ${label(t)}`,
        prompt: '绑上新工牌，还是解绑他现在的工牌？',
        placeholder: '按数字键选；或输 #工号 换一位师傅',
        options: [
          { label: '绑上新工牌', sub: '刷卡或手输芯片号', value: 'bind' },
          { label: '解绑他的工牌', sub: '清空，不再认这张卡', value: 'unbind' },
        ],
      });
      if (v === null) return no('没动工牌', 'warn');
      if (v === 'bind' || v === 'unbind') what = v;
      else {
        const other = techNoOf(v) ? techByNo(techNoOf(v)!) : null;
        if (other) t = other;
        else no(`没有工号 ${v.replace(/^#/, '')} 的在职技师`);
      }
    }
    let uid: string | null = null;
    if (what === 'bind') {
      bindRef.current = t.id;
      try {
        while (uid === null) {
          const v = await kit.askFor({ title: `刷 ${label(t)} 的工牌`, prompt: '把工牌放到读卡器上，或手输芯片号；回车绑上', placeholder: '刷工牌，或手输芯片号' });
          if (v === null) return no('没绑工牌', 'warn');
          uid = bindUidOf(v);
          if (uid === null) no('芯片号要是 4–32 位数字或字母，再刷一次或重新输');
        }
      } finally {
        bindRef.current = null;
      }
    } else {
      const v = await kit.askFor({
        title: `确认解绑 ${label(t)} 的工牌？`,
        prompt: '解绑以后刷这张卡不再认他；回车解绑，Esc 不解绑',
        options: [
          { label: '确认解绑', sub: '回车', value: 'yes' },
          { label: '不解绑', sub: 'Esc', value: 'no' },
        ],
      });
      if (v !== 'yes') return no('没动工牌', 'warn');
    }
    try {
      await api.put<PoolTechnician>(`/api/technicians/${t.id}/card`, { uid });
      if (uid) say(`${label(t)} 的工牌已绑上`, '第三步刷这张卡就是点钟派给他', t);
      else say(`${label(t)} 的工牌已解绑`, '刷他原来那张卡不再认他', t);
    } catch (e) {
      if (isRejected(e)) return say(uid ? `${label(t)} 的工牌没绑上` : `${label(t)} 的工牌没解绑`, errorMessage(e), t, 'error');
      if (!uid) return say(`${label(t)} 解绑结果没收到`, `${errorMessage(e)}；再按 F6 → 2 原样解绑（清空工牌，重复做不出错）`, t, 'warn');
      const back = await api.get<PoolTechnician>(`/api/pool/technician?uid=${encodeURIComponent(uid)}`).catch(() => null);
      if (back?.id === t.id) say(`核对过了：${label(t)} 的工牌已绑上`, '第三步刷这张卡就是点钟派给他', t);
      else say(`${label(t)} 的工牌没确认绑上`, `${errorMessage(e)}；同一张卡可以原样再绑一次（重做不出错）`, t, 'warn');
    }
  };

  /** 敲了工号：在全部技师里找（不只这一队，找到别队的提示不在这一队） */
  const techByNo = (no: string) => board?.technicians.find((t) => t.active && t.techNo.toUpperCase() === no) ?? null;
  /** 换到一边的一队（kind 为 null：那一边本身，或那一边的第一队） */
  const switchTo = (to: PoolStop) => {
    setSide(to.side);
    setKind(to.kind ?? '');
  };
  const stopName = (to: PoolStop) => to.kind ?? POOL_SIDE_LABELS[to.side];
  /** 点男汤 / 女汤按钮、点页签、按 Tab：换过去并写一句 */
  const goStop = (to: PoolStop) => {
    // 右下正问着一句（选档、问技师、绑工牌）时不换边换队：问完再落的单会落到换过去的那一队（#146 审查）
    if (kit.ask) return no(BUSY_ASK, 'warn');
    // 只限一边的项目不换到另一边（原来是清掉项目；2026-12-14 起项目在一级选，换项目回项目面板）
    if (item?.gender && item.gender !== to.side) return no(`「${item.name}」${genderText(item.gender)}，只能在${POOL_SIDE_LABELS[item.gender]}下单；换项目点「换项目」或按 Esc 回项目面板`, 'warn');
    setSelId(null);
    switchTo(to);
    no(`换到 ${stopName(to)}${order?.guest ? `（手上这一单还在：手牌 ${order.guest.tagCode}）` : ''}`, 'ok');
  };
  /** 选中一位师傅：他是泡池某一队的就换到那一队；别类型的、或手上的项目只限另一边的，只选中，不换队 */
  const locate = (t: BoardTechnician) => {
    const q = allQueues.find((x) => x.kind === t.kind.trim());
    setSelId(t.id);
    if (q && !(item?.gender && item.gender !== q.side)) switchTo(q);
  };

  const enter = async () => {
    if (kit.ask) return kit.enter();
    // 同 back：全页按键每次渲染完才换上新的，刚认上手牌马上回车，order 可能还是没手牌的那一次（提示去刷手牌、不派钟）。
    // 照 goMenu 读 orderRef，项目按最新的单子找（2026-12-15 verify「没有泡池的队」碰到）
    const o = orderRef.current;
    const it = o?.itemId ? (menu.find((i) => i.id === o.itemId) ?? null) : null;
    // 一级没有输入框：回车只提示点选（面板上的按钮自己接回车，见全页按键）
    if (level === 'menu') return no(o?.guest ? `点选项目（手牌 ${o.guest.tagCode} 还在）` : '点选项目：不用打字，点一下就选上', 'warn');
    const raw = text.trim();
    if (raw) {
      setText('');
      const tag = normalizeTagCode(raw);
      const asTag = TAG_CODE_PATTERN.test(tag);
      if (!o?.guest || !it) {
        if (raw.startsWith('#')) {
          const t = techNoOf(raw) ? techByNo(techNoOf(raw)!) : null;
          if (!t) return no(`没有工号 ${raw.slice(1)} 的在职技师`);
          locate(t);
          return no(`选中了 ${label(t)}`, 'ok');
        }
        if (!it) return no(asTag ? `${TO_MENU}，再刷客人手牌` : `没有找到「${raw}」：${TO_MENU}；技师输 #工号`, 'warn');
        if (asTag) return takeTag(tag);
        return no(`没有找到「${raw}」：刷客人手牌或输 A8061 这样的牌号；技师输 #工号`);
      }
      const no_ = techNoOf(raw);
      const t = no_ ? techByNo(no_) : null;
      if (t) return dispatch(t);
      if (asTag) return no(POOL_SWIPE_TEXT.notBadge(tag));
      return no(`没有找到「${raw}」：第三步刷技师工牌或输工号（点钟），直接回车按轮钟派`);
    }
    if (o?.guest && it) return dispatch(null);
    if (it) return no(stepHint(o, it));
    if (sel?.busy) return finish(sel);
    no(`${TO_MENU}；选中在做的师傅回车是下钟`, 'warn');
  };
  /** Esc 一层层退：问句 → 待确认收起 → 框里的字 → 手牌（回到第二步）→ 项目（回项目面板）→ 面板上留着的手牌 */
  const back = () => {
    if (waiting && !pendHidden) return setPendHidden(true);
    if (text) return setText('');
    // 全页按键每次渲染完才换上新的：刚认上手牌马上按 Esc，这里拿到的 order 可能还是没手牌的那一次，
    // 一下退回项目面板（goMenu 读的是最新的，手牌又留着）。照 goMenu 读 orderRef（2026-12-15 verify 碰到）
    const o = orderRef.current;
    const it = o?.itemId ? (menu.find((i) => i.id === o.itemId) ?? null) : null;
    if (level === 'desk') {
      if (o?.guest && it) {
        setOrder({ ...o, guest: null, zoneOk: null });
        return no(`退回到刷手牌：「${it.name}」还在，刷客人手牌或输牌号`, 'warn');
      }
      return goMenu();
    }
    if (o) {
      setOrder(null);
      return no('已取消这一单', 'warn');
    }
    no('没有要退回的', 'warn');
  };
  /** Tab：在「每一边 + 它的队」排平的一串里轮着走（两边各一队时就是男汤 ↔ 女汤；没建类型时也能换边） */
  const turnQueue = (delta: number) => goStop(nextStop(stops, here, delta));
  const moveSel = (delta: number) => {
    if (!rows.length) return;
    const i = rows.findIndex((t) => t.id === sel?.id);
    // 没选中（或选中的不在这一队里）：↓ 从第一位、↑ 从最后一位开始（#146 审查）
    if (i < 0) return setSelId(rows[delta > 0 ? 0 : rows.length - 1]!.id);
    setSelId(rows[Math.max(0, Math.min(rows.length - 1, i + delta))]!.id);
  };

  // 认刷卡（共用部件 deskCard.ts）：第二步认手牌；手上有单（选了项目）时先认工牌（poolDeskCard.ts 的 lookup），刷到工牌算点钟
  const badges = useRef(new Map<string, PoolTechnician>()).current;
  const mode = () => (bindRef.current !== null ? 'bind' : orderRef.current ? 'tech' : 'guest');
  const cardLookup = poolCardLookup({ mode: () => (orderRef.current ? 'tech' : 'guest'), canFrontdesk: can('frontdesk.read'), badges });
  // 绑工牌等刷卡时（bindRef）：不查手牌、工牌，原样的芯片号填进问句的框里，回车才绑（同旧版「先填、再点绑上」）
  const bindLookup = bindCardLookup((uid) => kit.onInput(uid));
  useDeskCardSwipe<{ text: string; askText: string }>({
    active: canRead && !!board,
    paused: kit.ask && bindRef.current === null ? poolSwipePaused(kit.ask.title) : null,
    lookup: (uid) => (bindRef.current !== null ? bindLookup(uid) : cardLookup(uid)),
    // 绑工牌时像牌号的芯片号也不当手牌
    isTagCode: (c) => bindRef.current === null && TAG_CODE_PATTERN.test(c),
    opKey: order?.guest ? `order:${order.guest.tagCode}` : order ? `item:${order.itemId}` : 'idle',
    // 同一单（这张手牌）再刷不读：「A8061 本次已刷」
    isDuplicate: (c) => orderRef.current?.guest?.tagCode === c,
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
        if (!o?.guest || !item) {
          no(item ? POOL_SWIPE_TEXT.badgeTooEarly(label(t)) : `刷到工牌（${label(t)}）：${level === 'menu' ? '先点选项目' : TO_MENU}，再刷客人手牌，第三步再刷工牌`, 'warn');
          return false;
        }
        void dispatch(t);
        return true;
      }
      // 手牌：还没选项目的先去选（门店 2026-12-14 起项目在前）；第二步认客人；第三步提示这是手牌，不是工牌
      if (o?.guest && item) {
        no(POOL_SWIPE_TEXT.notBadge(hit.code));
        return false;
      }
      if (!item) {
        no(level === 'menu' ? `刷到手牌 ${hit.code}：先点选项目，再刷客人手牌` : `刷到手牌 ${hit.code}：${TO_MENU}，再刷客人手牌`, 'warn');
        return false;
      }
      void takeTag(hit.code);
      return true;
    },
    onMessage: (m: CardMessage) => {
      // 语气也照换过的说法：绑工牌时读到没绑的卡是「读到了」（ok），不是出错（#146 审查）
      const r = swipeMessageFor(m, mode());
      no(r.text, r.tone);
    },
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

  // 全页按键（照 demo）：直接敲字就进输入框；Enter 确定 / 派钟 / 下钟；F5 下钟；F9 派等候（暂未开放）；Tab 换一队；↑↓ 选师傅；Esc 一层层退。
  // 一级项目面板没有输入框：只收 Esc（退一步）和落在空白处的回车（提示点选），Tab、方向键、面板按钮上的回车照浏览器原样走
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) return no(BUSY_ASK, 'warn');
        if (level === 'menu') return no(`${e.key} 在项目面板没有用：先点选项目；下钟、绑工牌点右上「排位 · 下钟」的男汤 / 女汤`, 'warn');
        if (e.key === 'F5') return void finish(sel);
        if (e.key === 'F6') return void bindCard(sel);
        if (e.key === 'F9') return no('等候（没有空闲师傅时排队，派了才挂账）暂未开放：有人下钟再派', 'warn');
        return no(`${e.key} 在这一页没有用：F5 下钟，F6 绑工牌`, 'warn');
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
      if (level === 'menu') {
        const onControl = e.target instanceof HTMLElement && !!e.target.closest('button, a, input, select, textarea');
        if (e.key === 'Escape') {
          e.preventDefault();
          back();
        } else if (e.key === 'Enter' && !onControl) {
          e.preventDefault();
          void enter();
        }
        return;
      }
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
  /** 排位里空闲、能接轮钟的（没约）：页签旁边的「空闲」与项目面板右上「排位 · 下钟」的数 */
  const idleIn = (list: readonly BoardTechnician[]) => list.filter((t) => t.position !== null && techFilterOf(t) === 'idle' && !t.booking?.locked).length;
  const freeCount = idleIn(rows);
  const busyCount = rows.filter((t) => t.busy).length;
  const ready = !!order?.guest && !!item;
  const price = item ? poolPrice(item, null, tierByGrade, order?.tier ?? null) : null;
  const shownNext = item ? next : rotationPick(rows, null, tierByGrade);
  /** 四步走到哪：0 项目、1 手牌、2 技师（第 4 步「派钟上钟」是第 3 步上按的回车） */
  const step = !item ? 0 : !order?.guest ? 1 : 2;
  const tabTo = nextStop(stops, here, 1);
  const canBind = can('technician.manage');
  const selPrep = !!sel && sessionOf(sel)?.status === 'waiting' && !!sessionOf(sel)?.prepUntil;
  const keys = [
    { key: 'Enter', name: ready ? '派钟上钟' : !item && sel?.busy ? (selPrep ? '确认到岗' : '下钟') : '确定', on: true },
    { key: 'F5', name: '下钟', on: !!sel?.busy },
    { key: 'F6', name: '绑工牌', on: canBind },
    { key: 'F9', name: '派等候（暂未开放）', on: false },
    { key: 'Escape', label: 'Esc', name: ready ? '退回刷手牌' : '回项目面板', on: true },
    { key: 'Tab', name: tabTo.side !== side ? `换${POOL_SIDE_LABELS[tabTo.side]}` : '换一队', on: stops.length > 1 },
    { key: 'ArrowDown', label: '↑↓', name: '选师傅', on: rows.length > 1 },
  ];
  const acts: DeskAct[] = sel
    ? [
        { key: 'Enter', name: ready ? '派钟' : item ? '先刷手牌' : selPrep ? '确认到岗' : sel.busy ? '下钟' : '先选项目', on: ready || (!item && !!sel.busy) },
        { key: 'F5', name: selPrep ? '确认到岗' : '下钟', on: !!sel.busy, why: '没有在做的' },
        { key: 'F6', name: '绑工牌 / 解绑', on: canBind, why: BIND_PERM },
        { key: 'F9', name: '派等候的第一位（暂未开放）', on: false, why: '暂未开放' },
      ]
    : [];
  const techLine = !cur
    ? '这一边没有泡池的队：刷工牌或输工号点钟'
    : !ready
      ? shownNext
        ? `轮钟 · 轮到 ${label(shownNext)}${item ? '（刷了手牌以后直接回车）' : ''}`
        : item
          ? '没有空闲、会做的师傅（等候暂未开放）'
          : '现在没有空闲的师傅'
      : next
        ? `轮钟 · 轮到 ${label(next)}（直接回车）；刷工牌算点钟`
        : '没有空闲、会做的师傅（等候暂未开放）；刷工牌点钟';
  const placeholder = kit.ask
    ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车')
    : step === 0
      ? '先回项目面板点选项目（Esc）；输 #工号 选师傅'
      : step === 1
        ? '刷客人手牌或输牌号（例如 A8061）'
        : '刷技师工牌或输工号（点钟）；直接回车按轮钟派';
  // 一级只在有话要说时写提示一句（面板上方已经写了怎么做）；二级没有话时写这一步怎么做
  const shownHint = hint ?? { text: stepHint(order, item), tone: 'ok' as const };
  const goRecent = () => {
    const t = board?.technicians.find((x) => x.id === recent?.techId);
    if (!t) return;
    locate(t);
    setLevel('desk');
    no(`选中了刚才那一位：${label(t)}`, 'ok');
    // 焦点回到输入框：接着按回车是对选中的这位（下钟），不是再点一次「刚刚」
    autoFocusField(inputRef.current);
  };
  /** 选的项目（几档价的带上档）：步骤、页头「已选」用 */
  const itemText = item ? `${item.name}${order?.tier && needsTier(item, tierByGrade) ? `（${TECH_TIER_LABELS[order.tier]}）` : ''}` : null;
  const steps: [string, string | null | undefined][] = [
    ['项目', itemText],
    ['手牌', order?.guest?.tagCode],
    ['技师', null],
  ];

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="pool-desk" data-level={level}>
      {level === 'menu' ? (
        <>
          <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-2 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
            <h1 className="text-[16px] font-bold" data-testid="pool-title">
              泡池 · 选项目
            </h1>
            <span className="text-[12.5px] text-ink-3">
              {session.storeName} · {session.staff.displayName}
              {!canDispatch && ' · 只能看、下钟'}
            </span>
            {/* 不选项目直接进二级：下钟、确认到岗、绑工牌（原来的整页） */}
            <div role="group" aria-label="排位 · 下钟" className="ml-auto flex items-center gap-2" data-testid="pool-boards">
              <span className="text-[12.5px] font-semibold text-ink-3 max-sm:hidden">排位 · 下钟</span>
              {(['male', 'female'] as const).map((x) => {
                const mine = allQueues.filter((q) => q.side === x);
                const idle = board ? mine.reduce((n, q) => n + idleIn(queueTechs(board.technicians, q.kind)), 0) : null;
                return (
                  <button
                    key={x}
                    type="button"
                    onClick={() => goBoard(x)}
                    className="tap relative flex h-9 items-center gap-1.5 rounded-full border border-line bg-card px-3.5 text-[14px] font-semibold hover:border-line-strong"
                    data-testid={`pool-board-${x}`}
                  >
                    {POOL_SIDE_LABELS[x]}
                    {idle !== null && (
                      <span className={cn('text-[12.5px] font-semibold', mine.length ? 'text-pine' : 'text-ink-3')}>
                        {mine.length ? (
                          <>
                            空闲 <b className="num">{idle}</b>
                          </>
                        ) : (
                          '没建队'
                        )}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          </header>
          <main className="relative min-h-0 flex-1 overflow-y-auto overscroll-contain p-2 sm:p-4 lg:p-6" data-testid="pool-menu-main">
            <div className="mx-auto flex max-w-[1400px] flex-col gap-3 sm:gap-4">
              {recent && <RecentBox recent={recent} onGo={goRecent} />}
              {order?.guest && (
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-[14px] border border-pine bg-pine-tint px-4 py-2.5 text-[13px]" data-testid="pool-menu-guest">
                  <span className="min-w-0 flex-1 basis-56">
                    手牌 <b className="num text-[15px]">{order.guest.tagCode}</b> · {order.guest.zone === 'female' ? '女宾' : order.guest.zone === 'male' ? '男宾' : order.guest.zone}{' '}
                    还在：点选新项目接着下单
                  </span>
                  <button
                    type="button"
                    onClick={() => (setOrder(null), no('已取消这一单', 'warn'))}
                    className="tap relative h-8 shrink-0 rounded-full border border-line bg-card px-3 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
                    data-testid="pool-menu-cancel"
                  >
                    取消这一单（Esc）
                  </button>
                </div>
              )}
              <div>
                <h2 className="text-[18px] font-bold">第一步 · 点选项目</h2>
                <p className="mt-0.5 text-[13px] text-ink-3">不用打字：点一下项目，再确认男汤 / 女汤、刷客人手牌、选技师，回车派钟上钟。</p>
              </div>
              <PoolMenu
                items={menu}
                state={catalog.isError ? 'error' : catalog.isPending ? 'loading' : 'ready'}
                onRetry={() => void catalog.refetch()}
                selectedId={prevItem}
                tierByGrade={tierByGrade}
                onPick={(it, t) => void pickItem(it, t)}
              />
            </div>
          </main>
        </>
      ) : (
        <>
          <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:gap-x-6 lg:px-6">
            {/* 二级：回一级「项目面板」（门店 2026-12-14）；手上刷过的手牌留着 */}
            <button
              type="button"
              onClick={goMenu}
              className="tap relative flex h-9 shrink-0 items-center gap-0.5 rounded-full border border-line bg-card pr-3.5 pl-2 text-[14px] font-semibold text-ink-2 hover:border-line-strong"
              data-testid="pool-back"
            >
              <ChevronLeft className="size-4" aria-hidden />
              项目面板
            </button>
            <h1 className="text-[16px] font-bold" data-testid="pool-title">
              泡池 · {POOL_SIDE_LABELS[side]}
            </h1>
            {item && (
              <span className="max-w-full min-w-0 truncate rounded-full bg-pine-tint px-3 py-1 text-[13px] font-bold text-pine" title={item.name} data-testid="pool-picked">
                已选 {itemText}
                {item.gender ? ` · ${genderText(item.gender)}` : ''}
              </span>
            )}
            <span className="text-[12.5px] text-ink-3">
              {session.storeName} · {session.staff.displayName}
              {!canDispatch && ' · 只能看、下钟'}
            </span>
          </header>
          <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-2 overflow-y-auto p-2 sm:gap-4 sm:p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
            {/* 左：几队的页签、空闲 / 在做、规则、排位表 */}
            <section className="flex min-h-0 min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card" data-testid="pool-main">
              <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
                {/* 男汤 / 女汤两个常驻按钮（合并前补的，同旧版）：不靠技师类型，没建泡池的队也能换边 */}
                <div role="radiogroup" aria-label="男汤 / 女汤" className="flex rounded-full border border-line bg-paper-2 p-0.5" data-testid="pool-sides">
                  {(['male', 'female'] as const).map((x) => (
                    <button
                      key={x}
                      type="button"
                      role="radio"
                      aria-checked={x === side}
                      aria-disabled={(!!item?.gender && item.gender !== x) || undefined}
                      title={item?.gender && item.gender !== x ? `「${item.name}」${genderText(item.gender)}` : undefined}
                      onClick={() => {
                        if (x !== side) goStop({ side: x, kind: null });
                        autoFocusField(inputRef.current);
                      }}
                      className={cn(
                        'tap relative h-8 rounded-full px-3.5 text-[14px] font-bold',
                        x === side ? 'bg-ink text-paper' : item?.gender && item.gender !== x ? 'text-ink-4' : 'text-ink-2 hover:bg-paper-3',
                      )}
                      data-testid={`pool-side-${x}`}
                    >
                      {POOL_SIDE_LABELS[x]}
                    </button>
                  ))}
                </div>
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
                          if (q.kind !== cur?.kind) goStop(q);
                          autoFocusField(inputRef.current);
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
                {stops.length > 1 && (
                  <span className="text-[12px] text-ink-3 max-sm:hidden">
                    <Kbd>Tab</Kbd> {tabTo.side !== side ? `换${POOL_SIDE_LABELS[tabTo.side]}` : '换一队'}
                  </span>
                )}
              </div>
              {cur && board && (
                // 窄屏（商米 V3）收成一行，点开看全句；宽屏照常折行
                <p
                  className={cn('shrink-0 border-b border-line px-4 py-1.5 text-[12.5px] text-ink-2', !ruleOpen && 'max-sm:truncate')}
                  onClick={() => (setRuleOpen((x) => !x), autoFocusField(inputRef.current))}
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
                  <Notice tone="info" title="这一边还没有泡池的技师队" data-testid="pool-empty">
                    {`轮钟派不了；刷工牌或输 #工号 点钟可以派给任何在岗技师。要排轮钟，先在「技师管理」建「搓背·${POOL_SIDE_LABELS[side]}」这样的技师类型，把搓背师傅设成这个类型（类型名里带「男汤」「女汤」的就是泡池的队，各排各的）。`}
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
                    onPick={(t) => (setSelId(t.id), autoFocusField(inputRef.current))}
                  />
                )}
              </div>
            </section>

            {/* 右：刚刚、选中的师傅、这一单、等候 */}
            <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[clamp(270px,32cqw,400px)] lg:shrink-0" data-testid="pool-side">
              <RecentBox recent={recent} onGo={goRecent} />
              {sel && <TechBox t={sel} s={sessionOf(sel)} queue={sel.kind.trim() || '没设类型'} isNext={sel.id === shownNext?.id} now={now} acts={acts} />}
              <OrderBox
                guest={order?.guest ?? null}
                side={side}
                item={item}
                unit={price?.unit ?? null}
                tierLabel={item && order?.tier && needsTier(item, tierByGrade) ? TECH_TIER_LABELS[order.tier] : null}
                techLine={techLine}
                onMenu={() => {
                  goMenu();
                }}
              />
              <WaitBox freeCount={freeCount} />
            </aside>
          </main>
        </>
      )}

      {/* 底部：左步骤、输入框（只在二级）、提示、一排键（只在二级）；右「就地问一句」与「结果待确认」（两级都有） */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-2 pb-2 sm:pt-3 sm:pb-4 lg:px-6" data-testid="pool-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className="mb-1.5 flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold sm:mb-2" data-testid="pool-steps">
            {/* 门店 2026-12-14 固定四步：1 项目 → 2 手牌 → 3 技师 → 4 派钟上钟（第 3 步上按回车） */}
            {steps.map(([name, v], i) => (
              <span key={name} className="flex items-center gap-1.5" data-step={i + 1}>
                <span className={cn('rounded-full px-2.5 py-0.5', v ? 'bg-pine-tint text-pine' : i === step ? 'bg-yuzu-soft text-yuzu-deep ring-1 ring-yuzu' : 'bg-paper-3 text-ink-3')}>
                  {i + 1} {name}
                  {v ? `：${v}` : ''}
                </span>
                <span className="text-ink-4">→</span>
              </span>
            ))}
            <span className={cn('rounded-full px-2.5 py-0.5', ready ? 'bg-yuzu text-on-bright' : 'bg-paper-3 text-ink-3')} data-step={4}>
              4 派钟上钟{ready ? ' · Enter' : ''}
            </span>
          </div>
          {(level === 'desk' || kit.ask) && (
            <div className={cn('flex h-12 items-center gap-3 rounded-[14px] border bg-card px-4 sm:h-14', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
              <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="pool-input-label">
                {kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : ['项目', '手牌', '技师'][step]}
              </span>
              <input
                ref={inputRef}
                autoFocus={autoFocusOn()}
                value={kit.ask ? kit.text : text}
                onChange={(e) => {
                  if (kit.ask) return onAskInput(e.target.value);
                  setText(e.target.value.slice(0, 40));
                }}
                onKeyDown={onAskKey}
                placeholder={placeholder}
                aria-label={kit.ask ? kit.ask.title : ['选师傅（#工号）', '客人手牌号', '技师工号'][step]}
                autoComplete="off"
                className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
                data-testid="pool-input"
              />
            </div>
          )}
          {(level === 'desk' || hint) && (
            <p
              className={cn('mt-1.5 min-h-[18px] text-[13px] font-semibold', shownHint.tone === 'error' ? 'text-clay' : shownHint.tone === 'warn' ? 'text-yuzu-deep' : 'text-ink-2')}
              role={shownHint.tone === 'error' ? 'alert' : 'status'}
              data-testid="pool-hint"
              data-tone={shownHint.tone}
            >
              {shownHint.text}
            </p>
          )}
          {/* 读卡器连没连上（共用的那一行，合并前补的）；刷卡的结果照旧写在上面那一句 */}
          <ReaderStatusLine className="mt-1.5 py-1" />
          {/* 窄屏（商米 V3）一排键排成一行、横着滑，让排位表多露出几行；一级项目面板不放（只点选） */}
          {level === 'desk' && (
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
          )}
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
                  setLevel('menu');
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
