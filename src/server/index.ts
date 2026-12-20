import { every } from './lib/throttle';
import { buildApp } from './app';
import { purgeExpiredSessions } from './auth/session';
import { ensureInitialOwner } from './bootstrap';
import { loadConfig } from './config';
import { createSql } from './db';
import { migrate } from './migrate';
import { alignPriceItemCategories, backfillPriceItemCodes, backfillStoreLinkedCodes } from './modules/price-catalog';
import { syncProductLibraryAtStartup } from './modules/product-library';
import { convertDishLocationsAtStartup } from './modules/dish-sheet';
import { runMinuteJobs, type JobLog } from './jobs';
import { checkDevicesOnce, recoverJobs, resumeWaitingJobs } from './modules/devices';
import { dispatchKitchenTickets } from './modules/kitchen-print';
import { dispatchCupLabels } from './modules/cup-label-print';
import { sweepMobileDispatchTimeouts } from './modules/clockroom-mobile-timeout';
import { ensureMembershipLive } from './modules/membership';
import { HEARTBEAT_INTERVAL_MS } from '@shared/devices';
import { holdAppPresence } from './presence';
import { buildMpApp } from './modules/mp/app';
import { buildCanteenApp } from './modules/canteen/portal';
import { buildStaffMpApp } from './modules/staffmp';
import { opsMemorySummary } from './ops/probe-metrics';
import { pushProbeReport } from './ops/probe-push';
import { formatProbeReport, probeReport } from './ops/probe-report';

const config = loadConfig();
// 事务开着不动超过 2 分钟由数据库断开、放掉行锁（8.1.3 WL11）
const sql = createSql(config.databaseUrl, { idleInTransactionMs: 120_000 });

