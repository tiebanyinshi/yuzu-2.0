// 食堂刷脸核餐（8.3.87，店主 2026-12-05「食堂现在能做成扫脸打卡，但是先不要直接切换，先扫码打卡和人脸都有」，
// docs/FACE_V2.md 第 11 节，FV10–FV14）：饭堂门口终端照旧扫饭卡码，旁边加刷脸。
//   · 谁能被认出来：员工账号对上了饭堂身份（staffmp_canteen_links）、账号与饭堂身份都在用、人脸录入（新流程）已通过、
//     最近一次表态是同意**当前版本**的同意书（2026-12-05.2 起写进了食堂核餐这个用途）。别的人照旧扫码。
//   · 怎么认（事务外）：终端交几帧（不转头），每帧跟前恰好一张脸、前后不跳、开头结尾像同一个人；拿开头、结尾两帧的特征在上面那些人里找，
//     每人取两帧里低的那个分数；第一名要过门槛（CANTEEN_FACE.minScore 与打卡门槛里大的那个），且比第二名高出 minMargin。
//     「跟前」（8.4.x 自动刷脸，FV21）：认的是最大的那张脸（离镜头最近的人）；后面排队的小脸（宽不到它的 sideFaceRatio）不算，
//     并排差不多大的两张脸还是「不止一个人」。
//   · 认出来就和扫码一样记一笔（方式 face、记比对分数；一人一餐一次）。事务里先拿这个人的人脸锁、复查上面的条件（期间撤回了同意的不记）。
//   · 画面不留（FV14）：只在内存里算，不落库、不写附件、不写日志。
//   · 结果待确认（终端超时、断网）：终端按操作编号「确认作废」（canteen_face_fences）。作废与写打卡都先拿这个编号的咨询锁：
//     作废先登记的，原请求整笔回滚（OP_ABANDONED）；原请求先写了的，作废只查回那一笔（Codex 审查 #239：只读查回查不到不能断定没记上）。
//   · 服务端收到请求超过 60 秒才轮到写（模型排队太久）就不记了：人早就扫码了，免得晚到的一笔吓人（不靠它下结论）。
// 加锁（docs/LOCKING.md「员工食堂」）：操作编号的咨询锁 → oa_face:<员工账号> 咨询锁 → 饭堂员工一行 FOR SHARE → 写打卡。

import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { CANTEEN_FACE, CANTEEN_FACE_MISS_LABELS, type CanteenFaceAbandon, type CanteenFaceMiss, type CanteenFaceResult } from '@shared/canteen-terminal';
import { frontFaces } from '@shared/face-detect';
import { FACE_CONSENT_VERSION } from '@shared/oa-face';
import type { AppConfig } from '../../config';
import type { Db, Sql, Tx } from '../../db';
import { AppError, conflict } from '../../lib/errors';
import { lockOpKey } from '../../lib/fences';
import { setTxTimeouts } from '../../lib/tx';
import { parse } from '../../lib/validate';
import { decryptFeature } from '../../face/crypto';
import { modelDir } from '../../face/engine';
import { cosine, judgeLiveness, type LivenessFrame } from '../../face/math';
import { DET_MODEL_ANYSIZE } from '../../face/worker';
import { FACE_MODEL, faceEngineOf, faceKeyOf, loadFaceRules, lockFaceStaff } from '../oa';
import { commitCheckin, mealSlotAt, replayed, type CheckinRecorder } from './checkins';

/** 从收到请求到开始写的最长时间（毫秒）：超过就不记（排队太久，人早就扫码了）；结果待确认靠确认作废下结论，不靠它 */
export const FACE_COMMIT_DEADLINE_MS = 60_000;

const FaceInput = z.object({
  clientKey: z.uuid('操作编号不正确'),
  frames: z
    .array(
      z
        .string()
        .min(8)
        .max(Math.ceil((CANTEEN_FACE.maxFrameBytes * 4) / 3) + 8),
    )
    .min(2, '至少两帧画面')
    .max(4, '最多四帧画面'),
});

/** 刷脸可用：配了人脸比对（密钥）且模型在（不加载模型） */
export function canteenFaceEnabled(config: AppConfig): boolean {
  return !!faceKeyOf(config) && !!faceEngineOf(config);
}

/**
 * 找脸模型的文件（8.4.x 自动刷脸）：终端的浏览器里也跑找脸，知道有人站到跟前了才抓帧；只是找脸的那个（约 230 KB），认人的特征模型不给。
 * 给的是「任意尺寸」那一份（权重同服务端的找脸模型，第 11.6 节）：终端在 256×192 的小画面上找；没更新的终端照旧按 640×640 用它也行。
 * 读一次留在内存里；文件缺了回 null
 */
let detectorFile: Promise<Buffer | null> | null = null;
export function detectorModel(): Promise<Buffer | null> {
  detectorFile ??= readFile(join(modelDir(), DET_MODEL_ANYSIZE)).catch(() => {
    detectorFile = null;
    return null;
  });
  return detectorFile;
}

