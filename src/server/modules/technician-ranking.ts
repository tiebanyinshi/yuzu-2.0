// 技师榜单（技师板块第 5 批，店主 2026-12-16，docs/TECH_1216.md 第 6、7 节；JF11–JF14、JF18、JF22、JF25，改了 TR1、TR3、TR8）。
//   · 对客屏读的三张榜与「全部技师」、技师详情：只读、不加锁、不写；名次按今天之前的 N 个整营业日（门店时区）算，
//     一天之内不跳；空闲、在忙按钟房实时算（与钟房同一份 clockroomBoard）。不给姓名、手机、客人、手牌与房间（TR6）。
//   · 后台「对客屏 → 技师榜单」：口径存设置 technician_ranking（按店），缺照片、没开对客展示的名单。
//   · 照片：名册上最多 3 张（photo_id 是第 1 张 / 封面，迁移 708 加了 photo2_id、photo3_id），按门店、按内容去重，只追加；
//     换、去掉照片记审计「保存技师」。

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { techFilterOf, type BoardTechnician } from '@shared/clockroom';
import { MAX_IMAGE_BYTES } from '@shared/requests';
import { can } from '@shared/permissions';
import { gradeLabel } from '@shared/technicians';
import {
  DEFAULT_TECHNICIAN_RANKING_RULES,
  EMPTY_STATS,
  hiredDaysOf,
  isNewcomer,
  MAX_PINNED_NEWCOMERS,
  MAX_RANKING_WEIGHT,
  photoUrlsOf,
  RANKING_BOARD_SIZE_RANGE,
  RANKING_MIN_CLOCKS_MAX,
  RANKING_NEWCOMER_DAYS_RANGE,
  RANKING_WINDOW_CHOICES,
  rankBoards,
  rankingWindow,
  technicianPhotoUrl,
  TECH_PHOTO_SLOTS,
  withRankingDefaults,
  yearsInStoreOf,
  type CustomerBoard,
  type CustomerRankingView,
  type CustomerTech,
  type CustomerTechDetail,
  type CustomerTechStatus,
  type RankingCandidate,
  type RankingStats,
  type TechnicianRankingAdmin,
  type TechnicianRankingRules,
  type TechPhotoSlot,
} from '@shared/technician-ranking';
import type { Db, Sql, TransactionSource } from '../db';
import { guard, guardAny } from '../auth/guard';
import type { Deps } from '../lib/context';
import { ctxOf } from '../lib/context';
import { badRequest, conflict, notFound, unprocessable } from '../lib/errors';
import { auditOp } from '../lib/op-audit';
import { saveRuleSetting } from '../lib/rule-settings';
import { settingRow, type SettingSource } from '../lib/store-settings';
import { idParam, parse } from '../lib/validate';
import { currentStoreId } from '../lib/store-context';
import { clockroomBoard } from './clockroom';
import { cleanupQuarantinedAfterCommit, placeBufferBlob, readBlobBuffer, registerBlobObject, withBlobGcSharedLock } from './blobs';
import { sniffImage } from '../lib/image-type';

export const RANKING_SETTING_KEY = 'technician_ranking';

export async function loadRankingRules(db: SettingSource): Promise<TechnicianRankingRules> {
  const row = await settingRow<Partial<TechnicianRankingRules>>(db, RANKING_SETTING_KEY);
  return withRankingDefaults(row?.value);
}

