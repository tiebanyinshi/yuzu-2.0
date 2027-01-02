// 写操作失败纯弹窗通知（店主 2027-01-02）：
// 平时网络抖动不反复弹横幅打扰员工和客人；一旦用户主动执行的写动作（下单、加项目、结账、充值、上钟、加钟、下钟、呼叫等）
// 因断网、超时、服务器异常或过载/系统忙而没有执行成功，立即弹出明确且不会自动消失的纯弹窗告知结果。

import { useSyncExternalStore } from 'react';
import { connectionSnapshot } from './connection';

export type ActionFailureKind = 'not_sent' | 'uncertain';

export interface ActionFailure {
  id: number;
  /** 业务动作名，例如「下单」「结账」「充值」「加钟」「操作」 */
  action: string;
  /** not_sent：确定未生效（断网没发出去或过载/系统忙拒绝）；uncertain：发出后未收到完整回复，可能已生效 */
  kind: ActionFailureKind;
  /** 弹窗主标题 */
  title: string;
  /** 明确说明是否生效与下一步处理建议 */
  detail: string;
  /** 接口路径（不含查询参数） */
  path: string;
  at: number;
}

export type ActionFailureCause = { type: 'offline' } | { type: 'uncertain'; reason: 'timeout' | 'network' | 'server' } | { type: 'rejected'; code: string; message: string };

export interface ActionFailureOptions {
  /** 是否为「结果待确认」记录的再次原样重提；重提被断网或过载/系统忙拒绝不能排除首次已生效，必须保留不确定口径 */
  pendingRetry?: boolean;
}

/** 后台保活、日志上报、草稿自动保存、登录退出、自动配对与后台查回作废，不触发前景操作失败弹窗 */
const SILENT_WRITE_PATTERNS: readonly RegExp[] = [
  /^\/api\/frontdesk\/presence$/,
  /^\/api\/client-errors$/,
  /^\/api\/auth\/(login|logout)$/,
  /^\/api\/room-terminal\/panel-device\/(enroll|adopt)$/,
  /^\/api\/room-terminal\/guest-massage\/device\/(enroll|adopt)$/,
  /^\/api\/studio\/[^/]+\/draft$/,
  /\/abandon$/,
];

export const NOT_SENT_FAILURE_CODES: ReadonlySet<string> = new Set(['OVERLOADED', 'BUSY', 'RATE_LIMITED', 'BLOB_STORE_UNAVAILABLE']);

