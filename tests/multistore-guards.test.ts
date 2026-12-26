// 多门店防护（8.1.52，后端评估 docs/BACKEND_REVIEW_V8148.md 第 7 节）：挂的门店都停用了的账号不再落到本店——
// 登录拒绝 NO_STORE，已有的会话当作没登录；门店重新启用后照常。
// 门店定在登录那一刻（MD23，店主 2026-12-25 已定，与员工小程序 SP09 同一条）：同一个账号在别处换门店，这一处不跟着变。
import { afterAll, beforeAll, expect } from 'vitest';
import { test } from './steps';
import { createSession, hashSessionToken } from '../src/server/auth/session';
import { createStaff } from '../src/server/modules/staff';
import { api, login, PASSWORD, setup, type TestContext } from './helpers';

let ctx: TestContext;
beforeAll(async () => {
  ctx = await setup();
});
afterAll(async () => ctx?.close());

test('挂的门店都停用了', async ({ step }) => {
  await step('登录拒绝、已有会话失效；门店重新启用后照常', async () => {
    const [b] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES ('NS2', '乙店', 1) RETURNING id`;
    const id = await createStaff(ctx.sql, { username: 'bonly', displayName: '乙店店员', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${id}, ${b!.id})`;
    const cookie = await login(ctx.app, 'bonly');
    expect((await api(ctx.app, cookie, 'GET', '/api/auth/me')).status).toBe(200);

    await ctx.sql`UPDATE stores SET active = false WHERE id = ${b!.id}`;
    expect((await api(ctx.app, cookie, 'GET', '/api/auth/me')).status).toBe(401);
    const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'bonly', password: PASSWORD } });
    expect(res.statusCode).toBe(403);
    expect(res.json().error.code).toBe('NO_STORE');
    const [audit] = await ctx.sql<{ detail: { reason: string } }[]>`SELECT detail FROM audit_logs WHERE action = 'login_failed' ORDER BY id DESC LIMIT 1`;
    expect(audit!.detail.reason).toBe('no_store');

    await ctx.sql`UPDATE stores SET active = true WHERE id = ${b!.id}`;
    expect((await api(ctx.app, cookie, 'GET', '/api/auth/me')).status).toBe(200);
  });
  await step('没挂任何门店的照旧按本店算（单店时与以往一样）', async () => {
    await createStaff(ctx.sql, { username: 'nostore', displayName: '没挂门店', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const cookie = await login(ctx.app, 'nostore');
    expect((await api(ctx.app, cookie, 'GET', '/api/auth/me')).status).toBe(200);
  });
});