/**
 * 先把认人的模型备好（8.4.x，第 11.6 节，店主 2026-12-10「人需要站在前面等5秒钟」）：终端看到有人走过来时叫一声（最多一分钟一次），
 * 模型闲置放掉了的先起起来，人站到跟前交帧时不用再等加载。不等加载完；没开刷脸的什么都不做
 */
export function warmFaceEngine(config: AppConfig): void {
  if (canteenFaceEnabled(config)) faceEngineOf(config)?.warm();
}

const unavailable = () => new AppError(503, 'FACE_UNAVAILABLE', '刷脸暂时用不了：请扫饭卡码');
const miss = (reason: CanteenFaceMiss): CanteenFaceResult => ({ status: 'unrecognized', reason, message: CANTEEN_FACE_MISS_LABELS[reason] });
const round3 = (n: number) => Math.round(n * 1000) / 1000;

/** 能被认出来的人的条件（staff s、饭堂身份 ce、录入 e 都在 FROM 里） */
const ELIGIBLE = (db: Db) => db`
  s.active AND ce.active AND e.status = 'approved' AND e.v2
  AND (SELECT c.kind = 'agree' AND c.version = ${FACE_CONSENT_VERSION}
       FROM oa_face_consents c WHERE c.staff_id = s.id ORDER BY c.id DESC LIMIT 1)`;

type Candidate = { employeeId: number; staffId: number; features: number[][] };

/** 候选人与他们的特征（只取当前密钥、当前模型算的；旧流程的录入、还没算特征的不在里面） */
async function candidates(db: Db, config: AppConfig): Promise<Candidate[]> {
  const key = faceKeyOf(config);
  if (!key) return [];
  const rows = await db<{ employeeId: number; staffId: number; iv: Buffer; tag: Buffer; ciphertext: Buffer; keyId: string }[]>`
    SELECT l.employee_id, l.staff_id, f.iv, f.tag, f.ciphertext, f.key_id
    FROM staffmp_canteen_links l
    JOIN staff s ON s.id = l.staff_id
    JOIN canteen_employees ce ON ce.id = l.employee_id
    JOIN oa_face_enrollments e ON e.staff_id = l.staff_id
    JOIN oa_face_features f ON f.enrollment_id = e.id
    WHERE ${ELIGIBLE(db)} AND f.model = ${FACE_MODEL} AND f.key_id = ${key.id}
    ORDER BY l.employee_id, f.photo_no`;
  const byEmployee = new Map<number, Candidate>();
  for (const r of rows) {
    const id = Number(r.employeeId);
    const c = byEmployee.get(id) ?? { employeeId: id, staffId: Number(r.staffId), features: [] };
    c.features.push(decryptFeature(key, r));
    byEmployee.set(id, c);
  }
  return [...byEmployee.values()];
}

/** 1:N 找人（纯计算，用例里核对）：每人取开头、结尾两帧里低的那个分数；过门槛且比第二名高出 margin 才算认出 */
export function pickCandidate(
  probes: number[][],
  people: { employeeId: number; features: number[][] }[],
  rule: { threshold: number; margin: number },
): { employeeId: number; score: number; second: number | null } | { miss: 'no_match' | 'ambiguous'; score: number | null; second: number | null } {
  const scored = people.map((p) => ({ employeeId: p.employeeId, score: Math.min(...probes.map((q) => Math.max(...p.features.map((f) => cosine(q, f))))) })).sort((a, b) => b.score - a.score);
  const [first, second] = scored;
  if (!first || first.score < rule.threshold) return { miss: 'no_match', score: first?.score ?? null, second: second?.score ?? null };
  if (second && first.score - second.score < rule.margin) return { miss: 'ambiguous', score: first.score, second: second.score };
  return { employeeId: first.employeeId, score: first.score, second: second?.score ?? null };
}