function cleanPath(url: string): string {
  const raw = url.split('?')[0] ?? url;
  if (raw.startsWith('http://') || raw.startsWith('https://')) {
    try {
      return new URL(raw).pathname;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function isSilentWriteRequest(method: 'POST' | 'PUT', url: string): boolean {
  const path = cleanPath(url);
  if (method === 'PUT' && path.startsWith('/api/erp/requests/drafts/')) return true;
  return SILENT_WRITE_PATTERNS.some((re) => re.test(path));
}

export function actionLabelOf(url: string): string {
  const path = cleanPath(url);
  if (path === '/api/dining/orders' || path === '/api/emenu/orders' || /^\/api\/dining\/tables\/sessions\/\d+\/orders$/.test(path) || /^\/api\/room-center\/rooms\/[^/]+\/orders$/.test(path)) {
    return '下单';
  }
  if (/^\/api\/(dining|room-center)\/.+\/void$/.test(path)) return '退菜';
  if (/^\/api\/frontdesk\/visits\/\d+\/charges$/.test(path) || /^\/api\/room-center\/rooms\/[^/]+\/(goods|add-item|queue-item)$/.test(path)) return '加项目';
  if (path === '/api/frontdesk/checkout' || /^\/api\/dining\/tables\/sessions\/\d+\/checkout$/.test(path)) return '结账';
  if (path === '/api/frontdesk/checkin') return '发牌登记';
  if (path === '/api/recharges') return '充值';
  if (path === '/api/consumptions') return '会员消费';
  if (path === '/api/clockroom/dispatch') return '派钟';
  if (/^\/api\/room-terminal\/sessions\/\d+\/start$/.test(path)) return '上钟';
  if (/^\/api\/room-terminal\/sessions\/\d+\/extend$/.test(path) || /^\/api\/room-center\/rooms\/[^/]+\/extend$/.test(path)) return '加钟';
  if (/^\/api\/room-terminal\/sessions\/\d+\/finish$/.test(path)) return '下钟';
  if (path === '/api/room-terminal/calls') return '呼叫服务';
  if (path.startsWith('/api/guest-massage/')) return '按摩下单';
  if (path.startsWith('/api/erp/')) return '单据提交';
  return '操作';
}

let seq = 0;
let current: ActionFailure | null = null;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((fn) => fn());
}

/** 根据请求错误构造面向门店员工的纯弹窗提示；非网络/服务可用性类错误返回 null */
export function buildActionFailure(method: 'POST' | 'PUT', url: string, cause: ActionFailureCause, options?: ActionFailureOptions): ActionFailure | null {
  if (isSilentWriteRequest(method, url)) return null;
  if (connectionSnapshot().state === 'upgrading') return null;

  const path = cleanPath(url);
  const action = actionLabelOf(url);
  const pendingRetry = Boolean(options?.pendingRetry);

  if (cause.type === 'offline') {
    if (pendingRetry) {
      return {
        id: ++seq,
        action,
        kind: 'uncertain',
        title: `${action}结果仍未确认，请勿另起一笔`,
        detail: '当前连不上服务器，这次重提没有发出去；但之前提交的那一次仍可能已经生效，请等网络恢复后核对或按原内容重提，不要另起一笔。',
        path,
        at: Date.now(),
      };
    }
    return {
      id: ++seq,
      action,
      kind: 'not_sent',
      title: `${action}未成功（没有发出去）`,
      detail: '当前连不上服务器，这一次没有发出去，不会重复记账；填好或点选的内容还在，网络恢复后可重新提交。',
      path,
      at: Date.now(),
    };
  }

  if (cause.type === 'uncertain') {
    const detail =
      cause.reason === 'server'
        ? '服务器处理异常，这次提交可能已经生效；请先核对或按页面「结果待确认」查回，不要另起一笔。'
        : '网络中断或超时，未收到服务器回复，这次提交可能已经生效；请在页面查回结果或按原内容重试，不要重复操作。';
    return {
      id: ++seq,
      action,
      kind: 'uncertain',
      title: `${action}结果未确认，请勿重复提交`,
      detail,
      path,
      at: Date.now(),
    };
  }

  if (NOT_SENT_FAILURE_CODES.has(cause.code)) {
    if (pendingRetry) {
      return {
        id: ++seq,
        action,
        kind: 'uncertain',
        title: `${action}结果仍未确认，请勿另起一笔`,
        detail: `${cause.message}。这次重提未执行，但不能排除之前那次已经生效；请先核对原单或稍后按原内容重提，不要另起一笔。`,
        path,
        at: Date.now(),
      };
    }
    return {
      id: ++seq,
      action,
      kind: 'not_sent',
      title: `${action}未成功`,
      detail: `${cause.message}。这一次确定没有生效，填的内容还在，稍后可重新提交。`,
      path,
      at: Date.now(),
    };
  }

  return null;
}

export function notifyActionFailure(method: 'POST' | 'PUT', url: string, cause: ActionFailureCause, options?: ActionFailureOptions): void {
  const next = buildActionFailure(method, url, cause, options);
  if (!next) return;
  current = next;
  emit();
}

export function clearActionFailure(): void {
  if (current === null) return;
  current = null;
  emit();
}

export function dismissActionFailure(id?: number): void {
  if (current === null) return;
  if (id !== undefined && current.id !== id) return;
  current = null;
  emit();
}

export const actionFailureSnapshot = (): ActionFailure | null => current;

export function subscribeActionFailure(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function useActionFailure(): ActionFailure | null {
  return useSyncExternalStore(subscribeActionFailure, () => current);
}
