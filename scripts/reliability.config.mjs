// 可靠性清单（docs/VERIFICATION.md 第 3 节）：踩过的坑一条一条记在这里，每条有一个**从改动里读得出来**的触发条件。
// 脚本（scripts/reliability.mjs）读这次的改动，只列命中的那几条——开发会话交 PR 前逐条核对，Codex 照着审，谁都不用背过去出过什么事。
//
// 每条：
//   id      编号（R01…，不重排；删掉的编号不再用）
//   title   一句话：这是哪一类
//   line    归哪条线维护（代码归谁，这条就归谁；各条线可以给自己的目录加条目）
//   paths   改到这些路径才看（** 跨目录，* 不跨目录）；不写 = 任何路径
//   except  这些路径不算
//   added   新增的行里有这些写法之一才算（正则）。整行都是注释的不算（comments: true 的条目连注释也看）
//   changed 指定文件中新增或删除的代码（精确路径 → 正则）。与 added 任一命中即可，两者都不写则只看文件
//   newFile 只在新加文件时算
//   check   要核对什么（写具体：用哪个公共部件、跑哪条用例）
//   source  来源：哪条规则、哪次事故或哪个 PR（没有来源的不收）
//
// 什么该进这里：脚本查不了、要读代码才能判断的。能写成脚本的写进 check:code / check:gov / check:migrations（docs/REVIEW.md 第 8 节），不放这里。
// 怎么加、怎么删见 docs/VERIFICATION.md 第 5 节；tests/reliability.test.ts 核对每条都有来源、触发条件指的路径在仓库里还在。

const SERVER = ['src/server/**'];
const SERVER_CODE_EXCEPT = ['src/server/migrations/**', 'src/server/seed*.ts', 'src/server/demo/**'];
const CLIENT = ['src/client/**'];
const BROWSER_TESTS = ['e2e/**', 'e2e-canteen/**'];

