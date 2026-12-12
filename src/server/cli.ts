// 运维命令行。容器内用法：docker compose exec app node dist/server/cli.js <命令>
//
//   migrate                               执行数据库迁移
//   db-report                             数据库体检报告：最耗时的查询、没用过的索引、最大的表（只读，8.1.54）
//   blob-check [--verify]                 附件存到库外（QM14）：开关、专用卷能不能写、培训内容放在哪；--verify 逐个核对库外对象（只改核对状态）
//   blob-mode <off|read|write> --operator <店主账号>
//                                         换附件存到库外的开关（店主定了才换；换成 read、write 先核对专用卷）
//   blob-backfill --domain training --operator <店主账号> [--limit N]
//                                         把还在库里的培训内容回填到库外（开关要是 write；断点续传，搬完全量核对，QM14 S2）
//   blob-pull-back --domain training --operator <店主账号> [--limit N]
//                                         把库外的培训内容搬回库里（切回 8.3.49 以前的版本前用；开关不能是 write；搬完逐个核对摘要）
//   blob-purge-db-copies --domain <域> --operator <店主账号> [--limit N] [--batch-size N] [--dry-run] [--validate] [--skip-rollback-window] [--allow-unbacked-up] [--note <说明>]
//                                         按批清理 storage = external 行的库内旧副本（QM14 S7，默认核对回退窗口、backed_up_at 与库外 SHA-256；--validate 清零后挂并核验封口约束）
//   create-owner <账号> [--name 姓名] [--password 密码]
//                                         创建店主账号（不填密码则生成临时密码，首次登录需修改）
//   reset-password <账号>                 重置密码为临时密码
//   staff-retire --operator <总裁账号> [--keep 账号,账号] [--include-special] [--before "YYYY-MM-DD HH:MM"] [--apply]
//                                         8.2.41 停用旧账号（店主 2026-11-30）：留下总裁、技术支持部、--keep 列的（微信审核用的）与 --before 以后建的，
//                                         其余停用（专用账号要加 --include-special）；默认只预览，加 --apply 才写（docs/V8241_ACCOUNTS.md 第 6 节）
//   seed-demo [--force]                   写入合成演示数据（试用、正式环境禁止；--force 在已有演示数据时再写一遍）
//   seed-inventory-demo                   写入库存与采购合成演示数据（仅独立演示库；试用 / 正式环境与已有真实库存数据时拒绝）
//   seed-frontdesk-demo [--previous-day]  写入前台手牌与在店账单合成演示数据（仅独立演示库；试用 / 正式环境与已有真实手牌时拒绝）
//   seed-billing-demo [--previous-day]    在前台演示数据上写入结账、反结账与交班合成演示数据（仅独立演示库；试用 / 正式环境拒绝）
//                                         营业日切换后 5 个半小时内执行时提示演示单据会跨营业日；两条都加 --previous-day 时整体放到前一个营业日
//   seed-cs-reviews-demo                  写入差评评查的 22 条合成样例与客服、负责人演示账号（仅独立演示库；试用 / 正式环境与已有真实差评时拒绝）
//   import-hand-tags <清单.csv> | --store-list [--apply] [--deactivate-missing]
//                                         按清单导入手牌池（真实业务数据，默认只预览，加 --apply 才写入）；
//                                         --store-list 使用店主 2026-10-27 的 747 个真实柜号；--deactivate-missing 同时停用清单外的空闲手牌
//   price-audit [--apply]                  8.1.34 价目核对：收银项目与全品类价目表对不上、看着奇怪的地方（默认只读；--apply 停用门票项目、
//                                         与已对接项目同名的两类，不删；docs/PRICE_V8134.md）
//   import-opening <余额.csv> --operator <店主账号> [--control 人数,本金,赠金,累计充值] [--exclude <排除清单.csv>]
//                  [--source EBC] [--note 备注] [--apply]
//                                         导入旧系统（EBC）会员余额作为期初（真实业务数据，默认只预览，加 --apply 才写入）；
//                                         本金、赠金分开记「期初导入」流水，不计入充值实收；同一位会员只能有一笔有效的期初；
//                                         给了控制总数时核对「导入 + 排除清单 = 控制总数」，不一致不导入（正式环境必须给）
//   import-count-cards <旧次卡.csv> --operator <店主账号> [--batch 批次备注] [--apply]
//                                         旧次卡期初（v0.7.28）：每行一位会员的一张卡（手机号或会员号、卡名、能抵的项目与票种、总次数、剩余次数、
//                                         原售价、到期日），只记次数、不是收款；默认只预览，有一行不对整批不写，加 --apply 才写入
//   import-member-history <流水.csv> --operator <店主账号> [--source EBC] [--note 备注] [--apply]
//                                         旧 EBC 逐笔流水只读导入（v0.7.28）：按旧卡号或手机号认会员，认不出的行不导入；默认只预览，
//                                         加 --apply 才写进只读表（不进正式账），会员详情「旧系统流水」里看；同一份文件只能有一批有效导入
//   import-legacy <文件.xlsx> --operator <店主账号> [--apply] [--replace 原因]
//                                         8–10 月旧账只读对照（v0.7.10）：认出是四份原始 Excel 中的哪一份，默认只预览（行数与核验结果），
//                                         加 --apply 才写进只读表（不进正式账）；这份表已导入过时要 --replace 写原因（旧的作废）
//   void-legacy-import <导入编号> --operator <店主账号> --reason <原因>
//                                         作废一次旧账导入（页面上不再显示）
//   legacy-samples <目录>                 写出四份旧账的合成样例（结构与原表一致、内容是编的），演示与验收用
//   seed-legacy-demo                      把旧账合成样例导入演示库（仅独立演示库；试用 / 正式环境拒绝）
//   demo-prepare [--previous-day]         一条命令准备演示库（v0.7.18）：迁移 → 会员 → 库存 → 前台 → 结账 → 旧账 → 场景块（客房、技师与钟房、
//                                         餐饮与厨房、空间台账与底图、实时位置）→ 一致性自检 → 演示核对；已有的块跳过、缺的补上，不改已有记录；
//                                         场景块与已有记录对不上时整块不写并列出冲突；试用 / 正式环境拒绝
//   demo-check                            核对演示库（只读）：一致性自检、五块都在、场景块与 src/server/demo/showcase-expected.json 一致
//   demo-reset --confirm <数据库名>        重建演示库：只在 APP_ENV=development、实例标识不是 prod / shadow / test 时可用；先备份到 BACKUP_PATH
//                                         并在临时库恢复核验，通过后才清空这个库、重新 demo-prepare（请先停掉应用）
//   check                                 核对会员余额与流水、库存结存与库存流水、手牌账单与明细是否一致
//   fingerprint [--json] [--expect 摘要] [--algorithm 算法]
//                                         当前数据库的数据指纹（逐表行数与内容摘要）；--expect 不一致时退出码为 1
//   backup [--label 备注]                 立即备份一次：导出 → 临时库试恢复 → 自检、数据指纹与对象清单 → 增量拷库外对象，写到 BACKUP_PATH
//   backup-loop                           备份服务：按 BACKUP_INTERVAL_MINUTES 定时备份并清理过期文件（compose 的 backup 服务）
//   verify-backup <备份文件.dump>         演练：核对文件摘要、对象清单与 blobs/ 内容，在临时库恢复并核对数据指纹、清单 digest 与自检（不碰当前数据库）
//   blob-gc [--dry-run] [--domain 安全域] --operator <店主账号>
//                                         附件库外 GC（QM14 S4）：开关 blob_gc 为关或带 --dry-run 时只输出报告；开启时满足四条件移入隔离区、期满复查后清理
//   blob-gc-restore <对象key> --operator <店主账号>
//                                         把隔离区里的库外对象原样拿回原路径并记审计（QM14 S4）
//   blob-gc-mode <on|off> [--quarantine-days N] [--rollback-days N] --operator <店主账号>
//                                         切换附件库外 GC 开关与隔离期/回退窗口天数（默认关、7 天 / 30 天）
//   verify-blobs <备份文件.dump> [--allow-online] [--check-dest]
//                                         核对备份旁的 .blobs.json 清单与对象完整性（不连数据库；--allow-online 允许线上 YUZU_BLOB_DIR 补齐；--check-dest 同时核对恢复目标专用卷满足 B9 安全防护）
//   restore-blobs <备份文件.dump> [--check-db]
//                                         经 B9 专用卷防护校验后把备份的库外对象拷进 YUZU_BLOB_DIR（已有且对得上的跳过）；--check-db 同时核对恢复库的对象清单摘要
//   blob-offsite-check [--identity-file <私钥文件>] [--probe] [--sim-dir <目录>]
//                                         核对 S5 异地加密副本（私有 OSS + 复用既有 age 公私钥）配置、公私钥配对及可选远端探针（不连数据库）
//   blob-offsite-push [--manifest <备份.dump.blobs.json>] [--backup-dir <目录>] [--include-dumps] [--include-hourly] [--allow-online] [--state-dir <目录>] [--sim-dir <目录>] [--dry-run]
//                                         按内容寻址增量 age 加密上传库外对象到私有 OSS（只写不删不覆盖；可选 --include-dumps 同传备份本体，不连数据库）
//   blob-offsite-pull (--manifest <清单.blobs.json|.age> | --backup <yuzu-*.dump>) [--identity-file <私钥文件>] [--dest <专用卷> | --to-backup-dir <目录> [--with-dump] | --verify-only] [--sim-dir <目录>] [--check-db]
//                                         从私有 OSS 拉取密文、用离线 age 私钥流式解密并核对摘要，写回专用卷（强制 B9 防护）或恢复目录
//   daily-recon [--date YYYY-MM-DD] [--out 目录] [--store 门店代码]
//                                         每日对账包（只读）：日结汇总、结账单、部门参考表、异常清单、交班、技师业绩、客房与押金，写到 <目录>/<营业日>/
//   balance-changes --since "YYYY-MM-DD HH:MM" [--include-opening] [--out 文件.csv]
//                                         某时刻之后有余额变动的会员（只读），退回旧系统时用于回写 EBC；不给 --out 时 CSV 打到标准输出
//   changes-since --since "YYYY-MM-DD HH:MM"（门店时间）或带时区的时刻
//                                         某时刻之后写进系统的业务（只读，8.1.0）：接待、结账、充值、消费、库存单据的笔数，余额有变动的会员，
//                                         审计里的业务动作；最后一行 CHANGES=<合计>。rollback.sh 恢复升级前的备份之前用它列出会丢的数据
//   floorplan-convert <图纸.dwg|.dxf|.pdf> [--out 目录] [--scale 比例]
//                                         底图转换（RQ-004 第二段，不连数据库、不需要 DATABASE_URL）：每层 SVG 底图、spaces.geojson、
//                                         转换报告（每个图层的用途与图元数）写到目录（默认 floorplan-<文件名>）；
//                                         矢量 PDF 给了 --scale（100 或 1:100 都行）按它换算尺寸，没给时按图上的比例文字（如 1:100）
//   floorplan-sample <文件.dxf|.pdf>      写出合成的样例图纸（两层、与 docs/data/space-ledger-sample.csv 的编码对应），演示与验收用；
//                                         文件名以 .pdf 结尾时写 PDF 版（1:100、每层一页、英文文字），否则写 DXF
//   import-devices --quote [--apply]      按采购清单（12 类 81 台）登记设备（RQ-001，v0.7.21；真实门店数据，默认只预览，加 --apply 才写入，编号已有的跳过）
//   import-benefits --quote [--apply]     导入本店权益清单（会员体系 v2 第二期，v0.7.24：会员文档附录三 A 57 项与补充 2 项，导入为草稿；默认只预览，编号已有的跳过）
//   import-cost-cards <成本卡.xlsx> --operator <店主账号> [--dept kitchen] [--apply]
//                                         把厨房的成本卡 Excel 导成成本卡餐饮板块的原料与一个部门（默认出品部）的快捷成本卡（2026-12-12，
//                                         docs/COST_CARDS.md 第 12 节；真实业务数据，默认只预览，加 --apply 才写入，门店环境须店主同意；重跑没变的跳过）
//   device-selftest                       硬件连接一键自检（不连数据库、不要真机）：模拟打印机与模拟桥走一遍打印、状态、拔线恢复、读卡、扫码
//   device-printer-mock [--port 9100] [--mode normal|paper_out|cover_open|fault|silent|drop]
//                                         模拟网口打印机（不连数据库）：收到的打印内容打到屏幕上；输入 mode <模式>、stop、start、quit
//   device-usb-relay --port 9101 (--printer CUPS队列名 | --device /dev/usb/lp0 | --dir 目录) [--listen 0.0.0.0] [--allow IP,IP] [--no-status]
//                                         USB 打印中继（macOS / Linux，不连数据库，docs/HARDWARE.md 第 11 节）：把 USB 线接在这台电脑上的打印机
//                                         开成局域网里的网口（服务器直连时后台按「这台电脑的 IP + 端口」登记）；Windows 用 /tools/usb-print-relay.ps1
//   device-bridge-mock [--port 17890] [--terminal 终端编号] [--auto 秒]
//                                         模拟终端上的设备服务（桥，不连数据库）：输入 card <卡号>、scan <条码>、nfc <卡号>、unplug <键>、plug <键>、
//                                         fail、quit；--auto 每隔几秒自动发一次读卡与扫码
//   locker-bridge-mock [--port 9300] [--token 密钥]
//                                         模拟柜锁桥（不连数据库，docs/LOCKERS_V8149.md 第 3、6、7 节）：开柜、查柜门、发卡器读写清 M1 手牌、手机柜（自选柜）；
//                                         输入 card <芯片号> 放一张空白卡、remove 拿走、show 看现在的卡、take <手机柜号> <芯片号> 客人刷手牌占一个手机柜、
//                                         free <手机柜号> 释放、phones 看手机柜、quit；没给 --token 时生成一把打出来

