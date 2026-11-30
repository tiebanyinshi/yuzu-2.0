// 员工食堂 · staff 域名的员工端口（docs/CANTEEN.md 第 3 节；8.2.47 起只留提示页，docs/V8247_CANTEEN_RETIRE.md）。
//
// 柚子饭堂网页与饭堂账号在 8.2.47（WCP 应用工作台第 4 批）停用：吃饭（菜单、饭卡码）、安保巡场、跟柚子说都在员工小程序 → 工作台里。
// 这个端口照旧单开（网关服务器上的 Caddy 经 Tailscale 转发到这里），只做三件事：
//   · 微信「扫普通链接二维码打开小程序」的校验文件（8.2.46，config.canteen.qrVerify）：原样挂着，纯文本；
//   · 其余 GET / HEAD 页面（含 `/`；已贴出去的巡场二维码 https://staff.yuzusystem.xyz/#patrol=<码> 打开的也是 `/`）：一张提示页；
//   · /api/* 与别的方法：410 CANTEEN_WEB_RETIRED（还开着旧网页的手机一请求就知道停用了）。
// 不连数据库、不要饭卡码密钥、不存 Cookie。

import Fastify, { type FastifyInstance } from 'fastify';
import type { AppConfig } from '../../config';
import { baseServerOptions, installErrorHandler, installRequestId } from '../../lib/http-kit';
import { isApiRequest } from '../../lib/paths';
import { createProtection } from '../../lib/protect';

/** 提示页只有内嵌的样式，不要脚本、图片、字体 */
const CSP = ["default-src 'none'", "style-src 'unsafe-inline'", "frame-ancestors 'none'", "base-uri 'none'", "form-action 'none'"].join('; ');

export const CANTEEN_WEB_RETIRED = { code: 'CANTEEN_WEB_RETIRED', message: '柚子饭堂网页已停用，请在员工小程序里使用' } as const;

/** 提示页（内嵌样式，手机上看） */
export const RETIRED_PAGE = `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>柚子饭堂网页已停用</title>
<style>
  :root { color-scheme: light dark; --bg: #fff8ee; --card: #ffffff; --ink: #3a2a1a; --ink2: #7a6550; --accent: #f08c1a; }
  @media (prefers-color-scheme: dark) { :root { --bg: #1f1a14; --card: #2a231b; --ink: #f4e9da; --ink2: #c3b19b; --accent: #f5a54a; } }
  * { box-sizing: border-box; }
  body { margin: 0; min-height: 100vh; background: var(--bg); color: var(--ink); font: 16px/1.7 -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif; display: flex; align-items: center; justify-content: center; padding: 24px 16px; }
  main { width: 100%; max-width: 420px; background: var(--card); border-radius: 20px; padding: 28px 22px; box-shadow: 0 6px 24px rgba(0,0,0,.08); }
  .mark { font-size: 44px; line-height: 1; }
  h1 { font-size: 22px; margin: 12px 0 8px; }
  p { margin: 8px 0; color: var(--ink2); }
  ol { margin: 12px 0 0; padding-left: 1.3em; }
  li { margin: 6px 0; }
  b { color: var(--accent); font-weight: 600; }
</style>
</head>
<body>
<main>
  <div class="mark" aria-hidden="true">🍊</div>
  <h1>柚子饭堂网页已停用</h1>
  <p>吃饭（菜单、饭卡码）、安保巡场、跟柚子说，请打开微信里的<b>「员工小程序」</b>→ <b>工作台</b>。</p>
  <ol>
    <li>吃饭：员工小程序 → 工作台 → 柚子饭堂</li>
    <li>巡场：员工小程序 → 工作台 → 安保巡场 → 扫一扫（贴好的巡场二维码照样能扫）</li>
    <li>跟柚子说：员工小程序 → 工作台 → 跟柚子说</li>
  </ol>
  <p>登录用 WCP 账号（手机号）；还没有账号的请找人事。</p>
</main>
</body>
</html>
`;

export async function buildCanteenApp(config: AppConfig): Promise<FastifyInstance> {
  const app = Fastify({ ...baseServerOptions(config.logLevel), bodyLimit: 4 * 1024, trustProxy: config.canteen.trustProxy.length ? config.canteen.trustProxy : false });
  // 过载保护（8.1.3，docs/RESILIENCE_V813.md 第 3.5 节）：和主端口一样，忙的时候新请求直接回「系统正忙、没处理」；不做频率限制
  const protection = createProtection({ ...config.protection, sessionPerMin: 0, ipPerMin: 0, allowCidrs: [] });
  app.addHook('onRequest', protection.gate);
  app.addHook('onResponse', protection.done);
  app.addHook('onRequestAbort', protection.done);
  app.addHook('onClose', async () => protection.close());

  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('referrer-policy', 'no-referrer');
    reply.header('x-frame-options', 'DENY');
    reply.header('permissions-policy', 'camera=(), microphone=(), geolocation=()');
    const type = String(reply.getHeader('content-type') ?? '');
    if (type.startsWith('text/html')) reply.header('content-security-policy', CSP);
    if (type.startsWith('application/json')) reply.header('cache-control', 'no-store');
    return payload;
  });

  installRequestId(app);
  installErrorHandler(app, {
    busy: () => '这会儿有点忙，请再试一次',
    internal: '门店系统出了点问题，请稍后再试',
    details: false,
    dbGuards: false,
    logLabel: '员工端口未处理的错误',
  });

  // 微信「扫普通链接二维码打开小程序」的校验文件（8.2.46）：只挂配好的这一个路径，纯文本；停用柚子饭堂网页后照旧保留
  const qrVerify = config.canteen.qrVerify;
  if (qrVerify) {
    app.get(`/${qrVerify.file}`, async (_req, reply) => reply.header('cache-control', 'no-cache').type('text/plain; charset=utf-8').send(qrVerify.content));
  }

  // 其余一律：接口与写请求回 410，页面回提示页（巡场旧码打开的 /#patrol=… 也是 `/`）
  app.setNotFoundHandler((req, reply) => {
    if (isApiRequest(req) || (req.method !== 'GET' && req.method !== 'HEAD')) {
      reply.status(410).send({ error: CANTEEN_WEB_RETIRED });
      return;
    }
    reply.header('cache-control', 'no-cache').type('text/html; charset=utf-8').send(RETIRED_PAGE);
  });

  return app;
}
