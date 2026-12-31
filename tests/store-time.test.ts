// 门店的日期、钟点按门店时区与门店系统的钟（店主 2026-12-15「饭卡码一个都刷不上」之后，docs/CONVENTIONS.md 第 7 节；skill yuzu-time）：
// 用例进程固定在 UTC（tests/app-only-env.ts），门店时区（上海）与进程时区不同，按进程时区算的写法在这里会算错。
import { afterEach, describe, expect, it, vi } from 'vitest';
import { test } from './steps';
import { calendarDateOf, clockTextOf, DEFAULT_STORE_TIMEZONE, isValidTimeZone, offsetTextOf, zonedParts, zonedTime } from '../src/shared/business-date';
import { loadTimeZone } from '../src/server/lib/dates';
import { clockSkewText, localClockSkewMs, noteServerTime } from '../src/client/lib/serverClock';
import { bookingStartsAt, parseStoreWall, storeMinuteOfDay, storeToday, storeWallValue } from '../src/client/lib/storeTime';
import { displayTimeZone, formatClock, formatDate, formatDateTime, formatFullDateTime, formatRecent, formatTime, setDisplayTimeZone } from '../src/client/lib/utils';
import { TEST_PROCESS_TZ } from './app-only-env';

const SH = 'Asia/Shanghai';
// 2026-12-15 01:30 北京时间 = 2026-12-14 17:30 UTC：UTC 的日子还是 14 号
const EARLY = Date.parse('2026-12-14T17:30:00Z');

describe('用例进程的时区', () => {
  it('固定在 UTC（两份 vitest 配置加载时设好，分出去的进程都继承），和 CI 一样', () => {
    expect(TEST_PROCESS_TZ).toBe('UTC');
    expect(Intl.DateTimeFormat().resolvedOptions().timeZone).toBe('UTC');
    expect(new Date(EARLY).getTimezoneOffset()).toBe(0);
  });
});

describe('门店时区的日子与钟点（@shared/business-date）', () => {
  test('跨日、跨年和默认时区', async ({ step }) => {
    await step('北京时间凌晨 1 点半：门店是 15 号，UTC 的日子是 14 号', () => {
      expect(calendarDateOf(EARLY, SH)).toBe('2026-12-15');
      expect(new Date(EARLY).toISOString().slice(0, 10)).toBe('2026-12-14');
      expect(clockTextOf(EARLY, SH)).toBe('01:30');
      expect(zonedParts(EARLY, SH)).toEqual({ year: 2026, month: 12, day: 15, hour: 1, minute: 30, second: 0, weekday: 2 });
    });
    await step('门店时区里某天几点是哪一刻；跨年、别的时区照算', () => {
      expect(zonedTime('2026-12-15', 7, 30, SH).toISOString()).toBe('2026-12-14T23:30:00.000Z');
      expect(zonedTime('2027-01-01', 0, 0, SH).toISOString()).toBe('2026-12-31T16:00:00.000Z');
      expect(zonedTime('2026-12-15', 7, 30, 'Etc/GMT+5').toISOString()).toBe('2026-12-15T12:30:00.000Z');
      expect(offsetTextOf(EARLY, SH)).toBe('+08:00');
      expect(offsetTextOf(EARLY, 'Etc/GMT+5')).toBe('-05:00');
    });
    await step('时区名认不认得；缺省是上海', () => {
      expect(DEFAULT_STORE_TIMEZONE).toBe(SH);
      expect(isValidTimeZone(SH)).toBe(true);
      expect(isValidTimeZone('Etc/GMT-8')).toBe(true);
      expect(isValidTimeZone('Asia/Shanghia')).toBe(false);
      expect(isValidTimeZone('')).toBe(false);
    });
  });
});

