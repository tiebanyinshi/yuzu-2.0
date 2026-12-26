// 「去菜品管理改」（菜品 SKU 表第 3 批，店主 2026-12-14 SM25、SM26「其他地方要改的话可以跳转到这个页面」，docs/DISH_SKU_MATRIX.md 第 3.1 节）：
// 菜品管理以外的页面显示菜的编码、菜名、分类、出餐时间与位置、档口、售价，都只看不改，旁边放这个。
//   · 指着一道菜的给 dish（打开菜品管理并弹出这道菜的编辑框）；指着一个档口、一个出餐位置的给 station、zone（列表按它筛好，
//     与「N 道菜」同一个数）；别的一整块给 q（搜菜名、分类名）；
//   · 菜品管理顶上显示「← 回到 ‹from›」，点了回到原来的页面；离开就丢了没保存内容的页面（版面草稿、吧台的菜篮）给 newTab，开新标签页；
//   · 没有菜品管理权限的只看到「在菜品管理改」这几个字，不能点；链接上写的是道数、句子里的几个字的，给 plain 照原字显示。
// 各页面都用这一个，不另写；只加跳转，不加改菜的接口。

import { ArrowUpRight } from 'lucide-react';
import { Link, useLocation } from 'react-router';
import { DISH_PERMISSIONS, type DishPlace } from '@shared/dishes';
import type { Permission } from '@shared/permissions';
import { useCan } from '../lib/session';
import { cn } from '../lib/utils';

export const DISH_MANAGE_PATH = '/admin/dining/dishes';

/** 跳过去看什么：一道菜，或者按档口 / 出餐位置 / 搜索词筛好的列表 */
interface DishManageTarget {
  dish?: number;
  q?: string;
  station?: number;
  /** 出餐位置（分区编号）；'rooms' 是「其他包房」那一列 */
  zone?: number | 'rooms';
}

/** 菜品管理的地址：from 是回去时按钮上写的页面名，back 是回去的地址（不给就没有「回到…」） */
export function dishManageHref(o: DishManageTarget & { from: string; back?: string }): string {
  const p = new URLSearchParams();
  if (o.dish !== undefined) p.set('dish', String(o.dish));
  if (o.q) p.set('q', o.q);
  if (o.station !== undefined) p.set('station', String(o.station));
  if (o.zone !== undefined) p.set('zone', String(o.zone));
  if (o.back) {
    p.set('from', o.from);
    p.set('back', o.back);
  }
  return `${DISH_MANAGE_PATH}?${p.toString()}`;
}

/** 菜品管理读回来的跳转参数（不是从别处跳来的为 null；back 只认本系统里的地址） */
export function readDishManageParams(search: string): DishPlace & { dish: number | null; q: string; back: { from: string; to: string } | null } {
  const p = new URLSearchParams(search);
  const idOf = (key: string) => {
    const id = Number(p.get(key));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  const to = p.get('back') ?? '';
  const from = (p.get('from') ?? '').slice(0, 20);
  return {
    dish: idOf('dish'),
    q: (p.get('q') ?? '').slice(0, 40),
    station: idOf('station'),
    zone: p.get('zone') === 'rooms' ? 'rooms' : idOf('zone'),
    // 只认本系统的路径：以一个「/」开头，不带反斜杠与空白（浏览器把「/\」当成「//」，会跳到别的网站）
    back: from && /^\/(?![/\\])/.test(to) && !/[\\\s]/.test(to) ? { from, to } : null,
  };
}

/** 进得了菜品管理的：维护菜品、改价、维护电子菜单、导入菜品表有一项就行（后台「餐饮」的页签、服务端看菜品表同一条） */
export const canOpenDishManage = (can: (p: Permission) => boolean): boolean => DISH_PERMISSIONS.some((p) => can(p)) || can('emenu.manage') || can('dish.import');

export function useDishManageAllowed(): boolean {
  return canOpenDishManage(useCan());
}

export function DishManageLink({
  from,
  label = '去菜品管理改',
  plain = '在菜品管理改',
  newTab,
  className,
  ...target
}: DishManageTarget & {
  from: string;
  label?: string;
  /** 没有权限时显示的字 */
  plain?: string;
  newTab?: boolean;
  className?: string;
}) {
  const here = useLocation();
  if (!useDishManageAllowed()) return <span className={cn('text-[12.5px] text-ink-3', className)}>{plain}</span>;
  return (
    <Link
      to={dishManageHref({ from, back: newTab ? undefined : `${here.pathname}${here.search}`, ...target })}
      {...(newTab ? { target: '_blank', rel: 'noreferrer' } : {})}
      className={cn('tap relative inline-flex items-center gap-0.5 text-[12.5px] font-semibold text-pine hover:underline', className)}
      data-testid="dish-manage-link"
    >
      {label}
      <ArrowUpRight className="size-3.5" aria-hidden />
    </Link>
  );
}
