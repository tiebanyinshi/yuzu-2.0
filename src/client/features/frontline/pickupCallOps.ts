// 吧台叫号的「结果待确认」（水吧功能变更需求，店主 2026-12-17：叫号次数存下来；AGENTS.md 开发约定，照 rushOps.ts）：
// 每叫一次号带操作编号，发以前存进本机并读回核对（lib/localOps.ts），存不了就不发；
// 没收到结果（超时、断网、5xx）自动原样再发一次，还不确定就留在本机：下一次再叫这一单，原样重提没确认的那一次，
// 不另起编号——服务端同一个编号返回原来的次数，所以回包丢了再按也不会多记。
// 本机存储谁都能改：只认叫号这一种请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号），经办人只列、只重提本人的。

import { UncertainError } from '../../lib/api';
import { createLocalOps } from '../../lib/localOps';
import { uuid } from '../../lib/utils';
import { pickupCallOpLabel, pickupCallUrl } from './pickupCallOpsFormat';

const ops = createLocalOps('yuzu.pickupCallOps.v1', { accept: (op) => pickupCallOpLabel(op) !== null });

/** 叫一次号：这一单本人上一次叫了没确认的，原样重提那一次；否则新起一个编号。返回这张号一共叫了几次 */
export async function sendPickupCall(orderNo: string, staffId: number): Promise<{ calls: number; pickupNo: number }> {
  const url = pickupCallUrl(orderNo);
  const prior = ops.list().find((op) => op.url === url && op.staffId === staffId);
  const key = prior?.key ?? uuid();
  const op = { key, method: 'POST' as const, url, body: { clientKey: key }, summary: '叫号', staffId };
  try {
    return await ops.send<{ calls: number; pickupNo: number }>(op);
  } catch (e) {
    // ops.send 没收到结果时记录留着；原样再发一次（这一次算重提）
    if (!(e instanceof UncertainError)) throw e;
    return ops.send<{ calls: number; pickupNo: number }>(op);
  }
}
