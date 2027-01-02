/**
 * 客诉台账新版的「结果待确认」：登记（POST /api/frontdesk/visits/:id/remarks，带操作编号）、处理（POST /api/frontdesk/complaints/:id/resolve）。
 *
 * 这两样不在柚子 frontdesk/pending.tsx 的操作类型（FrontdeskOpType）里，服务端也没有按编号查回、登记作废的接口，
 * 所以不能用 useFrontdeskOp；照它的规矩在这一页自己记（docs/FRONTLINE_COMPLAINTS_API.md 第 5 项）：
 *   · 提交前把编号、原请求存进本机并读回核对，存不进就不发；
 *   · 明确被拒绝的删掉记录、写原因；断网、超时、服务器出错的留着，右下就地问：查回 / 按原内容重提 / 确认作废；
 *   · 查回：登记的读这位客人的备注（GET /api/frontdesk/visits/:id，同一个人、同一标签和内容、提交以后写的），
 *     处理的读那一天的台账（这一条标上了没有、谁标的）。查不到不能断定没生效，只能原样重提；
 *   · 按原内容重提：登记沿用原编号（服务端按编号只记一条，重提返回第一次的结果）；处理一条只能标一次，
 *     重提被「已经标过」拒绝时再查回一次看是不是自己那一次；
 *   · 确认作废：服务端没有登记作废编号的接口，暂未开放。
 * 记录存在本机浏览器里，刷新、换页回来照样在；一次只留一笔，这一笔处理完之前这一页不做别的写操作。
 */
import { useCallback, useState, useSyncExternalStore } from 'react';
import type { VisitDetail } from '@shared/frontdesk';
import { complaintsPath, type ComplaintLedger } from '@shared/frontdesk-v8223';
import { api, errorMessage, isRejected, notSentAsRejection, UncertainError } from '../../lib/api';
import { PENDING_NOT_SENT } from '../../lib/pendingStorage';
import { uuid } from '../../lib/utils';

export interface ComplaintOp {
  key: string;
  kind: 'remark' | 'resolve';
  url: string;
  body: unknown;
  /** 给店员看的一句：「登记客诉 · 手牌 A8061」 */
  summary: string;
  staffId: number;
  createdAt: string;
  visitId: number;
  tagCode: string;
  /** 备注的标签（客诉、特殊关照……） */
  tag: string;
  /** 登记的内容，或处理结果 */
  note: string;
  /** 处理：那一条备注、那一天的营业日（查回读那一天的台账） */
  remarkId?: number;
  businessDate?: string;
}

/** 一次写的结果 */
export type ComplaintOutcome =
  | { kind: 'done'; op: ComplaintOp; how: 'sent' | 'found' | 'resent'; result: unknown }
  /** 处理：这一条被别人先标了（查回看到的） */
  | { kind: 'other'; op: ComplaintOp; byName: string; note: string }
  | { kind: 'rejected'; op: ComplaintOp | null; message: string; code: string }
  | { kind: 'uncertain'; op: ComplaintOp; message: string }
  | { kind: 'missing'; op: ComplaintOp };

const STORAGE_KEY = 'yuzu.complaintDesk.pending.v1';
export const PENDING_STORE_FAILED = PENDING_NOT_SENT;

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cached: ComplaintOp | null = null;

/** 本机现在记着的那一笔（不订阅；异步流程里要最新的用它，不用渲染时取到的） */
export function readComplaintPending(): ComplaintOp | null {
  return read();
}

function read(): ComplaintOp | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_KEY);
  } catch {
    raw = null;
  }
  if (raw === cachedRaw) return cached;
  cachedRaw = raw;
  try {
    const v = raw ? (JSON.parse(raw) as ComplaintOp) : null;
    cached = v && typeof v === 'object' && typeof v.key === 'string' && (v.kind === 'remark' || v.kind === 'resolve') ? v : null;
  } catch {
    cached = null;
  }
  return cached;
}

function write(op: ComplaintOp | null): boolean {
  const raw = op ? JSON.stringify(op) : null;
  try {
    if (raw === null) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, raw);
    const ok = localStorage.getItem(STORAGE_KEY) === raw;
    cachedRaw = undefined;
    listeners.forEach((l) => l());
    return ok;
  } catch {
    return false;
  }
}

