/**
 * 前端线第三波第 1 组（docs/FRONTLINE.md）：沽清新版，放在 /crm/new/soldout，旧版（点单页的「沽清」页签 /crm/dining/limits）不动。
 * 照「收银员工作台」demo 的沽清页整页重做，不弹窗。验收单 docs/FRONTLINE_SOLDOUT.md，要主线补的接口 docs/FRONTLINE_SOLDOUT_API.md。
 *
 * 需求方 2026-12-01 定：① 保留出品口筛选（全部 / 餐厅 / 水吧 / 果吧），输入框空着时 ← → 换，这台机器记住；
 * ② 只有点单权限（dining.order）、没有「厨房出品」（dining.kitchen）的能打开、能看，改的时候提示要权限；
 * ③ 0 份叫「已沽清」；④ 只列进厨房（有出品档口）的菜（接口本来就只给这些）；⑤ F9 全店恢复，两步确认。
 *
 * 版面：左边按「出品口 · 小类」分组的卡片（店主 2026-12-02 合并新旧版时定：改回旧版的分组卡片，每行不放三个按钮，
 * 改在选中这道 / 底部输入框里改；docs/FRONTLINE_MERGE.md 第 3 节），每道一行（菜名、档口、价格、今天）；右边「刚刚」、选中这道、今天已沽清和限量的；
 * 底部左是整页唯一的输入框和一排键，右是「就地问一句」。接口都是旧版沽清在用的：
 * GET /api/kitchen（读）、PUT /api/kitchen/limits/:id（改份数）、POST /api/kitchen/limits/restore-all（全店恢复），服务端一行没动。
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Navigate, NavLink } from 'react-router';
import type { DiningOutlet, KitchenBoard, MenuDish } from '@shared/dining';
import { diningOutletsOf } from '@shared/dining';
import { windowsText } from '@shared/dining-v8139';
import { toHalfWidth } from '@shared/halfwidth';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { useCan, useSession } from '../../lib/session';
import { cn, formatTime, isTypingTarget } from '../../lib/utils';
import { LoadFailed } from '../../components/LoadFailed';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { Badge, Card, Kbd, Notice, SectionTitle, Skeleton } from '../../components/ui';
import { kitchenKey, menuKey, useDiningOutlets, useKitchenBoard } from '../dining/queries';
import { OutletFilter } from '../dining/slots';
import { AskPanel, useAsk } from './deskKit';
import { FrontlineLinks } from './FrontlineNav';
import { LEGACY_PATHS } from './frontlinePaths';
import { effectText, findDishes, groupBySlot, loadOutlet, MAX_REMAINING, orderDishes, parseInput, qtyProblem, remainingText, restoreSummary, saveOutlet, slotText } from './soldoutDeskModel';

/** 底部那一排键（照 demo；demo 的 F8「演示：换营业日」是演示用的，不做：营业日到点自动换） */
const KEYS: { key: string; name: string }[] = [
  { key: 'Enter', name: '改剩几份' },
  { key: 'Delete', name: '改回不限量' },
  { key: 'F9', name: '全部恢复' },
  { key: 'Escape', name: '清空 / 返回' },
];
const KEY_LABEL: Record<string, string> = { Delete: 'Del', Escape: 'Esc' };
const HELP = '敲首字母找菜，接着敲份数回车（nmc3、hl 2）；↑ ↓ 选；选中后只敲数字回车改剩几份（0 = 沽清）；Del 改回不限量；F9 全部恢复；输入框空着时 ← → 换出品口；Esc 清空 / 返回';
const NEED_KITCHEN = '改沽清要「厨房出品」权限';
type Recent = { id: number; at: number; tone: 'ok' | 'err' | 'wait'; title: string; sub?: string; dishId: number | null };
/** 一次写：改一道菜的份数，或全店恢复 */
type Write = { kind: 'set'; dish: MenuDish; to: number | null } | { kind: 'restore'; count: number; summary: string };
const badgeTone = (r: number | null) => (r === null ? 'neutral' : r === 0 ? 'clay' : 'yuzu');