import { importOpeningCountCards, OPENING_COUNT_CARD_HEADER, parseOpeningCountCardsCsv } from './modules/count-cards';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { businessDateOf, ISO_DATE } from '@shared/business-date';
import { ZONE_LABELS } from '@shared/frontdesk';
import { parseHandTagCsv, parseHandTagTable } from '@shared/hand-tag-import';
import { formatYuan, parseYuan } from '@shared/money';
import { ORG_DEPARTMENTS } from '@shared/positions';
import { decodeImportFile, encodingNote } from '@shared/text-decode';
import { DEFAULT_BRIDGE_PORT } from '@shared/devices';
import { decodePrintedText } from './devices/escpos';
import { startMockBridge } from './devices/mock-bridge';
import { startMockLockerBridge } from './devices/mock-locker-bridge';
import { MOCK_PRINTER_MODES, startMockPrinter, type MockPrinterMode } from './devices/mock-printer';
import { runDeviceSelftest } from './devices/selftest';
import { cupsSink, cupsStatus, deviceFileSink, dirSink, startUsbRelay } from './devices/usb-relay';
import { importDevices, importPreview } from './modules/devices';
import { checkPasswordStrength, generateTempPassword, hashPassword } from './auth/password';
import { destroyStaffSessions } from './auth/session';
import { loadConfig, resolveInstance, type AppConfig, type AppEnv } from './config';
import { createSql, type Sql } from './db';
import { writeAudit } from './lib/audit';
import { migrate } from './migrate';
import { dbReport, formatDbReport } from './ops/db-report';
import { ensureMembershipLive, runMembershipDaily } from './modules/membership';
import { backfillPriceItemCodes, backfillStoreLinkedCodes } from './modules/price-catalog';
import { syncProductLibrary } from './modules/product-library';
import { catalogImportPreview, importCatalog, runBenefitsDaily, runVisitChallenges } from './modules/benefits';
import { seedDemo, DEMO_PASSWORD } from './seed';
import { seedInventoryDemo } from './seed-inventory';
import { seedFrontdeskDemo } from './seed-frontdesk';
import { seedCsReviewDemo } from './seed-cs-reviews';
import { seedBillingDemo } from './seed-billing';
import { seedLegacyDemo } from './seed-legacy';
import { applyLegacyImport, fileMeta, LegacyParseError, parseLegacyWorkbook, previewLegacyImport, voidLegacyImport } from './modules/legacy';
import { applyCostCardImport, CostImportParseError, costImportReport, previewCostCardImport, readCostCardBook } from './modules/cost-card-import/index';
import { legacySampleFiles } from './modules/legacy/samples';
import { LEGACY_SOURCE_LABELS, type LegacyAudit } from '@shared/legacy';
import { priceAudit } from './modules/price-catalog/audit';
import { importTechnicians } from './modules/technician-import';
import { parseGradeMap, parseTechnicianTable } from '@shared/technician-import';
import { csvToTable } from '@shared/csv-read';
import { TECH_GRADE_LABELS, type TechGrade } from '@shared/technicians';
import { readXlsx, XlsxReadError } from './lib/xlsx-read';
import { STORE_HAND_TAGS_CSV } from './demo/hand-tags-2026-10-27';
import { importHandTags } from './modules/frontdesk/tags';
import { applyOpeningImport, previewOpeningImport } from './modules/opening';
import { importMemberHistory, previewMemberHistory } from './modules/member-history';
import { describeHistoryAmount, MEMBER_HISTORY_KIND_LABELS } from '@shared/member-history';
import { loadSettings } from './modules/settings';
import { createStaff } from './modules/staff';
import { assertBackupTarget, backupDirFromEnv, backupLoop, backupPolicyFromEnv, createBackup, verifyBackup } from './ops/backup';
import { checkOffsiteStore, loadAgeIdentities, loadOffsiteStoreFromEnv, pullOffsiteBlobs, pushOffsiteBlobs } from './ops/blob-offsite';
import { restoreBackupBlobs, verifyBackupBlobs } from './ops/backup-blobs';
import { balanceChanges, balanceChangesCsv, parseLocalTime } from './ops/balance-changes';
import { changesSince, changesSinceLines } from './ops/changes-since';
import { retireApply, retirePlan } from './ops/staff-retire';
import { consistencyChecks } from './ops/consistency';
import { demoSeedTime, rememberDemoAnchor } from './ops/demo-time';
import { computeFingerprint, FINGERPRINT_ALGORITHM, isSupportedFingerprintAlgorithm } from './ops/fingerprint';
import { buildDailyRecon } from './ops/recon';
import { FLOORPLAN_ROOM_LABELS } from '@shared/floorplans';
import { assertResettable, demoCheck, demoPrepare, demoReset, refuseLiveDemo, type DemoCheckResult, type PrepareResult } from './demo/prepare';
import { ShowcaseConflictError } from './demo/showcase';
import { floorplanSampleDxf, floorplanSamplePdf, FLOORPLAN_SAMPLE_EXPECTED } from './demo/floorplan-sample';
import { spacesGeoJson } from './floorplan/geojson';
import { MAX_PDF_SCALE } from './floorplan/read-pdf';
import { startConversion } from './floorplan/run';
import { FLOORPLAN_TIMEOUT_MS } from './modules/floorplans';
import { DEFAULT_STORE_ID, runInStore } from './lib/store-context';
import { BLOB_DOMAINS, initBlobStore, type BlobDomain } from './lib/blob-store';
import { BLOB_OFFLOAD_DOMAINS, BLOB_OFFLOAD_MODES, blobSummary, setBlobOffloadMode, verifyAllBlobObjects, type BlobOffloadDomain, type BlobOffloadMode } from './modules/blobs';
import { restoreQuarantinedBlob, runBlobGc, setBlobGcSettings } from './modules/blob-gc';
import { backfillDomainBlobs, pullBackDomainBlobs, type BlobMoveReport } from './modules/blob-moves';
import { DEFAULT_PURGE_BATCH_SIZE, MAX_PURGE_BATCH_SIZE, purgeDomainDbCopies } from './modules/blob-purge';

/** --control 人数,本金,赠金,累计充值（金额单位元），例如 1234,567890.12,12345,987654 */
function parseControl(text: string | undefined) {
  if (text === undefined) return null;
  const parts = text.split(/[,，]/).map((p) => p.trim());
  const count = Number(parts[0]);
  const amounts = parts.slice(1).map((p) => parseYuan(p.replace(/[¥￥元\s]/g, '')));
  if (parts.length !== 4 || !Number.isInteger(count) || count < 0 || amounts.some((a) => a === null || a < 0)) {
    throw new Error('--control 应为「人数,本金,赠金,累计充值」（金额单位元），例如 --control 1234,567890.12,12345,987654');
  }
  return { count, principal: amounts[0]!, bonus: amounts[1]!, legacyRecharged: amounts[2]! };
}

/** 读导入文件：自动识别 UTF-8 / GBK（中文 Excel、WPS 默认存 GBK），乱码时报错 */
/** 导入用的表格：.xlsx 取第一张工作表，其余按 CSV 读；返回每行的单元格文字 */
async function readTableFile(file: string): Promise<string[][]> {
  if (/\.xlsx$/i.test(file)) {
    const book = readXlsx(await readFile(file));
    const sheet = book.sheets[0];
    if (!sheet) throw new Error('表格里没有工作表');
    const last = Math.max(0, ...sheet.rows.keys());
    const out: string[][] = [];
    for (let r = 1; r <= last; r += 1) {
      const cells = sheet.rows.get(r);
      const width = cells ? Math.max(0, ...cells.keys()) + 1 : 0;
      out.push(Array.from({ length: width }, (_, c) => cells?.get(c)?.value ?? ''));
    }
    return out;
  }
  // 引号没有配对的整份拒绝（Codex 审查：不能只导前半段还报成功）
  return csvToTable(await readImportFile(file));
}

async function readImportFile(file: string): Promise<string> {
  const { text, encoding } = decodeImportFile(new Uint8Array(await readFile(file)));
  if (encoding !== 'UTF-8') console.log(`· ${encodingNote(encoding)}`);
  return text;
}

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

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

/** 试用 / 正式环境先拒绝，再看营业日（测试会话 PR #15：红线提示放在最前，不先报 --previous-day 的问题） */
function refuseLiveEnv(config: { env: string }, what: string) {
  if (config.env === 'production' || config.env === 'trial') {
    throw new Error(`当前是${config.env === 'trial' ? '试用' : '正式'}环境，禁止写入${what}演示数据。请另建独立的演示库（APP_ENV=development）再执行。`);
  }
}

function printDemoCheck(r: DemoCheckResult) {
  for (const l of r.lines) console.log(`${l.ok ? '✓' : '✗'} ${l.label}：${l.detail}`);
  for (const n of r.notes) console.log(`· ${n}`);
  console.log(r.ok ? '✓ 演示库核对通过' : '✗ 演示库与预期不一致（见上面标 ✗ 的项）');
}

function printPrepare(r: PrepareResult, startedAt: number) {
  console.log('\n演示数据：');
  for (const b of r.blocks) {
    console.log(`  ${b.written ? '已写入' : '已存在'}  ${b.block}：${b.detail}`);
    for (const item of b.items ?? []) console.log(`            · ${item}`);
  }
  for (const n of r.notes) console.log(`· ${n}`);
  console.log(`用时 ${((Date.now() - startedAt) / 1000).toFixed(1)} 秒。演示账号：店主 linlan / 前台 xiaozhou / 值班经理 zhangjl，密码均为 ${DEMO_PASSWORD}\n`);
  printDemoCheck(r.check);
}

/** 导入、作废旧账要用店主账号经办 */
async function ownerOperator(sql: ReturnType<typeof createSql>, username: string, what: string) {
  const [actor] = await sql<{ id: number; role: string; active: boolean }[]>`SELECT id, role, active FROM staff WHERE username = ${username}`;
  if (!actor || !actor.active) throw new Error(`账号「${username}」不存在或已停用`);
  if (actor.role !== 'owner') throw new Error(`${what}只能由店主账号经办`);
  return { id: Number(actor.id) };
}

function printLegacyAudit(a: LegacyAudit) {
  console.log('\n一、总览');
  for (const o of a.overview) console.log(`  ${o.label}：${o.rows} 行，${o.period}，${o.amountText}；${o.problems}`);
  console.log('二、三套账之间的差额');
  for (const c of a.crossChecks) console.log(`  ${c.title}：${c.detail}`);
  if (a.daily) {
    console.log(`三、每日平账：${a.daily.days.length} 个付款日里 ${a.daily.unbalanced} 天不平（${a.daily.tail} 天尾差不到 1 元）；${a.daily.zeroAdvanceWithSpend.length} 天打款为 0 但当天有支出`);
    const top = [...a.daily.days]
      .filter((d) => d.state === 'unbalanced')
      .sort((x, y) => Math.abs(y.diffCents) - Math.abs(x.diffCents))
      .slice(0, 5);
    if (top.length) console.log(`  差额最大：${top.map((d) => `${d.date} ${d.diffCents > 0 ? '+' : ''}${formatYuan(d.diffCents)}`).join('、')}`);
  }
  console.log('四、字段与口径问题');
  for (const f of a.fieldIssues) console.log(`  ${f.title}：${f.detail}`);
  console.log('五、12 条规则在旧账上');
  for (const r of a.rules) console.log(`  ${r.no}. ${r.title}：${r.result}`);
}

