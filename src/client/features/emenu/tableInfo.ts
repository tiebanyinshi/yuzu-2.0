import { EMENU_MAX_GUESTS, EMENU_PIN_LENGTH, matchTable, type EmenuGuest, type EmenuMenu, type EmenuTableCheck } from '@shared/emenu';
import { api, ApiError, errorMessage, UncertainError } from '../../lib/api';
import { errorEn, messages, uncertainEn, type Both, type Messages } from './i18n';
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

/** 现在生效的自助餐区里的桌（餐厅第 3 批）：这些桌手牌可以不填 */
export const buffetTablesOf = (menu: EmenuMenu | null) => (menu ? menu.tables.filter((t) => (menu.rules.buffetAreas ?? []).includes(t.area)) : []);

interface TableRules {
  tagOptional: boolean;
  offlineTables: { name: string; area: string }[] | null;
  requirePin?: boolean;
}

type TableCheck = { field: 'tag' | 'table' | 'guests' | 'pin'; reason: 'needTag' | 'needTable' | 'offlineNeedBuffet' | 'needGuests' | 'needPin' } | { session: TableSession } | { guests: number };

/** 欢迎页和下单页遵循同一核对顺序。断网只认本地菜单内唯一匹配的自助桌，不带手牌或密码。 */
export function checkTableInput(values: TableInput, { tagOptional, offlineTables, requirePin }: TableRules): TableCheck {
  if (!offlineTables && !values.tag && !tagOptional) return { field: 'tag', reason: 'needTag' };
  if (!values.table) return { field: 'table', reason: 'needTable' };
  const guests = parseGuests(values.guests);
  if (offlineTables) {
    const hits = matchTable(offlineTables, values.table);
    if (hits.length !== 1) return { field: 'table', reason: 'offlineNeedBuffet' };
    if (guests === null) return { field: 'guests', reason: 'needGuests' };
    return { session: { visitId: 0, tagCode: '', tableName: hits[0]!.name, guests } };
  }
  if (guests === null) return { field: 'guests', reason: 'needGuests' };
  if (requirePin && values.pin?.length !== EMENU_PIN_LENGTH) return { field: 'pin', reason: 'needPin' };
  return { guests };
}

const candidatesOf = (error: unknown): string[] | null =>
  error instanceof ApiError && (error.code === 'TAG_AMBIGUOUS' || error.code === 'TABLE_AMBIGUOUS') && Array.isArray(error.details?.candidates) ? (error.details.candidates as string[]) : null;

function parseGuests(text: string): number | null {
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
 * 向门店系统核对手牌与桌号：对上了返回这一次点餐；数字重了返回候选让客人点选。
 * 手牌没填（餐厅第 3 批）：自助餐区的桌只填桌号也行（guest 是这张桌）；别的桌返回 needTag，请客人填手牌
 */
export async function resolveInfo(
  tag: string,
  table: string,
  m: Messages,
): Promise<({ guest: EmenuGuest } & Pick<EmenuTableCheck, 'tableName' | 'checkedAt' | 'tableRevision'>) | { pick: 'tag' | 'table'; candidates: string[]; text: string } | { needTag: true }> {
  if (inStudioPreview()) return { guest: { visitId: -1, tagCode: tag.toUpperCase() || 'A8060', checkedInAt: new Date().toISOString(), ordered: [], orderedTotal: 0 }, tableName: table || 'A01' };
  if (!tag) {
    try {
      const r = await api.get<EmenuTableCheck>(`/api/emenu/table?table=${encodeURIComponent(table)}`);
      return r.buffet && r.guest ? { guest: r.guest, tableName: r.tableName, checkedAt: r.checkedAt, tableRevision: r.tableRevision } : { needTag: true };
    } catch (error) {
      const c = candidatesOf(error);
      if (c) return { pick: 'table', candidates: c, text: m.pickTable };
      throw error;
    }
  }
  let guest: EmenuGuest;
  try {
    guest = await api.get<EmenuGuest>(`/api/emenu/guest?tag=${encodeURIComponent(tag)}`);
  } catch (error) {
    const c = candidatesOf(error);
    if (c) return { pick: 'tag', candidates: c, text: m.pickTag };
    throw error;
  }
  try {
    const { tableName } = await api.get<{ tableName: string }>(`/api/emenu/table?table=${encodeURIComponent(table)}`);
    return { guest, tableName };
  } catch (error) {
    const c = candidatesOf(error);
    if (c) return { pick: 'table', candidates: c, text: m.pickTable };
    throw error;
  }
}