const weight = z.number('权重要写数字').int('权重写 0–10 的整数').min(0, '权重写 0–10 的整数').max(MAX_RANKING_WEIGHT, '权重写 0–10 的整数');
const RulesInput = z
  .object({
    windowDays: z.union(RANKING_WINDOW_CHOICES.map((n) => z.literal(n)) as [z.ZodLiteral<7>, z.ZodLiteral<14>, z.ZodLiteral<30>], '统计周期只有 7、14、30 天'),
    newcomerDays: z
      .number('新人天数要写数字')
      .int('新人天数写整数')
      .min(RANKING_NEWCOMER_DAYS_RANGE[0], `新人天数在 ${RANKING_NEWCOMER_DAYS_RANGE[0]}–${RANKING_NEWCOMER_DAYS_RANGE[1]} 天之间`)
      .max(RANKING_NEWCOMER_DAYS_RANGE[1], `新人天数在 ${RANKING_NEWCOMER_DAYS_RANGE[0]}–${RANKING_NEWCOMER_DAYS_RANGE[1]} 天之间`),
    pinnedNewcomers: z
      .array(z.number().int().positive())
      .max(MAX_PINNED_NEWCOMERS, `新人榜最多置顶 ${MAX_PINNED_NEWCOMERS} 位`)
      .refine((l) => new Set(l).size === l.length, '置顶的技师重复了'),
    weights: z.object({ designated: weight, call: weight, extension: weight }).strict(),
    overallIncludesExtension: z.boolean(),
    minClocks: z.number('上榜钟数要写数字').int('上榜钟数写整数').min(0, '上榜钟数不能为负').max(RANKING_MIN_CLOCKS_MAX, `上榜钟数最多 ${RANKING_MIN_CLOCKS_MAX}`),
    boardSize: z
      .number('每榜几位要写数字')
      .int('每榜几位写整数')
      .min(RANKING_BOARD_SIZE_RANGE[0], `每榜显示 ${RANKING_BOARD_SIZE_RANGE[0]}–${RANKING_BOARD_SIZE_RANGE[1]} 位`)
      .max(RANKING_BOARD_SIZE_RANGE[1], `每榜显示 ${RANKING_BOARD_SIZE_RANGE[0]}–${RANKING_BOARD_SIZE_RANGE[1]} 位`),
    display: z.object({ star: z.boolean().optional().default(false), status: z.boolean(), popularity: z.boolean(), overallClocks: z.boolean() }).strict(),
  })
  .strict();

/**
 * 统计周期内每位技师的钟数：已下钟的钟单（钟单的营业日在窗口里）挂的、没作废的明细；加钟单列，点钟、扩钟、轮钟不含加钟
 * （与技师业绩报表同一个分法，technicians.ts technicianReport）
 */
async function statsOf(db: Db, from: string, to: string): Promise<Map<number, RankingStats>> {
  const rows = await db<{ technicianId: number; designated: number; call: number; rotation: number; extension: number }[]>`
    SELECT s.technician_id,
           coalesce(sum(l.quantity) FILTER (WHERE NOT l.clock_extension AND l.call_type = 'designated'), 0)::int AS designated,
           coalesce(sum(l.quantity) FILTER (WHERE NOT l.clock_extension AND l.call_type = 'call'), 0)::int AS call,
           coalesce(sum(l.quantity) FILTER (WHERE NOT l.clock_extension AND l.call_type NOT IN ('designated', 'call')), 0)::int AS rotation,
           coalesce(sum(l.quantity) FILTER (WHERE l.clock_extension), 0)::int AS extension
    FROM technician_sessions s JOIN technicians t ON t.id = s.technician_id JOIN bill_lines l ON l.session_id = s.id
    WHERE s.status = 'done' AND l.status = 'active' AND t.store_id = ${currentStoreId()}
      AND s.business_date BETWEEN ${from}::date AND ${to}::date
    GROUP BY 1`;
  return new Map(rows.map((r) => [Number(r.technicianId), { designated: r.designated, call: r.call, rotation: r.rotation, extension: r.extension }]));
}

interface ProfileRow {
  id: number;
  techNo: string;
  name: string;
  nickname: string;
  kind: string;
  grade: string;
  hiredOn: string | null;
  listed: boolean;
  suspendedAt: string | null;
  customerVisible: boolean;
  intro: string;
  skillTags: string[];
  photoId: number | null;
  photo2Id: number | null;
  photo3Id: number | null;
}

/** 在职技师的对客资料，按名册顺序 */
async function profilesOf(db: Db): Promise<ProfileRow[]> {
  const rows = await db<ProfileRow[]>`
    SELECT t.id, t.tech_no, t.name, t.nickname, t.kind, t.grade, to_char(t.hired_on, 'YYYY-MM-DD') AS hired_on, t.listed, t.suspended_at,
           t.customer_visible, t.intro, t.skill_tags, t.photo_id, t.photo2_id, t.photo3_id
    FROM technicians t
    WHERE t.store_id = ${currentStoreId()} AND t.active
    ORDER BY t.sort_order, (t.tech_no ~ '^[0-9]+$') DESC, length(t.tech_no), t.tech_no COLLATE "C", t.id`;
  return rows.map((r) => ({
    ...r,
    id: Number(r.id),
    photoId: r.photoId === null ? null : Number(r.photoId),
    photo2Id: r.photo2Id === null ? null : Number(r.photo2Id),
    photo3Id: r.photo3Id === null ? null : Number(r.photo3Id),
  }));
}
const photosOf = (p: ProfileRow) => photoUrlsOf([p.photoId, p.photo2Id, p.photo3Id]);

