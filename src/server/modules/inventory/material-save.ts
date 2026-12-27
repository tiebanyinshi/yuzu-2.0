// 新增与修改 SKU（店主 2026-12-25，docs/DEPT_ASSETS.md 第 3.1 节）：带操作编号，没收到结果的原样重提不会建出两样、也不会换两次编码。
//   · 新增：选小类，编码由服务端接着这个小类用过的最大流水编；名称相同或很相近的先拦一次（SIMILAR_MATERIAL，带回是哪几样），人看过再确认才建；
//   · 修改：换了小类，编码跟着换成新小类的（店主 2026-12-27）；小类没动、编码还不是这个小类的，可以单独换（recode）。旧编码记进 former_codes，
//     发过的八位编码不能手工改。库存、流水、单据按物料编号（id）走，不动；
//   · 只改归类与管法（财务）、只改条码与库位（库管）另有两个小接口，动不到别的资料。
// 加锁：操作编号 → 小类一行（取号的 FOR NO KEY UPDATE）→ 物料一行，见 docs/LOCKING.md「物品分类与编码」。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { isIssuedCode, MANAGE_MODES, type ManageMode } from '@shared/material-categories';
import { skuProblems } from '@shared/material-rules';
import { similarByName, type SimilarMaterial } from '@shared/material-similar';
import { isUniqueViolation, type Db, type Tx } from '../../db';
import { guard, guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { conflict, notFound, unprocessable } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { withTx } from '../../lib/tx';
import { idParam, parse } from '../../lib/validate';
import { assertCodeNotIssued, codeAfterClassify, inactiveCategory, keepKey, lockCategories, nextMaterialCode, replayOf, type LockedCategory } from './category-write';
import { getMaterial, insertMaterial, materialError, MaterialInput, saveMaterial, updateMaterial, type MaterialClassify, type MaterialInputData } from './master';
import { canSeePrices, priceGuard } from './price-guard';

const Key = z.uuid('缺少有效的操作编号，请刷新页面后重试');
const Classify = {
  /** 小类：不带 = 不改，null = 不归类 */
  categoryId: z.number().int().positive().nullable().optional(),
  /** 单独改的管法：不带 = 不改，null = 照小类 */
  manageMode: z.enum(MANAGE_MODES, '管法只能选：消耗、耐用、商品、布草').nullable().optional(),
  /** 小类没动、编码还不是这个小类的，也换一个（换了小类的不用带，一定换）；新增时编码空着就是自动编 */
  recode: z.boolean().default(false),
};
// confirmSimilar：页面第一次提交带 false（有名称相近的先拦下），人看过再带 true；不带的是别处的旧调用，照旧直接建
const SaveOp = z.object({ clientKey: Key, ...Classify, confirmSimilar: z.boolean().optional(), code: z.string().trim().default('') });
const ClassifyOp = z.object({ clientKey: Key, ...Classify }).refine((v) => v.categoryId !== undefined || v.manageMode !== undefined || v.recode, { message: '没有要改的', path: ['categoryId'] });
const ShelfOp = z.object({ clientKey: Key, barcode: MaterialInput.shape.barcode, location: MaterialInput.shape.location });

const hasClientKey = (body: unknown): boolean => typeof body === 'object' && body !== null && 'clientKey' in body;

type Db1 = Pick<Deps, 'sql'>;

/**
 * 一次 SKU 写入：编号查回排最前。自动编的号刚好被别处（导入、手填）同时用掉时换下一个再来，最多三次；
 * 每次都是新的事务，前一次整笔没写
 */
async function materialOp(deps: Db1, key: string, payload: unknown, actor: Actor, numbering: boolean, run: (tx: Tx) => Promise<number>): Promise<number> {
  const requestHash = hashRequest(payload);
  for (let tries = 1; ; tries += 1) {
    try {
      return await withTx(deps.sql, async (tx) => {
        const seen = await replayOf(tx, key, 'material_save', requestHash, actor);
        if (seen !== null) return seen;
        const id = await run(tx);
        await keepKey(tx, key, 'material_save', requestHash, id, actor);
        return id;
      });
    } catch (error) {
      if (numbering && tries < 3 && isUniqueViolation(error, 'materials_code_key')) continue;
      throw materialError(error);
    }
  }
}

/** 名称相同或很相近的（连停用的一起看：停用的多半该重新启用，不是再建一个） */
export async function similarMaterials(db: Db, name: string): Promise<SimilarMaterial[]> {
  const rows = await db<SimilarMaterial[]>`SELECT id, code, name, specification, active FROM materials WHERE merged_into_id IS NULL ORDER BY active DESC, code`;
  return similarByName(name, rows).map((r) => ({ ...r, id: Number(r.id) }));
}

async function pickCategory(tx: Tx, categoryId: number | null | undefined, numbering: boolean): Promise<LockedCategory | null | undefined> {
  if (categoryId === undefined || categoryId === null) return categoryId;
  return (await lockCategories(tx, [categoryId], numbering)).get(categoryId)!;
}

export async function saveMaterialOp(deps: Db1, id: number | null, raw: unknown, actor: Actor, ip?: string): Promise<number> {
  const { clientKey, ...o } = parse(SaveOp, raw);
  const auto = id === null ? o.code === '' : o.recode;
  if (auto && !o.categoryId) throw unprocessable('CATEGORY_REQUIRED', '请选小类：编码按小类自动编');
  // 自动编号的先用占位过校验，锁住小类以后换成真的
  const m = parse(MaterialInput, { ...(raw as object), code: auto ? '00000000' : o.code });
  // 换没换小类要锁住物料才知道，小类又得先锁：修改时带了小类的都按要取号锁
  const numbering = auto || (id !== null && !!o.categoryId);
  return materialOp(deps, clientKey, { op: 'save', id, m, ...o }, actor, numbering, async (tx) => {
    const category = await pickCategory(tx, o.categoryId, numbering);
    const classify: MaterialClassify = { category, manageMode: o.manageMode };
    if (id === null) {
      if (category && !category.active) throw inactiveCategory(category);
      assertComplete(m, category, auto);
      if (o.confirmSimilar === false) {
        const similar = await similarMaterials(tx, m.name);
        if (similar.length) throw conflict('SIMILAR_MATERIAL', `已经有 ${similar.length} 样名称相同或很相近的，请先看是不是同一样`, { similar });
      }
      const data = { ...m, code: auto ? await nextMaterialCode(tx, category!) : m.code };
      const made = await insertMaterial(tx, data, { classify });
      await writeAudit(tx, {
        staffId: actor.id,
        action: 'inventory_master_saved',
        targetType: 'material',
        targetId: made,
        detail: { ...data, categoryId: o.categoryId, manageMode: o.manageMode },
        ip,
      });
      return made;
    }
    const before = await lockMaterial(tx, id);
    // 页面带来的编码不是现在的：打开以后别人换过小类，先刷新；不然会把别人换好的小类和编码又换掉
    if (o.code && o.code !== before.code) await assertCodeNotIssued(tx, before.code);
    const code = await codeAfterClassify(tx, before, category, o.recode);
    const recoded = code !== before.code;
    const data = { ...m, code: recoded || auto ? code : m.code };
    await updateMaterial(tx, id, data, { keepRefPrice: !canSeePrices(actor), classify, recoded });
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'inventory_master_saved',
      targetType: 'material',
      targetId: id,
      detail: { ...data, categoryId: o.categoryId, manageMode: o.manageMode, before },
      ip,
    });
    return id;
  });
}

