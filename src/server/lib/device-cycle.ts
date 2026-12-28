// 心跳、厨房、杯贴、断网补打依赖前一步的结果。手机派单超时独立，设备出错也要照常检查。
// 两部分串行，共用一个进行中的任务，避免慢库下叠加。停止时先清定时器，再等这一轮收尾。
import { every } from './throttle';

export function deviceCycle(devices: () => Promise<unknown>, dispatch: () => Promise<unknown>, log: (message: string, error: unknown) => void) {
  const due = every(15_000);
  let running: Promise<void> | null = null;
  const run = async () => {
    try {
      await devices();
    } catch (error) {
      log('设备心跳失败，2 秒后重试', error);
    }
    if (!due()) return;
    try {
      await dispatch();
    } catch (error) {
      log('手机派单超时检查失败，下个检查周期重试', error);
    }
  };
  return {
    tick() {
      running ??= run().finally(() => {
        running = null;
      });
    },
    drain: () => running,
  };
}
