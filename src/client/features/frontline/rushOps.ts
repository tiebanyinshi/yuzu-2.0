// 催菜的「结果待确认」（菜品 SKU 表第 2 批 2c 审查修正，#599 Codex 审查；AGENTS.md 开发约定）：
// 厨房屏关着时催菜会在档口补打一张「催单」小单，回包丢了、服务员再点一次，以前会多记一次、多打一张。
// 现在每一次催菜带操作编号，发以前存进本机并读回核对（lib/localOps.ts），存不了就不发；
// 没收到结果（超时、断网、5xx）自动原样再发一次，还不确定就留在本机：下一次再点这道菜的「催」，原样重提没确认的那一次，
// 不另起编号——服务端同一个编号返回原来的结果（已经催上的不再打一张），所以点几次都不会多打。
// 本机存储谁都能改：只认催菜这一种请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号），经办人只列、只重提本人的。

import { UncertainError } from '../../lib/api';
import { createLocalOps } from '../../lib/localOps';
import { uuid } from '../../lib/utils';
import { rushOpLabel } from './rushOpsFormat';

const ops = createLocalOps('yuzu.rushOps.v1', { accept: (op) => rushOpLabel(op) !== null });

/**
 * 发一次只带操作编号的写操作（催菜、叫号）：本人上一次发了没确认的，原样重提那一次；否则新起一个编号。
 * 没收到结果时记录留着，原样再发一次（这一次算重提）
 */
export async function sendKeyed<T>(list: typeof ops, url: string, summary: string, staffId: number): Promise<T> {
  const prior = list.list().find((op) => op.url === url && op.staffId === staffId);
  const key = prior?.key ?? uuid();
  const op = { key, method: 'POST' as const, url, body: { clientKey: key }, summary, staffId };
  try {
    return await list.send<T>(op);
  } catch (e) {
    if (!(e instanceof UncertainError)) throw e;
    return list.send<T>(op);
  }
}

/** 催一道菜 */
export const sendRush = <T>(kitchenItemId: number, staffId: number) => sendKeyed<T>(ops, `/api/dining/items/${kitchenItemId}/rush`, '催菜', staffId);
