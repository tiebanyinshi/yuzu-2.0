import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { ArrowRight, CircleAlert } from 'lucide-react';
import type { Permission } from '@shared/permissions';
import { Money } from '../../components/Money';
import { useToast } from '../../components/Toast';
import { useCan, useSession } from '../../lib/session';
import { cn, formatDateTime } from '../../lib/utils';
import { keptCartFor } from '../frontline/orderDeskCart';
import { tagsAnd } from './pendingName';
import { clearUnplaced, dropUnplaced, ORDER_PAGE, useUnplaced, type Unplaced } from './unplaced';

/** 会往账单上加东西的岗位才看得到（同一台设备换了别的岗位登录不列） */
const WHO: readonly Permission[] = ['frontdesk.operate', 'dining.order', 'room.session', 'room.dispatch', 'technician.dispatch'];
/** 列几笔；手持机上地方小，只列最近的一笔 */
const SHOWN = 2;

/**
 * 页面顶部「没加上的单」（防并发第二期 BK16，unplaced.ts）：被拒绝的加项目、点单、加钟一直列着，写明为什么没加上；
 * 同样的东西加上了自己消失，客人不要了点「不用加了」。前台规则里关掉的不列
 */
export function UnplacedBanner() {
  const all = useUnplaced();
  const { staff, store, unplacedReminder: on } = useSession();
  const list = all.filter((u) => u.storeId === store.id);
  const can = useCan();
  const navigate = useNavigate();
  const toast = useToast();
  useEffect(() => {
    if (!on) clearUnplaced(store.id);
  }, [on, store.id, all]);
  if (!on || !list.length || !WHO.some((p) => can(p))) return null;

  // 点单页还记着那一单的菜篮：不带手牌直接回去，菜篮照原样放回来
  const open = (u: Unplaced) => navigate(u.orderPage && keptCartFor(staff.id, u.target) ? ORDER_PAGE : u.href);
  const giveUp = (u: Unplaced) => {
    dropUnplaced([u.key]);
    toast({ tone: 'info', title: '不再提醒这一笔', body: `${tagsAnd(u.tagCodes, u.detail ?? u.summary)}，没有加，也没有记账` });
  };
  // 最近的在前
  const rows = [...list].reverse();
  return (
    <div role="status" data-testid="unplaced-banner" className="shrink-0 border-b border-clay/30 bg-clay-soft px-5 py-2 md:px-7">
      <ul className="space-y-1.5">
        {rows.slice(0, SHOWN).map((u, i) => (
          <li key={u.key} className={cn('flex flex-wrap items-center gap-x-3 gap-y-1.5 text-[13px]', i > 0 && 'max-md:hidden')} data-testid="unplaced-row">
            <span className="flex shrink-0 items-center gap-2 text-[13.5px] font-bold text-clay">
              <CircleAlert className="size-4" aria-hidden />
              没加上
            </span>
            <span className="min-w-0 flex-1 basis-60">
              <span className="num font-bold">{u.tagCodes.join('、')}</span> {u.detail ?? u.summary}
              {u.amount !== null && (
                <>
                  {' '}
                  <Money cents={u.amount} className="font-bold" />
                </>
              )}
              <span className="text-ink-2"> · {u.message}</span>
              <span className="text-[12px] text-ink-3">
                {' '}
                · {formatDateTime(u.at)} {u.staffName}
              </span>
            </span>
            <span className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={() => open(u)}
                className="tap relative flex h-8 items-center gap-1 rounded-full bg-pine px-3 text-[12.5px] font-bold text-paper hover:bg-pine-hover"
                data-testid="unplaced-open"
              >
                去处理 <ArrowRight className="size-3.5" aria-hidden />
              </button>
              <button
                type="button"
                onClick={() => giveUp(u)}
                className="tap relative h-8 rounded-full border border-line-strong bg-card px-3 text-[12.5px] font-semibold text-ink-2 hover:text-ink"
                data-testid="unplaced-drop"
              >
                不用加了
              </button>
            </span>
          </li>
        ))}
      </ul>
      {rows.length > SHOWN && <p className="mt-1 text-[12.5px] text-ink-2 max-md:hidden">还有 {rows.length - SHOWN} 笔没加上，处理完上面的接着列</p>}
      {rows.length > 1 && <p className="mt-1 text-[12.5px] text-ink-2 md:hidden">还有 {rows.length - 1} 笔没加上，处理完上面的接着列</p>}
    </div>
  );
}
