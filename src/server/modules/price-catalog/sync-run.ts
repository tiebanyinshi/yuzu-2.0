// 价目表与房间、台位的几种同步，各处都从这里调（店主 2026-12-26，docs/PRICE_CATALOG.md 第 18 节）：主操作提交以后做，
// 不外抛、没成的留痕亮提示（../price-sync-status.ts），这里只管「做哪一种、没成要记什么、重做怎么做」。
// 直接调 syncPriceCatalogRooms / syncLeisureTables / syncMatrixToMassageItems 这几个的地方，除了这里都不许有：绕开这里直接调，失败就没人知道。

import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { LeisureSyncResult } from '@shared/leisure';
import { can } from '@shared/permissions';
import { priceNameKey, type PriceCatalogEntry } from '@shared/price-catalog';
import type { PriceRoomSyncResult } from '@shared/price-room-sync';
import { PRICE_SYNC_LABELS, type PriceSyncRetryResult } from '@shared/price-sync';
import { guardAny } from '../../auth/guard';
import { writeAudit } from '../../lib/audit';
import { ctxOf, type Deps, type OpContext } from '../../lib/context';
import { currentStoreId } from '../../lib/store-context';
import { parse } from '../../lib/validate';
import { wakeGuestMassageCatalogWatchers } from '../guest-massage-live';
import { leisureTypeName, syncLeisureTables } from '../leisure';
import { priceSyncStatus, runCatalogSync, storedSyncFailures, type CatalogSyncOutcome, type PriceSyncRedo } from '../price-sync-status';
import { savedRoomAssignments, syncGroupAssignToMassageTypes, syncItemRoomsToMassageTypes, syncMatrixToMassageItems, syncPriceCatalogRooms, updateDraftRoomSyncPlan } from './room-sync';

type SyncDeps = Pick<Deps, 'sql' | 'config'>;
type RedoOf<K extends PriceSyncRedo['kind']> = Extract<PriceSyncRedo, { kind: K }>;

/** 台位计费照生效中的「娱乐价格」（types 只看这几种）。没权限但没有要改的不算没同步 */
export const runLeisureSync = (deps: SyncDeps, ctx: OpContext, source: string, types: string[] | null = null): Promise<CatalogSyncOutcome<LeisureSyncResult>> =>
  runCatalogSync(deps, ctx, { source, redo: { kind: 'leisure', types }, unfinished: (r) => (r.skippedAll && r.pending?.length ? `${r.skippedAll}（${r.pending.join('、')}）` : null) }, () =>
    syncLeisureTables(deps, ctx, { pricingOnly: true, ...(types ? { types } : {}) }),
  );

/** 价目表 → 按摩项目分类、「项目与房间」。整份（切换生效、回滚）或只看几条（改单条、新增） */
export function runRoomsSync(
  deps: SyncDeps,
  ctx: OpContext,
  source: string,
  opts: { setId: number; opKey?: string; onlyEntryKeys?: string[]; useSavedDraftPlan?: boolean; assignments?: Record<string, string>; redo?: boolean },
): Promise<CatalogSyncOutcome<PriceRoomSyncResult | null>> {
  let replayed = false;
  const redo: RedoOf<'rooms'> = {
    kind: 'rooms',
    setId: opts.setId,
    onlyEntryKeys: opts.onlyEntryKeys ?? null,
    ...(opts.opKey ? { opKey: opts.opKey } : {}),
    ...(opts.assignments ? { assignments: opts.assignments } : {}),
  };
  return runCatalogSync(
    deps,
    ctx,
    {
      source,
      redo,
      ...(opts.useSavedDraftPlan
        ? {
            redoDetail: async () => {
              const assignments = await savedRoomAssignments(deps.sql, opts.setId);
              return assignments ? { ...redo, assignments } : redo;
            },
          }
        : {}),
      unfinished: (r) => (r?.skippedGroups?.length ? `按摩项目分类已经满了，这几类没建、里面的项目没归类：${r.skippedGroups.join('、')}。删掉不用的分类再重新同步` : null),
      replayed: () => replayed,
    },
    async () => {
      const r = await syncPriceCatalogRooms(deps, ctx, { ...opts, onReplay: () => void (replayed = true) });
      // 项目换了分类、能做的房间：对客按摩平板跟着重取
      if (r && !replayed) wakeGuestMassageCatalogWatchers();
      return r;
    },
  );
}

const activeSetId = async ({ sql }: SyncDeps): Promise<number | null> =>
  (await sql<{ id: number }[]>`SELECT id::int AS id FROM price_catalog_sets WHERE store_id = ${currentStoreId()} AND status = 'active'`)[0]?.id ?? null;

const massageRedo = (r: Partial<Omit<RedoOf<'massage_types'>, 'kind'>>): RedoOf<'massage_types'> => ({
  kind: 'massage_types',
  touchedGroups: [],
  newlyConfiguredCategoryIds: [],
  itemIds: [],
  itemRooms: [],
  ...r,
});

async function redoMassageTypes(deps: SyncDeps, ctx: OpContext, r: RedoOf<'massage_types'>): Promise<void> {
  if (r.touchedGroups.length) await syncMatrixToMassageItems(deps, ctx, { touchedGroups: r.touchedGroups, newlyConfiguredCategoryIds: r.newlyConfiguredCategoryIds });
  if (r.itemIds.length) await syncGroupAssignToMassageTypes(deps, ctx, r.itemIds);
  for (const id of r.itemRooms) await syncItemRoomsToMassageTypes(deps, ctx, id);
}

