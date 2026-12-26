// 同一份数据同时被很多页面要（手牌看板、房态、钟房、厨房屏每几秒取一次，千人在线时一秒几十个一样的请求）：合成一次读。
// 只共用「这个请求到了以后」才开始的那次读：正在跑的那次可能在别人刚提交之前就读了库，刚写完就来取的人会看到旧的。
// 所以最多一次在跑、一次在等，后到的都搭等着的那一次，看到的不比自己单独读的旧。
// 只放和人无关的读取（按岗位裁剪在读完以后各自做）；读的时候就按权限裁剪的，名字里带上 accessKey(actor)。
// 结果是同一个对象，用的人不能改它。

import type { Sql } from '../db';
import type { Actor } from './context';
import { currentStoreId } from './store-context';

/** 看得到什么完全一样的人才得到一样的键：角色、岗位、职责和整套权限都算上，不逐项挑用到的权限（漏一项就串给没权限的人） */
export const accessKey = (a: Actor): string => JSON.stringify([a.role, a.position ?? null, [...a.duties].sort(), a.permissions ? [...a.permissions].sort() : null]);

interface Run {
  running: Promise<unknown>;
  next: Promise<unknown> | null;
}
const runs = new WeakMap<Sql, Map<string, Run>>();

/** 合并当前门店同名的读取；read 里要么全在一个快照里读，要么本来就允许各句先后读 */
export function sharedRead<T>(sql: Sql, name: string, read: () => Promise<T>): Promise<T> {
  let byKey = runs.get(sql);
  if (!byKey) runs.set(sql, (byKey = new Map()));
  const key = `${currentStoreId()}:${name}`;
  const table = byKey;
  const start = (): Promise<T> => {
    const run: Run = { running: read(), next: null };
    table.set(key, run);
    const done = () => {
      if (table.get(key) === run && !run.next) table.delete(key);
    };
    run.running.then(done, done);
    return run.running as Promise<T>;
  };
  const current = table.get(key);
  if (!current) return start();
  current.next ??= current.running.then(start, start);
  return current.next as Promise<T>;
}
