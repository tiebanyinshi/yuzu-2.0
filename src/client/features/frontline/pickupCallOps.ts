// 吧台叫号的「结果待确认」（水吧功能变更需求，店主 2026-12-17：叫号次数存下来；AGENTS.md 开发约定，照 rushOps.ts）：
// 每叫一次号带操作编号，发以前存进本机并读回核对（lib/localOps.ts），存不了就不发；
// 没收到结果（超时、断网、5xx）自动原样再发一次，还不确定就留在本机：下一次再叫这一单，原样重提没确认的那一次，
// 不另起编号——服务端同一个编号返回原来的次数，所以回包丢了再按也不会多记。
// 本机存储谁都能改：只认叫号这一种请求的封闭格式（地址、方法、字段都对得上，操作编号就是记录的编号），经办人只列、只重提本人的。

import { createLocalOps } from '../../lib/localOps';
import { pickupCallOpLabel, pickupCallUrl } from './pickupCallOpsFormat';
import { sendKeyed } from './rushOps';

const ops = createLocalOps('yuzu.pickupCallOps.v1', { accept: (op) => pickupCallOpLabel(op) !== null });

/** 叫一次号：返回这张号一共叫了几次 */
export const sendPickupCall = (orderNo: string, staffId: number) => sendKeyed<{ calls: number; pickupNo: number }>(ops, pickupCallUrl(orderNo), '叫号', staffId);