/** 反向：「项目与房间」存了、单个项目单独设了、改了归类 → 价目表与收银项目的支持房型 */
export async function runMassageTypesSync(deps: SyncDeps, ctx: OpContext, source: string, what: Partial<Omit<RedoOf<'massage_types'>, 'kind'>>): Promise<CatalogSyncOutcome<void>> {
  const setId = what.setId ?? (await activeSetId(deps).catch(() => null));
  const redo = massageRedo({ ...what, setId });
  return runCatalogSync(deps, ctx, { source, redo }, () => redoMassageTypes(deps, ctx, redo));
}

/** 导入成草稿以后记下人工确认的分类（切换生效时照它归类） */
export function runDraftPlanSync(deps: SyncDeps, ctx: OpContext, source: string, plan: Omit<RedoOf<'draft_plan'>, 'kind'>): Promise<CatalogSyncOutcome<void>> {
  return runCatalogSync(deps, ctx, { source, redo: { kind: 'draft_plan', ...plan } }, () => updateDraftRoomSyncPlan(deps.sql, { ...plan, staffId: ctx.actor.id }));
}

/**
 * 新增、改、停用 / 启用一项以后：改的是生效中的那份才有事做。
 * 按摩项目：新增的、改了板块或支持房型的才重设房间（纯改价、改名不动人工设的单项房间；重新启用也不动）；
 * 娱乐项目：收银项目的价已经跟着变了，照它收的台位把起步时长、加钟一起跟上，不然就是按新价、旧时长收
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
  if (after.sheet === 'massage' && after.active) {
    const same = (a: readonly string[] | null | undefined, b: readonly string[] | null | undefined) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    const scopeChanged = !before || before.section !== after.section || !same(before.massageRoomTypes, after.massageRoomTypes);
    if (scopeChanged) await runRoomsSync(deps, ctx, source, { setId: chg.setId, onlyEntryKeys: [priceNameKey(after)], opKey });
  }
  if (after.sheet === 'entertainment' && after.active) await runLeisureSync(deps, ctx, source, [leisureTypeName(after.name)]);
}

/** 切换生效、整体回滚以后整份对一遍：台位计费、按摩分类与房间面板 */
export async function syncAfterSwitch(deps: SyncDeps, ctx: OpContext, opts: { source: string; opKey: string; activeId: number | null; useSavedDraftPlan: boolean }) {
  const leisure = await runLeisureSync(deps, ctx, opts.source);
  // 原样重提的（那时可能又换过一份）认当时切换到的那份；查不到就用现在生效的
  const setOp = await deps.sql<{ toSetId: number | null }[]>`SELECT to_set_id::int AS to_set_id FROM price_catalog_set_ops WHERE op_key = ${opts.opKey}`.catch(() => []);
  const setId = setOp[0]?.toSetId ?? opts.activeId;
  const rooms = setId === null ? null : await runRoomsSync(deps, ctx, opts.source, { setId, useSavedDraftPlan: opts.useSavedDraftPlan, opKey: opts.opKey });
  return {
    leisure: leisure.result ?? { types: [], created: [], blocked: [], skippedAll: `${PRICE_SYNC_LABELS.leisure}（${leisure.ok ? '' : leisure.reason}）：在这一页上面点「重新同步」` },
    roomSync:
      rooms === null
        ? null
        : rooms.ok || rooms.result
          ? rooms.result
          : {
              createdGroups: [],
              assignedItems: 0,
              syncedColumns: [],
              preservedPreferred: 0,
              exceptionItems: [],
              skippedAll: `${PRICE_SYNC_LABELS.rooms}（${rooms.reason}）：在这一页上面点「重新同步」`,
            },
  };
}

const RetryInput = z.object({ ids: z.array(z.string().min(1).max(64)).min(1).max(50) });

/**
 * 重新同步：照记下的方向重做，页面上看到的那几条都做。先把面板没写回价目表的补上，再按价目表重设面板——
 * 反过来会拿旧的价目表盖掉面板上刚存的。补不上反向的，正向那几条这次就不做
 */
async function retryPriceSync(deps: Deps, raw: unknown, ctx: OpContext): Promise<PriceSyncRetryResult> {
  const ids = new Set(parse(RetryInput, raw).ids);
  const order: PriceSyncRedo['kind'][] = ['draft_plan', 'massage_types', 'rooms', 'leisure'];
  const list = (await storedSyncFailures(deps.sql)).filter((f) => ids.has(f.id)).sort((a, b) => order.indexOf(a.redo.kind) - order.indexOf(b.redo.kind));
  let done = 0;
  let panelStale = false;
  const skipped: string[] = [];
  for (const f of list) {
    const r = f.redo;
    let ok = false;
    if (r.kind === 'leisure') {
      if (!can(ctx.actor, 'settings.manage')) {
        skipped.push(`${PRICE_SYNC_LABELS.leisure}：要有「系统设置」权限的人来点`);
        continue;
      }
      ok = (await runLeisureSync(deps, ctx, f.source, r.types)).ok;
    } else if (r.kind === 'rooms') {
      if (panelStale) {
        skipped.push(`${PRICE_SYNC_LABELS.rooms}：先等「项目与房间」写回价目表，再点一次`);
        continue;
      }
      ok = (
        await runRoomsSync(deps, ctx, f.source, {
          setId: r.setId,
          redo: true,
          ...(r.onlyEntryKeys ? { onlyEntryKeys: r.onlyEntryKeys } : {}),
          ...(r.opKey ? { opKey: r.opKey } : {}),
          ...(r.assignments ? { assignments: r.assignments } : {}),
        })
      ).ok;
    } else if (r.kind === 'massage_types') {
      ok = (await runMassageTypesSync(deps, ctx, f.source, r)).ok;
      if (!ok) panelStale = true;
    } else {
      ok = (await runDraftPlanSync(deps, ctx, f.source, r)).ok;
    }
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