/**
 * 钟房的状态 → 对客的三种（JF25）：在钟上、已派待上、暂离 = 在忙；上了牌没钟 = 空闲；休假、今天没上牌 = 今天休息；
 * 停牌的不上对客屏（返回 null）。在钟上的给大约几分钟后空
 */
export function customerStatusOf(t: BoardTechnician | undefined, plannedEnd: number | null, now: number): { status: CustomerTechStatus; freeInMinutes: number | null } | null {
  if (!t) return { status: 'rest', freeInMinutes: null };
  switch (techFilterOf(t)) {
    case 'suspended':
      return null;
    case 'serving':
      return { status: 'busy', freeInMinutes: plannedEnd === null ? null : Math.max(0, Math.ceil((plannedEnd - now) / 60_000)) };
    case 'waiting':
    case 'rest':
      return { status: 'busy', freeInMinutes: null };
    case 'idle':
    case 'brought':
      return { status: 'idle', freeInMinutes: null };
    default:
      return { status: 'rest', freeInMinutes: null };
  }
}

interface Computed {
  serverTime: string;
  businessDate: string;
  refreshSeconds: number;
  kindsDict: string[];
  rules: TechnicianRankingRules;
  window: { days: number; from: string; to: string };
  profiles: ProfileRow[];
  candidates: RankingCandidate[];
  ranked: ReturnType<typeof rankBoards>;
}

async function compute(db: Db, deps: Deps): Promise<Computed> {
  const board = await clockroomBoard(db, deps);
  const now = new Date(board.serverTime).getTime();
  const rules = await loadRankingRules(db);
  const window = rankingWindow(board.businessDate, rules.windowDays);
  const [profiles, stats] = await Promise.all([profilesOf(db), statsOf(db, window.from, window.to)]);
  const onBoard = new Map(board.technicians.map((t) => [t.id, t]));
  const sessionEnd = new Map(
    board.sessions.map((s) => {
      const started = s.status === 'serving' && s.startedAt ? new Date(s.startedAt).getTime() : null;
      // 包房终端暂停计时（迁移 990）：看板的计划下钟已经顺延了暂停的时长
      return [s.id, started === null ? null : s.plannedEnd ? new Date(s.plannedEnd).getTime() : started + s.minutes * 60_000] as const;
    }),
  );
  const candidates: RankingCandidate[] = profiles.map((p, order) => {
    const t = onBoard.get(p.id);
    const st = customerStatusOf(t, t?.busy ? (sessionEnd.get(t.busy.sessionId) ?? null) : null, now);
    const hiredDays = hiredDaysOf(p.hiredOn, board.businessDate);
    return {
      id: p.id,
      techNo: p.techNo,
      order,
      hiredOn: p.hiredOn,
      hiredDays,
      // 上榜条件（docs/TECH_1216.md 第 6 节）：在职（profilesOf 只取在职的）、挂牌、今天没停牌、有照片、开了对客展示
      eligible: st !== null && p.listed && p.suspendedAt === null && p.customerVisible && photosOf(p).length > 0,
      status: st?.status ?? 'rest',
      freeInMinutes: st?.freeInMinutes ?? null,
      star: null,
      stats: stats.get(p.id) ?? EMPTY_STATS,
    };
  });
  return {
    serverTime: board.serverTime,
    businessDate: board.businessDate,
    refreshSeconds: board.techRules.rankingRefreshSeconds,
    kindsDict: board.kinds,
    rules,
    window,
    profiles,
    candidates,
    ranked: rankBoards(candidates, rules),
  };
}

