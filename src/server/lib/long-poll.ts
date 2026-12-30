// 长轮询：页面带着手上的版本来，没变就在这里等，变了或到时间再回。
// 等的时候不占「同时在处理的请求」名额（lib/protect.ts）：几百个页面都开着呼叫弹窗时，光是等着的就会把名额占满，别的请求全被拒掉。

import type { FastifyReply, FastifyRequest } from 'fastify';
import { parkRequest } from './protect';

export interface LongPollOptions<T> {
  /** 最多等多久；0 = 不等，马上回 */
  waitMs: number;
  read: () => Promise<T>;
  /** 和页面手上的不一样了，可以回了 */
  changed: (value: T) => boolean;
  /** 等到被叫醒，或者过了这么多毫秒 */
  sleep: (ms: number, signal: AbortSignal) => Promise<void>;
  /** 没人叫醒时多久再查一次；可以看刚读到的（到某个时刻一定会变的，提前到那时再查） */
  recheckMs: number | ((value: T, leftMs: number) => number);
}

/** 客户端已断开就返回 undefined，不再查库和组装回复。在途的读取可能有其他页面共用，让它正常结束。 */
export async function longPoll<T>(req: FastifyRequest, reply: FastifyReply, o: LongPollOptions<T>): Promise<T | undefined> {
  const deadline = Date.now() + o.waitMs;
  const controller = new AbortController();
  const close = () => controller.abort();
  const gone = () => controller.signal.aborted || reply.raw.destroyed;
  reply.raw.once('close', close);
  try {
    while (!gone()) {
      const value = await o.read();
      if (gone()) return;
      const left = deadline - Date.now();
      if (o.changed(value) || left <= 0) return value;
      parkRequest(req);
      await o.sleep(Math.min(left, typeof o.recheckMs === 'number' ? o.recheckMs : o.recheckMs(value, left)), controller.signal);
    }
  } finally {
    reply.raw.off('close', close);
  }
}
