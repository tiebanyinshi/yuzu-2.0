// 业务操作的审计：经办人与来源 IP 都从这次操作的上下文取，各处只写做了什么、对谁、细节，不会漏记是谁、从哪台机器做的。

import type { Db } from '../db';
import { writeAudit, type AuditEntry } from './audit';

/** 以这次操作的经办人、来源 IP 记一条审计（by 给操作上下文，接口里也可以直接给 req）；返回这一条的编号 */
export const auditOp = (db: Db, by: { actor: { id: number }; ip?: string }, entry: Omit<AuditEntry, 'staffId' | 'ip'> & { storeId?: number }): Promise<number> =>
  writeAudit(db, { ...entry, staffId: by.actor.id, ip: by.ip });
