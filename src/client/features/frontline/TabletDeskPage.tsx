/**
 * 前端线第三波：平板点餐与上菜新版，放在 /crm/new/tablet，旧版不动（docs/FRONTLINE.md 第 5、9 节）。
 * 旧版没有单独一页：服务员在桌台（/crm/dining/tables）开台点菜、在厨房出品（/crm/dining/kitchen）划菜上菜，客人自助点餐在 /emenu。
 * 照「收银员工作台」demo 的「上菜」页整页重做，不弹窗；验收单 docs/FRONTLINE_TABLET.md，要主线补的 docs/FRONTLINE_TABLET_API.md。
 *
 * 需求方 2026-12-01 定：
 *   1 B 照柚子四步（待做 → 制作中 → 已出餐 → 已上菜），厨房出餐就能划；表里一列「已出餐待上」。
 *   2 B 开了点单密码时，服务员到桌边在平板上输密码（柚子 requirePin，默认要）；这一页看不到没确认的平板单。
 *   3 A 「卡住了」按每一步的时限：能用现成数据算的就算（tabletDeskModel.ts 的 stuckOf），档口标准出品时长要主线补。
 *   4 A 催菜、加急整桌一起标：加急 flags 一次多道，催菜逐道调 rush。
 *   5 B 平板开台刷手牌之后再输人数，默认填张数（tabletDeskSeat.ts）。
 *   刷卡：平时刷卡 = 敲了这个牌号（找它的菜在哪一桌）；平板开台问手牌时一桌连着刷几张，重复的不二次读取。
 *
 * 版面：左边「每桌还差几道」（桌、区、人数、平板单、还差、已出餐待上、提醒；敲字就筛）；右边「刚刚」「通知」「卡住了」「选中这一桌」「这一页的规矩」；
 * 底部左是整页唯一的输入框和一排键，右是「就地问一句」与「结果待确认」。平板横屏 1024×768、竖屏 820×1180 按钮都够大。
 * 接口都是柚子现成的：出品单 GET /api/kitchen（5 秒刷新）、桌台看板 GET /api/dining/tables；划菜、撤回 /api/kitchen/items/:id/serve|undo；
 * 起菜、加急 /api/dining/items/flags；催菜 /api/dining/items/:id/rush；退菜 /api/dining/tables/lines/:id/void、/api/frontdesk/lines/:id/void；
 * 平板开台就地登记进餐 POST /api/dining/meal-entries（操作编号 + 结果待确认）；点单密码读、改 /api/admin/emenu（店长）。服务端一行没动。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Navigate } from 'react-router';
import { minuteOfDay } from '@shared/business-date';
import type { KitchenBoard } from '@shared/dining';
import type { MealEntryPreview } from '@shared/dining-meals';
import type { EmenuAdmin, EmenuMenu, OrderPinStatus } from '@shared/emenu';
import { voidOutletsOf } from '@shared/frontdesk-v8117';
import type { LineVoidGrantRequest } from '@shared/grants';
import { api, errorMessage } from '../../lib/api';
import { useCan, useReasons, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { AuthorizeDialog } from '../../components/AuthorizeDialog';
import { LoadFailed } from '../../components/LoadFailed';
import { useToast } from '../../components/Toast';
import { Kbd, Notice, Skeleton } from '../../components/ui';
import { NoPaperNotice } from '../dining/NoPaperNotice';
import { kitchenKey, tablesKey, useKitchenBoard, useServerNow, useTablesBoard } from '../dining/queries';
import { PendingPanel } from '../frontdesk/pending';
import { useDeskCardSwipe, type CardMessage } from './deskCard';
import { useDeskPick } from './barDeskPick';
import { useDigitPick } from './deskDigitPick';
import { useDeskKeys } from './deskKeys';
import { AskPanel, DeskInput, pressKey, typeIntoInput, useAsk } from './deskKit';
import { useMealEntryOp } from './deskPendingFlow';
import { PendingBox, PendingReopen, RulesBox } from './deskSideParts';
import { swipePaused } from './deskTagText';
import { cardProblemForOrder, orderCardLookup } from './orderDeskCard';
import { fireFlow, rushFlow, serveFlow, undoFlow, urgentFlow, voidFlow, type DishCtx } from './tabletDeskDish';
import { allStuck, buildRows, emptyNote, filterRows, JUST_MS, mealNow, parseInput, rowOfTag, tabletSwipeRoute, type DeskRow } from './tabletDeskModel';
import { seatFlow, type SeatCtx } from './tabletDeskSeat';
import { BoardHead, BoardRow, DetailBox, NoticeBox, RecentBox, StuckBox, TABLET_RULES, type Recent } from './tabletDeskSide';
import { autoFocusField } from '../../lib/keysMode';

/** 底部一排键（照 demo 的键位） */
const KEYS = [
  { key: 'Enter', name: '划菜' },
  { key: 'F2', name: '平板开台' },
  { key: 'F3', name: '起菜' },
  { key: 'F4', name: '催菜' },
  { key: 'F5', name: '加急' },
  { key: 'F6', name: '整单备注', off: true },
  { key: 'F7', name: '撤回划菜' },
  { key: 'F8', name: '退菜' },
  { key: 'F9', name: '清台', off: true },
  { key: 'F10', name: '点单密码' },
  { key: 'Escape', label: 'Esc', name: '返回' },
] as const;
const pinKey = ['emenu', 'pin-rule'] as const;
type PinRule = { requirePin: boolean; rev: string | null; pinHolders: number | null };

