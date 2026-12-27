import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { restoreAction } from '../src/client/features/netcafe/netcafeOps';
it('待确认记录只接受固定接口、内容和同一编号', () => {
  const key = randomUUID();
  const bind = { key, method: 'POST' as const, url: '/api/admin/netcafe/bind', body: { id: 1, clientKey: key, bindingVersion: 1, spaceId: 2 } };
  expect(restoreAction(bind)).toEqual({ path: 'bind', body: bind.body });
  expect(restoreAction({ ...bind, url: '/api/admin/netcafe/other' })).toBeNull();
  expect(restoreAction({ ...bind, method: 'PUT' })).toBeNull();
  expect(restoreAction({ ...bind, body: { ...bind.body, clientKey: randomUUID() } })).toBeNull();
  expect(restoreAction({ ...bind, body: { ...bind.body, amount: 100 } })).toBeNull();
  const game = {
    ...bind,
    url: '/api/admin/netcafe/games',
    body: { clientKey: key, name: '合成', category: '单机', executable: 'Play/Game.exe', launchArgs: [], version: 0, sortOrder: 0, active: false, recommended: true, cover: '' },
  };
  expect(restoreAction(game)).toEqual({ path: 'games', body: game.body });
  expect(restoreAction({ ...game, body: { ...game.body, executable: '../Game.exe' } })).toBeNull();
  expect(restoreAction({ ...game, body: { ...game.body, launchArgs: ['&other'] } })).toBeNull();
});
