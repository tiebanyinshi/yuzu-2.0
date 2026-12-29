import type { InvDocType } from '@shared/inventory';
import type { InstanceKind } from '@shared/instance';
import { readLocal, writeLocal } from '../../lib/localValue';
import type { FormScope } from './docFormScope';
import type { FormState } from './docDraft';

type Owner = { instance: InstanceKind; store: { id: number }; staff: { id: number } };

// 旧库存草稿没有员工与门店归属。按店主要求清除，绝不读取内容或迁移到新账号。
export function clearLegacyDocDrafts() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key?.startsWith('yuzu.invDraft.v1.')) localStorage.removeItem(key);
    }
  } catch {
    // 存储暂不可用，下次打开库存单据再清理。新单发送前另有写入读回检查。
  }
}

export function docDraftKey(owner: Owner, type: InvDocType, scope: Pick<FormScope, 'kind' | 'dept'>) {
  return ['yuzu.invDraft.v2', owner.instance, owner.store.id, owner.staff.id, scope.kind, scope.dept?.id ?? 0, type].join('.');
}

export interface DocPending {
  body: unknown;
  conflict?: boolean;
}
interface RecordValue {
  form: FormState;
  pending?: DocPending;
}
export const draftWarning = '无法保存本机草稿，或另一页已改过这张单。请保留本页，核对其他窗口和浏览器存储后再提交。';

function valid(value: RecordValue, type: InvDocType) {
  const { form, pending } = value;
  if (!form || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(form.clientKey)) return false;
  if (typeof form.docDate !== 'string' || typeof form.note !== 'string' || typeof form.handler !== 'string' || !Array.isArray(form.lines)) return false;
  if (
    !form.lines.every(
      (l) =>
        l &&
        typeof l.key === 'string' &&
        Number.isInteger(l.materialId) &&
        [l.qty, l.delivered, l.accepted].every((q) => typeof q?.text === 'string' && (q.unit === 'pack' || q.unit === 'base')) &&
        [l.rejectReason, l.redeliver, l.note, l.price].every((s) => typeof s === 'string'),
    )
  )
    return false;
  if (pending === undefined) return true;
  const body = pending.body as { clientKey?: string; docType?: string; lines?: unknown[]; action?: string };
  return body?.clientKey === form.clientKey && body.docType === type && Array.isArray(body.lines) && (body.action === 'save' || body.action === 'submit');
}

/** 以打开时的原文为准。一次写入草稿和待确认请求，读回核对。旧页不能覆盖或删掉另一页的内容。 */
export function openDocDraft(key: string, type: InvDocType) {
  let snapshot: string | null;
  let initial: RecordValue | null = null;
  try {
    snapshot = readLocal(key, 'required');
    if (snapshot !== null) {
      const parsed = JSON.parse(snapshot) as RecordValue;
      if (!valid(parsed, type)) throw new Error('草稿内容不完整');
      initial = parsed;
    }
  } catch {
    return { initial: null, unreadable: true, save: () => false };
  }
  function save(record: RecordValue | null) {
    try {
      if (readLocal(key, 'required') !== snapshot || (record && !valid(record, type))) return false;
      const text = record === null ? null : JSON.stringify(record);
      if (text !== snapshot && !writeLocal(key, text)) return false;
      snapshot = text;
      return true;
    } catch {
      return false;
    }
  }
  return { initial, unreadable: false, save };
}
export type DocDraftStore = ReturnType<typeof openDocDraft>;
