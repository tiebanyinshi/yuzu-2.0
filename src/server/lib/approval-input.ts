// 走审批中心的单据，同意、退回时页面交上来的那几项（v0.7.30）：各单据模块的审批接口都收这一份。
import { z } from 'zod';
import { APPROVAL_MAX_LEVELS } from '@shared/approvals';

/** 写原因的动作（退回、撤回、冲销） */
export const ReasonInput = z.object({ reason: z.string().trim().min(2, '请填写原因（至少 2 个字）').max(200) });

/** 页面看到的审批单与级别：审批单已经变了、走到别的级别时拒绝 */
export const ApprovalFence = z.object({
  requestId: z.number().int().positive().optional(),
  level: z.number().int().min(1).max(APPROVAL_MAX_LEVELS).optional(),
  /** 审批中心的批量同意（记在审批记录上） */
  batch: z.boolean().optional(),
});
/** 同意：可以写意见 */
export const ApproveInput = ApprovalFence.extend({ comment: z.string().trim().max(200, '意见最多 200 个字').default('') });
export const ReturnInput = ReasonInput.extend(ApprovalFence.shape);
