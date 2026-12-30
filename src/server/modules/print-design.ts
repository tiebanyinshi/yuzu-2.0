import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { layoutIssue, originalLayout, printFaces, printKeys, printNames, type PrintLayout, type PrintRevision, type PrintType } from '@shared/print-design';
import type { Db } from '../db';
import { guard, guardAny } from '../auth/guard';
import { ctxOf, type Deps } from '../lib/context';
import { currentStoreId } from '../lib/store-context';
import { publicationFields, applyPublication } from './print-operation';
import { badRequest } from '../lib/errors';
import { saveRuleSetting } from '../lib/rule-settings';
import { parse } from '../lib/validate';
import { settingRow } from '../lib/store-settings';

const layoutKey = (type: PrintType) => 'print_design:' + currentStoreId() + ':' + type;
const coordinate = z.number().min(-1e6).max(1e6);
const extent = z.number().min(0.0001).max(1e6);
const vector = z.object({
  box: z.tuple([coordinate, coordinate, extent, extent]),
  paths: z
    .array(
      z.object({
        d: z
          .string()
          .min(1)
          .max(32000)
          .regex(/^[MmLlHhVvCcSsQqTtAaZz0-9eE+.,\s-]+$/),
        white: z.boolean(),
        matrix: z.tuple([coordinate, coordinate, coordinate, coordinate, coordinate, coordinate]),
      }),
    )
    .min(1)
    .max(160),
});
const paper = z.enum(printKeys);
const layout = z.object({
  type: paper,
  blocks: z
    .array(
      z.object({
        id: z.string().regex(/^[a-zA-Z0-9-]{1,60}$/),
        role: z.enum(Object.keys(printNames) as (keyof typeof printNames)[]),
        field: z
          .string()
          .regex(/^[a-z0-9_]{1,40}$/)
          .optional(),
        hidden: z.boolean().optional(),
        split: z.boolean().optional(),
        x: z.number().min(0).max(72),
        y: z.number().min(0).max(70),
        w: z.number().min(0.25).max(72),
        h: z.number().min(0.2).max(70),
        size: z.number().min(2).max(14),
        bold: z.boolean(),
        invert: z.boolean(),
        align: z.enum(['left', 'right', 'center']),
        face: z.enum(Object.keys(printFaces) as (keyof typeof printFaces)[]),
        value: z
          .string()
          .trim()
          .max(80)
          .regex(/^[^\r\n\t]*$/),
        vector: vector.optional(),
      }),
    )
    .min(1)
    .max(48),
});
const input = z.object({ ...publicationFields, storeId: z.number().int().positive(), version: z.number().int().nonnegative(), action: z.enum(['save', 'publish', 'restore', 'disable']), layout });
async function load(db: Db, type: PrintType): Promise<PrintRevision> {
  const row = await settingRow<PrintRevision>(db, layoutKey(type));
  return row?.value ?? { version: 0, draft: originalLayout(type), published: null, previous: null };
}
export async function publishedPrints(db: Db, types: PrintType[], storeId = currentStoreId()) {
  const rows = await db<
    { published: PrintLayout }[]
  >`SELECT value->'published' AS published FROM settings WHERE key IN ${db(types.map((type) => 'print_design:' + storeId + ':' + type))} AND value->>'published' IS NOT NULL`;
  const out: Partial<Record<PrintType, PrintLayout>> = {};
  for (const { published } of rows) out[published.type] = published;
  return out;
}
export function registerPrintDesign(app: FastifyInstance, { sql }: Deps) {
  const preHandler = guardAny('emenu.manage', 'settings.manage');
  // 门店各打印页只读读取本店已发布版式（不含草稿，任何登录员工打印时共用）
  app.get('/api/print/design/:type', { preHandler: guard() }, async (req) => {
    const { type } = parse(z.object({ type: paper }), req.params);
    const found = await publishedPrints(sql, [type]);
    return { layout: found[type] ?? null };
  });
  app.get('/api/admin/print-design/:type', { preHandler }, async (req) => load(sql, parse(z.object({ type: paper }), req.params).type));
  app.put('/api/admin/print-design/:type', { preHandler, bodyLimit: 240000 }, async (req) => {
    const { type } = parse(z.object({ type: paper }), req.params);
    const request = parse(input, req.body);
    if (request.storeId !== currentStoreId() || request.layout.type !== type) throw badRequest('门店或纸张发生变化，请重新载入');
    if (!request.cancel && JSON.stringify(request.layout).length > 110000) throw badRequest('矢量图太复杂，请先简化路径');
    const problem = layoutIssue(request.layout);
    if (!request.cancel && problem && request.action === 'publish') throw badRequest(problem);
    return saveRuleSetting<PrintRevision>(
      sql,
      layoutKey(type),
      (tx) => load(tx, type),
      (before) =>
        applyPublication<PrintRevision>(before, request, () => {
          const version = before.version + 1;
          if (request.action === 'restore') {
            if (!before.previous) throw badRequest('没有可恢复的版本');
            return { version, draft: before.previous, published: before.previous, previous: before.published };
          }
          if (request.action === 'disable') return { ...before, version, published: null, previous: before.published ?? before.previous };
          if (request.action === 'publish') return { version, draft: request.layout, published: request.layout, previous: before.published };
          return { ...before, version, draft: request.layout };
        }),
      ctxOf(req),
    );
  });
}