function customerTech(c: Computed, p: ProfileRow): CustomerTech {
  const cand = c.candidates.find((x) => x.id === p.id)!;
  const d = c.rules.display;
  return {
    id: p.id,
    techNo: p.techNo,
    name: p.nickname || p.name,
    kind: p.kind,
    grade: p.grade,
    gradeLabel: gradeLabel(p.grade as never),
    star: null,
    photos: photosOf(p),
    intro: p.intro,
    skillTags: p.skillTags,
    status: cand.status,
    freeInMinutes: cand.freeInMinutes,
    hiredDays: cand.hiredDays,
    yearsInStore: yearsInStoreOf(p.hiredOn, c.businessDate),
    popularity: d.popularity ? (c.ranked.popularity.get(p.id) ?? 0) : null,
    clocks: d.overallClocks ? (c.ranked.clocks.get(p.id) ?? 0) : null,
  };
}

/** 对客屏读的三张榜与全部技师（docs/TECH_1216.md 第 6 节；第 6 批座位屏用） */
export async function customerRanking(db: Db, deps: Deps): Promise<CustomerRankingView> {
  const c = await compute(db, deps);
  const shown = new Set([...Object.values(c.ranked.boards).flatMap((b) => b.map((e) => e.techId)), ...c.ranked.all]);
  const techs = c.profiles.filter((p) => shown.has(p.id)).map((p) => customerTech(c, p));
  const used = new Set(techs.map((t) => t.kind).filter(Boolean));
  const extra = [...used].filter((k) => !c.kindsDict.includes(k)).sort((a, b) => a.localeCompare(b, 'zh-CN'));
  return {
    serverTime: c.serverTime,
    businessDate: c.businessDate,
    window: c.window,
    refreshSeconds: c.refreshSeconds,
    display: c.rules.display,
    newcomerDays: c.rules.newcomerDays,
    kinds: [...c.kindsDict.filter((k) => used.has(k)), ...extra],
    techs,
    boards: c.ranked.boards,
    all: c.ranked.all,
  };
}

/** 技师详情：只给能上对客屏的（没开对客展示、没照片、停牌、离职的 404，与不存在一样） */
export async function customerTechDetail(db: Db, deps: Deps, id: number): Promise<CustomerTechDetail> {
  const c = await compute(db, deps);
  const p = c.profiles.find((x) => x.id === id);
  const cand = c.candidates.find((x) => x.id === id);
  if (!p || !cand?.eligible) throw notFound('这位技师不在对客屏上');
  const ranks = (Object.entries(c.ranked.boards) as [CustomerBoard, CustomerRankingView['boards'][CustomerBoard]][]).flatMap(([board, list]) =>
    list.filter((e) => e.techId === id).map((e) => ({ board, rank: e.rank, pinned: e.pinned })),
  );
  return { serverTime: c.serverTime, businessDate: c.businessDate, window: c.window, display: c.rules.display, tech: customerTech(c, p), ranks };
}

/** 后台「对客屏 → 技师榜单」：口径与在职技师的上榜条件、钟数 */
export async function rankingAdmin(db: Db, deps: Deps, can: { edit: boolean; roster: boolean }): Promise<TechnicianRankingAdmin> {
  const c = await compute(db, deps);
  const [meta] = await db<{ updatedAt: string; updatedBy: string | null }[]>`
    SELECT s.updated_at, st.display_name AS updated_by FROM settings s LEFT JOIN staff st ON st.id = s.updated_by WHERE s.key = ${RANKING_SETTING_KEY}`;
  return {
    rules: c.rules,
    defaults: DEFAULT_TECHNICIAN_RANKING_RULES,
    updatedAt: meta ? new Date(meta.updatedAt).toISOString() : null,
    updatedBy: meta?.updatedBy ?? null,
    businessDate: c.businessDate,
    window: c.window,
    canEdit: can.edit,
    canEditRoster: can.roster,
    technicians: c.profiles.map((p) => {
      const cand = c.candidates.find((x) => x.id === p.id)!;
      return {
        id: p.id,
        techNo: p.techNo,
        name: p.nickname ? `${p.nickname}（${p.name}）` : p.name,
        kind: p.kind,
        listed: p.listed,
        suspended: p.suspendedAt !== null,
        customerVisible: p.customerVisible,
        photoCount: photosOf(p).length,
        hiredOn: p.hiredOn,
        hiredDays: cand.hiredDays,
        newcomer: isNewcomer(cand.hiredDays, c.rules.newcomerDays),
        clocks: c.ranked.clocks.get(p.id) ?? 0,
        popularity: c.ranked.popularity.get(p.id) ?? 0,
      };
    }),
  };
}

