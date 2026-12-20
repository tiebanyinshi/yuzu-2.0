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

/** 兼容旧表把具体房型填在「类型」与新表「支持房型」列（含 SPA 按摩 头疗房间、大堂/足浴房间、中医房间等）。一个词不认识就报错。 */
export function parseMassageTypes(section: string, text: string) {
  const words = text
    .normalize('NFKC')
    .trim()
    .replace(/s\s*p\s*a/gi, 'SPA')
    .replace(/\s+房间/g, '房间')
    .replace(/\s+房/g, '房')
    .split(/[\s、,，;；/／|+]+/)
    .filter(Boolean);
  const types = new Set<string>();
  for (const word of words) {
    if (['房间', '技师房', '—', '-'].includes(word)) continue;
    if (word === '浴区' && isBathMassageSection(section)) continue;
    if (['大堂', '大厅', '休息大厅', '大堂按摩'].includes(word)) {
      if (isBathMassageSection(section)) return { types: null, problem: '助浴和护理在浴区做，不能指定大堂或技师房' };
      // 旧表「大堂按摩」板块本身即为大堂通用，留空保持兼容；其余板块（如足疗、采耳）显式记「大堂」以标记全非客房通用
      if (section !== '大堂按摩') types.add(LOBBY_ROOM_TYPE);
      continue;
    }
    if (['轰趴房', '派对房'].includes(word) && section === '大堂按摩') continue;
    const type = word.replace(/房间$|房$|室$/, '').replace(/^足疗$/, '足浴');
    if (!isTechnicianBusinessType(type)) {
      return {
        types: null,
        problem: `「${word}」不是可用的房型，请核对板块和房型（${[LOBBY_ROOM_TYPE, ...TECHNICIAN_BUSINESS_TYPES.map(massageTypeLabel)].join('、')}）`,
      };
    }
    types.add(type);
  }
  const value = types.size ? [...types] : null;
  return { types: value, problem: scopeProblem(section, value) };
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

/** 是否为大堂项目（原「大堂按摩」板块或支持房型包含「大堂」）：正常情况下所有非客房房间都支持。 */
export function isLobbyMassageItem(item: MassageItem) {
  const section = massageSection(item);
  return !!section && isLobbyMassageScope(section, item.massageRoomTypes);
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