describe('APP_TIMEZONE（src/server/lib/dates.ts，config 启动时调用）', () => {
  it('不写为上海；写对的照用；写错的启动时就拦下，不等营业中第一次算日子才报错', () => {
    expect(loadTimeZone(undefined)).toBe(SH);
    expect(loadTimeZone('  ')).toBe(SH);
    expect(loadTimeZone('Etc/GMT-8')).toBe('Etc/GMT-8');
    expect(() => loadTimeZone('Beijing')).toThrow(/APP_TIMEZONE/);
    expect(() => loadTimeZone('+08:00')).toThrow(/Etc\/GMT-8/);
  });
});

describe('页面的门店时间（lib/storeTime、lib/serverClock）', () => {
  test('输入与当前日期采用门店系统的时间', async ({ step }) => {
    await step('按门店时区：输入框的「YYYY-MM-DDTHH:MM」来回换算，和这台设备的时区无关', () => {
      expect(displayTimeZone()).toBe(SH);
      expect(parseStoreWall('2026-12-15T01:30')?.toISOString()).toBe('2026-12-14T17:30:00.000Z');
      expect(parseStoreWall('2026-12-15T01:30:15')?.toISOString()).toBe('2026-12-14T17:30:15.000Z');
      expect(parseStoreWall('2026-12-15')).toBeNull();
      expect(storeWallValue(EARLY)).toBe('2026-12-15T01:30');
      expect(storeMinuteOfDay(EARLY)).toBe(90);
      // 登录后换成会话里的门店时区，跟着换
      setDisplayTimeZone('Etc/GMT+5');
      try {
        expect(storeWallValue(EARLY)).toBe('2026-12-14T12:30');
      } finally {
        setDisplayTimeZone(SH);
      }
    });
    await step('页面显示的钟点按门店时区：毫秒数、Date、接口给的字符串都一样，零点写 00（#649）', () => {
      const midnight = Date.parse('2026-12-14T16:00:05Z'); // 北京时间 15 号 00:00:05，UTC 还是 14 号
      expect(formatTime(EARLY)).toBe('01:30');
      expect(formatTime(new Date(EARLY))).toBe('01:30');
      expect(formatTime(new Date(EARLY).toISOString())).toBe('01:30');
      expect(formatDateTime(EARLY)).toBe('12/15 01:30');
      expect(formatDate(EARLY)).toBe('2026/12/15');
      const beforeMidnight = Date.parse('2026-12-14T15:59:00Z');
      expect(formatRecent(beforeMidnight, EARLY)).toBe('12/14 23:59');
      expect(formatRecent(midnight, EARLY)).toBe('00:00');
      expect(formatClock(midnight)).toBe('00:00:05');
      expect(formatFullDateTime(midnight)).toBe('2026/12/15 00:00:05');
      // 登录后换成会话里的门店时区，跟着换
      setDisplayTimeZone('Etc/GMT+5');
      try {
        expect(formatDateTime(EARLY)).toBe('12/14 12:30');
        expect(formatRecent(beforeMidnight, EARLY)).toBe('10:59');
        expect(formatClock(midnight)).toBe('11:00:05');
        expect(formatFullDateTime(midnight)).toBe('2026/12/14 11:00:05');
      } finally {
        setDisplayTimeZone(SH);
      }
    });
    await step('「今天」按门店系统的钟：本机慢了 3 分钟、门店已经过了零点，也算新的一天', () => {
      const realNow = Date.now;
      const local = Date.parse('2026-12-14T15:58:00Z'); // 本机：北京时间 23:58
      try {
        Date.now = () => local;
        noteServerTime('2026-12-14T16:01:00.000Z', local); // 门店系统：北京时间次日 00:01
        expect(storeToday()).toBe('2026-12-15');
        expect(localClockSkewMs()).toBe(-3 * 60_000);
        expect(clockSkewText(localClockSkewMs())).toBe('本机钟慢 3 分钟，已按门店系统时间');
        expect(clockSkewText(20_000)).toBeNull();
        expect(clockSkewText(null)).toBeNull();
        expect(clockSkewText(5 * 60_000)).toBe('本机钟快 5 分钟，已按门店系统时间');
      } finally {
        noteServerTime(new Date(realNow()).toISOString(), realNow());
        Date.now = realNow;
      }
    });
  });
});