/** 置顶的只能是本店在职的技师（是不是新人不拦：过了新人期的自动不显示） */
async function assertPinned(db: Db, ids: number[]) {
  if (ids.length === 0) return;
  const rows = await db<{ id: number }[]>`SELECT id FROM technicians WHERE store_id = ${currentStoreId()} AND active AND id IN ${db(ids)}`;
  if (rows.length !== ids.length) throw badRequest('置顶的技师不在名册上或已离职，请刷新后重选', { field: 'pinnedNewcomers' });
}

// ───────────────────────── 照片 ─────────────────────────

/** version：页面看到的照片版本号（名册里带着）；对不上说明别人刚改过，拒绝（没收到结果的原样重提也不会覆盖后来的修改） */
const Version = z.number('缺少照片的版本号，请刷新页面').int().min(0);
/** slot：第几张（1 是封面，迁移 708 起最多 3 张；不带是第 1 张，旧页面照旧能用） */
const Slot = z.union(TECH_PHOTO_SLOTS.map((n) => z.literal(n)) as [z.ZodLiteral<1>, z.ZodLiteral<2>, z.ZodLiteral<3>], '照片只有第 1–3 张').default(1);
const PhotoInput = z.union([
  z.object({ remove: z.literal(true), version: Version, slot: Slot }).strict(),
  z
    .object({
      mime: z.enum(['image/jpeg', 'image/png', 'image/webp'], '只能上传 JPEG、PNG、WebP 图片'),
      data: z.string('照片内容为空').min(16, '照片内容为空').max(1_500_000, '照片太大'),
      version: Version,
      slot: Slot,
    })
    .strict(),
]);
const SLOT_COLUMN: Record<TechPhotoSlot, 'photo_id' | 'photo2_id' | 'photo3_id'> = { 1: 'photo_id', 2: 'photo2_id', 3: 'photo3_id' };

export interface PhotoResult {
  /** 这一张的地址 */
  photoUrl: string | null;
  photoVersion: number;
  /** 三张的地址（按第 1、2、3 张，空的为 null） */
  photoUrls: (string | null)[];
}

/**
 * 换（或去掉）一位技师的照片。按版本号写（与换房间同一个做法）：
 *   · 版本号与现在的一样：照办（与现在相同的不算改动，版本号不变）；改了的版本号加 1、记审计；
 *   · 现在的版本号正好大 1、照片就是这次要的：是同一个请求没收到结果的重提，原样返回；
 *   · 其余（别人在这之后改过）：拒绝 PHOTO_CHANGED，不覆盖别人的修改。
 */
