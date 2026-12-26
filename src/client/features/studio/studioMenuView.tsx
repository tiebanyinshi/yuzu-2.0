// 工作台画布上按哪一份菜单看（只是预览，不改平板）。从 StudioPage 拆出来。
//   电子菜单第 E4 批（MU34）：「时段」下拉去掉——分类不再有自己的供应时段，画布上总是这份菜单的全部分类。
//   菜单（电子菜单第 E2 批，docs/EMENU_MENUS.md 第 10 节，MU34）：null 为平板现在用的那一份。

import { useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import type { EmenuMenu } from '@shared/emenu';
import type { StudioMenuList } from '@shared/studio';
import { api } from '../../lib/api';
import { Options, Select } from '../../components/ui';

export function useStudioMenuView(isEmenu: boolean) {
  const [menuView, setMenuView] = useState<number | null>(null);
  const menusQ = useQuery({
    queryKey: ['studio', 'menus'],
    queryFn: () => api.get<StudioMenuList>('/api/studio/emenu/menus'),
    staleTime: 60_000,
    refetchOnWindowFocus: true,
    enabled: isEmenu,
  });
  const menuQ = useQuery({
    queryKey: ['studio', 'menu', menuView],
    queryFn: () => api.get<EmenuMenu>(menuView === null ? '/api/studio/emenu/menu' : `/api/studio/emenu/menu?menu=${menuView}`),
    staleTime: 60_000,
    // 后台改完切回这个窗口：再取一次（「重新同步」也行）
    refetchOnWindowFocus: true,
    enabled: isEmenu,
    placeholderData: keepPreviousData,
  });
  const shownMenu = menusQ.data?.menus.find((m) => m.id === (menuView ?? menusQ.data?.tabletMenuId)) ?? null;
  return { menuView, setMenuView, menuList: menusQ.data ?? null, menuQ, shownMenu };
}

/** 画布顶上的「菜单」下拉：这家店的菜单，停用的标出来；不选看平板现在用的 */
export function StudioMenuSelect({ list, value, onChange }: { list: StudioMenuList; value: number | null; onChange: (id: number | null) => void }) {
  const tablet = list.menus.find((m) => m.id === list.tabletMenuId);
  return (
    <Select
      fullWidth={false}
      className="ml-1 h-8 w-auto max-w-44 text-[12px]"
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value === '' ? null : Number(e.target.value))}
      title="画布上看哪一份菜单（只是预览，不改平板）"
      data-testid="studio-menu"
    >
      <option value="">菜单：平板现在用的{tablet ? `（${tablet.name}）` : ''}</option>
      <Options of={list.menus} label={(m) => `${m.name}${m.active ? '' : '（停用）'}`} />
    </Select>
  );
}
