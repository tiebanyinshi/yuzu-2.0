// 盘点里的设备与虚拟资产（docs/DEPT_ASSETS.md 第 5.2 节，迁移 1110）：按位置盘点（counts.ts）用的取数、记结果，
// 加上「多久盘一次」、找不到的设备交库管查。设备按卡片上标的位置归到各处，虚拟资产单独一处。
// 盘点只记看到的样子：看到设备不在标的位置，把卡片改到看到的那一处；坏了、丢了、不用了都不在这里改状态，走各自原来的流程。

import { z } from 'zod';
import { NO_PLACE, VIRTUAL_SPOT, type AssetScrapState, type CountAsset, type CountAssetKind, type CountAssetState, type MissingAsset } from '@shared/dept-count';
import { can } from '@shared/permissions';
import type { Db, Tx } from '../../db';
import { permissionHolders } from '../../auth/holders';
import { writeAudit } from '../../lib/audit';
import type { Actor, Deps } from '../../lib/context';
import { storeTimeZone } from '../../lib/dates';
import { claimOp, saveErpOp } from '../../lib/op-keys';
import { conflict, forbidden, notFound } from '../../lib/errors';
import { hashRequest } from '../../lib/idempotency';
import { parse } from '../../lib/validate';
import { notify } from '../oa';
import type { CountAssetInput } from './counts';
import { setTxTimeouts } from '../../lib/tx';
import { loadInventorySettings } from './common';
import { cancelCountScrap, COUNT_LOST, openAssetScrap } from './dept-assets';

interface AssetRow {
  kind: CountAssetKind;
  id: number;
  no: string;
  name: string;
  detail: string;
  /** 卡片上现在标的位置（停用的、别的仓的算没标） */
  placeId: number | null;
  /** 现在归不归这次盘：本部门、没报废、没停用 */
  mine: boolean;
  departmentName: string | null;
  state: CountAssetState | null;
  seenPlaceId: number | null;
  note: string | null;
  byName: string | null;
  resolution: 'found' | 'lost' | null;
  resolveNote: string | null;
  status: string;
  scrap: AssetScrapState | null;
}

/** 这次要盘的设备和虚拟资产，加上盘的时候扫到的别的部门的设备 */
export async function loadCountAssets(db: Db, c: { id: number; warehouseId: number; departmentId: number; withAssets: boolean }): Promise<CountAsset[]> {
  if (!c.withAssets) return [];
  const rows = await db<AssetRow[]>`
    SELECT 'fixed' AS kind, a.id, a.asset_no AS no, a.name, concat_ws(' · ', nullif(a.keeper, ''), nullif(a.location, '')) AS detail, p.id AS place_id,
           (a.department_id = ${c.departmentId} AND a.status <> 'scrapped') AS mine, d.name AS department_name,
           x.state, x.place_id AS seen_place_id, x.note, s.display_name AS by_name, x.resolution, x.resolve_note, a.status,
           (SELECT json_build_object('status', q.status, 'requestNo', q.request_no, 'handleNote', q.handle_note) FROM asset_scrap_requests q
            WHERE q.asset_id = a.id AND (q.status = 'submitted' OR q.created_at >= x.checked_at) ORDER BY q.id DESC LIMIT 1) AS scrap
    FROM asset_cards a LEFT JOIN stock_count_assets x ON x.asset_id = a.id AND x.count_id = ${c.id}
    LEFT JOIN warehouse_places p ON p.id = a.place_id AND p.warehouse_id = ${c.warehouseId} AND p.active
    LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN staff s ON s.id = x.checked_by
    WHERE x.id IS NOT NULL OR (a.department_id = ${c.departmentId} AND a.status <> 'scrapped')
    UNION ALL
    SELECT 'virtual', v.id, v.asset_no, v.name, concat_ws(' · ', nullif(v.platform, ''), nullif(v.account, ''), k.display_name, '到期 ' || v.expires_on::text), NULL,
           (v.department_id = ${c.departmentId} AND v.status = 'active'), d.name, x.state, NULL, x.note, s.display_name, x.resolution, x.resolve_note, v.status, NULL
    FROM virtual_assets v JOIN staff k ON k.id = v.keeper_id JOIN departments d ON d.id = v.department_id
    LEFT JOIN stock_count_assets x ON x.virtual_asset_id = v.id AND x.count_id = ${c.id} LEFT JOIN staff s ON s.id = x.checked_by
    WHERE x.id IS NOT NULL OR (v.department_id = ${c.departmentId} AND v.status = 'active')
    ORDER BY 1, 3`;
  return rows.map((r) => ({
    kind: r.kind,
    id: r.id,
    no: r.no,
    name: r.name,
    detail: r.detail,
    spotId: r.kind === 'virtual' ? VIRTUAL_SPOT : ((r.state ? r.seenPlaceId : r.placeId) ?? NO_PLACE),
    mine: r.mine,
    otherDepartment: r.kind === 'fixed' && !r.mine && r.status !== 'scrapped' ? (r.departmentName ?? '没有写部门') : null,
    mark: r.state ? { state: r.state, note: r.note ?? '', byName: r.byName } : null,
    status: r.status,
    resolution: r.resolution,
    resolveNote: r.resolveNote ?? '',
    scrap: r.scrap,
  }));
}

