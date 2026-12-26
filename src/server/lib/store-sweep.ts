// 每分钟的任务「各店跑一遍、数数办成了几条」：lib/store-context 的 forEachStore、lib/throttle 的 eachIsolated 加上计数。
// 有一家店、一条出错时别的照跑，全部跑完再把错误抛给任务记日志（这一轮就没有条数）。

import type { Db } from '../db';
import { forEachStore } from './store-context';
import { eachIsolated } from './throttle';

/** 逐条处理、互不耽误，返回办成了几条；run 返回这一条办成没有，或算几条 */
export async function countIsolated<T>(items: Iterable<T>, run: (item: T) => Promise<boolean | number>, name: (item: T) => string): Promise<number> {
  let n = 0;
  await eachIsolated(items, async (item) => (n += Number(await run(item))), name);
  return n;
}

/** 每家启用的门店各跑一次，返回各店加起来办成了几条 */
export async function sumStores(sql: Db, run: () => Promise<number>): Promise<number> {
  let n = 0;
  await forEachStore(sql, async () => {
    n += await run();
  });
  return n;
}
