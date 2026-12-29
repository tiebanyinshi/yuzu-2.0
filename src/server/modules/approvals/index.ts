// 审批中心对别的领域开放的函数（docs/CONVENTIONS.md：别的领域只引用这里）
export { approvalBrief, approvalBriefs, approveCurrent, closeApproval, invDocAmount, overBudgetPlan, returnCurrent, submitForApproval, type ActOptions, type ApprovalPlan } from './engine';
export { canViewAll, pendingStuck } from './center';
export { usableApprovers } from './approvers';
