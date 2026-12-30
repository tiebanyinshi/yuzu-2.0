import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Station, Refused, type Host, type PendingRequest } from '../netcafe-shell/src/station';
import { allowedFile, settings } from '../netcafe-shell/src/windows';
import { netcafeArguments, netcafeExecutable, type EndRequest, type GameEntry, type NetcafePoll } from '../src/shared/netcafe-games';

const serverTime = '2026-12-27T12:00:00.000Z';
const active = {
  serverTime,
  status: 'active' as const,
  usageId: 7,
  spaceCode: 'NB07',
  tagCode: 'N003',
  minutes: 120,
  openedAt: '2026-12-27T10:00:00.000Z',
  estimate: 3900,
  nextExtraAt: '2026-12-27T12:01:00.000Z',
};
const game: GameEntry = {
  id: 1,
  name: '合成游戏',
  launches: 2,
  cover: '',
  category: '单机',
  recommended: true,
  sortOrder: 0,
  executable: 'Play/Play.exe',
  launchArgs: ['-full'],
  version: 1,
  active: true,
};

function lab() {
  const l = {
    reply: { instance: 'test', timezone: 'Asia/Shanghai', seat: active, bindingVersion: 3, endEnabled: true, tariff: null } as NetcafePoll,
    error: null as Error | null,
    now: 0,
    restarted: 0,
    locked: true,
    saved: null as EndRequest | null,
    reject: false,
    lost: false,
    ended: false,
    ran: 0,
    keys: [] as string[],
    log: [] as string[],
    polls: [] as object[],
    services: [] as object[],
    journal: null as PendingRequest | null,
    archived: [] as PendingRequest[],
  };
  const host: Host = {
    instance: 'test',
    simulation: false,
    report: { hostname: 'NB07', mac: '02:00:00:00:01:07', shellVersion: 'test' },
    now: () => l.now,
    lock: (value) => {
      l.locked = value;
    },
    restart: () => l.restarted++,
    key: randomUUID,
    serviceFile: {
      archive: () => {
        l.archived.push(l.journal!);
        l.journal = null;
      },
      read: () => l.journal,
      write: (value) => {
        l.journal = value;
      },
    },
    read: () => l.saved,
    write: (p) => {
      l.saved = p;
    },
    installed: async (g) => g.id === 1,
    run: async () => {
      l.ran++;
    },
    async post<T>(path: string, body: object): Promise<T> {
      if (l.error) throw l.error;
      switch (path) {
        case 'request':
          l.services.push(body);
          if (l.lost) throw new Error('丢失响应');
          return { id: 1, status: 'waiting' } as T;
        case 'options':
          return { features: ['service'], targets: [], recent: [], offer: { clientKey: randomUUID() } } as T;
        case 'poll':
          l.polls.push(body);
          return l.reply as T;
        case 'games':
        case 'inventory':
          return [game, { ...game, id: 2 }] as T;
        case 'permit':
          if (l.reject) throw new Refused();
          return {} as T;
        case 'launched':
          l.log.push((body as EndRequest).clientKey);
          break;
        case 'end':
          l.keys.push((body as EndRequest).clientKey);
          if (l.lost) throw new Error('超时');
          return { ended: true } as T;
        case 'end-result':
          return { ended: l.ended } as T;
      }
      return {} as T;
    },
  };
  return { l, host, s: new Station(host) };
}
describe('机位外壳不依赖网页决定锁定', () => {
  it('离线不能开台，实例不符不放行，空闲或未绑定不发游戏和客人资料', async () => {
    const { l, s } = lab();
    l.error = new Error();
    await s.poll();
    expect(s.screen().seat).toEqual({ status: 'offline', inUse: false });
    l.error = null;
    l.reply.instance = 'prod';
    await s.poll();
    expect(s.screen().seat.status).toBe('denied');
    l.reply.instance = 'test';
    l.reply.seat = { status: 'unbound', serverTime };
    await s.poll();
    expect(l.locked).toBe(true);
    expect(s.screen().games).toEqual([]);
    await s.end();
    await s.launch(1);
    expect(l.keys).toHaveLength(0);
    expect(l.ran).toBe(0);
  });
  it('预览下机后先等空闲确认，再接下一单，无需重启', async () => {
    const { l, host, s } = lab();
    host.simulation = true;
    await s.poll();
    await s.end();
    l.reply.seat = { ...active, usageId: 8 };
    await s.poll();
    expect(s.screen().seat.status).toBe('ended');
    l.reply.seat = { status: 'locked', spaceCode: 'NB07', serverTime };
    await s.poll();
    expect(s.screen().seat.status).toBe('locked');
    l.reply.seat = { ...active, usageId: 9 };
    await s.poll();
    expect(s.screen().seat.status).toBe('active');
    expect(l.restarted).toBe(0);
  });
  it('活动中断网清掉手牌与菜单，原单可恢复，一换客就锁，倒计时最多重启一次', async () => {
    const { l, s } = lab();
    await s.poll();
    expect(l.locked).toBe(false);
    expect(s.screen().seat).toMatchObject({ tagCode: active.tagCode });
    l.error = new Error();
    await s.poll();
    expect(l.locked).toBe(false);
    expect(s.screen().seat).toEqual({ status: 'offline', inUse: true });
    expect(JSON.stringify(s.screen())).not.toContain(active.tagCode);
    await s.end();
    await s.launch(1);
    expect(l.ran).toBe(0);
    l.error = null;
    await s.poll();
    expect(s.screen().seat.status).toBe('active');
    l.reply.seat = { ...active, usageId: 9 };
    await s.poll();
    expect(s.screen().seat).toEqual({ status: 'ended', remaining: 30 });
    expect(l.locked).toBe(true);
    l.now = 29999;
    s.tick();
    expect(l.restarted).toBe(0);
    l.now++;
    s.tick();
    s.tick();
    expect(l.restarted).toBe(1);
    await s.poll();
    expect(s.screen().seat.status).toBe('ended');
  });
  it('下机超时先查回，再提用同一编号，不能带到下一位', async () => {
    const { l, s } = lab();
    await s.poll();
    l.lost = true;
    await s.end();
    expect(s.screen().pending).toBe(true);
    await s.poll();
    expect(l.keys).toHaveLength(1);
    await s.end();
    expect(l.keys[0]).toBe(l.keys[1]);
    expect(l.keys[0]).toBeTruthy();
    l.ended = true;
    await s.poll();
    expect(l.saved).toBeNull();
    expect(s.screen().seat.status).toBe('ended');
    expect(l.locked).toBe(true);
  });
  it('写不下请求就不提交，正式拒绝与断线区别处理', async () => {
    const { host, l, s } = lab();
    host.write = () => {};
    await s.poll();
    await s.end();
    expect(l.keys).toHaveLength(0);
    l.error = new Refused();
    await s.poll();
    expect(l.locked).toBe(true);
  });
  it('只显示装过的游戏，网页拿不到路径或参数，启动前重验，启动成功才计数', async () => {
    const { s, l } = lab();
    await s.poll();
    await s.poll();
    expect(l.polls[1]).toMatchObject({ installed: [1] });
    expect(s.screen().games.map((g) => g.id)).toEqual([1]);
    const menu = s.screen().menuVersion;
    expect(s.screen(menu).games).toBeNull();
    expect(s.screen('bad').games).toEqual(s.screen().games);
    expect(JSON.stringify(s.screen())).not.toMatch(/usageId|launchArgs|Play.exe|executable/);
    await s.launch(2);
    expect(l.ran).toBe(0);
    l.reject = true;
    await s.launch(1);
    expect(l.ran).toBe(0);
    expect(l.log).toHaveLength(0);
    l.reject = false;
    l.now = 2000;
    await s.launch(1);
    await s.launch(1);
    expect(l.ran).toBe(1);
    expect(l.log).toHaveLength(1);
    await s.poll();
    expect(s.screen(menu).games).toEqual(s.screen().games);
    l.error = new Error('offline');
    await s.poll();
    expect(s.screen(menu).games).toEqual([]);
  });
  it('模拟启动不运行程序也不报数', async () => {
    const { host, l, s } = lab();
    host.simulation = true;
    await s.poll();
    await s.launch(1);
    expect(l.ran).toBe(0);
    expect(l.log).toHaveLength(0);
    expect(s.screen().autoRestart).toBe(false);
    await s.end();
    l.now += 31000;
    s.tick();
    expect(l.restarted).toBe(0);
    expect(l.locked).toBe(true);
  });
});

