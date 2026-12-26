// 12。审批代理只附着一条原授权，不能用代理再授权，也不进入 rolesOf / 执行岗 / 知会名单。
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { GfRole, SeatContext, ApprovalProxy } from '@shared/govflow';
import { recusedOf } from '@shared/govflow';
import type { ProxyView } from '@shared/govflow-control';
import { guard } from '../../auth/guard';
import type { Db, Tx } from '../../db';
import type { Deps } from '../../lib/context';
import { writeAudit } from '../../lib/audit';
import { conflict, forbidden, unprocessable } from '../../lib/errors';
import { erpOpAbandoned } from '../erp-ops';
import { hashRequest } from '../../lib/idempotency';
import { lockOpKey, assertNotFenced } from '../../lib/fences';
import { withTx } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { NOT_EMPLOYEE_ROLES } from '../../lib/employee-roles';

const agentRoles = ['finance_reviewer', 'legal', 'finance_chief', 'cfo', 'entity_head', 'chairman', 'business_gm', 'supply_chain_head', 'hr'];
const keyFields = { clientKey: z.uuid(), reason: z.string().trim().min(2).max(200) };
const Operation = z.discriminatedUnion('action', [
  z.object({ ...keyFields, action: z.literal('grant'), memberId: z.number().int().positive(), agentId: z.number().int().positive(), validFrom: z.iso.date(), validUntil: z.iso.date() }),
  z.object({ ...keyFields, action: z.literal('revoke'), id: z.number().int().positive() }),
]);
type Operation = z.infer<typeof Operation>;

async function list(db: Db): Promise<ProxyView[]> {
  return db<ProxyView[]>`SELECT p.id,p.member_id,p.agent_id,s.display_name AS principal,a.display_name AS agent,
    p.valid_from::text AS valid_from,p.valid_until::text AS valid_until,p.reason,p.revoked_at IS NOT NULL AS revoked
    FROM gf_role_proxies p JOIN gf_role_members m ON m.id=p.member_id JOIN staff s ON s.id=m.staff_id JOIN staff a ON a.id=p.agent_id
    ORDER BY p.id DESC`;
}

