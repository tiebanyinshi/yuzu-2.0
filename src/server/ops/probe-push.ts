// 探针汇总推飞书多维表格（进化线 E18，docs/EVOLUTION.md「探针」一节）：服务器每小时一次（index.ts 用 lib/throttle.ts 的 every）。
// 凭据只从环境变量读（运维在服务器 .env 里放，不进仓库、不打印）：
//   FEISHU_APP_ID、FEISHU_APP_SECRET：飞书自建应用；
//   YUZU_PROBE_BITABLE：多维表格的 app_token；YUZU_PROBE_TABLE：数据表的 table_id（建表字段见 docs/RELEASE_V800.md「探针推送」）。
// 没配齐就只记一行日志「未推送」；推送失败只记日志，绝不影响业务（调用方不等它、不抛错）。每次请求 10 秒超时。

import { formatProbeReport, type ProbeReport } from './probe-report';

const API = 'https://open.feishu.cn/open-apis';
const DETAIL_MAX = 20_000;

export interface ProbePushEnv {
  FEISHU_APP_ID?: string;
  FEISHU_APP_SECRET?: string;
  YUZU_PROBE_BITABLE?: string;
  YUZU_PROBE_TABLE?: string;
}
export type PushResult = { pushed: true } | { pushed: false; reason: string };
type Fetch = (url: string, init: RequestInit) => Promise<Pick<Response, 'json'>>;

export const PROBE_FIELDS = [
  '时间',
  '实例',
  '版本',
  '小时数',
  '请求',
  '4xx',
  '5xx',
  '页面报错',
  '撤销作废',
  '其他手填',
  '确认作废',
  '来回修改',
  '保存失败',
  '关着的开关',
  '绕路写法',
  '重复项',
  '摘要',
  '明细',
] as const;

/** 一行记录的字段（数字列都是次数，不含任何金额） */
export function probeRecord(r: ProbeReport, summary: string): Record<(typeof PROBE_FIELDS)[number], string | number> {
  const m = r.operations.memory;
  const detail = JSON.stringify(r);
  return {
    时间: Date.parse(r.generatedAt),
    实例: r.instance,
    版本: r.version,
    小时数: r.hours,
    请求: m?.totals.requests ?? 0,
    '4xx': m?.totals.errors4xx ?? 0,
    '5xx': m?.totals.errors5xx ?? 0,
    页面报错: m?.clientErrors.reduce((a, x) => a + x.count, 0) ?? 0,
    撤销作废: r.operations.friction.reduce((a, x) => a + x.times, 0),
    其他手填: r.operations.otherNotes.times,
    确认作废: r.operations.fences.reduce((a, x) => a + x.times, 0),
    来回修改: r.config.flipFlops.length,
    保存失败: m?.configSaveFailures.reduce((a, x) => a + x.count, 0) ?? 0,
    关着的开关: r.config.switchesOff.length,
    绕路写法: r.config.workarounds.length,
    重复项: r.config.duplicates.length,
    摘要: summary.slice(0, DETAIL_MAX),
    明细: detail.length > DETAIL_MAX ? `${detail.slice(0, DETAIL_MAX)}…（截断）` : detail,
  };
}

async function call(fetchFn: Fetch, method: string, path: string, body: unknown, token?: string): Promise<Record<string, unknown>> {
  const res = await fetchFn(API + path, {
    method,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json()) as { code?: number; msg?: string } & Record<string, unknown>;
  if (json.code !== 0) throw new Error(`飞书接口 ${path.split('/').slice(0, 4).join('/')} 出错：${json.code} ${json.msg ?? ''}`);
  return json;
}

/** 只在配齐后查库并推一行；没配齐返回未推送的原因（不抛错）。接口出错照样抛，由调用方记日志 */
export async function pushProbeReport(load: () => Promise<ProbeReport>, env: ProbePushEnv = process.env, fetchFn: Fetch = fetch): Promise<PushResult> {
  const missing = (['FEISHU_APP_ID', 'FEISHU_APP_SECRET', 'YUZU_PROBE_BITABLE', 'YUZU_PROBE_TABLE'] as const).filter((k) => !env[k]);
  if (missing.length) return { pushed: false, reason: `没配 ${missing.join('、')}` };
  const r = await load();
  const summary = formatProbeReport(r);
  const auth = await call(fetchFn, 'POST', '/auth/v3/tenant_access_token/internal', { app_id: env.FEISHU_APP_ID, app_secret: env.FEISHU_APP_SECRET });
  const token = String(auth.tenant_access_token ?? '');
  await call(
    fetchFn,
    'POST',
    `/bitable/v1/apps/${encodeURIComponent(env.YUZU_PROBE_BITABLE!)}/tables/${encodeURIComponent(env.YUZU_PROBE_TABLE!)}/records`,
    { fields: probeRecord(r, summary) },
    token,
  );
  return { pushed: true };
}