test('门店定在登录那一刻', async ({ step }) => {
  const addStore = async (code: string, name: string) => {
    const [row] = await ctx.sql<{ id: number }[]>`INSERT INTO stores (code, name, entity_id) VALUES (${code}, ${name}, 1) RETURNING id`;
    return row!.id;
  };
  const two = await addStore('PIN2', '合成二店');
  const three = await addStore('PIN3', '合成三店');
  const id = await createStaff(ctx.sql, { username: 'pinned', displayName: '合成两处登录', role: 'clerk', password: PASSWORD, mustChangePassword: false });
  for (const storeId of [1, two, three]) await ctx.sql`INSERT INTO staff_stores (staff_id, store_id) VALUES (${id}, ${storeId})`;

  const hashOf = (cookie: string) => hashSessionToken(cookie.replace('yuzu_sid=', ''));
  const me = (cookie: string) => api(ctx.app, cookie, 'GET', '/api/auth/me');
  /** 这一处登录现在在哪家店（页面显示、写入都按它） */
  const storeOf = async (cookie: string) => (await me(cookie)).body.store.id as number;
  /** 会话里记着的门店 */
  const rowOf = async (cookie: string) => (await ctx.sql<{ storeId: number | null }[]>`SELECT store_id FROM sessions WHERE token_hash = ${hashOf(cookie)}`)[0]?.storeId;
  const go = async (cookie: string, storeId: number) => expect((await api(ctx.app, cookie, 'POST', '/api/auth/store', { storeId })).status).toBe(200);
  /** 升级前就登录着的会话没记门店 */
  const unpin = (cookie: string) => ctx.sql`UPDATE sessions SET store_id = NULL WHERE token_hash = ${hashOf(cookie)}`;
  /** 别的事务先改了、还没提交；请求排到它的锁后面再提交 */
  const behindLock = async <T>(change: (tx: TestContext['sql']) => Promise<unknown>, send: () => Promise<T>): Promise<T> => {
    const conn = await ctx.sql.reserve();
    try {
      await conn.unsafe('BEGIN');
      await change(conn as unknown as TestContext['sql']);
      const pending = send();
      for (let i = 0; ; i++) {
        const [w] = await ctx.sql<{ n: number }[]>`
          SELECT count(*)::int AS n FROM pg_stat_activity
          WHERE datname = current_database() AND wait_event_type = 'Lock' AND query ILIKE '%sessions%'`;
        if (w!.n >= 1) break;
        if (i > 200) throw new Error('这次请求没有排到会话的锁后面');
        await new Promise((r) => setTimeout(r, 25));
      }
      await conn.unsafe('COMMIT');
      return await pending;
    } catch (error) {
      await conn.unsafe('ROLLBACK');
      throw error;
    } finally {
      conn.release();
    }
  };

  const a = await login(ctx.app, 'pinned');
  const b = await login(ctx.app, 'pinned');

  await step('一处换店，另一处不跟着变', async () => {
    expect([await storeOf(a), await storeOf(b)]).toEqual([1, 1]);
    await go(a, two);
    expect([await storeOf(a), await storeOf(b)]).toEqual([two, 1]);
    expect([await rowOf(a), await rowOf(b)]).toEqual([two, 1]);
  });
  await step('新登录进最近用过的那家：登录回复、之后的请求、会话里记的是同一家', async () => {
    const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'pinned', password: PASSWORD } });
    const cookie = `yuzu_sid=${res.cookies.find((c) => c.name === 'yuzu_sid')!.value}`;
    expect([res.json().store.id, await storeOf(cookie), await rowOf(cookie)]).toEqual([two, two, two]);
    // 建会话那一刻就定了，不等第一次请求（员工小程序、演示准备也走这一处）
    expect(await rowOf(await createSession(ctx.sql, id, 1, {}))).toBe(two);
  });
  await step('升级前就登录着的：第一次请求时定住，不用重新登录；几个请求同时来也只定一家', async () => {
    await unpin(b);
    const replies = await Promise.all(Array.from({ length: 8 }, () => me(b)));
    expect(replies.map((r) => [r.status, r.body.store?.id])).toEqual(Array.from({ length: 8 }, () => [200, two]));
    await go(a, 1);
    expect([await storeOf(b), await rowOf(b)]).toEqual([two, two]);
  });
  await step('补写正好撞上换店：换店的算数，这一次请求也按换到的那家', async () => {
    await unpin(b);
    const reply = await behindLock(
      (tx) => tx`UPDATE sessions SET store_id = ${three} WHERE token_hash = ${hashOf(b)}`,
      () => me(b),
    );
    expect([reply.status, reply.body.store.id, await rowOf(b)]).toEqual([200, three, three]);
  });
  await step('定住的门店停用了、不再挂着了：改进能进的第一家并重新定住，恢复以后不自己跳回去', async () => {
    await ctx.sql`UPDATE stores SET active = false WHERE id = ${three}`;
    expect(await storeOf(b)).toBe(1);
    await go(a, two);
    expect([await storeOf(b), await rowOf(b)]).toEqual([1, 1]);
    await ctx.sql`UPDATE stores SET active = true WHERE id = ${three}`;
    expect(await storeOf(b)).toBe(1);
    await ctx.sql`DELETE FROM staff_stores WHERE staff_id = ${id} AND store_id = 1`;
    expect([await storeOf(b), await rowOf(b)]).toEqual([two, two]);
  });
  await step('补写正好撞上退出登录：这一次照常回，会话不会活过来', async () => {
    await unpin(b);
    const reply = await behindLock(
      (tx) => tx`DELETE FROM sessions WHERE token_hash = ${hashOf(b)}`,
      () => me(b),
    );
    expect([reply.status, reply.body.store.id]).toEqual([200, two]);
    expect(await rowOf(b)).toBeUndefined();
    expect((await me(b)).status).toBe(401);
  });
  await step('登录核对完密码、账号刚好停用：不算登录成功，不发 Cookie', async () => {
    const gone = await createStaff(ctx.sql, { username: 'pingone', displayName: '合成刚停用', role: 'clerk', password: PASSWORD, mustChangePassword: false });
    const reply = await behindLock(
      async (tx) => {
        await tx`SELECT 1 FROM staff WHERE id = ${gone} FOR UPDATE`;
        await tx`UPDATE staff SET active = false WHERE id = ${gone}`;
      },
      async () => ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username: 'pingone', password: PASSWORD } }),
    );
    expect([reply.statusCode, reply.cookies.length]).toEqual([401, 0]);
  });
  await step('只有一家店能进的：照旧进这一家', async () => {
    expect([await storeOf(ctx.clerk), await rowOf(ctx.clerk)]).toEqual([1, 1]);
  });
  await step('登录回复与之后每次请求读到的是同一份（要改密码、要选岗位、微调过权限的都一样）', async () => {
    await createStaff(ctx.sql, { username: 'pinnew', displayName: '合成新账号', role: 'clerk', password: PASSWORD, mustChangePassword: true });
    await createStaff(ctx.sql, {
      username: 'pinadj',
      displayName: '合成微调',
      role: 'clerk',
      position: 'front.staff',
      permissionAdjust: { add: ['catalog.manage'], remove: [] },
      password: PASSWORD,
      mustChangePassword: false,
    });
    const old = await createStaff(ctx.sql, { username: 'pinold', displayName: '合成老账号', role: 'clerk', duties: ['stock'], password: PASSWORD, mustChangePassword: false });
    await ctx.sql`UPDATE staff SET needs_position = true WHERE id = ${old}`;
    const flags: Record<string, [boolean, boolean, boolean]> = {};
    for (const username of ['pinnew', 'pinadj', 'pinold', 'pinned']) {
      const res = await ctx.app.inject({ method: 'POST', url: '/api/auth/login', payload: { username, password: PASSWORD } });
      const cookie = `yuzu_sid=${res.cookies.find((c) => c.name === 'yuzu_sid')!.value}`;
      expect(res.json(), username).toEqual((await me(cookie)).body);
      const { staff, permissions } = res.json();
      flags[username] = [staff.mustChangePassword, staff.needsPosition, permissions.includes('catalog.manage')];
    }
    expect(flags).toEqual({ pinnew: [true, false, false], pinadj: [false, false, true], pinold: [false, true, false], pinned: [false, false, false] });
  });
});
