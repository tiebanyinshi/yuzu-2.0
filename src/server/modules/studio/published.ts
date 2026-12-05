// UI 工作台：现在用哪一版版面。单独一个文件：电子菜单的菜单接口、小程序线都调它，不跟工作台的其余部分互相引用。
//
// 给小程序线（8.1.2，docs/STUDIO_MP.md 第 5 节）：readPublishedStudio 读已发布的版面、readStudioAssetFor 取版面里用到的图。
// 小程序线在 /api/mp 里转出去（不另建表、不改这里）；这两个只读、不加锁。

import { DocSchema, expandInstances, upgradeStudioDoc, validateStudioDoc, type StudioDoc, type StudioPublishedRef, type StudioSurface } from '@shared/studio';
import type { Db, Sql } from '../../db';
import { blobUnavailable } from '../../lib/blob-store';
import { currentStoreId, DEFAULT_STORE_ID } from '../../lib/store-context';
import { cleanupQuarantinedAfterCommit, placeBufferBlob, readBlobBuffer, registerBlobObject, withBlobGcSharedLock } from '../blobs';
import type { ParsedAsset } from './assets';

/** 应用启动注册路由时把 sql 与 config 关联起来，让小程序线的 3 参 readStudioAssetFor(sql, 'mp', id) 无需改动禁改目录即可兼容读库外素材 */
const studioBlobConfigs = new WeakMap<object, object>();

export function bindStudioBlobConfig(db: object, config: object): void {
  studioBlobConfigs.set(db, config);
}

/** 写入一张工作台素材（media 域 write 时事务外持 blob_gc 共享锁落盘，按 SHA-256 主键去重） */
export async function saveStudioAsset(sql: Sql, config: object, asset: ParsedAsset, name: string, staffId: number): Promise<{ added: boolean }> {
  return withBlobGcSharedLock(sql, async (conn) => {
    const [hit] = await conn<{ id: string }[]>`SELECT id FROM studio_assets WHERE id = ${asset.id}`;
    if (hit) return { added: false };
    const storage = await placeBufferBlob(conn, config, 'media', asset.id, asset.bytes);
    const added = await conn.begin(async (tx) => {
      if (storage === 'external') {
        const objectId = await registerBlobObject(tx, { domain: 'media', sha256: asset.id, sizeBytes: asset.bytes.length });
        const [r] = await tx<{ id: string }[]>`
          INSERT INTO studio_assets (id, mime, data, size_bytes, width, height, name, uploaded_by, storage, object_id)
          VALUES (${asset.id}, ${asset.mime}, ${null}, ${asset.bytes.length}, ${asset.width}, ${asset.height}, ${name}, ${staffId}, 'external', ${objectId})
          ON CONFLICT (id) DO NOTHING RETURNING id`;
        return !!r;
      }
      const [r] = await tx<{ id: string }[]>`
        INSERT INTO studio_assets (id, mime, data, size_bytes, width, height, name, uploaded_by)
        VALUES (${asset.id}, ${asset.mime}, ${asset.bytes}, ${asset.bytes.length}, ${asset.width}, ${asset.height}, ${name}, ${staffId})
        ON CONFLICT (id) DO NOTHING RETURNING id`;
      return !!r;
    });
    if (storage === 'external') await cleanupQuarantinedAfterCommit(config, 'media', asset.id);
    return { added };
  });
}

/** 兼容读单张工作台素材（db / external 均可读；开关关着也按 storage 读） */
export async function readStudioAssetById(
  db: Db,
  config: object | undefined,
  assetId: string,
  meta: { staffId: number | null; via: string },
): Promise<{ id: string; name: string; mime: string; data: Buffer } | null> {
  const [a] = await db<{ id: string; name: string; mime: string; sizeBytes: number; data: Buffer | null; storage: 'db' | 'external'; objectKey: string | null }[]>`
    SELECT a.id, a.name, a.mime, a.size_bytes, a.data, a.storage, o.key AS object_key
    FROM studio_assets a LEFT JOIN blob_objects o ON o.id = a.object_id WHERE a.id = ${assetId}`;
  if (!a) return null;
  if (a.storage === 'db') {
    const data = await readBlobBuffer(db, config ?? {}, { storage: 'db', data: a.data, objectKey: null, sizeBytes: Number(a.sizeBytes) }, meta);
    return { id: a.id, name: a.name, mime: a.mime, data };
  }
  const cfg = config ?? studioBlobConfigs.get(db as unknown as object);
  if (!cfg) throw blobUnavailable('not_configured');
  const data = await readBlobBuffer(db, cfg, { storage: 'external', data: null, objectKey: a.objectKey, sizeBytes: Number(a.sizeBytes) }, meta);
  return { id: a.id, name: a.name, mime: a.mime, data };
}

