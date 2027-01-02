// 平板下单的收发（从 EmenuPage 抽出来）：发出一单、结果待确认的查回 / 原样重提 / 作废、断网存在平板上的单自动补发。
// 与门店系统所有写操作一样带操作编号：提交前把编号与原请求（不含密码）存在这台平板上，断网、超时、服务器出错时进入
// 「结果待确认」——查回、原样重新提交（再输密码）或确认作废（再输密码）之后才能下新的一单。

import { useCallback, useEffect, useRef, useState } from 'react';
import type { EmenuOpLookup, EmenuOrderResult } from '@shared/emenu';
import { REPEAT_ORDER_CODE, REPEAT_SEEN_HEADER, seenHeaderValue } from '@shared/repeat-order';
import { api, isRejected, notSentAsRejection, UncertainError, type ApiError } from '../../lib/api';
import { connectionSnapshot } from '../../lib/connection';
import { useLivePoll } from '../../lib/livePoll';
import { both, type Both } from './i18n';
import { landingOf } from './landing';
import { askRepeatAgain } from './repeat';
import { dequeueOrder, markQueuedRefused, orderUrl, pendingIsHere, queuedOrders, removePending, savePending, usePendingOrder, useQueuedOrders, type PendingOrder, type QueuedOrder } from './store';
import { reasonOf } from './tableInfo';

/** 服务员那一步的提示（8.1.6，QZ6）：两种语言都备好，显示时按当时的语言挑（切语言时跟着换） */
export interface OpNote {
  error?: Both;
  hint?: Both;
}

/** ok 下成了；rejected 明确没下成（error 有就是门店系统的拒绝）；uncertain 不知道成没成 */
export type SendResult = { outcome: 'ok' | 'uncertain' } | { outcome: 'rejected'; message: Both; error?: ApiError };

