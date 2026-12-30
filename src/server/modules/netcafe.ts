// 网吧客机只用这一组入口。门店、绑定、价格和经办人均由门店服务端决定，外壳不能开台。
import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { NETCAFE_OFFLINE_MS } from '@shared/netcafe-monitor';
import type { NetcafePoll, GameFile } from '@shared/netcafe-games';
import { isUniqueViolation, readSnapshot, type Db, type Tx } from '../db';
import { AttemptLimiter } from '../lib/attempt-limiter';
import type { Deps } from '../lib/context';
import { AppError, conflict, forbidden, notFound, unauthorized } from '../lib/errors';
import { currentStoreId, runInStore } from '../lib/store-context';
import { parse } from '../lib/validate';
import { findKey, setTxTimeouts } from './frontdesk/index';
import { enabledStore, gameList, netcafeOperator, registerNetcafeAdmin } from './netcafe-admin';
import { readNetcafeSeat, transferAt } from './netcafe-seat';
import { pairedHash } from './netcafe-pair';
import { registerNetcafeServices } from './netcafe-services';
import { endRequestHash, endUsage, netcafeTariff } from './usages';

const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const pollInput = z
  .object({
    mac: z
      .string()
      .max(17)
      .transform((s) => s.replace(/[:-]/g, '').toUpperCase())
      .refine((v) => /^[0-9A-F][02468ACE][0-9A-F]{10}$/.test(v) && v !== '000000000000', '请检查主网卡'),
    hostname: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z0-9]([A-Z0-9-]{0,61}[A-Z0-9])?$/, '电脑名不正确'),
    shellVersion: z.string().regex(/^[\w.+-]{1,64}$/),
    state: z.enum(['locked', 'active', 'restarting']),
    installed: z.array(id).max(2000).optional(),
    lockedTransfer: id.optional(),
  })
  .strict();
const usage = z.object({ usageId: id, bindingVersion: id }).strict();
const end = usage.extend({ clientKey: z.uuid() });
const permit = usage.extend({ gameId: id, version: id });
const launched = permit.extend({ clientKey: z.uuid() });
type Session = z.infer<typeof usage>;
interface Credentials {
  device: string;
  boot: string;
  ip: string;
}
interface Machine {
  id: number;
  spaceId: number | null;
  bindingVersion: number;
  hostname: string;
  bootKeyHash: string | null;
  deviceKeyHash: string | null;
  lastState: string;
  lastSeenAt: string | null;
}
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const keyPattern = /^[a-f0-9]{64}$/;
const deny = () => unauthorized('电脑凭据失效，请联系前台');

async function credentials(deps: Deps, req: FastifyRequest, limiter: AttemptLimiter): Promise<Credentials> {
  const site = enabledStore(deps);
  limiter.check(req.ip);
  const key = req.headers.authorization?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  const device = req.headers['x-netcafe-device'];
  const boot = req.headers['x-netcafe-boot'];
  if (
    req.hasSession ||
    req.headers.cookie ||
    req.headers['x-netcafe-instance'] !== deps.config.instance ||
    !key ||
    typeof device !== 'string' ||
    !keyPattern.test(device) ||
    typeof boot !== 'string' ||
    !keyPattern.test(boot) ||
    key === device ||
    device === boot ||
    key === boot
  ) {
    limiter.fail(req.ip);
    throw deny();
  }
  const expected = await pairedHash(deps.sql, deps.config.instance, site);
  if (!expected || !timingSafeEqual(Buffer.from(digest(key)), Buffer.from(expected))) {
    limiter.fail(req.ip);
    throw deny();
  }
  return { device: digest(device), boot: digest(boot), ip: req.ip };
}

async function deviceOf(db: Db, auth: Credentials, lock = false): Promise<Machine> {
  const [m] = await db<Machine[]>`SELECT id,space_id,binding_version,boot_key_hash,device_key_hash,hostname,last_state,last_seen_at
    FROM netcafe_machines WHERE store_id=${currentStoreId()} AND device_key_hash=${auth.device} ${lock ? db`FOR UPDATE` : db``}`;
  if (!m || m.bootKeyHash !== auth.boot || !m.lastSeenAt || Date.now() - Date.parse(m.lastSeenAt) >= NETCAFE_OFFLINE_MS) throw deny();
  return m;
}

