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
  sleep: (ms: number) => Promise<void>;
  /** 没人叫醒时多久再查一次；可以看刚读到的（到某个时刻一定会变的，提前到那时再查） */
  recheckMs: number | ((value: T, leftMs: number) => number);
}

export async function longPoll<T>(req: FastifyRequest, reply: FastifyReply, o: LongPollOptions<T>): Promise<T> {
  const deadline = Date.now() + o.waitMs;
  let gone = false;
  reply.raw.once('close', () => (gone = true));
  for (;;) {
    const value = await o.read();
    const left = deadline - Date.now();
    if (o.changed(value) || left <= 0 || gone) return value;
    parkRequest(req);
    await o.sleep(Math.min(left, typeof o.recheckMs === 'number' ? o.recheckMs : o.recheckMs(value, left)));
  }
}
