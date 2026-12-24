// 「信息管理 → 分类与编码」（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：小类的增改停用、导入分类表、把还没归类的 SKU 整批归到小类。
// 归类只记「属于哪个小类」并把文字分类写成「大类/小类」，编码不变；库存、流水、单据都按物料编号走，一条不动。
// 谁、什么时候、把哪一组归到哪个小类记在审计里（material_category_saved），连原来的文字分类与物料编号一起，要改回来查得到。
// 加锁见 category-write.ts 开头与 docs/LOCKING.md「物品分类与编码」。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  CATEGORY_CODE_RE,
  CATEGORY_IMPORT_TEMPLATE_FILE,
  MANAGE_MODES,
  majorCodeOf,
  type CategoryImportPreview,
  type MaterialCategoryList,
  type MaterialCategoryOpResult,
  type MaterialCategoryRow,
  type UnclassifiedGroup,
  type UnclassifiedItem,
} from '@shared/material-categories';
import type { Db, Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { attachment } from '../../lib/csv';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { listMaterialCategories } from './categories';
import { categoryWorkbook, planCategoryImport } from './category-import';
import { categoryTextProblem, inactiveCategory, keepKey, lockCategories, replayOf, syncCategoryText } from './category-write';

const Key = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const name = (label: string) =>
  z
    .string(`请填写${label}`)
    .trim()
    .min(1, `请填写${label}`)
    .max(20, `${label}最多 20 个字`)
    .refine((v) => !v.includes('/'), `${label}里不能有「/」`);
const CategoryFields = z.object({
  code: z.string('请填写小类编码').trim().regex(CATEGORY_CODE_RE, '小类编码是 4 位数字，前两位是大类'),
  majorName: name('大类名称'),
  name: name('小类名称'),
  definition: z.string().trim().max(300, '具体释义最多 300 个字').default(''),
  contents: z.string().trim().max(500, '包含内容最多 500 个字').default(''),
  manageMode: z.enum(MANAGE_MODES, '请选择管法'),
});
const CreateInput = CategoryFields.extend({ clientKey: Key });
const UpdateInput = CategoryFields.extend({ clientKey: Key, version: z.number('请刷新后再改').int().min(1), active: z.boolean() });

const FileFields = {
  fileName: z.string().trim().min(1, '缺少文件名').max(200, '文件名太长'),
  csv: z.string().max(1_000_000, '文件太大').optional(),
  xlsxBase64: z.string().max(2_800_000, '文件太大').optional(),
};
const oneFile = (f: { csv?: string; xlsxBase64?: string }) => !!f.csv !== !!f.xlsxBase64;
const PreviewInput = z.object(FileFields).refine(oneFile, { message: '请选择一个 Excel 或 CSV 文件', path: ['csv'] });
const ImportInput = z
  .object({ ...FileFields, clientKey: Key, digest: z.string('请先预览').regex(/^[0-9a-f]{64}$/, '请先预览'), skipInvalid: z.boolean().default(false) })
  .refine(oneFile, { message: '请选择一个 Excel 或 CSV 文件', path: ['csv'] });

const Id = z.number().int().positive();
const AssignInput = z
  .object({
    clientKey: Key,
    /** 整组归：原来的文字分类 → 小类；exceptIds 是这一组里先不归的 */
    groups: z
      .array(z.object({ text: z.string().max(16), categoryId: Id, exceptIds: z.array(Id).max(5000).default([]) }))
      .max(500, '一次最多归 500 组')
      .default([]),
    /** 勾了几样一起归（已经归过的也能换）：编码照旧不变 */
    picked: z
      .object({ materialIds: z.array(Id).min(1).max(5000, '一次最多 5000 样'), categoryId: Id })
      .nullable()
      .default(null),
  })
  .refine((v) => v.groups.length > 0 !== !!v.picked, { message: '请选要归类的 SKU 和小类', path: ['groups'] })
  .refine((v) => new Set(v.groups.map((g) => g.text)).size === v.groups.length, { message: '同一组选了两次，请刷新后重选', path: ['groups'] });

/** 分类表的增改与导入一次只有一个：大类名字要几行一起改，新建要看编码有没有 */
const lockTable = (tx: Tx) => tx`SELECT pg_advisory_xact_lock(hashtextextended('material_categories', 0))`;

export async function categoryList(db: Db): Promise<MaterialCategoryList> {
  const list = await listMaterialCategories(db, { withInactive: true });
  const counts = await db<{ categoryId: number | null; active: number; total: number }[]>`
    SELECT category_id, count(*) FILTER (WHERE active)::int AS active, count(*)::int AS total FROM materials GROUP BY category_id`;
  const by = new Map(counts.map((c) => [c.categoryId === null ? 0 : Number(c.categoryId), c]));
  const rows: MaterialCategoryRow[] = list.map((c) => ({ ...c, skuCount: by.get(c.id)?.active ?? 0, skuTotal: by.get(c.id)?.total ?? 0 }));
  return { rows, unclassified: { active: by.get(0)?.active ?? 0, total: by.get(0)?.total ?? 0 } };
}

async function unclassifiedGroups(db: Db): Promise<UnclassifiedGroup[]> {
  const rows = await db<{ text: string; active: number; total: number; samples: string[] }[]>`
    SELECT category AS text, count(*) FILTER (WHERE active)::int AS active, count(*)::int AS total, (array_agg(name ORDER BY active DESC, code))[1:4] AS samples
    FROM materials WHERE category_id IS NULL GROUP BY category ORDER BY count(*) DESC, category`;
  const list = await listMaterialCategories(db);
  // 只认名字一模一样、而且只有一个的：「大类/小类」整段一样，或最后一级就是小类名（可以差一个「类」字）
  const plain = (s: string) => s.replace(/类$/, '');
  const suggest = (text: string): number | null => {
    if (!text) return null;
    const full = list.filter((c) => `${c.majorName}/${c.name}` === text);
    if (full.length === 1) return full[0]!.id;
    const last = plain(text.split('/').at(-1)!.trim());
    const hits = list.filter((c) => plain(c.name) === last);
    return last && hits.length === 1 ? hits[0]!.id : null;
  };
  return rows.map((r) => ({ ...r, suggestedId: suggest(r.text) }));
}

/** 编码能不能改、大类叫什么：新建与修改共用。同一个大类编码只有一个名字，新建时要和已有的一样 */
async function assertCode(tx: Tx, code: string, selfId: number | null) {
  const [dup] = await tx<{ name: string }[]>`SELECT name FROM material_categories WHERE code = ${code} AND id IS DISTINCT FROM ${selfId}`;
  if (dup) throw conflict('CATEGORY_CODE_EXISTS', `小类编码 ${code} 已经是「${dup.name}」了`);
}
async function majorNameOf(tx: Tx, major: string, exceptId: number | null): Promise<string | null> {
  const [m] = await tx<{ majorName: string }[]>`SELECT major_name FROM material_categories WHERE left(code, 2) = ${major} AND id IS DISTINCT FROM ${exceptId} ORDER BY code LIMIT 1`;
  return m?.majorName ?? null;
}
const assertText = (majorName: string, n: string) => {
  const bad = categoryTextProblem(majorName, n);
  if (bad) throw unprocessable('CATEGORY_NAME_TOO_LONG', bad);
};

interface Ctx {
  actor: Actor;
  ip?: string;
}

/** 一次分类操作：编号查回排最前；写完记一条审计，编号指向它 */
async function categoryOp(
  deps: Deps,
  key: string,
  payload: unknown,
  { actor, ip }: Ctx,
  run: (tx: Tx) => Promise<{ categories: number; materials: number; targetId?: number; detail: Record<string, unknown> }>,
): Promise<MaterialCategoryOpResult> {
  const requestHash = hashRequest(payload);
  return withTx(deps.sql, async (tx) => {
    const seen = await replayOf(tx, key, 'material_category', requestHash, actor);
    if (seen !== null) {
      const [a] = await tx<{ detail: { categories?: number; materials?: number } }[]>`SELECT detail FROM audit_logs WHERE id = ${seen}`;
      return { opId: seen, categories: a?.detail.categories ?? 0, materials: a?.detail.materials ?? 0 };
    }
    const r = await run(tx);
    const opId = await writeAudit(tx, {
      staffId: actor.id,
      action: 'material_category_saved',
      targetType: 'material_category',
      targetId: r.targetId,
      detail: { ...r.detail, categories: r.categories, materials: r.materials },
      ip,
    });
    await keepKey(tx, key, 'material_category', requestHash, opId, actor);
    return { opId, categories: r.categories, materials: r.materials };
  });
}

async function createCategory(deps: Deps, raw: unknown, ctx: Ctx) {
  const { clientKey, ...c } = parse(CreateInput, raw);
  return categoryOp(deps, clientKey, { op: 'create', ...c }, ctx, async (tx) => {
    await lockTable(tx);
    await assertCode(tx, c.code, null);
    const major = await majorNameOf(tx, majorCodeOf(c.code), null);
    if (major && major !== c.majorName) throw unprocessable('CATEGORY_MAJOR_NAME', `大类 ${majorCodeOf(c.code)} 叫「${major}」：要改大类的名字，请打开它下面任意一个小类改`);
    assertText(c.majorName, c.name);
    const [row] = await tx<{ id: number }[]>`
      INSERT INTO material_categories (code, major_name, name, definition, contents, manage_mode, updated_by)
      VALUES (${c.code}, ${c.majorName}, ${c.name}, ${c.definition}, ${c.contents}, ${c.manageMode}, ${ctx.actor.id}) RETURNING id`;
    return { categories: 1, materials: 0, targetId: Number(row!.id), detail: { op: 'create', after: c } };
  });
}

async function updateCategory(deps: Deps, id: number, raw: unknown, ctx: Ctx) {
  const { clientKey, version, ...c } = parse(UpdateInput, raw);
  return categoryOp(deps, clientKey, { op: 'update', id, version, ...c }, ctx, async (tx) => {
    await lockTable(tx);
    const [target] = await tx<{ code: string }[]>`SELECT code FROM material_categories WHERE id = ${id}`;
    if (!target) throw notFound('小类不存在');
    // 大类改名要几行一起改：同一个大类的（改了编码的，新旧两个大类的）按 id 升序一起锁
    const majors = [...new Set([majorCodeOf(target.code), majorCodeOf(c.code)])];
    const locked = await tx<{ id: number; code: string; majorName: string; name: string; definition: string; contents: string; manageMode: string; active: boolean; version: number }[]>`
      SELECT id, code, major_name, name, definition, contents, manage_mode, active, version FROM material_categories WHERE left(code, 2) IN ${tx(majors)} ORDER BY id FOR NO KEY UPDATE`;
    const before = locked.find((r) => Number(r.id) === id)!;
    if (before.version !== version) throw conflict('CATEGORY_CHANGED', `「${before.name}」刚被别人改过，请刷新后再改`);
    assertText(c.majorName, c.name);
    if (before.code !== c.code) {
      await assertCode(tx, c.code, id);
      const [used] = await tx<{ n: number }[]>`SELECT count(*)::int AS n FROM materials WHERE category_id = ${id}`;
      if (used!.n > 0) throw unprocessable('CATEGORY_CODE_USED', `已经有 ${used!.n} 样 SKU 归在这个小类，编码不能再改；要换编码请另建一个小类，把 SKU 改过去`);
      const major = majorCodeOf(before.code) === majorCodeOf(c.code) ? null : await majorNameOf(tx, majorCodeOf(c.code), id);
      if (major && major !== c.majorName) throw unprocessable('CATEGORY_MAJOR_NAME', `大类 ${majorCodeOf(c.code)} 叫「${major}」，大类名称请照着写`);
    }
    await tx`
      UPDATE material_categories SET code = ${c.code}, major_name = ${c.majorName}, name = ${c.name}, definition = ${c.definition}, contents = ${c.contents},
             manage_mode = ${c.manageMode}, active = ${c.active}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
      WHERE id = ${id}`;
    const siblings = locked.filter((r) => Number(r.id) !== id && majorCodeOf(r.code) === majorCodeOf(c.code) && r.majorName !== c.majorName);
    for (const s of siblings) assertText(c.majorName, s.name);
    if (siblings.length) {
      await tx`
        UPDATE material_categories SET major_name = ${c.majorName}, version = version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
        WHERE id IN ${tx(siblings.map((s) => Number(s.id)))}`;
    }
    const materials = await syncCategoryText(tx, [id, ...siblings.map((s) => Number(s.id))]);
    const { id: _id, version: _version, ...was } = before;
    return { categories: 1 + siblings.length, materials, targetId: id, detail: { op: 'update', before: was, after: c } };
  });
}

export async function previewCategoryImport(deps: Deps, raw: unknown): Promise<CategoryImportPreview> {
  const f = parse(PreviewInput, raw);
  return { fileName: f.fileName, ...(await planCategoryImport(deps.sql, f)).preview };
}

async function importCategories(deps: Deps, raw: unknown, ctx: Ctx) {
  const { clientKey, ...f } = parse(ImportInput, raw);
  return categoryOp(deps, clientKey, { op: 'import', ...f }, ctx, async (tx) => {
    await lockTable(tx);
    await tx`SELECT id FROM material_categories ORDER BY id FOR NO KEY UPDATE`;
    const { preview, writes } = await planCategoryImport(tx, f);
    if (preview.digest !== f.digest) throw conflict('IMPORT_CHANGED', '预览以后分类表又改过了，请重新预览、核对以后再写入');
    if (preview.issues.length && !f.skipInvalid) throw unprocessable('IMPORT_INVALID', `有 ${preview.issues.length} 行有问题：改好再导，或勾选「有问题的先跳过」`);
    if (!writes.length) throw unprocessable('IMPORT_NOTHING', '没有要改的：表里的小类都已经有了、一样');
    const data = writes.map((w) => ({ id: w.id, code: w.code, major_name: w.majorName, name: w.name, definition: w.definition, contents: w.contents, manage_mode: w.manageMode }));
    await tx`
      INSERT INTO material_categories (code, major_name, name, definition, contents, manage_mode, updated_by)
      SELECT x.code, x.major_name, x.name, x.definition, x.contents, x.manage_mode, ${ctx.actor.id}
      FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(id bigint, code text, major_name text, name text, definition text, contents text, manage_mode text)
      WHERE x.id IS NULL ORDER BY x.code`;
    await tx`
      UPDATE material_categories c SET major_name = x.major_name, name = x.name, definition = x.definition, contents = x.contents, manage_mode = x.manage_mode,
             version = c.version + 1, updated_by = ${ctx.actor.id}, updated_at = now()
      FROM jsonb_to_recordset(${tx.json(data as never)}) AS x(id bigint, code text, major_name text, name text, definition text, contents text, manage_mode text)
      WHERE c.id = x.id`;
    const materials = await syncCategoryText(
      tx,
      writes.flatMap((w) => (w.id === null ? [] : [w.id])),
    );
    return {
      categories: writes.length,
      materials,
      detail: {
        op: 'import',
        fileName: f.fileName,
        created: preview.createCount,
        updated: preview.updateCount,
        skipped: preview.issues.length,
        rows: preview.rows.filter((r) => r.action !== 'unchanged'),
      },
    };
  });
}

async function assignCategories(deps: Deps, raw: unknown, ctx: Ctx) {
  const { clientKey, groups, picked } = parse(AssignInput, raw);
  return categoryOp(deps, clientKey, { op: 'assign', groups, picked }, ctx, async (tx) => {
    const cats = await lockCategories(tx, picked ? [picked.categoryId] : groups.map((g) => g.categoryId));
    for (const c of cats.values()) if (!c.active) throw inactiveCategory(c);
    // 按 id 升序锁物料（与库存收发同一个顺序）；锁到以后 WHERE 会重新判断，这期间被别人归过的不再动
    const except = new Set(groups.flatMap((g) => g.exceptIds));
    const rows = picked
      ? await tx<{ id: number; category: string; categoryId: number | null }[]>`
          SELECT id, category, category_id FROM materials WHERE id = ANY(${picked.materialIds}::bigint[]) AND category_id IS DISTINCT FROM ${picked.categoryId} ORDER BY id FOR NO KEY UPDATE`
      : await tx<{ id: number; category: string; categoryId: number | null }[]>`
          SELECT id, category, category_id FROM materials WHERE category_id IS NULL AND category = ANY(${groups.map((g) => g.text)}::text[]) ORDER BY id FOR NO KEY UPDATE`;
    const byText = new Map(groups.map((g) => [g.text, g.categoryId]));
    const todo = rows.filter((r) => !except.has(Number(r.id))).map((r) => ({ id: Number(r.id), from: r.category, to: picked ? picked.categoryId : byText.get(r.category)! }));
    if (!todo.length) throw unprocessable('ASSIGN_NOTHING', '没有要归的：选的这些已经归过类了，请刷新后再看');
    await tx`
      UPDATE materials m SET category_id = c.id, category = c.major_name || '/' || c.name, updated_at = now()
      FROM unnest(${todo.map((t) => t.id)}::bigint[], ${todo.map((t) => t.to)}::bigint[]) AS x (id, category_id)
      JOIN material_categories c ON c.id = x.category_id WHERE m.id = x.id`;
    // 审计按「原来的分类 → 小类」分组记，带物料编号：要改回来查得到
    const log = new Map<string, { from: string; to: string; materialIds: number[] }>();
    for (const t of todo) {
      const c = cats.get(t.to)!;
      const k = `${t.from}\n${t.to}`;
      const e = log.get(k) ?? { from: t.from, to: `${c.code} ${c.text}`, materialIds: [] };
      e.materialIds.push(t.id);
      log.set(k, e);
    }
    return { categories: 0, materials: todo.length, detail: { op: 'assign', groups: [...log.values()] } };
  });
}

export function registerMaterialCategoryRoutes(app: FastifyInstance, deps: Deps) {
  const P = '/api/inventory/material-categories';
  const manage = guard('inventory.category');
  // 归类：财务管分类、采购管 SKU，两边都能归
  const assign = guardAny('inventory.category', 'inventory.master');
  const bodyLimit = 4 * 1024 * 1024;
  const ctxOf = (req: { actor: Actor; ip: string }): Ctx => ({ actor: req.actor, ip: req.ip });
  // 分类表部门也要用（按大类筛、看释义），只有编码、名称与件数，没有价格
  app.get(P, { preHandler: guardAny('inventory.read', 'inventory.category', 'inventory.master', 'deptStock.operate', 'deptStock.audit', 'request.create') }, async () => categoryList(deps.sql));
  app.post(P, { preHandler: manage }, async (req) => createCategory(deps, req.body, ctxOf(req)));
  app.put(`${P}/:id`, { preHandler: manage }, async (req) => updateCategory(deps, parse(idParam, req.params).id, req.body, ctxOf(req)));
  app.get(`${P}/workbook`, { preHandler: manage }, async (_req, reply) => {
    attachment(reply, CATEGORY_IMPORT_TEMPLATE_FILE, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(categoryWorkbook(await listMaterialCategories(deps.sql, { withInactive: true })));
  });
  app.post(`${P}/import/preview`, { preHandler: manage, bodyLimit }, async (req) => previewCategoryImport(deps, req.body));
  app.post(`${P}/import`, { preHandler: manage, bodyLimit }, async (req) => importCategories(deps, req.body, ctxOf(req)));
  app.get(`${P}/unclassified`, { preHandler: assign }, async () => unclassifiedGroups(deps.sql));
  app.get(`${P}/unclassified/items`, { preHandler: assign }, async (req): Promise<UnclassifiedItem[]> => {
    const { text } = parse(z.object({ text: z.string().max(16).default('') }), req.query);
    const rows = await deps.sql<UnclassifiedItem[]>`
      SELECT id, code, name, specification, active FROM materials WHERE category_id IS NULL AND category = ${text} ORDER BY active DESC, code`;
    return rows.map((r) => ({ ...r, id: Number(r.id) }));
  });
  app.post(`${P}/assign`, { preHandler: assign }, async (req) => assignCategories(deps, req.body, ctxOf(req)));
}