async function change(tx: Tx, op: Operation, actorId: number, day: string) {
  await lockOpKey(tx, op.clientKey);
  const [old] = await tx`SELECT *,valid_from::text AS first_day,valid_until::text AS last_day FROM gf_role_proxies WHERE client_key=${op.clientKey} OR revoke_key=${op.clientKey}`;
  if (old) {
    const same =
      op.action === 'grant'
        ? old.clientKey === op.clientKey &&
          Number(old.createdBy) === actorId &&
          Number(old.memberId) === op.memberId &&
          Number(old.agentId) === op.agentId &&
          old.firstDay === op.validFrom &&
          old.lastDay === op.validUntil &&
          old.reason === op.reason
        : old.revokeKey === op.clientKey && Number(old.revokedBy) === actorId && Number(old.id) === op.id && old.revokeReason === op.reason;
    if (!same) throw conflict('IDEMPOTENCY_CONFLICT', '操作编号已用于其他授权');
    return;
  }
  await assertNotFenced(tx, op.clientKey, 'gf_act', erpOpAbandoned);
  if ((await tx`SELECT 1 FROM gf_flow_actions WHERE client_key=${op.clientKey} UNION ALL SELECT 1 FROM idempotency_keys WHERE key=${op.clientKey}`).length)
    throw conflict('IDEMPOTENCY_CONFLICT', '操作编号已使用');
  // 登记时按同一把锁检查重叠区间，禁止串授或循环。审批时先锁单据再共享读取授权。
  await tx`SELECT pg_advisory_xact_lock(hashtextextended('gf_proxy_config',0))`;
  let id: number;
  if (op.action === 'revoke') {
    const [removed] = await tx`UPDATE gf_role_proxies SET revoked_at=now(),revoked_by=${actorId},revoke_reason=${op.reason},revoke_key=${op.clientKey}
      WHERE id=${op.id} AND revoked_at IS NULL RETURNING id`;
    if (!removed) throw conflict('GF_PROXY_GONE', '代理已撤销或不存在');
    id = op.id;
  } else {
    if (op.agentId === actorId) throw forbidden('授权管理员不能把审批代理授给自己');
    if (op.validUntil < day || op.validUntil < op.validFrom) throw unprocessable('GF_PROXY_DATE', '代理到期日不能早于开始日或今天');
    const [grant] = await tx`SELECT m.staff_id,m.role FROM gf_role_members m JOIN staff s ON s.id=m.staff_id JOIN staff a ON a.id=${op.agentId}
      WHERE m.id=${op.memberId} AND m.revoked_at IS NULL AND s.active AND a.active AND NOT a.system AND a.role<>ALL(${NOT_EMPLOYEE_ROLES})
        AND (m.position IS NULL OR s.position=m.position) AND (m.valid_from IS NULL OR m.valid_from<=${op.validFrom}::date)
        AND (m.valid_until IS NULL OR m.valid_until>=${op.validUntil}::date) FOR SHARE OF m,s,a`;
    if (!grant || !agentRoles.includes(String(grant.role))) throw unprocessable('GF_PROXY_SCOPE', '须选择在用员工和可代理的直接审批岗，期限不能超出原授权');
    const principal = Number(grant.staffId);
    if (principal === op.agentId) throw unprocessable('GF_PROXY_LOOP', '本人不能代理本人');
    const [overlap] = await tx`SELECT 1 FROM gf_role_proxies p JOIN gf_role_members m ON m.id=p.member_id
      WHERE p.revoked_at IS NULL AND m.revoked_at IS NULL AND p.valid_from<=${op.validUntil}::date AND p.valid_until>=${op.validFrom}::date
      AND (p.member_id=${op.memberId} OR m.staff_id=${op.agentId} OR p.agent_id=${principal} OR (p.agent_id=${op.agentId} AND m.role=${grant.role})) LIMIT 1`;
    if (overlap) throw conflict('GF_PROXY_LOOP', '同一时间不能重复代理、转授或循环代理');
    const [r] = await tx`INSERT INTO gf_role_proxies(member_id,agent_id,valid_from,valid_until,reason,created_by,client_key)
      VALUES(${op.memberId},${op.agentId},${op.validFrom},${op.validUntil},${op.reason},${actorId},${op.clientKey}) RETURNING id`;
    id = Number(r!.id);
  }
  await tx`INSERT INTO idempotency_keys(key,op_type,request_hash,ref_id,staff_id) VALUES(${op.clientKey},'gf_act',${hashRequest(op)},${id},${actorId})`;
  await writeAudit(tx, { staffId: actorId, action: 'gf_role', targetType: 'gf_role_proxy', targetId: id, detail: op });
}
export function registerProxyRoutes(app: FastifyInstance, deps: Deps, today: () => string) {
  const preHandler = guard('gf.roles');
  app.get('/api/gf/proxies', { preHandler }, () => list(deps.sql));
  app.post('/api/gf/proxies', { preHandler }, async (req) => {
    const op = parse(Operation, req.body);
    await withTx(deps.sql, async (tx) => {
      await change(tx, op, req.actor.id, today());
    });
    return list(deps.sql);
  });
}

export async function withProxies(db: Db, ctx: SeatContext, scope: { entityId: number | null; departmentId: number | null }, day: string): Promise<SeatContext> {
  const rows = await db<(ApprovalProxy & { role: GfRole })[]>`
    SELECT p.id,m.role,m.staff_id AS principal_id,p.agent_id,p.valid_until::text AS valid_until
    FROM gf_role_proxies p JOIN gf_role_members m ON m.id=p.member_id JOIN staff s ON s.id=m.staff_id JOIN staff a ON a.id=p.agent_id
    WHERE p.revoked_at IS NULL AND ${day}::date BETWEEN p.valid_from AND p.valid_until
      AND m.revoked_at IS NULL AND s.active AND a.active AND NOT a.system AND a.role<>ALL(${NOT_EMPLOYEE_ROLES})
      AND (m.valid_from IS NULL OR m.valid_from<=${day}::date) AND (m.valid_until IS NULL OR m.valid_until>=${day}::date)
      AND (m.position IS NULL OR s.position=m.position) AND (m.entity_id IS NULL OR m.entity_id=${scope.entityId})
      AND (m.department_id IS NULL OR m.department_id=${scope.departmentId}) ORDER BY p.id FOR SHARE OF p,m,s,a`;
  const blocked = recusedOf(ctx);
  const proxies: ApprovalProxy[] = [];
  const members = { ...ctx.members };
  for (const r of rows) {
    const principalId = Number(r.principalId),
      agentId = Number(r.agentId);
    if (!agentRoles.includes(r.role) || blocked.has(principalId) || blocked.has(agentId) || !ctx.members[r.role]?.includes(principalId) || members[r.role]?.includes(agentId)) continue;
    proxies.push({ ...r, id: Number(r.id), principalId, agentId });
    members[r.role] = [...members[r.role]!, agentId];
  }
  return { ...ctx, members, proxies };
}
