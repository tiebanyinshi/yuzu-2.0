// 「每分钟被调一次、隔一阵才真跑一次」的节流（8.1.48 后端评估，docs/BACKEND_REVIEW_V8148.md 第 4 节）：
// 原来每个任务各写一个模块级的 lastRun 变量与同样的比较，收成这一个。按进程计时（重启后第一次照跑）；
// 几个进程同时跑时靠各任务自己的去重键兜底，与以往一样。

/** every(ms)(now)：距上次放行满 ms 才放行（第一次总放行）并记下这一次 */
export function every(ms: number): (now?: number) => boolean {
  let last = -Infinity;
  return (now = Date.now()) => {
    if (now - last < ms) return false;
    last = now;
    return true;
  };
}

/**
 * 每分钟的任务逐条处理（验收 v8.4.56 双店对照：一家店的自动上钟一直写不进去，排在它后面的店每分钟都被跳过）：
 * 一条（一家店、一张单）一直失败不耽误后面的——每条照跑，全部跑完再把错误抛给任务记日志。
 * 只有一条出错原样抛；几条出错合成一个，消息里带 name 给的名字。
 * 只用在各条互不依赖的地方；要按先后、前一条没成后面就不能做的（排队派钟这类）不要用
 */
export async function eachIsolated<T>(items: Iterable<T>, fn: (item: T) => Promise<unknown>, name: (item: T) => string): Promise<void> {
  const failures: { name: string; error: unknown }[] = [];
  for (const item of items) {
    try {
      await fn(item);
    } catch (error) {
      failures.push({ name: name(item), error });
    }
  }
  if (failures.length === 1) throw failures[0]!.error;
  if (failures.length > 1) {
    const text = failures.map((f) => `${f.name}：${f.error instanceof Error ? f.error.message : String(f.error)}`).join('；');
    throw new AggregateError(
      failures.map((f) => f.error),
      `${failures.length} 处出错：${text}`,
    );
  }
}
