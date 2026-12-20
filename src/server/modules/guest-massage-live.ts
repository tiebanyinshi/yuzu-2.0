// 对客按摩双 APK（包房按摩 / 休息按摩）双向实时通知（店主 2026-12-19 方式 C + 2026-12-20 钟房 0.5 秒同步）：
//   1) 康美侧（waiters）：GET /api/guest-massage/orders/live，APK 下单/加钟或康美排房/取消事务提交后 0.5 秒内唤醒康美弹窗；
//   2) 对客屏侧（catalogWaiters）：GET /api/room-terminal/guest-massage/live，钟房任何上下牌、上下钟、加钟、暂停/恢复、
//      换技师、排班/班次变更或项目改价发生时，通过短延时双脉冲合并唤醒（+60ms 与 +260ms，确保事务提交后立即可见且不风暴），
//      实现 ≤ 0.5 秒自动实时刷新，无需人工刷新；跨进程或 10 分钟开班窗口边界由每 400ms 轻量指纹兜底。

export const GUEST_MASSAGE_LIVE_RECHECK_MS = 2_000;
export const GUEST_MASSAGE_CATALOG_RECHECK_MS = 2_000;

const waiters = new Set<() => void>();
const catalogWaiters = new Set<() => void>();
let pulseFast: ReturnType<typeof setTimeout> | null = null;
let pulseAfter: ReturnType<typeof setTimeout> | null = null;

/** 对客按摩订单有变化（新单、加钟、确认、已排房、取消）：立即叫醒所有等待中的康美长轮询 */
export function wakeGuestMassageWatchers(): void {
  for (const wake of waiters) wake();
}

/** 等到康美侧订单被叫醒，或 ms 毫秒超时（先到先返） */
export function waitForGuestMassageChange(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      waiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    waiters.add(done);
  });
}

function flushCatalogWaiters(): void {
  for (const wake of catalogWaiters) wake();
}

/**
 * 钟房技师状态/上下钟/班次排班/项目价格有变化：立即排定合并双脉冲唤醒（60ms + 260ms），
 * 即使在事务提交前由 logEvent 触发，提交后 0.3 秒内也必然唤醒全部对客按摩 APK 长轮询。
 */
export function wakeGuestMassageCatalogWatchers(): void {
  if (!pulseFast) {
    pulseFast = setTimeout(() => {
      pulseFast = null;
      flushCatalogWaiters();
    }, 60);
    pulseFast.unref?.();
  }
  if (!pulseAfter) {
    pulseAfter = setTimeout(() => {
      pulseAfter = null;
      flushCatalogWaiters();
    }, 260);
    pulseAfter.unref?.();
  }
}

/** 等到钟房技师/价目目录被叫醒，或 ms 毫秒超时（先到先返） */
export function waitForGuestMassageCatalogChange(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      catalogWaiters.delete(done);
      resolve();
    };
    const timer = setTimeout(done, Math.max(0, ms));
    catalogWaiters.add(done);
  });
}