export async function saveTechnicianPhoto(db: Sql, config: object, id: number, raw: unknown, actor: { id: number }, ip: string): Promise<PhotoResult> {
  const input = parse(PhotoInput, raw);
  let image: { sha: string; mime: string; buf: Buffer } | null = null;
  if (!('remove' in input)) {
    const buf = Buffer.from(input.data, 'base64');
    if (buf.length === 0) throw badRequest('照片内容为空');
    if (buf.length > MAX_IMAGE_BYTES) throw unprocessable('IMAGE_TOO_LARGE', '照片压缩后仍超过 1 MB，请换一张或裁小一点');
    const mime = sniffImage(buf);
    if (!mime || mime !== input.mime) throw unprocessable('IMAGE_INVALID', '文件不是有效的 JPEG、PNG 或 WebP 图片');
    image = { sha: createHash('sha256').update(buf).digest('hex'), mime, buf };
  }
  const runTx = (conn: TransactionSource, storage: 'db' | 'external' | null) =>
    conn.begin(async (tx) => {
      // 名册的写法：先锁技师那一行（docs/LOCKING.md「技师榜单」，持 blob_gc 共享锁之后）
      const [before] = await tx<{ techNo: string; name: string; photoId: number | null; photo2Id: number | null; photo3Id: number | null; photoVersion: number }[]>`
        SELECT tech_no, name, photo_id, photo2_id, photo3_id, photo_version FROM technicians WHERE id = ${id} AND store_id = ${currentStoreId()} FOR UPDATE`;
      if (!before) throw notFound('技师不存在');
      const slots = [before.photoId, before.photo2Id, before.photo3Id].map((x) => (x === null ? null : Number(x)));
      const prev = slots[input.slot - 1]!;
      const urls = (list: (number | null)[]) => list.map((x) => technicianPhotoUrl(x));
      // 这次要的照片：同一家店同一张图只存一份
      let photoId: number | null = null;
      let insertedExternal = false;
      if (image) {
        const [hit] = await tx<{ id: number }[]>`SELECT id FROM technician_photos WHERE store_id = ${currentStoreId()} AND sha256 = ${image.sha}`;
        photoId = hit ? Number(hit.id) : null;
        if (photoId === null && before.photoVersion === input.version) {
          if (storage === null) return null;
          let row: { id: number } | undefined;
          if (storage === 'external') {
            const objectId = await registerBlobObject(tx, { domain: 'media', sha256: image.sha, sizeBytes: image.buf.length });
            [row] = await tx<{ id: number }[]>`
              INSERT INTO technician_photos (store_id, sha256, mime, data, size_bytes, created_by, storage, object_id)
              VALUES (${currentStoreId()}, ${image.sha}, ${image.mime}, ${null}, ${image.buf.length}, ${actor.id}, 'external', ${objectId})
              ON CONFLICT (store_id, sha256) DO NOTHING RETURNING id`;
            insertedExternal = true;
          } else {
            [row] = await tx<{ id: number }[]>`
              INSERT INTO technician_photos (store_id, sha256, mime, data, size_bytes, created_by)
              VALUES (${currentStoreId()}, ${image.sha}, ${image.mime}, ${image.buf}, ${image.buf.length}, ${actor.id})
              ON CONFLICT (store_id, sha256) DO NOTHING RETURNING id`;
          }
          photoId = Number(row?.id ?? (await tx<{ id: number }[]>`SELECT id FROM technician_photos WHERE store_id = ${currentStoreId()} AND sha256 = ${image.sha}`)[0]!.id);
        }
      }
      const wantsNone = !image;
      const current = { photoUrl: technicianPhotoUrl(prev), photoVersion: before.photoVersion, photoUrls: urls(slots) };
      if (before.photoVersion !== input.version) {
        const replay = before.photoVersion === input.version + 1 && (wantsNone ? prev === null : photoId !== null && prev === photoId);
        if (replay) return { result: current, insertedExternal };
        throw conflict('PHOTO_CHANGED', '这位技师的照片刚被别人改过，请关掉编辑框、刷新后再传');
      }
      if (prev === photoId) return { result: current, insertedExternal };
      const version = before.photoVersion + 1;
      await tx`UPDATE technicians SET ${tx(SLOT_COLUMN[input.slot])} = ${photoId}, photo_version = ${version}, updated_at = now() WHERE id = ${id}`;
      const after = slots.map((x, i) => (i === input.slot - 1 ? photoId : x));
      await auditOp(
        tx,
        { actor, ip },
        {
          action: 'technician_saved',
          targetType: 'technician',
          targetId: id,
          detail: {
            name: before.name,
            slot: input.slot,
            before: { photoId: prev },
            after: { photoId },
            summary: `${photoId === null ? '去掉' : prev === null ? '上传' : '更换'}技师照片${input.slot === 1 ? '' : `（第 ${input.slot} 张）`} ${before.techNo} ${before.name}`,
          },
        },
      );
      return { result: { photoUrl: technicianPhotoUrl(photoId), photoVersion: version, photoUrls: urls(after) }, insertedExternal };
    });

  if (!image) {
    const outcome = await runTx(db, 'db');
    return outcome!.result;
  }
  const uploaded = image;
  return withBlobGcSharedLock(db, async (conn) => {
    let storage: 'db' | 'external' | null = null;
    for (let pass = 0; pass < 2; pass++) {
      if (storage === null) {
        let needsPut = pass > 0;
        if (pass === 0) {
          const [tech] = await conn<{ photoVersion: number }[]>`SELECT photo_version FROM technicians WHERE id = ${id} AND store_id = ${currentStoreId()}`;
          if (!tech) throw notFound('技师不存在');
          if (tech.photoVersion === input.version) {
            const [hit] = await conn<{ id: number }[]>`SELECT id FROM technician_photos WHERE store_id = ${currentStoreId()} AND sha256 = ${uploaded.sha}`;
            needsPut = !hit;
          }
        }
        if (needsPut) storage = await placeBufferBlob(conn, config, 'media', uploaded.sha, uploaded.buf);
      }
      const outcome = await runTx(conn, storage);
      if (outcome) {
        if (outcome.insertedExternal) await cleanupQuarantinedAfterCommit(config, 'media', uploaded.sha);
        return outcome.result;
      }
    }
    throw conflict('PHOTO_CHANGED', '这位技师的照片刚被别人改过，请关掉编辑框、刷新后再传');
  });
}

