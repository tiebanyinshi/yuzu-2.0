import { api, isRejected } from './api';
import { fileFingerprint } from './fileFingerprint';
import { readLocal, writeLocal } from './localValue';
import { uuid } from './utils';

let scope: { store: number; staff: number } | null = null;

/** 上传附件的入口也有从组件外调用的。只记当前登录身份，换人、离开登录区后不能沿用旧身份。 */
export function bindRetryScope(store: number, staff: number) {
  const value = { store, staff };
  scope = value;
  return () => {
    if (scope === value) scope = null;
  };
}

const busy = new Set<string>();
const validKey = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Destination = '/api/oa/attachments' | `/api/frontdesk/visits/${number}/remarks` | `/api/gf/suppliers/${number}/admit`;

/**
 * 只在本人按原内容再提交时复用操作编号。浏览器不保存附件、文件名或客人备注，也不能从本机记录指定请求地址。
 * 指纹用于找回候选编号；服务端仍用经办人、请求字段和文件摘要核对。一旦收到成功回包，下次主动提交就另取号。
 */
export async function retryPost<T>(url: Destination, body: Record<string, unknown>, revision = ''): Promise<T> {
  const actor = scope;
  if (!actor) throw new Error('登录已变化，请刷新后重试');
  // 文件数据单独送给 Blob，避免对大段 base64 再做 JSON 编码。缩略图不参与服务端的原样重提核对。
  const { data, thumb: _thumb, ...fields } = body;
  const fingerprint = await fileFingerprint(new Blob([JSON.stringify([url, revision, fields]), typeof data === 'string' ? data : '']));
  if (actor !== scope) throw new Error('登录已变化，请刷新后重试');
  const slot = `yuzu.retryPost.v1.${actor.store}.${actor.staff}.${fingerprint}`;
  if (busy.has(slot)) throw new Error('同一内容正在提交，请稍候');
  busy.add(slot);
  const send = () => {
    if (actor !== scope) throw new Error('登录已变化，请刷新后重试');
    return sendOnce<T>(slot, url, body);
  };
  try {
    if (typeof navigator === 'undefined' || !navigator.locks) return await send();
    return await navigator.locks.request(slot, { ifAvailable: true }, async (lock) => {
      if (!lock) throw new Error('另一个页面正在提交同一内容，请稍候');
      return send();
    });
  } finally {
    busy.delete(slot);
  }
}

async function sendOnce<T>(slot: string, url: Destination, body: Record<string, unknown>): Promise<T> {
  const prior = readLocal(slot, 'required');
  if (prior !== null && !validKey.test(prior)) throw new Error('本机操作编号异常，请先核对上次操作的结果');
  const key = prior ?? uuid();
  if (!prior && !writeLocal(slot, key)) throw new Error('无法保存操作编号，本次没有提交。请检查本机浏览器存储');
  const clear = () => {
    if (readLocal(slot) === key) writeLocal(slot, null);
  };
  try {
    const result = await api.post<T>(url, { ...body, clientKey: key }, prior ? { pendingRetry: true } : undefined);
    clear();
    return result;
  } catch (e) {
    if (!prior && isRejected(e)) clear();
    throw e;
  }
}
