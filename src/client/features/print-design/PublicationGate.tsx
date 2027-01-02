import { createContext, useContext, useState, type ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { printKeys } from '@shared/print-design';
import { api, errorMessage, isRejected, notSentAsRejection } from '../../lib/api';
import { useSubmit } from '../../lib/useSubmit';
import { uuid } from '../../lib/utils';
import { useSession } from '../../lib/session';
type Input = { version: number; storeId: number } & Record<string, unknown>;
type Pending = { url: string; label: string; body: Input & { clientKey: string } };
type Result = { version: number; operation?: { key: string; cancelled: boolean } };
type Submit = <T extends Result>(url: string, label: string, body: Input) => Promise<T>;
const Publication = createContext<Submit | null>(null);
export function usePublication() {
  const send = useContext(Publication);
  if (!send) throw Error('缺少发布上下文');
  return send;
}

const PRINT_TYPE_SET = new Set<string>(printKeys);

function isAllowedPublicationUrl(url: string): boolean {
  if (url.startsWith('/api/admin/print-design/')) {
    return PRINT_TYPE_SET.has(url.slice('/api/admin/print-design/'.length));
  }
  return /^\/api\/admin\/dining\/drinks\/(?:[1-9]\d*|import)$/.test(url);
}

function outstanding(prefix: string, storeId: number): Pending | null {
  const name = Object.keys(localStorage).find((key) => key.startsWith(prefix));
  if (!name) return null;
  const request = JSON.parse(localStorage.getItem(name) ?? 'null') as Pending;
  if (!request?.body || request.body.storeId !== storeId || name !== prefix + request.body.clientKey || !isAllowedPublicationUrl(request.url)) throw Error('待确认记录损坏');
  return request;
}

export function PublicationGate({ children }: { children: ReactNode }) {
  const { staff, store } = useSession();
  const client = useQueryClient();
  const prefix = 'yuzu.publication.v1.' + store.id + '.' + staff.id + '.';
  const [message, say] = useState('');
  const { busy, submit } = useSubmit((e) => say(errorMessage(e)));
  const [pending, setPending] = useState(() => {
    try {
      return outstanding(prefix, store.id);
    } catch {
      return 'unavailable' as const;
    }
  });
  function refresh() {
    try {
      setPending(outstanding(prefix, store.id));
    } catch {
      setPending('unavailable');
    }
  }
  async function send<T extends Result>(url: string, label: string, input: Input): Promise<T> {
    const op = { url, label, body: { ...input, clientKey: uuid() } };
    const key = prefix + op.body.clientKey;
    try {
      if (outstanding(prefix, store.id)) {
        refresh();
        throw Error();
      }
      const raw = JSON.stringify(op);
      localStorage.setItem(key, raw);
      if (localStorage.getItem(key) !== raw) throw Error();
    } catch {
      throw Error('无法记录本次请求，未提交。请检查浏览器存储或待确认记录。');
    }
    try {
      const next = await api.put<T>(url, op.body);
      localStorage.removeItem(key);
      say('');
      return next;
    } catch (error) {
      if (isRejected(notSentAsRejection(error))) localStorage.removeItem(key);
      else setPending(op);
      throw error;
    }
  }
  async function resolve(op: Pending, action: 'check' | 'retry' | 'cancel') {
    if (action === 'cancel' && !window.confirm('确认作废尚未生效的请求？已经生效的修改将保留。')) return;
    await submit(async () => {
      if (action !== 'check') {
        try {
          await api.put(op.url, action === 'retry' ? op.body : { ...op.body, cancel: true }, action === 'retry' ? { pendingRetry: true } : undefined);
        } catch (error) {
          if (!isRejected(error)) throw error;
        }
      }
      const current = await api.get<Result>(op.url);
      if (!(current.version > op.body.version)) {
        say('还没有查到结果，请原样重提或确认作废。');
        return;
      }
      const same = current.operation?.key === op.body.clientKey;
      say((same ? (current.operation?.cancelled ? '原请求已作废' : '原请求已生效') : '已有后续修改，原请求不能再覆盖当前版本') + '，请核对最新内容。');
      localStorage.removeItem(prefix + op.body.clientKey);
      client.removeQueries({ queryKey: ['print-design', store.id] });
      client.removeQueries({ queryKey: ['print-drink', store.id] });
      refresh();
    });
  }
  if (pending === 'unavailable') return <p>无法读取本机待确认记录，请检查浏览器存储后重新打开。</p>;
  if (pending)
    return (
      <div className="tp-body">
        <div className="tp-row tp-actions" role="alert">
          <strong>{pending.label} · 结果待确认</strong>
          <span>操作号 {pending.body.clientKey.slice(-8)}</span>
          <button disabled={busy} onClick={() => void resolve(pending, 'check')}>
            查回结果
          </button>
          <button disabled={busy} onClick={() => void resolve(pending, 'retry')}>
            原样重提
          </button>
          <button disabled={busy} onClick={() => void resolve(pending, 'cancel')}>
            确认作废
          </button>
          <span>{message}</span>
        </div>
      </div>
    );
  return (
    <Publication.Provider value={send}>
      {message && <p role="status">{message}</p>}
      {children}
    </Publication.Provider>
  );
}