/**
 * 一家店现在用哪一版：没撤销、已经生效的里面生效时间（定时发布的按定的时间，别的按发布时间）最晚的，同时的取版本号大的
 * （8.1.2 定时发布，GZ27：定在以后的到点才换；到点前又发了一版，到点照样换成定时的那一版）
 */
const currentOf = (db: Db, surface: StudioSurface, storeId: number) => db<{ id: number; version: number }[]>`
  SELECT v.id, v.version FROM studio_versions v
  WHERE v.surface = ${surface} AND v.store_id = ${storeId} AND coalesce(v.effective_at, v.published_at) <= now()
    AND NOT EXISTS (SELECT 1 FROM studio_version_cancels c WHERE c.version_id = v.id)
  ORDER BY coalesce(v.effective_at, v.published_at) DESC, v.version DESC LIMIT 1`;

/** 平板现在用哪一版：这家店的，没有就本店的（GZ11）；都没有为空（用内置的默认版面） */
export async function studioPublishedRef(db: Db, surface: StudioSurface, storeId = currentStoreId()): Promise<(StudioPublishedRef & { inherited: boolean }) | null> {
  const [own] = await currentOf(db, surface, storeId);
  if (own) return { id: Number(own.id), version: Number(own.version), inherited: false };
  if (storeId === DEFAULT_STORE_ID) return null;
  const [base] = await currentOf(db, surface, DEFAULT_STORE_ID);
  return base ? { id: Number(base.id), version: Number(base.version), inherited: true } : null;
}

export interface PublishedStudio {
  /** 全局编号：内容不会变（只追加），可以按它长期缓存 */
  id: number;
  /** 这家店的第几版 */
  version: number;
  /** 这家店没发布过、用的是本店（编号 1）的 */
  inherited: boolean;
  publishedAt: string;
  doc: StudioDoc;
}

/**
 * 某个界面现在用哪一份已发布的版面（小程序线、员工食堂读）：这家店现在用的那一版（定时发布的到点才算，撤销的不算），没有用本店的；
 * 都没有返回空（用自己原来的页面）。
 * 存进去时核对过；读出来再按现在的格式与界面登记核对一遍，对不上（界面登记以后改过）也返回空，不给半份。
 */
export async function readPublishedStudio(db: Db, surface: StudioSurface, storeId = currentStoreId()): Promise<PublishedStudio | null> {
  const ref = await studioPublishedRef(db, surface, storeId);
  if (!ref) return null;
  const [r] = await db<{ doc: unknown; publishedAt: string }[]>`SELECT doc, published_at FROM studio_versions WHERE id = ${ref.id}`;
  if (!r) return null;
  let upgraded: unknown;
  try {
    upgraded = upgradeStudioDoc(r.doc);
  } catch {
    return null;
  }
  const parsed = DocSchema.safeParse(upgraded);
  if (!parsed.success || parsed.data.surface !== surface) return null;
  if (validateStudioDoc(parsed.data).some((i) => i.level === 'error')) return null;
  // 组件（8.1.2）在这里展开成普通节点：小程序线照 docs/STUDIO_MP.md 画，不用认组件
  return { id: ref.id, version: ref.version, inherited: ref.inherited, publishedAt: new Date(r.publishedAt).toISOString(), doc: expandInstances(parsed.data) };
}

/**
 * 取版面里的一张图（小程序线转给小程序用）：只给这个界面已经发布过的版面里用到的图（任何一家店、任何一版，含定时还没到点的——
 * 到点时手机上不用再等图），
 * 不让小程序的接口变成随便取素材库的口子。没有返回空。图的内容按编号（SHA-256）不会变，可以长期缓存。
 */
export async function readStudioAssetFor(db: Db, surface: StudioSurface, assetId: string, config?: object): Promise<{ mime: string; data: Buffer } | null> {
  if (!/^[0-9a-f]{64}$/.test(assetId)) return null;
  const [used] = await db<{ ok: number }[]>`
    SELECT 1 AS ok FROM studio_versions
    WHERE surface = ${surface} AND jsonb_path_exists(doc, '$.** ? (@.type == "image" && @.asset == $id)', jsonb_build_object('id', ${assetId}::text))
    LIMIT 1`;
  if (!used) return null;
  const a = await readStudioAssetById(db, config, assetId, { staffId: null, via: 'studio_published' });
  return a ? { mime: a.mime, data: a.data } : null;
}
