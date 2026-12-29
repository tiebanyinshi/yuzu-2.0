// 用料与扣料（店主 2026-12-13「用料与扣料这个帮我拎出来放在成本卡上面」，docs/ERP_SUPPLY_1209.md 第 26 节）：
// 从「信息管理」的页签拎出来，做成 ERP 左侧导航里单独的一项，排在「成本卡」上面。
// 页面内容就是原来那一页（UsageTab），接口、权限、数据都没变；旧地址 /erp/info/usage、/inventory/usage 跳过来。

import { Navigate } from 'react-router';
import { useCan } from '../../lib/session';
import { PageHeader } from '../../components/AppShell';
import { UsageTab } from './UsageTab';

export function UsagePage() {
  const can = useCan();
  if (!can('inventory.read')) return <Navigate to="/erp" replace />;
  return (
    <>
      <PageHeader dateMode="calendar" title="用料与扣料" />
      <UsageTab />
    </>
  );
}
