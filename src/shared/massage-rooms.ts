// 价目板块给默认值，逐项填写的房型随该版价目表生效。按空间的业态匹配，不用房号或项目名猜。
import { TECHNICIAN_BUSINESS_TYPES, isTechnicianBusinessType } from './spaces';
import { isLobbyBusinessType, isPartyHostType } from './room-center';

/** 大堂项目标记：支持房型包含「大堂」时正常情况支持所有非客房房间（康美技师房、休息大厅及已开轰趴房）。 */
export const LOBBY_ROOM_TYPE = '大堂';
const BATH_SECTIONS = new Set(['助浴', '护理']);

export const isBathMassageSection = (section: string) => BATH_SECTIONS.has(section);
export const isLobbyMassageScope = (section: string, types?: readonly string[] | null) => section === '大堂按摩' || !!types?.includes(LOBBY_ROOM_TYPE);

const defaults = new Map<string, readonly string[]>([
  ['康疗', ['按摩', '踩背']],
  ['康养', ['SPA', '按摩', '头疗']],
  ['康美', ['SPA', '按摩', '头疗']],
  ['中医', ['按摩', '踩背', '中医']],
  ['SPA', ['SPA']],
  ['面护', ['SPA']],
  ['头疗房', ['头疗']],
  ['头疗', ['头疗']],
  ['足疗', ['足浴']],
  ['采耳', ['足浴']],
  ['加项', TECHNICIAN_BUSINESS_TYPES],
  ['小项', TECHNICIAN_BUSINESS_TYPES],
  ['助浴', []],
  ['护理', []],
]);
export const massageTypeLabel = (type: string) => (type === LOBBY_ROOM_TYPE ? LOBBY_ROOM_TYPE : type + '房');
export function massageScopeLabel(section: string, types?: readonly string[] | null) {
  if (isBathMassageSection(section)) return '仅浴区';
  if (isLobbyMassageScope(section, types)) return '所有房间（大堂项目通用，不含客房）';
  const range = types ?? defaults.get(section);
  return range?.length ? range.map(massageTypeLabel).join('、') : '仅浴区';
}
const isValidScopeToken = (t: string) => t === LOBBY_ROOM_TYPE || isTechnicianBusinessType(t);
export function scopeProblem(section: string, types: readonly string[] | null | undefined) {
  if (!types) return null;
  if (isBathMassageSection(section)) return '助浴和护理在浴区做，不能指定技师房';
  if (!types.length || types.some((t) => !isValidScopeToken(t))) return '请填写有效的支持房型（不含客房）';
  return null;
}

type MassageItem = { category: string; catalogCategory?: { code: string; name: string } | null; massageRoomTypes?: readonly string[] | null; technicianRequired: boolean };
export function massageSection(item: MassageItem) {
  if (!item.technicianRequired) return null;
  if (item.catalogCategory?.code.startsWith('massage.')) return item.catalogCategory.name;
  const c = item.category.trim();
  if (/^spa$/i.test(c)) return 'SPA';
  if (c === '大堂按摩' || c === '大堂局部') return '大堂按摩';
  if (item.massageRoomTypes?.length) return c || '康养';
  return null;
}

/** null 沿用非价目项目规则。大堂项目支持全部康美技师房、休息大厅及已开轰趴房（客房除外）。 */
export function massageFits(item: MassageItem, businessType: string) {
  const section = massageSection(item);
  if (!section) return null;
  if (isBathMassageSection(section)) return false;
  if (isLobbyMassageScope(section, item.massageRoomTypes)) {
    return isTechnicianBusinessType(businessType) || isLobbyBusinessType(businessType) || isPartyHostType(businessType);
  }
  if (scopeProblem(section, item.massageRoomTypes)) return false;
  return (item.massageRoomTypes ?? defaults.get(section) ?? []).includes(businessType);
}
