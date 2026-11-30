// 失败次数限制（进程内计数）：同一个键（来源 IP、链接码……）一段时间内失败太多次就先拦下；只记失败。
// 原来在柚子饭堂网页的登录里（8.2.47 停用网页后挪到这里）：供应商入口、对账链接、饭堂门口终端还在用。

import { AppError } from './errors';

/** 默认同一个键 10 分钟内最多失败 30 次 */
export class AttemptLimiter {
  private fails = new Map<string, number[]>();
  constructor(
    private max = 30,
    private windowMs = 10 * 60_000,
  ) {}
  private recent(key: string, now: number) {
    return (this.fails.get(key) ?? []).filter((t) => now - t < this.windowMs);
  }
  /** 失败太多次了就拦下（这一次不再试） */
  check(key: string, now = Date.now()) {
    if (this.recent(key, now).length >= this.max) throw new AppError(429, 'TOO_MANY_ATTEMPTS', '试错太多次了，请过 10 分钟再试');
  }
  fail(key: string, now = Date.now()) {
    this.fails.set(key, [...this.recent(key, now), now]);
    if (this.fails.size > 10_000) {
      for (const [k, v] of this.fails) if (!v.some((t) => now - t < this.windowMs)) this.fails.delete(k);
    }
  }
}