/** 不连数据库的命令（底图转换）：不需要 DATABASE_URL；处理了返回 true */
/** 逐行读标准输入（模拟设备的命令行） */
function onStdinLines(handle: (line: string) => void | Promise<void>) {
  process.stdin.setEncoding('utf8');
  let buf = '';
  process.stdin.on('data', (chunk: string) => {
    buf += chunk;
    let i: number;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) void handle(line);
    }
  });
}

async function offlineCommand(command: string | undefined, args: string[]): Promise<boolean> {
  switch (command) {
    case 'device-selftest': {
      const r = await runDeviceSelftest((line) => console.log(line));
      console.log(r.ok ? `✓ 硬件连接自检 ${r.checks.length} 项全部通过（模拟打印机、模拟桥，不连数据库、不要真机）` : `✗ 有 ${r.checks.filter((c) => !c.ok).length} 项没通过`);
      if (!r.ok) process.exitCode = 1;
      return true;
    }
    case 'device-printer-mock': {
      const mode = (flag(args, 'mode') ?? 'normal') as MockPrinterMode;
      if (!MOCK_PRINTER_MODES.includes(mode)) throw new Error(`--mode 只能是 ${MOCK_PRINTER_MODES.join(' / ')}`);
      const printer = await startMockPrinter({ host: flag(args, 'host') ?? '127.0.0.1', port: Number(flag(args, 'port') ?? 9100), mode });
      printer.onJob = (job) => console.log(`── 收到打印内容 ${job.length} 字节 ──\n${decodePrintedText(job)}\n──────────`);
      console.log(`模拟打印机在 ${printer.host}:${printer.port}（${mode}）。输入 mode <${MOCK_PRINTER_MODES.join('|')}>、stop（拔线）、start（插回）、quit`);
      onStdinLines(async (line) => {
        const [cmd, arg] = line.split(/\s+/);
        if (cmd === 'mode' && MOCK_PRINTER_MODES.includes(arg as MockPrinterMode)) printer.setMode(arg as MockPrinterMode);
        else if (cmd === 'stop') await printer.stop();
        else if (cmd === 'start') await printer.start();
        else if (cmd === 'quit') {
          await printer.close();
          process.exit(0);
        } else return console.log('不认识的命令');
        console.log('✓');
      });
      await new Promise(() => {});
      return true;
    }
    case 'device-usb-relay': {
      const port = Number(flag(args, 'port') ?? 9100);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('--port 填 1–65535 的端口（每台打印机一个）');
      const printer = flag(args, 'printer');
      const device = flag(args, 'device');
      const dir = flag(args, 'dir');
      if ([printer, device, dir].filter(Boolean).length !== 1) throw new Error('--printer（CUPS 队列名，lpstat -p 能看到）、--device（如 /dev/usb/lp0）、--dir（只存文件、不打印）三选一');
      const sink = printer ? cupsSink(printer) : device ? deviceFileSink(device) : dirSink(dir!);
      const allow = (flag(args, 'allow') ?? '')
        .split(/[,;\s]+/)
        .map((x) => x.trim())
        .filter(Boolean);
      const status = printer && !args.includes('--no-status') ? cupsStatus(printer) : undefined;
      const relay = await startUsbRelay({ host: flag(args, 'listen') ?? '0.0.0.0', port, sink, status, allow, log: (line) => console.log(`${new Date().toLocaleTimeString()} ${line}`) });
      console.log(
        `USB 打印中继在 ${relay.host}:${relay.port} → ${printer ? `打印队列「${printer}」` : device ? `设备文件 ${device}` : `目录 ${dir}（不打印）`}${allow.length ? `；只接受 ${allow.join('、')}` : ''}`,
      );
      console.log('后台「设备」登记这台打印机：接法选「经打印服务器」，IP 填这台电脑的局域网 IP，端口填上面的端口。Ctrl+C 停止。');
      await new Promise(() => {});
      return true;
    }
    case 'device-bridge-mock': {
      const bridge = await startMockBridge({ host: '127.0.0.1', port: Number(flag(args, 'port') ?? DEFAULT_BRIDGE_PORT), terminal: (flag(args, 'terminal') ?? 'TRM-MOCK-01').toUpperCase() });
      console.log(`模拟设备服务在 ${bridge.url}（终端 ${bridge.terminal}；设备 ${bridge.devices.map((d) => d.key).join('、')}）`);
      console.log('输入 card <卡号>、scan <条码>、nfc <卡号>、unplug <键>、plug <键>、fail、quit');
      const auto = Number(flag(args, 'auto') ?? 0);
      if (auto > 0) {
        let n = 0;
        setInterval(() => {
          n += 1;
          bridge.sendCard(`00${String(10000000 + n)}`);
          bridge.sendScan(`690${String(1000000000 + n)}`);
        }, auto * 1000);
      }
      onStdinLines(async (line) => {
        const [cmd, arg] = line.split(/\s+/);
        if (cmd === 'card' && arg) bridge.sendCard(arg);
        else if (cmd === 'scan' && arg) bridge.sendScan(arg);
        else if (cmd === 'nfc' && arg) bridge.sendCard(arg, 'nfc');
        else if (cmd === 'unplug' && arg) bridge.setDevice(arg, 'offline', 'DEVICE_OFFLINE');
        else if (cmd === 'plug' && arg) bridge.setDevice(arg, 'online');
        else if (cmd === 'fail') bridge.failRead();
        else if (cmd === 'quit') {
          await bridge.close();
          process.exit(0);
        } else return console.log('不认识的命令');
        console.log(`✓（${bridge.clients()} 个页面连着）`);
      });
      await new Promise(() => {});
      return true;
    }
    case 'locker-bridge-mock': {
      const token = flag(args, 'token') ?? randomBytes(24).toString('hex');
      if (token.length < 32) throw new Error('--token 至少 32 个字符（门店系统的 LOCKER_BRIDGE_TOKEN 也要这么长）');
      const bridge = await startMockLockerBridge({ host: '127.0.0.1', port: Number(flag(args, 'port') ?? 9300), token });
      console.log(`模拟柜锁桥在 ${bridge.url}`);
      console.log(`门店系统的 .env：LOCKER_DRIVER=http、LOCKER_BRIDGE_URL=${bridge.url}、LOCKER_BRIDGE_TOKEN=${token}、LOCKER_CAPABILITIES=open,doors,card,select`);
      console.log('输入 card <芯片号>（放一张空白卡）、remove（拿走）、show（看现在的卡）、take <手机柜号> <芯片号>（客人刷手牌占手机柜）、free <手机柜号>、phones、quit');
      onStdinLines(async (line) => {
        const [cmd, arg, arg2] = line.split(/\s+/);
        if (cmd === 'card' && arg) bridge.hardware.place(arg);
        else if (cmd === 'remove') bridge.hardware.place(null);
        else if (cmd === 'show') return console.log(JSON.stringify(bridge.hardware.read()));
        else if (cmd === 'take' && arg && arg2) {
          const refused = bridge.hardware.take(arg.toUpperCase(), arg2);
          return console.log(refused ? `✗ ${refused}` : `✓ 手机柜 ${arg.toUpperCase()} 被 ${arg2.toUpperCase()} 占着`);
        } else if (cmd === 'free' && arg) return console.log(`✓ ${JSON.stringify(bridge.hardware.selectRelease(arg.toUpperCase(), null))}`);
        else if (cmd === 'phones') return console.log(JSON.stringify(bridge.hardware.selectList().filter((x) => x.uid)));
        else if (cmd === 'quit') {
          await bridge.close();
          process.exit(0);
        } else return console.log('不认识的命令');
        console.log(`✓ ${JSON.stringify(bridge.hardware.read())}`);
      });
      await new Promise(() => {});
      return true;
    }
    case 'floorplan-convert': {
      const file = args[0];
      if (!file || file.startsWith('--')) throw new Error('用法：floorplan-convert <图纸.dwg|.dxf|.pdf> [--out 目录] [--scale 比例]');
      // PDF 的图纸比例 1:N：给了就按它换算（v0.7.19 起优先于图上的比例文字），没给按图上写的
      const scaleText = flag(args, 'scale');
      const pdfScale = scaleText === undefined ? undefined : Number(scaleText.trim().replace(/^1\s*[:：]\s*/, ''));
      if (pdfScale !== undefined && !(Number.isFinite(pdfScale) && pdfScale >= 1 && pdfScale <= MAX_PDF_SCALE)) {
        throw new Error(`--scale 是图纸比例 1:N 里的 N（1 到 ${MAX_PDF_SCALE}），例如 --scale 100`);
      }
      const out = flag(args, 'out') ?? `floorplan-${basename(file).replace(/\.[^.]+$/, '')}`;
      await mkdir(out, { recursive: true });
      const resultFile = join(out, 'worker-result.json');
      console.log(`转换中（单独的进程，DWG 大约要半分钟）：${file}`);
      const t0 = Date.now();
      const res = await startConversion(file, resultFile, FLOORPLAN_TIMEOUT_MS, { pdfScale }).done;
      await rm(resultFile, { force: true });
      if (!res.ok || !res.result) {
        const reason = res.error ?? '转换失败';
        throw new Error(/没有认出图纸比例/.test(reason) ? `${reason}（命令行加 --scale，例如 --scale 100 表示 1:100）` : reason);
      }
      const r = res.result;
      for (const f of r.floors) await writeFile(join(out, `${f.code}.svg`), f.svg);
      await writeFile(join(out, 'spaces.geojson'), JSON.stringify(spacesGeoJson(r.rooms, { converter: r.converter, file: basename(file) }), null, 1));
      // PDF 另写页数、换算比例与比例来源（main 定时测试报告建议：原来只打在屏幕上）
      await writeFile(join(out, 'report.json'), JSON.stringify({ ...r, ...(res.pdf ? { pdf: res.pdf } : {}), floors: r.floors.map((f) => ({ ...f, svg: undefined })) }, null, 1));
      console.log(
        `读图 ${((res.readMs ?? 0) / 1000).toFixed(1)} 秒，转换 ${(r.convertMs / 1000).toFixed(1)} 秒，共 ${((Date.now() - t0) / 1000).toFixed(1)} 秒；图元 ${r.source.entities} 个、图层 ${r.source.layers} 个`,
      );
      if (res.pdf) {
        const from = res.pdf.scaleFrom === 'text' ? '图上的比例文字' : '--scale';
        // 填的比例优先（v0.7.19）；与图上写的不同时提示
        const differ = res.pdf.scaleFrom === 'option' && res.pdf.textScale !== null && res.pdf.textScale !== res.pdf.scale ? `；图上写的是 1:${res.pdf.textScale}，按 --scale 换算` : '';
        console.log(`PDF ${res.pdf.pages} 页，按 1:${res.pdf.scale} 换算（${from}）${differ}`);
      }
      for (const f of r.floors) {
        const rooms = r.rooms.filter((x) => x.floor === f.code);
        const ok = rooms.filter((x) => x.status === 'ok').length;
        console.log(`  ${f.code}${f.title ? `（${f.title}）` : ''}：底图 ${(f.svgBytes / 1024).toFixed(0)} KB，编码 ${rooms.length} 个，配上轮廓 ${ok} 个`);
      }
      const ex = r.rooms.filter((x) => x.status !== 'ok');
      if (ex.length) console.log(`例外 ${ex.length} 个：${ex.map((x) => `${x.code}（${FLOORPLAN_ROOM_LABELS[x.status]}${x.with.length ? `：${x.with.join('、')}` : ''}）`).join('，')}`);
      for (const i of r.issues) console.log(`  · ${i.message}`);
      console.log(`已写到 ${out}/：每层 SVG、spaces.geojson、report.json`);
      return true;
    }
    case 'floorplan-sample': {
      const file = args[0];
      if (!file) throw new Error('用法：floorplan-sample <文件.dxf|.pdf>');
      const pdf = /\.pdf$/i.test(file);
      await writeFile(file, pdf ? floorplanSamplePdf() : floorplanSampleDxf());
      console.log(
        `已写出 ${file}（合成样例${pdf ? ' PDF 版，1:100' : ''}：两层、${FLOORPLAN_SAMPLE_EXPECTED.rooms} 个编码，预期结果见 src/server/demo/floorplan-expected.json${pdf ? ' 的 pdf' : ''}）`,
      );
      return true;
    }
    case 'verify-blobs': {
      const file = args.find((a) => !a.startsWith('--'));
      if (!file) throw new Error('用法：verify-blobs <备份文件.dump> [--allow-online] [--check-dest]');
      const allowOnline = args.includes('--allow-online');
      const checkDest = args.includes('--check-dest');
      const rawEnv = process.env.APP_ENV?.trim();
      const appEnv: AppEnv = rawEnv === 'production' || rawEnv === 'trial' ? rawEnv : 'development';
      const blobDir = process.env.YUZU_BLOB_DIR?.trim() ? resolve(process.env.YUZU_BLOB_DIR.trim()) : null;
      const instance = resolveInstance(appEnv, process.env.YUZU_INSTANCE);
      const localCfg = { blobDir, instance };
      const result = await verifyBackupBlobs(file, {
        allowOnlineConfig: allowOnline ? localCfg : null,
        checkDestConfig: checkDest ? localCfg : null,
      });
      for (const line of result.lines) console.log(line);
      if (!result.ok) process.exitCode = 1;
      return true;
    }
    case 'blob-offsite-check':
    case 'blob-offsite-push':
    case 'blob-offsite-pull': {
      // 严禁在命令行明文传入私钥（会暴露在 ps 进程列表与 shell 历史记录）
      if (args.includes('--identity') || args.some((a) => a.startsWith('--identity='))) {
        throw new Error('禁止通过命令行明文传入私钥（--identity）；请改用 --identity-file <私钥文件> 或 AGE_IDENTITY_FILE 环境变量');
      }
      try {
        process.loadEnvFile?.('.env');
      } catch {
        /* 宿主机无 .env 时直接读已有环境变量 */
      }
      const rawEnv = process.env.APP_ENV?.trim();
      const appEnv: AppEnv = rawEnv === 'production' || rawEnv === 'trial' || rawEnv === 'test' ? rawEnv : 'development';
      const simDir = flag(args, 'sim-dir');

      if (command === 'blob-offsite-check') {
        const loaded = loadOffsiteStoreFromEnv(process.env, { appEnv, requireRecipients: true, simDir });
        const identityFile = flag(args, 'identity-file');
        const hasIdentity = Boolean(identityFile || process.env.AGE_IDENTITY_FILE?.trim() || process.env.AGE_IDENTITY?.trim());
        const identities = hasIdentity ? await loadAgeIdentities({ identityFile }) : undefined;
        const result = await checkOffsiteStore({
          store: loaded.store,
          recipients: loaded.recipients!,
          identities,
          probe: args.includes('--probe'),
        });
        for (const line of result.lines) console.log(line);
        if (!result.ok) process.exitCode = 1;
        return true;
      }

      if (command === 'blob-offsite-push') {
        const loaded = loadOffsiteStoreFromEnv(process.env, { appEnv, requireRecipients: true, simDir });
        const manifestPath = flag(args, 'manifest');
        const backupDir = flag(args, 'backup-dir') ?? (manifestPath ? undefined : backupDirFromEnv());
        const allowOnline = args.includes('--allow-online');
        const blobDir = process.env.YUZU_BLOB_DIR?.trim() ? resolve(process.env.YUZU_BLOB_DIR.trim()) : null;
        const instance = resolveInstance(appEnv, process.env.YUZU_INSTANCE);
        const stateDirFlag = flag(args, 'state-dir');
        const result = await pushOffsiteBlobs({
          store: loaded.store,
          recipients: loaded.recipients!,
          manifestPath,
          backupDir,
          onlineConfig: allowOnline ? { blobDir, instance } : null,
          stateDir: args.includes('--no-state') ? null : stateDirFlag,
          includeDumps: args.includes('--include-dumps') || loaded.includeBackups,
          includeHourly: args.includes('--include-hourly'),
          dryRun: args.includes('--dry-run'),
        });
        for (const line of result.lines) console.log(line);
        if (!result.ok) process.exitCode = 1;
        return true;
      }

      // blob-offsite-pull
      const manifestPath = flag(args, 'manifest');
      const backupName = flag(args, 'backup');
      if (!manifestPath && !backupName) {
        throw new Error(
          '用法：blob-offsite-pull (--manifest <清单.blobs.json|.age> | --backup <yuzu-*.dump>) [--identity-file <私钥文件>] [--dest <专用卷> | --to-backup-dir <目录> [--with-dump] | --verify-only] [--sim-dir <目录>] [--check-db]',
        );
      }
      const loaded = loadOffsiteStoreFromEnv(process.env, { appEnv, requireRecipients: false, simDir });
      const identities = await loadAgeIdentities({ identityFile: flag(args, 'identity-file') });
      const destFlag = flag(args, 'dest');
      const blobDir = destFlag ? resolve(destFlag) : process.env.YUZU_BLOB_DIR?.trim() ? resolve(process.env.YUZU_BLOB_DIR.trim()) : null;
      const instance = resolveInstance(appEnv, process.env.YUZU_INSTANCE);
      const checkDb = args.includes('--check-db');
      const dbSql = checkDb ? createSql(loadConfig().databaseUrl, { max: 1 }) : null;
      try {
        const result = await pullOffsiteBlobs({
          store: loaded.store,
          identities,
          manifestPath,
          backupName,
          verifyOnly: args.includes('--verify-only'),
          toBackupDir: flag(args, 'to-backup-dir'),
          withDump: args.includes('--with-dump'),
          destConfig: { blobDir, instance },
          sql: dbSql,
        });
        for (const line of result.lines) console.log(line);
        if (!result.ok) process.exitCode = 1;
      } finally {
        await dbSql?.end({ timeout: 5 });
      }
      return true;
    }
    default:
      return false;
  }
}

