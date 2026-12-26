import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { businessDateOf, ISO_DATE } from '@shared/business-date';
import { dbReport, formatDbReport } from '../ops/db-report';
import { printProbeReport } from '../ops/probe-report';
import { priceAudit } from '../modules/price-catalog/audit';
import { loadSettings } from '../modules/settings';
import { assertBackupTarget, backupDirFromEnv, backupLoop, backupPolicyFromEnv, createBackup, verifyBackup } from '../ops/backup';
import { restoreBackupBlobs } from '../ops/backup-blobs';
import { balanceChanges, balanceChangesCsv, parseLocalTime } from '../ops/balance-changes';
import { changesSince, changesSinceLines } from '../ops/changes-since';
import { consistencyChecks } from '../ops/consistency';
import { computeFingerprint, FINGERPRINT_ALGORITHM, isSupportedFingerprintAlgorithm } from '../ops/fingerprint';
import { buildDailyRecon } from '../ops/recon';
import { groupLegacyRooms, LEGACY_ISSUE_LABELS, LEGACY_MATCHED_LABELS, legacyIssueFix, ROOM_PRICE_SOURCE_LABELS } from '@shared/room-legacy-price';
import { DEFAULT_STORE_ID, forEachStore, runInStore } from '../lib/store-context';
import { scanLegacyRoomPrices } from '../modules/room-legacy-scan';
import { flag } from './arguments';
import type { DatabaseCommand } from './database';
import { prepareDb } from './prepare';

