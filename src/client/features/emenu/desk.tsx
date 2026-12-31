// 平板开台（电子菜单第 E3 批，店主 2026-12-14 确认，docs/EMENU_MENUS.md 第 7 节，MU9、MU10、MU12、MU19、MU24）：服务员用的一屏。
//   锁着 → 服务员解锁（开着「点单密码」要输密码）→ 选这一餐的菜单（只有一份直接选上；到了下一餐提示重新选）
//   → 选桌页：这份菜单所在位置的桌，顶上按桌号首字母分区（这台平板记住上次点的），也能直接输桌号；
//     空桌点了服务员填人数开台（收费区的桌顺手填客人的手牌，自助位置不用；店主 2026-12-16 MU43），门店系统开好台
//     才把平板交给客人——客人看到的是氛围大图（欢迎页），点一下进菜单；用餐中的桌点了直接进菜单接着点；收银开的台不能点。
//   清台（店主 2026-12-15）：平板手牌开的桌点了先问「继续点餐 / 改人数 / 换手牌 / 清台」；客人结账离店、待清台的直接点就问清台；
//   顶上「清台」按钮照旧（点了再点桌）。用餐中的自助桌（平板或收银开的）点了先问「继续点餐 / 清台」，还有没上的菜清不了（MU41）。
//   不是平板开的待清台（收银结过账的）、收银开的收费台照旧在收银桌台页清。
//   清台怕误触（店主 2026-12-16 MU42）：确认框里的「清台」要按住约 1.5 秒，点一下只提示按住——连点两下过不去。
//   1 分钟没人动自动锁。后台「餐饮设置 → 平板点餐 → 平板开台」开着才用这一屏（第 E4 批删旧的起始页时去掉开关）。

import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { EMENU_MAX_GUESTS, EMENU_PIN_LENGTH, type EmenuGuest } from '@shared/emenu';
import { tableGroups, type TabletMenus, type TabletOpened, type TabletResume, type TabletTable, type TabletTables } from '@shared/emenu-menus';
import { api, ApiError, errorMessage, isRejected } from '../../lib/api';
import { useLivePoll } from '../../lib/livePoll';
import { cn, uuid } from '../../lib/utils';
import { Dialog } from '../../components/Overlay';
import { LoadFailed } from '../../components/LoadFailed';
import { dropDeskOp, loadAnyDeskOp, loadDesk, loadDeskOp, saveDesk, saveDeskOp, type DeskOp } from './store';
import { LEAVE_HOLD_MS, useHoldPress } from './exit';

/** 选桌页多久没人动自动锁（MU9） */
export const DESK_LOCK_MS = 60_000;

const STATE_LABEL: Record<TabletTable['state'], string> = { free: '空闲', dining: '用餐中', cashier: '收银开的台', dirty: '待清台' };

const sinceText = (iso: string | null) => {
  if (!iso) return '';
  const min = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60_000));
  return min < 60 ? `${min} 分钟` : `${Math.floor(min / 60)} 小时 ${min % 60} 分`;
};

export interface DeskProps {
  /** 锁着（刚打开、客人页回来的都锁；解锁要服务员的点单密码，MU10） */
  locked: boolean;
  onLock: (locked: boolean) => void;
  /** 选好（或换了）这一餐的菜单：菜单页按这一份显示 */
  onMenu: (menuId: number | null) => void;
  /**
   * 点了用餐中的桌接着点：门店系统凭解锁时的点单密码给的这张桌的手牌（几张的点了哪一张）。
   * 和 onOpened 一样等它把桌、菜单接好才放开选桌页（#703 审查 P1：没接好之前不能再点别的桌）
   */
  onPick: (table: TabletTable, menuId: number, resume: DeskResume) => Promise<void>;
  /**
   * 点了空桌、服务员填好人数（收费区的桌连手牌）、门店系统开好了台（MU43）：把平板交给客人——欢迎页点一下就进菜单
   */
  onOpened: (table: TabletTable, menuId: number, opened: TabletOpened) => Promise<void>;
  /**
   * 断网了、店里有自助位置（ZB21，第 E4 批）：选桌页取不到桌、核不了点单密码，锁着也能点「断网点餐」——
   * 回到欢迎页只填桌号点自助桌，单存在平板上、网通了补发。连得上时不给
   */
  onOffline?: () => void;
  /** 退出平板点餐（回门店系统、退出登录）：打开退出界面，照旧按住才离开 */
  onExit: () => void;
  /**
   * 断网、补发、结果待确认的提示（客人页顶上那一条；选桌页盖在整页上面，这里再写一遍）：有 onOpen 的点开「结果待确认」处理
   */
  notice?: { text: string; onOpen?: () => void } | null;
}

export type DeskResume = { info: TabletResume; tag: TabletResume['tags'][number] | null };

