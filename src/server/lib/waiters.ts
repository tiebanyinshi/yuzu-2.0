// 长轮询（lib/long-poll.ts）里等着的请求：有变化时把同一个进程里等着的都叫醒，各自重新查一次；没人叫就到时间自己醒。
// 只放在内存里：没有表、没有锁；进程重启时等着的请求断开，页面自己重连。

export function waiterSet() {
  const waiters = new Set<() => void>();
  return {
    /** 叫醒等着的；醒的那一个把自己从集合里删掉（Set 边遍历边删当前这一项是安全的） */
    wake: (): void => {
      for (const wake of waiters) wake();
    },
    /** 等到被叫醒，或者 ms 毫秒以后（先到先算） */
    wait: (ms: number): Promise<void> =>
      new Promise((resolve) => {
        const done = () => {
          clearTimeout(timer);
          waiters.delete(done);
          resolve();
        };
        const timer = setTimeout(done, Math.max(0, ms));
        waiters.add(done);
      }),
  };
}
