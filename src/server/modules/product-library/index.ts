// 商品库（店主 2026-12-11，docs/PRODUCT_LIBRARY.md；迁移 670 / 671）：全部消费类目统一建档——类目树、SKU 编码、自动归类。
//   · 规则与内置类目在 src/shared/product-library.ts；来源适配 sources.ts、同步建档 sync.ts、人做的操作 ops.ts、读与导出 read.ts、
//     一张 Excel 建商品改商品 import.ts、别的模块按编码找档案 codes.ts。
//   · 不替换原来的档案：开单、结账照旧从消费项目、票种、价目表取价；商品库在上面加一层「每样东西一个编码、一个类目」。
// 权限沿用「管理充值套餐与消费项目」（catalog.manage）。加锁见 sync.ts 与 docs/LOCKING.md「商品库」。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { CATEGORY_NAME_MAX, CATEGORY_NOTE_MAX, FILE_BATCH_MAX, PRODUCT_NOTE_MAX, SKU_PREFIX_RE } from '@shared/product-library';
import { guard } from '../../auth/guard';
import { ctxOf, type Deps } from '../../lib/context';
import { attachment } from '../../lib/csv';
import { idParam, parse } from '../../lib/validate';
import { applyProductImport, previewProductImport } from './import';
import { createCategory, fileProducts, setProductNote, updateCategory } from './ops';
import { exportLibrary, listChanges, loadLibrary } from './read';
import { syncProductLibrary, syncProductLibraryAtStartup } from './sync';

export { syncProductLibrary, syncProductLibraryAtStartup };
// 别的模块按编码找档案、给明细带编码（codes.ts 只依赖共用的类型与数据库，引它不会带进商品库别的文件）
export { lineSkuCodeSql, lineSkuRefSql, skuCodesOf, sourcesBySkuCode, type SkuHit } from './codes';

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const name = z.string('请填类目名称').trim().min(1, '请填类目名称').max(CATEGORY_NAME_MAX, `类目名称最多 ${CATEGORY_NAME_MAX} 个字`);
const note = (max: number) => z.string().trim().max(max, `最多 ${max} 个字`).default('');
const version = z.number('缺少版本号').int().positive();

const CategoryCreate = z
  .object({
    parentId: z.number().int().positive().nullable(),
    prefix: z.string().trim().toUpperCase().regex(SKU_PREFIX_RE, '前缀要两位英文字母').optional(),
    name,
    note: note(CATEGORY_NOTE_MAX),
  })
  .refine((v) => v.parentId !== null || !!v.prefix, { message: '新的一级类目要选两位字母当前缀', path: ['prefix'] });
const CategoryUpdate = z.object({ name, note: note(CATEGORY_NOTE_MAX), sortOrder: z.number().int().min(0).max(9999), active: z.boolean(), version });
const FileInput = z.object({
  // 每样带着页面上看到的版本号：清单在别处变过（别人归了类、同步换了码）的整批拒绝，断网后晚到的那一次也叠不到后来的操作上
  items: z
    .array(z.object({ id: z.number().int().positive(), version }))
    .min(1, '请先选商品')
    .max(FILE_BATCH_MAX, `一次最多归 ${FILE_BATCH_MAX} 样`),
  categoryId: z.number('请选类目').int().positive(),
  allowRecode: z.boolean().default(false),
});
const NoteInput = z.object({ note: note(PRODUCT_NOTE_MAX), version });
const ChangesQuery = z.object({
  before: z.coerce.number().int().positive().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
  skuId: z.coerce.number().int().positive().optional(),
});

export function registerProductLibraryRoutes(app: FastifyInstance, deps: Deps) {
  const manage = guard('catalog.manage');
  app.get('/api/admin/product-library', { preHandler: manage }, async () => loadLibrary(deps.sql));
  // 打开页面、点「同步」时：把各处新建、改名、删掉的商品对进商品库（平时每分钟自动对一次）
  app.post('/api/admin/product-library/sync', { preHandler: manage }, async () => syncProductLibrary(deps.sql));
  app.post('/api/admin/product-library/categories', { preHandler: manage }, async (req, reply) => {
    const created = await createCategory(deps, ctxOf(req), parse(CategoryCreate, req.body));
    return reply.code(201).send(created);
  });
  app.put('/api/admin/product-library/categories/:id', { preHandler: manage }, async (req) => updateCategory(deps, ctxOf(req), parse(idParam, req.params).id, parse(CategoryUpdate, req.body)));
  app.post('/api/admin/product-library/products/file', { preHandler: manage }, async (req) => fileProducts(deps, ctxOf(req), parse(FileInput, req.body)));
  app.put('/api/admin/product-library/products/:id', { preHandler: manage }, async (req) => setProductNote(deps, ctxOf(req), parse(idParam, req.params).id, parse(NoteInput, req.body)));
  app.get('/api/admin/product-library/changes', { preHandler: manage }, async (req) => listChanges(deps.sql, parse(ChangesQuery, req.query)));
  // 一张 Excel 建商品、改商品（店主 2026-12-11）：先预览（只读）再导入；表就是导出的「商品清单」
  const bodyLimit = 13_000_000;
  app.post('/api/admin/product-library/import/preview', { preHandler: manage, bodyLimit }, async (req) => previewProductImport(deps, req.body));
  app.post('/api/admin/product-library/import', { preHandler: manage, bodyLimit }, async (req) => applyProductImport(deps, req.body, ctxOf(req)));
  app.get('/api/admin/product-library/export', { preHandler: manage }, async (_req, reply) => {
    attachment(reply, '商品库.xlsx', XLSX);
    return reply.send(await exportLibrary(deps.sql));
  });
}
