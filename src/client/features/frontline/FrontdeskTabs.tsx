/**
 * 发卡台的页签（8.3.36 I10，docs/CASHIER_V8326.md 第 25 节）：发牌（/crm/frontdesk）与柜况（/crm/frontdesk?tab=tags，原来独立的柜况页）；
 * 8.3.38（I09，第 29 节）加「团队」（/crm/frontdesk?tab=groups，团队接待按预订分批发牌）。
 * 看不到发卡台的（只收银的）只有柜况，不画页签：他们由主导航的「柜况」进来。
 */
import { Link } from 'react-router';
import { deskEntries } from '@shared/frontdesk';
import { useCan, useSession } from '../../lib/session';
import { cn } from '../../lib/utils';
import { FRONTLINE_PATHS, GROUP_TAB_PATH, LOCKER_TAB_PATH, MASTER_TAB_PATH } from './frontlinePaths';

export function FrontdeskTabs({ current }: { current: 'issue' | 'tags' | 'groups' | 'master' }) {
  const session = useSession();
  const can = useCan();
  if (!deskEntries(session.permissions).issue) return null;
  const items = [
    { key: 'issue', label: '发牌', to: FRONTLINE_PATHS.frontdesk },
    { key: 'groups', label: '团队', to: GROUP_TAB_PATH },
    ...(can('frontdesk.lockers') ? [{ key: 'tags', label: '柜况', to: LOCKER_TAB_PATH }] : []),
    { key: 'master', label: '万能卡', to: MASTER_TAB_PATH },
  ] as const;
  return (
    <nav role="tablist" aria-label="发卡台页签" className="flex items-center gap-0.5 rounded-full bg-paper-3 p-0.5" data-testid="frontdesk-tabs">
      {items.map((x) => (
        <Link
          key={x.key}
          to={x.to}
          role="tab"
          aria-selected={x.key === current}
          className={cn('tap relative flex h-8 items-center rounded-full px-3.5 text-[13px] font-bold', x.key === current ? 'bg-card text-ink shadow-sm' : 'text-ink-3 hover:text-ink')}
          data-testid={`frontdesk-tab-${x.key}`}
        >
          {x.label}
        </Link>
      ))}
    </nav>
  );
}
