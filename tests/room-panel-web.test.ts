// 重点观察：保障包房钟控轻量化云端热页（src/client/public/room-panel/）严格满足 PAGE_CSP、Android 5+ ES5 语法兼容性与原生桥接契约；到期 2027-02-28；来源 PR #1229
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';

const PANEL_DIR = resolve(process.cwd(), 'src/client/public/room-panel');

describe('包房钟控轻量化云端热页（src/client/public/room-panel）', () => {
  const htmlPath = resolve(PANEL_DIR, 'index.html');
  const cssPath = resolve(PANEL_DIR, 'panel.css');
  const jsPath = resolve(PANEL_DIR, 'panel.js');

  it('静态文件齐备且 HTML 严格遵守 PAGE_CSP（无内联脚本与 on* 事件属性）', () => {
    expect(existsSync(htmlPath)).toBe(true);
    expect(existsSync(cssPath)).toBe(true);
    expect(existsSync(jsPath)).toBe(true);

    const html = readFileSync(htmlPath, 'utf8');
    expect(html).toContain('href="./panel.css"');
    expect(html).toContain('src="./panel.js"');
    // 严格只允许 1 个外链 defer 脚本标签且不含任何内联脚本文本
    const lowerHtml = html.toLowerCase();
    const firstScriptIdx = lowerHtml.indexOf('<script');
    expect(firstScriptIdx).toBeGreaterThan(-1);
    expect(lowerHtml.indexOf('<script', firstScriptIdx + 1)).toBe(-1);
    const closeTagIdx = lowerHtml.indexOf('</script', firstScriptIdx);
    expect(closeTagIdx).toBeGreaterThan(firstScriptIdx);
    expect(html.slice(firstScriptIdx, closeTagIdx)).toBe('<script src="./panel.js" defer>');
    // 不允许内联 on*= 事件处理器
    expect(html).not.toMatch(/\son[a-z]+\s*=/i);
    // 不允许内联 <style>
    expect(lowerHtml).not.toContain('<style');
  });

  it('CSS 避开老 Android WebView 白屏特性（无 oklch / @layer / dvh / var(--)）', () => {
    const css = readFileSync(cssPath, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
    expect(css).not.toContain('oklch(');
    expect(css).not.toContain('@layer');
    expect(css).not.toMatch(/\d+dvh\b/);
    expect(css).not.toMatch(/var\(--/);
    // R16：屏幕上的字不小于 12px
    for (const m of css.matchAll(/font-size:\s*([\d.]+)px/g)) {
      expect(Number(m[1])).toBeGreaterThanOrEqual(12);
    }
  });

  it('JS 严格使用 ES5 语法，可在旧 Android WebView 解析并暴露原生静默热刷钩子', () => {
    const js = readFileSync(jsPath, 'utf8');
    // 剔除注释与字符串后核对无 ES6+ 致命语法（箭头函数、const/let、可选链、模板字符串、async/await、class）
    const stripped = js
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/'(?:\\.|[^'\\])*'/g, "''")
      .replace(/"(?:\\.|[^"\\])*"/g, '""');

    expect(stripped).not.toContain('=>');
    expect(stripped).not.toMatch(/\b(const|let|class|async|await)\b/);
    expect(stripped).not.toContain('?.');
    expect(stripped).not.toContain('`');
    expect(() => new Function(js)).not.toThrow();

    // 核对必要桥接标记与空闲检查函数
    expect(js).toContain('__TANGQI_ROOM_PANEL_WEB__');
    expect(js).toContain('__tangqiPanelBusy');
    expect(js).toContain('__onNativeCardScanned');
    expect(js).toContain('__tangqiApplyConfig');
    expect(js).toContain('syncDeviceCookie');
    // 显式按 UTC+8 门店时区显示时钟，不调用本机时区 toLocaleTimeString
    expect(js).toContain('getUTCHours');
    expect(js).not.toContain('toLocaleTimeString');
  });

  it('在最小 DOM 沙箱中精准按形参数量调用原生桥接，并优先共享原生 PendingOpStore', () => {
    const js = readFileSync(jsPath, 'utf8');
    const storage = new Map<string, string>();
    const nativeStore = new Map<string, string>();
    const bridgeArities: Array<{ name: string; argc: number }> = [];
    const makeEl = () => ({
      textContent: '',
      className: '',
      value: '',
      disabled: false,
      firstChild: null,
      children: [] as unknown[],
      appendChild(child: unknown) {
        this.children.push(child);
        return child;
      },
      removeChild() {},
      addEventListener() {},
    });
    const elements = new Map<string, ReturnType<typeof makeEl>>();
    for (const id of [
      'room-title',
      'offline-pill',
      'server-clock',
      'btn-refresh',
      'btn-back',
      'pending-banner',
      'pending-text',
      'btn-pending-retry',
      'notice-bar',
      'body-container',
      'modal-backdrop',
      'modal-title',
      'modal-body',
      'modal-actions',
    ]) {
      elements.set(id, makeEl());
    }

    const fakeDoc = {
      activeElement: null as { tagName: string } | null,
      getElementById(id: string) {
        return elements.get(id) ?? makeEl();
      },
      createElement() {
        return makeEl();
      },
    };
    const fakeWin: Record<string, unknown> = {
      location: { origin: 'https://sys.yuzusystem.xyz', protocol: 'https:', host: 'sys.yuzusystem.xyz' },
      localStorage: {
        getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
        setItem: (k: string, v: string) => {
          storage.set(k, String(v));
        },
        removeItem: (k: string) => {
          storage.delete(k);
        },
      },
      setTimeout: () => 1,
      clearTimeout: () => {},
      setInterval: () => 1,
      clearInterval: () => {},
      TangqiNative: {
        getPanelConfigJson: function () {
          bridgeArities.push({ name: 'getPanelConfigJson', argc: arguments.length });
          return JSON.stringify({ callButtonLabel: '呼叫康美', remindMinutes: 5, cloudVersion: '8.5.295', configVersion: '2026-12-31.1' });
        },
        setWebUndoOrPending: function (_busy: boolean) {
          bridgeArities.push({ name: 'setWebUndoOrPending', argc: arguments.length });
        },
        syncDeviceCookie: function () {
          bridgeArities.push({ name: 'syncDeviceCookie', argc: arguments.length });
        },
        loadPendingOpJson: function (kind: string) {
          bridgeArities.push({ name: 'loadPendingOpJson', argc: arguments.length });
          return nativeStore.get(kind) ?? '';
        },
        savePendingOpJson: function (kind: string, key: string, path: string, bodyJson: string, summary: string) {
          bridgeArities.push({ name: 'savePendingOpJson', argc: arguments.length });
          const rec = JSON.stringify({ kind, key, origin: 'https://sys.yuzusystem.xyz', path, bodyJson, summary, createdAtMs: Date.now() });
          nativeStore.set(kind, rec);
          return rec;
        },
        clearPendingOpIfMatch: function (kind: string) {
          bridgeArities.push({ name: 'clearPendingOpIfMatch', argc: arguments.length });
          nativeStore.delete(kind);
          return true;
        },
      },
    };
    class FakeXHR {
      readyState = 0;
      status = 0;
      responseText = '';
      withCredentials = false;
      timeout = 0;
      open() {}
      setRequestHeader() {}
      send() {}
    }

    const ctx = vm.createContext({
      window: fakeWin,
      document: fakeDoc,
      XMLHttpRequest: FakeXHR,
      encodeURIComponent,
      Date,
      Math,
      JSON,
      String,
      parseInt,
      isNaN,
      Uint8Array,
    });
    vm.runInContext(js, ctx);

    expect(fakeWin.__TANGQI_ROOM_PANEL_WEB__).toBe('1');
    // 核对原生桥接调用参数个数严格匹配 Java 方法形参（严禁尾随 undefined 填满 4 个参数）
    expect(bridgeArities.find((c) => c.name === 'getPanelConfigJson')?.argc).toBe(0);
    expect(bridgeArities.find((c) => c.name === 'setWebUndoOrPending')?.argc).toBe(1);
    expect(bridgeArities.find((c) => c.name === 'loadPendingOpJson')?.argc).toBe(1);

    const isBusy = fakeWin.__tangqiPanelBusy as () => boolean;
    expect(typeof isBusy).toBe('function');
    // 初始空闲（无弹窗、无待确认、无聚焦输入）
    expect(isBusy()).toBe(false);
    // 输入框聚焦时应判定忙碌，阻止 60 秒静默热刷打断输入
    fakeDoc.activeElement = { tagName: 'INPUT' };
    expect(isBusy()).toBe(true);
    fakeDoc.activeElement = null;
    expect(isBusy()).toBe(false);
    // R15：原生共享 PendingOpStore 中伪造路径不得被接受
    nativeStore.set(
      'extend',
      JSON.stringify({
        kind: 'extend',
        key: '11111111-1111-4111-8111-111111111111',
        origin: 'https://sys.yuzusystem.xyz',
        path: '/api/admin/hack',
        bodyJson: JSON.stringify({ clientKey: '11111111-1111-4111-8111-111111111111' }),
      }),
    );
    expect(isBusy()).toBe(false);
    // 原生共享 PendingOpStore 中存在合法未确认加钟（例如从原生兜底切回或升级带入）时必须被网页识别并判定忙碌
    nativeStore.set(
      'extend',
      JSON.stringify({
        kind: 'extend',
        key: '11111111-1111-4111-8111-111111111111',
        origin: 'https://sys.yuzusystem.xyz',
        path: '/api/room-terminal/sessions/1/extend',
        bodyJson: JSON.stringify({ clientKey: '11111111-1111-4111-8111-111111111111', expectedTotal: 19800 }),
      }),
    );
    expect(isBusy()).toBe(true);
  });

  // 试营业前排查，2026-12-31：没权限的账号打开，顶上写「连接中断」、中间写「暂时连不上门店系统」，店员去查网线
  it('没同步成按原因写：401、403 写「没有权限」，断网、5xx 才写「连接中断」；好了以后收起来', () => {
    type Reply = { status: number; body?: unknown };
    interface El {
      tag: string;
      textContent: string;
      className: string;
      children: El[];
      readonly firstChild: El | null;
      [k: string]: unknown;
    }
    const makeEl = (tag = 'div'): El => ({
      tag,
      textContent: '',
      className: '',
      value: '',
      disabled: false,
      children: [],
      get firstChild() {
        return this.children[0] ?? null;
      },
      appendChild(child: El) {
        this.children.push(child);
        return child;
      },
      removeChild(child: El) {
        this.children = this.children.filter((x) => x !== child);
      },
      addEventListener() {},
    });
    const textOf = (n: El): string => [n.textContent, ...n.children.map(textOf)].filter(Boolean).join(' ');

    /** 打开页面：接口照 reply 回；again 再同步一次 */
    const open = (first: (path: string) => Reply) => {
      let reply = first;
      const byId = new Map<string, El>();
      const get = (id: string) => byId.get(id) ?? byId.set(id, makeEl()).get(id)!;
      const clicks = new Map<string, () => void>();
      get('btn-refresh').addEventListener = ((_: string, fn: () => void) => clicks.set('refresh', fn)) as never;
      class FakeXHR {
        readyState = 0;
        status = 0;
        responseText = '';
        path = '';
        onreadystatechange: () => void = () => {};
        open(_: string, path: string) {
          this.path = path;
        }
        setRequestHeader() {}
        send() {
          const r = reply(this.path);
          this.readyState = 4;
          this.status = r.status;
          this.responseText = r.body === undefined ? '' : JSON.stringify(r.body);
          this.onreadystatechange();
        }
      }
      const win = {
        location: { origin: 'https://store.example', protocol: 'https:', host: 'store.example' },
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        setTimeout: () => 1,
        clearTimeout() {},
        setInterval: () => 1,
        clearInterval() {},
      };
      const document = { activeElement: null, getElementById: get, createElement: makeEl };
      vm.runInContext(readFileSync(jsPath, 'utf8'), vm.createContext({ window: win, document, XMLHttpRequest: FakeXHR, encodeURIComponent, Date, Math, JSON, String, parseInt, isNaN, Uint8Array }));
      const pill = get('offline-pill');
      return {
        /** 顶上那一格：收着的是空的 */
        pill: () => (pill.className.includes('hidden') ? '' : pill.textContent),
        body: () => textOf(get('body-container')),
        again(next: (path: string) => Reply) {
          reply = next;
          clicks.get('refresh')!();
        },
      };
    };
    const always = (status: number, body?: unknown) => () => ({ status, body });
    const forbidden = always(403, { error: { code: 'FORBIDDEN', message: '当前岗位没有这项操作的权限' } });

    const denied = open(forbidden);
    expect(denied.pill()).toBe('没有权限');
    expect(denied.body()).toContain('这个账号没有「包房终端」权限，请联系店长处理');
    expect(denied.body()).not.toMatch(/连不上|连接中断|网线/);
    // 没登录（401）也是没有权限，照门店系统说的写
    const anonymous = open(always(401, { error: { code: 'UNAUTHORIZED', message: '请先登录' } }));
    expect(anonymous.pill()).toBe('没有权限');
    expect(anonymous.body()).toContain('请先登录');

    for (const [why, bad] of [
      ['断网', always(0)],
      ['门店系统在重启', always(502)],
    ] as const) {
      const page = open(bad);
      expect(page.pill(), why).toBe('连接中断');
      expect(page.body(), why).toContain('暂时连不上门店系统');
    }

    // 同一个页面上换着来：断网 → 没权限 → 断网，写的跟着变；领到设备码以后收起来
    const page = open(always(0));
    page.again(forbidden);
    expect([page.pill(), page.body().includes('暂时连不上门店系统')]).toEqual(['没有权限', false]);
    page.again(always(503));
    expect([page.pill(), page.body().includes('暂时连不上门店系统')]).toEqual(['连接中断', true]);
    page.again((path) =>
      path.endsWith('/panel-device')
        ? { status: 200, body: { state: 'pending', code: '123456', expiresAt: new Date(Date.now() + 600_000).toISOString(), serverTime: new Date().toISOString() } }
        : { status: 409, body: { error: { code: 'TERMINAL_NOT_BOUND', message: '这台面板还没绑房间' } } },
    );
    expect(page.pill()).toBe('');
  });

  // 重点观察：店主 2027-01-02 网络降噪与动作失败纯弹窗；到期 2027-03-02
  it('已绑房运行中 60 秒内断网静默不亮红牌、满 60 秒才提示；呼叫或下钟失败弹出不可误点遮罩关闭的纯弹窗', () => {
    type Reply = { status: number; body?: unknown };
    interface El {
      tag: string;
      textContent: string;
      className: string;
      children: El[];
      readonly firstChild: El | null;
      handlers: Map<string, Array<(ev?: unknown) => void>>;
      addEventListener(type: string, fn: (ev?: unknown) => void): void;
      click(): void;
      [k: string]: unknown;
    }
    const makeEl = (tag = 'div'): El => {
      const el: El = {
        tag,
        textContent: '',
        className: '',
        value: '',
        disabled: false,
        children: [],
        handlers: new Map(),
        get firstChild() {
          return this.children[0] ?? null;
        },
        appendChild(child: El) {
          this.children.push(child);
          return child;
        },
        removeChild(child: El) {
          this.children = this.children.filter((x) => x !== child);
        },
        addEventListener(type: string, fn: (ev?: unknown) => void) {
          const arr = this.handlers.get(type) ?? [];
          arr.push(fn);
          this.handlers.set(type, arr);
        },
        click() {
          for (const fn of this.handlers.get('click') ?? []) fn({ target: this });
        },
      };
      return el;
    };
    const textOf = (n: El): string => [n.textContent, ...n.children.map(textOf)].filter(Boolean).join(' ');
    const findButtons = (n: El, out: El[] = []): El[] => {
      if (n.tag === 'button') out.push(n);
      for (const c of n.children) findButtons(c, out);
      return out;
    };

    let nowMs = 10_000;
    const boundReply: Reply = {
      status: 200,
      body: {
        serverTime: '2027-01-02T06:00:00.000Z',
        terminal: { id: 1, roomId: 10 },
        room: { id: 10, code: 'V08', label: 'V08 贵宾房', floorCode: '3F' },
        sessions: [],
        calls: [],
      },
    };
    let responder: (method: string, path: string) => Reply = (_m, path) => (path === '/api/ping' ? { status: 200, body: { ok: true, version: '8.5.320', timezone: 'Asia/Shanghai' } } : boundReply);

    const byId = new Map<string, El>();
    const get = (id: string) => byId.get(id) ?? byId.set(id, makeEl()).get(id)!;
    let tickFn: (() => void) | null = null;

    class FakeXHR {
      readyState = 0;
      status = 0;
      responseText = '';
      method = 'GET';
      path = '';
      onreadystatechange: () => void = () => {};
      open(method: string, path: string) {
        this.method = method;
        this.path = path;
      }
      setRequestHeader() {}
      send() {
        const r = responder(this.method, this.path);
        this.readyState = 4;
        this.status = r.status;
        this.responseText = r.body === undefined ? '' : JSON.stringify(r.body);
        this.onreadystatechange();
      }
    }
    const storage = new Map<string, string>();
    const win = {
      location: { origin: 'https://store.example', protocol: 'https:', host: 'store.example' },
      performance: { now: () => nowMs },
      localStorage: {
        getItem: (k: string) => (storage.has(k) ? storage.get(k)! : null),
        setItem: (k: string, v: string) => storage.set(k, String(v)),
        removeItem: (k: string) => storage.delete(k),
      },
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval(fn: () => void) {
        tickFn = fn;
        return 1;
      },
      clearInterval() {},
    };
    const document = { activeElement: null, hidden: false, getElementById: get, createElement: makeEl };
    vm.runInContext(readFileSync(jsPath, 'utf8'), vm.createContext({ window: win, document, XMLHttpRequest: FakeXHR, encodeURIComponent, Date, Math, JSON, String, parseInt, isNaN, Uint8Array }));

    const pill = () => (get('offline-pill').className.includes('hidden') ? '' : get('offline-pill').textContent);
    expect(pill()).toBe('');

    // 已绑房期间连续断网 55 秒：不亮红牌
    responder = () => ({ status: 0 });
    nowMs += 5_000;
    tickFn!();
    expect(pill()).toBe('');
    nowMs += 50_000;
    tickFn!();
    expect(pill()).toBe('');

    // 持续断网满 60 秒：亮起顶栏离线状态
    nowMs += 10_000;
    tickFn!();
    expect(pill()).toBe('连接中断');

    // 恢复连通后立刻收起
    responder = (_m, path) => (path === '/api/ping' ? { status: 200, body: { ok: true, version: '8.5.320', timezone: 'Asia/Shanghai' } } : boundReply);
    nowMs += 5_000;
    tickFn!();
    expect(pill()).toBe('');

    // 点击「一键呼叫服务」遇断网：必须弹出纯弹窗（modal-backdrop 可见），点遮罩不关闭，点「我知道了」关闭
    responder = (method) => (method === 'POST' ? { status: 0 } : boundReply);
    const callBtn = findButtons(get('body-container')).find((b) => b.textContent.includes('一键呼叫服务'));
    expect(callBtn).toBeDefined();
    callBtn!.click();

    expect(get('modal-backdrop').className).toBe('modal-backdrop');
    expect(get('modal-title').textContent).toBe('呼叫结果未确认');
    expect(textOf(get('modal-body'))).toContain('未收到门店系统回包');

    // 点遮罩层不能关闭动作失败弹窗
    get('modal-backdrop').click();
    expect(get('modal-backdrop').className).toBe('modal-backdrop');

    // 点「我知道了」关闭弹窗
    const okBtn = findButtons(get('modal-actions')).find((b) => b.textContent === '我知道了');
    expect(okBtn).toBeDefined();
    okBtn!.click();
    expect(get('modal-backdrop').className).toContain('hidden');
  });

  // 重点观察：康美部响应呼叫后，包房钟控右侧「取消呼叫」立即转变为「完成」、「正在呼叫康美…」同步刷新为「一键呼叫服务」，且呼叫次数记录随订单刷新清空；到期 2027-03-01
  it('右侧呼叫联动：康美响应后「取消呼叫」转「完成」并恢复「一键呼叫服务」，随订单刷新清空次数记录', () => {
    interface El {
      tag: string;
      textContent: string;
      className: string;
      value: string;
      disabled: boolean;
      type: string;
      children: El[];
      readonly firstChild: El | null;
      addEventListener(ev: string, fn: () => void): void;
      appendChild(child: El): El;
      removeChild(child: El): void;
    }
    const makeEl = (tag = 'div'): El => ({
      tag,
      textContent: '',
      className: '',
      value: '',
      disabled: false,
      type: '',
      children: [],
      get firstChild() {
        return this.children[0] ?? null;
      },
      appendChild(child: El) {
        this.children.push(child);
        return child;
      },
      removeChild(child: El) {
        this.children = this.children.filter((x) => x !== child);
      },
      addEventListener() {},
    });
    const walk = (n: El, out: El[] = []): El[] => {
      out.push(n);
      for (const c of n.children) walk(c, out);
      return out;
    };
    const byClass = (root: El, cls: string) => walk(root).filter((n) => n.className.split(/\s+/).includes(cls));
    const textOf = (n: El): string => [n.textContent, ...n.children.map(textOf)].filter(Boolean).join(' ');

    const baseView = (calls: unknown[], orderActive = true) => ({
      serverTime: '2027-01-02T06:01:19.000Z',
      terminal: { id: 1, note: '', byDevice: true },
      room: { id: 305, code: 'S305', displayName: '', label: 'S305', businessType: 'SPA', capacity: 1, floorCode: '3F' },
      sessions: [],
      requests: [],
      calls,
      orderActive,
    });

    let currentView = baseView([]);
    const byId = new Map<string, El>();
    const get = (id: string) => byId.get(id) ?? byId.set(id, makeEl()).get(id)!;
    const clicks = new Map<string, () => void>();
    get('btn-refresh').addEventListener = (_: string, fn: () => void) => {
      clicks.set('refresh', fn);
    };

    class FakeXHR {
      readyState = 0;
      status = 0;
      responseText = '';
      path = '';
      onreadystatechange: () => void = () => {};
      open(_: string, path: string) {
        this.path = path;
      }
      setRequestHeader() {}
      send() {
        this.readyState = 4;
        if (this.path === '/api/room-terminal') {
          this.status = 200;
          this.responseText = JSON.stringify(currentView);
        } else if (this.path === '/api/ping') {
          this.status = 200;
          this.responseText = JSON.stringify({ version: '8.5.320', timezone: 'Asia/Shanghai', time: '2027-01-02T06:01:19.000Z' });
        } else {
          this.status = 404;
          this.responseText = '{}';
        }
        this.onreadystatechange();
      }
    }
    const win = {
      location: { origin: 'https://store.example', protocol: 'https:', host: 'store.example' },
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      setTimeout: () => 1,
      clearTimeout() {},
      setInterval: () => 1,
      clearInterval() {},
    };
    const document = { activeElement: null, getElementById: get, createElement: makeEl };
    vm.runInContext(readFileSync(jsPath, 'utf8'), vm.createContext({ window: win, document, XMLHttpRequest: FakeXHR, encodeURIComponent, Date, Math, JSON, String, parseInt, isNaN, Uint8Array }));

    const body = get('body-container');
    const refreshWith = (v: ReturnType<typeof baseView>) => {
      currentView = v;
      clicks.get('refresh')!();
    };

    // 1. 初始无呼叫：顶部「一键呼叫服务」可点，卡片无次数角标与操作按钮
    expect(byClass(body, 'call-btn')[0]?.textContent).toBe('一键呼叫服务');
    expect(byClass(body, 'call-btn')[0]?.disabled).toBe(false);
    expect(byClass(body, 'call-count-badge')).toHaveLength(0);
    expect(byClass(body, 'cancel-call-btn')).toHaveLength(0);
    expect(byClass(body, 'call-done-pill')).toHaveLength(0);

    // 2. 发起第 1 次呼叫（待康美响应）：顶部锁定「正在呼叫康美…」，卡片显示「取消呼叫」与「本单 1 次」
    refreshWith(baseView([{ id: 101, target: 'service', note: '', status: 'pending', createdAt: '2027-01-02T06:01:00.000Z', ackedByName: null }]));
    expect(byClass(body, 'call-btn')[0]?.textContent).toBe('正在呼叫康美…');
    expect(byClass(body, 'call-btn')[0]?.disabled).toBe(true);
    expect(byClass(body, 'call-count-badge')[0]?.textContent).toBe('本单 1 次');
    expect(byClass(body, 'cancel-call-btn')[0]?.textContent).toBe('取消呼叫');
    expect(byClass(body, 'call-done-pill')).toHaveLength(0);

    // 3. 康美部（李佳豪）完成响应（acked）：「取消呼叫」转变为「完成」，同时顶部刷新恢复「一键呼叫服务」可再次点击
    refreshWith(baseView([{ id: 101, target: 'service', note: '', status: 'acked', createdAt: '2027-01-02T06:01:00.000Z', ackedByName: '李佳豪' }]));
    expect(byClass(body, 'call-btn')[0]?.textContent).toBe('一键呼叫服务');
    expect(byClass(body, 'call-btn')[0]?.disabled).toBe(false);
    expect(byClass(body, 'cancel-call-btn')).toHaveLength(0);
    expect(byClass(body, 'call-done-pill')[0]?.textContent).toBe('完成');
    expect(byClass(body, 'call-count-badge')[0]?.textContent).toBe('本单 1 次');
    expect(textOf(body)).toContain('已由 李佳豪 响应');

    // 4. 同一笔订单内再次呼叫（第 2 次 pending + 第 1 次 acked + 一条已取消不计入次数）
    refreshWith(
      baseView([
        { id: 103, target: 'service', note: '', status: 'pending', createdAt: '2027-01-02T06:05:00.000Z', ackedByName: null },
        { id: 102, target: 'service', note: '', status: 'cancelled', createdAt: '2027-01-02T06:03:00.000Z', ackedByName: null },
        { id: 101, target: 'service', note: '', status: 'acked', createdAt: '2027-01-02T06:01:00.000Z', ackedByName: '李佳豪' },
      ]),
    );
    expect(byClass(body, 'call-btn')[0]?.textContent).toBe('正在呼叫康美…');
    expect(byClass(body, 'call-btn')[0]?.disabled).toBe(true);
    expect(byClass(body, 'call-count-badge')[0]?.textContent).toBe('本单 2 次');
    expect(byClass(body, 'cancel-call-btn')[0]?.textContent).toBe('取消呼叫');
    expect(byClass(body, 'call-history-item')).toHaveLength(1);
    expect(textOf(byClass(body, 'call-history-item')[0]!)).toContain('第1次');
    expect(textOf(byClass(body, 'call-history-item')[0]!)).toContain('李佳豪');

    // 5. 第 2 次也由康美完成响应：顶部再次恢复「一键呼叫服务」，主区变「完成」，历史保留第 1 次
    refreshWith(
      baseView([
        { id: 103, target: 'service', note: '', status: 'acked', createdAt: '2027-01-02T06:05:00.000Z', ackedByName: '王芳' },
        { id: 101, target: 'service', note: '', status: 'acked', createdAt: '2027-01-02T06:01:00.000Z', ackedByName: '李佳豪' },
      ]),
    );
    expect(byClass(body, 'call-btn')[0]?.textContent).toBe('一键呼叫服务');
    expect(byClass(body, 'call-btn')[0]?.disabled).toBe(false);
    expect(byClass(body, 'call-done-pill')[0]?.textContent).toBe('完成');
    expect(byClass(body, 'call-count-badge')[0]?.textContent).toBe('本单 2 次');
    expect(byClass(body, 'call-history-item')).toHaveLength(1);

    // 6. 跟随订单刷新清空（订单结束或切换新单，服务端返回空 calls）：右侧次数与记录彻底清空
    refreshWith(baseView([], false));
    expect(byClass(body, 'call-btn')[0]?.textContent).toBe('一键呼叫服务');
    expect(byClass(body, 'call-btn')[0]?.disabled).toBe(false);
    expect(byClass(body, 'call-count-badge')).toHaveLength(0);
    expect(byClass(body, 'call-done-pill')).toHaveLength(0);
    expect(byClass(body, 'call-history-item')).toHaveLength(0);
    expect(textOf(body)).not.toContain('李佳豪');
    expect(textOf(body)).toContain('点击上方按钮，0.5 秒内弹窗并响铃通知康美与前台。');
  });
});