/** 迁移，并做只做一次的上线处理（会员体系 v2：已有会员按累计充值定档，v0.7.23）；应用启动时同样先做 */
async function prepareDb(sql: Sql, config: AppConfig, log?: (msg: string) => void): Promise<string[]> {
  const applied = await migrate(sql, log);
  const live = await ensureMembershipLive({ sql, config });
  if (live) (log ?? console.log)(`会员体系 v2 上线：${live.graded} 位已有会员按累计充值定档（营业日 ${live.businessDate}）`);
  // 价目表项目编码（2026-12-09 需求 11）：迁移后给还没编码的条目补一次，有编码的不动；与启动时那一次是同一个函数
  await backfillPriceItemCodes(sql, log ?? console.log);
  await backfillStoreLinkedCodes(sql, log ?? console.log);
  // 商品库：内置类目补齐、还没建档的商品建档（与启动时那一次是同一个函数）
  await syncProductLibrary(sql, log ?? console.log);
  return applied;
}

async function main() {
  const [command, ...args] = process.argv.slice(2);
  if (await offlineCommand(command, args)) return;
  const config = loadConfig();
  const sql = createSql(config.databaseUrl, { max: 2 });
  try {
    await withStoreFlag(sql, command, args, async () => {
      switch (command) {
        case 'migrate': {
          const applied = await prepareDb(sql, config, console.log);
          console.log(applied.length ? `完成，共应用 ${applied.length} 个迁移。` : '数据库已是最新结构。');
          break;
        }
        case 'create-owner': {
          const username = args[0]?.toLowerCase();
          if (!username) throw new Error('用法：create-owner <账号> [--name 姓名] [--password 密码]');
          await prepareDb(sql, config);
          const password = flag(args, 'password') ?? generateTempPassword();
          const weak = checkPasswordStrength(password);
          if (weak) throw new Error(weak);
          const id = await createStaff(sql, {
            username,
            displayName: flag(args, 'name') ?? '店主',
            role: 'owner',
            password,
            mustChangePassword: true,
          });
          await writeAudit(sql, { staffId: null, action: 'staff_created', targetType: 'staff', targetId: id, detail: { username, via: 'cli' } });
          console.log(`已创建店主「${username}」，临时密码：${password}\n首次登录后需要修改密码。`);
          break;
        }
        case 'reset-password': {
          const username = args[0]?.toLowerCase();
          if (!username) throw new Error('用法：reset-password <账号>');
          const password = generateTempPassword();
          const rows = await sql<{ id: number }[]>`
          UPDATE staff SET password_hash = ${await hashPassword(password)}, must_change_password = true, active = true, updated_at = now()
          WHERE username = ${username} RETURNING id`;
          if (!rows[0]) throw new Error(`账号「${username}」不存在`);
          await destroyStaffSessions(sql, rows[0].id);
          await writeAudit(sql, { staffId: null, action: 'staff_password_reset', targetType: 'staff', targetId: rows[0].id, detail: { via: 'cli' } });
          console.log(`已重置「${username}」的密码，临时密码：${password}\n首次登录后需要修改密码。`);
          break;
        }
        case 'staff-retire': {
          const operatorName = flag(args, 'operator')?.toLowerCase();
          const usage = '用法：staff-retire --operator <总裁账号> [--keep 账号,账号] [--include-special] [--before "YYYY-MM-DD HH:MM"] [--apply]';
          if (!operatorName) throw new Error(usage);
          await prepareDb(sql, config);
          const [operator] = await sql<{ id: number; role: string; position: string | null; active: boolean }[]>`
            SELECT id, role, position, active FROM staff WHERE username = ${operatorName}`;
          if (!operator?.active || !(operator.position === 'president' || (!operator.position && operator.role === 'owner'))) {
            throw new Error(`「${operatorName}」不是在职的总裁账号：停用账号要记在总裁名下`);
          }
          const beforeText = flag(args, 'before');
          const before = beforeText ? parseLocalTime(beforeText, config.timezone) : new Date();
          if (!before) throw new Error(usage);
          const opts = { keep: (flag(args, 'keep') ?? '').split(','), includeSpecial: args.includes('--include-special'), before };
          const plan = await retirePlan(sql, opts);
          const kept = plan.filter((r) => r.keep);
          const gone = plan.filter((r) => !r.keep);
          console.log(`在职账号 ${plan.length} 个：留下 ${kept.length} 个，停用 ${gone.length} 个`);
          for (const r of kept) console.log(`  留下  ${r.username}  ${r.displayName}  （${r.keep}）`);
          for (const r of gone)
            console.log(`  停用  ${r.username}  ${r.displayName}  ${r.position ?? r.role}  建于 ${new Date(r.createdAt).toLocaleString('zh-CN', { timeZone: config.timezone, hour12: false })}`);
          if (!args.includes('--apply')) {
            console.log('以上为预览，没有写入。核对留下的有总裁与微信审核用的账号（没有的用 --keep 加上）后，加 --apply 执行（正式服须店主同意）。');
            break;
          }
          const today = businessDateOf(new Date(), config.timezone, 0);
          const r = await retireApply(sql, opts, Number(operator.id), today);
          console.log(`✓ 已停用 ${r.retired} 个账号（登录会话作废，建过档案的记离职 ${today}），解开饭卡 ${r.unlinked} 张。要用回来的在「组织架构」里办理复职。`);
          break;
        }
        case 'seed-demo': {
          await prepareDb(sql, config);
          const result = await seedDemo(sql, config, { force: args.includes('--force') });
          if (result.skipped) {
            console.log('已存在演示数据，跳过。');
          } else {
            console.log(`已写入演示数据：${result.members} 位合成会员。`);
            console.log(`演示账号：店主 ${result.owner} / 店员 ${result.clerk}，密码均为 ${DEMO_PASSWORD}`);
          }
          break;
        }
        case 'seed-inventory-demo': {
          await prepareDb(sql, config);
          const result = await seedInventoryDemo(sql, config);
          if (result.skipped) {
            console.log('已存在库存演示数据，跳过。');
          } else {
            console.log(`已写入库存演示数据：${result.materials} 项物料、${result.suppliers} 家供应商、${result.purchaseOrders} 张采购单、${result.docs} 张单据。`);
            console.log(`演示账号：店主 linlan / 物资经办 lixiao / 采购对账 zhouyi，密码均为 ${DEMO_PASSWORD}`);
          }
          break;
        }
        case 'seed-frontdesk-demo': {
          refuseLiveEnv(config, '前台');
          await prepareDb(sql, config);
          // 营业日切换后不久灌数据会跨营业日（PR #13 复核 P2-3）：提示，或按 --previous-day 整体放到前一个营业日
          const t = await demoSeedTime(sql, { timeZone: config.timezone, kind: 'frontdesk', previousDay: args.includes('--previous-day') });
          if (t.warning) console.warn(`⚠ ${t.warning}`);
          const result = await seedFrontdeskDemo(sql, config, { now: t.now });
          if (result.skipped) {
            console.log('已存在前台演示数据，跳过。');
          } else {
            if (t.anchored && t.now) await rememberDemoAnchor(sql, t.now);
            if (t.notice) console.log(`· ${t.notice}`);
            console.log(`已写入前台演示数据：${result.tags} 张手牌、${result.inStore} 位在店客人。预期结果见 src/server/demo/frontdesk-expected.json`);
            console.log(`演示账号：店主 linlan / 前台 xiaozhou / 值班经理 zhangjl，密码均为 ${DEMO_PASSWORD}`);
          }
          break;
        }
        case 'seed-billing-demo': {
          refuseLiveEnv(config, '结账');
          await prepareDb(sql, config);
          const t = await demoSeedTime(sql, { timeZone: config.timezone, kind: 'billing', previousDay: args.includes('--previous-day') });
          if (t.warning) console.warn(`⚠ ${t.warning}`);
          const result = await seedBillingDemo(sql, config, { now: t.now });
          if (result.skipped) {
            console.log('已存在结账演示数据，跳过。');
          } else {
            if (t.notice) console.log(`· ${t.notice}`);
            console.log(`已写入结账演示数据：${result.checkouts} 张结账单、${result.voided} 张反结账，以及一个已交班的班次。预期结果见 src/server/demo/billing-expected.json`);
            console.log(`演示账号：收银员 chenyin / 值班经理 zhangjl / 店主 linlan，密码均为 ${DEMO_PASSWORD}`);
          }
          break;
        }
        case 'import-devices': {
          if (!args.includes('--quote')) throw new Error('用法：import-devices --quote [--apply]（按需求文档里的采购清单登记设备，默认只预览）');
          await prepareDb(sql, config);
          const preview = await importPreview(sql);
          console.log(`采购清单共 ${preview.total} 台：会新建 ${preview.create.length} 台，编号已有、跳过 ${preview.skipped.length} 台`);
          for (const d of preview.create.slice(0, 200)) console.log(`  ${d.code}  ${d.name}（${d.area}）`);
          if (!args.includes('--apply')) {
            console.log('以上为预览，没有写入。确认无误后加 --apply 执行导入（真实门店数据，门店环境须店主同意）；IP、端口、所属终端由现场在后台「设备」填。');
            break;
          }
          const r = await importDevices(sql, null);
          console.log(`✓ 已导入：新建 ${r.created} 台，跳过 ${r.skipped} 台。`);
          break;
        }
        case 'import-hand-tags': {
          const storeList = args.includes('--store-list');
          const file = args.find((a) => !a.startsWith('--'));
          if (!storeList && !file) throw new Error('用法：import-hand-tags <清单.csv> | --store-list [--apply] [--deactivate-missing]');
          await prepareDb(sql, config);
          // 8.1.35：.xlsx 也认（福田旧系统的「手牌管理导入模板」，带手牌 ID 芯片号）
          const parsed = storeList ? parseHandTagCsv(STORE_HAND_TAGS_CSV) : /\.xlsx$/i.test(file!) ? parseHandTagTable(await readTableFile(file!)) : parseHandTagCsv(await readImportFile(file!));
          if (parsed.errors.length) {
            for (const e of parsed.errors.slice(0, 20)) console.log(`✗ 第 ${e.line} 行：${e.message}`);
            throw new Error(`清单有 ${parsed.errors.length} 处需要修改，未导入`);
          }
          const apply = args.includes('--apply');
          const report = await importHandTags(sql, { rows: parsed.rows, deactivateMissing: args.includes('--deactivate-missing'), dryRun: !apply }, { staffId: null, via: 'cli' });
          console.log(`清单共 ${report.total} 个柜号：`);
          for (const g of report.groups) {
            console.log(`  ${ZONE_LABELS[g.zone].title} ${g.kind === 'vip' ? `VIP 第 ${g.vipLevel} 级` : `普通柜 ${g.area || ''} 区`}：${g.count}`);
          }
          console.log(`新建 ${report.created} · 更新 ${report.updated} · 未变 ${report.unchanged} · 停用清单外 ${report.deactivated}`);
          for (const b of report.blocked) console.log(`  未改动 ${b.code}：${b.reason}`);
          console.log(apply ? '✓ 已导入。' : '以上为预览，没有写入。确认无误后加 --apply 执行导入。');
          break;
        }
        case 'price-audit': {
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
          break;
        }
        case 'import-technicians': {
          // 8.1.35 福田迁移第二批（docs/FUTIAN_MIGRATION.md 第 2.4 节）：旧系统「技师导入模板」（xlsx 或 csv），配 --store 导到那家店
          const file = args.find((a, i) => !a.startsWith('--') && !['--skip-group', '--grade-map'].includes(args[i - 1] ?? ''));
          if (!file) throw new Error('用法：import-technicians <技师导入模板.xlsx|csv> [--store 门店代码] [--grade-map 一星=专业,五星=资深] [--skip-group 测试组,培训组] [--skip-invalid] [--apply]');
          await prepareDb(sql, config);
          const gradeMap = parseGradeMap(flag(args, 'grade-map') ?? '');
          if (typeof gradeMap === 'string') throw new Error(gradeMap);
          const parsed = parseTechnicianTable(await readTableFile(file), { gradeMap });
          for (const e of parsed.errors.slice(0, 50)) console.log(`✗ 第 ${e.line} 行：${e.message}`);
          if (parsed.errors.length > 50) console.log(`  ……另有 ${parsed.errors.length - 50} 处`);
          if (parsed.errors.length && !args.includes('--skip-invalid')) throw new Error(`有 ${parsed.errors.length} 行要改，整批没有导入（改好后重新预览；或加 --skip-invalid 只导没问题的）`);
          const apply = args.includes('--apply');
          const r = await importTechnicians(sql, parsed.rows, { apply, staffId: null, skipGroups: (flag(args, 'skip-group') ?? '').split(/[,，]/) });
          console.log(
            `表里 ${r.total} 位（问题行另计 ${parsed.errors.length}）：新建 ${r.created} 位（${
              Object.entries(r.byGrade)
                .map(([g, n]) => `${TECH_GRADE_LABELS[g as TechGrade]} ${n}`)
                .join('、') || '无'
            }），技师号已有跳过 ${r.existing.length} 位，按组别跳过 ${r.skippedByGroup} 位`,
          );
          if (r.groupsCreated.length) console.log(`新建分组 ${r.groupsCreated.length} 个：${r.groupsCreated.join('、')}`);
          if (r.groupsReactivated.length) console.log(`重新启用停用了的分组 ${r.groupsReactivated.length} 个：${r.groupsReactivated.join('、')}`);
          console.log(apply ? '✓ 已导入，记了审计。' : '以上为预览，没有写入。确认无误后加 --apply（真实门店数据，门店环境须店主同意）。');
          break;
        }
        case 'import-opening': {
          const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
          const username = flag(args, 'operator')?.toLowerCase();
          if (!file || !username) {
            throw new Error('用法：import-opening <余额.csv> --operator <店主账号> [--control 人数,本金,赠金,累计充值] [--exclude <排除清单.csv>] [--source EBC] [--note 备注] [--apply]');
          }
          await prepareDb(sql, config);
          const [actor] = await sql<{ id: number; username: string; displayName: string; role: string; active: boolean }[]>`
          SELECT id, username, display_name, role, active FROM staff WHERE username = ${username}`;
          if (!actor || !actor.active) throw new Error(`账号「${username}」不存在或已停用`);
          if (actor.role !== 'owner') throw new Error('期初导入只能由店主账号经办');
          const csv = await readImportFile(file);
          const excludeFile = flag(args, 'exclude');
          const body = {
            source: flag(args, 'source') ?? 'EBC',
            fileName: basename(file),
            note: flag(args, 'note') ?? '',
            csv,
            control: parseControl(flag(args, 'control')),
            excludedCsv: excludeFile ? await readImportFile(excludeFile) : '',
          };
          const deps = { sql, config };
          const preview = await previewOpeningImport(deps, body);
          console.log(`文件共 ${preview.total} 位会员：新建档案 ${preview.createCount} · 匹配已有会员 ${preview.matchCount} · 余额为 0 只建档 ${preview.zeroCount}`);
          console.log(`期初本金 ${formatYuan(preview.principalTotal)} · 期初赠金 ${formatYuan(preview.bonusTotal)} · 旧系统累计充值 ${formatYuan(preview.legacyRechargedTotal)}`);
          if (preview.control) {
            const { expected: e, excluded: x } = preview.control;
            console.log(`EBC 控制总数：${e.count} 位 · 本金 ${formatYuan(e.principal)} · 赠金 ${formatYuan(e.bonus)} · 累计充值 ${formatYuan(e.legacyRecharged)}`);
            if (x.count) console.log(`排除清单：${x.count} 位 · 本金 ${formatYuan(x.principal)} · 赠金 ${formatYuan(x.bonus)} · 累计充值 ${formatYuan(x.legacyRecharged)}`);
            for (const m of preview.control.mismatches) console.log(`✗ ${m}`);
            console.log(preview.control.ok ? '✓ 导入 + 排除 = 控制总数，四项一致' : '✗ 与控制总数不一致：不能导入');
            if (!preview.control.ok) process.exitCode = 1;
          } else {
            console.log('· 没有给 EBC 控制总数（--control 人数,本金,赠金,累计充值），没有比对；正式环境导入时必须给');
          }
          if (preview.errors.length) {
            for (const e of preview.errors.slice(0, 30)) console.log(`✗ 第 ${e.line} 行：${e.message}`);
            throw new Error(`有 ${preview.errors.length} 处需要修改，未导入`);
          }
          if (!args.includes('--apply')) {
            console.log('以上为预览，没有写入。确认无误后加 --apply 执行导入。');
            break;
          }
          const report = await applyOpeningImport(
            deps,
            { ...body, clientKey: randomUUID() },
            { actor: { id: actor.id, username: actor.username, displayName: actor.displayName, role: 'owner', duties: [], mustChangePassword: false } },
            { via: 'cli' },
          );
          console.log(`✓ 已导入，批次 ${report.importNo}：${report.total} 位会员，本金 ${formatYuan(report.principalTotal)}，赠金 ${formatYuan(report.bonusTotal)}。`);
          console.log('请运行 check 核对：期初 + 本日变动 = 期末。');
          break;
        }
        case 'import-member-history': {
          // 旧 EBC 逐笔流水只读导入（v0.7.28 ⑩）：默认只预览，加 --apply 才写入（真实业务数据，门店环境须店主同意）
          const file = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--'));
          const username = flag(args, 'operator')?.toLowerCase();
          if (!file || !username) throw new Error('用法：import-member-history <流水.csv> --operator <店主账号> [--source EBC] [--note 备注] [--apply]');
          await prepareDb(sql, config);
          const [actor] = await sql<{ id: number; username: string; displayName: string; role: string; active: boolean }[]>`
          SELECT id, username, display_name, role, active FROM staff WHERE username = ${username}`;
          if (!actor || !actor.active) throw new Error(`账号「${username}」不存在或已停用`);
          if (actor.role !== 'owner') throw new Error('旧系统流水导入只能由店主账号经办');
          const body = { source: flag(args, 'source') ?? 'EBC', fileName: basename(file), note: flag(args, 'note') ?? '', csv: await readImportFile(file) };
          const deps = { sql, config };
          const p = await previewMemberHistory(deps, body);
          console.log(
            `文件共 ${p.totalRows} 行：认出会员 ${p.matchedRows} 行（${p.memberCount} 位会员；按旧卡号 ${p.byLegacyNo}、按手机号 ${p.byPhone}）· 认不出会员 ${p.unmatched.count} 行（不导入）`,
          );
          if (p.firstAt)
            console.log(
              `时间从 ${p.firstAt.slice(0, 10)} 到 ${p.lastAt!.slice(0, 10)}；${p.byKind.map((k) => `${MEMBER_HISTORY_KIND_LABELS[k.kind]} ${k.count} 笔 ${describeHistoryAmount(k.amount)}`).join('，')}`,
            );
          for (const u of p.unmatched.lines.slice(0, 20)) console.log(`· 第 ${u.line} 行认不出会员（手机号 ${u.phone || '—'}，旧卡号 ${u.legacyNo || '—'}）`);
          if (p.duplicateOf) console.log(`✗ 这份文件已经导入过（批次 ${p.duplicateOf}），要重新导入请先在页面上作废那一批`);
          if (p.errors.length) {
            for (const e of p.errors.slice(0, 30)) console.log(`✗ 第 ${e.line} 行：${e.message}`);
            throw new Error(`有 ${p.errors.length} 行格式不对，未导入`);
          }
          if (p.duplicateOf) throw new Error('同一份文件不能重复导入');
          if (!args.includes('--apply')) {
            console.log('以上为预览，没有写入。确认无误后加 --apply 执行导入（只读，不进正式账）。');
            break;
          }
          const report = await importMemberHistory(
            deps,
            { ...body, clientKey: randomUUID() },
            { actor: { id: actor.id, username: actor.username, displayName: actor.displayName, role: 'owner', duties: [], mustChangePassword: false } },
          );
          console.log(`✓ 已导入，批次 ${report.importNo}：${report.matchedRows} 行、${report.memberCount} 位会员；会员详情「旧系统流水」里看。`);
          break;
        }
        case 'import-cost-cards': {
          const file = args.find((a, i) => !a.startsWith('--') && !['--operator', '--dept'].includes(args[i - 1] ?? ''));
          const username = flag(args, 'operator')?.toLowerCase();
          if (!file || !username) throw new Error('用法：import-cost-cards <成本卡.xlsx> --operator <店主账号> [--dept kitchen] [--apply]');
          const dept = flag(args, 'dept') ?? 'kitchen';
          if (!ORG_DEPARTMENTS.some((d) => d.key === dept)) throw new Error(`没有「${dept}」这个部门（--dept 写部门代码，如 kitchen 出品部、dining 餐饮部）`);
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '成本卡导入');
          const buf = await readFile(file);
          const meta = fileMeta(basename(file), buf);
          let raw;
          try {
            raw = readCostCardBook(buf);
          } catch (e) {
            if (e instanceof CostImportParseError || e instanceof XlsxReadError) throw new Error(`✗ ${e.message}`);
            throw e;
          }
          console.log(`文件：${meta.fileName}（${(meta.bytes / 1024).toFixed(0)} KB，摘要 ${meta.sha256.slice(0, 12)}）`);
          const preview = await previewCostCardImport(sql, raw, dept);
          for (const line of costImportReport(preview)) console.log(line);
          if (preview.plan.errors.length) throw new Error('✗ 表里有上面这几处不对，没有写入。');
          if (!args.includes('--apply')) {
            console.log('\n以上是预览，没有写入。核对无误后加 --apply 写入（真实业务数据，门店环境须店主同意）。');
            break;
          }
          try {
            const r = await applyCostCardImport({ sql, config }, raw, { operatorId: actor.id, dept, fileName: meta.fileName, sha256: meta.sha256 });
            console.log(
              `✓ 已导入：新建原料 ${r.itemsCreated} 样（沿用已有 ${r.itemsReused} 样）；快捷成本卡新建 ${r.quicksCreated} 张、换成新卡 ${r.quicksReplaced} 张、没变跳过 ${r.quicksSame} 张。在 ERP「供应链 → 成本卡 → 我要建单」上方看。`,
            );
          } catch (e) {
            if (e instanceof CostImportParseError) throw new Error(`✗ ${e.message}`);
            throw e;
          }
          break;
        }
        case 'import-legacy': {
          const file = args.find((a, i) => !a.startsWith('--') && !['--operator', '--replace'].includes(args[i - 1] ?? ''));
          const username = flag(args, 'operator')?.toLowerCase();
          if (!file || !username) throw new Error('用法：import-legacy <文件.xlsx> --operator <店主账号> [--apply] [--replace 原因]');
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '旧账导入');
          const buf = await readFile(file);
          let parsed;
          try {
            parsed = parseLegacyWorkbook(buf);
          } catch (e) {
            if (e instanceof LegacyParseError) throw new Error(`✗ ${e.message}`);
            throw e;
          }
          const meta = fileMeta(basename(file), buf);
          const { audit, existing } = await previewLegacyImport(sql, parsed, meta);
          console.log(`文件：${meta.fileName}（${(meta.bytes / 1024).toFixed(0)} KB，摘要 ${meta.sha256.slice(0, 12)}）`);
          console.log(
            `认出是「${LEGACY_SOURCE_LABELS[parsed.source]}」：${parsed.sheets.map((s) => `「${s.name}」${s.rows} 行`).join('、')}${parsed.images.size ? `；单元格图 ${parsed.images.size} 张` : ''}`,
          );
          for (const w of parsed.warnings) console.log(`· ${w}`);
          for (const [k, v] of Object.entries(parsed.fileTotals)) console.log(`· 表里自带的合计「${k}」：${formatYuan(v)}`);
          printLegacyAudit(audit);
          if (existing)
            console.log(
              existing.sha256 === meta.sha256
                ? '· 同一个文件已经导入过（再导入直接返回原来那次）'
                : `· 这份表已经导入过（第 ${existing.id} 次导入：${existing.fileName}）；换成这个文件要加 --replace "原因"`,
            );
          if (!args.includes('--apply')) {
            console.log('\n以上是预览，没有写入。核对无误后加 --apply 写进只读表（不进正式账）。');
            break;
          }
          const r = await applyLegacyImport(sql, parsed, meta, { operatorId: actor.id, replaceReason: flag(args, 'replace') ?? null });
          console.log(
            r.replayed
              ? `同一个文件已经导入过：第 ${r.importId} 次导入，没有重复写入。`
              : `已写入只读表：第 ${r.importId} 次导入${r.voidedId ? `（第 ${r.voidedId} 次导入已作废）` : ''}。在 ERP「费用与备用金 → 旧账对照」查看。`,
          );
          break;
        }
        case 'void-legacy-import': {
          const id = Number(args[0]);
          const username = flag(args, 'operator')?.toLowerCase();
          const reason = flag(args, 'reason');
          if (!Number.isInteger(id) || id <= 0 || !username || !reason) throw new Error('用法：void-legacy-import <导入编号> --operator <店主账号> --reason <原因>');
          const actor = await ownerOperator(sql, username, '作废旧账导入');
          await voidLegacyImport(sql, id, reason, actor.id);
          console.log(`已作废第 ${id} 次旧账导入。`);
          break;
        }
        case 'legacy-samples': {
          const dir = args[0];
          if (!dir) throw new Error('用法：legacy-samples <目录>');
          await mkdir(dir, { recursive: true });
          for (const f of legacySampleFiles()) {
            await writeFile(join(dir, f.name), f.data);
            console.log(`已写出 ${join(dir, f.name)}`);
          }
          console.log('这四份是合成样例（内容是编的），导入后的核验结果见 src/server/demo/legacy-expected.json');
          break;
        }
        case 'seed-cs-reviews-demo': {
          refuseLiveEnv(config, '差评');
          await prepareDb(sql, config);
          const result = await seedCsReviewDemo(sql, config);
          if (result.skipped) console.log('已存在差评演示数据，跳过。');
          else {
            console.log(`已写入差评演示数据：${result.reviews} 条（没闭环 ${result.open} 条）。预期结果见 src/server/demo/cs-reviews-expected.json`);
            console.log(`演示账号：客服部 kefu / 前厅部负责人 qianting / 出品部负责人 chupin，密码均为 ${DEMO_PASSWORD}`);
          }
          break;
        }
        case 'seed-legacy-demo': {
          refuseLiveEnv(config, '旧账');
          await prepareDb(sql, config);
          const result = await seedLegacyDemo(sql, config);
          if (result.skipped) console.log('已经有旧账导入，跳过。');
          else {
            for (const f of result.files) console.log(`已导入 ${f.name}：「${LEGACY_SOURCE_LABELS[f.source]}」${f.rows} 行（第 ${f.importId} 次导入）`);
            console.log(`导入人：${result.operator}。预期结果见 src/server/demo/legacy-expected.json；在 ERP「费用与备用金 → 旧账对照」查看。`);
          }
          break;
        }
        case 'demo-prepare': {
          refuseLiveDemo(config);
          const startedAt = Date.now();
          try {
            const r = await demoPrepare(sql, config, { previousDay: args.includes('--previous-day'), log: (l) => console.log(l) });
            printPrepare(r, startedAt);
            if (!r.check.ok) process.exitCode = 1;
          } catch (error) {
            if (error instanceof ShowcaseConflictError) console.log('· 前面几块已按顺序准备（已有的跳过），只有场景块没写');
            throw error;
          }
          break;
        }
        case 'demo-check': {
          const r = await demoCheck(sql, config);
          printDemoCheck(r);
          if (!r.ok) process.exitCode = 1;
          break;
        }
        case 'demo-reset': {
          const startedAt = Date.now();
          assertResettable(config);
          const dir = backupDirFromEnv();
          await assertBackupTarget(dir, backupPolicyFromEnv());
          const r = await demoReset(sql, config, { confirm: flag(args, 'confirm'), backupDir: dir, log: (l) => console.log(l) });
          printPrepare(r.prepare, startedAt);
          if (!r.prepare.check.ok) process.exitCode = 1;
          break;
        }
        case 'blob-check': {
          // 附件存到库外（QM14 S1，docs/BLOB_OFFLOAD.md）：开关、专用卷、培训内容放在哪、登记的对象；--verify 逐个核对库外对象（只改核对状态）
          await prepareDb(sql, config);
          const store = await initBlobStore(config);
          const sum = await blobSummary(sql, config);
          console.log(`开关 blob_offload：${sum.mode}（分域：${BLOB_OFFLOAD_DOMAINS.map((d) => `${d}=${sum.domains[d]}`).join('、')}）`);
          console.log(
            `开关 blob_gc：${sum.gc.enabled ? '开' : '关'}（隔离期 ${sum.gc.quarantineDays} 天，回退窗口 ${sum.gc.rollbackWindowDays} 天；隔离区活跃 ${sum.quarantine.n} 个 / ${sum.quarantine.bytes} 字节）`,
          );
          console.log(store ? `专用卷：${config.blobDir}（${sum.health!.ok ? '能写' : `不能写：${sum.health!.problem}`}）` : '专用卷：没配 YUZU_BLOB_DIR（全部在库里）');
          const fmtTable = (label: string, t: { db: number; external: number; externalWithDbCopy: number; externalDbCopyBytes: string }) => {
            const copy = t.externalWithDbCopy > 0 ? `（其中库内仍留旧副本 ${t.externalWithDbCopy} 份 / ${t.externalDbCopyBytes} 字节）` : '';
            console.log(`${label}：库里 ${t.db} 份，库外 ${t.external} 份${copy}`);
          };
          fmtTable('培训内容（training）', sum.training);
          fmtTable('OA 附件（oa）', sum.tables.oa);
          fmtTable('ERP 文件（erp）', sum.tables.erp);
          fmtTable('GovFlow 证据（govflow）', sum.tables.govflow);
          fmtTable('工资条原件密文（payroll）', sum.tables.payroll);
          fmtTable('Design 素材（design）', sum.tables.design);
          fmtTable('电子菜单图片（media / emenu_images）', sum.tables.emenu);
          fmtTable('工作台素材（media / studio_assets）', sum.tables.studio);
          fmtTable('技师照片（media / technician_photos）', sum.tables.technicianPhotos);
          console.log(`S7 已封口域：${sum.purgeSeals.length ? sum.purgeSeals.map((s) => `${s.domain}（${s.sealedAt.slice(0, 10)}）`).join('、') : '无'}`);
          for (const o of sum.objects) console.log(`库外对象 ${o.status}：${o.n} 个，${o.bytes} 字节`);
          if (args.includes('--verify') && store) {
            const r = await verifyAllBlobObjects(sql, store);
            const problems = r.problems.map((p) => `${p.key}（${p.status}）`);
            if (r.unavailable) throw new Error(`核对停在半路：附件存储不可用（${r.unavailable}）`);
            console.log(`核对了 ${r.checked} 个库外对象，对不上 ${problems.length} 个${problems.length ? `：${problems.join('、')}` : ''}`);
            if (problems.length) process.exitCode = 1;
          }
          if (store && !sum.health!.ok) process.exitCode = 1;
          break;
        }
        case 'blob-mode': {
          // 换附件存到库外的开关（QM14；S6 起支持 --domain 按安全域单独切）。店主定了才换，记在店主账号名下
          const mode = args[0] as BlobOffloadMode;
          const domainArg = flag(args, 'domain');
          const operatorName = flag(args, 'operator')?.toLowerCase();
          const domainOk = domainArg === undefined || (BLOB_OFFLOAD_DOMAINS as readonly string[]).includes(domainArg);
          if (!(BLOB_OFFLOAD_MODES as readonly string[]).includes(mode) || !domainOk || !operatorName) {
            throw new Error(`用法：blob-mode <off|read|write> [--domain <${BLOB_OFFLOAD_DOMAINS.join('|')}>] --operator <店主账号>`);
          }
          await prepareDb(sql, config);
          const [operator] = await sql<{ id: number; role: string; active: boolean }[]>`SELECT id, role, active FROM staff WHERE username = ${operatorName}`;
          if (!operator?.active || operator.role !== 'owner') throw new Error(`「${operatorName}」不是在职的店主账号：换开关要记在店主名下`);
          const domain = domainArg as BlobOffloadDomain | undefined;
          const r = await setBlobOffloadMode(sql, await initBlobStore(config), mode, Number(operator.id), domain ? { domain } : {});
          console.log(`✓ 开关 blob_offload${domain ? `（${domain}）` : ''}：${r.before} → ${r.after}`);
          break;
        }
        case 'blob-backfill':
        case 'blob-pull-back': {
          // 按安全域回填到库外 / 搬回库里（QM14 S2/S6）：一份一条审计，记在店主名下；中途停了再跑接着来
          const usage = `用法：${command} --domain <${BLOB_OFFLOAD_DOMAINS.join('|')}> --operator <店主账号> [--limit N]`;
          const domainArg = flag(args, 'domain');
          const username = flag(args, 'operator')?.toLowerCase();
          const limitText = flag(args, 'limit');
          const limit = limitText === undefined ? undefined : Number(limitText);
          if (!domainArg || !(BLOB_OFFLOAD_DOMAINS as readonly string[]).includes(domainArg) || !username || (limit !== undefined && (!Number.isInteger(limit) || limit < 1))) {
            throw new Error(usage);
          }
          const domain = domainArg as BlobOffloadDomain;
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, command === 'blob-backfill' ? '回填到库外' : '搬回库里');
          const store = await initBlobStore(config);
          const log = (line: string) => console.log(line);
          let r: BlobMoveReport;
          if (command === 'blob-backfill') {
            if (!store) throw new Error('没有配置附件存储（YUZU_BLOB_DIR），回填不了');
            r = await backfillDomainBlobs(sql, store, domain, { staffId: actor.id, limit, log });
          } else {
            r = await pullBackDomainBlobs(sql, store, domain, { staffId: actor.id, limit, log });
          }
          const where = command === 'blob-backfill' ? '库里' : '库外';
          console.log(`[${domain}] 这一次搬了 ${r.moved} 份，没搬成 ${r.failed.length} 份；${where}还剩 ${r.remaining} 份`);
          if (r.unavailable) console.log(`停在半路：附件存储不可用（${r.unavailable}），卷修好以后再跑一遍接着来`);
          if (r.verify) {
            const bad = r.verify.problems.map((p) => `${p.key}（${p.status}）`);
            console.log(
              `全量核对：读回 ${r.verify.checked} 个 ${domain} 的库外对象，对不上 ${bad.length} 个${bad.length ? `：${bad.join('、')}` : ''}${r.verify.unavailable ? `；核对停在半路（${r.verify.unavailable}）` : ''}`,
            );
            if (bad.length || r.verify.unavailable) process.exitCode = 1;
          }
          if (r.failed.length || r.unavailable) process.exitCode = 1;
          break;
        }
        case 'blob-purge-db-copies': {
          // 按安全域分批清理 storage = external 行的库内旧副本（QM14 S7，迁移 799）；严格校验未知参数防止把 --dry-run 拼错成真实清理
          const usage = `用法：blob-purge-db-copies --domain <${BLOB_OFFLOAD_DOMAINS.join('|')}> --operator <店主账号> [--limit N] [--batch-size 1..${MAX_PURGE_BATCH_SIZE}] [--dry-run] [--validate] [--skip-rollback-window] [--allow-unbacked-up] [--note <说明>]`;
          const valueFlags = new Set(['--domain', '--operator', '--limit', '--batch-size', '--note']);
          const boolFlags = new Set(['--dry-run', '--validate', '--skip-rollback-window', '--allow-unbacked-up']);
          for (let i = 0; i < args.length; i++) {
            const tok = args[i]!;
            if (boolFlags.has(tok)) continue;
            if (valueFlags.has(tok)) {
              const next = args[i + 1];
              if (next === undefined || next.startsWith('--')) throw new Error(`参数 ${tok} 缺少取值\n${usage}`);
              i++;
              continue;
            }
            throw new Error(`不认识的参数「${tok}」（为防误操作已中止）\n${usage}`);
          }
          const domainArg = flag(args, 'domain');
          const username = flag(args, 'operator')?.toLowerCase();
          const limitText = flag(args, 'limit');
          const batchText = flag(args, 'batch-size');
          const noteArg = flag(args, 'note');
          const limit = limitText === undefined ? undefined : Number(limitText);
          const batchSize = batchText === undefined ? DEFAULT_PURGE_BATCH_SIZE : Number(batchText);
          const dryRun = args.includes('--dry-run');
          const validate = args.includes('--validate');
          const skipRollbackWindow = args.includes('--skip-rollback-window');
          const allowUnbackedUp = args.includes('--allow-unbacked-up');
          if (
            !domainArg ||
            !(BLOB_OFFLOAD_DOMAINS as readonly string[]).includes(domainArg) ||
            !username ||
            (limit !== undefined && (!Number.isInteger(limit) || limit < 1)) ||
            !Number.isInteger(batchSize) ||
            batchSize < 1 ||
            batchSize > MAX_PURGE_BATCH_SIZE ||
            (noteArg !== undefined && noteArg.trim().length > 200)
          ) {
            throw new Error(usage);
          }
          const domain = domainArg as BlobOffloadDomain;
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '清理库外附件的库内旧副本');
          const store = await initBlobStore(config);
          if (!dryRun && skipRollbackWindow) console.log('! 注意：已传 --skip-rollback-window（跳过回退窗口拦截），本次将写入审计日志');
          if (!dryRun && allowUnbackedUp) console.log('! 注意：已传 --allow-unbacked-up（跳过 backed_up_at 备份标记核对），本次将写入审计日志');
          const r = await purgeDomainDbCopies(sql, store, domain, {
            staffId: actor.id,
            limit,
            batchSize,
            dryRun,
            validate,
            skipRollbackWindow,
            requireBackedUp: !allowUnbackedUp,
            note: noteArg,
            log: (line) => console.log(line),
          });
          if (dryRun) {
            console.log(
              `[${domain}] 演练预览（--dry-run，未改动任何数据）：预计可清 ${r.wouldPurge} 份（${r.wouldClearBytes} 字节），校验受阻 ${r.failed.length} 份；当前共 ${r.remaining} 份带旧副本，库内 db 行 ${r.dbUntouched} 份不受影响`,
            );
            if (r.rollbackBlockedUntil) console.log(`· 回退窗口提示：当前仍在回退窗口内，截止 ${r.rollbackBlockedUntil}`);
          } else {
            const chunksNote = domain === 'training' ? `，删分块 ${r.deletedChunks} 行` : '';
            console.log(
              `[${domain}] 完成 ${r.batches} 批：已清 ${r.purged} 份（${r.clearedBytes} 字节${chunksNote}），跳过失败 ${r.failed.length} 份；仍剩 ${r.remaining} 份带旧副本，库内 db 行 ${r.dbUntouched} 份不受影响`,
            );
            if (r.purged > 0) {
              console.log('· 提示：仅清除了库内旧副本的逻辑字节；要将物理空间还给磁盘，请在店主批准的停机窗口按 docs/RELEASE_V800.md 执行 VACUUM FULL 与核验。');
            }
          }
          for (const t of r.tables) {
            console.log(
              `  · ${t.table}：${dryRun ? `预计清 ${t.wouldPurge} 份 / ${t.wouldClearBytes} 字节` : `已清 ${t.purged} 份 / ${t.clearedBytes} 字节`}，剩余 ${t.remaining} 份，未备份 ${t.unbackedUp} 份，db 保留 ${t.dbUntouched} 份，封口约束 ${t.constraintValidated ? '已核验' : '未封口'}`,
            );
          }
          if (r.unavailable) console.error(`✗ 停在半路：附件存储不可用（${r.unavailable}），恢复专用卷后可重跑续传`);
          if (!dryRun && validate) {
            if (r.validated) {
              console.log(`✓ [${domain}] S7 守卫约束已完成 VALIDATE 并登记 blob_purge_seals${r.alreadySealed ? '（此前已封口，幂等跳过）' : ''}`);
            } else {
              console.error(`✗ [${domain}] 还有 ${r.remaining} 份旧副本未清完（或有 ${r.failed.length} 份失败），暂未完成 --validate 封口`);
              process.exitCode = 1;
            }
          }
          if (r.failed.length || r.unavailable) process.exitCode = 1;
          break;
        }
        case 'blob-gc': {
          // 附件存到库外 GC（QM14 S4，docs/BLOB_OFFLOAD.md 第 6.3 节）：开关 blob_gc 为关或加 --dry-run 只出报告，不移动不删除
          const usage = '用法：blob-gc [--dry-run] [--domain 安全域] --operator <店主账号>';
          const username = flag(args, 'operator')?.toLowerCase();
          const domainArg = flag(args, 'domain');
          if (!username || (domainArg !== undefined && !(BLOB_DOMAINS as readonly string[]).includes(domainArg))) throw new Error(usage);
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '执行库外附件 GC');
          const store = await initBlobStore(config);
          if (!store) throw new Error('没有配置附件存储（YUZU_BLOB_DIR），不能执行 blob-gc');
          const r = await runBlobGc(sql, store, { dryRun: args.includes('--dry-run'), staffId: actor.id, domain: domainArg as BlobDomain | undefined });
          if (r.skippedLocked) {
            console.log('· 本轮跳过：当前有写入、回填、搬回或备份任务正在持有 blob_gc 锁，请稍后再试');
            break;
          }
          if (!r.enabled) console.log('· 开关 blob_gc 当前为关，本次只输出报告，未移动或删除任何文件（启用请执行 blob-gc-mode on --operator <店主账号>）');
          else if (r.dryRun) console.log('· 演练模式（--dry-run），本次只输出报告，未移动或删除任何文件');
          if (r.dryRun) {
            console.log(
              `预览：将移入隔离区 ${r.wouldQuarantine.length} 个，将自动拿回 ${r.wouldRestore.length} 个，将期满清理 ${r.wouldPurge.length} 个（隔离区留存 ${r.retainedInQuarantine} 个，跳过 ${r.skipped.length} 个）`,
            );
            for (const x of r.wouldQuarantine) console.log(`  [隔离] ${x.key}（${x.sizeBytes} 字节，${x.reason ?? ''}）`);
            for (const x of r.wouldRestore) console.log(`  [拿回] ${x.key}（${x.sizeBytes} 字节，${x.reason ?? ''}）`);
            for (const x of r.wouldPurge) console.log(`  [清理] ${x.key}（${x.sizeBytes} 字节）`);
          } else {
            console.log(
              `完成：移入隔离区 ${r.quarantined.length} 个，自动拿回 ${r.restored.length} 个，期满清理 ${r.purged.length} 个（隔离区剩余 ${r.retainedInQuarantine} 个，跳过 ${r.skipped.length} 个）`,
            );
            for (const x of r.quarantined) console.log(`  ✓ 已隔离 ${x.key}（${x.sizeBytes} 字节，${x.reason ?? ''}）`);
            for (const x of r.restored) console.log(`  ✓ 已自动拿回 ${x.key}（${x.sizeBytes} 字节，${x.reason ?? ''}）`);
            for (const x of r.purged) console.log(`  ✓ 已清理 ${x.key}（${x.sizeBytes} 字节）`);
          }
          if (r.skipped.length) {
            const byReason = new Map<string, number>();
            for (const s of r.skipped) byReason.set(s.reason, (byReason.get(s.reason) ?? 0) + 1);
            console.log(`保护跳过明细：${[...byReason.entries()].map(([k, n]) => `${k}=${n}`).join('、')}`);
          }
          if (r.unavailable) {
            console.error(`✗ 停在半路：附件存储不可用（${r.unavailable}）`);
            process.exitCode = 1;
          }
          if (r.problems.length) {
            for (const p of r.problems) console.error(`✗ ${p.key}（${p.action}）：${p.reason}`);
            process.exitCode = 1;
          }
          break;
        }
        case 'blob-gc-restore': {
          const usage = '用法：blob-gc-restore <对象key> --operator <店主账号>';
          const key = args.find((a, i) => !a.startsWith('--') && args[i - 1] !== '--operator');
          const username = flag(args, 'operator')?.toLowerCase();
          if (!key || !username) throw new Error(usage);
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '从隔离区拿回库外附件');
          const store = await initBlobStore(config);
          if (!store) throw new Error('没有配置附件存储（YUZU_BLOB_DIR），不能拿回隔离对象');
          const res = await restoreQuarantinedBlob(sql, store, key, { staffId: actor.id });
          console.log(`✓ 已从隔离区拿回：${res.key}（${res.sizeBytes} 字节，文件动作：${res.fileAction}）`);
          break;
        }
        case 'blob-gc-mode': {
          const usage = '用法：blob-gc-mode <on|off> [--quarantine-days N] [--rollback-days N] --operator <店主账号>';
          const toggle = args[0];
          const username = flag(args, 'operator')?.toLowerCase();
          const qText = flag(args, 'quarantine-days');
          const rText = flag(args, 'rollback-days');
          const quarantineDays = qText === undefined ? undefined : Number(qText);
          const rollbackWindowDays = rText === undefined ? undefined : Number(rText);
          if ((toggle !== 'on' && toggle !== 'off') || !username) throw new Error(usage);
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '调整库外附件 GC 开关');
          const res = await setBlobGcSettings(
            sql,
            await initBlobStore(config),
            { enabled: toggle === 'on', ...(quarantineDays !== undefined ? { quarantineDays } : {}), ...(rollbackWindowDays !== undefined ? { rollbackWindowDays } : {}) },
            actor.id,
          );
          console.log(
            `✓ 开关 blob_gc：${res.before.enabled ? '开' : '关'}（隔离 ${res.before.quarantineDays} 天 / 回退 ${res.before.rollbackWindowDays} 天）→ ${res.after.enabled ? '开' : '关'}（隔离 ${res.after.quarantineDays} 天 / 回退 ${res.after.rollbackWindowDays} 天）`,
          );
          break;
        }
        case 'db-report': {
          // 数据库体检报告（8.1.54）：最耗时的查询、没用过的索引、最大的表；只读
          console.log(formatDbReport(await dbReport(sql)));
          break;
        }
        case 'check': {
          const all = await consistencyChecks(sql, config.timezone);
          for (const c of all) console.log(`${c.ok ? '✓' : '✗'} ${c.label}：${c.detail}`);
          if (all.some((c) => !c.ok)) process.exitCode = 1;
          break;
        }
        case 'fingerprint': {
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
          break;
        }
        case 'backup': {
          const dir = backupDirFromEnv();
          const policy = backupPolicyFromEnv();
          await assertBackupTarget(dir, policy);
          const m = await createBackup(config, dir, flag(args, 'label') ?? 'manual', new Date(), policy);
          if (!m.verified) {
            console.error(`✗ 已导出 ${m.file}，但核验未通过：${m.verifyError}`);
            process.exitCode = 1;
            break;
          }
          const blobInfo = m.blobCount ? `，库外对象 ${m.blobCount} 个` : '';
          console.log(`✓ 已备份：${m.file}（${(m.bytes / 1024 / 1024).toFixed(1)} MB${blobInfo}）；已在临时库恢复核验，指纹 ${m.fingerprintDigest}`);
          // 自检不一致说明的是当前数据，备份本身完好：照样算备份成功，升级、恢复（往往正是为了修它）不被拦住
          const failed = m.checks!.failed;
          for (const c of failed) console.log(`✗ ${c.label}：${c.detail}`);
          if (failed.length) console.log(`· 当前数据自检有 ${failed.length} 项不一致（备份本身完好），请告知店主与 Codex`);
          break;
        }
        case 'backup-loop': {
          await backupLoop(config, backupDirFromEnv(), backupPolicyFromEnv());
          break;
        }
        case 'restore-blobs': {
          const file = args.find((a) => !a.startsWith('--'));
          if (!file) throw new Error('用法：restore-blobs <备份文件.dump> [--check-db]');
          const result = await restoreBackupBlobs(file, config, { sql: args.includes('--check-db') ? sql : null });
          for (const line of result.lines) console.log(line);
          if (!result.ok) process.exitCode = 1;
          break;
        }
        case 'daily-recon': {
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
          break;
        }
        case 'balance-changes': {
          const sinceText = flag(args, 'since');
          const since = sinceText ? parseLocalTime(sinceText, config.timezone) : null;
          if (!since) throw new Error('用法：balance-changes --since "YYYY-MM-DD HH:MM"（门店时间）[--include-opening] [--out 文件.csv]');
          const rows = await balanceChanges(sql, since, args.includes('--include-opening'));
          const stampOf = (iso: string) => new Date(iso).toLocaleString('zh-CN', { timeZone: config.timezone, hour12: false });
          const csv = balanceChangesCsv(rows, stampOf);
          const out = flag(args, 'out');
          if (!out) {
            process.stdout.write(csv);
            break;
          }
          await writeFile(out, csv);
          console.log(`${sinceText} 之后有余额变动的会员 ${rows.length} 位，已写到 ${out}`);
          break;
        }
        case 'changes-since': {
          const sinceText = flag(args, 'since');
          const since = sinceText ? parseLocalTime(sinceText, config.timezone) : null;
          if (!since) throw new Error('用法：changes-since --since "YYYY-MM-DD HH:MM"（门店时间）或带时区的时刻（如 2026-11-15T03:00:00Z）');
          for (const line of changesSinceLines(await changesSince(sql, since), sinceText!)) console.log(line);
          break;
        }
        case 'verify-backup': {
          const file = args[0];
          if (!file) throw new Error('用法：verify-backup <备份文件.dump>');
          const result = await verifyBackup(config, file);
          for (const line of result.lines) console.log(line);
          console.log(result.ok ? '✓ 备份可以恢复，内容与备份时一致' : '✗ 备份核验没有通过');
          if (!result.ok) process.exitCode = 1;
          break;
        }
        case 'membership-daily': {
          // 会员到期处理与会员权益自动发放（应用每分钟自己会跑；应用停着、要马上补跑时用）
          await prepareDb(sql, config);
          const run = await runMembershipDaily({ sql, config });
          console.log(
            run
              ? `会员到期处理（营业日 ${run.businessDate}）：处理 ${run.processed} 位，保级 ${run.retained}、进补充期 ${run.grace}、降档 ${run.downgraded}${run.trialsExpired ? `；体验到期 ${run.trialsExpired} 位` : ''}${run.error ? `；出错：${run.error}` : ''}`
              : '今天已经处理过，没有到期的会员',
          );
          // 只写这一次新发的；运行记录一个营业日一条、同一天累加，累计的写在括号里（原来只写累计的，清单改过以后再跑、一张没发也像又发了一轮）
          const benefits = await runBenefitsDaily({ sql, config });
          console.log(
            benefits
              ? `会员权益自动发放（营业日 ${benefits.businessDate}）：${benefits.thisRun.coupons ? `这一次 ${benefits.thisRun.processed} 位会员、${benefits.thisRun.coupons} 张券` : '这一次没有要发的'}（当天累计 ${benefits.processed} 位、${benefits.coupons} 张）${benefits.error ? `；出错：${benefits.error}` : ''}`
              : '会员权益今天已经发过，权益清单之后没有改过',
          );
          // 会员挑战（v0.7.28）：这个月到店天数满了、还没送过的会员送一次
          const challenge = await runVisitChallenges({ sql, config });
          console.log(challenge.members ? `会员挑战：${challenge.members} 位会员满了，发券 ${challenge.coupons} 张` : '会员挑战：没有新满的会员');
          if (run?.error || benefits?.error) process.exitCode = 1;
          break;
        }
        case 'import-count-cards': {
          const file = args.find((a, i) => !a.startsWith('--') && !['--operator', '--batch'].includes(args[i - 1] ?? ''));
          const username = flag(args, 'operator')?.toLowerCase();
          if (!file || !username) throw new Error('用法：import-count-cards <旧次卡.csv> --operator <店主账号> [--batch 批次备注] [--apply]');
          await prepareDb(sql, config);
          const actor = await ownerOperator(sql, username, '旧次卡期初导入');
          const parsed = parseOpeningCountCardsCsv(await readImportFile(file));
          for (const e of parsed.errors.slice(0, 30)) console.log(`✗ 第 ${e.line} 行：${e.message}`);
          if (parsed.errors.length) throw new Error(`有 ${parsed.errors.length} 处格式不对，未导入（表头：${OPENING_COUNT_CARD_HEADER.join('、')}）`);
          const apply = args.includes('--apply');
          const r = await importOpeningCountCards({ sql, config }, parsed.rows, { operatorId: actor.id, apply, batch: flag(args, 'batch') ?? basename(file) });
          for (const row of r.rows)
            console.log(`${row.ok ? '✓' : '✗'} 第 ${row.line} 行 ${row.memberName ?? '（找不到会员）'} · ${row.name} · 剩 ${row.remaining} 次${row.problem ? `：${row.problem}` : ''}`);
          if (r.bad) throw new Error(`有 ${r.bad} 行不对，整批没有写入；改好后重新预览`);
          console.log(apply ? `✓ 已导入 ${r.ok} 张旧次卡（只记次数，不是收款）。请运行 check 核对。` : `以上为预览（${r.ok} 张），没有写入。确认无误后加 --apply 执行导入（门店环境须店主同意）。`);
          break;
        }
        case 'import-benefits': {
          if (!args.includes('--quote')) throw new Error('用法：import-benefits --quote [--apply]（导入本店权益清单，默认只预览）');
          await prepareDb(sql, config);
          const preview = await catalogImportPreview(sql);
          console.log(`本店权益清单共 ${preview.total} 项：会新建 ${preview.create.length} 项（草稿，文档写明暂缓的为暂缓），编号已有、跳过 ${preview.skipped.length} 项`);
          for (const e of preview.create) console.log(`  ${e.code}  ${e.name}（${e.startDefault ?? e.start}）${e.status === 'paused' ? '  暂缓' : ''}`);
          if (!args.includes('--apply')) {
            console.log('以上为预览，没有写入。确认无误后加 --apply 执行导入（门店环境须店主同意）；导入后在后台「会员权益」逐项改好、发布。');
            break;
          }
          const r = await importCatalog(sql, null);
          console.log(`✓ 已导入：新建 ${r.created} 项，跳过 ${r.skipped} 项。`);
          break;
        }
        default:
          console.log(
            '可用命令：migrate | db-report | blob-check | blob-mode | blob-backfill | blob-pull-back | blob-purge-db-copies | blob-gc | blob-gc-restore | blob-gc-mode | blob-offsite-check | blob-offsite-push | blob-offsite-pull | create-owner <账号> | reset-password <账号> | staff-retire | seed-demo [--force] | seed-inventory-demo | seed-frontdesk-demo [--previous-day] | seed-billing-demo [--previous-day] | seed-legacy-demo | demo-prepare [--previous-day] | demo-check | demo-reset --confirm <数据库名> | import-hand-tags | price-audit [--apply] | import-technicians | import-opening | check | fingerprint | backup | backup-loop | verify-backup | verify-blobs | restore-blobs | daily-recon | balance-changes | floorplan-convert | floorplan-sample | import-devices | device-selftest | device-printer-mock | device-usb-relay | device-bridge-mock | locker-bridge-mock | membership-daily | import-benefits | import-count-cards',
          );
          process.exitCode = command ? 1 : 0;
      }
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

main().catch((error) => {
  console.error(`✗ ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
