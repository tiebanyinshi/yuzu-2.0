import { z } from 'zod';
import type { FastifyInstance } from 'fastify';
import { netcafeArguments, netcafeExecutable, type GameEntry, type MachineRow, type NetcafeView } from '@shared/netcafe-games';
import { readSnapshot, type Db, type Tx } from '../db';
import { guard } from '../auth/guard';
import { resolveStaffActor } from '../auth/session';
import { can } from '@shared/permissions';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { AppError, conflict, forbidden, notFound, unprocessable } from '../lib/errors';
import { writeAudit } from '../lib/audit';
import { hashRequest } from '../lib/idempotency';
import { sniffImage } from '../lib/image-type';
import { hashedRef, submitOnce } from '../lib/op-keys';
import { dateSchema, parse } from '../lib/validate';
import { pairedHash, pairDemo } from './netcafe-pair';
import { loadUsageRules } from './usages';

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const binding = z.object({ id, bindingVersion: id, spaceId: id.nullable(), clientKey: z.uuid() }).strict();
const game = z
  .object({
    id: id.optional(),
    version: z.number().int().min(0),
    clientKey: z.uuid(),
    name: z.string().trim().min(1).max(100),
    category: z.string().trim().min(1).max(40),
    cover: z.string().max(131072),
    executable: z
      .string()
      .trim()
      .transform((v) => v.replaceAll('\\', '/'))
      .refine(netcafeExecutable, '请填写游戏目录内的相对程序路径，例如 Games/Play.exe'),
    launchArgs: z.array(z.string()).max(32).refine(netcafeArguments, '请逐个填写简短的游戏参数，不支持命令或路径'),
    sortOrder: z.number().int().min(0).max(99999),
    active: z.boolean(),
    recommended: z.boolean(),
  })
  .strict();

export function enabledStore(deps: Deps) {
  const site = deps.config.netcafe;
  if (!site || !['dev', 'test', 'demo'].includes(deps.config.instance)) throw notFound('此实例未启用网吧联测');
  return site;
}

// 检测、菜单显示与实际下机用同一套规则。写入时仍重新核对，不复用上次检测的结果。
export async function netcafeOperator(db: Db, deps: Deps) {
  const site = enabledStore(deps);
  if (site.storeId !== currentStoreId()) return null;
  // 只在默认演示联测借用种子前台。显式配置的场地沿用原经办规则，不猜员工编号。
  const useSeed = !site.operatorId && deps.config.instance === 'demo' && site.siteHash === null;
  const operator = useSeed ? (await db<{ id: number }[]>`SELECT id FROM staff WHERE username='xiaozhou' AND role='clerk' AND active`)[0]?.id : site.operatorId;
  if (!operator) return null;
  const resolved = await resolveStaffActor(db, operator, site.storeId);
  const actor = resolved?.actor;
  if (
    !actor ||
    (useSeed && (actor.username !== 'xiaozhou' || actor.role !== 'clerk')) ||
    !resolved?.storeIds.includes(site.storeId) ||
    actor.role === 'owner' ||
    actor.mustChangePassword ||
    actor.needsPosition ||
    !can(actor, 'room.operate')
  )
    return null;
  return actor;
}

function assertAdminStore(deps: Deps) {
  const site = enabledStore(deps);
  if (site.storeId !== currentStoreId()) throw notFound('本店未启用网吧联测');
  return site;
}

export async function gameList(db: Db, deps: Deps, activeOnly: boolean, now: Date): Promise<GameEntry[]> {
  const store = currentStoreId();
  // 按店内时区的自然日统计，不随服务器进程的时区变化。
  const day = db`date_trunc('day', ${now.toISOString()}::timestamptz AT TIME ZONE ${deps.config.timezone})`;
  return db<GameEntry[]>`SELECT g.id,g.name,g.category,g.cover,g.executable,g.launch_args,g.sort_order,
    g.recommended,g.version,g.active,coalesce(l.n,0)::int AS launches
    FROM netcafe_games g LEFT JOIN (
      SELECT game_id,count(*) AS n FROM netcafe_game_launches
      WHERE store_id=${store} AND launched_at >= (${day} AT TIME ZONE ${deps.config.timezone})
        AND launched_at < ((${day} + interval '1 day') AT TIME ZONE ${deps.config.timezone}) GROUP BY game_id
    ) l ON l.game_id=g.id
    WHERE g.store_id=${store} AND (${!activeOnly} OR g.active)
    ORDER BY g.sort_order,g.id`;
}