export const RELIABILITY = [
  // ───────────── 写入、幂等、加锁 ─────────────
  {
    id: 'R01',
    title: '新的写接口带操作编号',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/\bapp\.(post|put|patch|delete)\(/],
    check:
      '写接口带操作编号（幂等键）：先 `lockOpKey` 锁编号、`hashRequest` 存原请求摘要，同一编号原样重提返回原结果、内容不同明确拒绝；要「确认作废」的在 `lib/fences.ts` 登记业务类型并配迁移；页面那边超时能进「结果待确认」。新接口有 `guard(...)`，输入用 `parse(模式, req.body)`。',
    source: 'AGENTS.md「开发约定」；docs/REVIEW.md 第 8 节台账第 1 行（写入路径漏操作编号，多次）',
  },
  {
    id: 'R02',
    title: '「确认作废」与操作编号的类型约束',
    line: '主线',
    paths: ['src/server/lib/fences.ts', 'src/server/lib/idempotency.ts', 'src/server/migrations/**'],
    added: [/op_fences|idempotency_keys|FENCED_OPS|_OPS\s*=\s*\[/],
    check:
      '加业务类型时在当时的约束上追加（读出原表达式再 `OR` 上新类型，写法见 `162_customer_workbench.sql`），不照旧名单重建；作废登记绑定原业务类型、按该类型查权限、只拦同类型的原请求。跑 `tests/op-fences-constraint.test.ts` 与 `tests/wallet-abandon.test.ts`。',
    source: 'AGENTS.md「开发约定」（几个分支的迁移谁先跑不一定，固定名单会把别的迁移加的类型覆盖掉）',
  },
  {
    id: 'R03',
    title: '加锁顺序',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/FOR (NO KEY )?UPDATE|FOR (KEY )?SHARE|\block[A-Z]\w*\(/],
    check: '照 `docs/LOCKING.md` 总则和本模块那一节的固定顺序加锁；一次锁几行的先按编号排序；新的写入路径把顺序补进 `docs/LOCKING.md`。和已有路径拿同一批行时两边顺序一致。',
    source: 'AGENTS.md「开发约定」；docs/LOCKING.md；#203（批量导入没把每个物料都锁上）',
  },
  {
    id: 'R04',
    title: '收款先锁班次',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/lockPaymentShift|INSERT INTO\s+(recharges|consumptions|reversals|checkout_payments|ledger_entries)\b/i],
    check:
      '收款（充值、结账、反结账、退款单、退储值、客房收退押金、退房）在锁业务行之前先对经办人未交班的班次加共享锁（`lockPaymentShift`）；收款开始时所在的班次入账前已交班，整笔拒绝 `SHIFT_CLOSED`。跑 `tests/shift-boundary.test.ts`。',
    source: 'AGENTS.md「开发约定」',
  },
  {
    id: 'R05',
    title: '账本只追加',
    line: '主线',
    paths: SERVER,
    added: [/\b(UPDATE|DELETE FROM)\s+(ledger_entries|recharges|consumptions|reversals|checkout_payments)\b/i],
    check: '已生效的单据、流水、明细只追加；纠错走撤销、作废、冲销并留原因与经办人。迁移里确实要改这些表已有行的，前面写 `-- 风险已知：` 说明怎么保证不丢不错。改完跑 `cli check` 与对账包。',
    source: 'AGENTS.md「开发约定」；docs/TESTING.md 第 6.4 节',
  },
  {
    id: 'R06',
    title: '钱用整数分，不用浮点',
    line: '主线',
    paths: ['src/server/**', 'src/shared/**', 'src/client/**'],
    except: ['src/server/migrations/**'],
    added: [
      /(amount|price|fee|balance|cents|refund|金额|余额|单价|折扣).*(parseFloat\(|\.toFixed\(|\/\s*100\b|\*\s*100\b|Math\.(round|floor|ceil)\()/i,
      /(parseFloat\(|\.toFixed\(|\/\s*100\b|\*\s*100\b|Math\.(round|floor|ceil)\().*(amount|price|fee|balance|cents|refund|金额|余额|单价|折扣)/i,
    ],
    check:
      '金额一律整数「分」，换算与显示用 `src/shared/money.ts`；折扣、分摊先乘后除，尾差落在说得清的那一项，分出去的加起来等于原数（新的拆分、分摊函数在 `tests/money-properties.test.ts` 加一条属性用例）。数量是整数（库存千分之一单位）。',
    source: 'AGENTS.md「开发约定」',
  },
  {
    id: 'R07',
    title: '不另建余额',
    line: '主线',
    paths: ['src/server/migrations/**', 'src/server/modules/**'],
    except: ['src/server/modules/wallet*'],
    added: [/ADD COLUMN\s+(IF NOT EXISTS\s+)?\w*balance|\bbalance\w*\s+(bigint|integer|numeric)\b|SET\s+\w*balance\s*=/i],
    check: '会员钱包（`members` / `recharges` / `consumptions` / `reversals` / `ledger_entries`）是唯一的储值账本；别的模块要扣储值，在同一个事务里调钱包记账，不另建余额列、不自己加减余额。',
    source: 'AGENTS.md「开发约定」',
  },
  {
    id: 'R08',
    title: '事务里不等外部调用',
    line: '主线',
    paths: SERVER,
    except: [...SERVER_CODE_EXCEPT, 'src/server/integrations/**', 'src/server/lib/oss-client.ts'],
    added: [/\bawait fetch\(/, /from '\.[^']*(\/integrations\/|\/oss-client'|\/sms'|\/wecom')/],
    check: '对外调用（短信、企微、平台验券、对象存储、打印）放在事务外；事务里只做查询与写入，每条查询都 `await`。事务开着不动超过 2 分钟数据库会断开（那一笔照「结果待确认」处理）。',
    source: 'AGENTS.md「开发约定」（8.1.3）',
  },
  {
    id: 'R09',
    title: '多门店：新表与写入',
    line: '主线',
    paths: ['src/server/migrations/**', 'src/server/modules/**', 'src/server/jobs.ts'],
    added: [/CREATE TABLE|store_id|yuzu_store\(\)|forEachStore|runInStore/],
    check:
      '要按店分的新表加 `store_id bigint NOT NULL DEFAULT yuzu_store()`，读的地方按 `currentStoreId()` 过滤；写这种表在事务里（`sql.begin` / `withTx`），不在事务外用连接池直接写；每分钟任务在单据所在的门店里处理（`runInStore` / `forEachStore`）。会员、钱包、券、价目全公司一套，不按店分。',
    source: 'docs/CONVENTIONS.md 第 2 节；tests/schema-health.test.ts ⑨（8.1.52）',
  },
  {
    id: 'R10',
    title: '新迁移',
    line: '主线',
    paths: ['src/server/migrations/**'],
    newFile: true,
    check:
      '迁移号先在 `docs/ROADMAP.md` 第 7 节登记；新表写 `COMMENT ON TABLE`（金额列注明单位）、新外键同时建索引、外键与 CHECK 先 `NOT VALID` 再 `VALIDATE`；改已有数据的配升级用例（`tests/upgrade-….test.ts`，用 `schemaBefore`）；重新生成 `docs/DATA_DICTIONARY.md`；`npm run check:migrations` 列出的「已说明」逐条成立。',
    source: 'AGENTS.md「开发约定」；docs/DB_REVIEW_V8147.md；docs/TESTING.md 第 6.4 节',
  },
  {
    id: 'R11',
    title: '替别人管员工凭据',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/\/api\/staff\/:id|staff\.manage|order-pin|auth-pin|权限卡|授权密码|点单密码/],
    check: '给别人设授权密码、权限卡、点单密码这类接口：锁住目标账号后调 `modules/staff.ts` 的 `assertStaffManageTarget`，核对目标账号的岗位与门店范围，不能改比自己高的、别的门店的。',
    source: 'docs/REVIEW.md 第 8 节台账第 3 行（#164 第 1 轮审查；8.0.10 点单密码原有问题）',
  },
  {
    id: 'R12',
    title: '权限：接口与页面两边都拦',
    line: '主线',
    paths: ['src/shared/permissions.ts', 'src/server/**'],
    except: SERVER_CODE_EXCEPT,
    added: [/guard\(|PERMISSION|permissions?\.(has|includes)/],
    check:
      '新权限登记进权限表和岗位默认；接口用 `guard(...)` 拦，页面入口按同一个权限显示；按编号取数据的接口核对这条数据归不归这个人、这家店（越权）。同一份数据有几个出口的（列表、详情、预览、导入结果、导出、打印、旧接口），每个出口都套同一条权限与保密规则。没权限的岗位拿不到——有用例。',
    source: 'AGENTS.md「提交、PR 与评论」（越权是阻断项）；Codex 审查 #134（单价保密漏了导入预览与导入结果两个出口）、#133、#205、#99',
  },
  {
    id: 'R13',
    title: '冲销类操作留痕',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/app\.(post|put|patch|delete)\([^)]*(void|revers|refund|cancel|abandon|undo)/i],
    check: '反结账、作废、撤销、退款、降档、免单统一走「当场授权 + 原因」，写审计（`lib/audit` 的 `writeAudit`，动作在 `AuditAction` 里登记），进每日异常清单；不放宽店员的冲销权限。',
    source: 'docs/ROADMAP.md 第 7 节「冲销类操作留痕」',
  },

  {
    id: 'R33',
    title: '新的写事务：拿到锁以后再核对',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/\bsql\.begin\(|\bwithTx\(|\brunTx\(/],
    check:
      '做判断用的值（状态、余额、应收、已上份数、剩余数量）在拿到锁以后重新读、重新核对，不拿锁之前读到的做判断；同一编号的幂等查回放在这些校验之前（原样重提不被后来的状态挡住）；自动建的行（床位、编号）用约束或锁保证两个人同时来不重复。',
    source: 'Codex 审查 #85（四处「先锁来访再核对」）、#163（免收锁牌在来访锁内重新核对应收、幂等查回之后再校验）、#205、#225',
  },
  {
    id: 'R34',
    title: '同一条规则的每个入口',
    line: '主线',
    paths: ['src/server/modules/**'],
    added: [/\b(conflict|badRequest)\(|throw new AppError\(/],
    check:
      '新加的校验（锁单后不能改、已上的不能撤、盲点不显示应有金额这一类）搜一遍同一张单据、同一种状态的其他入口——退、撤、改、转、批量、旧接口、每分钟任务——都套上，不只改报问题的那一个；PR 说明写「同类入口查过哪些」。',
    source: 'Codex 审查 #161（锁单校验漏了钟房退钟入口）、#68（撤回部分上菜、加入与离开钱箱的响应漏了同一条规则）、#131（提交锁漏了取消与改菜篮）',
  },
  {
    id: 'R35',
    title: '汇总与计数的口径',
    line: '主线',
    paths: ['src/server/modules/**'],
    added: [/\b(SUM|COUNT)\(/],
    check:
      '汇总、计数排除已作废、已撤销、已转走、已处理完的行；「今天」按营业日算（`src/shared/business-date.ts` 的 `businessDate` / `businessDateOf`），不按自然日；分页的列表不在一页里算总数。和 `cli check`、每日对账用的是同一个口径。',
    source: 'Codex 审查 #94（今日核销数没排除已作废的）、#82（占用数没排除已处理的）、#195（没排除已转走的）、#135（预警没分页）',
  },
  {
    id: 'R36',
    title: '收银金额：页面算的和入账的是同一个数',
    line: '主线',
    paths: [
      'src/server/modules/frontdesk/**',
      'src/client/features/frontline/cashierDesk*',
      'src/client/features/frontdesk/**',
      'src/shared/checkout.ts',
      'src/shared/deduction.ts',
      'src/shared/frontdesk*.ts',
    ],
    added: [/(amount|cents|total|payable|prepa|discount|deposit|refund|due)/i],
    check:
      '应收、折扣、预付、押金、分账：页面显示的、预结单打印的、服务端入账的是同一个算法（共用 `src/shared/` 里的函数，不各写一份）；分给每个成员的加起来等于总额；预付、押金只抵一次。跑 `tests/cashier-characterization.test.ts`（结账金额特征化用例，金额变了要说得出为什么）与 `tests/checkout.test.ts`。',
    source: 'Codex 审查 #196（团队预付没从应收里扣）、#169（F3 折扣、通用券的金额对不上）、#174（没挂账的房费没进成员离场分账）；docs/CASHIER_RESCUE.md',
  },
  {
    id: 'R39',
    title: '挂账时折成 0、结账时再定收不收的行',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/\binsertAutoDiscount\(|\bloadPlayActivity\(|\bloadPlayPass\(|\bloadTicketPick\(/],
    check:
      '挂账时按当时的规则记原价、自动折成 0（`insertAutoDiscount`，随门票结的娱乐与新生乐园门票、随门票结的餐），结账时再定收不收的：结账读那几行**不以此刻规则生效为前提**——关了开关、项目停用 / 改名 / 改分类 / 价改成 0、重新导入认不出那一项、后台换了项目，那几行照样要有去处（照价收，或按已记的定），不能读不到就当没有（等于全免、不封顶，自检账内自洽不会报）。照 `play-pass-data.ts` 的 `loadPlayActivity`：规则不生效时只读已折成 0 的那几行、带 `off` 照价收进随票娱乐费。用例要有「挂账以后改规则再结账」的一条（`tests/play-pass.test.ts`「已随门票结、结账前规则变了」）。',
    source: 'docs/VERIFICATION.md 第 6 节（v8.4.82 本机运维验收：关掉畅玩券开关后结账，已随门票结的娱乐费全部免收）',
  },

  // ───────────── 页面 ─────────────
  {
    id: 'R14',
    title: '页面的写请求：结果待确认',
    line: '主线',
    paths: CLIENT,
    added: [/\bapi\.(post|put|patch|delete|del)\b|useMutation\(|sendErpOp\(|savePending\(/],
    changed: { 'src/client/lib/api.ts': /\b(?:writesInFlight|requestWithRetries|RESEND_BUDGET_MS)\b|\bredirect:\s*write\b/ },
    check:
      '提交前本机保存并读回核对原编号与请求，存不了就不发。超时、断网、5xx、回包中断或查不到结果都保留待确认，只能原样重提或经服务端确认作废。明确拒绝用 `lib/api` 的 `isRejected`，重提不用 `notSentAsRejection`。ERP 用 `sendErpOp` + `ErpPendingPanel`。改请求层时对照 `tests/client-api.test.ts`，等待期间不自动刷新，超期或跳转不补发。',
    source: 'AGENTS.md「开发约定」（v0.7.23）、docs/CONVENTIONS.md 第 3 节、#94、#131、#170、#173、#196、#205（结果不确定时没留住原请求）、#1186（弱网重试）',
  },
  {
    id: 'R37',
    title: '请求来回期间的输入与草稿',
    line: '主线',
    paths: CLIENT,
    added: [/\b(set)?[Dd]raft\w*\(|\bsetForm\w*\(/],
    check:
      '请求在路上时店员又改了输入：回来以后不清掉新输入、不拿旧回应盖掉新状态；提交成功只清这一次提交的那份草稿；换了对象（换桌、换手牌、换单据）草稿跟着重置；请求没回来之前同一份草稿的保存、取消、修改入口一起锁住。',
    source: 'Codex 审查 #129（保存完成时清掉了请求期间新输入的名字）、#155、#173（发放草稿没重置）、#141、#133（附件上传中还能存草稿）',
  },
  {
    id: 'R15',
    title: '本机「结果待确认」记录原样重提前先核对',
    line: '主线',
    paths: CLIENT,
    added: [/createLocalOps|localOps|pendingOps|erpPending|localStorage\.(get|set)Item/],
    changed: {
      'src/client/lib/pendingStorage.ts': /\bwritable\b|\b(?:sameRequest|match|remember|persist)\s*\(/,
      'src/client/features/frontdesk/pending.tsx': /\b(?:checkinRetry|reconcileOnce|match)\s*\(/,
    },
    check:
      '重提前只认本页允许的方法、地址与内容（见 `lib/localOps.ts` 的 `accept`），防止伪造请求。对照 `tests/pending-storage.test.ts`，读取失败不覆盖旧单，查回后再核对原编号和内容，另一页已处理或改动的单不重发、不误删。',
    source: 'docs/REVIEW.md 第 8 节台账第 4 行（#173 安全审查）、docs/VERIFICATION.md 第 6 节（#1058 多页重提）',
  },
  {
    id: 'R45',
    title: '断网或升级后恢复查询和待确认查回',
    line: '主线',
    changed: {
      'src/client/lib/connection.ts': /\b(?:pendingReconnect|pending\.timer|rqSetOnline|RECONNECT_SPREAD_MS|signalSeq|reconnectListeners)\b|\b(?:pauseQueries|scheduleReconnect|probing\.then)\s*\(/,
    },
    check:
      '对照 `tests/upgrade-screen.test.ts`，错峰到点仍在检查连接时，下次连通要恢复暂停的查询。再次中断让旧计时失效，迟到的旧回应不能提前放行。沿 `onReconnect` 核对前台和餐饮按原编号查回一次、不重复写入，轮询和工作台同步能继续。',
    source: 'docs/VERIFICATION.md 第 6 节（#1195 页面已在线，查询仍暂停）',
  },
  {
    id: 'R16',
    title: '页面的公共部件',
    line: '主线',
    paths: CLIENT,
    except: ['src/client/components/**', 'src/client/features/print/**'],
    added: [/type="number"|<table[\s>]|role="dialog"|text-\[(?:[0-9]|1[01])px\]/],
    check:
      '数量用 `components/QtyInput`，表格用 `components/DataTable`，弹窗用 `components/Overlay` 的 `Dialog` / `Sheet`，空态用 `EmptyState`；列表取不回来用 `components/LoadFailed`（写明加载失败 + 重试），不把「没取回来」显示成「还没有」；屏幕上的字不小于 12 像素。',
    source: 'docs/CONVENTIONS.md 第 4 节（店主 2026-11-14 的七条需求；8.1.17 YS-1–YS-5）',
  },
  {
    id: 'R17',
    title: '定时取数',
    line: '主线',
    paths: CLIENT,
    added: [/setInterval\(|refetchInterval/],
    check: '新的轮询一律用 `lib/livePoll` 的 `useLivePoll`（后台不取、断网不取、回到页面与网络恢复时马上取）；`BUSY` / `RATE_LIMITED` / `OVERLOADED` 请求层已经自动重发，调用方不再叠一层。',
    source: 'docs/CONVENTIONS.md 第 3 节（8.1.3 网络波动防护）',
  },
  {
    id: 'R18',
    title: '屏幕高度与三台目标设备',
    line: '主线',
    paths: CLIENT,
    added: [/\bh-screen\b|\bmin-h-screen\b|100vh|max-h-\[\d+vh\]/],
    check:
      '整屏版面、弹窗最大高度用 dvh 的写法（`h-dvh`、`min-h-dvh`、`max-h-[88dvh]`），不写 `h-screen` / `100vh`；在商米 D3 Pro（1920 × 1080）、商米 V3（约 360 × 800）、小米平板 6S Pro（1355 × 903）上不溢出、侧栏划得动。`e2e/target-devices.spec.ts` 覆盖到这一页。',
    source: 'docs/CONVENTIONS.md 第 4 节（店主 2026-11-16 报「侧边栏划不动」、2026-11-18 定三台目标设备）',
  },
  {
    id: 'R19',
    title: '新页面的入口登记',
    line: '主线',
    paths: ['src/client/App.tsx', 'src/client/components/storeNav.ts', 'src/shared/admin.ts', 'src/shared/erp.ts'],
    check:
      '门店页面加在 `STORE_NAV` 对应组 `items` 的末尾、不另开组；后台分区在 `ADMIN_SECTIONS` 与 `ADMIN_GROUPS` 两处都加；ERP 模块按 `src/shared/erp.ts` 的注册表加；页面用 `lazyPage` 按需加载。`tests/store-nav.test.ts`、`tests/admin-ia.test.ts`、`tests/erp-ia.test.ts` 跑一遍。',
    source: 'docs/CONVENTIONS.md 第 5 节',
  },
  {
    id: 'R20',
    title: '实例标识与版本显示',
    line: '主线',
    paths: ['src/shared/instance.ts', 'src/client/components/InstanceTag.tsx', 'src/server/config.ts'],
    check:
      '登录页与门户页顶栏常显实例标识与「版本 + SHA」，窄屏也显示；`APP_ENV=production` 没设置 `YUZU_INSTANCE` 时显示「未设置实例标识」。标识或 SHA 显示错是阻断项。`tests/instance.test.ts` 跑一遍。',
    source: 'AGENTS.md「环境隔离（红线）」',
  },

  // ───────────── 后台任务、接口底座 ─────────────
  {
    id: 'R21',
    title: '定时任务与新端口',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/setInterval\(|createServer\(|\.listen\(/],
    check: '「隔一阵才跑一次」的任务用 `lib/throttle` 的 `every`，不自己 `setInterval`；新端口用 `lib/http-kit`（请求编号、日志脱敏、统一错误出口）。任务重复跑、跑到一半被停都不出错。',
    source: 'AGENTS.md「开发约定」；docs/BACKEND_REVIEW_V8148.md',
  },
  {
    id: 'R38',
    title: '每分钟的任务一条失败拖住后面的',
    line: '主线',
    paths: SERVER,
    except: SERVER_CODE_EXCEPT,
    added: [/\bforEachStore\(|export async function sweep\w*\(/],
    check:
      '逐条处理的（一家店、一张单、一位会员）用 `lib/throttle` 的 `eachIsolated`：一条一直失败不拖住后面的，全部跑完再把错误抛给任务记日志；整批一个事务的改成一条一个事务（一条出错不让整批回滚）；记数放在事务提交以后。只有要按先后、前一条没成后面就不能做的才用裸循环，并写明原因。跑 `tests/job-isolation.test.ts`，新任务补一条「编号小的那条一直失败、后面的照样处理」的用例（写法见 `tests/tech-prep-1208.test.ts` 的两家店那一条）。',
    source: 'docs/VERIFICATION.md 第 6 节（v8.4.56 验收双店对照：一家店的自动上钟一直写不进去，另一家店每分钟都被跳过）',
  },
  {
    id: 'R22',
    title: '新接口的分页',
    line: '主线',
    paths: ['src/server/modules/**'],
    added: [/\bOFFSET\b|\bpageSize\b|\boffset:/],
    check: '新接口一律用游标分页：查询参数 `before` + `limit`（默认 50，上限 200），返回 `{ items, nextCursor }`；不新写 `offset` 或 `page` + `pageSize`（旧接口的写法不动）。',
    source: 'docs/CONVENTIONS.md 第 3 节（8.1.56）',
  },

  // ───────────── 环境与数据 ─────────────
  {
    id: 'R23',
    title: '演示数据不进试用库与正式库',
    line: '主线',
    paths: ['src/server/seed*.ts', 'src/server/demo/**', 'src/server/cli.ts', 'src/server/cli/**'],
    check:
      '新的演示数据命令在 trial / production 下拒绝执行（`cli/demo.ts` 的 `refuseLiveEnv`）、没有绕过开关；重复执行不改已有记录；固定预期（`src/server/demo/*-expected.json`）跟着改；`demo-prepare` 与 `demo-check` 都过。验收只用新建的独立演示库。',
    source: 'AGENTS.md「环境隔离（红线）」',
  },
  {
    id: 'R24',
    title: '密钥、业务数据、授权字体不进 Git',
    line: '主线',
    comments: true,
    added: [/(api[_-]?key|secret|password|token)\w*\s*[:=]\s*['"][A-Za-z0-9+/_-]{16,}['"]|BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY/i],
    except: ['tests/**', 'e2e/**', 'docs/**', 'package-lock.json'],
    check: '密钥、`.env`、业务数据、备份文件不进 Git（代码库是公开的）；授权的商业字体放服务器的 brand-fonts 目录，不进 Git、不进镜像；日志里的手机号、账号用 `src/shared/mask.ts` 打码。',
    source: 'AGENTS.md「环境隔离（红线）」',
  },
  {
    id: 'R25',
    title: '运维脚本与部署编排',
    line: '主线',
    paths: ['scripts/*.sh', 'scripts/lib/**', 'compose*.yaml', 'Dockerfile'],
    check: '`shellcheck` 过；动数据之前先备份并核验；不默认连门店库、正式库；部署只用 `main` 上的版本标签或完整 SHA；`tests/backup.test.ts` 跑一遍。对门店库与正式服的写操作每次经店主同意。',
    source: 'AGENTS.md「环境隔离（红线）」「提交、PR 与评论」',
  },
  {
    id: 'R26',
    title: '附件存到库外',
    line: '附件库外线',
    paths: ['src/server/lib/blob-store.ts', 'src/server/modules/blob*.ts', 'src/server/modules/training-blob*.ts', 'src/server/ops/blob-offsite.ts', 'src/server/ops/backup-blobs.ts'],
    check:
      '新接入的附件表按安全域的开关（off / read / write）走 `lib/blob-store`，不直接读写专用卷；回填保留库内旧列（B13），读回核对摘要；备份旁的 `.blobs.json` 清单与恢复时的专用卷防护（B9）不绕过；缺附件时不提前发布备份。`cli blob-check --verify` 过。',
    source: 'docs/BLOB_OFFLOAD.md 第 4 节；#234（异地恢复缺附件时不提前发布数据库备份）',
  },

  // ───────────── 用例与 CI ─────────────
  {
    id: 'R27',
    title: '浏览器用例不靠等、不靠重试',
    line: '主线',
    paths: BROWSER_TESTS,
    added: [/waitForTimeout\(|\.fixme\(|\.only\(|retries\s*:/],
    check:
      '不用固定等待：等条件（元素出现、请求回来、文字变了）。不跳过、不靠重试过关——CI 把「重试后才通过」算失败。按尺寸跳过用现成的写法。时过时不过又找不到根因的用例删掉并在 PR 里写原因，不留着靠重跑（`docs/VERIFICATION.md` 第 4 节）。',
    source: 'docs/VERIFICATION.md 第 1 节实测（2026-11-26 到 12-05 main 全量 158 次里 6 次浏览器验收重跑才过）；docs/TEST_AUDIT.md 第 5 节',
  },
  {
    id: 'R28',
    title: '模拟读卡、扫码',
    line: '主线',
    paths: BROWSER_TESTS,
    except: ['e2e/card-reader.ts'],
    added: [/keyboard\.type\([^\n]*\bdelay\b(?!:\s*(?:HAND_DELAY|[2-9]\d|\d{3,})\b)/],
    check:
      '模拟读卡器、扫码枪一律用 `e2e/card-reader.ts` 的 `swipe`（按读卡时间戳发键），不自己 `keyboard.type` 加几毫秒的延时——机器忙的时候键与键之间会超出读卡间隔。模拟人手打字（延时 20 毫秒以上）不算。',
    source: 'docs/REVIEW.md 第 8 节台账第 2 行（#143 合并后 main 的 CI、#226）',
  },
  {
    id: 'R29',
    title: '新的浏览器用例',
    line: '主线',
    paths: ['e2e/**/*.spec.ts'],
    newFile: true,
    check:
      '照模块名起文件名、不带版本号（测试计划按名字挑，带版本号的事后难合并）；会改数据的只在门店电脑跑，用完恢复；点主导航用 `e2e/nav.ts` 的 `clickNav`；不依赖别的用例留下的数据（CI 是分通道跑的，单独跑要能过）。本机先 `npm run verify -- --spec <文件>` 跑通。',
    source: 'docs/TESTING.md 第 2、6.7 节（拆组后暴露出 `price-list` 靠别的用例留下的班次）',
  },
  {
    id: 'R30',
    title: '新的集成测试',
    line: '主线',
    paths: ['tests/**/*.test.ts'],
    newFile: true,
    check:
      '纯计算、纯规则的用例不引 `tests/helpers.ts`（自动进秒级一档）；升级用例文件名照 `upgrade-…` 起、用 `schemaBefore` / `oldSchema`；修缺陷补的短期用例开头写「// 重点观察：…；到期 …；来源 PR #…」；PR 说明写这条用例拦什么缺陷，说不出来的不加。',
    source: 'docs/TESTING.md 第 4、6.7 节；docs/REVIEW.md 第 8 节',
  },
  {
    id: 'R40',
    title: '用例按「今天」查、时刻又放在「现在」前后',
    line: '主线',
    paths: ['tests/**', 'e2e/**', 'e2e-canteen/**'],
    except: ['tests/reliability.test.ts'],
    added: [
      /\/api\/business-day\b/,
      /[?&](?:from|to|date)=\$\{today\}/,
      /\b(?:from|to|date|businessDate):\s*today\b/,
      /\bmpToday\(/,
      /\bstartsAt\b.*\bDate\.now\(\)\s*\+/,
      /\bend:\s*['"]23:59['"]/,
      /\bbusinessDateOf\(\s*new Date\(\)/,
      /\baction:\s*['"]sign_in['"]/,
      // 按钟点跳过的用例：CI 汇总不认跳过，碰上那几十分钟整班列车判红（#888）
      /\b(?:it|test|describe)\.(?:skipIf|runIf)\([^)\n]*(?:midnight|minute|hour|clock|Date\b)/i,
      /\btest\.skip\([^\n]*(?:\bminute\b|\bhour\b|midnight|getHours\(|getUTCHours\(|minuteOfDay\(|Date\.now\(|new Date\()/i,
    ],
    check:
      '拿「今天」（营业日或自然日）去查，同一条用例里又把时刻放在「现在」前后（`Date.now() ± …`、`now() - interval …`）：北京时间 23 点以后会跨过零点，零点到营业日切换（默认 6 点）之间营业日还是昨天，这两段时间跑会少几条、后面的用例跟着红。同一营业日累计、对账时，固定 Date 到同一个时刻。跨日场景单独核对切换前后两边的记录，见 tests/platform-redemptions.test.ts 与 tests/mp-recharge-quota.test.ts。查范围可以放宽到前后各一天，或者把时刻定在当天中午。预约、订房这类有营业时段的，开始时刻别放在「现在 + 几小时」（`startsAt: Date.now() + …`）：北京时间晚上 10 点以后跑会落到时段外（技师预约 11:00–02:00）被拒，定在明天营业日的固定时刻（照 `tests/tech-1213.test.ts` 的 `startAt`）。时段设成 `00:00`–`23:59` 当「全天」也不行：结束那一分钟不算，23:59 跑就不在时段里，改成「现在」前后各一小时（跨夜照跨夜算，查记录前后各放宽一天，照 `e2e-canteen/terminal.spec.ts`）。本机用 `APP_TIMEZONE` 换个时区，让门店的「现在」落在 23 点多、2 点多各跑一次（时区 Etc/GMT-N 是 UTC+N），都过了再交。在 `beforeAll` 里取一次「今天」（`businessDateOf(new Date(), …)`）、给技师上牌，后面的用例又按真实时间生成、找空闲技师：整个文件跑几分钟，碰上营业日切换（北京 06:00 = UTC 22:00）后面的就红，在 `beforeAll` 一开头调 `tests/business-day-pin.ts` 的 `pinBusinessDayAwayFromNow` 把切换点挪开。浏览器用例一样：先给技师上牌（`sign_in`）、结账，后面再派钟、按「今天」看看板的，在文件或 `describe` 顶上调 `e2e/business-day-pin.ts` 的 `pinBusinessDayAwayFromNow()`（每条用例开始前挪开、结束改回原来的，同一条通道里的文件共用一台门店系统）。不要按当前钟点跳过用例（`skipIf(nearMidnight)`、`test.skip(minute < 31)`）：CI 汇总不认跳过，那几十分钟里跑的合并列车必红；把时刻固定下来，照 `tests/mp-allinpay-recharge.test.ts` 的 `beijingClock`（拨仿真服务的钟）或考勤用例 #943 的写法。',
    source:
      'docs/VERIFICATION.md 第 6 节台账（2026-12-11 合并列车 23:07 撞上 `tests/room-desk-1211.test.ts`；同日 #436 列车撞上 `tests/menu-rules.test.ts` 跨零点；同日 #446 的 CI 06:03 撞上 `tests/cashier-cx73-74.test.ts` 按 `date=${today}` 导出，起止不叫 from / to 没认出来；2026-12-14 #581 列车 23:26 撞上 `tests/tech-mobile.test.ts` 预约定在「现在 + 2 小时」，再上车 23:59 撞上 `e2e-canteen/terminal.spec.ts` 开饭时间 00:00–23:59；2026-12-15 #658 的 CI 北京 06:00 撞上 `tests/ai.test.ts` 在 `beforeAll` 取一次「今天」、`tests/crm-room-flow-p02.test.ts`、`tests/clockroom.test.ts` 在 `beforeAll` 给技师上牌；2026-12-20 #923 列车北京 06:00 撞上 `e2e/frontline-rooms.spec.ts` 上牌以后派钟、`e2e/regression/gr1-pages.spec.ts` 结账以后看「今天」的看板，#925；2026-12-19 #882 列车北京 23:55 撞上按钟点跳过的 `tests/mp-allinpay-recharge.test.ts` 与 `e2e/oa-attendance.spec.ts`，两个汇总红，#888）',
  },
  {
    id: 'R31',
    title: 'CI、测试计划与验证脚本本身',
    line: '主线',
    paths: [
      '.github/**',
      'scripts/ci/**',
      'scripts/test-plan*.mjs',
      'scripts/plan-rules.mjs',
      'scripts/test-tiers.mjs',
      'scripts/verify*.mjs',
      'scripts/reliability*.mjs',
      'scripts/scorecard.mjs',
      'scripts/review-*.mjs',
      'scripts/merge-pr.mjs',
      'playwright*.config.ts',
      'vitest*.config.ts',
    ],
    except: ['.github/pull_request_template.md'],
    check:
      '只许把规则加严或补全，不许为了快把高风险的挪出去；汇总 job 的检查名不变，「一项不少、没有失败、没有重试后才通过」的核对不削弱；几条通道同时迁移要 `max_locks_per_transaction` 512；装浏览器按 Playwright 的清单核对系统库与中文字体（只看打不打得开会漏字体）；工作流里从 PR 读到的值不直接拼进命令；合并列车（能写仓库的工作流）只跑 `main` 上的脚本、不执行 PR 的代码，`main` 只快进不强推，候选提交全量通过才到站。规则脚本的用例跟着改。',
    source: 'docs/TESTING.md 第 6.7、7.6 节（#123 三轮 CI 踩到的三件事、#166 锁表）；docs/VERIFICATION.md 第 5 节；docs/MERGE_FLOW.md 第 3.2 节',
  },
  {
    id: 'R32',
    title: '还没定的经营规则',
    line: '主线',
    paths: ['src/**'],
    comments: true,
    added: [/待店主|[（(]待确认[）)]|待定|模拟默认|\bpending: true\b/],
    check: '经营规则没定时内置模拟默认值并在页面上标「待确认」，同时记进 `docs/PENDING_DECISIONS.md`；店主的新决定先写进 `docs/PENDING_DECISIONS.md` 与 `docs/ROADMAP.md` 再开发。',
    source: 'AGENTS.md「阶段与门禁」「开发约定」',
  },
  // ───────────── 页面：员工看到的列表 ─────────────
  {
    id: 'R41',
    title: '列表只列在用的',
    line: '主线',
    paths: CLIENT,
    added: [/显示已删除|showDeleted|deletedCount|已删除|已停用|已停售|onlyInactive/],
    check:
      '列表、下拉、搜索结果不列删除了的，也不算进「共几项」；不放「显示已删除」的勾，要恢复的放在列表最底下单独的窗口。停用、停售的默认不列，放进状态筛选里单独看。历史单据、报表照旧显示当时的名称。照 `docs/CONVENTIONS.md` 第 4 节「列表只列在用的」。',
    source:
      '店主 2026-12-13（`docs/PENDING_DECISIONS.md` LS6、LS13：「关于删除的菜品信息就不要再存在与列表内里，很多看着就会很杂」，价目表零点菜品里还列着已停用、名字叫「1」的条目）；docs/VERIFICATION.md 第 6 节台账 2026-12-13',
  },
  // ───────────── 页面：交给门店系统的时刻 ─────────────
  {
    id: 'R42',
    title: '页面交给门店系统核对的时刻用门店系统的钟',
    line: '主线',
    paths: CLIENT,
    added: [/\b[a-z]\w*At\s*:\s*new Date\((?!\))[^)]*\)\.toISOString\(\)/],
    check:
      '页面在本机记下一个时刻（扫到的时间、核销时间、确认时间……）交给门店系统、门店系统拿它核对时效或定日子的，这个时刻用 `serverNowMs()`（`src/client/lib/serverClock.ts`：接口回复带 `serverTime` 时收到的那一刻记下时差）取，不用 `Date.now()`。门店里的终端、平板、收银机时钟常常不准，差一两分钟就会把对的码当成过期、把单子记到别的时段。页面一打开就调、带回 `serverTime` 的接口要有（照 `terminalMe`）；只在本机显示、本机算间隔的照旧用 `Date.now()`。',
    source:
      '店主 2026-12-15「饭卡码一个都刷不上、提醒陌生人」：饭堂门口终端从 8.2.43 起按本机时钟报扫到的时间（`docs/V8243_CANTEEN_TERMINAL.md` 第 6 节）；v0.7.7 前台电脑时钟不准（`src/client/lib/serverClock.ts`）；docs/VERIFICATION.md 第 6 节台账 2026-12-15',
  },
  // ───────────── 门店的日子与钟点 ─────────────
  {
    id: 'R43',
    title: '门店的日子与钟点按门店时区、门店系统的钟',
    line: '主线',
    paths: ['src/server/**', 'src/shared/**', 'src/client/**'],
    except: ['src/server/migrations/**'],
    added: [
      /\b(?:businessDateOf|calendarDateOf|businessDayStart|zonedTime|zonedParts|minuteOfDay|todayIn|dateIn|clockIn|storeToday|storeParts|storeTimeAt|parseStoreWall)\(/,
      /\bAT TIME ZONE\b|\bdate_trunc\(|\bextract\((?:hour|dow|isodow|day)\b/i,
      /\.toISOString\(\)\.slice\(0,\s*(?:7|10|16)\)/,
      /\bDate\.UTC\(/,
    ],
    check:
      '算「哪一天」「几点」的代码：① 选对口径——营业日（按切换点，`businessDateOf(…, config.timezone, 切换点)`）还是自然日（零点，`todayIn` / `dateIn` / `calendarDateOf`），在注释里写明；② 时区从 `config.timezone`（深处 `storeTimeZone()`、页面 `displayTimeZone()`）来，不写死；③ SQL 里按门店时区截日子写 `AT TIME ZONE ${tz}` 或把门店的日子当参数传进去，`date_trunc`、`extract(hour …)` 对 timestamptz 用的是数据库会话的时区；④ `toISOString().slice(0, 10)` 只用在本来就是 UTC 零点的日期加减上（照 `shiftDate`），不拿来问「这一刻在门店是哪天」；⑤ 用例写一条北京时间 0 点到营业日切换之间（UTC 还是前一天）的时刻，vitest 进程固定在 UTC（`tests/app-only-env.ts`）才看得出差错；⑥ 页面交给门店系统核对的时刻用 `serverNowMs()`（R42）。规矩见 `docs/CONVENTIONS.md` 第 7 节，排查步骤见 skill `yuzu-time`；`npm run check:code` 拦得住的写法（getHours、UTC 当今天、写死 +08:00、SQL current_date）不用在这里再核对。',
    source:
      '店主 2026-12-15「把终端时差问题整理成 skill、时区规范落实到代码和配置、加进开发自检清单」（`docs/PENDING_DECISIONS.md` JN10）；饭卡码一个都刷不上（`docs/V8243_CANTEEN_TERMINAL.md` 第 6 节）；docs/VERIFICATION.md 第 6 节台账 2026-12-11、12-14 跨零点三次',
  },
  // ───────────── 价格、名称、上下架的读写登记 ─────────────
  {
    id: 'R44',
    title: '价格、名称、上下架的登记表改了：消费方逐个核对过',
    line: '主线',
    paths: ['scripts/data-consumers.config.mjs', 'src/client/lib/queryDomains.ts'],
    check:
      '`npm run check:code` 第 13–15 条只看得出「谁读谁写变了」，核对做没做要人看：① 登记表里改了哪一行，就用 `node scripts/check-data-consumers.mjs --show 表名` 列出读它的，逐个看是现读还是自己存了一份，存了的这次写完要不要跟着改；② 新写的登记 `domain: null`、`library: { by, why }`、`DIRECT_OK`、`READ_OK`、`ENTRY_READS` 这些例外，理由讲得通；③ 迁走一类数据的，旧读取函数删掉或自己关死，`RETIRED` 里还留着的名单只减不增；④ PR 说明写了核对过哪几处。做法见 `docs/DATA_CONSUMERS.md`。',
    source: '店主 2026-12-26「涉及价格、名称、上下架字段改动时，强制核对所有消费方和缓存失效」「不能只靠 SQL 过滤藏起来」；docs/VERIFICATION.md 第 6 节台账 2026-12-26',
  },
];
