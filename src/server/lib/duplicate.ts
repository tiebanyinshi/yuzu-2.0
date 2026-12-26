import { isUniqueViolation } from '../db';
import type { AppError } from './errors';

type Refusal = () => AppError;

/**
 * 撞了唯一约束时换成给人看的拒绝，别的错误原样往外抛：withTx(…).catch(onDuplicate({ 约束名: () => conflict(…) }))。
 * 只会撞一种、不用分的，直接给一句拒绝。
 */
export const onDuplicate =
  (refusals: Record<string, Refusal> | Refusal) =>
  (error: unknown): never => {
    if (typeof refusals === 'function') {
      if (isUniqueViolation(error)) throw refusals();
    } else for (const [constraint, refusal] of Object.entries(refusals)) if (isUniqueViolation(error, constraint)) throw refusal();
    throw error;
  };
