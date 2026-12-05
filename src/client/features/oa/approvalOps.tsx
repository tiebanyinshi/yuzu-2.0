// 8.3.64 新建审批模板、员工信息导入覆盖的执行：「结果待确认」的本机记录（AGENTS.md 开发约定）。
//   · 发请求以前把操作编号存进本机并读回核对，存不了就不发；成功或服务端明确拒绝才删，没收到结果（超时、断网、5xx）的留着。
//   · 本机只存编号、类型与经办人，不存请求内容：没收到结果时按编号到服务端查回（只认本人的），查不到就「确认作废」
//     （服务端登记 op_fences，之后晚到的原请求不再生效），不从本机原样重发——本机存储谁都能改，共用电脑上有人改了内容或伪造一条，
//     原样重发就会用别人的登录发出去（Codex 安全审查 713ae22）。伪造的记录最多让人查一个不是自己的编号、作废一个没用过的编号。
//   · 有没确认的记录时，新建按钮、执行按钮锁住。

import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Ban, Search } from 'lucide-react';
import type { OaOpState } from '@shared/oa-approval';
import { api, errorMessage, isRejected } from '../../lib/api';
import { useSession } from '../../lib/session';
import { formatDateTime } from '../../lib/utils';
import { useToast } from '../../components/Toast';
import { Button, Notice } from '../../components/ui';

export type OaOpKind = 'template' | 'overwrite';
const POST_URL: Record<OaOpKind, string> = { template: '/api/oa/approval/designer/templates', overwrite: '/api/oa/staff-overwrites' };
const OPS_URL: Record<OaOpKind, string> = { template: '/api/oa/approval/designer/ops', overwrite: '/api/oa/staff-overwrites/ops' };
const LABEL: Record<OaOpKind, string> = { template: '新建审批模板', overwrite: '导入覆盖员工信息' };

interface Rec {
  key: string;
  kind: OaOpKind;
  staffId: number;
  createdAt: string;
}

const STORE = 'yuzu.oaApprovalOps.v2';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: Rec[] = [];
/** 本页第一次提交、还在等回答的编号：请求没返回以前不算「没收到结果」，不列、按钮也不锁（同 lib/localOps.ts 的 inFlight） */
const inFlight = new Set<string>();
let flightVersion = 0;
let shownFrom: Rec[] | null = null;
let shownVersion = -1;
let shown: Rec[] = [];

/** 列出来的：本机记录去掉本页正在第一次提交的（useSyncExternalStore 要求没变时返回同一个数组） */
function readShown(): Rec[] {
  const all = readAll();
  if (all !== shownFrom || flightVersion !== shownVersion) {
    shownFrom = all;
    shownVersion = flightVersion;
    shown = all.filter((r) => !inFlight.has(r.key));
  }
  return shown;
}
const flying = (key: string, on: boolean) => {
  if (on) inFlight.add(key);
  else inFlight.delete(key);
  flightVersion += 1;
  listeners.forEach((l) => l());
};

function readAll(): Rec[] {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORE);
  } catch {
    raw = null;
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    // 只认封闭格式：编号是 UUID、类型是这两种（本机存储谁都能改）
    cached = Array.isArray(parsed)
      ? (parsed as Rec[]).filter((r) => r && typeof r.key === 'string' && UUID.test(r.key) && (r.kind === 'template' || r.kind === 'overwrite') && Number.isInteger(r.staffId))
      : [];
  } catch {
    cached = [];
  }
  return cached;
}

function persist(list: Rec[]): boolean {
  const raw = list.length ? JSON.stringify(list) : null;
  try {
    if (raw === null) localStorage.removeItem(STORE);
    else localStorage.setItem(STORE, raw);
    return localStorage.getItem(STORE) === raw;
  } catch {
    return false;
  } finally {
    listeners.forEach((l) => l());
  }
}

const remove = (key: string) => {
  const list = readAll();
  if (list.some((r) => r.key === key)) persist(list.filter((r) => r.key !== key));
};

const subscribe = (l: () => void) => {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => e.key === STORE && l();
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
};

/** 本人这一种还没确认的记录 */
export function useOaOps(kind: OaOpKind): Rec[] {
  const me = useSession().staff.id;
  const all = useSyncExternalStore(subscribe, readShown, readShown);
  return useMemo(() => all.filter((r) => r.staffId === me && r.kind === kind), [all, me, kind]);
}

/** 发一次（新的）：先存编号并读回核对，存不了就不发 */
export function useOaOp() {
  const me = useSession().staff.id;
  return useCallback(
    async <T,>(kind: OaOpKind, key: string, payload: object): Promise<T> => {
      flying(key, true);
      try {
        if (!persist([...readAll().filter((r) => r.key !== key), { key, kind, staffId: me, createdAt: new Date().toISOString() }]))
          throw new Error('本机浏览器保存不了这次操作的记录（存储空间已满或被禁用），为防止结果不明，这次没有提交。请清理浏览器数据或换一台电脑。');
        const r = await api.post<T>(POST_URL[kind], payload);
        remove(key);
        return r;
      } catch (e) {
        if (isRejected(e)) remove(key);
        throw e;
      } finally {
        flying(key, false);
      }
    },
    [me],
  );
}

/** 没收到结果的：查回；查不到的确认作废 */
export function OaOpsPanel({ kind, invalidate }: { kind: OaOpKind; invalidate: readonly (readonly string[])[] }) {
  const list = useOaOps(kind);
  const qc = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState<string | null>(null);
  const [unknown, setUnknown] = useState<Record<string, boolean>>({});
  if (!list.length) return null;
  const settle = (r: Rec, s: OaOpState) => {
    if (s.state === 'unknown') {
      setUnknown((u) => ({ ...u, [r.key]: true }));
      toast({ tone: 'info', title: '服务端还查不到这一笔', body: '不能断定没生效：可以稍后再查回，或确认作废后重新提交' });
      return;
    }
    remove(r.key);
    toast({ tone: 'success', title: s.state === 'done' ? '已确认：这一笔已经生效' : '已确认作废：这一笔不会再生效，可以重新提交' });
    for (const k of invalidate) void qc.invalidateQueries({ queryKey: k });
  };
  const run = async (r: Rec, abandon: boolean) => {
    setBusy(r.key);
    try {
      const url = `${OPS_URL[r.kind]}/${r.key}`;
      settle(r, abandon ? await api.post<OaOpState>(`${url}/abandon`, {}) : await api.get<OaOpState>(url));
    } catch (e) {
      toast({ tone: 'error', title: '还是没确认', body: errorMessage(e) });
    } finally {
      setBusy(null);
    }
  };
  return (
    <Notice tone="warning" title="有操作没收到结果：先查回或确认作废，确认以后才能提交新的" data-testid="oa-pending-ops">
      <ul className="mt-1 space-y-1.5">
        {list.map((r) => (
          <li key={r.key} className="flex flex-wrap items-center gap-2 text-[13px]">
            <span className="min-w-0 flex-1">
              {LABEL[r.kind]} · <span className="num">{formatDateTime(r.createdAt)}</span>
            </span>
            <Button size="sm" loading={busy === r.key} icon={<Search className="size-3.5" />} onClick={() => void run(r, false)} data-testid={`oa-pending-check-${r.key}`}>
              查回
            </Button>
            {unknown[r.key] && (
              <Button size="sm" variant="ghost" disabled={busy === r.key} icon={<Ban className="size-3.5" />} onClick={() => void run(r, true)} data-testid={`oa-pending-abandon-${r.key}`}>
                确认作废
              </Button>
            )}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
