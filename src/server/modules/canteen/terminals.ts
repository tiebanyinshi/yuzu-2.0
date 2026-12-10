// 饭堂门口的扫码终端（8.2.43，店主 2026-11-30，docs/V8243_CANTEEN_TERMINAL.md）：
//   · 后台（应用工作台 → 柚子饭堂 → 门口终端，要「管理员工食堂」canteen.manage）：登记终端、给一次性的配对码、重新配对、停用；
//   · 终端页（门店系统 /canteen-terminal，不用员工登录）：输入配对码换一把设备钥匙（HttpOnly Cookie，库里只存 sha256），
//     之后只能做一件事——扫员工的饭卡码核餐（与负责人扫码同一条路 recordCheckin，记成「终端：某某」）。
// 配对码 8 位、15 分钟内有效、用一次；同一来源 IP 输错太多次先拦下（lib/attempt-limiter）。
// 员工食堂模块关着时终端接口一律拒绝（与 /api/erp/canteen 一样）。

import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { MEALS, type CanteenCheckinRow, type CheckinResult, type Meal } from '@shared/canteen';
import {
  normalizePairCode,
  TERMINAL_PAIR_ALPHABET,
  TERMINAL_PAIR_LENGTH,
  TERMINAL_PAIR_MINUTES,
  type CanteenFaceAbandon,
  type CanteenFaceResult,
  type CanteenTerminalMe,
  type CanteenTerminalPairCode,
  type CanteenTerminalRow,
} from '@shared/canteen-terminal';
import type { Db, Sql } from '../../db';
import { guard } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Deps } from '../../lib/context';
import { ctxOf } from '../../lib/context';
import { AppError, conflict, notFound, unauthorized, unprocessable } from '../../lib/errors';
import { idParam, parse } from '../../lib/validate';
import { enabledErpModules } from '../erp';
import { canteenToday, CHECKIN_ROW, recordCheckin } from './checkins';
import { abandonFaceCheckin, canteenFaceEnabled, detectorModel, recordFaceCheckin, warmFaceEngine } from './face';
import { AttemptLimiter } from '../../lib/attempt-limiter';

export const TERMINAL_COOKIE = 'yuzu_canteen_terminal';
/** 设备钥匙的 Cookie 留一年（终端一直开着；停用或重新配对时作废） */
const TERMINAL_COOKIE_DAYS = 365;

/** 配对码、设备钥匙库里只存 sha256（十六进制） */
const sha256 = (token: string) => createHash('sha256').update(token).digest('hex');

function newPairCode(): string {
  let code = '';
  for (let i = 0; i < TERMINAL_PAIR_LENGTH; i += 1) code += TERMINAL_PAIR_ALPHABET[randomInt(TERMINAL_PAIR_ALPHABET.length)];
  return code;
}

/**
 * today：饭堂的今天（与 terminalMe、各餐人次同一个算法 canteenToday，跨夜的那一餐算开饭那天，Codex 审查 #94）；
 * 登记、重新配对、停用回的那一行不显示今天扫了多少，传 null（记 0）
 */
const ROW_SQL = (db: Db, today: string | null) => db`
  SELECT t.id, t.name, t.key_hash IS NOT NULL AS paired, t.paired_at, t.last_seen_at,
         CASE WHEN t.pair_expires_at > now() THEN t.pair_expires_at END AS pair_expires_at,
         t.revoked_at, t.created_at, s.display_name AS created_by_name,
         (SELECT count(*)::int FROM canteen_checkins c WHERE c.terminal_id = t.id AND c.voided_at IS NULL AND c.meal_date = ${today}) AS today_count
  FROM canteen_terminals t JOIN staff s ON s.id = t.created_by`;

export async function listTerminals(db: Db, config: Deps['config']): Promise<CanteenTerminalRow[]> {
  const { today } = await canteenToday(db, config);
  return db<CanteenTerminalRow[]>`${ROW_SQL(db, today)} ORDER BY t.revoked_at IS NOT NULL, t.id`;
}

async function terminalRow(db: Db, id: number): Promise<CanteenTerminalRow> {
  const [row] = await db<CanteenTerminalRow[]>`${ROW_SQL(db, null)} WHERE t.id = ${id}`;
  if (!row) throw notFound('没有这台终端');
  return row;
}

