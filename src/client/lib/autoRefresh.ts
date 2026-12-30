// 系统更新以后，页面空闲时自己刷新（店主 2026-12-20「不要每次更新还要人手动点」，docs/STORE_APPS.md 第 5 节，PENDING_DECISIONS AP5、AP6）。
//
// 原来系统更新后只在顶上提示「方便时点刷新」（免得丢没提交的内容）。门店电脑、平板、PWA 与各个外壳一直开着，没人点就一直是旧页面。
// 现在满足下面几条就自己刷新一次，几条里有一条不满足就接着等（顶上的提示照旧在，也能自己点）：
//   1. 服务器上这一版页面的入口和这一页的不一样（connection.ts 的 updated）；同一个新入口只自动刷新一次——刷新后还是旧页（缓存）就不再刷，免得来回刷；
//   2. 最近 IDLE_MS 没人点、没人按键、没滚动；
//   3. 没有打开的窗口（对话框、抽屉、确认框）；
//   4. 光标不在能输入的框里；
//   5. 没有正在发出去、还没回来的写请求（api.ts 的 pendingWrites）；
//   6. 页面上没有人敲过字、还留着内容的输入框（敲过以后清空、关掉或换了页面、输入框不在了才算没有）——没提交的内容不丢；
//   7. 页面上没有 [data-hold-refresh]（个别页面自己要求先别刷）。
// 「结果待确认」的操作在发出去以前已经存进本机（pendingOps 与各页自己的记录），刷新以后照旧查回，不受影响。

import { checkingOnWake, connectionSnapshot, subscribeConnection } from './connection';
import { pendingWrites } from './api';
import { PAGE_ENTRY } from './clientLog';

/** 多久没人碰算空闲（毫秒） */
export const IDLE_MS = 2 * 60_000;
/** 多久看一次（毫秒） */
const CHECK_MS = 15_000;
/** 记下这一页已经为哪个新入口自动刷新过（sessionStorage，只在这个标签页里） */
const TRIED_KEY = 'yuzu.autoRefresh.entry';

export interface RefreshCheck {
  /** 服务器上这一版页面的入口（没更新或不知道时为空） */
  newEntry: string | null;
  /** 这一页的入口 */
  pageEntry: string | null;
  /** 已经为哪个入口自动刷新过 */
  triedEntry: string | null;
  now: number;
  lastActivityAt: number;
  dialogOpen: boolean;
  editingField: boolean;
  writesInFlight: number;
  typedFields: number;
  held: boolean;
}

/** 现在能不能自动刷新：能就返回 null，不能返回原因（给「网络与同步」页与用例看） */
export function refreshBlocker(c: RefreshCheck): string | null {
  if (!c.newEntry || !c.pageEntry || c.newEntry === c.pageEntry) return '页面已是最新';
  if (c.triedEntry === c.newEntry) return '已经自动刷新过一次，还是旧页面（等下次更新或手动刷新）';
  if (c.now - c.lastActivityAt < IDLE_MS) return '有人在用';
  if (c.dialogOpen) return '有打开的窗口';
  if (c.editingField) return '光标在输入框里';
  if (c.writesInFlight > 0) return '有提交还没回来';
  if (c.typedFields > 0) return '有敲过字还没提交的输入框';
  if (c.held) return '页面要求先别刷新';
  return null;
}

const DIALOG_SELECTOR = '[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]';

function isEditable(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return !el.disabled;
  if (el instanceof HTMLInputElement) return !el.disabled && !el.readOnly && !['button', 'submit', 'reset', 'checkbox', 'radio', 'range', 'color', 'file', 'hidden', 'image'].includes(el.type);
  return el instanceof HTMLElement && el.isContentEditable;
}

const hasContent = (el: Element) =>
  el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement ? el.value.trim() !== '' : el instanceof HTMLElement && el.isContentEditable ? (el.textContent ?? '').trim() !== '' : false;

let started = false;

/** 在 main.tsx 里开一次 */
export function startAutoRefresh(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  let lastActivityAt = Date.now();
  /** 人敲过字的输入框（读卡器的键盘模式也算敲字：读完一般会清空） */
  const typed = new Set<Element>();
  const touch = () => {
    lastActivityAt = Date.now();
  };
  for (const type of ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const) window.addEventListener(type, touch, { capture: true, passive: true });
  document.addEventListener(
    'input',
    (event) => {
      const target = event.target;
      if (event.isTrusted && target instanceof Element && isEditable(target)) typed.add(target);
    },
    { capture: true },
  );

  const tried = (): string | null => {
    try {
      return sessionStorage.getItem(TRIED_KEY);
    } catch {
      return null;
    }
  };

  const check = () => {
    const snap = connectionSnapshot();
    if (snap.state !== 'online' || checkingOnWake() || !snap.updated) return;
    // 换了页面不整个清掉（发现更新以前换的页面，这一页敲的字也在里面，PR #901 审查 P1）：上一页的输入框已经不在页面上，按 isConnected 去掉
    for (const el of typed) if (!el.isConnected || !hasContent(el)) typed.delete(el);
    const newEntry = snap.server?.client ?? null;
    const blocker = refreshBlocker({
      newEntry,
      pageEntry: PAGE_ENTRY,
      triedEntry: tried(),
      now: Date.now(),
      lastActivityAt,
      dialogOpen: document.querySelector(DIALOG_SELECTOR) !== null,
      editingField: isEditable(document.activeElement),
      writesInFlight: pendingWrites(),
      typedFields: typed.size,
      held: document.querySelector('[data-hold-refresh]') !== null,
    });
    if (blocker !== null || !newEntry) return;
    try {
      sessionStorage.setItem(TRIED_KEY, newEntry);
    } catch {
      // 记不下来就不自动刷新：不然缓存给回旧页时会来回刷
      return;
    }
    window.location.reload();
  };

  setInterval(check, CHECK_MS);
  // 刚发现更新时也看一次（已经空闲了就不用再等一轮）
  subscribeConnection(check);
}
