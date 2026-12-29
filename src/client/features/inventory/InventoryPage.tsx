import { NavLink, Navigate, useLocation, useParams } from 'react-router';
import { ArrowRightLeft, BarChart3, BellRing, Boxes, Calculator, FileStack, Gift, Hourglass, PackageCheck, PackageOpen, Truck, Undo2 } from 'lucide-react';
import { INFO_PATH, USAGE_PATH } from '@shared/erp';
import { useCan } from '../../lib/session';
import { cn } from '../../lib/utils';
import { PageHeader } from '../../components/AppShell';
import { KeeperInboundTab } from '../dept-inbound/DeptInboundPage';
import { KeeperReturnsTab } from '../dept-items/KeeperReturnsTab';
import { AgingTab } from './AgingTab';
import { AlertsTab } from './AlertsTab';
import { CostTab } from './CostTab';
import { DispatchTab } from './DispatchTab';
import { DocsTab } from './DocsTab';
import { GiftsTab } from './GiftsTab';
import { InTransitTab } from './InTransitTab';
import { useInvSettings, useWarehouses } from './queries';
import { TransfersTab } from './TransfersTab';
import { StockTab } from './StockTab';
import { SummaryTab } from './SummaryTab';

const TABS = [
  { key: 'stock', label: '库存', icon: Boxes },
  { key: 'docs', label: '单据', icon: FileStack },
  // 采购在途（2026-12-09《ERP 供应链模块优化》需求 7）：已确认、没到齐的采购单，给哪些部门买的
  { key: 'transit', label: '采购在途', icon: Truck },
  { key: 'summary', label: '收发汇总', icon: BarChart3 },
  // 物料发配记录（8.2.6，docs/MALL_V826.md）：部门申请的物料分批给、到货后补发
  { key: 'dispatch', label: '物料发配记录', icon: PackageOpen },
  // 久未出库与周转、快过期的批次（8.0.7）
  { key: 'aging', label: '久未出库与快过期', icon: Hourglass },
  // 赠品台账（8.0.1 采购组整改 09）：只记台账，不进库存
  // 库存预警记录（8.3.16 FR-09）
  { key: 'alerts', label: '预警', icon: BellRing },
  { key: 'gifts', label: '赠品台账', icon: Gift },
  // 部门退库（店主 2026-12-23，docs/DEPT_ITEMS.md 第 3 节）：库管收部门退回来的东西
  { key: 'returns', label: '部门退库', icon: Undo2 },
  // 部门入库（店主 2026-12-25，docs/DEPT_ASSETS.md 第 6.2 节）：直接送到部门的、部门自己买的，库管在这里签字
  { key: 'dept-inbound', label: '部门入库', icon: PackageCheck },
  // 门店间调拨（8.0.22）：有第二家店（门店主仓）时才有
  { key: 'transfers', label: '调拨', icon: ArrowRightLeft },
  // 成本（8.0.20，docs/ERP_V8020.md）。用料与扣料、档案 2026-12-09 挪到「信息管理」（《ERP 供应链模块优化》需求 4）
  { key: 'cost', label: '成本', icon: Calculator },
] as const;
// 挪走的页签：旧地址跳到信息管理（带着查询参数：入库页「新建物料」用 /inventory/master?name=…&returnTo=…）；用料与扣料 2026-12-13 起是单独一项
const MOVED: Record<string, string> = { master: INFO_PATH, usage: USAGE_PATH };
type TabKey = (typeof TABS)[number]['key'];

export function InventoryPage() {
  const can = useCan();
  const { tab = 'stock' } = useParams<{ tab?: TabKey }>();
  const { search } = useLocation();
  // 成本只给有「看成本」权限的人；别的页签要「查看库存」。有「看成本」没有「查看库存」的（店总默认如此）只有「成本」一个页签
  const read = can('inventory.read');
  const settings = useInvSettings(read);
  const warehouses = useWarehouses(read);
  const multiStore = (warehouses.data ?? []).some((w) => w.kind === 'store_main');
  const tabs = TABS.filter((t) => (t.key === 'cost' ? can('inventory.cost') : t.key === 'transfers' ? read && (multiStore || tab === 'transfers') : read));
  if (read && MOVED[tab]) return <Navigate to={`${MOVED[tab]}${search}`} replace />;
  if (tabs.length === 0) return <Navigate to="/erp" replace />;
  if (!tabs.some((t) => t.key === tab)) return <Navigate to={tabs[0]!.key === 'stock' ? '/inventory' : `/inventory/${tabs[0]!.key}`} replace />;
  return (
    <>
      <PageHeader dateMode="calendar" title="库存" subtitle={`${settings.data?.scopeName ?? '后勤总库'} · 数量按各自库存单位记录，每一笔变化都可追溯`} />
      <div className="flex shrink-0 gap-1 overflow-x-auto border-b border-line px-5 md:px-7">
        {tabs.map(({ key, label, icon: Icon }) => (
          <NavLink
            key={key}
            to={key === 'stock' ? '/inventory' : `/inventory/${key}`}
            className={cn('relative flex h-11 items-center gap-2 px-3.5 text-[14px] font-semibold whitespace-nowrap transition-colors', tab === key ? 'text-ink' : 'text-ink-3 hover:text-ink')}
          >
            <Icon className="size-4" />
            {label}
            {tab === key && <span className="absolute inset-x-2 bottom-0 h-[3px] rounded-t-full bg-pine" />}
          </NavLink>
        ))}
      </div>
      {tab === 'stock' && <StockTab />}
      {tab === 'docs' && <DocsTab />}
      {tab === 'transit' && <InTransitTab />}
      {tab === 'summary' && <SummaryTab />}
      {tab === 'dispatch' && <DispatchTab />}
      {tab === 'aging' && <AgingTab />}
      {tab === 'alerts' && <AlertsTab />}
      {tab === 'gifts' && <GiftsTab />}
      {tab === 'returns' && <KeeperReturnsTab />}
      {tab === 'dept-inbound' && <KeeperInboundTab />}
      {tab === 'transfers' && <TransfersTab />}
      {tab === 'cost' && <CostTab />}
    </>
  );
}
