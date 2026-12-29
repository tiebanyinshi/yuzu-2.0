// 隔离实验只传服务意向。客机不能指定手牌、开台、出厨房单、挂账，不能直接要求系统执行电源命令。
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { netcafeIndicator } from '@shared/netcafe-monitor';
import type { DeskAction, Kind, Outcome, PowerRun, Selection, Stage, TicketInfo } from '@shared/netcafe-services';
import { can } from '@shared/permissions';
import { guard } from '../auth/guard';
import { readSnapshot, type Db, type Tx } from '../db';
import { ctxOf, type Deps, type OpContext } from '../lib/context';
import { parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { hashRequest } from '../lib/idempotency';
import { submitOnce } from '../lib/op-keys';
import { AttemptLimiter } from '../lib/attempt-limiter';
import { conflict, forbidden } from '../lib/errors';
import { readNetcafeSeat, transferAt } from './netcafe-seat';
import { recordPower } from './netcafe-power';
import { policy, command, seatOp, action, power, currentUsage, checkPrice, eligible, positions, powerRows, board, changed, type Machine, type Job } from './netcafe-service-data';

type Auth = { device: string; boot: string; ip: string };
type Device = (db: Db, auth: Auth, lock?: boolean) => Promise<Machine>;
type Register = (path: string, fn: (auth: Auth, raw: unknown) => Promise<unknown>) => void;
type Operation = Outcome | { eligible: number; skipped: number };

async function once(deps: Deps, key: string, body: unknown, staff: number | null, write: (tx: Tx) => Promise<Operation>) {
  const store = currentStoreId();
  const hash = hashRequest({ staff, body });
  async function find(db: Db) {
    const [old] = await db<{ requestHash: string; result: Operation }[]>`SELECT request_hash,result FROM netcafe_request_ops WHERE store_id=${store} AND client_key=${key}`;
    if (!old) return null;
    if (old.requestHash !== hash) throw conflict('NETCAFE_REPEAT', '编号已经用于另一项操作');
    return old.result;
  }
  const result = await submitOnce(deps.sql, { key, type: null, find }, async (tx) => {
    const receipt = await write(tx);
    await tx`INSERT INTO netcafe_request_ops(store_id,client_key,request_hash,request_id,staff_id,result)
    VALUES(${store},${key},${hash},${'id' in receipt ? receipt.id : null},${staff},${tx.json(receipt as never)})`;
    return receipt;
  });
  return result.id;
}

async function verify(tx: Tx, m: Machine, input: { bindingVersion: number; usageId: number }) {
  if (!m.spaceId || m.bindingVersion !== input.bindingVersion) throw changed();
  const seat = await readNetcafeSeat(tx, m.spaceId, new Date());
  if (seat.status !== 'active' || seat.usageId !== input.usageId) throw changed();
  return m.spaceId;
}

async function lockUsage(tx: Tx, id: number) {
  const [row] = await tx`SELECT id FROM space_usages WHERE store_id=${currentStoreId()} AND id=${id} AND status='open' FOR NO KEY UPDATE`;
  if (!row) throw changed();
}

async function options(tx: Tx, deps: Deps, m: Machine, input: { bindingVersion: number; usageId: number }): Promise<Selection> {
  const features = policy(deps).features.filter((f): f is Kind => f !== 'power');
  await verify(tx, m, input);
  const recent = await tx<Selection['recent']>`SELECT id,kind,status,details,created_at FROM netcafe_requests
 WHERE store_id=${currentStoreId()} AND machine_id=${m.id} AND binding_version=${m.bindingVersion} AND usage_id=${input.usageId} AND kind IN ('service','transfer') ORDER BY id DESC LIMIT 12`;
  const candidates = features.includes('transfer') ? await eligible(tx, m.id) : [];
  return { features, targets: candidates.map(({ id, code, version }) => ({ id, code, version })), recent, offer: { clientKey: randomUUID() } };
}

async function send(deps: Deps, auth: Auth, raw: unknown, device: Device) {
  const input = parse(command, raw);
  const { body, usageId } = input;
  const store = currentStoreId();
  policy(deps, body.kind);
  const m = await device(deps.sql, auth);
  return once(deps, input.offer.clientKey, { machineId: m.id, input }, null, async (tx) => {
    await lockUsage(tx, usageId);
    const current = await device(tx, auth, true);
    const space = await verify(tx, current, input);
    const usage = await currentUsage(tx, usageId);
    const details: TicketInfo = {};
    let targetSpaceId: number | null = null;
    if (body.kind === 'service') details.category = body.category;
    if (body.kind === 'transfer') {
      const [candidate] = await eligible(tx, m.id, body.target);
      if (!candidate || candidate.version !== body.version || usage.spaceId !== space) throw changed();
      details.tariff = await checkPrice(tx, space, candidate.spaceId);
      details.destination = candidate.code;
      targetSpaceId = candidate.spaceId;
    }
    // 每个机位同一次使用中，同类待处理服务只留一条。其他申请须先处理完毕。
    const [prior] = await tx<Outcome[]>`SELECT id,status FROM netcafe_requests
    WHERE store_id=${store} AND machine_id=${m.id} AND usage_id=${usageId} AND kind=${body.kind} AND status IN ('waiting','accepted')
    AND (kind<>'service' OR details->>'category'=${details.category ?? ''}) LIMIT 1`;
    if (prior) {
      if (body.kind === 'service') return prior;
      throw conflict('NETCAFE_WAIT', '已有同类申请正在处理，请查看进度');
    }
    const [row] = await tx<Outcome[]>`INSERT INTO netcafe_requests(store_id,machine_id,binding_version,space_id,usage_id,visit_id,kind,details,target_id,target_version,target_space_id)
    VALUES(${store},${m.id},${m.bindingVersion},${space},${usageId},${usage.visitId},${body.kind},${tx.json(details as never)},
    ${body.kind === 'transfer' ? body.target : null},${body.kind === 'transfer' ? body.version : null},${targetSpaceId}) RETURNING id,status`;
    return row!;
  });
}

async function move(tx: Tx, job: Job, accept: boolean) {
  const store = currentStoreId();
  if (!job.targetId || !job.targetSpaceId) throw changed();
  // 原机必须停止提供使用单。只有它下一次明确回报交接号和锁屏状态后，员工才可切至新机。
  const ids = [job.machineId, job.targetId].sort((a, b) => a - b);
  await tx`SELECT id FROM netcafe_machines WHERE store_id=${store} AND id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`;
  await tx`SELECT id FROM spaces WHERE store_id=${store} AND id IN (${job.spaceId},${job.targetSpaceId}) ORDER BY id FOR NO KEY UPDATE`;
  const all = await positions(tx),
    from = all.find((m) => m.id === job.machineId),
    to = all.find((m) => m.id === job.targetId);
  if (
    !from ||
    !to ||
    !from.occupied ||
    to.occupied ||
    from.spaceId !== job.spaceId ||
    to.spaceId !== job.targetSpaceId ||
    from.businessType !== to.businessType ||
    from.version !== job.bindingVersion ||
    to.version !== job.targetVersion ||
    to.code !== job.details.destination ||
    netcafeIndicator(to, false, Date.now()) !== 'online' ||
    to.lastState !== 'locked'
  )
    throw changed();
  await checkPrice(tx, from.spaceId, to.spaceId, job.details.tariff);
  if (accept) {
    if (from.blocked || to.blocked || netcafeIndicator(from, true, Date.now()) !== 'online' || from.lastState !== 'active') throw changed();
    const [other] =
      await tx`SELECT 1 FROM netcafe_requests WHERE store_id=${store} AND usage_id=${job.usageId} AND id<>${job.id} AND kind IN ('service','transfer') AND status IN ('waiting','accepted') LIMIT 1`;
    if (other) throw conflict('NETCAFE_PENDING', '请先处理原机位的服务请求');
  } else {
    const source = netcafeIndicator(from, true, Date.now());
    if (!job.lockedAt || from.lastState === 'active' || !['online', 'restarting'].includes(source) || (await transferAt(tx, to.spaceId))?.id !== job.id)
      throw conflict('NETCAFE_LOCK', '尚未收到原电脑锁屏确认，或已离线，请员工核对');
    const [blocked] = await tx`SELECT 1 FROM space_room_states WHERE store_id=${store} AND space_id IN (${from.spaceId},${to.spaceId}) AND (maintenance OR blocked_at IS NOT NULL)`;
    if (blocked) throw changed();
  }
}

async function handle(deps: Deps, input: DeskAction, ctx: OpContext) {
  const store = currentStoreId(),
    staff = ctx.actor.id;
  policy(deps);
  return once(deps, input.clientKey, { desk: input }, staff, async (tx) => {
    // 回执外键会对申请取 KEY SHARE。只变更非键字段，避免与已锁使用单的重复提交相互等待。
    const [job] = await tx<Job[]>`SELECT * FROM netcafe_requests WHERE kind IN ('service','transfer') AND store_id=${store} AND id=${input.id} FOR NO KEY UPDATE`;
    if (!job || job.version !== input.version || !['waiting', 'accepted'].includes(job.status)) throw changed();
    const accept = input.action === 'accept';
    if (job.status === 'accepted' && job.staffId !== staff && input.action !== 'cancel') throw forbidden('请由接单员工完成');
    let status: Stage = 'cancelled';
    if (input.action !== 'cancel') {
      policy(deps, job.kind);
      if ((accept && job.status !== 'waiting') || (!accept && job.status !== 'accepted')) throw changed();
      await lockUsage(tx, job.usageId);
      const u = await currentUsage(tx, job.usageId);
      if (u.visitId !== job.visitId) throw changed();
      if (job.kind === 'transfer') {
        if (u.spaceId !== job.spaceId) throw changed();
        await move(tx, job, accept);
      } else {
        const [m] = await tx<Machine[]>`SELECT id,binding_version,space_id FROM netcafe_machines WHERE store_id=${store} AND id=${job.machineId} FOR NO KEY UPDATE`;
        if (!m || m.spaceId !== job.spaceId) throw changed();
        await verify(tx, m, job);
      }
      status = accept ? 'accepted' : 'done';
    }
    await tx`UPDATE netcafe_requests SET status=${status},staff_id=${staff},version=version+1,updated_at=now() WHERE store_id=${store} AND id=${job.id}`;
    return { id: job.id, status };
  });
}

async function simulate(deps: Deps, input: PowerRun, ctx: OpContext) {
  const store = currentStoreId();
  policy(deps, 'power');
  const ids = input.machines.map((m) => m.id).sort((a, b) => a - b);
  if (new Set(ids).size !== ids.length) throw changed();
  return once(deps, input.clientKey, { power: input }, ctx.actor.id, async (tx) => {
    const pcs = await tx<{ spaceId: number | null }[]>`SELECT space_id FROM netcafe_machines WHERE store_id=${store} AND id IN ${tx(ids)} ORDER BY id FOR NO KEY UPDATE`;
    if (pcs.length !== ids.length || pcs.some((pc) => !pc.spaceId)) throw changed();
    await tx`SELECT id FROM spaces WHERE store_id=${store} AND id IN ${tx(pcs.map((pc) => pc.spaceId!))} ORDER BY id FOR NO KEY UPDATE`;
    const rows = await powerRows(tx, input.direction);
    let count = 0;
    for (const pick of input.machines) {
      const row = rows.find((r) => r.id === pick.id);
      if (!row || row.version !== pick.version) throw changed();
      await recordPower(tx, row, input.direction, input.clientKey, ctx.actor.id, null);
      if (row.eligible) count++;
    }
    return { eligible: count, skipped: ids.length - count };
  });
}

export function registerNetcafeServices(app: FastifyInstance, deps: Deps, endpoint: Register, device: Device) {
  const staff = { preHandler: guard('room.operate') };
  const throttle = new AttemptLimiter(24, 10000);
  endpoint('options', (auth, raw) =>
    readSnapshot(deps.sql, async (tx) => {
      throttle.check(auth.device);
      throttle.fail(auth.device);
      return options(tx, deps, await device(tx, auth), parse(seatOp, raw));
    }),
  );
  endpoint('request', async (auth, raw) => {
    throttle.check(auth.device);
    throttle.fail(auth.device);
    return send(deps, auth, raw, device);
  });
  app.get('/api/netcafe/desk', staff, async (req) => readSnapshot(deps.sql, (tx) => board(tx, deps, req.actor.id, can(req.actor, 'settings.manage'))));
  app.post('/api/netcafe/desk/handle', staff, async (req) => handle(deps, parse(action, req.body), ctxOf(req)));
  app.post('/api/netcafe/desk/power', { preHandler: guard('room.operate', 'settings.manage') }, async (req) => simulate(deps, parse(power, req.body), ctxOf(req)));
}