export function useOrderFlow({
  staffId,
  storeId,
  requirePin,
  inMenu,
  refreshMenu,
  onPlaced,
  onAbandoned,
  onOtherPending,
}: {
  staffId: number;
  storeId: number;
  requirePin: boolean;
  /** 在菜单页上：上一次留下的待确认记录自动查一次 */
  inMenu: boolean;
  /** 下过单、被拒绝以后马上取一次最新的菜单（沽清、点单密码开关） */
  refreshMenu: () => void;
  onPlaced: (order: EmenuOrderResult) => void;
  /** 门店系统确认作废了：原来那一单永远不会生效 */
  onAbandoned: () => void;
  /** 这台平板上还有另一单结果待确认：打开它先处理 */
  onOtherPending: () => void;
}) {
  const on = useRef({ refreshMenu, onPlaced, onAbandoned, onOtherPending });
  on.current = { refreshMenu, onPlaced, onAbandoned, onOtherPending };
  const storedPending = usePendingOrder();
  const pending = storedPending && pendingIsHere(storedPending, { storeId, staffId }) ? storedPending : null;
  const queued = useQueuedOrders(staffId, storeId);
  // 几件事在办（下单、查回、作废）：用计数，一件办完不会把另一件还没办完的也当成办完
  const [opCount, setOpCount] = useState(0);
  const opBegin = () => setOpCount((n) => n + 1);
  const opEnd = () => setOpCount((n) => Math.max(0, n - 1));
  const [note, setNote] = useState<OpNote | null>(null);
  /** 正在发的那一单的操作编号（发出去到有答复之间） */
  const sending = useRef<string | null>(null);
  /** 已经自动查回过、或是这一页自己发出去的操作编号：不再自动查 */
  const autoChecked = useRef<string | null>(null);

  const placed = useCallback((order: EmenuOrderResult) => {
    on.current.refreshMenu();
    setNote(null);
    on.current.onPlaced(order);
  }, []);

  const settle = useCallback(
    (key: string, found: EmenuOpLookup, miss: Both | null) => {
      if (found.found) {
        placed(found.order);
        removePending(key, true);
      } else if (found.abandoned) {
        removePending(key, false);
        setNote(null);
        on.current.onAbandoned();
      } else if (miss) {
        setNote({ hint: miss });
      }
    },
    [placed],
  );

  const lookup = (p: PendingOrder) => api.get<EmenuOpLookup>(orderUrl(`/api/emenu/orders/by-key/${p.key}`, p.origin));
  const checkPending = useCallback(async () => {
    if (!pending) return;
    autoChecked.current = pending.key;
    opBegin();
    try {
      settle(
        pending.key,
        await lookup(pending),
        both((t) => t.checkMiss(requirePin)),
      );
    } catch (error) {
      const reason = reasonOf(error);
      setNote({ error: both((t, l) => t.checkFailed(reason[l])) });
    } finally {
      opEnd();
    }
  }, [pending, settle, requirePin]);

  /**
   * 发出一单（新的一单或原样重提）。
   * 发出去到有答复之间，这一单已经记在平板上（pending 不为空）——这段时间不自动查回：查不到会把「下单」按钮放开，
   * 再点一次就是另一个操作编号的第二单。
   */
  const sendOnce = useCallback(
    async (p: PendingOrder, pin: string, isRetry: boolean, seen: readonly number[]): Promise<SendResult> => {
      const rejected = (message: Both, error?: ApiError): SendResult => {
        // 「刚点过同样的」另外弹窗问（send），不写在这一步的提示里
        if (error?.code !== REPEAT_ORDER_CODE) setNote({ error: message });
        return { outcome: 'rejected', message, error };
      };
      if (!pendingIsHere(p, { storeId, staffId })) return rejected(both((t) => t.pendingOtherContext));
      const saved = savePending(p);
      // 这台平板上还有另一单结果待确认：先处理完，不发新的（也不覆盖那一单的记录）
      if (saved === 'other') {
        if (pending) on.current.onOtherPending();
        return rejected(both((t) => (pending ? t.otherPending : t.pendingOtherContext)));
      }
      // 记录存不进这台平板：一旦回复丢了就找不回原编号，所以这一单不发
      if (saved === 'failed') return rejected(both((t) => t.storeFailed));
      autoChecked.current = p.key;
      sending.current = p.key;
      opBegin();
      try {
        const order = await api.post<EmenuOrderResult>(orderUrl('/api/emenu/orders', p.origin), { ...p.body, pin }, { headers: { [REPEAT_SEEN_HEADER]: seenHeaderValue(seen) } });
        placed(order);
        removePending(p.key, true);
        return { outcome: 'ok' };
      } catch (raw) {
        // 第一次发被「连不上服务器、没发出去」挡下（8.1.3）：等同明确拒绝，这一单没下、菜还在；重提时照旧待确认
        const error = isRetry ? raw : notSentAsRejection(raw);
        if (isRejected(error)) {
          // 另一页面换了店或账号时，原单仍待核对，不能作废或删除。
          if (error.code === 'EMENU_PENDING_CONTEXT_CHANGED') {
            setNote({ error: both((t) => t.pendingOtherContext) });
            return { outcome: 'uncertain' };
          }
          if (!isRetry) {
            removePending(p.key, false);
            return rejected(reasonOf(error), error);
          }
          // 点单密码不对、锁了、这位员工没有权限：门店系统在动账单之前就拒绝了，这一次什么都没做
          if (landingOf(error.code) === 'pin' || error.code === 'BAD_REQUEST' || error.status === 401) {
            // 后台刚把「点单密码」打开或关掉：取一次最新的设置，弹窗跟着变
            on.current.refreshMenu();
            const reason = reasonOf(error);
            setNote({ error: both((t, l) => t.stillPending(reason[l])) });
            return { outcome: 'uncertain' };
          }
          if (error.code !== 'OP_ABANDONED') {
            // 重提被明确拒绝，不代表之前那次结果不明的请求不会随后生效：先在门店系统作废编号，再下结论
            let fenced: EmenuOpLookup | null = null;
            try {
              fenced = await api.post<EmenuOpLookup>(orderUrl(`/api/emenu/orders/by-key/${p.key}/abandon`, p.origin), { pin });
            } catch {
              /* 作废没有完成，下面按待确认处理 */
            }
            if (fenced?.found) {
              placed(fenced.order);
              removePending(p.key, true);
              return { outcome: 'ok' };
            }
            if (!fenced?.abandoned) {
              const reason = reasonOf(error);
              setNote({ error: both((t, l) => t.retryRefused(reason[l])) });
              return { outcome: 'uncertain' };
            }
          }
          // 门店系统明确拒绝（含这个编号已经作废）：没有生效
          removePending(p.key, false);
          return rejected(reasonOf(error), error);
        }
        const reason = error instanceof UncertainError && error.reason !== 'server' ? reasonOf(error) : both((t) => t.serverTrouble);
        setNote({ error: both((t, l) => t.unsure(reason[l])) });
        return { outcome: 'uncertain' };
      } finally {
        sending.current = null;
        opEnd();
      }
    },
    [placed, pending, storeId, staffId],
  );

  /**
   * 发出一单；被「刚点过同样的」挡回来的（防并发 BK7）先问一句，再加一份的换个操作编号再发。
   * 第一次发就没有答复的自动查一次（docs/EMENU_BUFFET_DRINKS.md 第 2.4 节）：下成了直接告诉服务员；查不到、查不了的留着原来的提示，等服务员处理
   */
  const send = useCallback(
    async (p: PendingOrder, pin: string, isRetry: boolean): Promise<SendResult> => {
      let last = p;
      let result = await sendOnce(p, pin, isRetry, []);
      for (let seen: readonly number[] = []; result.outcome === 'rejected'; ) {
        opBegin();
        const again = await askRepeatAgain(result.error, seen).finally(opEnd);
        if (again === null) break;
        if (again === 'stop') {
          setNote({ hint: both((t) => t.notPlaced(t.repeatStopped)) });
          return { outcome: 'rejected', message: both((t) => t.repeatStopped) };
        }
        seen = again.seen;
        last = { ...p, key: again.key, body: { ...p.body, clientKey: again.key }, createdAt: new Date().toISOString() };
        result = await sendOnce(last, pin, false, seen);
      }
      if (result.outcome === 'uncertain' && !isRetry) {
        const { key } = last;
        void lookup(last).then(
          (found) => settle(key, found, null),
          () => undefined,
        );
      }
      return result;
    },
    [sendOnce, settle],
  );

  const abandonPending = useCallback(
    async (pin: string) => {
      if (!pending) return;
      opBegin();
      try {
        settle(
          pending.key,
          await api.post<EmenuOpLookup>(orderUrl(`/api/emenu/orders/by-key/${pending.key}/abandon`, pending.origin), { pin }),
          both((t) => t.abandonUnfinished),
        );
      } catch (error) {
        const reason = reasonOf(error);
        setNote({ error: isRejected(error) ? reason : both((t, l) => t.abandonFailed(reason[l])) });
      } finally {
        opEnd();
      }
    },
    [pending, settle],
  );

  // 上一次留下的待确认记录（页面被刷新、平板重开）：进菜单时自动只读查一次。
  // 这一页自己发出去的一单不在这里查（send 已经记进 autoChecked）：正在发的时候查不到不说明什么，发完没有答复的 send 自己查
  useEffect(() => {
    if (pending && inMenu && !sending.current && autoChecked.current !== pending.key) void checkPending();
  }, [pending, inMenu, checkPending]);

  // ───────────── 断网存在平板上的单：网通了自动补发（餐厅第 3b 批） ─────────────
  /**
   * 门店系统明确拒绝了补发的那一单：转进「结果待确认」，服务员在那里查回、作废（拒绝也不能断定之前哪一次没有生效，
   * 与原样重提被拒绝一样先作废再下结论）。那一格被占着的先留在存着的单里、标上原因，下一轮再转。
   */
  const handOver = useCallback((q: QueuedOrder, reason: string) => {
    const origin = { storeId: q.storeId, staffId: q.staffId };
    if (savePending({ key: q.key, body: q.body, quantity: q.quantity, createdAt: q.createdAt, refused: reason, origin }) === 'saved') dequeueOrder(q.key);
    else if (q.refused !== reason) markQueuedRefused(q.key, reason);
  }, []);
  const flushing = useRef(false);
  /** 按存下的先后一单一单补发（不带点单密码，ZB20）；连不上、门店系统忙、出错的停下，下一轮原样再发（同一个操作编号只生效一次） */
  const flushQueue = useCallback(async () => {
    if (flushing.current || connectionSnapshot().state === 'offline') return;
    flushing.current = true;
    try {
      for (const q of queuedOrders(staffId, storeId)) {
        if (q.refused) {
          handOver(q, q.refused);
          continue;
        }
        try {
          await api.post<EmenuOrderResult>(orderUrl('/api/emenu/orders', q), q.body);
          dequeueOrder(q.key);
        } catch (error) {
          const later =
            !isRejected(error) ||
            error.status === 401 ||
            error.status === 429 ||
            ['BUSY', 'RATE_LIMITED', 'OVERLOADED', 'BLOB_STORE_UNAVAILABLE', 'EMENU_PENDING_CONTEXT_CHANGED'].includes(error.code);
          if (later) break;
          handOver(q, reasonOf(error).zh);
        }
      }
    } finally {
      flushing.current = false;
    }
  }, [handOver, staffId, storeId]);
  const waiting = queued.length > 0;
  // 每 15 秒一轮；断网、页面在后台不发，网通了、切回来马上发；「结果待确认」那一格空出来也马上转（pending 变了重来）
  useLivePoll(
    async () => {
      if (waiting) await flushQueue();
    },
    [waiting, flushQueue, pending?.key],
    { intervalMs: 15_000 },
  );

  return {
    pending,
    /** 这台平板上有别的门店、别的账号留下的一单 */
    hiddenPending: !!storedPending && !pending,
    queued,
    busy: opCount > 0,
    note,
    setNote,
    send,
    checkPending,
    abandonPending,
    /** 选桌页上点开结果待确认：还没查过的先自动查一次。补发被拒绝转进来的不查：「没有查到」会盖掉为什么没成，服务员要先看到原因 */
    checkOnce: () => {
      if (pending && !pending.refused && !sending.current && autoChecked.current !== pending.key) void checkPending();
    },
  };
}
