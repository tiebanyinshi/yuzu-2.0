// 「去菜品管理改」的跳转参数（菜品 SKU 表第 3 批，docs/DISH_SKU_MATRIX.md 第 3.1 节，components/DishManageLink）：
// 拼出来的地址读得回来；「回到…」只认本系统里的路径（「//」「/\」开头的会被浏览器当成别的网站，不认）；
// 按档口、出餐位置筛的和「N 道菜」同一个口径；没有权限的看不到链接、开新标签页的不带「回到」；
// 点单被拒（不在这个出餐位置、不在出餐时间）的提示按编号直达那道菜（features/dining/DishBlockedNotice）。
// 页面部件直接渲染成 HTML 看，不开浏览器、不要数据库。
import { createElement as h, type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router';
import { expect } from 'vitest';
import { test } from './steps';
import { DishManageLink, dishManageHref, readDishManageParams } from '../src/client/components/DishManageLink';
import { DishBlockedNotice, OffSaleHint } from '../src/client/features/dining/DishBlockedNotice';
import { SessionProvider } from '../src/client/lib/session';
import { inDishPlace, type DishPlace } from '../src/shared/dishes';
import type { Permission } from '../src/shared/permissions';
import type { SessionInfo } from '../src/shared/types';

const search = (href: string) => href.slice(href.indexOf('?'));
/** 照这几项权限渲染一块页面（页面地址 at） */
const render = (el: ReactElement, permissions: Permission[], at = '/crm/x?tab=1') => {
  const value = { staff: { id: 1 }, store: { id: 1 }, permissions } as unknown as SessionInfo;
  return renderToStaticMarkup(h(MemoryRouter, { initialEntries: [at] }, h(SessionProvider, { value, children: el })));
};

test('去菜品管理改：跳转参数', async ({ step }) => {
  await step('拼出来的地址读得回来（菜、搜索、从哪来、回哪去）', () => {
    const href = dishManageHref({ from: '餐饮设置', back: '/admin/dining/settings?tab=rules', dish: 12, q: '热菜档' });
    expect(href.startsWith('/admin/dining/dishes?')).toBe(true);
    expect(readDishManageParams(search(href))).toEqual({ dish: 12, q: '热菜档', station: null, zone: null, back: { from: '餐饮设置', to: '/admin/dining/settings?tab=rules' } });
  });
  await step('不是从别处跳来的：没有「回到」；菜的编号不对的不认', () => {
    expect(readDishManageParams('')).toEqual({ dish: null, q: '', station: null, zone: null, back: null });
    expect(readDishManageParams('?dish=abc&from=x').dish).toBeNull();
    expect(readDishManageParams('?dish=-3').dish).toBeNull();
  });
  await step('回去的地址只认本系统的路径', () => {
    const back = (to: string) => readDishManageParams(`?${new URLSearchParams({ from: '餐饮设置', back: to })}`).back;
    expect(back('/admin/dining/settings')).toEqual({ from: '餐饮设置', to: '/admin/dining/settings' });
    for (const bad of ['//evil.example', '/\\evil.example', 'https://evil.example', 'javascript:alert(1)', '/a b', 'admin/dining']) expect(back(bad), bad).toBeNull();
  });
  await step('按档口、按出餐位置（一个分区，或「其他包房」那一列）跳的读得回来；编号不对的不认', () => {
    const back = { from: '餐饮设置', back: '/admin/dining/settings' };
    expect(readDishManageParams(search(dishManageHref({ ...back, station: 7 })))).toMatchObject({ station: 7, zone: null, dish: null, q: '' });
    expect(readDishManageParams(search(dishManageHref({ ...back, zone: 3 })))).toMatchObject({ station: null, zone: 3 });
    expect(readDishManageParams(search(dishManageHref({ ...back, zone: 'rooms' })))).toMatchObject({ station: null, zone: 'rooms' });
    for (const bad of ['-1', 'abc', '0', '1.5']) expect(readDishManageParams(`?station=${bad}&zone=${bad}`), bad).toMatchObject({ station: null, zone: null });
  });
  await step('没给回去的地址（开新标签页）：不带 from、back', () => {
    const href = dishManageHref({ from: '吧台', dish: 5 });
    expect(href).toBe('/admin/dining/dishes?dish=5');
    expect(readDishManageParams(search(href)).back).toBeNull();
  });
});

test('去菜品管理改：谁能点、点了去哪', async ({ step }) => {
  await step('没有菜品管理权限的只看到文字，不能点；道数、句子里的写原来的字', () => {
    const text = render(h(DishManageLink, { from: '餐饮设置', dish: 5 }), ['settings.manage']);
    expect(text).toContain('在菜品管理改');
    expect(text).not.toContain('<a');
    const plain = render(h(DishManageLink, { from: '餐饮设置', station: 5, label: '3 道菜', plain: '3 道菜' }), ['settings.manage']);
    expect(plain).toContain('3 道菜');
    expect(plain).not.toContain('在菜品管理改');
    expect(plain).not.toContain('<a');
  });
  await step('菜品管理的几项权限有一项就能点：维护菜品、改价、维护电子菜单，只有「导入菜品表」的也能', () => {
    for (const p of ['dish.water', 'dish.price', 'emenu.manage', 'dish.import'] as const) {
      const html = render(h(DishManageLink, { from: '餐饮设置', dish: 5 }), [p]);
      expect(html, p).toContain('data-testid="dish-manage-link"');
      expect(html, p).toContain('dish=5');
      expect(html, p).toContain(encodeURIComponent('/crm/x?tab=1'));
    }
  });
  await step('会丢没保存内容的页面开新标签页：不带「回到」', () => {
    const html = render(h(DishManageLink, { from: '吧台', dish: 5, newTab: true }), ['dish.water']);
    expect(html).toContain('target="_blank"');
    expect(html).toContain('href="/admin/dining/dishes?dish=5"');
    expect(html).not.toContain('back=');
  });
});

test('按档口、出餐位置筛菜（与餐饮设置里的「N 道菜」同一个口径）', async ({ step }) => {
  const at = (p: Partial<DishPlace>): DishPlace => ({ station: null, zone: null, ...p });
  const dish = { stationId: 7, sheet: { meals: [], zones: [3, 4], rooms: true } };
  await step('档口只看主档口；位置看菜品表那几列；「其他包房」看最后一列；两样都给要都对上', () => {
    expect(inDishPlace(dish, at({}))).toBe(true);
    expect(inDishPlace(dish, at({ station: 7 }))).toBe(true);
    expect(inDishPlace(dish, at({ station: 8 }))).toBe(false);
    expect(inDishPlace(dish, at({ zone: 3 }))).toBe(true);
    expect(inDishPlace(dish, at({ zone: 5 }))).toBe(false);
    expect(inDishPlace(dish, at({ zone: 'rooms' }))).toBe(true);
    expect(inDishPlace({ ...dish, sheet: { ...dish.sheet, rooms: false } }, at({ zone: 'rooms' }))).toBe(false);
    expect(inDishPlace(dish, at({ station: 8, zone: 3 }))).toBe(false);
  });
  await step('菜品表里没带这几列的（已删除的菜）：按位置筛时不算', () => {
    expect(inDishPlace({ stationId: 7 }, at({ station: 7 }))).toBe(true);
    expect(inDishPlace({ stationId: 7 }, at({ zone: 3 }))).toBe(false);
    expect(inDishPlace({ stationId: 7 }, at({ zone: 'rooms' }))).toBe(false);
  });
});

test('点单点不了时的提示（DishBlockedNotice）：出餐位置、出餐时间不对的带「去菜品管理改」', async ({ step }) => {
  const refused = (code: string, details?: Record<string, unknown>) => ({ phase: 'error' as const, message: `没成：${code}`, code, details });
  const notice = (state: Parameters<typeof DishBlockedNotice>[0]['state'], can: Permission[] = ['dish.water'], newTab?: boolean) => render(h(DishBlockedNotice, { state, from: '点单', newTab }), can);
  const links = (html: string) => html.split('data-testid="dish-manage-link"').length - 1;
  await step('一道的：原因照旧，直接到这道菜', () => {
    const html = notice(refused('DISH_NOT_ON_SALE', { itemId: 12, saleWindows: [] }));
    expect(html).toContain('没成：DISH_NOT_ON_SALE');
    expect(html).toContain('role="alert"');
    expect(html).toContain('dish=12');
    expect(html).toContain('去菜品管理改');
    expect(links(html)).toBe(1);
    // 房态点单「其他包房」没勾的同一种写法
    expect(notice(refused('ROOM_ORDER_CATEGORY', { items: ['西瓜汁'], itemIds: [7] }))).toContain('dish=7');
  });
  await step('一次几道的：一道一个、写菜名；最多列三道', () => {
    const two = notice(refused('DISH_NOT_IN_ZONE', { items: ['杨枝甘露', '柠檬水'], itemIds: [3, 4], zone: '2 楼' }));
    expect(two).toContain('去菜品管理改「杨枝甘露」');
    expect(two).toContain('去菜品管理改「柠檬水」');
    expect(links(two)).toBe(2);
    expect(links(notice(refused('DISH_NOT_IN_ZONE', { items: ['甲', '乙', '丙', '丁'], itemIds: [1, 2, 3, 4] })))).toBe(3);
  });
  await step('没有权限的：原因照旧，几道也只写一次「在菜品管理改」，不能点', () => {
    const html = notice(refused('DISH_NOT_IN_ZONE', { items: ['杨枝甘露', '柠檬水'], itemIds: [3, 4] }), ['dining.order']);
    expect(html).toContain('没成：DISH_NOT_IN_ZONE');
    expect(html.split('在菜品管理改').length - 1).toBe(1);
    expect(html).not.toContain('<a');
  });
  await step('沽清（在沽清页改）、别的原因、升级前的服务端没带编号的：只写原因', () => {
    for (const s of [refused('DISH_SOLD_OUT', { itemId: 12 }), refused('PRICE_CHANGED'), refused('DISH_NOT_IN_ZONE', { items: ['杨枝甘露'], zone: '2 楼' })]) {
      const html = notice(s);
      expect(html, s.code).toContain(s.message);
      expect(links(html), s.code).toBe(0);
    }
  });
  await step('没有拒绝：什么都不画', () => {
    expect(notice({ phase: 'idle' })).toBe('');
    expect(notice({ phase: 'uncertain', message: '没收到结果' })).toBe('');
  });
  await step('吧台的菜篮只在内存里：开新标签页，不带「回到」', () => {
    const html = notice(refused('DISH_NOT_ON_SALE', { itemId: 12 }), ['dish.water'], true);
    expect(html).toContain('target="_blank"');
    expect(html).not.toContain('back=');
  });
  await step('搜到的菜不在出餐时间（OffSaleHint）：写几点到几点供应、能去改；在卖的、沽清的不写', () => {
    const dish = { id: 12, name: '早茶', offSale: true, saleWindows: [{ start: 420, end: 600 }] };
    const html = render(h(OffSaleHint, { dish, from: '点单' }), ['dish.water']);
    expect(html).toContain('data-testid="dish-off-sale-hint"');
    expect(html).toContain('「早茶」现在不在出餐时间（07:00–10:00 供应）');
    expect(html).toContain('dish=12');
    expect(render(h(OffSaleHint, { dish: { id: 12, name: '早茶' }, from: '点单' }), ['dish.water'])).toBe('');
    expect(render(h(OffSaleHint, { dish: null, from: '点单' }), ['dish.water'])).toBe('');
  });
});