/** 回一张本店的技师照片（forGuests：给客人看的，只给本人同意了的）。照片的内容不会变（按内容去重、只追加）：员工侧浏览器长期缓存 */
export async function sendTechnicianPhoto(deps: Deps, req: FastifyRequest, reply: FastifyReply, opts: { forGuests?: boolean } = {}) {
  const { sql } = deps;
  const { id } = parse(idParam, req.params);
  // 给客人看的（对客按摩两只 APK）：只给在职、挂牌、本人签字同意（「对客展示」，JF22）的
  const consented = sql`AND EXISTS (SELECT 1 FROM technicians t WHERE p.id IN (t.photo_id, t.photo2_id, t.photo3_id) AND t.store_id = ${currentStoreId()} AND t.active AND t.listed AND t.customer_visible)`;
  const [img] = await sql<{ mime: string; sizeBytes: number; data: Buffer | null; storage: 'db' | 'external'; objectKey: string | null }[]>`
    SELECT p.mime, p.size_bytes, p.data, p.storage, o.key AS object_key
    FROM technician_photos p LEFT JOIN blob_objects o ON o.id = p.object_id
    WHERE p.id = ${id} AND p.store_id = ${currentStoreId()} ${opts.forGuests ? consented : sql``}`;
  if (!img) throw notFound('照片不存在');
  const data = await readBlobBuffer(
    sql,
    deps.config,
    { storage: img.storage, data: img.data, objectKey: img.objectKey, sizeBytes: Number(img.sizeBytes) },
    { staffId: req.actor.id, via: 'technician_photo' },
  );
  // 本人随时能收回同意（JF22）：客人的电视上只缓存一小时，员工侧照旧留一年
  reply.header('content-type', img.mime).header('cache-control', opts.forGuests ? 'private, max-age=3600' : 'private, max-age=31536000, immutable');
  return reply.send(data);
}

export function registerTechnicianRankingRoutes(app: FastifyInstance, deps: Deps) {
  const { sql } = deps;
  // 只读：维护名册、钟房、上钟轮播任一项权限都能看（沿用 TR1 的三项；对客屏的设备账号给「技师上钟轮播」就能读，第 6 批）
  const read = guardAny('technician.manage', 'technician.dispatch', 'technician.board');
  app.get('/api/technician-ranking', { preHandler: read }, async () => customerRanking(sql, deps));
  app.get('/api/technician-ranking/techs/:id', { preHandler: read }, async (req) => customerTechDetail(sql, deps, parse(idParam, req.params).id));
  // 后台「对客屏 → 技师榜单」：维护名册、改门店规则的能看；改口径要「修改门店规则」（与技师规则一样）
  app.get('/api/admin/technician-ranking', { preHandler: guardAny('settings.manage', 'technician.manage') }, async (req) =>
    rankingAdmin(sql, deps, { edit: can(req.actor, 'settings.manage'), roster: can(req.actor, 'technician.manage') }),
  );
  app.put('/api/admin/technician-ranking', { preHandler: guard('settings.manage') }, async (req) => {
    await saveRuleSetting(
      sql,
      RANKING_SETTING_KEY,
      loadRankingRules,
      async (before, tx) => {
        const parsed = parse(RulesInput, { ...before, ...parse(RulesInput.partial(), req.body) });
        const next: TechnicianRankingRules = { ...parsed, display: { ...parsed.display, star: false } };
        await assertPinned(tx, next.pinnedNewcomers);
        return next;
      },
      ctxOf(req),
    );
    return rankingAdmin(sql, deps, { edit: true, roster: can(req.actor, 'technician.manage') });
  });
  app.get('/api/technician-photos/:id', { preHandler: read }, (req, reply) => sendTechnicianPhoto(deps, req, reply));
  app.put('/api/admin/technicians/:id/photo', { preHandler: guard('technician.manage'), bodyLimit: 1_600_000 }, async (req) =>
    saveTechnicianPhoto(sql, deps.config, parse(idParam, req.params).id, req.body, req.actor, req.ip),
  );
}