/** 记一处看到的设备、虚拟资产；看到设备的位置和卡片上标的不一样，卡片改到这一处。调用方已经锁住盘点一行 */
export async function markCountAssets(tx: Tx, c: { id: number; countNo: string; warehouseId: number }, spotId: number, list: CountAssetInput[], actor: Actor): Promise<void> {
  const place = spotId > 0 ? spotId : null;
  // 卡片按编号先后锁，两个部门同时盘也不会互相等
  for (const a of [...list].sort((x, y) => x.id - y.id)) {
    if (a.kind === 'virtual') {
      const [v] = await tx<{ status: string }[]>`SELECT status FROM virtual_assets WHERE id = ${a.id}`;
      if (spotId !== VIRTUAL_SPOT || v?.status !== 'active') throw conflict('COUNT_STALE', '有一条虚拟资产已经停用了，已换成最新的，请核对后再点一次');
      await tx`
        INSERT INTO stock_count_assets (count_id, virtual_asset_id, state, note, checked_by, checked_at) VALUES (${c.id}, ${a.id}, ${a.state}, ${a.note}, ${actor.id}, now())
        ON CONFLICT (count_id, virtual_asset_id) WHERE virtual_asset_id IS NOT NULL DO UPDATE SET state = excluded.state, note = excluded.note, checked_by = excluded.checked_by, checked_at = now()`;
      continue;
    }
    // 上次确认丢了、报损还没批的，这次又看到了：把那张撤回（别的缘由报的不动）
    if (a.state !== 'missing') await cancelCountScrap(tx, a.id, actor);
    const [card] = await tx<{ status: string; placeId: number | null; departmentId: number | null; location: string; keeper: string }[]>`
      SELECT status, place_id, department_id, location, keeper FROM asset_cards WHERE id = ${a.id} FOR UPDATE`;
    if (spotId === VIRTUAL_SPOT || !card || card.status === 'scrapped') throw conflict('COUNT_STALE', '有一件设备已经报废了，已换成最新的，请核对后再点一次');
    await tx`
      INSERT INTO stock_count_assets (count_id, asset_id, state, place_id, note, checked_by, checked_at) VALUES (${c.id}, ${a.id}, ${a.state}, ${place}, ${a.note}, ${actor.id}, now())
      ON CONFLICT (count_id, asset_id) WHERE asset_id IS NOT NULL
      DO UPDATE SET state = excluded.state, place_id = excluded.place_id, note = excluded.note, checked_by = excluded.checked_by, checked_at = now()`;
    const [own] = await tx`SELECT 1 FROM warehouses WHERE id = ${c.warehouseId} AND department_id = ${card.departmentId}`;
    if (place !== null && own && a.state !== 'missing' && card.placeId !== place) {
      const same = { departmentId: card.departmentId, location: card.location, keeper: card.keeper };
      await tx`UPDATE asset_cards SET place_id = ${place}, version = version + 1, updated_at = now() WHERE id = ${a.id}`;
      await tx`
        INSERT INTO asset_changes (asset_id, kind, detail, reason, created_by)
        VALUES (${a.id}, 'transfer', ${tx.json({ from: { ...same, placeId: card.placeId }, to: { ...same, placeId: place } } as never)}, ${`盘点 ${c.countNo} 在这里看到`}, ${actor.id})`;
    }
  }
}