export function TabletDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const reasons = useReasons('voidReasons');
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const kit = useAsk(inputRef);
  // 照旧版：厨房出品页「餐饮点单」「厨房出品」都能进（GET /api/kitchen 两个都认）；餐饮功能关着不进
  const canRead = session.dining && (can('dining.order') || can('dining.kitchen'));
  const canFlag = can('dining.order');
  const canMeal = can('dining.orderRestaurant');
  const pinManage = can('emenu.manage');
  const pinView = can('emenu.view');

  const boardQ = useKitchenBoard(5_000);
  const tablesQ = useTablesBoard(canRead);
  const board = boardQ.data ?? null;
  const now = useServerNow(board?.serverTime, 10_000);
  const warn = board?.rules.warnMinutes ?? 15;
  const rows = useMemo(() => (board ? buildRows(board.items, tablesQ.data?.tables ?? [], now, warn, board.rules.clearAfterCheckout) : []), [board, tablesQ.data, now, warn]);
  const tableNames = useMemo(() => (tablesQ.data?.tables ?? []).filter((t) => t.active).map((t) => t.name), [tablesQ.data]);
  const [text, setText] = useState('');
  // 有在问的时候框里是回答，不拿来筛
  const shown = useMemo(() => (kit.ask ? rows : filterRows(rows, text)), [rows, text, kit.ask]);
  /** 表里一行都没显示时：敲了字说对不上，没敲字写空状态（就地问一句时表不筛） */
  const empty = emptyNote(rows.length, kit.ask ? '' : text);
  /** 选中的是哪一桌，不是第几行：这一行没了（退光了、结账走了）谁也不选，不退回第一行（barDeskPick.ts，内测复盘，2027-01-01） */
  const pick = useDeskPick(
    shown.map((r) => r.key),
    { filter: text },
  );
  const sel = shown.find((r) => r.key === pick.key) ?? null;
  const selName = useRef('');
  if (sel) selName.current = sel.label;
  const [recent, setRecent] = useState<Recent | null>(null);
  const [stuckAll, setStuckAll] = useState(false);
  const stuck = useMemo(() => allStuck(rows), [rows]);
  const meal = board ? mealNow(board.rules.mealPeriods, minuteOfDay(new Date(now), session.timezone)) : null;

  // 点单密码（需求方 2 B）：店长读后台设置（能改），能开平板点餐的读平板的菜单；都没有的看不到
  const pinQ = useQuery({
    queryKey: [...pinKey, pinManage],
    queryFn: async (): Promise<PinRule> => {
      if (pinManage) {
        const a = await api.get<EmenuAdmin>('/api/admin/emenu');
        return { requirePin: a.rules.requirePin, rev: a.rulesRev, pinHolders: a.pinHolders };
      }
      const m = await api.get<EmenuMenu>('/api/emenu/menu');
      return { requirePin: m.rules.requirePin, rev: null, pinHolders: null };
    },
    enabled: canRead && (pinManage || pinView),
    staleTime: 60_000,
  });
  const myPinQ = useQuery({ queryKey: ['auth', 'order-pin'], queryFn: () => api.get<OrderPinStatus>('/api/auth/order-pin'), enabled: canRead && canFlag, staleTime: 60_000 });
  const pin = pinQ.data ?? null;

  /** 就地问一句有选项时按的单个数字先等一下再选：读卡器打卡号的头几个字不能把选项按下去（deskDigitPick.ts） */
  const digits = useDigitPick(kit, inputRef);

  // ── 结果待确认：平板开台就地登记进餐有一笔没收到结果，先处理它（别的登记都先不做） ──
  const { waiting, op, live, focusOn, settled } = useMealEntryOp(session.staff.displayName);
  const [pendHidden, setPendHidden] = useState(false);

  const say = (title: string, body: string | undefined, row: DeskRow | null, tone: Recent['tone'] = 'ok') => {
    setRecent({ title, body, rowKey: row?.key ?? null, label: row?.label ?? null, tone, at: now });
    toast({ tone: tone === 'ok' ? 'success' : tone === 'warn' ? 'info' : 'error', title, body });
  };
  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: kitchenKey });
    void qc.invalidateQueries({ queryKey: tablesKey });
  };
  /** 正在做什么（提交了还没回来）：认刷卡时写「正在…，刷卡没有读」 */
  const busy = useRef<string | null>(null);

  const blocked = () => {
    if (!waiting) return false;
    setPendHidden(false);
    no('先处理右下「结果待确认」那一步', '查回、按原内容重提或确认作废；处理完之前不能再登记进餐');
    return true;
  };
  // 出现一笔没收到结果的：右下打开处理。那一笔不见了而不是在这里核对生效的（确认作废，或在别的页面处理了）：「刚刚」写一句
  const lastWait = useRef<{ key: string; tags: string } | null>(null);
  const settledKey = useRef<{ resolved: string | null; abandoned: string | null }>({ resolved: null, abandoned: null });
  useEffect(() => {
    const now = waiting ? { key: waiting.key, tags: waiting.tagCodes.join('、') } : null;
    const prev = lastWait.current;
    lastWait.current = now;
    if (now && now.key !== prev?.key) setPendHidden(false);
    else if (!now && prev) {
      refresh();
      const s = settledKey.current;
      if (s.resolved === prev.key) return;
      if (s.abandoned === prev.key) say(`手牌 ${prev.tags} 那一笔已作废：没登记进餐`, '可以重新按 F2 开台（会重新核对这一餐登没登记）', null, 'warn');
      else say(`手牌 ${prev.tags} 那一笔结果待确认已经处理完了`, '在别处核对或作废的；再按 F2 开台会重新核对这一餐登没登记', null, 'warn');
    }
  }, [waiting?.key]); // eslint-disable-line react-hooks/exhaustive-deps
  /** 右下处理区用的：确认作废时记下是哪一笔（PendingPanel 作废成功不调 onResolved） */
  const panelOp = {
    ...op,
    abandon: () => {
      settledKey.current.abandoned = op.pending?.key ?? null;
      return op.abandon();
    },
  };

  /** 登记一位进餐（平板开台时就地登记）：每位一个操作编号，走「结果待确认」 */
  const register = async (p: MealEntryPreview): Promise<true | string | 'pending'> => {
    if (!p.period || !p.kind) return `手牌 ${p.tagCode}：现在不是供餐时间`;
    await focusOn(p.visitId);
    const r = await live.current.op.submit((k) => ({
      url: '/api/dining/meal-entries',
      body: { clientKey: k, tagCode: p.tagCode, visitId: p.visitId, expected: { period: p.period!.key, kind: p.kind, price: p.period!.price } },
      tagCodes: [p.tagCode],
      summary: `登记进餐 ${p.period!.label}（平板开台）`,
      amount: null,
    }));
    if (r) return true;
    await settled();
    const st = live.current.op.state;
    if (st.phase === 'error') {
      live.current.op.clearError();
      return st.message;
    }
    return 'pending';
  };

  // ── 退菜要经理当场授权（柚子的 AuthorizeDialog，这一页唯一的对话框） ──
  const [grantAsk, setGrantAsk] = useState<{ req: LineVoidGrantRequest; lines: string[]; resolve: (id: string | null) => void } | null>(null);
  const grant = (req: LineVoidGrantRequest, lines: string[]) => new Promise<string | null>((resolve) => setGrantAsk({ req, lines, resolve }));

  const dishCtx: DishCtx = {
    kit,
    can,
    say,
    no,
    // 直接放：划菜、撤回写完都接着 refresh()，重取会取消在路上的那次
    setBoard: (b: KitchenBoard) => qc.setQueryData(kitchenKey, b),
    refresh,
    setBusy: (w) => {
      busy.current = w;
    },
    reasons,
    staffId: session.staff.id,
  };
  /** 平板开台：正在问手牌（刷卡填进去）、这一桌已经刷过的 */
  const seating = useRef({ asking: false, tags: [] as string[], seq: 0 }).current;
  const seatFrom = pick.picked();
  const seatCtx: SeatCtx = {
    kit,
    // 开台做完选中那一桌；做的路上员工已经选了别的桌就不拉回来
    say: (title, body, row, tone) => {
      say(title, body, row, tone);
      if (row && pick.is(seatFrom)) pick.select(row.key);
    },
    no,
    canMeal,
    canOrder: canFlag,
    canEmenu: pinView,
    tables: (tablesQ.data?.tables ?? [])
      .filter((t) => t.active)
      .map((t) => ({ name: t.name, area: t.area, busy: !!t.session, guests: t.session?.guests ?? null, openedAt: t.session?.openedAt ?? null })),
    rows,
    selected: sel,
    seating,
    register,
    blocked,
    setBusy: dishCtx.setBusy,
  };

  const need = (): DeskRow | null => {
    if (pick.lost) no(`刚才选中的 ${selName.current} 已经不在表里了`, '按 ↑ ↓ 选好再按一次');
    else if (!sel) no('先选一桌', '输桌号（或手牌）回车，或 ↑↓ 选');
    return sel;
  };
  const needFlag = (what = '起菜、催菜、加急') => {
    if (!canFlag) no(`${what}要「餐饮点单」权限`, '只有「厨房出品」的岗位在这一页只能看、划菜');
    return canFlag;
  };
  const off = (what: string, body: string) => say(`${what}暂未开放`, body, sel, 'warn');

  /** F10 点单密码：店长能切换（后台「电子菜单 → 设置」同一项）；别人只看 */
  const pinFlow = async () => {
    if (!pin) return no(pinQ.isPending && (pinManage || pinView) ? '点单密码还在取' : '看不到点单密码的设置', '要「打开平板点餐」或「维护电子菜单」权限');
    const cur = pin.requirePin ? '要' : '不要';
    if (!pinManage || !pin.rev) return no(`点单密码现在是「${cur}」`, '要不要由店长定（后台「电子菜单 → 设置」，或店长在这一页按 F10）');
    const to = !pin.requirePin;
    const v = await kit.askFor({
      title: '点单密码',
      prompt: `现在是「${cur}」。${to ? '改成「要」以后客人点完，要服务员到桌边在平板上输自己的 6 位点单密码才进厨房' : '平板打开不用密码，下单这一步的密码是唯一的关口。改成「不要」以后，拿到平板的人点了直接进厨房'}`,
      options: [
        { label: `改成「${to ? '要' : '不要'}」`, sub: to && pin.pinHolders === 0 ? '现在还没有员工设了点单密码：先在员工管理里生成' : '同后台「电子菜单 → 设置」那一项', value: 'yes' },
        { label: '先不改', value: 'no' },
      ],
    });
    if (v !== 'yes') return;
    try {
      await api.put('/api/admin/emenu/rules', { rev: pin.rev, requirePin: to });
      void qc.invalidateQueries({ queryKey: pinKey });
      say(`点单密码改成「${to ? '要' : '不要'}」`, to ? '客人在平板上点完，服务员到桌边输自己的 6 位点单密码才进厨房' : '客人在平板上点了直接进厨房', null);
    } catch (e) {
      say('点单密码没改成', errorMessage(e), null, 'error');
    }
  };

  const runKey = (key: string) => {
    if (key === 'F2') return needFlag('平板开台') && void seatFlow(seatCtx, { table: null, tags: [] });
    if (key === 'F10') return void pinFlow();
    const r = need();
    if (!r) return;
    if (key === 'Enter') return void serveFlow(dishCtx, r);
    if (key === 'F3') return needFlag() && void fireFlow(dishCtx, r);
    if (key === 'F4') return needFlag() && void rushFlow(dishCtx, r);
    if (key === 'F5') return needFlag() && void urgentFlow(dishCtx, r);
    if (key === 'F6') return off('整单备注', '下单以后改这一桌的整单备注柚子还没有接口；下单时在平板（或点单页 F9）写的整单备注照常带到厨房');
    if (key === 'F7') return void undoFlow(dishCtx, r);
    if (key === 'F8') {
      if (!voidOutletsOf(can).length && !can('frontdesk.operate')) return no('退菜要「退菜」权限（餐厅、水吧、果吧任一项）');
      return void voidFlow(dishCtx, r, grant);
    }
    if (key === 'F9') return off('清台', '挂手牌的桌清台（不等结账、平板回起始页）柚子还没有接口；桌台自己的账结了以后请到旧版桌台页清台');
  };

  /** 底部输入框回车：桌号选中；「桌号 手牌…」平板开台；手牌找桌；别的按筛出来的第一桌划菜 */
  const enter = () => {
    if (kit.ask) return kit.enter();
    const raw = text.trim();
    if (!raw) return runKey('Enter');
    const p = parseInput(raw, rows, tableNames);
    setText('');
    if (p.kind === 'row') return pick.select(p.row.key);
    if (p.kind === 'seat') return needFlag('平板开台') && void seatFlow(seatCtx, { table: p.table, tags: p.tags });
    if (p.kind === 'tag') {
      if (p.row) {
        pick.select(p.row.key);
        return no(p.row.kind === 'tag' ? `选中了手牌 ${p.code}` : `手牌 ${p.code} 在 ${p.row.label}`);
      }
      return no(`手牌 ${p.code} 还没有没上完的菜`, '平板开台按 F2，或敲「桌号 手牌」回车（例如 A05 A8062）');
    }
    if (p.kind === 'search') {
      pick.select(p.rows[0]!.key);
      return void serveFlow(dishCtx, p.rows[0]!);
    }
    no(`没有对得上「${raw}」的桌`, '输桌号（A03）或手牌找桌；空桌按 F2 平板开台');
  };

  // 认刷卡（共用部件 deskCard.ts，需求方 2026-12-01）：键盘式读卡器光标在不在输入框里都认，本机设备服务报的读卡也收。
  //   平时：等于敲了这个牌号回车（选中它的菜在的那一桌）；平板开台问手牌时：加进这一桌（同一桌再刷「本次已刷」，牌不在店写原因）；
  //   问别的（份数、人数、原因、选哪一道）、正在提交时不读，只提示一句
  const onReader = (m: CardMessage) => toast({ tone: m.tone === 'ok' ? 'success' : m.tone === 'warn' ? 'info' : 'error', title: m.text });
  useDeskCardSwipe({
    active: canRead && !!board && !grantAsk,
    paused: kit.ask && !seating.asking ? swipePaused(kit.ask.title) : null,
    lookup: orderCardLookup(can),
    opKey: seating.asking ? `seat:${seating.seq}` : 'idle',
    swipeScope: () => `${seating.seq}:${seating.asking ? 'seat' : kit.ask || busy.current ? 'paused' : 'find'}`,
    isDuplicate: (c) => seating.asking && seating.tags.includes(c),
    // 平板开台：芯片号查到的牌要有在店的客人（同点单页）；平时找桌不看
    check: (f) => (seating.asking ? cardProblemForOrder(f) : null),
    ...digits.keepText(text, setText),
    onTag: (hit) => {
      const r = tabletSwipeRoute({ askTitle: kit.ask?.title ?? null, askingTags: seating.asking, busy: busy.current });
      if (r.kind === 'fill') {
        kit.done(hit.code);
        return true;
      }
      if (r.kind === 'busy') {
        onReader({ tone: 'warn', text: r.text });
        return false;
      }
      const row = rowOfTag(hit.code, rows);
      if (row) {
        setText('');
        pick.select(row.key);
        no(row.kind === 'tag' ? `选中了手牌 ${hit.code}` : `手牌 ${hit.code} 在 ${row.label}`);
      } else no(`手牌 ${hit.code} 还没有没上完的菜`, '平板开台按 F2 再刷');
      // 找桌不算「一次操作」：马上再刷照样找
      return false;
    },
    onMessage: onReader,
  });

  // 全页按键（照 demo）：直接敲字进输入框；Enter 划菜；F2–F10；↑↓ 选桌；Esc 一层层退
  useDeskKeys(kit, inputRef, {
    digits,
    fkey: (key) => {
      if (kit.ask) return no('先完成右下这一步，或按 Esc 返回');
      if (!KEYS.some((k) => k.key === key)) return no(`${key} 在这一页没有用`, '看底下的快捷键：Enter 划菜、F2 平板开台、F3 起菜、F4 催菜……');
      return runKey(key);
    },
    key: (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        enter();
      } else if (e.key === 'Escape') {
        if (waiting && !pendHidden) setPendHidden(true);
        else if (text) setText('');
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        pick.move(e.key === 'ArrowDown' ? 1 : -1);
      } else typeIntoInput(e, inputRef, setText, 60);
    },
  });
  useEffect(() => {
    if (sel) listRef.current?.querySelector(`[data-testid="tablet-row-${CSS.escape(sel.label)}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.key]); // eslint-disable-line react-hooks/exhaustive-deps

  // 侧栏的导航表里没有这一页（新版先放新地址），门店外壳不会替它按权限拦，这里自己拦
  if (!canRead) return <Navigate to="/crm" replace />;
  const fresh = recent && now - recent.at < JUST_MS ? recent : null;
  const readyN = rows.reduce((n, r) => n + r.ready.length, 0);
  const acts = sel
    ? [
        { key: 'Enter', name: '划菜', dim: !sel.ready.length },
        { key: 'F2', name: '平板开台', dim: sel.kind !== 'table' || !canFlag },
        { key: 'F3', name: '起菜', dim: !sel.hold.length || !canFlag },
        { key: 'F4', name: '催菜', dim: !sel.open.some((k) => (k.status === 'queued' && !k.hold) || k.status === 'cooking') || !canFlag },
        { key: 'F5', name: '加急', dim: !sel.open.some((k) => k.status !== 'done') || !canFlag },
        { key: 'F6', name: '整单备注', dim: true, off: true },
        { key: 'F7', name: '撤回划菜', dim: !sel.items.some((k) => k.status === 'served') },
        { key: 'F8', name: '退菜', dim: !sel.open.length && !sel.items.some((k) => k.status === 'served') },
        { key: 'F9', name: '清台', dim: true, off: true },
      ]
    : [];
  const placeholder = kit.ask ? (kit.ask.placeholder ?? '按数字键选，或 ↑↓ 再回车') : '输桌号（A03）或手牌找桌；空桌输「A05 A8062」平板开台；Enter 划菜';

  return (
    <div className="flex h-full min-h-0 flex-col bg-paper" data-testid="tablet-desk">
      <header className="flex shrink-0 flex-wrap items-center gap-x-6 gap-y-1 border-b border-line bg-paper-2 px-4 py-2.5 lg:px-6">
        <h1 className="text-[16px] font-bold">平板点餐与上菜</h1>
        <span className="text-[12.5px] text-ink-3">
          {session.storeName} · {session.staff.displayName}
        </span>
      </header>
      <NoPaperNotice info={board?.print?.noPaper} className="mx-4 mt-3 shrink-0 lg:mx-6" />
      <main className="@container flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：每桌还差几道 */}
        <section className="@container flex min-h-[320px] min-w-0 flex-1 basis-[560px] flex-col overflow-hidden rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="tablet-main">
          <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-line px-4 py-2">
            <h2 className="mr-auto text-[15px] font-bold">每桌还差几道</h2>
            <div className="flex flex-wrap gap-1.5" data-testid="tablet-stats">
              <button
                type="button"
                onClick={() => pressKey('F10')}
                className={cn('tap relative h-9 rounded-full border px-3 text-[13px] font-semibold', pin?.requirePin ? 'border-yuzu bg-yuzu-soft/40' : 'border-line bg-paper-2')}
                data-testid="tablet-pin"
                title="只有店长能切换（F10）"
              >
                点单密码 <b>{pin ? (pin.requirePin ? '要' : '不要') : '—'}</b>
              </button>
              <button
                type="button"
                onClick={() => {
                  setStuckAll(true);
                  document.getElementById('tablet-stuck')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
                }}
                className={cn('tap relative h-9 rounded-full border px-3 text-[13px] font-semibold', stuck.length ? 'border-clay bg-clay-soft text-clay' : 'border-line bg-paper-2')}
                data-testid="tablet-stuck-count"
              >
                卡住了 <b className="num">{stuck.length}</b>
              </button>
              <span className="flex h-9 items-center rounded-full border border-line bg-paper-2 px-3 text-[13px] font-semibold">
                出餐待上 <b className="num ml-1">{readyN}</b>
              </span>
              <button
                type="button"
                onClick={() => no('空桌数暂未开放', '平板开台记到桌上以后才对得上；桌台自己开的台在旧版桌台页看')}
                className="tap relative h-9 rounded-full border border-dashed border-line px-3 text-[13px] font-semibold text-ink-3"
              >
                空桌 暂未开放
              </button>
            </div>
          </div>
          <p className="flex shrink-0 flex-wrap gap-x-4 gap-y-0.5 border-b border-line px-4 py-1.5 text-[12.5px] text-ink-2" data-testid="tablet-info">
            <span>餐段：{meal ? `${meal.label}（${meal.range}）` : '不在供餐时间'}</span>
            <span>点单密码{pin ? (pin.requirePin ? '「要」：服务员到桌边在平板上输密码' : '「不要」：客人点了直接进厨房') : '：看不到'}</span>
            {pin?.requirePin && myPinQ.data && !myPinQ.data.has && <span className="font-semibold text-clay">你还没有点单密码：请店长在员工管理里生成</span>}
            <span>厨房出餐的菜送到桌按 Enter 划掉</span>
          </p>
          <BoardHead />
          <div ref={listRef} className="min-h-0 flex-1 overflow-y-auto" data-testid="tablet-rows">
            {boardQ.isError && !board ? (
              <LoadFailed title="出品单没取到" onRetry={() => void boardQ.refetch()} />
            ) : !board ? (
              <Skeleton className="m-4 h-40" />
            ) : !shown.length ? (
              empty.kind === 'nomatch' ? (
                <p className="px-4 py-8 text-center text-[13.5px] text-ink-3" data-testid="tablet-nomatch">
                  {empty.text}
                </p>
              ) : (
                <Notice tone="info" title="还没有点菜的桌" className="m-4" data-testid="tablet-empty">
                  客人在桌上的平板点了菜，这里按桌列出还差几道；空桌按 F2 平板开台。
                </Notice>
              )
            ) : (
              shown.map((r) => (
                <BoardRow
                  key={r.key}
                  row={r}
                  selected={r.key === sel?.key}
                  just={!!fresh && fresh.rowKey === r.key}
                  onPick={() => {
                    pick.select(r.key);
                    autoFocusField(inputRef.current);
                  }}
                />
              ))
            )}
          </div>
        </section>

        {/* 右：刚刚、通知、卡住了、选中这一桌、规矩 */}
        <aside className="flex min-h-0 w-full flex-col gap-3 overflow-y-auto lg:w-[clamp(230px,27cqw,340px)] lg:shrink-0 xl:w-[clamp(270px,32cqw,400px)]" data-testid="tablet-side">
          <RecentBox
            recent={recent}
            onGo={() => {
              const r = rows.find((x) => x.key === recent?.rowKey);
              if (r) pick.select(r.key);
            }}
          />
          <StuckBox
            list={stuck}
            all={stuckAll}
            warnMinutes={warn}
            onMore={() => setStuckAll((x) => !x)}
            onGo={(r) => {
              setText('');
              pick.select(r.key);
            }}
          />
          {sel && <DetailBox row={sel} now={now} warnMinutes={warn} acts={acts} />}
          <NoticeBox />
          <RulesBox testId="tablet-rules" rules={TABLET_RULES} />
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」与「结果待确认」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="tablet-bar">
        <div className="min-w-0 flex-1 basis-full xl:basis-[420px]">
          <DeskInput
            id="tablet"
            kit={kit}
            keys={digits}
            inputRef={inputRef}
            label={kit.ask ? (seating.asking ? '手牌' : kit.ask.options?.length ? '选择' : '输入') : '桌号 / 手牌'}
            text={text}
            onText={(v) => setText(v.slice(0, 60))}
            placeholder={placeholder}
            name="桌号或手牌"
          />
          <div className="mt-2 hidden flex-wrap items-center gap-1.5 md:flex" data-testid="tablet-keys">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => pressKey(k.key)}
                className="tap relative flex h-10 items-center gap-1.5 rounded-full border border-line bg-card px-3 text-[13px] font-semibold text-ink-2 hover:border-line-strong"
              >
                <Kbd>{'label' in k ? k.label : k.key}</Kbd> {k.name}
                {'off' in k && <span className="text-[12px] font-normal text-ink-4">暂未开放</span>}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 xl:w-[400px]" data-testid="tablet-ask">
          <AskPanel kit={kit} />
          {!kit.ask && waiting && !pendHidden && (
            <PendingBox testId="tablet-pending" what={`${waiting.tagCodes.join('、')} ${waiting.summary}`} note="这一步处理完之前不能再登记进餐。按 Esc 先收起。">
              <PendingPanel
                op={panelOp}
                onResolved={() => {
                  settledKey.current.resolved = waiting.key;
                  refresh();
                  say(`手牌 ${waiting.tagCodes.join('、')} 那一笔核对过了：已经登记进餐`, '再按 F2 接着开台', null);
                }}
              />
              {op.state.phase === 'error' && <Notice tone="error" title={op.state.message} className="mt-2" />}
            </PendingBox>
          )}
          {!kit.ask && waiting && pendHidden && (
            <PendingReopen testId="tablet-pending-reopen" onClick={() => setPendHidden(false)}>
              还有一笔结果待确认（{waiting.tagCodes.join('、')}），点这里处理
            </PendingReopen>
          )}
        </div>
      </footer>
      <AuthorizeDialog<LineVoidGrantRequest>
        open={!!grantAsk}
        request={grantAsk?.req ?? { purpose: 'line_void', scope: { lineId: 0, amount: 0, name: '', reason: '' } }}
        lines={grantAsk?.lines ?? []}
        onClose={() => {
          grantAsk?.resolve(null);
          setGrantAsk(null);
        }}
        onGranted={(g) => {
          grantAsk?.resolve(g.grantId);
          setGrantAsk(null);
        }}
      />
    </div>
  );
}
