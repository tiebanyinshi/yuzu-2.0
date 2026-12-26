import { loadConfig, type AppConfig } from '../config';
import { createSql, type Sql } from '../db';
import { DEFAULT_STORE_ID, runInStore } from '../lib/store-context';
import { usage } from './arguments';

/**
 * 多门店（8.1.35 福田迁移，docs/FUTIAN_MIGRATION.md）：这几个导入命令带 `--store <门店代码>` 时整条命令在那家店里跑（runInStore），
 * 不带是本店（与以往一样）。门店代码从参数里拿掉，免得被当成文件名。别的命令不认 --store（daily-recon 自己处理）。
 */
const STORE_FLAG_COMMANDS = new Set(['import-hand-tags', 'import-opening', 'import-count-cards', 'import-technicians']);
async function withStoreFlag(sql: Sql, command: string | undefined, args: string[], run: () => Promise<void>): Promise<void> {
  const at = args.indexOf('--store');
  if (at < 0 || command === 'daily-recon') return run();
  if (!command || !STORE_FLAG_COMMANDS.has(command)) throw new Error(`${command ?? '这个命令'} 不按门店跑，不认 --store（认的有：${[...STORE_FLAG_COMMANDS].join('、')}、daily-recon）`);
  const code = args[at + 1]?.trim().toUpperCase();
  if (!code || code.startsWith('--')) throw new Error('--store 后面要写门店代码，如 --store FT');
  args.splice(at, 2);
  const [st] = await sql<{ id: number; name: string; active: boolean }[]>`SELECT id, name, active FROM stores WHERE code = ${code}`;
  if (!st) throw new Error(`没有代码为 ${code} 的门店（先在后台「门店与主体」建）`);
  if (!st.active) throw new Error(`门店 ${code}（${st.name}）已停用`);
  if (command === 'import-hand-tags' && args.includes('--store-list') && Number(st.id) !== DEFAULT_STORE_ID) throw new Error('--store-list 是本店（宝安）的柜号清单，不能导到别的门店');
  console.log(`门店：${code}（${st.name}）`);
  await runInStore(Number(st.id), run);
}

export interface DatabaseCommand {
  sql: Sql;
  config: AppConfig;
  command: string;
  args: string[];
}

type Action = (context: DatabaseCommand) => Promise<void>;