async function heartbeat(deps: Deps, auth: Credentials, raw: unknown): Promise<NetcafePoll> {
  const body = parse(pollInput, raw);
  const store = currentStoreId();
  const now = new Date();
  const allowed = await deps.sql
    .begin(async (tx) => {
      await setTxTimeouts(tx);
      // 同网卡并发首报也只建一行。场地钥匙不能改写已登记的设备凭据。
      await tx`SELECT pg_advisory_xact_lock(hashtext('netcafe_poll'),hashtext(${store + ':' + body.mac}))`;
      const [m] = await tx<Machine[]>`SELECT id,hostname,device_key_hash,boot_key_hash,last_seen_at,last_state FROM netcafe_machines
      WHERE store_id=${store} AND mac=${body.mac} FOR UPDATE`;
      if (!m) {
        await tx`INSERT INTO netcafe_machines (store_id,mac,hostname,device_key_hash,boot_key_hash,shell_version,last_ip,last_seen_at,last_state)
        VALUES (${store},${body.mac},${body.hostname},${auth.device},${auth.boot},${body.shellVersion},${auth.ip},${now},${body.state})`;
        return true;
      }
      const age = m.lastSeenAt ? now.getTime() - Date.parse(m.lastSeenAt) : Infinity;
      if (m.deviceKeyHash !== auth.device || m.hostname !== body.hostname || (m.bootKeyHash !== auth.boot && m.lastState !== 'restarting' && age < NETCAFE_OFFLINE_MS)) {
        await tx`UPDATE netcafe_machines SET conflict_at=${now} WHERE store_id=${store} AND id=${m.id}`;
        return false;
      }
      if (body.installed || age >= 15_000 || m.lastState !== body.state || m.bootKeyHash !== auth.boot) {
        const inventory = body.installed
          ? tx`ARRAY(SELECT id FROM netcafe_games WHERE store_id=${store} AND active AND id = ANY(${body.installed}::bigint[]) ORDER BY id)`
          : m.bootKeyHash === auth.boot
            ? tx`installed_games`
            : tx`NULL`;
        await tx`UPDATE netcafe_machines SET shell_version=${body.shellVersion},last_ip=${auth.ip},last_seen_at=${now},last_state=${body.state},
        boot_key_hash=${auth.boot},installed_games=${inventory} WHERE store_id=${store} AND id=${m.id}`;
      }
      if (body.lockedTransfer && body.state !== 'active') {
        await tx`UPDATE netcafe_requests SET locked_at=now() WHERE store_id=${store} AND id=${body.lockedTransfer} AND machine_id=${m.id}
          AND kind='transfer' AND status='accepted' AND locked_at IS NULL AND id IN
          (SELECT id FROM netcafe_requests WHERE store_id=${store} AND id=${body.lockedTransfer} FOR NO KEY UPDATE SKIP LOCKED)`;
      }
      return true;
    })
    .catch((error) => {
      if (isUniqueViolation(error)) throw deny();
      throw error;
    });
  if (!allowed) throw conflict('NETCAFE_CONFLICT', '电脑身份冲突，请联系前台核实');
  return readSnapshot(deps.sql, async (tx) => {
    const machine = await deviceOf(tx, auth);
    const seat = await readNetcafeSeat(tx, machine.spaceId, new Date());
    const tariff = machine.spaceId && seat.status === 'locked' ? await netcafeTariff(tx, machine.spaceId) : null;
    const endEnabled = seat.status === 'active' && !!(await netcafeOperator(tx, deps));
    const move = machine.spaceId && seat.status === 'maintenance' ? await transferAt(tx, machine.spaceId) : null;
    const services = enabledStore(deps).features?.some((f) => f !== 'power');
    return {
      instance: deps.config.instance,
      timezone: deps.config.timezone,
      tariff,
      seat,
      bindingVersion: machine.bindingVersion,
      endEnabled,
      ...(services ? { services: true } : {}),
      ...(move ? ({ transferHold: move.spaceId === machine.spaceId ? 'source' : 'destination' } as const) : {}),
      ...(move?.spaceId === machine.spaceId && move?.status === 'accepted' ? { handoff: move.id } : {}),
    };
  });
}

