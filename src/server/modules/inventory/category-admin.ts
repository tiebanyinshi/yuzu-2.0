// 「信息管理 → 分类与编码」（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：小类的增改停用、导入分类表、把还没归类的 SKU 整批归到小类。
// 归类记下「属于哪个小类」、把文字分类写成「大类/小类」，编码跟着换成这个小类的（店主 2026-12-26、12-27）；库存、流水、单据都按物料编号走，一条不动。
// 谁、什么时候、把哪几样归到哪个小类记在审计里（material_category_saved），连原来的文字分类、物料编号与换掉的编码一起，要改回来查得到。
// 加锁见 category-write.ts 开头与 docs/LOCKING.md「物品分类与编码」。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  ASSIGN_MAX_ITEMS,
  CATEGORY_CODE_RE,
  CATEGORY_IMPORT_TEMPLATE_FILE,
  MANAGE_MODES,
  majorCodeOf,
  ownCodeIn,
  type CategoryImportPreview,
  type MaterialCategoryList,
  type MaterialCategoryOpResult,
  type MaterialCategoryRow,
  type UnclassifiedItem,
} from '@shared/material-categories';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { attachment } from '../../lib/csv';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { listMaterialCategories } from './categories';
import { guessCategoryCode } from '@shared/category-guess';
import { readCategoryFile, prepareImport } from '../../spreadsheets/run';
import { categoryWorkbook, planCategoryImport } from './category-import';
import { categoryTextProblem, inactiveCategory, keepKey, lockCategories, nextMaterialCodes, replayOf, syncCategoryText } from './category-write';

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
    groups: z
      .array(z.object({ categoryId: Id, materialIds: z.array(Id).min(1) }))
      .min(1, '请选要归类的 SKU 和小类')
      .max(500, '一次最多归 500 组'),
    /** 已经归过的也换（SKU 列表里勾了几样改小类）；不带的只归还没归类的 */
    reassign: z.boolean().default(false),
  })
  .refine((v) => v.groups.reduce((n, g) => n + g.materialIds.length, 0) <= ASSIGN_MAX_ITEMS, { message: `一次最多归 ${ASSIGN_MAX_ITEMS} 样，请分几次`, path: ['groups'] })
  .refine((v) => new Set(v.groups.flatMap((g) => g.materialIds)).size === v.groups.reduce((n, g) => n + g.materialIds.length, 0), {
    message: '同一样 SKU 选了两次，请刷新后重选',
    path: ['groups'],
  });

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

/**
 * 还没归类的 SKU，每样带一个建议的小类：原来的文字分类就是「大类/小类」的照它，别的按名称猜（category-guess.ts）。
 * 只是建议，页面上人核对过才写；停用了的小类不建议。停用的 SKU 不列（docs/CONVENTIONS.md「列表只列在用的」），重新启用以后再归
 */
export async function unclassifiedItems(db: Db): Promise<UnclassifiedItem[]> {
  const list = await listMaterialCategories(db);
  const byCode = new Map(list.map((c) => [c.code, c.id]));
  const byText = new Map(list.map((c) => [`${c.majorName}/${c.name}`, c.id]));
  const rows = await db<Omit<UnclassifiedItem, 'suggestedId'>[]>`
    SELECT id, code, name, specification, category FROM materials WHERE category_id IS NULL AND active ORDER BY code, id`;
  return rows.map((r) => ({ ...r, id: Number(r.id), suggestedId: byText.get(r.category) ?? byCode.get(guessCategoryCode(r.name, r.category) ?? '') ?? null }));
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
  run: (tx: Tx) => Promise<{ categories: number; materials: number; recoded?: number; targetId?: number; detail: Record<string, unknown> }>,
): Promise<MaterialCategoryOpResult> {
  const requestHash = hashRequest(payload);
  const once = () =>
    withTx(deps.sql, async (tx) => {
      const seen = await replayOf(tx, key, 'material_category', requestHash, actor);
      if (seen !== null) {
        const [a] = await tx<{ detail: { categories?: number; materials?: number; recoded?: number } }[]>`SELECT detail FROM audit_logs WHERE id = ${seen}`;
        return { opId: seen, categories: a?.detail.categories ?? 0, materials: a?.detail.materials ?? 0, recoded: a?.detail.recoded ?? 0 };
      }
      const r = await run(tx);
      const counts = { categories: r.categories, materials: r.materials, recoded: r.recoded ?? 0 };
      const opId = await writeAudit(tx, {
        staffId: actor.id,
        action: 'material_category_saved',
        targetType: 'material_category',
        targetId: r.targetId,
        detail: { ...r.detail, ...counts },
        ip,
      });
      await keepKey(tx, key, 'material_category', requestHash, opId, actor);
      return { opId, ...counts };
    });
  for (let tries = 1; ; tries += 1) {
    try {
      return await once();
    } catch (error) {
      // 自动编的号刚好被别处（导入、手填）同时用掉：整笔没写，换下一批号再来，最多三次
      if (!isUniqueViolation(error, 'materials_code_key')) throw error;
      if (tries >= 3) throw conflict('CODE_TAKEN', '编新编码时有人同时在建 SKU，这次没有写入，请再点一次');
    }
  }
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
  return { fileName: f.fileName, ...(await planCategoryImport(deps.sql, await readCategoryFile(f))).preview };
}

