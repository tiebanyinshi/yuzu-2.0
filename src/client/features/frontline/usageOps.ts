import type { UsageDetail } from '@shared/usages';
import { useFrontdeskOp } from '../frontdesk/pending';

/** 开台、结束、撤单、改登记的客人：带操作编号，走「结果待确认」。编号记在要开的那一台（spaceId）或那张使用单（usageId）上，别的入口也认得出没处理完的 */
export function useUsageOp(type: 'usage_open' | 'usage_end' | 'usage_cancel' | 'usage_guest', on: { spaceId: number | null } | { usageId: number | null }, staffName: string) {
  return useFrontdeskOp<UsageDetail>({ type, visitId: null, ...on, staffName, pick: (found) => (found.type === type ? found.usage : null) });
}
