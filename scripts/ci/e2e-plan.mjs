// 只计算分配结果。加载计划不用数据库或启动任何进程。
/** 第 k 条通道（从 0 起）的库地址：第一条就用 DATABASE_URL 本身，其余库名加 _l<k+1> */
export function laneDatabaseUrl(base, k) {
  if (k === 0) return base;
  const u = new URL(base);
  u.pathname = `/${decodeURIComponent(u.pathname.slice(1))}_l${k + 1}`;
  return u.toString();
}

/** 这个 job 的各条通道：[{ id, name, args, seconds, port, databaseUrl }] */
export function lanesOf(plan, jobId, { databaseUrl, port }) {
  const job = (plan.shards.e2eJobs ?? []).find((j) => j.id === jobId);
  if (!job) throw new Error(`测试计划里没有浏览器验收的 job「${jobId}」`);
  const byId = Object.fromEntries(plan.shards.e2e.map((s) => [s.id, s]));
  return job.lanes.map((id, k) => {
    const lane = byId[id];
    if (!lane) throw new Error(`job「${jobId}」的通道「${id}」不在测试计划的 shards.e2e 里`);
    return { ...lane, port: port + k, databaseUrl: laneDatabaseUrl(databaseUrl, k) };
  });
}

// 只有运行这些场景的合成库应用使用模拟服务。准备数据库、浏览器、单元测试及开发者的 Shell 不继承。
export function browserAppMocks(files) {
  return files.includes('e2e/oa-attendance-setup.spec.ts') ? { GEO_PROVIDER: 'mock' } : {};
}

// 只向需要布置历史短班的 Playwright 通道传本通道库，禁止沿用上层进程的同名配置。
export function attendanceFixtureEnv(files, db) {
  return { E2E_OA_FIXTURE_DB: files.some((f) => f === 'e2e/oa-attendance.spec.ts' || f === 'e2e/oa-mobile.spec.ts') ? db : '' };
}