/**
 * 新建要填齐（店主 2026-12-26，门店《SKU 录入》表的必填选填）。放在操作编号查回之后：升级前已经建好、没收到结果的照旧查得回来。
 * 编码自己填的也要是「小类四位 + 流水四位」，不然以后按小类编号对不上
 */
function assertComplete(m: z.output<typeof MaterialInput>, category: LockedCategory | null | undefined, numbering: boolean) {
  const problems = skuProblems({ ...m, issueUnit: m.issueUnit ?? '', issueFactorMilli: m.issueFactorMilli ?? null });
  if (!category) problems.unshift('没选小类');
  else if (!numbering && !(isIssuedCode(m.code, new Set([category.code])) && !m.code.endsWith('0000'))) {
    problems.push(`编码 ${m.code} 不对：前四位是小类 ${category.code}、后四位是 0001–9999 的流水号；空着就自动编`);
  }
  if (problems.length) throw unprocessable('SKU_INCOMPLETE', problems.join('；'));
}

interface Before {
  code: string;
  formerCodes: string[];
  category: string;
  categoryId: number | null;
  manageMode: ManageMode | null;
  barcode: string | null;
  location: string;
}
async function lockMaterial(tx: Tx, id: number): Promise<Before> {
  const [row] = await tx<Before[]>`SELECT code, former_codes, category, category_id, manage_mode, barcode, location FROM materials WHERE id = ${id} FOR UPDATE`;
  if (!row) throw notFound('物料不存在');
  return row;
}