export function TableDesk({ locked, onLock, onMenu, onPick, onOpened, onOffline, onExit, notice }: DeskProps) {
  // 解锁时输的点单密码：只留在这一屏、锁了就清；接着点用餐中的桌时拿它换手牌（#615 安全审查 P1）
  const pin = useRef<string | null>(null);
  const lock = (on: boolean) => {
    if (on) pin.current = null;
    onLock(on);
  };
  const [desk, setDesk] = useState(loadDesk);
  const remember = (patch: Partial<typeof desk>) => {
    saveDesk(patch);
    setDesk((d) => ({ ...d, ...patch }));
  };
  const menusQ = useQuery({ queryKey: ['emenu', 'desk', 'menus'], queryFn: () => api.get<TabletMenus>('/api/emenu/menus'), enabled: !locked });
  // 到了下一餐要知道：一分钟再取一次（后台不取、断网不取）
  useLivePoll(
    async () => {
      if (!locked) await menusQ.refetch();
    },
    [locked],
    { intervalMs: 60_000 },
  );
  const meal = menusQ.data?.meal ?? null;
  const menus = useMemo(() => menusQ.data?.menus ?? [], [menusQ.data]);
  // 选的菜单还管这一餐才算数；到了下一餐要重新选（MU10）
  const chosen = menusQ.data && desk.menuId !== null && desk.meal === (meal?.key ?? null) && menus.some((m) => m.id === desk.menuId) ? desk.menuId : null;
  const ended = !!menusQ.data && desk.menuId !== null && chosen === null && desk.meal !== null && desk.meal !== (meal?.key ?? null);
  useEffect(() => {
    if (!menusQ.data || chosen !== null || menus.length !== 1) return;
    const only = menus[0]!;
    saveDesk({ menuId: only.id, menuName: only.name, meal: meal?.key ?? null });
    setDesk((d) => ({ ...d, menuId: only.id, menuName: only.name, meal: meal?.key ?? null }));
  }, [menusQ.data, chosen, menus, meal]);
  useEffect(() => onMenu(chosen), [chosen, onMenu]);

  // 1 分钟没人动：锁
  const touched = useRef(Date.now());
  useEffect(() => {
    if (locked) return;
    touched.current = Date.now();
    const touch = () => {
      touched.current = Date.now();
    };
    window.addEventListener('pointerdown', touch, true);
    window.addEventListener('keydown', touch, true);
    const t = window.setInterval(() => {
      if (Date.now() - touched.current > DESK_LOCK_MS) {
        pin.current = null;
        onLock(true);
      }
    }, 2_000);
    return () => {
      window.removeEventListener('pointerdown', touch, true);
      window.removeEventListener('keydown', touch, true);
      window.clearInterval(t);
    };
  }, [locked, onLock]);

  if (locked || pin.current === null)
    return layer(
      <DeskLock
        onOffline={onOffline}
        onExit={onExit}
        notice={notice}
        onUnlock={(p) => {
          pin.current = p;
          onLock(false);
        }}
      />,
    );

  return layer(
    <div className="fixed inset-0 z-40 flex flex-col overscroll-none bg-paper text-ink" data-testid="emenu-desk">
      {notice && <DeskNotice notice={notice} />}
      <div
        className={cn(
          'flex items-center gap-3 border-b border-black/10 py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))]',
          !notice && 'pt-[max(0.75rem,env(safe-area-inset-top))]',
        )}
      >
        <div className="min-w-0 flex-1">
          <div className="text-[18px] font-semibold">选桌</div>
          <div className="truncate text-[13px] text-black/60" data-testid="emenu-desk-menu-name">
            {chosen !== null ? `${desk.menuName}${meal ? ` · ${meal.name}` : ''}` : meal ? `${meal.name}：请先选菜单` : '请先选菜单'}
          </div>
        </div>
        {chosen !== null && menus.length > 1 && (
          <button type="button" className="tap relative min-h-11 rounded-lg border border-black/15 px-4 text-[14px]" onClick={() => remember({ menuId: null })} data-testid="emenu-desk-change-menu">
            换菜单
          </button>
        )}
        {onOffline && <OfflineEntry onClick={onOffline} />}
        <button type="button" className="tap relative min-h-11 rounded-lg bg-ink px-4 text-[14px] text-white" onClick={() => lock(true)} data-testid="emenu-desk-lock">
          锁屏
        </button>
      </div>
      {menusQ.isError ? (
        <LoadFailed className="m-6" title="这一餐的菜单没取回来" onRetry={() => void menusQ.refetch()} retrying={menusQ.isFetching} testId="emenu-desk-menus-failed">
          {errorMessage(menusQ.error)}
        </LoadFailed>
      ) : !menusQ.data ? (
        <p className="p-6 text-[15px] text-black/60">正在取这一餐的菜单…</p>
      ) : chosen === null ? (
        <MenuChoice
          meal={meal?.name ?? null}
          ended={ended ? (desk.menuName ? `「${desk.menuName}」不管${meal?.name ?? '现在'}了` : '上一餐已结束') : null}
          menus={menus}
          onChoose={(m) => remember({ menuId: m.id, menuName: m.name, meal: meal?.key ?? null })}
        />
      ) : (
        <TablePicker
          menuId={chosen}
          group={desk.group}
          pin={() => pin.current}
          onGroup={(group) => remember({ group })}
          onPick={(t, resume) => onPick(t, chosen, resume)}
          onOpened={(t, opened) => onOpened(t, chosen, opened)}
        />
      )}
    </div>,
  );
}

/** 平板页整页按设计稿等比缩放（stage.tsx），缩放的那一层里 fixed 不贴屏幕：这一屏挂到 body 上 */
const layer = (node: ReactNode) => createPortal(node, document.body);

/** 断网、补发、结果待确认（顶上一条）：能处理的点开「结果待确认」，避开 iPad Pro 11 顶部状态栏安全区 */
function DeskNotice({ notice }: { notice: NonNullable<DeskProps['notice']> }) {
  const cls =
    'w-full bg-clay pt-[max(0.5rem,env(safe-area-inset-top))] pr-[max(1.25rem,env(safe-area-inset-right))] pb-2 pl-[max(1.25rem,env(safe-area-inset-left))] text-center text-[14px] text-white';
  return notice.onOpen ? (
    <button type="button" className={`tap relative min-h-11 ${cls}`} onClick={notice.onOpen} data-testid="emenu-desk-notice">
      {notice.text} · 点这里处理
    </button>
  ) : (
    <p className={cls} role="status" data-testid="emenu-desk-notice">
      {notice.text}
    </p>
  );
}

