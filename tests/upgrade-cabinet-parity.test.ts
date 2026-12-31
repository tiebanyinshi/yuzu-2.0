// 迁移 1191（前台发卡台手牌锁柜上下柜口径调整，店主 2026-12-30 CQ11 改定）：
//   · 全公司（settings）与门店单独设（store_settings）的 frontdesk_rules 里存着 even_upper / none / null 的一律切为 odd_upper，其余字段原样保留；
//   · 没存 cabinetParity 的门店行不动（读规则时按新默认 odd_upper）；
//   · 男女宾 A、B、C、D 四个普通柜区原单张显式设过 upper / lower 的手牌清回 NULL（改按单号上柜、双号下柜推导），
//     手工设为 full（通柜）的特例、VIP 柜、非 A/B/C/D 区普通柜与离场占位牌全部保留不动；
//   · 重复执行幂等，回滚脚本只撤迁移记录，可再升级回来。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { cabinetTierOf, type CabinetTier, type TagKind } from '../src/shared/frontdesk';
import { migrate } from '../src/server/migrate';
import { runInStore } from '../src/server/lib/store-context';
import { loadFrontdeskRules } from '../src/server/modules/frontdesk/common';
import { migrationsFrom, schemaBefore, upgradeSql } from './helpers';

const FILE = '1191_cabinet_parity_odd_upper.sql';
const DOWN = '1191_cabinet_parity_odd_upper.down.sql';
const sql = upgradeSql();

