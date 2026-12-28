// 两类命令共用同一套参数取值规则。
export function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : undefined;
}

// 每条命令顶格起一行，说明缩进。短清单和单条用法来自同一份记录。
const entries = String.raw`migrate                               执行数据库迁移
db-report                             数据库体检报告：最耗时的查询、没用过的索引、最大的表（只读，8.1.54）
probe-report [--hours 24] [--json]    操作与配置探针的汇总（只读快照，进化线 E18）：撤销作废、确认作废、来回改配置、绕路写法等
blob-check [--verify]                 附件存到库外（QM14）：开关、专用卷能不能写、培训内容放在哪；--verify 逐个核对库外对象（只改核对状态）
blob-mode <off|read|write> --operator <店主账号>
    换附件存到库外的开关（店主定了才换；换成 read、write 先核对专用卷）
blob-backfill --domain training --operator <店主账号> [--limit N]
    把还在库里的培训内容回填到库外（开关要是 write；断点续传，搬完全量核对，QM14 S2）
blob-pull-back --domain training --operator <店主账号> [--limit N]
    把库外的培训内容搬回库里（切回 8.3.49 以前的版本前用；开关不能是 write；搬完逐个核对摘要）
blob-purge-db-copies --domain <域> --operator <店主账号> [--limit N] [--batch-size N] [--dry-run] [--validate] [--skip-rollback-window] [--allow-unbacked-up] [--note <说明>]
    按批清理 storage = external 行的库内旧副本（QM14 S7，默认核对回退窗口、backed_up_at 与库外 SHA-256；--validate 清零后挂并核验封口约束）
create-owner <账号> [--name 姓名]
    创建店主账号（不填密码则生成临时密码，首次登录需修改）
reset-password <账号>                 重置密码为临时密码
staff-retire --operator <总裁账号> [--keep 账号,账号] [--include-special] [--before "YYYY-MM-DD HH:MM"] [--apply]
    8.2.41 停用旧账号（店主 2026-11-30）：留下总裁、技术支持部、--keep 列的（微信审核用的）与 --before 以后建的，
    其余停用（专用账号要加 --include-special）；默认只预览，加 --apply 才写（docs/V8241_ACCOUNTS.md 第 6 节）
seed-demo [--force]                   写入合成演示数据（试用、正式环境禁止；--force 在已有演示数据时再写一遍）
seed-inventory-demo                   写入库存与采购合成演示数据（仅独立演示库；试用 / 正式环境与已有真实库存数据时拒绝）
seed-frontdesk-demo [--previous-day]  写入前台手牌与在店账单合成演示数据（仅独立演示库；试用 / 正式环境与已有真实手牌时拒绝）
seed-billing-demo [--previous-day]    在前台演示数据上写入结账、反结账与交班合成演示数据（仅独立演示库；试用 / 正式环境拒绝）
    营业日切换后 5 个半小时内执行时提示演示单据会跨营业日；两条都加 --previous-day 时整体放到前一个营业日
seed-cs-reviews-demo                  写入差评评查的 22 条合成样例与客服、负责人演示账号（仅独立演示库；试用 / 正式环境与已有真实差评时拒绝）
import-technicians <技师导入模板.xlsx|csv> [--store 门店代码] [--grade-map 映射表] [--skip-group 跳过的组] [--skip-invalid] [--apply]
    导入前先预览人员、等级和分组。门店授权后加 --apply 写入。
import-hand-tags <清单.csv> | --store-list [--apply] [--deactivate-missing]
    按清单导入手牌池（真实业务数据，默认只预览，加 --apply 才写入）；
    --store-list 使用店主 2026-10-27 的 747 个真实柜号；--deactivate-missing 同时停用清单外的空闲手牌
price-audit [--apply]                  8.1.34 价目核对：收银项目与全品类价目表对不上、看着奇怪的地方（默认只读；--apply 停用门票项目、
    与已对接项目同名的两类，不删；docs/PRICE_V8134.md）
room-legacy-prices                     哪些房还按旧「房间价格」收房费：每家店逐间列价格表的收法、旧价、现在照哪处收、要改什么（只读；docs/ROOM_PRICE_TABLE.md 第 4.7 节）
import-opening <余额.csv> --operator <店主账号> [--control 人数,本金,赠金,累计充值] [--exclude <排除清单.csv>]
    [--source EBC] [--note 备注] [--apply]
    导入旧系统（EBC）会员余额作为期初（真实业务数据，默认只预览，加 --apply 才写入）；
    本金、赠金分开记「期初导入」流水，不计入充值实收；同一位会员只能有一笔有效的期初；
    给了控制总数时核对「导入 + 排除清单 = 控制总数」，不一致不导入（正式环境必须给）
import-count-cards <旧次卡.csv> --operator <店主账号> [--batch 批次备注] [--apply]
    旧次卡期初（v0.7.28）：每行一位会员的一张卡（手机号或会员号、卡名、能抵的项目与票种、总次数、剩余次数、
    原售价、到期日），只记次数、不是收款；默认只预览，有一行不对整批不写，加 --apply 才写入
import-member-history <流水.csv> --operator <店主账号> [--source EBC] [--note 备注] [--apply]
    旧 EBC 逐笔流水只读导入（v0.7.28）：按旧卡号或手机号认会员，认不出的行不导入；默认只预览，
    加 --apply 才写进只读表（不进正式账），会员详情「旧系统流水」里看；同一份文件只能有一批有效导入
import-legacy <文件.xlsx> --operator <店主账号> [--apply] [--replace 原因]
    8–10 月旧账只读对照（v0.7.10）：认出是四份原始 Excel 中的哪一份，默认只预览（行数与核验结果），
    加 --apply 才写进只读表（不进正式账）；这份表已导入过时要 --replace 写原因（旧的作废）
void-legacy-import <导入编号> --operator <店主账号> --reason <原因>
    作废一次旧账导入（页面上不再显示）
legacy-samples <目录>                 写出四份旧账的合成样例（结构与原表一致、内容是编的），演示与验收用
seed-legacy-demo                      把旧账合成样例导入演示库（仅独立演示库；试用 / 正式环境拒绝）
demo-prepare [--previous-day]         一条命令准备演示库（v0.7.18）：迁移 → 会员 → 库存 → 前台 → 结账 → 旧账 → 场景块（客房、技师与钟房、
    餐饮与厨房、空间台账与底图、实时位置）→ 一致性自检 → 演示核对；已有的块跳过、缺的补上，不改已有记录；
    场景块与已有记录对不上时整块不写并列出冲突；试用 / 正式环境拒绝
demo-check                            核对演示库（只读）：一致性自检、五块都在、场景块与 src/server/demo/showcase-expected.json 一致
demo-reset --confirm <数据库名>        重建演示库：只在 APP_ENV=development、实例标识不是 prod / shadow / test 时可用；先备份到 BACKUP_PATH
    并在临时库恢复核验，通过后才清空这个库、重新 demo-prepare（请先停掉应用）
membership-daily                      处理会员到期和自动发放的权益。应用每分钟执行，停机后需要立即补跑时使用。
check                                 核对会员余额与流水、库存结存与库存流水、手牌账单与明细是否一致
fingerprint [--json] [--expect 摘要] [--algorithm 算法]
    当前数据库的数据指纹（逐表行数与内容摘要）；--expect 不一致时退出码为 1
backup [--label 备注]                 立即备份一次：导出 → 临时库试恢复 → 自检、数据指纹与对象清单 → 增量拷库外对象，写到 BACKUP_PATH
backup-loop                           备份服务：按 BACKUP_INTERVAL_MINUTES 定时备份并清理过期文件（compose 的 backup 服务）
verify-backup <备份文件.dump>         演练：核对文件摘要、对象清单与 blobs/ 内容，在临时库恢复并核对数据指纹、清单 digest 与自检（不碰当前数据库）
blob-gc [--dry-run] [--domain 安全域] --operator <店主账号>
    附件库外 GC（QM14 S4）：开关 blob_gc 为关或带 --dry-run 时只输出报告；开启时满足四条件移入隔离区、期满复查后清理
blob-gc-restore <对象key> --operator <店主账号>
    把隔离区里的库外对象原样拿回原路径并记审计（QM14 S4）
blob-gc-mode <on|off> [--quarantine-days N] [--rollback-days N] --operator <店主账号>
    切换附件库外 GC 开关与隔离期/回退窗口天数（默认关、7 天 / 30 天）
verify-blobs <备份文件.dump> [--allow-online] [--check-dest]
    核对备份旁的 .blobs.json 清单与对象完整性（不连数据库；--allow-online 允许线上 YUZU_BLOB_DIR 补齐；--check-dest 同时核对恢复目标专用卷满足 B9 安全防护）
restore-blobs <备份文件.dump> [--check-db]
    经 B9 专用卷防护校验后把备份的库外对象拷进 YUZU_BLOB_DIR（已有且对得上的跳过）；--check-db 同时核对恢复库的对象清单摘要
blob-offsite-check [--identity-file <私钥文件>] [--probe] [--sim-dir <目录>]
    核对 S5 异地加密副本（私有 OSS + 复用既有 age 公私钥）配置、公私钥配对及可选远端探针（不连数据库）
blob-offsite-push [--manifest <备份.dump.blobs.json>] [--backup-dir <目录>] [--include-dumps] [--include-hourly] [--allow-online] [--state-dir <目录>] [--sim-dir <目录>] [--dry-run]
    按内容寻址增量 age 加密上传库外对象到私有 OSS（只写不删不覆盖；可选 --include-dumps 同传备份本体，不连数据库）
blob-offsite-pull (--manifest <清单.blobs.json|.age> | --backup <yuzu-*.dump>) [--identity-file <私钥文件>] [--dest <专用卷> | --to-backup-dir <目录> [--with-dump] | --verify-only] [--sim-dir <目录>] [--check-db]
    从私有 OSS 拉取密文、用离线 age 私钥流式解密并核对摘要，写回专用卷（强制 B9 防护）或恢复目录
daily-recon [--date YYYY-MM-DD] [--out 目录] [--store 门店代码]
    每日对账包（只读）：日结汇总、结账单、部门参考表、异常清单、交班、技师业绩、客房与押金，写到 <目录>/<营业日>/
balance-changes --since "YYYY-MM-DD HH:MM" [--include-opening] [--out 文件.csv]
    某时刻之后有余额变动的会员（只读），退回旧系统时用于回写 EBC；不给 --out 时 CSV 打到标准输出
changes-since --since "YYYY-MM-DD HH:MM"（门店时间）或带时区的时刻
    某时刻之后写进系统的业务（只读，8.1.0）：接待、结账、充值、消费、库存单据的笔数，余额有变动的会员，
    审计里的业务动作；最后一行 CHANGES=<合计>。rollback.sh 恢复升级前的备份之前用它列出会丢的数据
floorplan-convert <图纸.dwg|.dxf|.pdf> [--out 目录] [--scale 比例]
    底图转换（RQ-004 第二段，不连数据库、不需要 DATABASE_URL）：每层 SVG 底图、spaces.geojson、
    转换报告（每个图层的用途与图元数）写到目录（默认 floorplan-<文件名>）；
    矢量 PDF 给了 --scale（100 或 1:100 都行）按它换算尺寸，没给时按图上的比例文字（如 1:100）
floorplan-sample <文件.dxf|.pdf>      写出合成的样例图纸（两层、与 docs/data/space-ledger-sample.csv 的编码对应），演示与验收用；
    文件名以 .pdf 结尾时写 PDF 版（1:100、每层一页、英文文字），否则写 DXF
import-devices --quote [--apply]      按采购清单（12 类 81 台）登记设备（RQ-001，v0.7.21；真实门店数据，默认只预览，加 --apply 才写入，编号已有的跳过）
import-benefits --quote [--apply]     导入本店权益清单（会员体系 v2 第二期，v0.7.24：会员文档附录三 A 57 项与补充 2 项，导入为草稿；默认只预览，编号已有的跳过）
import-cost-cards <成本卡.xlsx> --operator <店主账号> [--board dining] [--dept kitchen] [--apply]
    把厨房的成本卡 Excel（或「下载模板」下的标准模板）导成成本卡一个板块（默认餐饮）的原料与一个部门（默认出品部）的
    快捷成本卡（2026-12-12，docs/COST_CARDS.md 第 12、13 节；真实业务数据，默认只预览，加 --apply 才写入，门店环境须店主同意；重跑没变的跳过）
device-selftest                       硬件连接一键自检（不连数据库、不要真机）：模拟打印机与模拟桥走一遍打印、状态、拔线恢复、读卡、扫码
device-printer-mock [--port 9100] [--mode normal|paper_out|cover_open|fault|silent|drop]
    模拟网口打印机（不连数据库）：收到的打印内容打到屏幕上；输入 mode <模式>、stop、start、quit
device-usb-relay --port 9101 (--printer CUPS队列名 | --device /dev/usb/lp0 | --dir 目录) [--listen 0.0.0.0] [--allow IP,IP] [--no-status]
    USB 打印中继（macOS / Linux，不连数据库，docs/HARDWARE.md 第 11 节）：把 USB 线接在这台电脑上的打印机
    开成局域网里的网口（服务器直连时后台按「这台电脑的 IP + 端口」登记）；Windows 用 /tools/usb-print-relay.ps1
device-bridge-mock [--port 17890] [--terminal 终端编号] [--auto 秒]
    模拟终端上的设备服务（桥，不连数据库）：输入 card <卡号>、scan <条码>、nfc <卡号>、unplug <键>、plug <键>、
    fail、quit；--auto 每隔几秒自动发一次读卡与扫码
locker-bridge-mock [--port 9300] [--token 密钥]
    模拟柜锁桥（不连数据库，docs/LOCKERS_V8149.md 第 3、6、7、9 节）：开柜、查柜门、发卡器读写清 M1 手牌、手机柜（自选柜）与衣柜模式同步；
    输入 card <芯片号> 放一张空白卡、remove 拿走、show 看现在的卡、take <手机柜号> <芯片号> 客人刷手牌占一个手机柜、
    free <手机柜号> 释放、phones 看手机柜、quit；没给 --token 时生成一把打出来
taige-locker-bridge --taige-url <泰格地址> --lido-id <商户号> --token <密钥> [--port 9300] [--host 0.0.0.0] [--yuzu-url <柚子地址>] [--mapping <映射JSON>] [--vip-space <VIP区号>] [--omit-space-code] [--omit-sex] [--out-endpoint /clothes/setCabinetConsumption] [--qr-card] [--allow-codes A8060,9058]
    泰格 V4.0 衣柜柜锁桥（不连数据库，docs/LOCKERS_V8149.md 第 9 节）：对接沈阳泰格 9001 端口衣柜（含 VIP 柜，不碰鞋柜）；
    向柚子提供 /open、/clothes/mode（in 暖光进场 / out 蓝光待清洁 / free 灭灯空闲）、/clothes/status、/clothes/cards、/health，并接收泰格 /sendCabinetStatus 实时回调转发给柚子`.split(/\n(?=[a-z])/);

export function usage(command?: string): string {
  if (command) {
    const entry = entries.find((line) => line.split(/\s/, 1)[0] === command);
    if (!entry) throw new Error('未找到这条命令。请用 --help 查看完整清单。');
    return entry;
  }
  return ['柚子系统 · 运维命令', 'node dist/server/cli.js <命令> --help 查看参数和说明', '', ...entries.map((line) => line.split(/\s/, 1)[0])].join('\n');
}