const CreateInput = z.object({
  clientKey: z.uuid('缺少有效的操作编号，请刷新页面后重试'),
  name: z.string('请填终端的名字').trim().min(1, '请填终端的名字').max(30, '名字最多 30 个字'),
});

/**
 * 登记一台终端：给一个配对码（只在这次回复里出现）。带操作编号：回复没收到、原样重提时认得是同一台，
 * 还没配对的给一个新的配对码（旧的作废），不会多登记一台
 */
export async function createTerminal(sql: Sql, raw: unknown, staffId: number, ip?: string): Promise<CanteenTerminalPairCode> {
  const { clientKey, name } = parse(CreateInput, raw);
  const pairCode = newPairCode();
  return sql.begin(async (tx) => {
    const [seen] = await tx<{ id: number; name: string; paired: boolean; revokedAt: string | null }[]>`
      SELECT id, name, key_hash IS NOT NULL AS paired, revoked_at FROM canteen_terminals WHERE create_key = ${clientKey} FOR UPDATE`;
    if (seen) {
      if (seen.name !== name) throw conflict('IDEMPOTENCY_CONFLICT', '该操作编号已用于另一台终端，请刷新页面后重新登记');
      if (seen.paired || seen.revokedAt) throw conflict('TERMINAL_ALREADY_CREATED', `终端「${seen.name}」已经登记过了，请在列表里操作`);
      const [u] = await tx<{ pairExpiresAt: string }[]>`
        UPDATE canteen_terminals SET pair_code_hash = ${sha256(pairCode)}, pair_expires_at = now() + make_interval(mins => ${TERMINAL_PAIR_MINUTES})
        WHERE id = ${seen.id} RETURNING pair_expires_at`;
      return { terminal: await terminalRow(tx, seen.id), pairCode, expiresAt: new Date(u!.pairExpiresAt).toISOString() };
    }
    const [t] = await tx<{ id: number; pairExpiresAt: string }[]>`
      INSERT INTO canteen_terminals (name, pair_code_hash, pair_expires_at, create_key, created_by)
      VALUES (${name}, ${sha256(pairCode)}, now() + make_interval(mins => ${TERMINAL_PAIR_MINUTES}), ${clientKey}, ${staffId})
      RETURNING id, pair_expires_at`;
    await writeAudit(tx, { staffId, action: 'canteen_terminal', targetType: 'canteen_terminal', targetId: t!.id, detail: { summary: `登记饭堂门口终端「${name}」`, name }, ip });
    return { terminal: await terminalRow(tx, t!.id), pairCode, expiresAt: new Date(t!.pairExpiresAt).toISOString() };
  });
}

/** 重新配对（终端换了、浏览器数据清了）：旧的设备钥匙立即作废，给新的配对码 */
export async function repairTerminal(sql: Sql, id: number, staffId: number, ip?: string): Promise<CanteenTerminalPairCode> {
  const pairCode = newPairCode();
  return sql.begin(async (tx) => {
    const [t] = await tx<{ name: string; revokedAt: string | null }[]>`SELECT name, revoked_at FROM canteen_terminals WHERE id = ${id} FOR UPDATE`;
    if (!t) throw notFound('没有这台终端');
    if (t.revokedAt) throw conflict('TERMINAL_REVOKED', `终端「${t.name}」已停用，请重新登记一台`);
    const [u] = await tx<{ pairExpiresAt: string }[]>`
      UPDATE canteen_terminals SET key_hash = NULL, paired_at = NULL, pair_code_hash = ${sha256(pairCode)},
             pair_expires_at = now() + make_interval(mins => ${TERMINAL_PAIR_MINUTES})
      WHERE id = ${id} RETURNING pair_expires_at`;
    await writeAudit(tx, { staffId, action: 'canteen_terminal', targetType: 'canteen_terminal', targetId: id, detail: { summary: `饭堂门口终端「${t.name}」重新配对（旧钥匙作废）` }, ip });
    return { terminal: await terminalRow(tx, id), pairCode, expiresAt: new Date(u!.pairExpiresAt).toISOString() };
  });
}