async function inSession(tx: Tx, auth: Credentials, input: Session, lock = false) {
  const machine = await deviceOf(tx, auth, lock);
  if (!machine.spaceId || machine.bindingVersion !== input.bindingVersion) throw deny();
  const seat = await readNetcafeSeat(tx, machine.spaceId, new Date());
  if (seat.status !== 'active' || seat.usageId !== input.usageId) throw conflict('NETCAFE_CHANGED', '本次使用已结束，请刷新状态');
  return machine;
}

async function finish(deps: Deps, auth: Credentials, raw: unknown, lookup: boolean) {
  const input = parse(end, raw);
  const m = await deviceOf(deps.sql, auth);
  if (!m.spaceId || m.bindingVersion !== input.bindingVersion) throw deny();
  const token = { machineId: m.id, bindingVersion: m.bindingVersion };
  const hash = endRequestHash(input.usageId, token);
  const done = await findKey(deps.sql, input.clientKey, 'usage_end', hash);
  if (done !== null || lookup) return { ended: done === input.usageId };
  const actor = await netcafeOperator(deps.sql, deps);
  if (!actor) throw forbidden('请联系员工下机');
  await readSnapshot(deps.sql, (tx) => inSession(tx, auth, input));
  await endUsage(
    deps,
    input.usageId,
    { clientKey: input.clientKey },
    { actor, ip: auth.ip },
    {
      ...token,
      verify: async (tx, spaceId) => {
        const current = await inSession(tx, auth, input, true);
        if (current.id !== m.id || (current.spaceId !== spaceId && (!current.spaceId || (await transferAt(tx, current.spaceId))?.spaceId !== spaceId))) throw deny();
      },
    },
  );
  return { ended: true };
}

async function checkGame(tx: Tx, raw: z.infer<typeof permit>) {
  const [game] = await tx`SELECT 1 FROM netcafe_games WHERE id=${raw.gameId} AND store_id=${currentStoreId()} AND active AND version=${raw.version}`;
  if (!game) throw notFound('游戏已下架或更新，请刷新菜单');
}

async function logLaunch(deps: Deps, auth: Credentials, raw: unknown) {
  const input = parse(launched, raw);
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const m = await inSession(tx, auth, input, true);
    await checkGame(tx, input);
    const store = currentStoreId();
    const inserted = await tx`INSERT INTO netcafe_game_launches(store_id,machine_id,game_id,launch_key)
      VALUES(${store},${m.id},${input.gameId},${input.clientKey}) ON CONFLICT(store_id,launch_key) DO NOTHING RETURNING id`;
    if (!inserted.length) {
      const [saved] = await tx`SELECT 1 FROM netcafe_game_launches WHERE store_id=${store} AND launch_key=${input.clientKey} AND machine_id=${m.id} AND game_id=${input.gameId}`;
      if (!saved) throw conflict('IDEMPOTENCY_CONFLICT', '本次启动编号已使用');
    }
    return { recorded: true };
  });
}