it('程序路径不能逃出只读游戏盘，参数拒绝命令或脚本，配置只许隔离联测', () => {
  for (const bad of [
    '../a.exe',
    'Game/a.bat',
    'aux/a.exe',
    'Game/CMD.exe',
    'Game/con.exe',
    'Game/../a.exe',
    'D:/Game/a.exe',
    'Game/a.exe:cmd',
    'Game//a.exe',
    'Game/. /a.exe',
    'Game/\\evil.exe',
    'Game/a\n.exe',
  ])
    expect(netcafeExecutable(bad)).toBe(false);
  expect(netcafeExecutable('我的游戏/Play 2.exe')).toBe(true);
  expect(netcafeArguments(['--windowed', '中文'])).toBe(true);
  expect(netcafeArguments(['-windowed & dir'])).toBe(false);
  const root = 'D:\\Games';
  expect(allowedFile(root, game.executable, 'd:\\games\\play\\play.exe')).toBe(true);
  expect(allowedFile(root, game.executable, 'd:\\Games2\\Play\\Play.exe')).toBe(false);
  const config = {
    origin: 'https://test.invalid',
    instance: 'test',
    mac: '02:00:00:00:00:01',
    mode: 'simulate',
    gamesRoot: root,
    siteKey: 'a'.repeat(64),
    deviceKey: 'b'.repeat(64),
    startDesktop: false,
    reboot: false,
  } as const;
  expect(settings(config)).toEqual(config);
  expect(() => settings({ ...config, reboot: true })).toThrow();
  expect(() => settings({ ...config, origin: 'http://test.invalid' })).toThrow();
});

