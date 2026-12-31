// 按同一个正式提交核对页面、入口脚本、轻量心跳和真实查库的健康结果。不登录，不重定向，不记录响应正文。
const ENTRY = /^\/assets\/[A-Za-z0-9_-]+\.js$/;
export function originOf(input) {
  let u;
  try {
    u = new URL(input);
  } catch {
    throw new Error('站点地址格式错误');
  }
  if (u.origin !== input.replace(/\/$/, '') || u.username || u.password || (u.protocol !== 'https:' && !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))))
    throw new Error('地址只能是 HTTPS 站点或本机回环地址，不带路径、凭据或参数');
  return u.origin;
}

export async function probe(input, expected, request = fetch) {
  const origin = originOf(input);
  const timing = {};
  if (!['demo', 'shadow', 'prod', 'test'].includes(expected.instance) || !/^[0-9a-f]{40}$/.test(expected.commit) || !/^\d+\.\d+\.\d+$/.test(expected.version))
    throw new Error('请指定实例、正式版本及完整提交');
  const { timezone } = expected;
  const clockSkewMs = {};
  if (timezone !== undefined) {
    // 与 APP_TIMEZONE 一样只认时区名，不把裸偏移当作时区。
    try {
      if (typeof timezone !== 'string' || !/^[A-Za-z][A-Za-z_]*(?:\/[A-Za-z0-9_+-]+)*$/.test(timezone)) throw new Error();
      new Intl.DateTimeFormat('en', { timeZone: timezone });
    } catch {
      throw new Error('请提供有效的门店时区名');
    }
  }
  const started = performance.now();
  const signal = AbortSignal.timeout(18000);
  const retries = [];
  // 只重试未收到任何 HTTP 响应的只读连接错误。保留首错，不把版本错或状态码错当作抖动。
  async function connect(path) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(origin + path, { method: 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]) });
      } catch (error) {
        const code = error?.cause?.code ?? error?.name;
        if (attempt || signal.aborted || !['TimeoutError', 'UND_ERR_CONNECT_TIMEOUT', 'ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(code)) throw new Error(path + ' 连接失败，重试次数 ' + attempt);
        retries.push({ path, code });
      }
    }
  }
  async function get(path, kind) {
    const start = performance.now();
    const response = await connect(path);
    const type = response.headers.get('content-type')?.split(';')[0].trim() ?? '';
    const ok = kind === 'script' ? /^(application|text)\/(java|ecma)script$/.test(type) : type === kind;
    if (response.status !== 200 || !ok || !response.body) {
      await response.body?.cancel();
      throw new Error(path + ' 响应状态或格式不对（' + response.status + '）');
    }
    let bytes = 0;
    const chunks = [];
    try {
      for await (const chunk of response.body) {
        bytes += chunk.byteLength;
        if (bytes > (kind === 'script' ? 8 * 1024 * 1024 : 512 * 1024)) throw new Error(path + ' 内容过大');
        chunks.push(chunk);
      }
    } catch {
      throw new Error(path + ' 正文读取失败、超时或过大');
    }
    if (!bytes) throw new Error(path + ' 响应为空');
    timing[path] = Math.round(performance.now() - start);
    return Buffer.concat(chunks).toString('utf8');
  }
  async function status(path) {
    const text = await get(path, 'application/json');
    const received = Date.now();
    let item;
    try {
      item = JSON.parse(text);
    } catch {
      throw new Error(path + ' 返回的 JSON 不完整');
    }
    if (item?.ok !== true || item.instance !== expected.instance || item.commit !== expected.commit || item.version !== expected.version) throw new Error('实例、版本、提交或健康状态与预期不符');
    if (path === '/api/ping' && item.upgradeRemainingMs !== undefined) {
      if (!Number.isSafeInteger(item.upgradeRemainingMs) || item.upgradeRemainingMs < 0) throw new Error('升级状态异常，尚未就绪');
      if (item.upgradeRemainingMs > 0) throw new Error('系统升级中，尚未就绪');
    }
    if (timezone !== undefined) {
      if (item.timezone !== timezone) throw new Error(path + ' 门店时区与预期不符');
      const time = typeof item.time === 'string' ? Date.parse(item.time) : NaN;
      if (!Number.isFinite(time) || new Date(time).toISOString() !== item.time) throw new Error(path + ' 门店时间缺失或格式不对');
      clockSkewMs[path] = time - received;
      if (Math.abs(clockSkewMs[path]) >= 60_000) throw new Error(path + ' 门店系统与本机钟差达到一分钟，请核对自动对时');
    }
    return item;
  }
  const ping = await status('/api/ping');
  const health = await status('/api/health');
  const html = await get('/', 'text/html');
  const entry = /<script\b[^>]*\bsrc="(\/assets\/[^"]+\.js)"/.exec(html)?.[1];
  if (!entry || !ENTRY.test(entry) || ping.client !== entry) throw new Error('首页和心跳接口报告的页面入口不一致');
  const js = await get(entry, 'script');
  if (!js.trim() || /^\s*</.test(js)) throw new Error('脚本内容异常');
  if (health.blobStore !== null && health.blobStore?.ok !== true) throw new Error('附件存储检查未通过');
  return {
    ok: true,
    instance: expected.instance,
    commit: expected.commit,
    version: expected.version,
    ...(timezone !== undefined ? { timezone, clockSkewMs } : {}),
    client: entry,
    db: true,
    blob: health.blobStore === null ? null : true,
    timingMs: timing,
    retries,
    totalMs: Math.round(performance.now() - started),
  };
}
