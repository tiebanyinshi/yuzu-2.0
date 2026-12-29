// 同一天结账最终都要锁同一行流水号。用连接之前先让一小批并行核价，其余让出连接给发牌、挂账等。
// 只约束瞬时扎堆，不是正确性锁。慢单占满或排队过多时回到原连接池调度，不新增拒绝、重试或后台执行。
const windows = new WeakMap<object, { active: number; queue: Set<() => void> }>();
const PARALLEL = 4;
const MAX_WAIT_MS = 400;
const MAX_WAITING = 64;

export async function withCashWindow<T>(pool: object, run: () => Promise<T>): Promise<T> {
  let windowState = windows.get(pool);
  if (!windowState) {
    windowState = { active: 0, queue: new Set() };
    windows.set(pool, windowState);
  }
  const slot = windowState;
  if (slot.active >= PARALLEL) {
    if (slot.queue.size >= MAX_WAITING) return run();
    const handedOver = await new Promise<boolean>((resolve) => {
      const wake = () => {
        if (!slot.queue.delete(wake)) return;
        clearTimeout(timer);
        resolve(true);
      };
      const timer = setTimeout(() => {
        if (slot.queue.delete(wake)) resolve(false);
      }, MAX_WAIT_MS);
      slot.queue.add(wake);
    });
    if (!handedOver) return run();
  } else {
    slot.active++;
  }
  try {
    return await run();
  } finally {
    const next = slot.queue.values().next().value;
    if (next) next();
    else slot.active--;
  }
}