async function importCategories(deps: Deps, raw: unknown, ctx: Ctx) {
  const { clientKey, ...f } = parse(ImportInput, raw);
  const prepared = await prepareImport(readCategoryFile(f));
  return categoryOp(deps, clientKey, { op: 'import', ...f }, ctx, async (tx) => {
    await lockTable(tx);
    await tx`SELECT id FROM material_categories ORDER BY id FOR NO KEY UPDATE`;
    const { preview, writes } = await planCategoryImport(tx, prepared());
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

/**
 * 归类（店主 2026-12-26「旧编码也换」、2026-12-27「修改分类就生成新的SKU编码」）：记下属于哪个小类，编码不是这个小类的一起换，
 * 旧编码留在 former_codes 里搜得到。库存、流水、单据按物料编号（id）走，不动
 */
async function assignCategories(deps: Deps, raw: unknown, ctx: Ctx) {
  const { clientKey, groups, reassign } = parse(AssignInput, raw);
  return categoryOp(deps, clientKey, { op: 'assign', groups, reassign }, ctx, async (tx) => {
    const cats = await lockCategories(
      tx,
      groups.map((g) => g.categoryId),
      true,
    );
    for (const c of cats.values()) if (!c.active) throw inactiveCategory(c);
    const target = new Map(groups.flatMap((g) => g.materialIds.map((id) => [id, g.categoryId] as const)));
    // 按 id 升序锁物料（与库存收发同一个顺序），锁到以后再看归没归过：这期间被别人归过的不再动
    const locked = await tx<{ id: number; code: string; formerCodes: string[]; category: string; categoryId: number | null }[]>`
      SELECT id, code, former_codes, category, category_id FROM materials WHERE id = ANY(${[...target.keys()]}::bigint[]) ORDER BY id FOR NO KEY UPDATE`;
    // own：不用发新号的编码（现在的就是这个小类的，或以前在这个小类用过的）
    const rows = locked.map((r) => {
      const to = target.get(Number(r.id))!;
      return { ...r, id: Number(r.id), to, own: ownCodeIn(r, cats.get(to)!.code) };
    });
    const todo = rows.filter((r) => r.categoryId === null || (reassign && (Number(r.categoryId) !== r.to || r.own !== r.code)));
    if (!todo.length) throw unprocessable('ASSIGN_NOTHING', '没有要归的：选的这些已经归过类了，请刷新后再看');
    const next = new Map<number, string>(todo.flatMap((r) => (r.own !== null && r.own !== r.code ? [[r.id, r.own] as const] : [])));
    for (const c of cats.values()) {
      // 照旧编码的先后编新号：原来挨着的还挨着
      const wait = todo.filter((r) => r.to === c.id && r.own === null).sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.id - b.id));
      if (!wait.length) continue;
      const fresh = await nextMaterialCodes(tx, c, wait.length);
      wait.forEach((r, i) => next.set(r.id, fresh[i]!));
    }
    await tx`
      UPDATE materials m SET category_id = c.id, category = c.major_name || '/' || c.name, code = x.code,
             former_codes = CASE WHEN m.code = x.code THEN m.former_codes ELSE array_append(array_remove(m.former_codes, x.code), m.code) END, updated_at = now()
      FROM unnest(${todo.map((t) => t.id)}::bigint[], ${todo.map((t) => t.to)}::bigint[], ${todo.map((t) => next.get(t.id) ?? t.code)}::text[]) AS x (id, category_id, code)
      JOIN material_categories c ON c.id = x.category_id WHERE m.id = x.id`;
    // 审计按「原来的分类 → 小类」分组记，带物料编号和换过的编码：要改回来查得到
    const log = new Map<string, { from: string; to: string; materialIds: number[]; codes: [string, string][] }>();
    for (const t of todo) {
      const c = cats.get(t.to)!;
      const k = `${t.category}\n${t.to}`;
      const e = log.get(k) ?? { from: t.category, to: `${c.code} ${c.text}`, materialIds: [], codes: [] };
      e.materialIds.push(t.id);
      if (next.has(t.id)) e.codes.push([t.code, next.get(t.id)!]);
      log.set(k, e);
    }
    return { categories: 0, materials: todo.length, recoded: next.size, detail: { op: 'assign', groups: [...log.values()] } };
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
    const buffer = await categoryWorkbook(await listMaterialCategories(deps.sql, { withInactive: true }));
    attachment(reply, CATEGORY_IMPORT_TEMPLATE_FILE, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    return reply.send(buffer);
  });
  app.post(`${P}/import/preview`, { preHandler: manage, bodyLimit }, async (req) => previewCategoryImport(deps, req.body));
  app.post(`${P}/import`, { preHandler: manage, bodyLimit }, async (req) => importCategories(deps, req.body, ctxOf(req)));
  app.get(`${P}/unclassified`, { preHandler: assign }, async () => unclassifiedItems(deps.sql));
  app.post(`${P}/assign`, { preHandler: assign, bodyLimit }, async (req) => assignCategories(deps, req.body, ctxOf(req)));
}