/** 提交时：没盘到的留一行；有找不到的设备，通知管资产的人去查 */
export async function closeCountAssets(tx: Tx, c: { id: number; countNo: string; departmentName: string }, assets: CountAsset[], actor: Actor): Promise<void> {
  for (const a of assets.filter((x) => x.mine && !x.mark)) {
    await tx`INSERT INTO stock_count_assets (count_id, asset_id, virtual_asset_id, state) VALUES (${c.id}, ${a.kind === 'fixed' ? a.id : null}, ${a.kind === 'virtual' ? a.id : null}, 'left')`;
  }
  const missing = assets.filter((a) => a.mark?.state === 'missing');
  if (missing.length === 0) return;
  const keepers = (await permissionHolders(tx, 'asset.manage')).filter((k) => k !== actor.id);
  await notify(tx, keepers, {
    kind: 'system',
    title: `${c.departmentName}盘点有 ${missing.length} 件设备找不到`,
    body: `${missing
      .slice(0, 5)
      .map((a) => a.name)
      .join('、')}${missing.length > 5 ? ' 等' : ''}。请帮忙查一下在哪里。`,
    link: '/erp/dept-count/missing',
    ref: { type: 'stock_count', id: c.id },
  });
}

// ───────────────────────── 找不到的设备 ─────────────────────────

/** 盘点说找不到、还没有结果的设备；确认丢了、还没报废的也列着 */
export async function missingAssets(db: Db): Promise<MissingAsset[]> {
  return db<MissingAsset[]>`
    SELECT x.id, x.asset_id, a.asset_no, a.name, d.name AS department_name, a.keeper, a.location, p.name AS place_name, x.note, s.display_name AS checked_by_name, x.checked_at,
           c.count_no, x.resolution, x.resolve_note,
           (SELECT json_build_object('status', q.status, 'requestNo', q.request_no, 'handleNote', q.handle_note) FROM asset_scrap_requests q
            WHERE q.asset_id = a.id AND (q.status = 'submitted' OR q.created_at >= x.checked_at) ORDER BY q.id DESC LIMIT 1) AS scrap
    FROM stock_count_assets x JOIN stock_counts c ON c.id = x.count_id AND c.status = 'submitted' JOIN asset_cards a ON a.id = x.asset_id
    LEFT JOIN departments d ON d.id = a.department_id LEFT JOIN warehouse_places p ON p.id = x.place_id LEFT JOIN staff s ON s.id = x.checked_by
    WHERE x.state = 'missing' AND a.status <> 'scrapped' AND (x.resolution IS NULL OR x.resolution = 'lost')
      -- 后来又盘到的不用再查
      AND NOT EXISTS (SELECT 1 FROM stock_count_assets y WHERE y.asset_id = x.asset_id AND y.id > x.id AND y.state <> 'left')
    ORDER BY x.resolution NULLS FIRST, x.id DESC LIMIT 200`;
}

const ResolveInput = z.discriminatedUnion('result', [
  z.object({
    clientKey: z.uuid('缺少操作编号，请刷新页面后重试'),
    result: z.literal('found'),
    note: z.string('请写在哪里找到的').trim().min(2, '请写在哪里找到的（至少 2 个字）').max(60, '最多 60 个字'),
  }),
  z.object({ clientKey: z.uuid('缺少操作编号，请刷新页面后重试'), result: z.literal('lost'), note: z.string('请写怎么查的').trim().min(2, '请写怎么查的（至少 2 个字）').max(200) }),
]);

