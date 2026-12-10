// 菜品管理的旧单独入口（8.1.15，docs/DISHES_V8115.md 第 7 节，CP7）。
// 菜单配置第 1 批（店主 2026-12-10 MC23，docs/MENU_CONFIG.md）起菜品管理在「后台 → 餐饮 → 菜品管理」，只有菜品权限的也进得去：
// 旧地址 /crm/dishes（与 /dishes）跳过去，查询参数照带。

import { Navigate, useLocation } from 'react-router';

export function DishesPage() {
  const { search, hash } = useLocation();
  return <Navigate to={`/admin/dining/dishes${search}${hash}`} replace />;
}
