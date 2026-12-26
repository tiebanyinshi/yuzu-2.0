import { isUniqueViolation } from '../db';

/**
 * 撞上唯一约束时换成说得清的业务错误，别的错照抛；接在写入后面：`await withTx(…).catch(takenAs('rooms_no_uq', () => conflict(…)))`。
 * constraint 写 null 是撞上哪一个唯一约束都算
 */
export const takenAs =
  (constraint: string | null, taken: () => Error) =>
  (error: unknown): never => {
    throw isUniqueViolation(error, constraint ?? undefined) ? taken() : error;
  };