export async function handlePriceAudit({ sql, config, args }: DatabaseCommand): Promise<void> {
  // 8.1.34 价目核对（docs/PRICE_V8134.md）：默认只读；--apply 停用两类明显多余的收银项目（门票项目、与已对接项目同名的）
  await prepareDb(sql, config);
  const apply = args.includes('--apply');
  const r = await priceAudit(sql, { apply, staffId: null });
  const list = (title: string, rows: { id: number; name: string; category: string; lastSoldAt: string | null }[]) => {
    console.log(`${title}：${rows.length}`);
    for (const i of rows.slice(0, 200)) console.log(`  #${i.id} ${i.name}（${i.category || '无分类'}）${i.lastSoldAt ? ` 最近开单 ${String(i.lastSoldAt).slice(0, 10)}` : ' 没开过单'}`);
    if (rows.length > 200) console.log(`  ……另有 ${rows.length - 200} 个`);
  };
  console.log(r.activeSet ? `生效中的价目表：「${r.activeSet.title}」（#${r.activeSet.id}）` : '✗ 还没有生效的全品类价目表：先在后台导入并切换生效，再核对');
  console.log(`在售收银项目 ${r.totals.activeItems} 个：对接了价目表 ${r.totals.linked}，没对接 ${r.totals.unlinked}`);
  console.log('— 以下两类 --apply 会停用（不删；开单即占用规则在用的不动）—');
  list('价目表以前建的门票 / 夜间票项目', r.ticketItems);
  list('没对接、和已对接的在售项目同名', r.duplicates);
  console.log('— 以下只列出，由店主、店总在后台决定 —');
  list('在售、没对接价目表（价目表管不到的房费、开台费可以留着）', r.unlinked);
  list('对接了的双价项目还留着「标准」档（下次切换生效会去掉）', r.standardOnDual);
  list('价目表里在用、收银项目却停用了', r.linkedButInactive);
  if (r.protectedIds.length) console.log(`开单即占用规则在用的项目（不停用）：${r.protectedIds.map((x) => `#${x}`).join('、')}`);
  console.log(apply ? `✓ 已停用 ${r.deactivated} 个，记了审计。` : '以上为核对结果，没有写入。确认上面两类都该停用后加 --apply。');
}

export async function handleRoomLegacyPrices({ sql, config }: DatabaseCommand): Promise<void> {
  // 店主 2026-12-26（docs/ROOM_PRICE_TABLE.md 第 4.7 节）：哪些房还按旧「房间价格」收；只读，不跑迁移
  const names = new Map((await sql<{ id: number; name: string }[]>`SELECT id, name FROM stores`).map((s) => [Number(s.id), s.name]));
  const clock = new Intl.DateTimeFormat('zh-CN', { timeZone: config.timezone, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  await forEachStore(sql, async (storeId) => {
    const r = await scanLegacyRoomPrices(sql);
    console.log(`— ${names.get(storeId) ?? `门店 ${storeId}`}：看了 ${r.scanned} 间；「新房费计价」${r.newRoomFee ? '开着' : '没开'}；「按导入的房间价格」${r.catalogOn ? '开着' : '关着'} —`);
    const groups = groupLegacyRooms(r.rows);
    if (!groups.length) console.log('  ✓ 没有房还按旧价目表收，也没有收不到房费的');
    for (const g of groups) {
      console.log(`  ${g.issue ? `✗ ${LEGACY_ISSUE_LABELS[g.issue]}` : '· 只剩开着的单'}｜${g.category || '没归房型'}（${g.codes.length} 间）：${g.codes.join('、')}`);
      const by = g.legacyBy ? `（按${LEGACY_MATCHED_LABELS[g.legacyBy]}对上）` : '';
      console.log(`      价格表：${g.tableText ?? '还没设'}；旧价：${g.legacyText ?? '没有'}${by}；${ROOM_PRICE_SOURCE_LABELS[g.now]}`);
      if (g.issue) console.log(`      怎么改：${legacyIssueFix(g, r.newRoomFee)}`);
      for (const x of g.running) console.log(`      ${x.code} ${clock.format(new Date(x.since))} 开的${x.usageNo ? `（${x.usageNo}）` : ''}，照旧价收完`);
    }
  });
}

export async function handleDbReport({ sql }: DatabaseCommand): Promise<void> {
  // 数据库体检报告（8.1.54）：最耗时的查询、没用过的索引、最大的表；只读
  console.log(formatDbReport(await dbReport(sql)));
}

export async function handleProbeReport({ sql, config, args }: DatabaseCommand): Promise<void> {
  // 进化线 E18；接口与页面报错在应用进程的内存里，命令行看不到（报告里写明）
  await printProbeReport(sql, config, Number(flag(args, 'hours') ?? 24) || 24, args.includes('--json'));
}

export async function handleCheck({ sql, config }: DatabaseCommand): Promise<void> {
  const all = await consistencyChecks(sql, config.timezone);
  for (const c of all) console.log(`${c.ok ? '✓' : '✗'} ${c.label}：${c.detail}`);
  if (all.some((c) => !c.ok)) process.exitCode = 1;
}

export async function handleFingerprint({ sql, args }: DatabaseCommand): Promise<void> {
  const algoText = flag(args, 'algorithm');
  const algorithm = algoText ?? FINGERPRINT_ALGORITHM;
  if (!isSupportedFingerprintAlgorithm(algorithm)) throw new Error(`不支持的指纹算法：${algorithm}`);
  const fp = await computeFingerprint(sql, algorithm);
  const expect = flag(args, 'expect');
  if (args.includes('--json')) console.log(JSON.stringify(fp, null, 2));
  else {
    // 比对时只打印结论，不逐表列出
    if (expect === undefined) for (const t of fp.tables) console.log(`${t.name}\t${t.rows}\t${t.digest}`);
    console.log(`数据指纹：${fp.digest}`);
  }
  if (expect !== undefined) {
    const same = expect === fp.digest;
    console.log(same ? '✓ 与备份时记下的指纹一致' : `✗ 与备份时记下的指纹不同（备份时 ${expect}）`);
    if (!same) process.exitCode = 1;
  }
}

export async function handleBackup({ config, args }: DatabaseCommand): Promise<void> {
  const dir = backupDirFromEnv();
  const policy = backupPolicyFromEnv();
  await assertBackupTarget(dir, policy);
  const m = await createBackup(config, dir, flag(args, 'label') ?? 'manual', new Date(), policy);
  if (!m.verified) {
    console.error(`✗ 已导出 ${m.file}，但核验未通过：${m.verifyError}`);
    process.exitCode = 1;
    return;
  }
  const blobInfo = m.blobCount ? `，库外对象 ${m.blobCount} 个` : '';
  console.log(`✓ 已备份：${m.file}（${(m.bytes / 1024 / 1024).toFixed(1)} MB${blobInfo}）；已在临时库恢复核验，指纹 ${m.fingerprintDigest}`);
  // 自检不一致说明的是当前数据，备份本身完好：照样算备份成功，升级、恢复（往往正是为了修它）不被拦住
  const failed = m.checks!.failed;
  for (const c of failed) console.log(`✗ ${c.label}：${c.detail}`);
  if (failed.length) console.log(`· 当前数据自检有 ${failed.length} 项不一致（备份本身完好），请告知店主与 Codex`);
}

export async function handleBackupLoop({ config }: DatabaseCommand): Promise<void> {
  await backupLoop(config, backupDirFromEnv(), backupPolicyFromEnv());
}

export async function handleRestoreBlobs({ sql, config, args }: DatabaseCommand): Promise<void> {
  const file = args.find((a) => !a.startsWith('--'));
  if (!file) throw new Error('用法：restore-blobs <备份文件.dump> [--check-db]');
  const result = await restoreBackupBlobs(file, config, { sql: args.includes('--check-db') ? sql : null });
  for (const line of result.lines) console.log(line);
  if (!result.ok) process.exitCode = 1;
}

export async function handleDailyRecon({ sql, config, args }: DatabaseCommand): Promise<void> {
  // 多门店（8.0.22）：--store <门店代码> 出那家店的对账包，不给是本店（与以往一样）
  const storeCode = flag(args, 'store');
  let storeId = DEFAULT_STORE_ID;
  let dirSuffix = '';
  if (storeCode) {
    const [st] = await sql<{ id: number; code: string }[]>`SELECT id, code FROM stores WHERE code = ${storeCode.trim().toUpperCase()}`;
    if (!st) throw new Error(`没有代码为 ${storeCode} 的门店`);
    storeId = Number(st.id);
    if (storeId !== DEFAULT_STORE_ID) dirSuffix = `-${st.code}`;
  }
  await runInStore(storeId, async () => {
    // 未指定日期时按所选门店的营业日起点出对账包。
    const date = flag(args, 'date') ?? businessDateOf(new Date(), config.timezone, (await loadSettings(sql)).businessDayStartHour);
    if (!ISO_DATE.test(date)) throw new Error('--date 应为 YYYY-MM-DD');
    const recon = await buildDailyRecon(sql, config, date);
    const dir = join(flag(args, 'out') ?? './recon', `${date}${dirSuffix}`);
    await mkdir(dir, { recursive: true });
    for (const f of recon.files) await writeFile(join(dir, f.name), f.content);
    for (const line of recon.summary) console.log(line);
    console.log(`${recon.ok ? '✓' : '✗'} 对账包已写到 ${dir}（${recon.files.length} 个文件）`);
    if (!recon.ok) process.exitCode = 1;
  });
}

export async function handleBalanceChanges({ sql, config, args }: DatabaseCommand): Promise<void> {
  const sinceText = flag(args, 'since');
  const since = sinceText ? parseLocalTime(sinceText, config.timezone) : null;
  if (!since) throw new Error('用法：balance-changes --since "YYYY-MM-DD HH:MM"（门店时间）[--include-opening] [--out 文件.csv]');
  const rows = await balanceChanges(sql, since, args.includes('--include-opening'));
  const stampOf = (iso: string) => new Date(iso).toLocaleString('zh-CN', { timeZone: config.timezone, hour12: false });
  const csv = balanceChangesCsv(rows, stampOf);
  const out = flag(args, 'out');
  if (!out) {
    process.stdout.write(csv);
    return;
  }
  await writeFile(out, csv);
  console.log(`${sinceText} 之后有余额变动的会员 ${rows.length} 位，已写到 ${out}`);
}

export async function handleChangesSince({ sql, config, args }: DatabaseCommand): Promise<void> {
  const sinceText = flag(args, 'since');
  const since = sinceText ? parseLocalTime(sinceText, config.timezone) : null;
  if (!since) throw new Error('用法：changes-since --since "YYYY-MM-DD HH:MM"（门店时间）或带时区的时刻（如 2026-11-15T03:00:00Z）');
  for (const line of changesSinceLines(await changesSince(sql, since), sinceText!)) console.log(line);
}

export async function handleVerifyBackup({ config, args }: DatabaseCommand): Promise<void> {
  const file = args[0];
  if (!file) throw new Error('用法：verify-backup <备份文件.dump>');
  const result = await verifyBackup(config, file);
  for (const line of result.lines) console.log(line);
  console.log(result.ok ? '✓ 备份可以恢复，内容与备份时一致' : '✗ 备份核验没有通过');
  if (!result.ok) process.exitCode = 1;
}