export function SoldoutDeskPage() {
  const session = useSession();
  const can = useCan();
  const toast = useToast();
  const qc = useQueryClient();
  const inputRef = useRef<HTMLInputElement>(null);
  const kit = useAsk(inputRef);
  const boardQ = useKitchenBoard(10_000);
  const board = boardQ.data;
  const outletDefs = useDiningOutlets();
  const canEdit = can('dining.kitchen');
  const canSee = canEdit || can('dining.order');
  const cutHour = `${String(session.rules.businessDayStartHour).padStart(2, '0')}:00`;

  const [outlet, setOutletState] = useState<DiningOutlet | null>(loadOutlet);
  const setOutlet = (v: DiningOutlet | null) => {
    setOutletState(v);
    saveOutlet(v);
  };
  const [text, setText] = useState('');
  const [selId, setSelId] = useState<number | null>(null);
  const [hitCur, setHitCur] = useState(0);
  const [recent, setRecent] = useState<Recent[]>([]);
  const [busy, setBusy] = useState(false);
  /** 正在问「全部恢复」：这时再按一次 F9 就是确定 */
  const restoreAsking = useRef(false);

  const outlets = useMemo(() => diningOutletsOf(board?.rules), [board?.rules]);
  const all = useMemo(() => orderDishes(board?.dishes ?? [], outlets), [board?.dishes, outlets]);
  const base = useMemo(() => (outlet ? all.filter((d) => d.outlet === outlet) : all), [all, outlet]);
  const parsed = parseInput(text);
  const word = parsed.kind === 'find' ? parsed.word : '';
  // 分组卡片（出品口 · 小类）；↑ ↓ 跟着看到的先后走，所以 hits 是卡片摊平后的顺序（第一道仍是找菜对上的第一道）
  const groups = useMemo(() => groupBySlot(word ? findDishes(base, word) : base), [base, word]);
  const hits = useMemo(() => groups.flatMap((g) => g.list), [groups]);
  const hitsAll = useMemo(() => (word && outlet ? findDishes(all, word) : hits), [all, hits, word, outlet]);
  useEffect(() => setHitCur(0), [word]);
  const searching = !!word;
  const sel: MenuDish | null = searching ? (hits[Math.min(hitCur, hits.length - 1)] ?? null) : (hits.find((d) => d.id === selId) ?? hits[0] ?? null);
  const typedQty = parsed.kind === 'qty' ? parsed.qty : parsed.kind === 'find' ? parsed.qty : null;
  const counts = useMemo(() => {
    const c: Partial<Record<DiningOutlet | 'all', number>> = { all: all.length };
    for (const d of all) c[d.outlet] = (c[d.outlet] ?? 0) + 1;
    return c;
  }, [all]);
  const soldOut = all.filter((d) => d.remaining === 0).length;
  const limited = all.filter((d) => d.remaining !== null && d.remaining > 0).length;
  const marked = useMemo(() => all.filter((d) => d.remaining !== null).sort((a, b) => Number(a.remaining !== 0) - Number(b.remaining !== 0)), [all]);
  const outletLabel = (o: DiningOutlet) => outletDefs.find((x) => x.key === o)?.label ?? o;

  const no = (title: string, body?: string) => toast({ tone: 'info', title, body });
  const say = (r: Omit<Recent, 'id' | 'at'>) => setRecent((list) => [{ ...r, id: Date.now() + Math.random(), at: Date.now() }, ...list].slice(0, 6));
  const pick = (d: MenuDish) => {
    if (outlet && d.outlet !== outlet) setOutlet(null);
    setSelId(d.id);
    setText('');
  };
  /**
   * 写：直接调用，跟旧版沽清（KitchenTab LimitsTab）、前两波「不用留待确认的动作」一样。两个写接口没有操作编号，
   * 柚子的「结果待确认」（frontdesk/pending.tsx）接不上，整套查回 / 重提 / 作废交主线（FRONTLINE_SOLDOUT_API.md 第 3 项），这一页不另写一套。
   */
  const run = async (w: Write) => {
    const dishId = w.kind === 'set' ? w.dish.id : null;
    setBusy(true);
    try {
      let t: { title: string; sub: string };
      if (w.kind === 'set') {
        qc.setQueryData(kitchenKey, await api.put<KitchenBoard>(`/api/kitchen/limits/${w.dish.id}`, { remaining: w.to }));
        t = { title: `${w.dish.name}：${remainingText(w.dish.remaining)} → ${remainingText(w.to)}`, sub: effectText(w.to) };
      } else {
        const r = await api.post<{ restored: number; board: KitchenBoard }>('/api/kitchen/limits/restore-all', {});
        qc.setQueryData(kitchenKey, r.board);
        t = { title: `全店恢复了 ${r.restored} 道`, sub: `${r.restored === w.count ? `${w.summary}，` : ''}都改回不限量；点单页马上都能点` };
      }
      void qc.invalidateQueries({ queryKey: menuKey });
      say({ tone: 'ok', ...t, dishId });
      toast({ tone: 'success', title: t.title, body: t.sub });
    } catch (raw) {
      const e = notSentAsRejection(raw);
      if (isRejected(e)) {
        const what = w.kind === 'set' ? `${w.dish.name}没改成` : '没有恢复';
        say({ tone: 'err', title: what, sub: e.message, dishId });
        toast({ tone: 'error', title: what, body: e.message });
      } else await unsure(w, e);
    } finally {
      setBusy(false);
    }
  };
  /** 断网、超时、服务器出错：改没改上不确定。重新取一次看板，把现在几份写进「刚刚」；不说「没改上」，也不引人重提 */
  const unsure = async (w: Write, e: unknown) => {
    const reason = e instanceof UncertainError ? (e.reason === 'server' ? '服务器出了点问题' : e.message) : errorMessage(e);
    const title = w.kind === 'set' ? `${w.dish.name}：改没改上不确定` : '全店恢复：恢复了没有不确定';
    let now: string;
    try {
      const b = await api.get<KitchenBoard>('/api/kitchen');
      qc.setQueryData(kitchenKey, b);
      if (w.kind === 'set') {
        const d = b.dishes.find((x) => x.id === w.dish.id);
        now = d ? `刚重新取了一次，现在是「${remainingText(d.remaining)}」${d.remaining === w.to ? '（跟要改的一样）' : ''}` : '刚重新取了一次，这道菜已经不在进厨房的菜里了';
      } else now = `刚重新取了一次，现在还有 ${b.dishes.filter((d) => d.remaining !== null).length} 道沽清、限量`;
    } catch {
      now = '现在几份也没取到，表每 10 秒自己刷新一次';
    }
    const tail = w.kind === 'set' ? '看表里现在的份数，要改再改一次' : '看表里现在的份数，还要恢复再按 F9';
    say({ tone: 'wait', title, sub: `${reason}；${now}。${tail}`, dishId: w.kind === 'set' ? w.dish.id : null });
    toast({ tone: 'info', title, body: `${reason}；${now}。${tail}` });
  };

  /** 改不改得了：没有厨房出品权限、上一笔还没回来 */
  const blocked = () => {
    if (!canEdit) {
      toast({ tone: 'error', title: NEED_KITCHEN, body: '你能看今天哪些菜沽清、限量；要改找有厨房出品权限的同事（厨房、水吧当班）' });
      return true;
    }
    if (busy) {
      no('上一笔正在提交', '等它回来再改');
      return true;
    }
    return false;
  };
  const change = (d: MenuDish, to: number | null) => {
    if (blocked()) return;
    if (to !== null) {
      const why = qtyProblem(to);
      if (why) return toast({ tone: 'error', title: why, body: `${d.name}的份数没改` });
    }
    setSelId(d.id);
    setText('');
    if (d.remaining === to) return no(`${d.name}已经是「${remainingText(to)}」`, '没改');
    void run({ kind: 'set', dish: d, to });
  };
  /** 「改份数」：就地问一句敲份数 */
  const askQty = async (d: MenuDish) => {
    if (blocked()) return;
    setSelId(d.id);
    setText('');
    const v = await kit.askFor({ title: `改份数 · ${d.name}`, prompt: `现在「${remainingText(d.remaining)}」。今天还剩几份？0 就是沽清，最多 ${MAX_REMAINING}`, placeholder: '份数', fallback: '' });
    if (v === null) return;
    const t = toHalfWidth(v).trim();
    if (!t) return no('先输份数', '敲数字再回车；Esc 不改');
    if (!/^\d+$/.test(t)) return toast({ tone: 'error', title: '份数要是数字', body: `${d.name}的份数没改` });
    change(d, Number(t));
  };
  /** F9 全店恢复：先就地问一句写清全店几道，再按一次 F9 或回车才恢复 */
  const restoreAll = async () => {
    if (blocked()) return;
    const s = restoreSummary(all, outlets);
    if (!s.total) return no('今天没有沽清、限量的菜', '不用恢复');
    restoreAsking.current = true;
    const v = await kit.askFor({
      title: '全部恢复（全店）',
      prompt: `把全店 ${s.total} 道（${s.text}）改回不限量。再按一次 F9 或回车确定，Esc 不恢复`,
      options: [
        { label: `恢复 ${s.total} 道`, sub: '点单页马上都能点', value: 'yes' },
        { label: '不恢复', value: 'no' },
      ],
    });
    restoreAsking.current = false;
    if (v !== 'yes') return no('没有恢复');
    void run({ kind: 'restore', count: s.total, summary: s.text });
  };

  const notFoundText = () => {
    const more = outlet && hitsAll.length ? `；现在筛着「${outletLabel(outlet)}」，换到「全部」能找到 ${hitsAll.length} 道（Esc 清空后按 ← →）` : '';
    return `没有首字母或菜名对得上「${word}」的菜${more}`;
  };
  const enter = () => {
    if (kit.ask) return kit.enter();
    if (parsed.kind === 'find' && !hits.length) return no(notFoundText(), parsed.qty !== null ? '份数没改' : undefined);
    if (!sel) return no('表里没有菜', outlet ? `「${outletLabel(outlet)}」下面没有进厨房的菜` : '还没有进厨房的菜');
    if (parsed.kind === 'empty') return void askQty(sel);
    if (typedQty !== null) return change(sel, typedQty);
    pick(sel);
  };
  const turnOutlet = (delta: number) => {
    const keys: (DiningOutlet | null)[] = [null, ...outletDefs.map((o) => o.key)];
    setOutlet(keys[(keys.indexOf(outlet) + delta + keys.length) % keys.length] ?? null);
  };
  const moveSel = (delta: number) => {
    if (searching) return setHitCur((c) => (hits.length ? (c + delta + hits.length) % hits.length : 0));
    if (!hits.length) return;
    const i = hits.findIndex((d) => d.id === sel?.id);
    setSelId(hits[(i + delta + hits.length) % hits.length]!.id);
  };

  // 全页按键（照 demo）：直接敲字找菜；Enter 改；↑ ↓ 选；← → 换出品口；Del 不限量；F9 全部恢复；Esc 一层层退
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"]')) return;
      if (/^F([1-9]|1[0-2])$/.test(e.key)) {
        e.preventDefault();
        if (kit.ask) {
          if (e.key === 'F9' && restoreAsking.current) return kit.done('yes');
          return no('先完成右下这一步，或按 Esc 返回');
        }
        if (e.key === 'F9') return void restoreAll();
        return no('这个键在沽清页没有用', HELP);
      }
      if (kit.onWindowKey(e)) return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (isTypingTarget(e.target) && e.target !== inputRef.current) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        enter();
      } else if (e.key === 'Escape') {
        if (text) {
          if (sel) setSelId(sel.id);
          setText('');
        }
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        moveSel(e.key === 'ArrowDown' ? 1 : -1);
      } else if ((e.key === 'ArrowLeft' || e.key === 'ArrowRight') && !text) {
        e.preventDefault();
        turnOutlet(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key === 'Delete') {
        // 照 demo：输入框空着、或者光标在末尾时，Del 把选中（敲首字母时是高亮）的那道改回不限量；光标在中间照常删字
        const input = inputRef.current;
        if (e.target === input && text && (input?.selectionStart !== text.length || input.selectionEnd !== text.length)) return;
        e.preventDefault();
        if (parsed.kind === 'find' && !hits.length) return no(notFoundText(), '份数没改');
        if (sel) change(sel, null);
        else no('先选中一道菜');
      } else if (e.key.length === 1 && e.target !== inputRef.current) {
        e.preventDefault();
        inputRef.current?.focus();
        setText((x) => (x + e.key).slice(0, 30));
      } else if (e.key === 'Backspace' && e.target !== inputRef.current) {
        e.preventDefault();
        setText((x) => x.slice(0, -1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  useEffect(() => {
    document.querySelector(`[data-testid="dish-${sel?.id ?? 0}"]`)?.scrollIntoView({ block: 'nearest' });
  }, [sel?.id]);
  // 照 demo：宽屏问句打开时底栏变高、右栏变矮，把「选中这道」滚到右栏顶上；问句收掉再回到顶上，「刚刚」露出来
  const sideRef = useRef<HTMLElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const side = sideRef.current;
    if (!side || !window.matchMedia('(min-width: 1024px)').matches) return;
    if (!kit.ask) return void (side.scrollTop = 0);
    const det = detailRef.current;
    if (det) side.scrollTop += det.getBoundingClientRect().top - side.getBoundingClientRect().top;
  }, [kit.ask]);

  // 侧栏的导航表里没有这一页（docs/FRONTLINE.md 第 5 节），门店外壳不替它按权限拦，这里自己拦：读接口允许厨房出品或点单（需求方第 2 条）
  if (!canSee) return <Navigate to="/crm" replace />;
  if (!session.dining) return <Notice tone="info" title="餐饮功能没有开启" className="m-6" />;
  if (boardQ.isError && !board) return <LoadFailed title="沽清没取到" onRetry={() => void boardQ.refetch()} />;

  const preview = (() => {
    if (kit.ask || parsed.kind === 'empty') return null;
    if (parsed.kind === 'find' && !hits.length) return { tone: 'err' as const, text: notFoundText() };
    if (!sel) return null;
    // 只有点单权限的：不出「回车：某菜 → 改成」，免得看着像能改
    if (!canEdit && typedQty !== null) return { tone: 'err' as const, text: NEED_KITCHEN };
    if (typedQty !== null) {
      const why = qtyProblem(typedQty);
      if (why) return { tone: 'err' as const, text: why };
      return { tone: 'ok' as const, text: `回车：${sel.name} ${remainingText(sel.remaining)} → ${remainingText(typedQty)}` };
    }
    return { tone: 'ok' as const, text: `对得上 ${hits.length} 道，回车选中「${sel.name}」${canEdit ? '；接着敲份数一步改' : ''}` };
  })();

  /** 三个触屏按钮：宽屏在右栏「选中这道」里，窄屏在选中那一行下面 */
  const acts = (d: MenuDish, where: string) => (
    <div className="flex flex-wrap gap-1.5" data-testid={`soldout-acts-${where}`}>
      {[
        { key: 'soldout', name: '沽清', off: d.remaining === 0, run: () => change(d, 0), cls: 'border-clay/40 bg-clay-soft text-clay' },
        { key: 'qty', name: '改份数', off: false, run: () => void askQty(d), cls: 'border-line bg-paper-2 text-ink' },
        { key: 'clear', name: '不限量', off: d.remaining === null, run: () => change(d, null), cls: 'border-line bg-paper-2 text-ink' },
      ].map((a) => (
        <button
          key={a.key}
          type="button"
          onClick={a.run}
          aria-disabled={a.off || !canEdit}
          className={cn('h-10 min-w-[72px] rounded-[10px] border px-3 text-[14px] font-bold', a.off ? 'border-line bg-paper-2 text-ink-4' : a.cls, !canEdit && 'opacity-70')}
          data-testid={`soldout-${a.key}-${where}`}
        >
          {a.name}
        </button>
      ))}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="soldout-desk">
      <main className="flex min-h-0 flex-1 flex-wrap content-start items-stretch gap-4 overflow-y-auto p-4 lg:flex-nowrap lg:overflow-hidden lg:p-6">
        {/* 左：统计、说明、出品口筛选、菜品表 */}
        <section className="flex min-h-[320px] min-w-0 flex-1 basis-[560px] flex-col rounded-[14px] border border-line bg-card lg:min-h-0" data-testid="soldout-main">
          <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2">
            <h1 className="text-[16px] font-bold">沽清</h1>
            <span className="text-[12.5px] text-ink-3" data-testid="soldout-who">
              {session.storeName} · {session.staff.displayName}
            </span>
            <span className="text-[13px] text-ink-2" data-testid="soldout-stats">
              营业日 <b className="num text-ink">{board?.businessDate.slice(5) ?? '—'}</b> · 已沽清 <b className="num text-ink">{soldOut}</b> 道 · 限量 <b className="num text-ink">{limited}</b> 道
            </span>
            <span className="ml-auto flex flex-wrap items-center gap-3">
              <span className="hidden sm:contents">
                <FrontlineLinks current="soldout" />
              </span>
              <NavLink to={LEGACY_PATHS.soldout} className="text-[12.5px] font-semibold text-ink-3 underline-offset-2 hover:underline" data-testid="soldout-old">
                旧版沽清
              </NavLink>
            </span>
          </div>
          <div className="shrink-0 space-y-2 border-b border-line px-4 py-2">
            {/* 窄屏（商米 V3）多半是点按钮，这段键盘说明收起来，省出地方给表 */}
            <p className="hidden text-[12.5px] text-ink-3 sm:block" data-testid="soldout-hint">
              输首字母找菜，接着输份数回车（<b className="text-ink-2">hl 2</b>：对上的第一道剩 2 份；hl2 也行）；或 ↑ ↓ 选中后只输数字回车。0 就是已沽清，Del 改回不限量；每下一单自动扣，扣到 0
              自动停售。只管今天：每天 {cutHour}（营业日切换时间）换营业日，自动恢复不限量。
            </p>
            {!canEdit && <Notice tone="info" title={`你能看，不能改：${NEED_KITCHEN}`} data-testid="soldout-readonly" />}
            <div className="flex flex-wrap items-center gap-2">
              <OutletFilter value={outlet} onChange={setOutlet} counts={counts} testPrefix="soldout" size="sm" />
              <span className="hidden text-[12px] text-ink-3 sm:inline">
                <Kbd>←</Kbd> <Kbd>→</Kbd> 换出品口（输入框空着时；这台机器记住）
              </span>
            </div>
          </div>
          <div className="min-h-0 flex-1 overflow-auto" data-testid="soldout-table">
            {boardQ.isLoading ? (
              <div className="space-y-2 p-3" aria-busy="true">
                {[0, 1, 2].map((i) => (
                  <Skeleton key={i} className="h-12" />
                ))}
              </div>
            ) : groups.length ? (
              <div className="space-y-3 p-3">
                {groups.map((g) => (
                  <Card key={g.key} data-testid={`soldout-group-${g.label}`}>
                    {/* 卡片标题粘在顶上（约 37px），行留 scroll-mt-10：↑ 选到上面那行时滚进来不被标题盖住 */}
                    <SectionTitle
                      className="sticky top-0 z-[1] rounded-t-lg border-b border-line bg-card px-4 py-2"
                      aside={
                        <span className="num text-[12px] text-ink-3" data-testid={`soldout-count-${g.label}`}>
                          {g.list.length} 道
                        </span>
                      }
                    >
                      {g.label}
                    </SectionTitle>
                    <ul aria-label={g.label} className="divide-y divide-line/70">
                      {g.list.map((d) => (
                        <li key={d.id} className={cn('scroll-mt-10', d.id === sel?.id && 'bg-yuzu-soft/40 outline outline-1 -outline-offset-1 outline-yuzu')} data-testid={`dish-${d.id}`}>
                          <button
                            type="button"
                            aria-pressed={d.id === sel?.id}
                            aria-label={`${d.name}，${remainingText(d.remaining)}`}
                            onClick={() => (searching ? setHitCur(hits.indexOf(d)) : setSelId(d.id))}
                            className="flex w-full min-w-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-4 py-2 text-left"
                          >
                            <span className="min-w-0 flex-1 basis-[160px] break-words">
                              <span className="font-bold">{d.name}</span>
                              <span className="ml-2 text-[12px] text-ink-4">{d.stationName}</span>
                              {d.offSale && <span className="block text-[12px] text-ink-3">不在售卖时段 · {windowsText(d.saleWindows)} 供应</span>}
                            </span>
                            <span className="ml-auto flex shrink-0 items-center gap-3">
                              <Money cents={d.price} className="text-[13px] text-ink-2" />
                              <Badge tone={badgeTone(d.remaining)}>
                                <span data-testid={`dish-today-${d.id}`}>{remainingText(d.remaining)}</span>
                              </Badge>
                            </span>
                          </button>
                          {d.id === sel?.id && <div className="px-4 pb-2 md:hidden">{acts(d, 'row')}</div>}
                        </li>
                      ))}
                    </ul>
                  </Card>
                ))}
              </div>
            ) : (
              <p className="p-4 text-[13px] text-ink-3" data-testid="soldout-empty">
                {searching ? notFoundText() : all.length ? `「${outlet ? outletLabel(outlet) : '全部'}」下面没有进厨房的菜；← → 换出品口` : '还没有进厨房的菜（店主在后台给菜选出品档口）'}
              </p>
            )}
          </div>
        </section>

        {/* 右：刚刚、选中这道、今天已沽清和限量的 */}
        <aside ref={sideRef} className="flex min-h-0 w-full flex-col gap-3 lg:w-[400px] lg:shrink-0 lg:overflow-y-auto" data-testid="soldout-side">
          <div className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="soldout-recent">
            <h2 className="mb-1 text-[13px] font-bold">刚刚</h2>
            {recent.length ? (
              <ul className="grid gap-1.5">
                {recent.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => {
                        const d = r.dishId !== null ? all.find((x) => x.id === r.dishId) : null;
                        if (d) pick(d);
                      }}
                      className="w-full text-left text-[13px]"
                    >
                      <span className="num mr-1.5 text-[12px] text-ink-3">{formatTime(new Date(r.at).toISOString())}</span>
                      <span className={cn('font-semibold', r.tone === 'err' ? 'text-clay' : r.tone === 'wait' ? 'text-yuzu-deep' : 'text-ink')}>{r.title}</span>
                      {r.sub && <span className="block text-[12.5px] text-ink-2">{r.sub}</span>}
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-[12.5px] text-ink-3">还没有改过；改了份数，这里写清从几份改成几份、点单页会怎样。</p>
            )}
          </div>

          {sel && (
            <div ref={detailRef} className="rounded-[14px] border border-line bg-card px-4 py-3" data-testid="soldout-detail">
              <div className="flex items-baseline gap-2">
                <h2 className="min-w-0 flex-1 truncate text-[16px] font-bold" data-testid="soldout-detail-name">
                  {sel.name}
                </h2>
                <Badge tone={badgeTone(sel.remaining)}>
                  <span data-testid="soldout-detail-today">{remainingText(sel.remaining)}</span>
                </Badge>
              </div>
              <div className="mt-2 hidden md:block">{acts(sel, 'side')}</div>
              <dl className="mt-2 grid grid-cols-[5em_1fr] gap-x-2 gap-y-0.5 text-[12.5px]">
                <dt className="text-ink-3">出品口</dt>
                <dd>{slotText(sel)}</dd>
                <dt className="text-ink-3">档口</dt>
                <dd>{sel.stationName}</dd>
                <dt className="text-ink-3">价格</dt>
                <dd>
                  <Money cents={sel.price} />
                </dd>
                <dt className="text-ink-3">售卖时段</dt>
                <dd>
                  {windowsText(sel.saleWindows)}
                  {sel.offSale && <span className="text-ink-3">（现在不在时段里）</span>}
                </dd>
                <dt className="text-ink-3">最后一次</dt>
                <dd className="text-ink-4" title="暂未开放">
                  谁改的、几点改的暂未开放（审计里有记录）
                </dd>
              </dl>
              <ul className="mt-2 grid gap-1 border-t border-dashed border-line pt-2 text-[12.5px] text-ink-2">
                <li>每下一单自动扣，扣到 0 点单页自动停售</li>
                <li>退菜：现在按退的份数加回（还没上的才加回、已上桌的不加回，暂未开放）</li>
                <li>只管今天：每天 {cutHour}（营业日切换时间）换营业日，自动恢复不限量</li>
              </ul>
            </div>
          )}

          <div className="min-h-[96px] rounded-[14px] border border-line bg-card px-4 py-3" data-testid="soldout-list">
            <h2 className="text-[13px] font-bold">
              今天已沽清、限量的 <span className="num font-normal text-ink-3">{marked.length}</span>
            </h2>
            <ul className="mt-1 grid gap-0.5">
              {marked.map((d) => (
                <li key={d.id}>
                  <button
                    type="button"
                    onClick={() => pick(d)}
                    className="flex w-full items-center gap-2 rounded-md px-1 py-1 text-left text-[13px] hover:bg-paper-2"
                    data-testid={`soldout-mark-${d.id}`}
                  >
                    <span className="min-w-0 flex-1 truncate font-semibold">{d.name}</span>
                    <span className="text-[12px] text-ink-3">{outletLabel(d.outlet)}</span>
                    <Badge tone={badgeTone(d.remaining)}>{remainingText(d.remaining)}</Badge>
                  </button>
                </li>
              ))}
              {!marked.length && <li className="text-[12.5px] text-ink-3">今天还没有沽清、限量的菜</li>}
            </ul>
          </div>
        </aside>
      </main>

      {/* 底部：左输入框 + 一排键，右「就地问一句」 */}
      <footer className="flex shrink-0 flex-wrap items-end gap-x-6 gap-y-3 border-t border-line bg-paper-2 px-4 pt-3 pb-4 lg:px-6" data-testid="soldout-bar">
        <div className="min-w-0 flex-1 basis-full lg:basis-[420px]">
          <div className={cn('flex h-14 items-center gap-3 rounded-[14px] border bg-card px-4', kit.ask ? 'border-pine' : 'border-line-strong focus-within:border-pine')}>
            <span className="shrink-0 rounded-md bg-paper-3 px-2 py-1 text-[12.5px] font-bold text-ink-2" data-testid="soldout-input-label">
              {kit.ask ? (kit.ask.options?.length ? '选择' : '输入') : '沽清'}
            </span>
            <input
              ref={inputRef}
              autoFocus
              value={kit.ask ? kit.text : text}
              onChange={(e) => {
                if (kit.ask) return kit.onInput(e.target.value);
                setText(e.target.value.slice(0, 30));
              }}
              onKeyDown={(e) => void kit.onInputKey(e)}
              placeholder={kit.ask ? (kit.ask.placeholder ?? '按数字键选，或 ↑ ↓ 再回车') : '输首字母找菜，接着输份数回车（nmc 3）；只输数字改选中这道；0 就是沽清'}
              aria-label={kit.ask ? kit.ask.title : '找菜、改份数'}
              autoComplete="off"
              className="h-full min-w-0 flex-1 bg-transparent text-[20px] font-bold outline-none placeholder:text-[14px] placeholder:font-normal placeholder:text-ink-4"
              data-testid="soldout-input"
            />
            {preview && (
              <span
                className={cn('hidden max-w-[50%] shrink-0 truncate text-[13px] font-semibold sm:inline', preview.tone === 'err' ? 'text-clay' : 'text-pine')}
                title={preview.text}
                data-testid="soldout-preview"
              >
                {preview.text}
              </span>
            )}
          </div>
          {preview && (
            <p className={cn('mt-1 text-[12.5px] font-semibold sm:hidden', preview.tone === 'err' ? 'text-clay' : 'text-pine')} data-testid="soldout-preview-narrow">
              {preview.text}
            </p>
          )}
          {/* 窄屏（商米 V3 没有键盘）照 demo 照样显示这排键，一行横着滚：全部恢复只有这里能点 */}
          <div className="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5 md:flex-wrap md:overflow-visible md:pb-0" data-testid="soldout-fkeys">
            {KEYS.map((k) => (
              <button
                key={k.key}
                type="button"
                onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { key: k.key, bubbles: true }))}
                className="flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-line bg-card px-2.5 text-[12.5px] font-semibold text-ink-2 hover:border-line-strong"
                data-testid={`soldout-key-${k.key}`}
              >
                <Kbd>{KEY_LABEL[k.key] ?? k.key}</Kbd> {k.name}
              </button>
            ))}
          </div>
        </div>
        <div className="w-full min-w-0 lg:w-[400px]" data-testid="soldout-ask">
          <AskPanel kit={kit} />
        </div>
      </footer>
    </div>
  );
}