function subscribe(l: () => void) {
  listeners.add(l);
  const onStorage = (e: StorageEvent) => {
    if (e.key === STORAGE_KEY) {
      cachedRaw = undefined;
      l();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(l);
    window.removeEventListener('storage', onStorage);
  };
}

/** 失败的原因写成一句 */
const uncertainText = (e: unknown) => (e instanceof UncertainError && e.reason !== 'server' ? e.message : '服务器出了点问题');

export function useComplaintPending(staffId: number) {
  const pending = useSyncExternalStore(subscribe, read, () => null);
  const [busy, setBusy] = useState(false);

  /** 查回：已经生效的删掉记录 */
  const lookup = useCallback(async (op: ComplaintOp): Promise<ComplaintOutcome> => {
    try {
      if (op.kind === 'remark') {
        const v = await api.get<VisitDetail>(`/api/frontdesk/visits/${op.visitId}`);
        const since = Date.parse(op.createdAt) - 120_000;
        const hit = v.remarks.find((r) => r.tag === op.tag && r.note === op.note && r.createdById === op.staffId && Date.parse(r.createdAt) >= since);
        if (!hit) return { kind: 'missing', op };
        write(null);
        return { kind: 'done', op, how: 'found', result: hit };
      }
      const day = op.businessDate ?? '';
      const ledger = await api.get<ComplaintLedger>(complaintsPath(day, day, 'all'));
      const row = ledger.rows.find((r) => r.remarkId === op.remarkId);
      if (!row?.resolved) return { kind: 'missing', op };
      write(null);
      if (row.resolved.note === op.note) return { kind: 'done', op, how: 'found', result: row };
      return { kind: 'other', op, byName: row.resolved.byName, note: row.resolved.note };
    } catch (e) {
      return { kind: 'uncertain', op, message: `还是查不到结果：${errorMessage(e)}` };
    }
  }, []);

  const send = useCallback(
    async (op: ComplaintOp, isRetry: boolean): Promise<ComplaintOutcome> => {
      if (!write(op)) {
        write(null);
        return { kind: 'rejected', op: null, message: PENDING_STORE_FAILED, code: 'PENDING_STORE_FAILED' };
      }
      setBusy(true);
      try {
        const result = await api.post<unknown>(op.url, op.body, isRetry ? { pendingRetry: true } : undefined);
        write(null);
        return { kind: 'done', op, how: isRetry ? 'resent' : 'sent', result };
      } catch (raw) {
        // 第一次发被「连不上服务器、没发出去」挡下：等于明确没发；重提时照旧待确认
        const e = isRetry ? raw : notSentAsRejection(raw);
        if (isRejected(e)) {
          // 同一个编号的另一次正在写：还不知道结果
          if (e.code === 'IN_PROGRESS') return { kind: 'uncertain', op, message: e.message };
          // 处理重提被「已经标过」拒绝：查回看是不是自己那一次
          if (isRetry && e.code === 'COMPLAINT_RESOLVED') {
            const back = await lookup(op);
            return back.kind === 'missing' ? { kind: 'uncertain', op, message: '服务器说这一条已经标过，台账里还没读到，请稍后再查回' } : back;
          }
          // 重提时服务端先按编号找第一次的结果，找到了就返回它；被拒绝说明第一次没有记上（同样的检查也会拒绝它）
          write(null);
          return { kind: 'rejected', op, message: e.message, code: e.code };
        }
        return { kind: 'uncertain', op, message: `${uncertainText(e)}，这一笔记上没有暂不确定` };
      } finally {
        setBusy(false);
      }
    },
    [lookup],
  );

  /** 提交一笔新的（有一笔待确认时不提交，调用方先拦） */
  const submit = useCallback(
    (build: (key: string) => Omit<ComplaintOp, 'key' | 'createdAt' | 'staffId'>): Promise<ComplaintOutcome> => {
      const key = uuid();
      return send({ ...build(key), key, staffId, createdAt: new Date().toISOString() }, false);
    },
    [send, staffId],
  );
  /** 按原内容（原编号）重提 */
  const retry = useCallback(async (): Promise<ComplaintOutcome | null> => {
    const op = read();
    return op ? send(op, true) : null;
  }, [send]);
  /** 只读查回 */
  const check = useCallback(async (): Promise<ComplaintOutcome | null> => {
    const op = read();
    if (!op) return null;
    setBusy(true);
    try {
      return await lookup(op);
    } finally {
      setBusy(false);
    }
  }, [lookup]);

  return { pending, busy, submit, retry, check };
}