/** 刷脸核餐：认出来按扫码的规则记一笔；认不出回 unrecognized（不记、终端提示扫饭卡码） */
export async function recordFaceCheckin(deps: { sql: Sql; config: AppConfig }, recorder: CheckinRecorder, raw: unknown, nowMs = Date.now()): Promise<CanteenFaceResult> {
  const startedAt = Date.now();
  const input = parse(FaceInput, raw);
  const { sql, config } = deps;
  // 同一个操作编号已经记过：原样返回（回复没收到时重提）
  const replay = await replayed(sql, input.clientKey);
  if (replay) return { ...replay, score: replay.checkin.faceScore ?? 0 };
  const slot = await mealSlotAt(sql, config, nowMs);
  const engine = faceEngineOf(config);
  if (!engine || !faceKeyOf(config)) throw unavailable();

  // 量每一帧（开头、结尾算特征）；画面只在这里用，不保存
  const measured: LivenessFrame[] = [];
  for (const [i, data] of input.frames.entries()) {
    const step = i === 0 ? 'start' : i === input.frames.length - 1 ? 'end' : i - 1;
    const r = await engine.measure(Buffer.from(data, 'base64'), { feature: step === 'start' || step === 'end' });
    if (!r.ok) {
      if (r.reason === 'unavailable') throw unavailable();
      return miss('unreadable');
    }
    // 只看跟前的脸：主脸（最大的，模型进程按它算特征）与跟它差不多大的；后面排队的小脸不算
    measured.push({ step, measure: { ...r.measure, faces: frontFaces(r.measure.faces, CANTEEN_FACE.sideFaceRatio) } });
  }
  const counts = measured.map((f) => f.measure.faces.length);
  if (counts.some((n) => n === 0)) return miss('no_face');
  if (counts.some((n) => n > 1)) return miss('many_faces');
  // 中间几帧当「动作」帧用不上（没有动作）：只核对一张脸、不跳、开头结尾像同一个人
  const steady = judgeLiveness([], measured);
  if (!steady.ok) return miss(steady.failure === 'face' ? 'no_face' : 'unsteady');

  const probes = [measured[0]!.measure.feature, measured[measured.length - 1]!.measure.feature].filter((f): f is number[] => !!f);
  if (probes.length < 2) return miss('no_face');
  const rules = await loadFaceRules(sql);
  const rule = { threshold: Math.max(CANTEEN_FACE.minScore, rules.threshold), margin: CANTEEN_FACE.minMargin };
  const people = await candidates(sql, config);
  const pick = pickCandidate(probes, people, rule);
  if ('miss' in pick) return miss(pick.miss);
  const person = people.find((p) => p.employeeId === pick.employeeId)!;

  if (Date.now() - startedAt > FACE_COMMIT_DEADLINE_MS) throw new AppError(503, 'FACE_TIMEOUT', '刷脸排队太久了，这次没记：请扫饭卡码');
  const result = await commitCheckin(sql, recorder, {
    clientKey: input.clientKey,
    employeeId: pick.employeeId,
    method: 'face',
    faceScore: round3(pick.score),
    note: '',
    atMs: nowMs,
    slot,
    byCode: false,
    prelude: async (tx: Tx) => {
      // 与「确认作废」串行：终端已经作废了这个编号的，整笔回滚
      await assertNotFaceFenced(tx, input.clientKey);
      // 与撤回同意、换录入串行：算的时候撤回了同意、录入被停用的，不记
      await lockFaceStaff(tx, person.staffId);
      const [still] = await tx`
        SELECT 1 FROM staffmp_canteen_links l
        JOIN staff s ON s.id = l.staff_id
        JOIN canteen_employees ce ON ce.id = l.employee_id
        JOIN oa_face_enrollments e ON e.staff_id = l.staff_id
        WHERE l.staff_id = ${person.staffId} AND l.employee_id = ${person.employeeId} AND ${ELIGIBLE(tx)}`;
      if (!still) throw new AppError(409, 'FACE_CHANGED', '这位同事的人脸刚停用或撤回了同意：请扫饭卡码');
    },
  });
  return { ...result, score: round3(pick.score) };
}

/** 写刷脸打卡之前：拿操作编号的咨询锁（与确认作废同一把），已作废的整笔回滚 */
async function assertNotFaceFenced(tx: Tx, clientKey: string): Promise<void> {
  await lockOpKey(tx, clientKey);
  const [fenced] = await tx`SELECT 1 FROM canteen_face_fences WHERE client_key = ${clientKey}`;
  if (fenced) throw conflict('OP_ABANDONED', '这一笔刷脸已经确认作废：请扫饭卡码');
}

/**
 * 结果待确认的那笔刷脸「确认作废」：在操作编号的咨询锁里，这台终端已经记上的回那一笔（不作废）；别的终端记的不认；
 * 还没记的登记作废（重复作废不报错），之后原请求就算到了也不会写
 */
export async function abandonFaceCheckin(sql: Sql, terminalId: number, params: unknown): Promise<CanteenFaceAbandon> {
  const { clientKey } = parse(z.object({ clientKey: z.uuid('操作编号不正确') }), params);
  return sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    await lockOpKey(tx, clientKey);
    const [row] = await tx<{ terminalId: number | null }[]>`SELECT terminal_id FROM canteen_checkins WHERE client_key = ${clientKey}`;
    if (row) {
      if (Number(row.terminalId) !== terminalId) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号不是这台终端的');
      return { status: 'recorded' as const, checkin: (await replayed(tx, clientKey))!.checkin };
    }
    const [mine] = await tx<{ terminalId: number }[]>`
      INSERT INTO canteen_face_fences (client_key, terminal_id) VALUES (${clientKey}, ${terminalId})
      ON CONFLICT (client_key) DO NOTHING RETURNING terminal_id`;
    if (!mine) {
      const [f] = await tx<{ terminalId: number }[]>`SELECT terminal_id FROM canteen_face_fences WHERE client_key = ${clientKey}`;
      if (Number(f!.terminalId) !== terminalId) throw conflict('IDEMPOTENCY_CONFLICT', '这个操作编号不是这台终端的');
    }
    return { status: 'abandoned' as const, checkin: null };
  });
}