/** 只改归类、管法、编码（换了小类编码跟着换）：财务管分类的也能改，动不到别的资料 */
export async function classifyMaterial(deps: Db1, id: number, raw: unknown, actor: Actor, ip?: string): Promise<number> {
  const { clientKey, ...o } = parse(ClassifyOp, raw);
  if (o.recode && !o.categoryId) throw unprocessable('CATEGORY_REQUIRED', '请选小类：编码按小类自动编');
  const numbering = !!o.categoryId;
  return materialOp(deps, clientKey, { op: 'classify', id, ...o }, actor, numbering, async (tx) => {
    const category = await pickCategory(tx, o.categoryId, numbering);
    const before = await lockMaterial(tx, id);
    if (category && !category.active && Number(before.categoryId) !== category.id) throw inactiveCategory(category);
    const code = await codeAfterClassify(tx, before, category, o.recode);
    await tx`
      UPDATE materials SET code = ${code}, former_codes = CASE WHEN code = ${code} THEN former_codes ELSE array_append(array_remove(former_codes, ${code}), code) END,
             category_id = ${category === undefined ? tx`category_id` : (category?.id ?? null)}, category = ${category ? category.text : before.category},
             manage_mode = ${o.manageMode === undefined ? tx`manage_mode` : o.manageMode}, updated_at = now()
      WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'inventory_master_saved',
      targetType: 'material',
      targetId: id,
      detail: { source: 'classify', before: { code: before.code, category: before.category, categoryId: before.categoryId, manageMode: before.manageMode }, after: { code, ...o } },
      ip,
    });
    return id;
  });
}

/** 库管只补条码和库位（DA3）：不带的那一项不动 */
export async function saveMaterialShelf(deps: Db1, id: number, raw: unknown, actor: Actor, ip?: string): Promise<number> {
  const { clientKey, ...o } = parse(ShelfOp, raw);
  return materialOp(deps, clientKey, { op: 'shelf', id, ...o }, actor, false, async (tx) => {
    const before = await lockMaterial(tx, id);
    await tx`
      UPDATE materials SET barcode = ${o.barcode === undefined ? tx`barcode` : o.barcode}, location = coalesce(${o.location ?? null}, location), updated_at = now() WHERE id = ${id}`;
    await writeAudit(tx, {
      staffId: actor.id,
      action: 'inventory_master_saved',
      targetType: 'material',
      targetId: id,
      detail: { source: 'shelf', before: { barcode: before.barcode, location: before.location }, after: o },
      ip,
    });
    return id;
  });
}

export function registerMaterialSaveRoutes(app: FastifyInstance, deps: Deps) {
  const { sql, config } = deps;
  // 审计记校验过的内容（8.1.52 后端评估：不把原样的请求体写进审计，多带的字段丢掉）
  app.post('/api/inventory/materials', { preHandler: guard('inventory.master'), preSerialization: priceGuard }, async (req, reply) => {
    // 带操作编号的（现在的页面）：小类里自动编号、名称相近先提醒、重提不会建两样（material-save.ts）；不带的照旧（旧页面，编码自己填）
    if (hasClientKey(req.body)) {
      const made = await saveMaterialOp(deps, null, req.body, req.actor, req.ip);
      reply.code(201);
      return getMaterial(sql, made, config.timezone);
    }
    const id = await saveMaterial(sql, null, req.body as MaterialInputData);
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'material', targetId: id, detail: parse(MaterialInput, req.body), ip: req.ip });
    reply.code(201);
    return getMaterial(sql, id, config.timezone);
  });
  app.put('/api/inventory/materials/:id', { preHandler: guard('inventory.master'), preSerialization: priceGuard }, async (req) => {
    const { id } = parse(idParam, req.params);
    if (hasClientKey(req.body)) {
      await saveMaterialOp(deps, id, req.body, req.actor, req.ip);
      return getMaterial(sql, id, config.timezone);
    }
    await saveMaterial(sql, id, req.body as MaterialInputData, { keepRefPrice: !canSeePrices(req.actor) });
    await writeAudit(sql, { staffId: req.actor.id, action: 'inventory_master_saved', targetType: 'material', targetId: id, detail: parse(MaterialInput, req.body), ip: req.ip });
    return getMaterial(sql, id, config.timezone);
  });
  // 单个 SKU 只改归类与管法（财务管分类的也能改）；库管只补条码和库位（DA3）
  app.put('/api/inventory/materials/:id/classify', { preHandler: guardAny('inventory.master', 'inventory.category'), preSerialization: priceGuard }, async (req) => {
    const { id } = parse(idParam, req.params);
    await classifyMaterial(deps, id, req.body, req.actor, req.ip);
    return getMaterial(sql, id, config.timezone);
  });
  app.put('/api/inventory/materials/:id/shelf', { preHandler: guardAny('inventory.master', 'inventory.operate'), preSerialization: priceGuard }, async (req) => {
    const { id } = parse(idParam, req.params);
    await saveMaterialShelf(deps, id, req.body, req.actor, req.ip);
    return getMaterial(sql, id, config.timezone);
  });
}
