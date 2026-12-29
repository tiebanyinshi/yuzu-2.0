/**
 * 第二份文档需求 3（店主 2026-12-09）：「休闲娱乐」板块的两页——「房间」（轰趴房、电竞房这些归休闲娱乐的房间，按房态看、开单、退房，
 * /crm/leisure/rooms）与「台位」（网吧、桌球按台位刷手牌计时，/crm/leisure）。两页的页头都放这一组，点了换页；两页都进得去才显示
 * （台位页开台、结束要「客房入住、退房」，收拾、报修台位要「客房打扫、维修」，两样有一样就进得去）。
 */
import { Link } from 'react-router';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { canSeeRooms } from '../../components/storeNav';
import { FRONTLINE_PATHS, LEISURE_ROOMS_PATH } from './frontlinePaths';

export function LeisureSwitch({ at }: { at: 'rooms' | 'tables' }) {
  const session = useSession();
  const can = useCan();
  // 店主 2026-12-15：只能打扫的岗位（客房打扫、维修）也要到台位页收拾、报修台位
  if (!canSeeRooms(session) || !(can('room.operate') || can('room.housekeep'))) return null;
  const pages = [
    { key: 'rooms', label: '房间', to: LEISURE_ROOMS_PATH },
    { key: 'tables', label: '台位', to: FRONTLINE_PATHS.leisure },
  ] as const;
  return (
    <nav aria-label="休闲娱乐" className="flex rounded-full border border-line bg-paper p-0.5" data-testid="leisure-switch">
      {pages.map((x) => (
        <Link
          key={x.key}
          to={x.to}
          aria-current={at === x.key ? 'page' : undefined}
          className={cn('tap relative flex h-8 items-center rounded-full px-3.5 text-[13px] font-semibold', at === x.key ? 'bg-ink text-paper' : 'text-ink-2 hover:text-ink')}
          data-testid={`leisure-switch-${x.key}`}
        >
          {x.label}
        </Link>
      ))}
    </nav>
  );
}
