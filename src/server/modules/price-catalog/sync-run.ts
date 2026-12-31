// 价目表与台位的异步同步（店主 2026-12-26，docs/PRICE_CATALOG.md 第 18 节；MC2 移除价目表与房间矩阵之间的异步双向回写）：
// 主操作提交以后做，不外抛、没成的留痕亮提示（../price-sync-status.ts）。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LeisureSyncResult } from '@shared/leisure';
import { can } from '@shared/permissions';
import type { PriceCatalogEntry } from '@shared/price-catalog';
import { PRICE_SYNC_LABELS, type PriceSyncRetryResult } from '@shared/price-sync';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { leisureTypeName, syncLeisureTables } from '../leisure';
import { priceSyncStatus, runCatalogSync, storedSyncFailures, type CatalogSyncOutcome } from '../price-sync-status';

type SyncDeps = Pick<Deps, 'sql' | 'config'>;

/** 台位计费照生效中的「娱乐价格」（types 只看这几种）。没权限但没有要改的不算没同步 */
export const runLeisureSync = (deps: SyncDeps, ctx: OpContext, source: string, types: string[] | null = null): Promise<CatalogSyncOutcome<LeisureSyncResult>> =>
  runCatalogSync(deps, ctx, { source, redo: { kind: 'leisure', types }, unfinished: (r) => (r.skippedAll && r.pending?.length ? `${r.skippedAll}（${r.pending.join('、')}）` : null) }, () =>
    syncLeisureTables(deps, ctx, { pricingOnly: true, ...(types ? { types } : {}) }),
  );

/**
 * 新增、改、停用 / 启用一项以后：改的是生效中的那份才有事做。
 * 按摩项目在主事务内直接同步唯一分类与收银项目，不再异步回写房间矩阵（MC2）；
 * 娱乐项目：收银项目的价已经跟着变了，照它收的台位把起步时长、加钟一起跟上
 */
export async function syncAfterEntry(deps: SyncDeps, ctx: OpContext, opKey: string): Promise<void> {
  const [chg] = await deps.sql<{ setId: number; before: PriceCatalogEntry | null; after: PriceCatalogEntry }[]>`
    SELECT c.set_id::int AS set_id, c.before, c.after
    FROM price_catalog_changes c
    JOIN price_catalog_sets s ON s.id = c.set_id
    WHERE c.op_key = ${opKey} AND s.store_id = ${currentStoreId()} AND s.status = 'active'
    LIMIT 1`;
  if (!chg) return;
  const { before, after } = chg;
  const source = `${before ? '改' : '新增'}「${after.name}」`;
  if (after.sheet === 'entertainment' && after.active) await runLeisureSync(deps, ctx, source, [leisureTypeName(after.name)]);
}

/** 切换生效、整体回滚以后对一遍台位计费（MC2：不再异步改写房间矩阵） */
export async function syncAfterSwitch(deps: SyncDeps, ctx: OpContext, opts: { source: string; opKey: string; activeId: number | null; useSavedDraftPlan: boolean }) {
  const leisure = await runLeisureSync(deps, ctx, opts.source);
  return {
    leisure: leisure.result ?? { types: [], created: [], blocked: [], skippedAll: `${PRICE_SYNC_LABELS.leisure}（${leisure.ok ? '' : leisure.reason}）：在这一页上面点「重新同步」` },
    roomSync: null,
  };
}

const RetryInput = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(50) });

async function retryPriceSync(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceSyncRetryResult> {
  const ids = new Set(parse(RetryInput, raw).ids);
  const list = (await storedSyncFailures(deps.sql)).filter((f) => ids.has(f.id));
  let done = 0;
  const skipped: string[] = [];
  for (const f of list) {
    const r = f.redo;
    if (r.kind !== 'leisure') continue;
    if (!can(ctx.actor, 'settings.manage')) {
      skipped.push(`${PRICE_SYNC_LABELS.leisure}：要有「系统设置」权限的人来点`);
      continue;
    }
    const ok = (await runLeisureSync(deps, ctx, f.source, r.types)).ok;
    if (!ok) continue;
    done += 1;
    await writeAudit(deps.sql, {
      staffId: ctx.actor.id,
      action: 'price_sync_retried',
      targetType: 'price_sync',
      targetId: r.kind,
      detail: { label: `重新同步好了：${PRICE_SYNC_LABELS[r.kind]}（${f.source}）`, kind: r.kind, source: f.source, failedAt: f.at },
      ip: ctx.ip,
    });
  }
  return { ...(await priceSyncStatus(deps.sql)), done, skipped };
}

export function registerPriceSyncRoutes(app: FastifyInstance, deps: Deps) {
  const either = { preHandler: guardAny('settings.manage', 'catalog.manage') };
  app.get('/api/admin/price-catalog/sync-status', either, async () => priceSyncStatus(deps.sql));
  app.post('/api/admin/price-catalog/sync-status/retry', either, async (req) => retryPriceSync(deps, req.body, ctxOf(req)));
}