describe('迁移 1191 · 发卡台手牌锁柜单号上柜、双号下柜', () => {
  it('同步全公司与各店旧配置，清空男女宾 A/B/C/D 普通柜原上下柜单张覆盖并保留通柜特例与 VIP 柜；重跑幂等、可回滚再升级', async () => {
    await schemaBefore(sql, FILE);

    // 全公司前台规则原为「双号上柜、单号下柜」
    await sql`UPDATE settings SET value = ${sql.json({ selfVoidMinutes: 15, cabinetParity: 'even_upper', bigChangeCents: 30000 })} WHERE key = 'frontdesk_rules'`;
    const store = async (code: string) =>
      Number((await sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES (${code}, ${`分店${code}`}, (SELECT min(id) FROM legal_entities)) RETURNING id`)[0]!.id);
    const sEven = await store('CP1');
    const sNone = await store('CP2');
    const sOdd = await store('CP3');
    const sUnset = await store('CP4');
    const sNull = await store('CP5');
    await sql`INSERT INTO store_settings (store_id, key, value) VALUES
      (${sEven}, 'frontdesk_rules', ${sql.json({ cabinetParity: 'even_upper', roundOff: 'jiao' })}),
      (${sNone}, 'frontdesk_rules', ${sql.json({ cabinetParity: 'none' })}),
      (${sOdd}, 'frontdesk_rules', ${sql.json({ cabinetParity: 'odd_upper' })}),
      (${sUnset}, 'frontdesk_rules', ${sql.json({ serviceFeeBp: 1000 })}),
      (${sNull}, 'frontdesk_rules', ${sql.json({ cabinetParity: null })})`;

    // 准备覆盖各区域、性别、柜型与特例的手牌
    const addTag = async (r: { code: string; zone: 'male' | 'female'; kind?: TagKind; vipLevel?: number | null; cabinetTier: CabinetTier | null; storeId?: number }) => {
      const [row] = await sql<{ id: number }[]>`
        INSERT INTO hand_tags (code, zone, kind, vip_level, cabinet_tier, store_id)
        VALUES (${r.code}, ${r.zone}, ${r.kind ?? 'normal'}, ${r.vipLevel ?? null}, ${r.cabinetTier}, ${r.storeId ?? 1})
        RETURNING id`;
      return Number(row!.id);
    };

    // 男女宾 A/B/C/D 四个区普通柜：模拟原按旧规则（单下双上）写死过的上下柜
    const abcdCleared: { code: string; zone: 'male' | 'female'; tier: 'upper' | 'lower' }[] = [
      { code: 'A8061', zone: 'male', tier: 'lower' },
      { code: 'A8060', zone: 'male', tier: 'upper' },
      { code: 'B8187', zone: 'male', tier: 'lower' },
      { code: 'B8186', zone: 'male', tier: 'upper' },
      { code: 'C8301', zone: 'male', tier: 'lower' },
      { code: 'C8300', zone: 'male', tier: 'upper' },
      { code: 'D8401', zone: 'male', tier: 'lower' },
      { code: 'D8400', zone: 'male', tier: 'upper' },
      { code: 'A6001', zone: 'female', tier: 'lower' },
      { code: 'A6002', zone: 'female', tier: 'upper' },
      { code: 'B6215', zone: 'female', tier: 'lower' },
      { code: 'B6216', zone: 'female', tier: 'upper' },
      { code: 'C6291', zone: 'female', tier: 'lower' },
      { code: 'C6290', zone: 'female', tier: 'upper' },
      { code: 'D6751', zone: 'female', tier: 'lower' },
      { code: 'D6750', zone: 'female', tier: 'upper' },
    ];
    let a8061Id = 0;
    for (const item of abcdCleared) {
      const id = await addTag({ code: item.code, zone: item.zone, cabinetTier: item.tier });
      if (item.code === 'A8061') a8061Id = id;
    }
    // 分店里的 A 区普通柜也应一并清回按规则推导
    await addTag({ code: 'A8065', zone: 'male', cabinetTier: 'lower', storeId: sEven });

    // 手工设为通柜（full）的 A/B 区普通柜特例：必须保留
    await addTag({ code: 'A8099', zone: 'male', cabinetTier: 'full' });
    await addTag({ code: 'B6220', zone: 'female', cabinetTier: 'full' });
    // VIP 柜：无论显式设为 upper / full 还是 null，均不动
    await addTag({ code: '8001', zone: 'male', kind: 'vip', vipLevel: 1, cabinetTier: 'upper' });
    await addTag({ code: '9001', zone: 'female', kind: 'vip', vipLevel: 2, cabinetTier: 'full' });
    await addTag({ code: '9002', zone: 'female', kind: 'vip', vipLevel: 2, cabinetTier: null });
    // 非 A/B/C/D 区的普通柜（如 E 区、双字母前缀 AB）：不动
    await addTag({ code: 'E8001', zone: 'male', cabinetTier: 'lower' });
    await addTag({ code: 'AB101', zone: 'female', cabinetTier: 'upper' });
    // 离场占位牌：不动
    await sql`
      INSERT INTO hand_tags (code, zone, kind, vip_level, cabinet_tier, active, deleted_at, placeholder_of, store_id)
      VALUES ('A8061离', 'male', 'normal', NULL, 'lower', false, now(), ${a8061Id}, 1)`;

    expect(await migrate(sql)).toEqual(migrationsFrom(FILE));

    const readRules = async () => ({
      global: (await sql<{ value: unknown }[]>`SELECT value FROM settings WHERE key = 'frontdesk_rules'`)[0]!.value,
      stores: (await sql<{ storeId: number; value: unknown }[]>`SELECT store_id, value FROM store_settings WHERE key = 'frontdesk_rules' ORDER BY store_id`).map((r) => [Number(r.storeId), r.value]),
    });
    const afterRules = await readRules();
    expect(afterRules.global).toEqual({ selfVoidMinutes: 15, cabinetParity: 'odd_upper', bigChangeCents: 30000 });
    expect(afterRules.stores).toEqual([
      [sEven, { cabinetParity: 'odd_upper', roundOff: 'jiao' }],
      [sNone, { cabinetParity: 'odd_upper' }],
      [sOdd, { cabinetParity: 'odd_upper' }],
      [sUnset, { serviceFeeBp: 1000 }],
      [sNull, { cabinetParity: 'odd_upper' }],
    ]);
    // 没存 cabinetParity 的分店，读规则走新默认 odd_upper
    const unsetLoaded = await runInStore(sUnset, () => loadFrontdeskRules(sql));
    expect(unsetLoaded.cabinetParity).toBe('odd_upper');

    const readTags = async () =>
      new Map(
        (await sql<{ code: string; kind: TagKind; cabinetTier: CabinetTier | null; storeId: number }[]>`SELECT code, kind, cabinet_tier, store_id FROM hand_tags ORDER BY id`).map((r) => [
          `${r.storeId}:${r.code}`,
          { kind: r.kind, cabinetTier: r.cabinetTier },
        ]),
      );
    const afterTags = await readTags();
    // 男女宾 A/B/C/D 四区原设过 upper/lower 的普通柜全部清回 NULL，并按 odd_upper 推导为单上双下
    for (const item of abcdCleared) {
      const row = afterTags.get(`1:${item.code}`)!;
      expect(row.cabinetTier, item.code).toBeNull();
      const expected = Number(item.code.slice(-1)) % 2 === 1 ? 'upper' : 'lower';
      expect(cabinetTierOf({ code: item.code, kind: row.kind, cabinetTier: row.cabinetTier }, 'odd_upper'), item.code).toBe(expected);
    }
    expect(afterTags.get(`${sEven}:A8065`)!.cabinetTier).toBeNull();
    // 通柜特例、VIP 柜、非 ABCD 区与离场占位牌全部保留原样
    expect(afterTags.get('1:A8099')!.cabinetTier).toBe('full');
    expect(afterTags.get('1:B6220')!.cabinetTier).toBe('full');
    expect(afterTags.get('1:8001')!.cabinetTier).toBe('upper');
    expect(afterTags.get('1:9001')!.cabinetTier).toBe('full');
    expect(afterTags.get('1:9002')!.cabinetTier).toBeNull();
    expect(cabinetTierOf({ code: '9002', kind: 'vip', cabinetTier: null }, 'odd_upper')).toBe('full');
    expect(afterTags.get('1:E8001')!.cabinetTier).toBe('lower');
    expect(afterTags.get('1:AB101')!.cabinetTier).toBe('upper');
    expect(afterTags.get('1:A8061离')!.cabinetTier).toBe('lower');

    // 再跑一次完全幂等（连 updated_at 也不动）
    const stamps = async () => ({
      s: (await sql<{ at: string }[]>`SELECT updated_at::text AS at FROM settings WHERE key = 'frontdesk_rules'`)[0]!.at,
      ss: (await sql<{ storeId: number; at: string }[]>`SELECT store_id, updated_at::text AS at FROM store_settings WHERE key = 'frontdesk_rules' ORDER BY store_id`).map(
        (r) => `${r.storeId}@${r.at}`,
      ),
      ht: (await sql<{ id: number; at: string }[]>`SELECT id, updated_at::text AS at FROM hand_tags ORDER BY id`).map((r) => `${r.id}@${r.at}`),
    });
    const beforeRerun = await stamps();
    await sql.unsafe(readFileSync(new URL(`../src/server/migrations/${FILE}`, import.meta.url), 'utf8'));
    expect(await stamps()).toEqual(beforeRerun);
    expect(await readRules()).toEqual(afterRules);
    expect(await readTags()).toEqual(afterTags);

    // 回滚脚本只移除迁移记录，能再次升级回来
    await sql.unsafe(readFileSync(new URL(`../docs/rollback/${DOWN}`, import.meta.url), 'utf8'));
    expect(await sql`SELECT version FROM schema_migrations WHERE version = ${FILE}`).toEqual([]);
    expect(await migrate(sql)).toEqual([FILE]);
  });
});