export async function netcafeView(deps: Deps): Promise<NetcafeView> {
  const site = assertAdminStore(deps);
  return readSnapshot(deps.sql, async (tx) => {
    const now = new Date();
    const machines = await tx<MachineRow[]>`SELECT id,hostname,mac,shell_version,last_ip,last_seen_at,last_state,conflict_at,space_id,binding_version,installed_games
      FROM netcafe_machines WHERE store_id=${site.storeId} ORDER BY hostname,id`;
    const types = (await loadUsageRules(tx)).leisureTypes ?? [];
    const spaces = !types.length
      ? []
      : await tx<NetcafeView['spaces']>`
      SELECT s.id,s.code,s.business_type,EXISTS(SELECT 1 FROM space_usages u WHERE u.space_id=s.id AND u.store_id=s.store_id AND u.status='open') AS occupied
      FROM spaces s WHERE s.store_id=${site.storeId} AND s.active AND s.sellable AND s.business_type IN ${tx(types)} ORDER BY s.code`;
    return {
      features: site.features ?? [],
      pairing: (await pairedHash(tx, deps.config.instance, site)) ? 'ready' : machines.length ? 'restore' : 'waiting',
      machines: machines.map((m) => ({ ...m, installedGames: m.installedGames?.map(Number) ?? null })),
      spaces,
      serverTime: now.toISOString(),
      endEnabled: !!(await netcafeOperator(tx, deps)),
      games: await gameList(tx, deps, false, now),
    };
  });
}

async function record(tx: Tx, ctx: OpContext, kind: string, ref: number, detail: Record<string, unknown>) {
  await writeAudit(tx, { staffId: ctx.actor.id, ip: ctx.ip, action: 'settings_updated', targetType: kind, targetId: ref, detail });
}

async function editOnce(deps: Deps, ctx: OpContext, kind: 'machine' | 'game', body: { clientKey: string }, apply: (tx: Tx) => Promise<number>) {
  const store = currentStoreId();
  const key = body.clientKey;
  const hash = hashRequest({ kind, staffId: ctx.actor.id, body });
  const find = (db: Db) =>
    hashedRef(
      db<{ id: number; requestHash: string }[]>`SELECT coalesce(machine_id,game_id) AS id,request_hash FROM netcafe_admin_ops WHERE store_id=${store} AND client_key=${key}`,
      hash,
      '此操作编号已用于另一笔变更，请核对资料',
    );
  const { id } = await submitOnce(deps.sql, { key, type: null, find }, async (tx) => {
    const ref = await apply(tx);
    await tx`INSERT INTO netcafe_admin_ops(store_id,client_key,request_hash,machine_id,game_id) VALUES (${store},${key},${hash},${kind === 'machine' ? ref : null},${kind === 'game' ? ref : null})`;
    return ref;
  });
  return { id };
}

export async function bindMachine(deps: Deps, raw: unknown, ctx: OpContext) {
  const site = assertAdminStore(deps);
  const b = parse(binding, raw);
  return editOnce(deps, ctx, 'machine', b, async (tx) => {
    const [m] = await tx<{ spaceId: number | null; bindingVersion: number; hostname: string }[]>`
      SELECT space_id,binding_version,hostname FROM netcafe_machines WHERE id=${b.id} AND store_id=${site.storeId} FOR NO KEY UPDATE`;
    if (!m) throw notFound('没有这台电脑');
    if (m.bindingVersion !== b.bindingVersion) throw conflict('NETCAFE_CHANGED', '绑定已改变，请刷新后核对');
    if (m.spaceId !== null && b.spaceId !== null) throw conflict('NETCAFE_BOUND', '请先解绑原台位');
    const spaceId = b.spaceId ?? m.spaceId;
    if (spaceId === null) return b.id;
    const [s] = await tx<{ code: string; businessType: string; active: boolean; sellable: boolean }[]>`
      SELECT code,business_type,active,sellable FROM spaces WHERE id=${spaceId} AND store_id=${site.storeId} FOR UPDATE`;
    if (!s) throw notFound('本店没有这个台位');
    if (b.spaceId !== null) {
      if (!s.active || !s.sellable || !(await loadUsageRules(tx)).leisureTypes?.includes(s.businessType)) throw unprocessable('NETCAFE_SPACE', '请选在用的休闲娱乐台位');
      const [other] = await tx`SELECT 1 FROM netcafe_machines WHERE space_id=${spaceId} AND store_id=${site.storeId}`;
      if (other) throw conflict('NETCAFE_BOUND', '台位已被其他电脑绑定');
    }
    const [busy] = await tx`SELECT 1 FROM space_usages u WHERE u.store_id=${site.storeId} AND u.status='open' AND
      (u.space_id=${spaceId} OR EXISTS(SELECT 1 FROM netcafe_requests r WHERE r.store_id=u.store_id AND r.usage_id=u.id AND r.target_space_id=${spaceId} AND r.status IN ('accepted','done')))`;
    if (busy) throw conflict('NETCAFE_BUSY', '台位正在计时，请由员工结束后再变更绑定');
    await tx`UPDATE netcafe_machines SET space_id=${b.spaceId},bound_by=${b.spaceId === null ? null : ctx.actor.id},
      bound_at=${b.spaceId === null ? null : new Date()},binding_version=binding_version+1
      WHERE id=${b.id} AND store_id=${site.storeId}`;
    await record(tx, ctx, 'netcafe_machine', b.id, { op: b.spaceId === null ? '解绑' : '绑定', hostname: m.hostname, space: s.code, clientKey: b.clientKey });
    return b.id;
  });
}