/** 停用：钥匙、配对码都作废；记录保留 */
export async function revokeTerminal(sql: Sql, id: number, staffId: number, ip?: string): Promise<CanteenTerminalRow> {
  return sql.begin(async (tx) => {
    const [t] = await tx<{ name: string; revokedAt: string | null }[]>`SELECT name, revoked_at FROM canteen_terminals WHERE id = ${id} FOR UPDATE`;
    if (!t) throw notFound('没有这台终端');
    if (!t.revokedAt) {
      await tx`
        UPDATE canteen_terminals SET key_hash = NULL, pair_code_hash = NULL, pair_expires_at = NULL, revoked_at = now(), revoked_by = ${staffId}
        WHERE id = ${id}`;
      await writeAudit(tx, { staffId, action: 'canteen_terminal', targetType: 'canteen_terminal', targetId: id, detail: { summary: `停用饭堂门口终端「${t.name}」` }, ip });
    }
    return terminalRow(tx, id);
  });
}

const PairInput = z.object({ code: z.string('请输入配对码').max(40, '配对码不对') });

/** 终端上输入配对码：对上了就发一把设备钥匙（只回给这一次），配对码随即作废 */
export async function pairTerminal(sql: Sql, raw: unknown): Promise<{ key: string; terminal: { id: number; name: string } }> {
  const code = normalizePairCode(parse(PairInput, raw).code);
  if (code.length !== TERMINAL_PAIR_LENGTH) throw unprocessable('PAIR_CODE_INVALID', `配对码是 ${TERMINAL_PAIR_LENGTH} 位，请对着后台显示的再输一遍`);
  const key = randomBytes(32).toString('base64url');
  const [t] = await sql<{ id: number; name: string }[]>`
    UPDATE canteen_terminals SET key_hash = ${sha256(key)}, paired_at = now(), last_seen_at = now(), pair_code_hash = NULL, pair_expires_at = NULL
    WHERE pair_code_hash = ${sha256(code)} AND pair_expires_at > now() AND revoked_at IS NULL
    RETURNING id, name`;
  if (!t) throw unprocessable('PAIR_CODE_INVALID', '配对码不对或已过期：请在后台「柚子饭堂 → 门口终端」重新生成');
  return { key, terminal: { id: Number(t.id), name: t.name } };
}

/** 认设备钥匙：停用、重新配对过的都不认；每 5 分钟最多记一次「最近在线」 */
export async function resolveTerminal(sql: Sql, key: string | undefined): Promise<{ id: number; name: string } | null> {
  if (!key) return null;
  const [t] = await sql<{ id: number; name: string; stale: boolean }[]>`
    SELECT id, name, last_seen_at IS NULL OR last_seen_at < now() - interval '5 minutes' AS stale
    FROM canteen_terminals WHERE key_hash = ${sha256(key)} AND revoked_at IS NULL`;
  if (!t) return null;
  if (t.stale) await sql`UPDATE canteen_terminals SET last_seen_at = now() WHERE id = ${t.id}`;
  return { id: Number(t.id), name: t.name };
}

/** 终端页的状态：哪台终端、现在是哪一餐、今天各餐人次、这台终端今天记上的名单（撤销了的不算，Codex 审查 #94） */
export async function terminalMe(db: Db, config: Deps['config'], terminal: { id: number; name: string }, nowMs = Date.now()): Promise<CanteenTerminalMe> {
  const today = await canteenToday(db, config, nowMs);
  const recent = await db<CanteenCheckinRow[]>`
    ${CHECKIN_ROW(db)} WHERE c.terminal_id = ${terminal.id} AND c.meal_date = ${today.today} AND c.voided_at IS NULL
    ORDER BY c.recorded_at DESC, c.id DESC LIMIT 60`;
  const counts = Object.fromEntries(MEALS.map((m) => [m, today.counts[m] ?? 0])) as Record<Meal, number>;
  return { terminal, current: today.current, meals: today.meals, today: today.today, counts, recent, face: canteenFaceEnabled(config) };
}

