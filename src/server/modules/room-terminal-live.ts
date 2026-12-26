// 包房终端呼叫的「立刻通知」（技师需求汇总·功能优化 1 第 2 条，docs/TECH_1213.md 第 3 节，TO3）：
// 康美养生页要在 0.5 秒内弹出「××房呼叫服务顾问」。页面用长轮询（GET /api/room-terminals/calls/live）：
// 服务端拿到的版本与页面带来的一样就在这里等，建呼叫、改呼叫状态的事务提交以后 wakeCallWatchers() 把同一个进程里等着的都叫醒，
// 各自重新查一次本店的呼叫（叫醒不分门店：醒了的只是多查一次）。另起的进程叫不醒，靠每隔 LIVE_RECHECK_MS 再查一次兜底。

import { waiterSet } from '../lib/waiters';

/** 长轮询里多久再查一次库（别的进程建的呼叫叫不醒这里） */
export const LIVE_RECHECK_MS = 2_000;

const calls = waiterSet();

/** 呼叫有变化（新呼叫、响应、完成、取消）：叫醒同一个进程里等着的长轮询 */
export const wakeCallWatchers = calls.wake;

/** 等到被叫醒，或者 ms 毫秒以后（先到先算） */
export const waitForCallChange = calls.wait;
