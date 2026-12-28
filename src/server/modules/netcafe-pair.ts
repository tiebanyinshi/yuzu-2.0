// 演示店主只能首次登记场地摘要。原始钥匙留在装机端，服务端配置优先，网页不能换钥匙。
import { z } from 'zod';
import type { AppConfig } from '../config';
import type { Db } from '../db';
import { writeAudit } from '../lib/audit';
import type { Deps, OpContext } from '../lib/context';
import { conflict, notFound } from '../lib/errors';
import { lockOpKey } from '../lib/fences';
import { withTx } from '../lib/tx';
import { parse } from '../lib/validate';

type Site = NonNullable<AppConfig['netcafe']>;
const setting = (store: number) => 'netcafe_demo_pair_' + store;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const pairing = z.object({ storeId: z.number().int().positive(), siteHash: digest }).strict();

export async function pairedHash(db: Db, instance: AppConfig['instance'], site: Site) {
  if (site.siteHash !== null) return digest.safeParse(site.siteHash).data ?? null;
  if (instance !== 'demo') return null;
  const [row] = await db<{ value: unknown }[]>`SELECT value FROM settings WHERE key=${setting(site.storeId)}`;
  return digest.safeParse(row?.value).data ?? null;
}

export async function pairDemo(deps: Deps, site: Site, raw: unknown, ctx: OpContext) {
  if (deps.config.instance !== 'demo' || site.siteHash !== null) throw notFound('仅供默认演示门店首次配对');
  const input = parse(pairing, raw);
  if (input.storeId !== site.storeId) throw conflict('NETCAFE_STORE', '场地文件与当前门店不符');
  return withTx(deps.sql, async (tx) => {
    // 单店仅有一次首次配对，操作编号固定为该店的设置键，原始摘要文件就是可重放的请求。
    await lockOpKey(tx, setting(site.storeId));
    const inserted = await tx`INSERT INTO settings (key, value, updated_at, updated_by)
      SELECT ${setting(site.storeId)}, ${tx.json(input.siteHash)}, now(), ${ctx.actor.id}
      WHERE NOT EXISTS (SELECT 1 FROM netcafe_machines WHERE store_id=${site.storeId})
      ON CONFLICT (key) DO NOTHING RETURNING key`;
    if (inserted.length) {
      await writeAudit(tx, { staffId: ctx.actor.id, ip: ctx.ip, action: 'settings_updated', targetType: 'netcafe_demo_pair', targetId: site.storeId, detail: { paired: true } });
    } else if ((await pairedHash(tx, deps.config.instance, site)) !== input.siteHash) {
      throw conflict('NETCAFE_PAIRED', '门店已有配对记录或已登记电脑，请核对原场地配置');
    }
    return { paired: true };
  });
}
