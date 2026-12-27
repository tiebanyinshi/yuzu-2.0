// 电子菜单这个领域对别的领域公开的部分（docs/CONVENTIONS.md 第 3 节：别的领域只引用 <领域>/index.ts）。
// 电子菜单第 E2 批：平板现在用哪一份菜单（Studio 的画布按它看，docs/EMENU_MENUS.md 第 10 节）
export { loadMenus, previewMenuId, storeMealPeriods, tabletMenuId } from './tablet-menu';

export { sniffImage } from './core';