export function registerNetcafeRoutes(app: FastifyInstance, deps: Deps) {
  registerNetcafeAdmin(app, deps);
  const limiter = new AttemptLimiter();
  const bursts = new AttemptLimiter(15, 10_000);
  const checks = new AttemptLimiter(8, 10_000);
  const endpoint = (path: string, fn: (auth: Credentials, raw: unknown) => Promise<unknown>) => {
    app.post('/api/netcafe/seat/' + path, { bodyLimit: 32768 }, async (req, reply) => {
      reply.header('cache-control', 'no-store');
      const auth = await credentials(deps, req, limiter);
      if (path === 'poll' || path === 'check') {
        // 装机排查不能消耗正常报到额度，预检单独按来源限流。
        const guard = path === 'check' ? checks : bursts;
        const identity = path === 'check' ? req.ip : auth.device;
        try {
          guard.check(identity);
        } catch {
          throw new AppError(429, 'NETCAFE_FAST', '电脑报到过于频繁，请稍后再试');
        }
        guard.fail(identity);
      }
      return runInStore(enabledStore(deps).storeId, () => fn(auth, req.body), req.id);
    });
  };
  registerNetcafeServices(app, deps, endpoint, deviceOf);
  // 装机时只读核对，不能创建电脑、抢占正在运行的启动凭据或延长在线时间。
  endpoint('check', (auth, raw) =>
    readSnapshot(deps.sql, async (tx) => {
      const { mac, hostname, storeId, install } = parse(pollInput.pick({ mac: true, hostname: true }).extend({ storeId: id, install: z.literal(true).optional() }), raw);
      if (storeId !== currentStoreId() || !(await tx`SELECT 1 FROM stores WHERE id=${storeId} AND active`).length) throw deny();
      const matches = await tx<{ matches: boolean; spaceId: number | null }[]>`
        SELECT mac=${mac} AND hostname=${hostname} AND device_key_hash=${auth.device} AS matches,space_id
        FROM netcafe_machines WHERE store_id=${storeId} AND (mac=${mac} OR hostname=${hostname} OR device_key_hash=${auth.device}) LIMIT 2`;
      if (matches.some((m) => !m.matches)) throw conflict('NETCAFE_CONFLICT', '已有机位登记，请核对原机配置');
      const spaceId = matches[0]?.spaceId ?? null;
      const seat = await readNetcafeSeat(tx, spaceId, new Date());
      // 专业版安装仅获取已绑定空闲机位的上架程序路径。不报到、不抢占启动身份、不传封面和启动参数。
      if (install) {
        if (!spaceId || seat.status === 'unbound') throw deny();
        if (seat.status !== 'locked') throw conflict('NETCAFE_NOT_IDLE', '请先结束本机计时或交接');
        const files = await tx<{ executable: string }[]>`SELECT executable FROM netcafe_games WHERE store_id=${currentStoreId()} AND active ORDER BY id`;
        return { instance: deps.config.instance, registered: true, spaceCode: seat.spaceCode, executables: files.map((row) => row.executable) };
      }
      return {
        instance: deps.config.instance,
        registered: matches.length === 1,
        spaceCode: seat.status === 'unbound' ? null : seat.spaceCode,
        tariff: spaceId !== null && seat.status !== 'unbound' ? await netcafeTariff(tx, spaceId) : null,
        endEnabled: !!(await netcafeOperator(tx, deps)),
      };
    }),
  );
  endpoint('poll', (auth, raw) => heartbeat(deps, auth, raw));
  endpoint('end', (auth, raw) => finish(deps, auth, raw, false));
  endpoint('end-result', (auth, raw) => finish(deps, auth, raw, true));
  endpoint('inventory', (auth, raw) =>
    readSnapshot(deps.sql, async (tx) => {
      const { bindingVersion } = parse(z.object({ bindingVersion: id }).strict(), raw);
      const machine = await deviceOf(tx, auth);
      if (!machine.spaceId || machine.bindingVersion !== bindingVersion) throw deny();
      const seat = await readNetcafeSeat(tx, machine.spaceId, new Date());
      if (seat.status === 'unbound') throw deny();
      return tx<GameFile[]>`SELECT id,executable,version FROM netcafe_games WHERE store_id=${currentStoreId()} AND active ORDER BY id`;
    }),
  );
  endpoint('games', (auth, raw) =>
    readSnapshot(deps.sql, async (tx) => {
      await inSession(tx, auth, parse(usage, raw));
      return gameList(tx, deps, true, new Date());
    }),
  );
  endpoint('permit', (auth, raw) =>
    readSnapshot(deps.sql, async (tx) => {
      const input = parse(permit, raw);
      await inSession(tx, auth, input);
      await checkGame(tx, input);
      return { ok: true };
    }),
  );
  endpoint('launched', (auth, raw) => logLaunch(deps, auth, raw));
}
