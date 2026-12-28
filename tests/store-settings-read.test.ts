// 重点观察：登录和切店时，模块开关与基础设置来自同一份数据。覆盖值、空值和并发上下文不能串店。
import { expect, it } from 'vitest';
import { buildSessionInfo } from '../src/server/auth/routes';
import type { Actor } from '../src/server/lib/context';
import { runInStore } from '../src/server/lib/store-context';
import { readSettingRows, settingRow } from '../src/server/lib/store-settings';
import { loadMpRules } from '../src/server/modules/mp/rules';
import { businessDate } from '../src/server/modules/frontdesk/common';
import { businessDay, loadSettings } from '../src/server/modules/settings';
import { setup } from './helpers';

it('并发读取本店与分店的会话，设置各读一次。电子菜单依赖餐饮，非按店项只认全公司，下一次立即看到修改', async () => {
  const ctx = await setup();
  try {
    const { sql, config } = ctx;
    const [branch] = await sql<{ id: number }[]>`INSERT INTO stores(code,name,entity_id) VALUES ('FT','测试分店',1) RETURNING id`;
    const id = branch!.id;
    await sql`INSERT INTO settings(key, value) VALUES
      ('room_rules', '{"enabled":true}'),('dining_rules', '{"enabled":true}'),('emenu_rules', '{"enabled":true}'),
      ('technician_rules','{"enabled":false}'),('mp_rules','{"enabled":true}'),('technician_kinds','["合成"]')
      ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`;
    await sql`INSERT INTO store_settings(store_id, key, value) VALUES
      (${id}, 'dining_rules','{"enabled":false}'), (${id}, 'technician_rules','{"enabled":true}'), (${id}, 'mp_rules','{"enabled":false}'),
      (${id}, 'business_day_start_hour','6'), (${id}, 'recharge_spend_pct','20'), (${id}, 'member_form_rules','{"cardDeposit":99}')`;
    async function read(storeId: number) {
      let reads = 0;
      const measured = new Proxy(sql, {
        apply(target, self, args) {
          const [strings] = args;
          if (Array.isArray(strings) && /\bFROM\s+(?:store_)?settings\b/i.test(strings.join(' '))) reads++;
          return Reflect.apply(target, self, args);
        },
      });
      const actor: Actor = { id: ctx.ownerId, role: 'owner', username: 'owner', displayName: '测试', duties: [], mustChangePassword: false, permissions: [], storeId };
      const info = await buildSessionInfo({ sql: measured, config }, actor);
      return { info, reads };
    }
    const [hq, ft] = await Promise.all([read(1), read(id)]);
    expect(hq.info).toMatchObject({ store: { id: 1 }, rooms: true, dining: true, emenu: true, technicians: false, miniProgram: true });
    expect(ft.info).toMatchObject({ store: { id }, storeName: '测试分店', rooms: true, dining: false, emenu: false, technicians: true, miniProgram: true });
    expect(ft.info.rules).toMatchObject({ businessDayStartHour: 6, memberForm: { cardDeposit: 99 }, rechargeSpendPct: null });
    expect(hq.info.rules.memberForm.cardDeposit).toBe(0);
    const { storeName, ...expected } = await runInStore(id, () => loadSettings(sql));
    expect(ft.info.storeName).toBe(storeName);
    expect(ft.info.rules).toEqual(expected);
    await sql`DELETE FROM store_settings WHERE store_id=${id} AND key='dining_rules'`;
    expect((await read(id)).info.emenu).toBe(true);
    expect([hq.reads, ft.reads]).toEqual([1, 1]);
    // 主线只取开关。与顾客小程序公开读取结果逐项比对，缺项、空值与关闭时都不能沿用上次结果。
    for (const value of ['{"enabled":true}', '{"enabled":false}', '{"version":1}', 'null', undefined]) {
      if (value === undefined) await sql`DELETE FROM settings WHERE key='mp_rules'`;
      else await sql`UPDATE settings SET value=${value}::text::jsonb WHERE key='mp_rules'`;
      const current = await read(id);
      expect(current.info.miniProgram).toBe((await loadMpRules(sql)).enabled);
      expect(current.reads).toBe(1);
    }
    await sql`INSERT INTO store_settings (store_id,key,value) VALUES (${id},'room_rules','null')`;
    const first = await runInStore(id, () => readSettingRows(sql, ['room_rules', 'business_hours', 'store_name']));
    await runInStore(id, async () => {
      expect(await settingRow(first, 'room_rules')).toEqual({ value: null });
      expect(await settingRow(first, 'store_name')).toEqual({ value: '测试分店' });
      await expect(settingRow(first, 'dining_rules')).rejects.toThrow(/范围/);
    });
    await expect(settingRow(first, 'room_rules')).rejects.toThrow(/范围/);
  } finally {
    await ctx.close();
  }
});

it('锁内核对营业日只读切日时间，保留分店零点、公司回落、缺省值和事务内即时修改', async () => {
  const ctx = await setup();
  try {
    const { sql } = ctx;
    const at = new Date('2026-01-01T02:00:00Z');
    const deps = { sql, config: { ...ctx.config, timezone: 'UTC' } };
    const [branch] = await sql<{ id: number }[]>`INSERT INTO stores(code,name,entity_id) VALUES ('DY','切日测试',1) RETURNING id`;
    const id = branch!.id;
    await sql.begin(async (tx) => {
      const requests: string[][] = [];
      const measured = new Proxy(tx, {
        apply(target, self, args) {
          if (Array.isArray(args[0]) && /FROM settings/.test(args[0].join(' '))) requests.push(args[1]);
          return Reflect.apply(target, self, args);
        },
      });
      await tx`DELETE FROM settings WHERE key = 'business_day_start_hour'`;
      expect(await businessDate(measured, deps, at)).toBe('2025-12-31');
      await tx`INSERT INTO settings(key,value) VALUES ('business_day_start_hour','2')`;
      expect(await businessDay(measured, deps.config.timezone, at)).toBe('2026-01-01');
      await tx`UPDATE settings SET value='3' WHERE key='business_day_start_hour'`;
      await runInStore(id, async () => {
        expect(await businessDate(measured, deps, at)).toBe('2025-12-31');
        await tx`INSERT INTO store_settings(store_id,key,value) VALUES (${id},'business_day_start_hour','0')`;
        expect(await businessDate(measured, deps, at)).toBe('2026-01-01');
      });
      expect(await businessDate(measured, deps, at)).toBe('2025-12-31');
      expect(requests.map((keys) => keys.length)).toEqual([1, 1, 1, 1, 1]);
      expect(requests.every((keys) => keys[0] === 'business_day_start_hour')).toBe(true);
    });
    expect(await runInStore(id, () => businessDay(sql, deps.config.timezone, at))).toBe('2026-01-01');
    expect(await businessDay(sql, deps.config.timezone, at)).toBe('2025-12-31');
  } finally {
    await ctx.close();
  }
});
