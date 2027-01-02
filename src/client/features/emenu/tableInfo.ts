import { EMENU_MAX_GUESTS, EMENU_PIN_LENGTH, matchTable, type EmenuMenu } from '@shared/emenu';
import type { TabletSeatCheck } from '@shared/emenu-menus';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { errorEn, messages, uncertainEn, type Both } from './i18n';
import type { InfoField } from './modals';
import type { TableSession } from './store';

const ZH_M = messages('zh');
const EN_M = messages('en');

/** 输入框的标签：中文、英文各一份（切到英文时弹窗里显示英文） */
export const fieldLabel = (k: 'fieldTag' | 'fieldTable' | 'fieldGuests' | 'fieldPin') => ({ label: ZH_M[k], labelEn: EN_M[k] });

interface TableInput {
  tag: string;
  table: string;
  guests: string;
  pin?: string;
}

export function tableFields(values: TableInput, offline: boolean, tableFixed = false): InfoField[] {
  return [
    { key: 'tag', ...fieldLabel('fieldTag'), value: offline ? '' : values.tag, kind: 'tag', maxLength: 7, readOnly: offline },
    { key: 'table', ...fieldLabel('fieldTable'), value: values.table, kind: 'table', maxLength: 12, readOnly: tableFixed },
    { key: 'guests', ...fieldLabel('fieldGuests'), value: values.guests, kind: 'digits', maxLength: 2 },
  ];
}

/** 门店系统的拒绝原因（8.1.6，QZ6）：中文照门店系统给的；英文按拒绝码，没有对应英文的写「门店系统拒绝了（拒绝码）」（EE3） */
export function reasonOf(error: unknown): Both {
  if (error instanceof ApiError) return { zh: error.message, en: errorEn(error.code) ?? `${EN_M.refused} (${error.code})` };
  if (error instanceof UncertainError) return { zh: error.message, en: uncertainEn(error.reason) };
  return { zh: errorMessage(error), en: EN_M.serverTrouble };
}

/** 现在生效的自助餐区里的桌（餐厅第 3 批）：断网点餐只认这些 */
export const buffetTablesOf = (menu: EmenuMenu | null) => (menu ? menu.tables.filter((t) => (menu.rules.buffetAreas ?? []).includes(t.area)) : []);

interface TableRules {
  offlineTables: { name: string; area: string }[] | null;
  requirePin?: boolean;
}

type TableCheck = { field: 'tag' | 'table' | 'guests' | 'pin'; reason: 'needTag' | 'needTable' | 'offlineNeedBuffet' | 'needGuests' | 'needPin' } | { session: TableSession } | { guests: number };

/**
 * 断网点餐与确认下单遵循同一核对顺序。连着网的手牌、人数必填（自助桌也要，店主 2027-01-02 MX2）；
 * 断网只认本地菜单内唯一匹配的自助桌，不带手牌或密码
 */
export function checkTableInput(values: TableInput, { offlineTables, requirePin }: TableRules): TableCheck {
  if (!offlineTables && !values.tag) return { field: 'tag', reason: 'needTag' };
  if (!values.table) return { field: 'table', reason: 'needTable' };
  const guests = parseGuests(values.guests);
  if (offlineTables) {
    const hits = matchTable(offlineTables, values.table);
    if (hits.length !== 1) return { field: 'table', reason: 'offlineNeedBuffet' };
    if (guests === null) return { field: 'guests', reason: 'needGuests' };
    return { session: { visitId: 0, tagCode: '', tableName: hits[0]!.name, zone: hits[0]!.area, buffet: true, guests } };
  }
  if (guests === null) return { field: 'guests', reason: 'needGuests' };
  if (requirePin && values.pin?.length !== EMENU_PIN_LENGTH) return { field: 'pin', reason: 'needPin' };
  return { guests };
}

const candidatesOf = (error: unknown): string[] | null =>
  error instanceof ApiError && error.code === 'TAG_AMBIGUOUS' && Array.isArray(error.details?.candidates) ? (error.details.candidates as string[]) : null;

export function parseGuests(text: string): number | null {
  const n = Number(text);
  return /^[0-9]{1,2}$/.test(text) && n >= 1 && n <= EMENU_MAX_GUESTS ? n : null;
}

/** 工作台的预览（/emenu?studio=<码>，8.1.1）：不找真的客人、不核对真的桌号、不能下单——设计师的账号也能点一遍 */
export const inStudioPreview = () => {
  try {
    return new URLSearchParams(window.location.search).has('studio');
  } catch {
    return false;
  }
};

/**
 * 向门店系统核对手牌与桌（店主 2027-01-02 MX3：只读、不开台）：在店、这张桌能用就给回这张手牌；数字对上几张在店手牌的给候选，让人点选。
 * 别的拒绝（不在店、锁牌外出、桌是别的手牌开的……）照抛，调用方用 reasonOf 写出来
 */
export async function verifySeat(tag: string, tableId: number): Promise<{ seat: TabletSeatCheck } | { candidates: string[] }> {
  try {
    return { seat: await api.get<TabletSeatCheck>(`/api/emenu/guest/verify?tag=${encodeURIComponent(tag)}&tableId=${tableId}`) };
  } catch (error) {
    const candidates = candidatesOf(error);
    if (candidates) return { candidates };
    throw error;
  }
}

/** 核对通过的这一次点餐。人数：桌已经开着的照桌上记的，没开的用刚填的（下单那一刻按它开台，MX11） */
export const sessionOf = (seat: TabletSeatCheck, guests: number, zone?: string): TableSession => ({
  visitId: seat.visitId,
  tagCode: seat.tagCode,
  tableId: seat.tableId,
  tableName: seat.tableName,
  buffet: seat.buffet,
  ...(zone ? { zone } : {}),
  guests: seat.open && seat.guests ? seat.guests : guests,
  tableOpen: seat.open,
  seenAt: seat.checkedAt,
  tableRevision: seat.tableRevision,
});