export function registerCanteenTerminalRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  const manage = { preHandler: guard('canteen.manage') };
  const limiter = new AttemptLimiter(20, 10 * 60_000);

  // ── 后台：门口终端 ──
  app.get('/api/erp/canteen/terminals', manage, async () => listTerminals(sql, config));
  app.post('/api/erp/canteen/terminals', manage, async (req) => createTerminal(sql, req.body, ctxOf(req).actor.id, req.ip));
  app.post('/api/erp/canteen/terminals/:id/repair', manage, async (req) => repairTerminal(sql, parse(idParam, req.params).id, ctxOf(req).actor.id, req.ip));
  app.post('/api/erp/canteen/terminals/:id/revoke', manage, async (req) => revokeTerminal(sql, parse(idParam, req.params).id, ctxOf(req).actor.id, req.ip));

  // ── 终端页：设备钥匙 ──
  const moduleOn = async () => {
    if (!(await enabledErpModules(sql)).has('canteen')) throw new AppError(403, 'ERP_MODULE_DISABLED', '员工食堂没有开启，终端暂时用不了');
  };
  const secure = (req: FastifyRequest) => req.protocol === 'https' || config.cookieSecure;
  const setKey = (req: FastifyRequest, reply: FastifyReply, key: string) =>
    reply.setCookie(TERMINAL_COOKIE, key, { httpOnly: true, sameSite: 'strict', secure: secure(req), path: '/api/canteen-terminal', maxAge: TERMINAL_COOKIE_DAYS * 86_400 });
  const terminalOf = async (req: FastifyRequest) => {
    await moduleOn();
    const t = await resolveTerminal(sql, req.cookies[TERMINAL_COOKIE]);
    if (!t) throw unauthorized('这台终端还没配对（或已在后台停用、重新配对）：请输入后台给的配对码');
    return t;
  };

  app.post('/api/canteen-terminal/pair', async (req, reply) => {
    await moduleOn();
    const ipKey = `terminal-pair:${req.ip}`;
    limiter.check(ipKey);
    try {
      const { key, terminal } = await pairTerminal(sql, req.body);
      setKey(req, reply, key);
      return terminalMe(sql, config, terminal);
    } catch (error) {
      if (error instanceof AppError && error.status < 500) limiter.fail(ipKey);
      throw error;
    }
  });
  app.get('/api/canteen-terminal/me', async (req) => terminalMe(sql, config, await terminalOf(req)));
  // 只能扫码核餐（没有手动登记、撤销）：与负责人扫码同一条路，记成「终端：某某」
  app.post('/api/canteen-terminal/checkins', async (req): Promise<CheckinResult> => {
    const t = await terminalOf(req);
    return recordCheckin({ sql, config }, { id: t.id, name: t.name, terminal: true }, req.body);
  });
  // 刷脸核餐（8.3.87，docs/FACE_V2.md 第 11 节）：交几帧画面，认出来记一笔（方式「刷脸」），认不出不记、提示扫饭卡码；画面不留
  app.post('/api/canteen-terminal/face', { bodyLimit: 1024 * 1024 }, async (req): Promise<CanteenFaceResult> => {
    const t = await terminalOf(req);
    return recordFaceCheckin({ sql, config }, { id: t.id, name: t.name, terminal: true }, req.body);
  });
  // 自动刷脸（8.4.x，docs/FACE_V2.md 第 11.2 节）：终端的浏览器里也跑找脸模型（有人站到跟前才抓帧），模型文件从这里取；
  // 只是找脸的那个（约 230 KB），只给配对过的终端
  app.get('/api/canteen-terminal/face/detector', async (req, reply) => {
    await terminalOf(req);
    const model = canteenFaceEnabled(config) ? await detectorModel() : null;
    if (!model) throw notFound('这台门店系统没开刷脸');
    return reply.header('content-type', 'application/octet-stream').header('cache-control', 'private, max-age=86400').send(model);
  });
  // 先把认人的模型备好（8.4.x，docs/FACE_V2.md 第 11.6 节）：终端看到有人走过来时叫一声，不等加载完就回
  app.post('/api/canteen-terminal/face/warm', async (req) => {
    await terminalOf(req);
    warmFaceEngine(config);
    return { ok: true };
  });
  // 结果待确认的那笔刷脸：确认作废（已经记上的回那一笔；还没记的作废，原请求之后到了也不写）
  app.post('/api/canteen-terminal/face/:clientKey/abandon', async (req): Promise<CanteenFaceAbandon> => {
    const t = await terminalOf(req);
    return abandonFaceCheckin(sql, t.id, req.params);
  });
  app.post('/api/canteen-terminal/unpair', async (_req, reply) => {
    reply.clearCookie(TERMINAL_COOKIE, { path: '/api/canteen-terminal' });
    return { ok: true };
  });
}