it('停用的机位请求只归档，不能重发或挡住其他服务', async () => {
  const { l, s } = lab();
  l.reply.services = true;
  await s.poll();
  const { offer } = await s.options();
  l.journal = { offer, body: { kind: 'food' }, usageId: 7, bindingVersion: 3 } as unknown as PendingRequest;
  expect(await s.request(null)).toContain('停用');
  expect((await s.options()).pending).toBeUndefined();
  expect(l.services).toHaveLength(0);
  expect(l.archived).toHaveLength(1);
  expect(l.journal).toBeNull();
});

it('客机服务使用本机保存的原请求重试，换客不能重发旧请求，锁屏后才回交接号', async () => {
  const { l, s } = lab();
  await s.poll();
  await expect(s.options()).rejects.toThrow();
  l.reply.services = true;
  await s.poll();
  const { offer } = await s.options();
  expect(await s.request({ offer: { clientKey: randomUUID() }, body: { kind: 'service', category: '清洁' } })).toContain('重新选择');
  l.lost = true;
  expect(await s.request({ offer, body: { kind: 'service', category: '清洁' } })).toContain('原样重试');
  expect((await s.options()).pending).toBe(true);
  expect(await s.request({ offer, body: { kind: 'service', category: '清洁' } })).toContain('原样重试');
  expect(l.services).toHaveLength(1);
  l.lost = false;
  const saved = l.journal;
  l.error = new Refused();
  expect(await s.request(null)).toContain('待确认');
  expect(l.journal).toEqual(saved);
  l.error = null;
  const retry = await s.options();
  expect(retry.pending).toBe(true);
  expect(await s.request({ offer: retry.offer, body: { kind: 'service', category: '清洁' } })).toContain('原样重试');
  expect(await s.request(null)).toContain('已送达');
  expect(l.services[1]).toEqual(l.services[0]);
  expect(l.journal).toBeNull();
  l.lost = true;
  await s.request({ offer: (await s.options()).offer, body: { kind: 'service', category: '清洁' } });
  expect(l.journal).not.toBeNull();
  l.reply.handoff = 88;
  l.reply.transferHold = 'source';
  l.reply.seat = { status: 'maintenance', serverTime, spaceCode: 'NB07' };
  await s.poll();
  expect(l.locked).toBe(true);
  expect(s.screen().transferHold).toBe('source');
  expect(l.polls.at(-1)).not.toHaveProperty('lockedTransfer');
  await s.poll();
  expect(l.polls.at(-1)).toMatchObject({ state: 'restarting', lockedTransfer: 88 });
  const outstanding = l.journal;
  const next = new Station({
    ...lab().host,
    read: () => null,
    serviceFile: {
      archive: () => {
        l.archived.push(l.journal!);
        l.journal = null;
      },
      read: () => l.journal,
      write: (value) => {
        l.journal = value;
      },
    },
    post: async <T>(path: string) => (path === 'poll' ? { ...l.reply, seat: { ...active, usageId: 88 } } : path === 'options' ? { offer: { clientKey: randomUUID() } } : []) as T,
  });
  await next.poll();
  expect(await next.request(null)).toContain('变化');
  expect((await next.options()).pending).toBeUndefined();
  expect(l.archived).toEqual([outstanding]);
  expect(l.journal).toBeNull();
});
