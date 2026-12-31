// 小程序网关出站网络底座调优（与 src/server/lib/net-tuning.ts 口径一致，供独立打包的网关镜像使用，不跨目录引用 src/server/）：
//   在 node:22-alpine (musl) 容器及仅开启 IPv4 公网/专线的通用服务器上，
//   Node 默认 verbatim 双栈 DNS 解析会同时等待 AAAA 并触发 IPv6 连接回退，
//   导致调用 https://api.weixin.qq.com 与上游门店网关时偶发多等约 1 秒。
//   默认启用 ipv4first；纯 IPv6 或自定义双栈环境可通过 YUZU_DNS_ORDER=verbatim | ipv6first 覆盖。

import dns from 'node:dns';

const DNS_RESULT_ORDERS = ['ipv4first', 'ipv6first', 'verbatim'] as const;
type GatewayDnsResultOrder = (typeof DNS_RESULT_ORDERS)[number];

export function resolveGatewayDnsResultOrder(raw?: string): GatewayDnsResultOrder {
  const cleaned = (raw ?? '').trim().toLowerCase();
  if (!cleaned) return 'ipv4first';
  if ((DNS_RESULT_ORDERS as readonly string[]).includes(cleaned)) return cleaned as GatewayDnsResultOrder;
  throw new Error(`YUZU_DNS_ORDER 只能写 ipv4first、ipv6first 或 verbatim（收到：${raw}）`);
}

export function applyGatewayNetTuning(env: NodeJS.ProcessEnv = process.env): GatewayDnsResultOrder {
  const order = resolveGatewayDnsResultOrder(env.YUZU_DNS_ORDER);
  dns.setDefaultResultOrder(order);
  return order;
}