describe('服务器时钟抗墙钟跳变与高延迟过滤（lib/serverClock、lib/api）', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function freshClock(wallStart: number, monoStart = 1_000) {
    vi.resetModules();
    let wall = wallStart;
    let mono = monoStart;
    vi.spyOn(Date, 'now').mockImplementation(() => wall);
    vi.spyOn(performance, 'now').mockImplementation(() => mono);
    const mod = await import('../src/client/lib/serverClock');
    return {
      mod,
      advance(ms: number) {
        wall += ms;
        mono += ms;
      },
      jumpWall(deltaMs: number) {
        wall += deltaMs;
      },
      pauseMono(wallElapsedMs: number) {
        wall += wallElapsedMs;
      },
      getWall: () => wall,
      getMono: () => mono,
    };
  }

  it('商米钟慢 2 分钟后突然 NTP 自动拉齐：serverNowMs 连续不跳变、skew 立刻归零并触发重探', async () => {
    const serverStart = Date.parse('2026-12-28T10:00:00.000Z');
    const c = await freshClock(serverStart - 2 * 60_000, 10_000);
    const jumps: number[] = [];
    const off = c.mod.onClockJump(() => jumps.push(c.getMono()));
    try {
      // 首次低延迟同步（rtt 60ms）：服务端在中点（serverStart - 30ms）签出，响应到达时本机正好慢 2 分钟
      expect(c.mod.noteServerTime(new Date(serverStart - 30).toISOString(), c.getWall() - 30, { rttMs: 60, sampleMonoMs: c.getMono() - 30 })).toBe(true);
      expect(c.mod.localClockSkewMs()).toBe(-2 * 60_000);
      expect(c.mod.clockSkewText(c.mod.localClockSkewMs())).toBe('本机钟慢 2 分钟，已按门店系统时间');

      // 过了 10 秒，系统后台 NTP 突然把墙钟往前拉齐 +2 分钟
      c.advance(10_000);
      c.jumpWall(2 * 60_000);
      // 关键断言：绝不能变成比服务器快 2 分钟（原实现会得到 serverStart + 130_000，撞上 CLOCK_AHEAD / CODE_EXPIRED）
      expect(c.mod.serverNowMs()).toBe(serverStart + 10_000);
      expect(c.mod.localClockSkewMs()).toBe(0);
      expect(c.mod.clockSkewText(c.mod.localClockSkewMs())).toBeNull();

      // 等待微任务：只触发一次重探回调（连续多次读取受防抖保护不刷屏）
      c.mod.serverNowMs();
      c.mod.localClockSkewMs();
      await Promise.resolve();
      expect(jumps).toHaveLength(1);

      // 重探 /api/ping 返回对齐后的确认样本（差值 < 500ms 但对齐了墙钟锚点）
      c.advance(50);
      expect(c.mod.noteServerTime(new Date(serverStart + 10_025).toISOString(), c.getWall() - 25, { rttMs: 50, sampleMonoMs: c.getMono() - 25 })).toBe(false);
      // 过了防抖窗口继续读取，因墙钟锚点已重新对齐，不再重复触发跳变通知
      c.advance(20_000);
      c.mod.serverNowMs();
      await Promise.resolve();
      expect(jumps).toHaveLength(1);
    } finally {
      off();
    }
  });

  it('系统时钟被手动拨慢 5 分钟：serverNowMs 照旧连续推进，skew 立刻反映慢 5 分钟', async () => {
    const t0 = Date.parse('2026-12-28T10:00:00.000Z');
    const c = await freshClock(t0, 5_000);
    const jumps: number[] = [];
    const off = c.mod.onClockJump(() => jumps.push(c.getMono()));
    try {
      c.mod.noteServerTime(new Date(t0).toISOString(), t0, { rttMs: 40, sampleMonoMs: 5_000 });
      c.advance(15_000);
      c.jumpWall(-5 * 60_000);
      expect(c.mod.serverNowMs()).toBe(t0 + 15_000);
      expect(c.mod.localClockSkewMs()).toBe(-5 * 60_000);
      expect(c.mod.clockSkewText(c.mod.localClockSkewMs())).toBe('本机钟慢 5 分钟，已按门店系统时间');
      await Promise.resolve();
      expect(jumps).toHaveLength(1);
    } finally {
      off();
    }
  });

  it('网络波动高延迟样本（rtt > 3s）与晚到乱序样本不覆盖已有低延迟锚点', async () => {
    const t0 = Date.parse('2026-12-28T10:00:00.000Z');
    const c = await freshClock(t0, 1_000);
    // 先拿到干净样本（rtt 80ms）
    expect(c.mod.noteServerTime(new Date(t0).toISOString(), t0, { rttMs: 80, sampleMonoMs: 1_000 })).toBe(true);

    // 模拟网络卡顿 8 秒且上下行严重不对称（中点估算偏移 3.5 秒）
    c.advance(10_000);
    const skewedSample = new Date(t0 + 10_000 - 3_500).toISOString();
    expect(c.mod.noteServerTime(skewedSample, c.getWall() - 4_000, { rttMs: 8_000, sampleMonoMs: c.getMono() - 4_000 })).toBe(false);
    expect(c.mod.serverNowMs()).toBe(t0 + 10_000);

    // 模拟发出时间早于当前锚点的晚到乱序旧请求（哪怕延迟低也不得倒灌覆盖）
    const staleOld = new Date(t0 - 2_000).toISOString();
    expect(c.mod.noteServerTime(staleOld, t0 - 2_000, { rttMs: 200, sampleMonoMs: 900 })).toBe(false);
    expect(c.mod.serverNowMs()).toBe(t0 + 10_000);
  });

  it('冷启动高延迟样本先兜底校准，随后遇到更低延迟样本平滑升级', async () => {
    const serverStart = Date.parse('2026-12-28T10:00:00.000Z');
    const c = await freshClock(serverStart - 2 * 60_000, 1_000);
    // 冷启动第一个请求卡了 6 秒（仍能把 2 分钟慢钟拉到 ±3 秒以内）
    expect(c.mod.noteServerTime(new Date(serverStart + 2_000).toISOString(), c.getWall() - 3_000, { rttMs: 6_000, sampleMonoMs: 1_000 })).toBe(true);
    expect(c.mod.serverNowMs()).toBe(serverStart + 2_000);

    // 稍后收到 4 秒延迟的样本（优于 6 秒降级锚点，允许收紧）
    c.advance(5_000);
    expect(c.mod.noteServerTime(new Date(serverStart + 5_800).toISOString(), c.getWall() - 2_000, { rttMs: 4_000, sampleMonoMs: c.getMono() - 2_000 })).toBe(true);

    // 再收到 60ms 干净样本（升级为精准锚点）
    c.advance(5_000);
    expect(c.mod.noteServerTime(new Date(serverStart + 10_000).toISOString(), c.getWall() - 30, { rttMs: 60, sampleMonoMs: c.getMono() - 30 })).toBe(true);
    expect(c.mod.serverNowMs()).toBe(serverStart + 10_030);

    // 升级为干净锚点后，后续 5 秒高延迟波动样本被丢弃
    c.advance(5_000);
    expect(c.mod.noteServerTime(new Date(serverStart + 13_000).toISOString(), c.getWall() - 2_500, { rttMs: 5_000, sampleMonoMs: c.getMono() - 2_500 })).toBe(false);
    expect(c.mod.serverNowMs()).toBe(serverStart + 15_030);
  });

  it('休眠唤醒（单调时钟暂停导致偏差远超 RTT）即使首包延迟偏高也立刻恢复校准', async () => {
    const t0 = Date.parse('2026-12-28T10:00:00.000Z');
    const c = await freshClock(t0, 1_000);
    c.mod.noteServerTime(new Date(t0).toISOString(), t0, { rttMs: 50, sampleMonoMs: 1_000 });

    // 设备休眠 2 小时（单调时钟暂停，墙钟推进 2 小时）
    c.pauseMono(2 * 3_600_000);
    c.advance(4_000);
    // 唤醒后首包网络慢（rtt 4s），但偏差 2 小时远大于 rtt + 1s，必须接受校准
    expect(c.mod.noteServerTime(new Date(t0 + 2 * 3_600_000 + 2_000).toISOString(), c.getWall() - 2_000, { rttMs: 4_000, sampleMonoMs: c.getMono() - 2_000 })).toBe(true);
    expect(c.mod.serverNowMs()).toBe(t0 + 2 * 3_600_000 + 4_000);
  });

  it('api.get 扣减一半往返延迟校准服务器时间，且过滤网络卡顿 6 秒的高延迟样本', async () => {
    vi.resetModules();
    const serverBase = Date.parse('2026-12-28T10:00:00.000Z');
    let wall = serverBase - 2 * 60_000; // 本机慢 2 分钟
    let mono = 1_000;
    vi.spyOn(Date, 'now').mockImplementation(() => wall);
    vi.spyOn(performance, 'now').mockImplementation(() => mono);

    const fetchMock = vi
      .fn()
      // 第一次正常请求：往返 200ms，服务器在中点（serverBase + 100ms）签出 serverTime
      .mockImplementationOnce(async () => {
        wall += 200;
        mono += 200;
        return new Response(JSON.stringify({ ok: true, serverTime: new Date(serverBase + 100).toISOString() }), { status: 200, headers: { 'content-type': 'application/json' } });
      })
      // 第二次卡顿 6 秒（> MAX_SYNC_RTT_MS）且上下行不对称（服务端在刚收到时就生成了 serverTime，回包卡了 6 秒）
      .mockImplementationOnce(async () => {
        const stamped = serverBase + 200;
        wall += 6_000;
        mono += 6_000;
        return new Response(JSON.stringify({ ok: true, serverTime: new Date(stamped).toISOString() }), { status: 200, headers: { 'content-type': 'application/json' } });
      });
    vi.stubGlobal('fetch', fetchMock);

    const clock = await import('../src/client/lib/serverClock');
    const { api } = await import('../src/client/lib/api');

    expect(clock.MAX_SYNC_RTT_MS).toBe(3_000);
    await api.get('/api/canteen-terminal/me');
    // 扣去一半 RTT（100ms）：收到响应那一刻的 serverNowMs 正好是 serverBase + 200
    expect(clock.serverNowMs()).toBe(serverBase + 200);
    expect(clock.localClockSkewMs()).toBe(-2 * 60_000);

    await api.get('/api/canteen-terminal/me');
    // 高延迟 6 秒的不对称样本被丢弃，serverNowMs 仍精准指向 serverBase + 6200（不会被拉慢 3 秒）
    expect(clock.serverNowMs()).toBe(serverBase + 6_200);
  });
});

describe('团体预约填的「营业日 + 几点」按门店时区换成时刻（试营业前排查 2026-12-31：原来按这台电脑的时区，电脑时区不对整批差几个钟头）', () => {
  it('白天的就是当天；营业跨零点的，早于开门的算第二天凌晨；跨年照算', () => {
    setDisplayTimeZone(SH);
    expect(bookingStartsAt('2027-01-01', '14:30', '10:00', '02:00')).toBe('2027-01-01T06:30:00.000Z');
    expect(bookingStartsAt('2026-12-31', '01:00', '10:00', '02:00')).toBe('2026-12-31T17:00:00.000Z');
    expect(bookingStartsAt('2026-12-31', '08:00', '08:00', '22:00')).toBe('2026-12-31T00:00:00.000Z');
  });
});