async function waitForDatabase(retries = 30) {
  for (let i = 1; ; i++) {
    try {
      await sql`SELECT 1`;
      return;
    } catch (error) {
      if (i >= retries) throw error;
      console.log(`等待数据库就绪…（${i}/${retries}）`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function main() {
  await waitForDatabase();
  // 应用在跑的标记（v0.7.19）：专用连接上的共享咨询锁，demo-reset 看到它就不清库（应用空闲、连接池没有连接时也看得到）
  const presence = await holdAppPresence(config.databaseUrl);
  await migrate(sql, (msg) => console.log(msg));
  // 会员体系 v2 上线（v0.7.23，只做一次）：已有会员按累计充值（含旧系统累计）定档、进初阶，周期从今天起
  const live = await ensureMembershipLive({ sql, config });
  if (live) console.log(`会员体系 v2 上线：${live.graded} 位已有会员按累计充值定档（营业日 ${live.businessDate}）`);
  await ensureInitialOwner(sql, config, (msg) => console.log(msg));
  // 价目表的项目编码（2026-12-09《ERP 供应链模块优化》需求 11，迁移 660）：存量条目一次补号（做过的不再做），记审计
  await backfillPriceItemCodes(sql, (msg) => console.log(msg));
  // 门票、餐价的项目编码（店主 2026-12-11，PL2）：还没编码的票种与四段餐接着门店的号补上（做过的不再做）
  await backfillStoreLinkedCodes(sql, (msg) => console.log(msg));
  // 按摩及助浴改过板块、收银项目类别没跟上的（店主 2026-12-18：新加的 SPA 项目要进「项目与房间」的 SPA 那一行）：按生效中的价目表对齐一次，
  // 对齐过的不再动。出错不拦启动（只记一行）：没对齐的下次改这一项或切换生效时照样跟上
  await alignPriceItemCategories(sql, (msg) => console.log(msg)).catch((e: unknown) => console.error('价目表收银项目类别对齐没做成（不拦启动）', e));
  // 商品库（店主 2026-12-11，迁移 670）：内置类目补齐、存量商品一次建档发编码（做过的不再做）；之后每分钟的任务补新来的。
  // 出错不拦启动（只记一行）：商品库是登记处，收银、开单都不靠它
  await syncProductLibraryAtStartup(
    sql,
    (msg) => console.log(msg),
    (msg, error) => console.error(msg, error),
  );
  // 菜品 SKU 表第 2 批（店主 2026-12-15 SM28「更新版本就换」）：每家店把原来的「分类在哪能点」「能点的分区」「房态点单能点的分类」
  // 换算成每道菜自己的出餐位置（做过的不再做；点单结果不变）。出错不拦启动：没换算的门店照旧按原来的设置核对
  await convertDishLocationsAtStartup(
    sql,
    (msg) => console.log(msg),
    (msg, error) => console.error(msg, error),
  );
  await purgeExpiredSessions(sql);

  const app = await buildApp(sql, config);
  // 硬件连接（v0.7.21）：开端口之前先处理上次进程留下的打印任务——还在发送的记失败、排队的接着打。
  // 开端口之后才处理的话，刚提交、正在发的新任务也会被当成上次留下的记失败（Codex 自动审查 9ca8a95）
  const deviceLog = (msg: string, err: unknown) => app.log.error({ err }, msg);
  await recoverJobs({ sql, config }, deviceLog).catch((error) => app.log.error({ err: error }, '打印任务恢复失败'));
  await app.listen({ host: config.host, port: config.port });
  app.log.info(`柚子 yuzu 已启动：http://${config.host}:${config.port}（${config.env}）`);
  // 微信小程序（小程序线）：单开的小程序端口，只挂给网关的 /api/mp/*；没设 MP_PORT 不开
  const mpApp = config.mp.port ? await buildMpApp(sql, config) : null;
  if (mpApp) {
    await mpApp.listen({ host: config.mp.host, port: config.mp.port! });
    app.log.info(`小程序端口已开：${config.mp.host}:${config.mp.port}（只给网关）`);
  }
  // staff 域名的员工端口（docs/CANTEEN.md）：8.2.47 停用柚子饭堂网页后只挂提示页与扫码打开小程序的校验文件；没设 CANTEEN_PORT 不开
  const canteenApp = config.canteen.port ? await buildCanteenApp(config) : null;
  if (canteenApp) {
    await canteenApp.listen({ host: config.canteen.host, port: config.canteen.port! });
    app.log.info(`员工端口（staff 域名提示页）已开：${config.canteen.host}:${config.canteen.port}`);
  }

  // 员工小程序「汤崎 WCP」（员工小程序线，docs/STAFF_MP.md 第 5 节）：单开的员工小程序端口，只挂 /api/staffmp/*；没设 STAFFMP_PORT 不开
  const staffMpApp = config.staffmp.port ? await buildStaffMpApp(sql, config) : null;
  if (staffMpApp) {
    await staffMpApp.listen({ host: config.staffmp.host, port: config.staffmp.port! });
    app.log.info(
      `员工小程序端口已开：${config.staffmp.host}:${config.staffmp.port}（微信一键登录${config.staffmp.mockWechat ? '用模拟微信' : config.staffmp.appId ? '已配好' : '没配，只能账号密码登录'}）`,
    );
  }

  // 每分钟的自动任务（赠金到期、会员到期处理、权益发放、生日礼、预约、会员挑战、次卡过期，见 jobs.ts）：
  // 启动时先跑一次，之后每分钟一次；生日礼每 10 分钟查一次
  const birthdayDue = every(10 * 60_000);
  const jobLog: JobLog = { info: (msg) => app.log.info(msg), error: (msg, err) => app.log.error({ err }, msg) };
  const sweep = async () => {
    await runMinuteJobs({ sql, config }, jobLog, { birthday: birthdayDue() });
    // 顺带检查应用在跑的标记（数据库重启过、专用连接断了就重新拿）
    try {
      await presence.ensure();
    } catch (error) {
      app.log.error({ err: error }, '应用在跑的标记没拿到，下一分钟重试');
    }
  };
  await sweep();
  // 操作与配置探针（进化线 E18）：每小时把最近 24 小时的汇总推到飞书多维表格。不等它、不抛错：没配凭据只记一行「未推送」，
  // 推送或查询失败只记日志，绝不影响业务（查询在只读快照里、每句 20 秒超时）
  const probeDue = every(60 * 60_000);
  let probing = false;
  const probeTick = () => {
    if (probing || !probeDue()) return;
    probing = true;
    void (async () => {
      try {
        const report = await probeReport(sql, config, { hours: 24, memory: opsMemorySummary(24) });
        const result = await pushProbeReport(report, formatProbeReport(report));
        if (result.pushed) app.log.info('探针汇总已推到飞书');
        else app.log.info(`探针汇总未推送：${result.reason}`);
      } catch (error) {
        app.log.warn({ err: error }, '探针汇总未推送：出错了（不影响业务，下一小时再试）');
      } finally {
        probing = false;
      }
    })();
  };
  // CI 的升级自检等这一行再停应用（停在半路，会员到期处理等记录会停在「没跑完」）
  app.log.info('启动时的每分钟任务已跑完一轮');
  // 上一轮还没跑完（库忙、任务多）就跳过这一轮，不叠着跑（8.1.48 后端评估第 4 节）；停机时等正在跑的这一轮收尾
  let sweeping: Promise<void> | null = null;
  const sweeper = setInterval(() => {
    if (sweeping) {
      app.log.warn('上一轮每分钟任务还没跑完，跳过这一轮');
      return;
    }
    probeTick();
    sweeping = sweep()
      .catch((error) => app.log.error({ err: error }, '每分钟任务出错，下一分钟重试'))
      .finally(() => {
        sweeping = null;
      });
  }, 60_000);

  // 硬件连接（v0.7.21）：每 2 秒查一次设备（网口心跳、终端上报超时）；打印任务的恢复在开端口之前做过了。
  // 断网打印队列（v0.7.28）：每轮心跳之后，恢复在线的打印机把等它的单子改回排队补打，等太久的不再打
  const mobileDispatchDue = every(15_000);
  let deviceCheck: Promise<void> | null = null;
  const deviceTimer = setInterval(() => {
    if (deviceCheck) return;
    deviceCheck = checkDevicesOnce({ sql })
      // 餐厅第 1 批（docs/DINING_BUFFET_ROOM.md 第 4 节）：心跳看到的状态（缺纸）先用来派发厨房单、缺纸回补，再让恢复在线的打印机补打
      .then(() => dispatchKitchenTickets({ sql, config }, { log: deviceLog }))
      // 水吧下单自动出杯贴（店主 2026-12-12）：还没交出去的杯贴交给这家店选的标签机
      .then(() => dispatchCupLabels({ sql, config }, { log: deviceLog }))
      .then(() => resumeWaitingJobs({ sql, config }, { log: deviceLog }))
      // 技师手机端派单接钟超时每 15 秒轻量扫检：确保 5 分钟倒牌与 10 分钟未起钟钟房标红/弹窗及时触发
      .then(() => (mobileDispatchDue() ? sweepMobileDispatchTimeouts({ sql, config }) : undefined))
      .then(() => undefined)
      .catch((error) => app.log.error({ err: error }, '设备心跳失败，2 秒后重试'))
      .finally(() => {
        deviceCheck = null;
      });
  }, HEARTBEAT_INTERVAL_MS);

  // 停机（8.1.3 WL11，照 close-with-grace 的做法）：收到停止信号或出现没接住的异常时，关端口、等正在处理的请求做完、断数据库，
  // 最多等 10 秒，到时间还没收完就直接退出（Docker 自动拉起）。没接住的异常写进日志、按出错退出
  let closing = false;
  const shutdown = async (reason: string, code: number) => {
    if (closing) return;
    closing = true;
    app.log.info(`收到 ${reason}，正在关闭…`);
    const force = setTimeout(() => {
      app.log.error(`${reason}：10 秒内没有收完，直接退出`);
      process.exit(code || 1);
    }, 10_000);
    force.unref();
    try {
      clearInterval(sweeper);
      clearInterval(deviceTimer);
      await app.close();
      await mpApp?.close();
      await canteenApp?.close();
      await staffMpApp?.close();
      // 正在跑的每分钟任务收尾再断库（最多等到上面的 10 秒强退）
      await sweeping;
      await presence.release();
      await sql.end({ timeout: 5 });
    } catch (error) {
      app.log.error({ err: error }, '关闭时出错');
    }
    process.exit(code);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM', 0));
  process.on('SIGINT', () => void shutdown('SIGINT', 0));
  process.on('uncaughtException', (error) => {
    app.log.fatal({ err: error }, '没接住的异常，收尾后退出');
    void shutdown('uncaughtException', 1);
  });
  process.on('unhandledRejection', (error) => {
    app.log.fatal({ err: error }, '没接住的 Promise 拒绝，收尾后退出');
    void shutdown('unhandledRejection', 1);
  });
}

main().catch(async (error) => {
  console.error('启动失败：', error);
  await sql.end({ timeout: 1 }).catch(() => {});
  process.exit(1);
});
