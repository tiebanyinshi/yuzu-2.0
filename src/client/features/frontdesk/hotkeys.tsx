// 打单（8.1.44）：新版发卡台、收银台共用。
// 原来两个台的一键快捷键（8.2.1 的 DESK_HOTKEYS、选手牌、快捷键一览、组合同行框）跟着旧版两个台在 8.3.23 删了（店主 2026-12-03 QM9）；
// 新版两个台的键在 frontline/issueDeskModel.ts、cashierDeskModel.ts。

import type { VisitDetail } from '@shared/frontdesk';

/** 打单（8.1.44）：这位客人与同组在店的手牌一起打一张预结单，新窗口打开、读到数据自动调出打印；被浏览器拦下返回 false */
export function openPrebill(visit: VisitDetail, only?: number[]): boolean {
  return !!window.open(prebillUrl(visit, only), '_blank', PRINT_POPUP);
}

const PRINT_POPUP = 'popup,width=420,height=760';

/** 预结单的打印页地址；only：收银台按这次勾了结的那几张打（8.3.27 I04 打单并锁单） */
export function prebillUrl(visit: VisitDetail, only?: number[]): string {
  const mates = visit.group?.mates.filter((m) => m.status === 'open').map((m) => m.visitId) ?? [];
  const ids = only?.length ? only : mates.length ? mates : [visit.id];
  return `/print/prebill/${ids.join(',')}?auto=1`;
}

/**
 * 先占一个空白打印窗口（8.3.27 打单并锁单）：浏览器只在按键当下放行弹窗，所以先同步开一个空白的，
 * 等锁单成功了再让它去读账单、打印（锁单失败就关掉，不打）。被拦下返回 null
 */
export function reservePrintWindow(): Window | null {
  const win = window.open('', '_blank', PRINT_POPUP);
  if (win) {
    win.document.title = '预结单';
    win.document.body.textContent = '正在锁单，锁好后自动打印…';
  }
  return win;
}
