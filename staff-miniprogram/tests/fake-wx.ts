// 单元测试里假的 wx：本机存储、请求（按顺序回事先排好的回复）、登录、版本信息、跑在哪里（默认微信开发者工具）。

export interface FakeReply {
  status: number;
  data?: unknown;
  header?: Record<string, string>;
  /** 连不上 */
  fail?: boolean;
}

export interface Sent {
  url: string;
  method: string;
  data: unknown;
  header: Record<string, string>;
  timeout?: number;
}

export interface FakeWxOptions {
  envVersion?: 'develop' | 'trial' | 'release';
  /** wx.getDeviceInfo().platform：默认 devtools（开发者工具）；null＝读不到（抛错） */
  platform?: string | null;
  /** 老的基础库：没有 getDeviceInfo，只有 getSystemInfoSync */
  oldBaseLib?: boolean;
}

export function installFakeWx(opts: FakeWxOptions = {}) {
  const platform = opts.platform === undefined ? 'devtools' : opts.platform;
  const deviceInfo = () => {
    if (platform === null) throw new Error('getDeviceInfo:fail');
    return { platform, brand: 'devtools', model: 'fake', system: 'fake' };
  };
  const storage = new Map<string, unknown>();
  const replies: FakeReply[] = [];
  const sent: Sent[] = [];
  let loginCode = 'wxcode123456';
  const wx = {
    getStorageSync: (k: string) => (storage.has(k) ? storage.get(k) : ''),
    setStorageSync: (k: string, v: unknown) => void storage.set(k, v),
    removeStorageSync: (k: string) => void storage.delete(k),
    getStorageInfoSync: () => ({ keys: [...storage.keys()], currentSize: 0, limitSize: 10240 }),
    getAccountInfoSync: () => ({ miniProgram: { envVersion: opts.envVersion ?? 'develop', version: '' } }),
    ...(opts.oldBaseLib ? { getSystemInfoSync: () => ({ ...deviceInfo(), fontSizeSetting: 16 }) } : { getDeviceInfo: deviceInfo }),
    login: (o: { success: (r: { code: string }) => void }) => o.success({ code: loginCode }),
    request: (o: { url: string; method: string; data: unknown; header: Record<string, string>; timeout?: number; success: (r: unknown) => void; fail: () => void }) => {
      sent.push({ url: o.url, method: o.method, data: o.data, header: o.header, timeout: o.timeout });
      const r = replies.shift();
      if (!r) throw new Error(`没有排好回复：${o.method} ${o.url}`);
      if (r.fail) o.fail();
      else o.success({ statusCode: r.status, data: r.data, header: r.header ?? {} });
    },
  };
  (globalThis as unknown as { wx: unknown }).wx = wx;
  return {
    storage,
    sent,
    reply: (...r: FakeReply[]) => void replies.push(...r),
    pending: () => replies.length,
    setLoginCode: (c: string) => {
      loginCode = c;
    },
  };
}
