// 网吧 N1 / N2（docs/NETCAFE.md 第 11 节）：即便后台或外壳同时重试，库里也不能串店、串台、重复计启动。
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { runInStore } from '../src/server/lib/store-context';
import { runRollback, setup, type TestContext } from './helpers';

let ctx: TestContext;
let other: number;

beforeAll(async () => {
  ctx = await setup();
  const [store] = await ctx.sql`INSERT INTO stores (code, name, entity_id) VALUES ('NC', '网吧合成二店', 1) RETURNING id`;
  other = Number(store!.id);
});
afterAll(async () => ctx?.close());

it('同店网卡唯一，同台同时绑定只成功一次。跨店也不能占台，解绑后才能换机', async () => {
  const { sql, ownerId } = ctx;
  const [seat] = await sql.begin((tx) => tx`INSERT INTO spaces (code, floor_id, business_type, display_name) VALUES ('NC01', 1, '网吧', '合成机位') RETURNING id`);
  const register = (mac: string) => sql.begin((tx) => tx`INSERT INTO netcafe_machines (mac, hostname) VALUES (${mac}, 'NC01') RETURNING id`);
  const [first] = await register('020000000001');
  const [second] = await register('020000000002');
  const [foreign] = await runInStore(other, () => register('020000000001'));
  await expect(register('020000000001')).rejects.toMatchObject({ code: '23505' });
  await expect(register('FFFFFFFFFFFF')).rejects.toMatchObject({ code: '23514' });
  const bind = (id: number) => sql`UPDATE netcafe_machines SET space_id = ${seat!.id}, bound_at = now(), bound_by = ${ownerId} WHERE id = ${id}`;
  await expect(bind(foreign!.id)).rejects.toMatchObject({ code: '23503' });
  await expect(sql`UPDATE netcafe_machines SET space_id = ${seat!.id} WHERE id = ${first!.id}`).rejects.toMatchObject({ code: '23514' });
  const results = await Promise.allSettled([bind(first!.id), bind(second!.id)]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(results.find((r) => r.status === 'rejected')).toMatchObject({ reason: { code: '23505' } });
  const [before] = await sql`UPDATE netcafe_machines SET space_id = NULL, bound_at = NULL, bound_by = NULL WHERE space_id = ${seat!.id} RETURNING id`;
  const next = before!.id === first!.id ? second!.id : first!.id;
  await bind(next);
  const machines = await sql`SELECT id FROM netcafe_machines WHERE space_id = ${seat!.id}`;
  expect(machines.map((m) => m.id)).toEqual([next]);
});

it('游戏默认不发布，启动记录按门店与操作编号去重，机器和游戏必须同店，已登记的记录不能改删', async () => {
  const { sql } = ctx;
  const machine = () => sql.begin((tx) => tx`INSERT INTO netcafe_machines (mac, hostname) VALUES ('020000000003', 'NC03') RETURNING id`);
  const game = () => sql.begin((tx) => tx`INSERT INTO netcafe_games (name, category, executable) VALUES ('合成游戏', '单机', 'Games/Demo.exe') RETURNING id, active`);
  const [m] = await machine();
  const [g] = await game();
  const [m2] = await runInStore(other, machine);
  const [g2] = await runInStore(other, game);
  expect(g!.active).toBe(false);
  const key = randomUUID();
  const launch = (machineId: number, gameId: number) => sql.begin((tx) => tx`INSERT INTO netcafe_game_launches (machine_id, game_id, launch_key) VALUES (${machineId}, ${gameId}, ${key})`);
  await expect(launch(m2!.id, g!.id)).rejects.toMatchObject({ code: '23503' });
  await expect(launch(m!.id, g2!.id)).rejects.toMatchObject({ code: '23503' });
  await launch(m!.id, g!.id);
  await expect(launch(m!.id, g!.id)).rejects.toMatchObject({ code: '23505' });
  await runInStore(other, () => launch(m2!.id, g2!.id));
  await expect(sql`UPDATE netcafe_game_launches SET launched_at = now() WHERE launch_key = ${key}`).rejects.toMatchObject({ code: 'P0001' });
  await expect(sql`DELETE FROM netcafe_game_launches WHERE launch_key = ${key}`).rejects.toMatchObject({ code: 'P0001' });
  expect(await sql`SELECT store_id FROM netcafe_game_launches WHERE launch_key = ${key}`).toHaveLength(2);
});

it('有资料就拒绝自动回滚，失败后机位表和执行记录都在', async () => {
  await ctx.sql.begin((tx) => tx`INSERT INTO netcafe_machines (mac, hostname) VALUES ('020000000004', 'NC04')`);
  await expect(runRollback(ctx.sql, '1164_netcafe')).rejects.toThrow('拒绝自动回滚');
  expect(await ctx.sql`SELECT id FROM netcafe_machines WHERE hostname = 'NC04'`).toHaveLength(1);
  expect(await ctx.sql`SELECT version FROM schema_migrations WHERE version = '1164_netcafe.sql'`).toHaveLength(1);
});