/** 断网点餐（ZB21）：只填桌号、只点自助桌 */
const OfflineEntry = ({ onClick }: { onClick: () => void }) => (
  <button type="button" className="tap relative min-h-11 rounded-lg border border-ember bg-ember-soft px-4 text-[14px]" onClick={onClick} data-testid="emenu-desk-offline">
    断网点餐（只点自助桌）
  </button>
);

/** 锁着：服务员输点单密码解锁（MU10；与下单同一套，输错照样记次数、锁定） */
function DeskLock({ onUnlock, onOffline, onExit, notice }: { onUnlock: (pin: string) => void; onOffline?: () => void; onExit: () => void; notice?: DeskProps['notice'] }) {
  const [pin, setPin] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (pin.length !== EMENU_PIN_LENGTH) return setError(`请输入 ${EMENU_PIN_LENGTH} 位点单密码`);
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/emenu/staff-check', { pin });
      onUnlock(pin);
    } catch (e) {
      setPin('');
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div
      className="fixed inset-0 z-40 flex touch-pan-y items-center justify-center overflow-y-auto overscroll-contain bg-ink/90 pt-[max(1rem,env(safe-area-inset-top))] pr-[max(1rem,env(safe-area-inset-right))] pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1rem,env(safe-area-inset-left))]"
      data-emenu-scroll="y"
      data-testid="emenu-desk-locked"
    >
      {notice && (
        <div className="absolute inset-x-0 top-0">
          {/* 锁着时只写、不能点开（#646 安全审查 P1）：结果待确认里有完整手牌，要服务员解锁以后才处理 */}
          <DeskNotice notice={notice.onOpen ? { text: `${notice.text} · 服务员解锁后处理` } : notice} />
        </div>
      )}
      <form
        className="w-[min(360px,90vw)] space-y-4 rounded-2xl bg-card p-6 text-ink"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <div className="text-[18px] font-semibold">选桌页已锁</div>
        <p className="text-[14px] text-black/60">服务员输自己的点单密码解锁，选桌、开台。客人拿着的时候请不要解锁。</p>
        {
          <input
            className="h-12 w-full rounded-lg border border-black/20 px-3 text-center text-[20px] tracking-[0.4em]"
            type="password"
            inputMode="numeric"
            autoComplete="off"
            maxLength={EMENU_PIN_LENGTH}
            value={pin}
            onChange={(e) => {
              setPin(e.target.value.replace(/\D/g, ''));
              setError(null);
            }}
            aria-label="点单密码"
            data-testid="emenu-desk-pin"
          />
        }
        {error && (
          <p className="text-[14px] text-clay" role="alert">
            {error}
          </p>
        )}
        <button type="submit" disabled={busy} className="tap relative min-h-12 w-full rounded-lg bg-ink text-[16px] text-white disabled:opacity-50" data-testid="emenu-desk-unlock">
          解锁
        </button>
        {onOffline && (
          <div className="space-y-2 border-t border-black/10 pt-4">
            <p className="text-[14px] text-clay">连不上门店系统：解不了锁。自助桌可以先断网点餐，单存在平板上，网通了自动补发。</p>
            <OfflineEntry onClick={onOffline} />
          </div>
        )}
        <button type="button" className="tap relative min-h-11 w-full rounded-lg text-[14px] text-ink-3" onClick={onExit} data-testid="emenu-desk-exit">
          退出平板点餐
        </button>
      </form>
    </div>
  );
}