/** 查的结果：找到了，卡片的存放位置改成写的那里；确认丢了，开一张报损申请。报损没批准的可以再确认一次重新申请 */
export async function resolveMissing(deps: Deps, id: number, raw: unknown, actor: Actor, ip?: string): Promise<{ countId: number; replayed: boolean }> {
  const { clientKey, ...input } = parse(ResolveInput, raw);
  if (!can(actor, 'asset.manage')) throw forbidden('只有管资产的人可以处理');
  const op = { key: clientKey, type: 'stock_count', requestHash: hashRequest({ op: 'missing', id, ...input }), staffId: actor.id } as const;
  return deps.sql.begin(async (tx) => {
    await setTxTimeouts(tx);
    const done = await claimOp(tx, op);
    if (done !== null) return { countId: done, replayed: true };
    // 先盘点结果，再报损申请，再卡片（审批也是报损申请 → 卡片）
    const [x] = await tx<{ countId: number; assetId: number; state: string; resolution: string | null; countNo: string; departmentId: number }[]>`
      SELECT x.count_id, x.asset_id, x.state, x.resolution, c.count_no, w.department_id
      FROM stock_count_assets x JOIN stock_counts c ON c.id = x.count_id JOIN warehouses w ON w.id = c.warehouse_id WHERE x.id = ${id} FOR UPDATE OF x`;
    if (!x || x.state !== 'missing') throw notFound('这条记录不存在');
    if (input.result === 'found' && !(await cancelCountScrap(tx, x.assetId, actor))) throw conflict('SCRAP_PENDING', '这件设备部门另外报了损、在等审批，请先让部门撤回');
    if (x.resolution === 'found') throw conflict('INVALID_STATE', '这件已经处理过了，请刷新');
    const [card] = await tx<{ assetNo: string; name: string; status: string; departmentId: number | null; location: string; keeper: string; placeId: number | null }[]>`
      SELECT asset_no, name, status, department_id, location, keeper, place_id FROM asset_cards WHERE id = ${x.assetId} FOR UPDATE`;
    if (card!.status === 'scrapped') throw conflict('INVALID_STATE', '这件设备已经报废了');
    const [waiting] = await tx`SELECT 1 FROM asset_scrap_requests WHERE asset_id = ${x.assetId} AND status = 'submitted'`;
    if (waiting && (input.result === 'found' || x.resolution === 'lost')) throw conflict('SCRAP_PENDING', '这件设备已经有一张报损在等审批');
    await tx`UPDATE stock_count_assets SET resolution = ${input.result}, resolve_note = ${input.note}, resolved_by = ${actor.id}, resolved_at = now() WHERE id = ${id}`;
    if (input.result === 'found') {
      const from = { departmentId: card!.departmentId, location: card!.location, keeper: card!.keeper, placeId: card!.placeId };
      await tx`UPDATE asset_cards SET location = ${input.note}, place_id = NULL, version = version + 1, updated_at = now() WHERE id = ${x.assetId}`;
      await tx`
        INSERT INTO asset_changes (asset_id, kind, detail, reason, created_by)
        VALUES (${x.assetId}, 'transfer', ${tx.json({ from, to: { ...from, location: input.note, placeId: null } } as never)}, '盘点时找不到，查到了', ${actor.id})`;
    } else if (!waiting) {
      // 确认丢了：开报损申请，批准以后卡片才变报废（DA12）；部门已经报了损在等审批的不重复开
      await openAssetScrap(
        tx,
        { departmentId: card!.departmentId ?? x.departmentId, assetId: x.assetId, reason: `${COUNT_LOST}（${x.countNo}）：${input.note}`.slice(0, 200), photos: [] },
        actor,
        deps.config.timezone,
      );
    }
    await writeAudit(tx, { staffId: actor.id, action: 'stock_count', targetType: 'asset_card', targetId: x.assetId, detail: { op: `missing_${input.result}`, note: input.note }, ip });
    await saveErpOp(tx, op, x.countId);
    return { countId: x.countId, replayed: false };
  });
}

// ───────────────────────── 多久盘一次 ─────────────────────────

/** 设备和虚拟资产这一期从哪天开始：每 months 个月一期，从 1 月起算（3 = 按季度） */
export function assetPeriodStart(today: string, months: number): string {
  const [y, m] = today.split('-').map(Number) as [number, number];
  const first = m - ((m - 1) % months);
  return `${y}-${String(first).padStart(2, '0')}-01`;
}

/** 这些部门的设备、虚拟资产：有几件、上一次哪天盘的、这一期盘了没有。资产台账里扫码盘的也算 */
export async function assetCountStatus(db: Db, departmentIds: number[], today: string): Promise<Map<number, { total: number; lastOn: string | null; due: boolean }>> {
  if (departmentIds.length === 0) return new Map();
  const { assetCountMonths } = await loadInventorySettings(db);
  const from = assetPeriodStart(today, assetCountMonths);
  const rows = await db<{ id: number; total: number; lastOn: string | null }[]>`
    SELECT d.id,
      (SELECT count(*)::int FROM asset_cards a WHERE a.department_id = d.id AND a.status <> 'scrapped')
      + (SELECT count(*)::int FROM virtual_assets v WHERE v.department_id = d.id AND v.status = 'active') AS total,
      greatest(
        (SELECT max(c.submitted_on) FROM stock_counts c JOIN warehouses w ON w.id = c.warehouse_id
         WHERE w.department_id = d.id AND c.status = 'submitted' AND c.with_assets AND EXISTS (SELECT 1 FROM stock_count_assets x WHERE x.count_id = c.id AND x.state <> 'left')),
        (SELECT (max(t.closed_at) AT TIME ZONE ${storeTimeZone()})::date FROM asset_stocktakes t WHERE t.status = 'closed' AND (t.department_id = d.id OR t.department_id IS NULL)))::text AS last_on
    FROM departments d WHERE d.id IN ${db(departmentIds)}`;
  return new Map(rows.map((r) => [r.id, { total: r.total, lastOn: r.lastOn, due: r.total > 0 && (r.lastOn === null || r.lastOn < from) }]));
}