// 命令名和实际处理函数在这里一一对应。模块名都是代码里的常量，按所选命令载入。
// 在选择命令、校验门店和建立连接之后调用，所有命令共享同一条关闭连接的路径。
export const databaseCommands: ReadonlyMap<string, Action> = new Map<string, Action>([
  ['migrate', async (ctx) => (await import('./store')).handleMigrate(ctx)],
  ['create-owner', async (ctx) => (await import('./store')).handleCreateOwner(ctx)],
  ['reset-password', async (ctx) => (await import('./store')).handleResetPassword(ctx)],
  ['staff-retire', async (ctx) => (await import('./store')).handleStaffRetire(ctx)],
  ['membership-daily', async (ctx) => (await import('./store')).handleMembershipDaily(ctx)],
  ['import-devices', async (ctx) => (await import('./imports')).handleImportDevices(ctx)],
  ['import-hand-tags', async (ctx) => (await import('./imports')).handleImportHandTags(ctx)],
  ['import-technicians', async (ctx) => (await import('./imports')).handleImportTechnicians(ctx)],
  ['import-opening', async (ctx) => (await import('./imports')).handleImportOpening(ctx)],
  ['import-member-history', async (ctx) => (await import('./imports')).handleImportMemberHistory(ctx)],
  ['import-cost-cards', async (ctx) => (await import('./imports')).handleImportCostCards(ctx)],
  ['import-legacy', async (ctx) => (await import('./imports')).handleImportLegacy(ctx)],
  ['void-legacy-import', async (ctx) => (await import('./imports')).handleVoidLegacyImport(ctx)],
  ['legacy-samples', async (ctx) => (await import('./imports')).handleLegacySamples(ctx)],
  ['import-count-cards', async (ctx) => (await import('./imports')).handleImportCountCards(ctx)],
  ['import-benefits', async (ctx) => (await import('./imports')).handleImportBenefits(ctx)],
  ['seed-demo', async (ctx) => (await import('./demo')).handleSeedDemo(ctx)],
  ['seed-inventory-demo', async (ctx) => (await import('./demo')).handleSeedInventoryDemo(ctx)],
  ['seed-frontdesk-demo', async (ctx) => (await import('./demo')).handleSeedFrontdeskDemo(ctx)],
  ['seed-billing-demo', async (ctx) => (await import('./demo')).handleSeedBillingDemo(ctx)],
  ['seed-cs-reviews-demo', async (ctx) => (await import('./demo')).handleSeedCsReviewsDemo(ctx)],
  ['seed-legacy-demo', async (ctx) => (await import('./demo')).handleSeedLegacyDemo(ctx)],
  ['demo-prepare', async (ctx) => (await import('./demo')).handleDemoPrepare(ctx)],
  ['demo-check', async (ctx) => (await import('./demo')).handleDemoCheck(ctx)],
  ['demo-reset', async (ctx) => (await import('./demo')).handleDemoReset(ctx)],
  ['blob-check', async (ctx) => (await import('./blobs')).handleBlobCheck(ctx)],
  ['blob-mode', async (ctx) => (await import('./blobs')).handleBlobMode(ctx)],
  ['blob-backfill', async (ctx) => (await import('./blobs')).handleBlobMove(ctx)],
  ['blob-pull-back', async (ctx) => (await import('./blobs')).handleBlobMove(ctx)],
  ['blob-purge-db-copies', async (ctx) => (await import('./blobs')).handleBlobPurgeDbCopies(ctx)],
  ['blob-gc', async (ctx) => (await import('./blobs')).handleBlobGc(ctx)],
  ['blob-gc-restore', async (ctx) => (await import('./blobs')).handleBlobGcRestore(ctx)],
  ['blob-gc-mode', async (ctx) => (await import('./blobs')).handleBlobGcMode(ctx)],
  ['price-audit', async (ctx) => (await import('./reports')).handlePriceAudit(ctx)],
  ['room-legacy-prices', async (ctx) => (await import('./reports')).handleRoomLegacyPrices(ctx)],
  ['db-report', async (ctx) => (await import('./reports')).handleDbReport(ctx)],
  ['probe-report', async (ctx) => (await import('./reports')).handleProbeReport(ctx)],
  ['check', async (ctx) => (await import('./reports')).handleCheck(ctx)],
  ['fingerprint', async (ctx) => (await import('./reports')).handleFingerprint(ctx)],
  ['backup', async (ctx) => (await import('./reports')).handleBackup(ctx)],
  ['backup-loop', async (ctx) => (await import('./reports')).handleBackupLoop(ctx)],
  ['restore-blobs', async (ctx) => (await import('./reports')).handleRestoreBlobs(ctx)],
  ['daily-recon', async (ctx) => (await import('./reports')).handleDailyRecon(ctx)],
  ['balance-changes', async (ctx) => (await import('./reports')).handleBalanceChanges(ctx)],
  ['changes-since', async (ctx) => (await import('./reports')).handleChangesSince(ctx)],
  ['verify-backup', async (ctx) => (await import('./reports')).handleVerifyBackup(ctx)],
]);

export async function runDatabaseCommand(command: string, args: string[]) {
  const run = databaseCommands.get(command);
  if (!run) {
    console.log(usage());
    process.exitCode = 1;
    return;
  }
  const config = loadConfig();
  const sql = createSql(config.databaseUrl, { max: 2 });
  try {
    await withStoreFlag(sql, command, args, () => run({ sql, config, command, args }));
  } finally {
    await sql.end({ timeout: 5 });
  }
}