/** 这一餐选菜单（MU10）：只列管这一餐的 */
function MenuChoice({ meal, ended, menus, onChoose }: { meal: string | null; ended: string | null; menus: TabletMenus['menus']; onChoose: (m: TabletMenus['menus'][number]) => void }) {
  return (
    <div
      className="touch-pan-y space-y-4 overflow-y-auto overscroll-contain pt-6 pr-[max(1.5rem,env(safe-area-inset-right))] pb-[max(1.5rem,env(safe-area-inset-bottom))] pl-[max(1.5rem,env(safe-area-inset-left))]"
      data-emenu-scroll="y"
      data-testid="emenu-desk-menus"
    >
      {ended && (
        <p className="rounded-lg bg-ember-soft px-4 py-3 text-[15px]" role="status" data-testid="emenu-desk-meal-ended">
          {ended}，请选{meal ?? '这一餐'}的菜单
        </p>
      )}
      {menus.length === 0 ? (
        <p className="text-[15px] text-black/60">
          {meal ?? '现在'}没有能用的菜单：请在后台「电子菜单 → 菜单」里建一份管{meal ?? '这一餐'}的，或把停用的开回来。
        </p>
      ) : (
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {menus.map((m) => (
            <button
              key={m.id}
              type="button"
              className="tap relative min-h-20 rounded-xl border border-black/15 bg-card px-4 text-left text-[17px] font-semibold"
              onClick={() => onChoose(m)}
              data-testid={`emenu-desk-menu-${m.id}`}
            >
              {m.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/**
 * 能在选桌页清台的桌：平板手牌开的台、自助桌（MU41）——门店系统给了这次开台的编号的。
 * 收银开的收费台、按手牌单认出来的用餐中没有
 */
const clearable = (t: TabletTable) => t.sessionId !== undefined;

/** 手牌的数字对得上几张在店的牌（TAG_AMBIGUOUS）：门店系统给的候选，让服务员点是哪一张 */
const tagCandidates = (error: unknown): string[] | null =>
  error instanceof ApiError && error.code === 'TAG_AMBIGUOUS' && Array.isArray(error.details?.candidates) ? (error.details.candidates as string[]) : null;

/** 开台框里人数的快捷键（多的直接输） */
const QUICK_GUESTS = [1, 2, 3, 4, 5, 6, 7, 8];

/** 换内容之前还有一份没确认结果的（#643 审查 P1）：确认生效了 / 还是没回话时怎么说 */
const PENDING_TEXT = {
  edit: { done: '上一次没回话的修改已经确认生效了，请看一眼再改', waiting: '上一次的修改还没确认结果、门店系统没回话：请等网通了再点一次' },
  clear: { done: '上一次没回话的清台已经确认了，请看一眼再清', waiting: '上一次的清台还没确认结果、门店系统没回话：请等网通了再点一次' },
  open: { done: '上一次没回话的开台已经开好了，请看一眼再开', waiting: '上一次的开台还没确认结果、门店系统没回话：请等网通了再点一次' },
} as const;

/** 选桌页（MU12、MU19）：首字母分区、直接输桌号；空桌、用餐中的能点，平板手牌开的待清台点了问清台 */
function TablePicker({
  menuId,
  group,
  pin,
  onGroup,
  onPick,
  onOpened,
}: {
  menuId: number;
  group: string;
  pin: () => string | null;
  onGroup: (g: string) => void;
  onPick: (t: TabletTable, resume: DeskResume) => Promise<void>;
  onOpened: (t: TabletTable, opened: TabletOpened) => Promise<void>;
}) {
  // 开台、下单、清台可能都在全局 5 秒缓存内完成。每次进入必须等这一次的桌单，
  // 不能点上一轮的空桌。订阅取消信号，离开后较慢的旧回包也不复用。
  const q = useQuery({
    queryKey: ['emenu', 'desk', 'tables', menuId],
    queryFn: async ({ signal }) => {
      const data = await api.get<TabletTables>(`/api/emenu/tables?menu=${menuId}`);
      signal.throwIfAborted();
      return data;
    },
    staleTime: 0,
    gcTime: 0,
    refetchOnMount: 'always',
  });
  // 别的平板开了台、收银开了台：10 秒跟上
  useLivePoll(
    async () => {
      await q.refetch();
    },
    [menuId],
    { intervalMs: 10_000 },
  );
  const [typed, setTyped] = useState('');
  const [choosing, setChoosing] = useState<{ table: TabletTable; info: TabletResume } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const current = q.isFetchedAfterMount && !q.isError && !q.isPaused ? q.data : undefined;
  const tables = useMemo(() => current?.tables ?? [], [current]);
  const groups = useMemo(() => tableGroups(tables.map((t) => t.name)), [tables]);
  const active = group && groups.includes(group) ? group : '';
  const needle = typed.trim().toLowerCase();
  const shown = tables.filter((t) => (needle ? t.name.toLowerCase().includes(needle) : !active || t.group === active));
  // 清台（第 E3 批第三步，MU21）：点「清台」以后再点平板手牌开的桌（用餐中、待清台）、用餐中的自助桌（MU41）问一句、清掉
  const [clearing, setClearing] = useState(false);
  // 改人数、换手牌（第 E3 批，MU20）：服务员点单密码；发之前存好原请求（结果待确认），没回话原样重提
  const [acting, setActing] = useState<{ table: TabletTable; mode: 'menu' | 'guests' | 'tag' } | null>(null);
  const [value, setValue] = useState('');
  const submitEdit = async () => {
    if (!acting || busy) return;
    const t = acting.table;
    setBusy(true);
    setError(null);
    try {
      let body: Record<string, unknown>;
      if (acting.mode === 'guests') {
        const guests = Number(value);
        if (!Number.isInteger(guests) || guests < 1 || guests > EMENU_MAX_GUESTS) {
          setError(`人数是 1 到 ${EMENU_MAX_GUESTS} 的整数`);
          return;
        }
        body = { sessionId: t.sessionId, guests };
      } else {
        // 新手牌先像欢迎页那样核对（数字对得上的在店手牌）
        const g = await api.get<{ visitId: number; tagCode: string }>(`/api/emenu/guest?tag=${encodeURIComponent(value.trim())}`);
        body = { sessionId: t.sessionId, visitId: g.visitId, tagCode: g.tagCode };
      }
      // 还有一份没确认结果的修改（这张桌换了内容、或别的桌的）：先原样重提确认掉，不另起编号盖掉它（#643 审查 P1）
      if (!(await settlePending('edit', 'edit', (p) => p.tableId === t.id && JSON.stringify(p.body) === JSON.stringify(body)))) return;
      const saved = loadDeskOp('edit', t.id);
      const op: DeskOp = saved && JSON.stringify(saved.body) === JSON.stringify(body) ? saved : { key: uuid(), tableId: t.id, body, at: Date.now() };
      if (op !== saved && !saveDeskOp('edit', op)) {
        setError('平板存不了待确认的修改记录，请检查平板的存储空间后再试');
        return;
      }
      await api.post(`/api/emenu/tables/${t.id}/edit`, { clientKey: op.key, ...op.body, pin: pin() ?? '' });
      dropDeskOp('edit');
      setActing(null);
      setValue('');
    } catch (e) {
      if (isRejected(e)) dropDeskOp('edit');
      setError(isRejected(e) ? errorMessage(e) : '没连上门店系统，请再点一次「确定」');
    } finally {
      await q.refetch();
      setBusy(false);
    }
  };
  const [toClear, setToClear] = useState<{ table: TabletTable; key: string } | null>(null);
  // 确认框里点了一下（没按住）：提示要按住（MU42）
  const [holdHint, setHoldHint] = useState(false);
  /**
   * 换内容之前先把没确认结果的那一份原样重提（#643 审查 P1）：成了或明确拒绝才清掉、才往下走；
   * 还是没回话就停在这里（不另起一个编号盖掉它）。返回 true 表示可以发新的
   */
  const settlePending = async (kind: 'edit' | 'clear' | 'open', path: 'edit' | 'clear' | 'open', same: (op: DeskOp) => boolean): Promise<boolean> => {
    const pend = loadAnyDeskOp(kind);
    if (!pend || same(pend)) return true;
    const what = PENDING_TEXT[kind];
    try {
      // 开台不要点单密码（平板账号就能开）；改、清要
      await api.post(`/api/emenu/tables/${pend.tableId}/${path}`, { clientKey: pend.key, ...pend.body, ...(kind === 'open' ? {} : { pin: pin() ?? '' }) });
      dropDeskOp(kind);
      setError(what.done);
      return false;
    } catch (e) {
      if (isRejected(e)) {
        dropDeskOp(kind);
        return true;
      }
      setError(what.waiting);
      return false;
    }
  };
  // 开台（店主 2026-12-16 MU43）：服务员点空桌，填人数（收费区的桌顺手填客人的手牌，自助位置不用），门店系统开好台才交给客人。
  // 客人拿到的欢迎页只有氛围大图，点一下就进菜单——手牌、人数都不让客人填
  const [opening, setOpening] = useState<TabletTable | null>(null);
  const [guestsText, setGuestsText] = useState('');
  const [tagText, setTagText] = useState('');
  const [tagChoices, setTagChoices] = useState<string[] | null>(null);
  const askOpen = (t: TabletTable) => {
    // 上一次开这张桌没回话（结果待确认）：带出那一次填的，再点「开台」用同一个编号原样重提，门店系统只开一张
    const saved = loadDeskOp('open', t.id);
    setGuestsText(saved && typeof saved.body.guests === 'number' ? String(saved.body.guests) : '');
    setTagText(saved && !t.buffet && typeof saved.body.tagCode === 'string' ? saved.body.tagCode : '');
    setTagChoices(null);
    setError(saved ? '上一次开这张桌没回话：点「开台」原样再开一次，不会开两张' : null);
    setOpening(t);
  };
  const closeOpen = () => {
    setOpening(null);
    setTagChoices(null);
    setError(null);
  };
  const submitOpen = async (picked?: string) => {
    if (!opening || busy) return;
    const t = opening;
    const guests = Number(guestsText);
    if (!/^[0-9]{1,2}$/.test(guestsText) || guests < 1 || guests > EMENU_MAX_GUESTS) return setError(`请填人数：1 到 ${EMENU_MAX_GUESTS} 位`);
    const typed = (picked ?? tagText).trim();
    if (!t.buffet && !typed) return setError('请填客人的手牌号（只输数字也行）');
    setBusy(true);
    setError(null);
    setTagChoices(null);
    // 发出去了才算一笔开台：核对手牌被拒不动别的待确认记录
    let sent = false;
    try {
      let tag = { visitId: 0, tagCode: '' };
      if (!t.buffet) {
        // 手牌像换手牌那样先核对（数字对得上的在店手牌；几张对得上的让服务员点选）
        try {
          const g = await api.get<EmenuGuest>(`/api/emenu/guest?tag=${encodeURIComponent(typed)}`);
          tag = { visitId: g.visitId, tagCode: g.tagCode };
        } catch (e) {
          const c = tagCandidates(e);
          if (!c) throw e;
          setTagChoices(c);
          setError(errorMessage(e));
          return;
        }
      }
      const body = { menuId, visitId: tag.visitId, tagCode: tag.tagCode, guests };
      // 别的桌还有一份开台没确认结果：先原样重提确认掉，不另起编号盖掉它（与改、清同一个做法，#643 审查 P1）
      if (!(await settlePending('open', 'open', (p) => p.tableId === t.id))) {
        void q.refetch();
        return;
      }
      const saved = loadDeskOp('open', t.id);
      const op: DeskOp = saved ?? { key: uuid(), tableId: t.id, body, at: Date.now() };
      if (op !== saved && !saveDeskOp('open', op)) {
        setError('平板存不了待确认的开台记录，请检查平板的存储空间后再试');
        return;
      }
      sent = true;
      const opened = await api.post<TabletOpened>(`/api/emenu/tables/${t.id}/open`, { clientKey: op.key, ...op.body });
      dropDeskOp('open');
      if (op === saved && JSON.stringify(saved.body) !== JSON.stringify(body)) {
        // 上一次没回话的那一份其实开成了：照门店系统开的那一份，不按这次改过的交给客人
        setOpening(null);
        setError(`桌 ${opened.tableName} 已按上一次填的开好了（${opened.tag ? `手牌 ${opened.tag.code}、` : ''}${opened.guests} 位）：要改请点这张桌改人数${opened.tag ? '、换手牌' : ''}`);
        void q.refetch();
        return;
      }
      // 开好了：等平板把这张桌接好（自助桌要取核对桌号的时刻）再关框交给客人；接好之前框开着、点不了别的桌（#703 审查 P1）
      await onOpened(t, opened);
      setOpening(null);
    } catch (e) {
      if (sent && isRejected(e)) dropDeskOp('open');
      setError(sent && !isRejected(e) ? '没连上门店系统，请再点一次「开台」（同一笔，不会开两张）' : errorMessage(e));
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };
  const clearOne = async () => {
    if (!toClear || busy) return;
    setBusy(true);
    setError(null);
    try {
      // 结果待确认（#634 审查 P1）：先把编号与这次开台存在平板上、读回核对，存不了不发；没回话再点一次原样重提
      const op: DeskOp = { key: toClear.key, tableId: toClear.table.id, body: { sessionId: toClear.table.sessionId }, at: Date.now() };
      // 别的桌、别的那次开台还有一份清台没确认：先把它确认掉（#643 审查 P1）
      if (!(await settlePending('clear', 'clear', (p) => p.key === op.key))) return;
      if (!saveDeskOp('clear', op)) {
        setError('平板存不了待确认的清台记录，请检查平板的存储空间后再试');
        return;
      }
      await api.post(`/api/emenu/tables/${toClear.table.id}/clear`, { clientKey: op.key, ...op.body, pin: pin() ?? '' });
      dropDeskOp('clear');
      setToClear(null);
      setClearing(false);
    } catch (e) {
      setError(isRejected(e) ? errorMessage(e) : '没连上门店系统，请再按住一次「清台」（同一笔，不会清两次）');
      if (isRejected(e)) {
        dropDeskOp('clear');
        setToClear(null);
      }
    } finally {
      await q.refetch();
      setBusy(false);
    }
  };
  /** 问一句清台：这张桌、这次开台上一次清台没回话的用同一个编号（门店系统拿回原结果） */
  const askClear = (t: TabletTable) => {
    const saved = loadDeskOp('clear', t.id);
    setHoldHint(false);
    setError(null);
    setToClear({ table: t, key: saved && saved.body.sessionId === t.sessionId ? saved.key : uuid() });
  };
  const pick = async (t: TabletTable) => {
    if (busy) return;
    if (clearing) {
      if (!clearable(t) || t.state === 'free') return;
      return askClear(t);
    }
    // 平板手牌开的桌、客人结账离店了（待清台）：直接点就问清台（店主 2026-12-15）
    if (t.tablet && t.state === 'dirty') return askClear(t);
    if (t.state === 'cashier' || t.state === 'dirty') return;
    if (t.state === 'free') return askOpen(t);
    // 平板手牌开的桌（MU20；店主 2026-12-15 加清台）：继续点餐、改人数、换手牌、清台；
    // 自助桌（MU41）：继续点餐、清台。先问做哪一样
    if (clearable(t) && !acting) return setActing({ table: t, mode: 'menu' });
    return resume(t);
  };
  const resume = async (t: TabletTable) => {
    // 用餐中：凭解锁时的点单密码向门店系统要这张桌的手牌（列表只露末两位）
    setBusy(true);
    setError(null);
    try {
      const info = await api.post<TabletResume>(`/api/emenu/tables/${t.id}/resume`, { pin: pin() ?? '' });
      if (info.tags.length > 1) return setChoosing({ table: t, info });
      await onPick(t, { info, tag: info.tags[0] ?? null });
    } catch (e) {
      setError(errorMessage(e));
      void q.refetch();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 py-3 pr-[max(1.25rem,env(safe-area-inset-right))] pl-[max(1.25rem,env(safe-area-inset-left))]" role="tablist" aria-label="桌号分区">
        {['', ...groups].map((g) => (
          <button
            key={g || 'all'}
            type="button"
            role="tab"
            aria-selected={!needle && active === g}
            className={cn('tap relative min-h-11 min-w-11 rounded-lg border px-3 text-[15px]', !needle && active === g ? 'border-ink bg-ink text-white' : 'border-black/15 bg-card')}
            onClick={() => {
              setTyped('');
              onGroup(g);
            }}
            data-testid={`emenu-desk-group-${g || 'all'}`}
          >
            {g || '全部'}
          </button>
        ))}
        <input
          className="ml-auto h-11 w-40 rounded-lg border border-black/20 bg-card px-3 text-[16px]"
          placeholder="输桌号"
          value={typed}
          onChange={(e) => setTyped(e.target.value)}
          aria-label="输桌号"
          data-testid="emenu-desk-search"
        />
        <button
          type="button"
          aria-pressed={clearing}
          className={cn('tap relative min-h-11 rounded-lg border px-4 text-[15px]', clearing ? 'border-clay bg-clay text-white' : 'border-black/15 bg-card')}
          onClick={() => setClearing((c) => !c)}
          data-testid="emenu-desk-clear-mode"
        >
          {clearing ? '点要清的桌（再点这里取消）' : '清台'}
        </button>
      </div>
      {!q.isError && !current && (
        <p className="px-5 text-[15px] text-ink-3" role="status" data-testid="emenu-desk-loading">
          {q.isPaused ? '网络断开，连上后会重新取桌台' : '正在取桌台…'}
        </p>
      )}
      {q.isError && (
        <LoadFailed className="mx-5" title="桌台没取回来" onRetry={() => void q.refetch()} retrying={q.isFetching} testId="emenu-desk-tables-failed">
          {errorMessage(q.error)}
        </LoadFailed>
      )}
      {error && (
        <p className="px-5 text-[15px] text-clay" role="alert" data-testid="emenu-desk-error">
          {error}
        </p>
      )}
      <div
        className="grid min-h-0 flex-1 auto-rows-min touch-pan-y grid-cols-3 gap-3 overflow-y-auto overscroll-contain pr-[max(1.25rem,env(safe-area-inset-right))] pb-[max(1.25rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] sm:grid-cols-4 lg:grid-cols-6"
        data-emenu-scroll="y"
      >
        {current && shown.length === 0 && <p className="col-span-full text-[15px] text-black/60">{tables.length === 0 ? '这份菜单所在的位置还没有桌：请在后台「餐饮 → 桌台」里建。' : '没有这张桌'}</p>}
        {shown.map((t) => {
          const off = clearing ? !(clearable(t) && t.state !== 'free') : t.state === 'cashier' || (t.state === 'dirty' && !t.tablet);
          return (
            <button
              key={t.id}
              type="button"
              disabled={busy || off}
              className={cn(
                'tap relative flex min-h-24 flex-col items-start rounded-xl border p-3 text-left',
                t.state === 'free' && 'border-black/15 bg-card',
                t.state === 'dining' && 'border-ember bg-ember-soft',
                t.state === 'dirty' && 'border-clay bg-clay-soft',
                off && 'border-black/10 bg-black/5 text-black/45',
              )}
              onClick={() => void pick(t)}
              data-testid={`emenu-desk-table-${t.name}`}
              data-state={t.state}
            >
              <span className="text-[20px] font-semibold">{t.name}</span>
              <span className="text-[13px]">{STATE_LABEL[t.state]}</span>
              {t.state === 'dining' && (
                <span className="text-[12px] text-black/60">
                  {[t.tags.join('、'), t.guests ? `${t.guests} 位` : '', sinceText(t.since), t.orders ? `${t.orders} 单` : ''].filter(Boolean).join(' · ')}
                </span>
              )}
              {t.state === 'dirty' && !off && <span className="text-[12px] text-black/60">客人已离店 · 点一下清台</span>}
              {t.state === 'dirty' && off && !t.tablet && <span className="text-[12px]">在收银桌台页清台</span>}
            </button>
          );
        })}
      </div>
      <Dialog
        open={!!acting}
        onClose={() => {
          setActing(null);
          setValue('');
        }}
        title={acting ? `桌 ${acting.table.name}${acting.mode === 'guests' ? '：改人数' : acting.mode === 'tag' ? '：换手牌' : ''}` : ''}
        width="max-w-sm"
        footer={
          acting && acting.mode !== 'menu' ? (
            <button
              type="button"
              disabled={busy}
              className="tap relative min-h-12 w-full rounded-lg bg-ink text-[16px] text-white disabled:opacity-50"
              onClick={() => void submitEdit()}
              data-testid="emenu-desk-edit-ok"
            >
              确定
            </button>
          ) : undefined
        }
      >
        {acting?.mode === 'menu' ? (
          <div className="space-y-3">
            {(acting.table.tablet
              ? ([
                  ['resume', '继续点餐'],
                  ['guests', '改人数'],
                  ['tag', '换手牌（下第一单前）'],
                  ['clear', '清台'],
                ] as const)
              : // 自助桌（MU41）：不带手牌，只有继续点餐、清台
                ([
                  ['resume', '继续点餐'],
                  ['clear', '清台'],
                ] as const)
            ).map(([k, label]) => (
              <button
                key={k}
                type="button"
                className={cn('tap relative min-h-12 w-full rounded-lg border text-[17px]', k === 'clear' ? 'border-clay text-clay' : 'border-black/15')}
                onClick={() => {
                  const t = acting.table;
                  if (k === 'resume') {
                    setActing(null);
                    void resume(t);
                  } else if (k === 'clear') {
                    // 清台（店主 2026-12-15）：不用先点顶上的「清台」，在这里问一句、清掉
                    setActing(null);
                    askClear(t);
                  } else {
                    setValue(k === 'guests' ? String(t.guests ?? '') : '');
                    setActing({ table: t, mode: k });
                  }
                }}
                data-testid={`emenu-desk-act-${k}`}
              >
                {label}
              </button>
            ))}
          </div>
        ) : acting ? (
          <input
            className="h-12 w-full rounded-lg border border-black/20 px-3 text-[18px]"
            inputMode="numeric"
            autoComplete="off"
            maxLength={acting.mode === 'guests' ? 3 : 16}
            value={value}
            onChange={(e) => {
              setValue(acting.mode === 'guests' ? e.target.value.replace(/\D/g, '') : e.target.value);
              setError(null);
            }}
            aria-label={acting.mode === 'guests' ? '人数' : '新手牌号'}
            placeholder={acting.mode === 'guests' ? '几位' : '新手牌号'}
            data-testid="emenu-desk-edit-value"
          />
        ) : null}
        {acting && error && (
          <p className="mt-2 text-[14px] text-clay" role="alert">
            {error}
          </p>
        )}
      </Dialog>
      <Dialog
        open={!!opening}
        onClose={closeOpen}
        title={opening ? `开台：桌 ${opening.name}` : ''}
        width="max-w-sm"
        footer={
          <button
            type="button"
            disabled={busy}
            className="tap relative min-h-12 w-full rounded-lg bg-ink text-[16px] text-white disabled:opacity-50"
            onClick={() => void submitOpen()}
            data-testid="emenu-desk-open-ok"
          >
            开台，交给客人
          </button>
        }
      >
        {opening && (
          <div className="space-y-3" data-testid="emenu-desk-open">
            <label className="block space-y-1">
              <span className="text-[14px] text-black/60">人数</span>
              <input
                className="h-12 w-full rounded-lg border border-black/20 px-3 text-[18px]"
                inputMode="numeric"
                autoComplete="off"
                maxLength={2}
                value={guestsText}
                onChange={(e) => {
                  setGuestsText(e.target.value.replace(/\D/g, ''));
                  setError(null);
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void submitOpen();
                }}
                placeholder="几位"
                aria-label="人数"
                data-testid="emenu-desk-open-guests"
              />
            </label>
            <div className="grid grid-cols-8 gap-1.5" role="group" aria-label="人数快捷键">
              {QUICK_GUESTS.map((n) => (
                <button
                  key={n}
                  type="button"
                  aria-pressed={guestsText === String(n)}
                  className={cn('tap relative min-h-11 rounded-lg border text-[16px]', guestsText === String(n) ? 'border-ink bg-ink text-white' : 'border-black/15 bg-card')}
                  onClick={() => {
                    setGuestsText(String(n));
                    setError(null);
                  }}
                  data-testid={`emenu-desk-open-guests-${n}`}
                >
                  {n}
                </button>
              ))}
            </div>
            {opening.buffet ? (
              <p className="text-[14px] text-black/60" data-testid="emenu-desk-open-buffet">
                自助位置：不用填手牌
              </p>
            ) : (
              <label className="block space-y-1">
                <span className="text-[14px] text-black/60">客人的手牌（菜记在这张手牌上，离店一起结）</span>
                <input
                  className="h-12 w-full rounded-lg border border-black/20 px-3 text-[18px]"
                  inputMode="numeric"
                  autoComplete="off"
                  maxLength={16}
                  value={tagText}
                  onChange={(e) => {
                    setTagText(e.target.value);
                    setTagChoices(null);
                    setError(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void submitOpen();
                  }}
                  placeholder="手牌号，只输数字也行"
                  aria-label="手牌号"
                  data-testid="emenu-desk-open-tag"
                />
              </label>
            )}
            {tagChoices && (
              <div className="flex flex-wrap gap-2">
                {tagChoices.map((c) => (
                  <button
                    key={c}
                    type="button"
                    disabled={busy}
                    className="tap relative min-h-11 rounded-lg border border-black/15 bg-card px-4 text-[16px]"
                    onClick={() => {
                      setTagText(c);
                      void submitOpen(c);
                    }}
                    data-testid={`emenu-desk-open-tag-${c}`}
                  >
                    {c}
                  </button>
                ))}
              </div>
            )}
            {error && (
              <p className="text-[14px] text-clay" role="alert" data-testid="emenu-desk-open-error">
                {error}
              </p>
            )}
            <p className="text-[13px] text-black/60">开好台把平板交给客人：客人看到的是氛围大图，点一下就进菜单。</p>
          </div>
        )}
      </Dialog>
      <Dialog
        open={!!toClear}
        onClose={() => setToClear(null)}
        title={toClear ? `清台：桌 ${toClear.table.name}` : ''}
        width="max-w-sm"
        footer={<HoldClearButton disabled={busy} onDone={() => void clearOne()} onTap={() => setHoldHint(true)} />}
      >
        <p className="text-[15px]">
          {toClear?.table.state === 'dirty'
            ? '客人已经结账离店。'
            : toClear?.table.tablet
              ? '客人还在店：清了以后这张桌空出来，客人的手牌照旧在、已点的菜照旧记在手牌上。'
              : '自助桌：客人吃完了就清，清了以后这张桌空出来、能给下一拨开。还有没上的菜清不了，要先上菜，或到收银桌台页退掉再清。'}
        </p>
        <p className={cn('mt-2 text-[14px]', holdHint ? 'text-clay' : 'text-black/60')} role={holdHint ? 'alert' : undefined} data-testid="emenu-desk-clear-hint">
          {holdHint ? '要按住「清台」约 1.5 秒才清（免得误触）' : '按住下面的「清台」约 1.5 秒，松手就不清'}
        </p>
        {toClear && error && (
          <p className="mt-2 text-[14px] text-clay" role="alert">
            {error}
          </p>
        )}
      </Dialog>
      <Dialog open={!!choosing} onClose={() => setChoosing(null)} title={choosing ? `桌 ${choosing.table.name}：给哪张手牌接着点？` : ''} width="max-w-sm">
        <div className="space-y-3">
          {choosing?.info.tags.map((tag) => (
            <button
              key={tag.visitId}
              type="button"
              className="tap relative min-h-12 w-full rounded-lg border border-black/15 text-[17px]"
              onClick={() => {
                setChoosing(null);
                void onPick(choosing.table, { info: choosing.info, tag });
              }}
              data-testid={`emenu-desk-tag-${tag.code}`}
            >
              {tag.code}
            </button>
          ))}
        </div>
      </Dialog>
    </div>
  );
}

/**
 * 清台确认的键（店主 2026-12-16 MU42「清台怕误触」）：按住约 1.5 秒才清，键上一条进度跟着走，松手、移开就取消；
 * 点一下只提示按住。与电子菜单退出界面的员工键同一套（useHoldPress）
 */
function HoldClearButton({ disabled, onDone, onTap }: { disabled: boolean; onDone: () => void; onTap: () => void }) {
  const { progress, bind } = useHoldPress({ disabled, onDone, onTap });
  const active = progress > 0;
  return (
    <button
      type="button"
      disabled={disabled}
      {...bind}
      className="tap relative min-h-12 w-full touch-none overflow-hidden rounded-lg bg-clay text-[16px] text-white select-none disabled:opacity-50"
      data-testid="emenu-desk-clear-ok"
      data-holding={active ? '' : undefined}
    >
      {/* 进度：每帧都改宽度，不带过渡（带着时浏览器里进度条一直停在 0，e2e/emenu-desk.spec.ts 量着） */}
      <span aria-hidden style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: `${progress * 100}%`, background: 'rgba(0, 0, 0, 0.28)', transition: 'none' }} />
      <span className="relative">{active ? `继续按住… ${Math.max(0.1, ((1 - progress) * LEAVE_HOLD_MS) / 1000).toFixed(1)} 秒` : '按住清台'}</span>
    </button>
  );
}