export async function saveGame(deps: Deps, raw: unknown, ctx: OpContext) {
  const site = assertAdminStore(deps);
  const g = parse(game, raw);
  if (g.cover) {
    const match = /^data:(image\/(?:jpeg|png|webp));base64,([\w+/]+=*)$/.exec(g.cover);
    if (!match || sniffImage(Buffer.from(match[2]!, 'base64')) !== match[1]) throw new AppError(400, 'NETCAFE_COVER', '封面请用 JPEG、PNG 或 WebP 图片');
  }
  return editOnce(deps, ctx, 'game', g, async (tx) => {
    const [old] = g.id ? await tx<{ id: number; version: number }[]>`SELECT id,version FROM netcafe_games WHERE store_id=${site.storeId} AND id=${g.id} FOR UPDATE` : [];
    if (g.id && !old) throw notFound('没有这个游戏');
    if (g.id ? old?.version !== g.version : !!old || g.version !== 0) throw conflict('NETCAFE_CHANGED', '游戏资料已改变，请刷新后核对');
    const values = {
      name: g.name,
      category: g.category,
      cover: g.cover,
      executable: g.executable,
      launch_args: tx.array(g.launchArgs, 25),
      sort_order: g.sortOrder,
      recommended: g.recommended,
      active: g.active,
    };
    const [row] = old
      ? await tx<{ id: number }[]>`UPDATE netcafe_games SET ${tx(values)},version=version+1,updated_at=now()
        WHERE id=${old.id} AND store_id=${site.storeId} RETURNING id`
      : await tx<{ id: number }[]>`INSERT INTO netcafe_games ${tx({ ...values, store_id: site.storeId })} RETURNING id`;
    await record(tx, ctx, 'netcafe_game', row!.id, { op: old ? '编辑' : '新增', name: g.name, active: g.active, clientKey: g.clientKey });
    return row!.id;
  });
}

export function registerNetcafeAdmin(app: FastifyInstance, deps: Deps) {
  const opts = { preHandler: guard('settings.manage') };
  app.get('/api/admin/netcafe', opts, async () => netcafeView(deps));
  app.post('/api/admin/netcafe/demo-pair', opts, async (req) => {
    if (req.actor.role !== 'owner') throw forbidden('请由演示店主配对');
    return pairDemo(deps, assertAdminStore(deps), req.body, ctxOf(req));
  });
  app.get('/api/admin/netcafe/daily', opts, async (req) => {
    const site = assertAdminStore(deps);
    const { date } = parse(z.object({ date: dateSchema() }).strict(), req.query);
    const zone = deps.config.timezone;
    return deps.sql`SELECT game_id,count(*)::int AS launches FROM netcafe_game_launches
      WHERE store_id=${site.storeId} AND launched_at >= (${date}::date::timestamp AT TIME ZONE ${zone})
      AND launched_at < ((${date}::date+1)::timestamp AT TIME ZONE ${zone}) GROUP BY game_id ORDER BY game_id`;
  });
  app.post('/api/admin/netcafe/bind', opts, async (req) => bindMachine(deps, req.body, ctxOf(req)));
  app.post('/api/admin/netcafe/games', opts, async (req) => saveGame(deps, req.body, ctxOf(req)));
}
