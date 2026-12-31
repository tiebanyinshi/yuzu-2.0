import { useEffect, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router';
import { describeBusinessHours, isOpenAt, minuteOfDay } from '@shared/business-date';
import { describeDate } from '@shared/labels';
import { usePageEnter } from '../lib/motion';
import { useCan, useSession } from '../lib/session';
import { PortalBackRail } from './PortalBack';
import { storePageDenied } from './storeNav';
import { StoreRail } from './StoreRail';
import { PendingOpsBanner } from './PendingOpsBanner';
import { FrontdeskPendingBanner } from '../features/frontdesk/PendingBanner';
import { canSeePending } from '../features/frontdesk/pendingPage';
import { UnplacedBanner } from '../features/frontdesk/UnplacedBanner';
import { TerminalBridgeRunner } from '../features/devices/terminal';
import { screenAt } from '../features/frontline/frontlinePaths';
import { GlobalHotkeys } from '../lib/keymap';
import { Badge } from './ui';

export function AppShell({ children }: { children: ReactNode }) {
  const can = useCan();
  const session = useSession();
  // ERP（库存、采购、货款、待办）在单独的工作区，主导航里没有（v0.7.3）；待办的数字在 ERP 导航上。
  // 主导航按业务域分组（8.1.15），在 StoreRail 里
  const { pathname } = useLocation();
  // 动效（8.0.16）：换页面时内容区淡入。大屏的三块屏各占一个地址（8.3.55），在大屏里换屏不算换页面，不淡入
  const content = usePageEnter<HTMLDivElement>(screenAt(pathname) ? 'screens' : pathname);
  // 没有权限的门店页面（流水、日结、交班、前台……）回到首页：只用 ERP 的人回到 ERP，客户经理回到会员工作台。
  // 功能没开启（钟房、餐饮）不算没有权限，页面自己提示
  // 店主 2026-12-16：男宾部、女宾部不进房态，娱乐部不进康美养生、项目安排（按岗位所在的部门）
  if (storePageDenied(pathname, can, session.staff)) return <Navigate to="/crm" replace />;
  return (
    // 回测整改 P02（回测 2-1）：整屏不滚，左侧主导航固定、撑满一屏（菜单长了在导航里面滚）；右边内容区自己滚，
    // 页头（PageHeader）贴在内容区顶上。页面自己有滚动区的照旧在里面滚，不会出现两条滚动条
    <div className="flex h-dvh min-h-0 overflow-hidden bg-paper">
      {/* 设备（v0.7.21）：选了「这台终端」的设备常连本机的设备服务、替它上报（不在设备页也照常） */}
      <TerminalBridgeRunner />
      {/* 8.2.27：⌥数字跳页、⌥0 全部功能、⌥N 通知 */}
      <GlobalHotkeys />
      {/* 门户页改造（店主 2026-11-24）：换店、实例标识、版本号、头像、通知铃铛移到门户页顶栏；侧栏最下面是「返回门户」 */}
      <StoreRail footer={<PortalBackRail />} />
      <div ref={content} className="scroll-thin relative flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden overflow-y-auto" data-testid="app-content">
        <PendingOpsBanner />
        {canSeePending(can) && <FrontdeskPendingBanner />}
        {/* 防并发 BK16：没加上的单。大屏客人看得到，不列 */}
        {!screenAt(pathname) && <UnplacedBanner />}
        {children}
      </div>
    </div>
  );
}

/** 页面顶栏：标题 + 营业日（库存页为自然日）+ 演示数据标记 */
export function PageHeader({
  title,
  subtitle,
  actions,
  dateMode = 'business',
  dense,
}: {
  title: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  dateMode?: 'business' | 'calendar';
  /** 8.2.33 发卡台 / 收银台：页头压成一行（≤ 56px）——标题旁一行小字状态，右边图标工具与小号营业日徽章 */
  dense?: boolean;
}) {
  const session = useSession();
  const d = describeDate(dateMode === 'business' ? session.today : session.calendarToday);
  const hours = session.rules.businessHours;
  const now = useMinuteClock(!!hours);
  const closed = !!hours && !isOpenAt(minuteOfDay(new Date(now), session.timezone), hours);
  if (dense) {
    return (
      <header
        className="sticky top-0 z-20 flex min-h-14 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line bg-paper/90 px-4 py-1.5 backdrop-blur md:h-14 md:flex-nowrap md:px-5 md:py-0"
        data-testid="page-header"
        data-dense
      >
        <div className="flex min-w-0 flex-1 basis-40 items-baseline gap-3">
          <h1 className="shrink-0 text-[16px] font-bold tracking-tight whitespace-nowrap text-ink">{title}</h1>
          {subtitle && <div className="min-w-0 text-[13px] text-ink-3 md:truncate [&>*]:max-md:!whitespace-normal">{subtitle}</div>}
        </div>
        {actions}
        {session.hasSyntheticData && session.env !== 'production' && (
          <span className="hidden shrink-0 rounded-full bg-ember-soft px-2 py-0.5 text-[12px] font-bold whitespace-nowrap text-ember-deep xl:inline" title="合成演示数据">
            演示
          </span>
        )}
        <span
          className="flex shrink-0 items-center gap-1.5 rounded-full border border-line bg-card py-0.5 pr-2.5 pl-0.5 whitespace-nowrap"
          title={`营业时间 ${describeBusinessHours(hours)}；营业日每天 ${String(session.rules.businessDayStartHour).padStart(2, '0')}:00 切换`}
          data-testid="business-day"
        >
          <span className="rounded-full bg-pine px-2 py-0.5 text-[12px] font-bold text-paper">{dateMode === 'business' ? '营业日' : '今天'}</span>
          <span className="num text-[12.5px] font-bold text-ink">{d.md}</span>
          <span className="text-[12px] text-ink-3">{d.weekday}</span>
          {closed && (
            <span className="rounded-full bg-clay-soft px-1.5 text-[12px] font-bold text-clay" data-testid="outside-hours">
              非营业
            </span>
          )}
        </span>
      </header>
    );
  }
  return (
    <header className="sticky top-0 z-20 flex min-h-[64px] shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-line bg-paper/90 px-5 py-3 backdrop-blur md:px-7">
      {/* 标题至少留 10rem：窄屏（商米 V3）上右边的按钮放不下时换到下一行，不把标题挤成一个字（8.1.9） */}
      <div className="min-w-0 flex-1 basis-40">
        <h1 className="truncate text-[19px] font-bold tracking-tight text-ink">{title}</h1>
        {subtitle && <p className="truncate text-[12.5px] text-ink-3">{subtitle}</p>}
      </div>
      {actions}
      {session.hasSyntheticData && session.env !== 'production' && (
        <Badge tone="ember" className="hidden sm:inline-flex">
          合成演示数据
        </Badge>
      )}
      <div
        className="flex items-center gap-2 rounded-full border border-line bg-card py-1 pr-3.5 pl-1 shadow-card"
        title={`营业时间 ${describeBusinessHours(hours)}；营业日每天 ${String(session.rules.businessDayStartHour).padStart(2, '0')}:00 切换`}
      >
        <span className="rounded-full bg-pine px-2.5 py-1 text-[12px] font-bold text-paper">{dateMode === 'business' ? '营业日' : '今天'}</span>
        <span className="num text-[13.5px] font-bold text-ink">{d.md}</span>
        <span className="text-[12.5px] text-ink-3">{d.weekday}</span>
        {closed && (
          <span className="rounded-full bg-clay-soft px-2 py-0.5 text-[12px] font-bold text-clay" data-testid="outside-hours">
            非营业时间
          </span>
        )}
      </div>
    </header>
  );
}

/** 每分钟更新一次的当前时间（只在需要时启用） */
function useMinuteClock(enabled: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, [enabled]);
  return now;
}
