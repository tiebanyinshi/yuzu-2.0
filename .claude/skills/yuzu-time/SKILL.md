---
name: yuzu-time
description: 门店设备时钟不准或时区不对（饭卡码全判过期、终端钟差几小时、凌晨日子算成前一天、跨零点用例变红）的现场排查与修复；写或审算「今天」「几点」「营业日」「过期」、按时段截数据、页面交时刻给门店系统核对的代码时，照门店时区与门店系统的钟写。不用于计费口径、营业时间等经营规则的取舍，也不用于与时间无关的扫码、刷脸故障。
---

# 终端时差与门店时区

店主 2026-12-15：饭堂门口终端的钟慢了几分钟，饭卡码一个都刷不上、全播「陌生人，不准吃！」（PR #626 修好）。要求把这次的现象、根因、修复命令和开发时的时区规范写成 skill，规范落到代码与配置里（决定记在 `docs/PENDING_DECISIONS.md` JN10）。

规矩原文在 `docs/CONVENTIONS.md` 第 7 节「时间与时区」、可靠性清单 R40、R42、R43（`scripts/reliability.config.mjs`）、`scripts/check-code.mjs` 第 9 条。这里只写怎么查、怎么做；和原文不一致时以原文为准，并在 #467 记一笔。

## 1. 现象 → 先看哪里

| 现场看到的                                                      | 多半是                                                             | 先做                    |
| --------------------------------------------------------------- | ------------------------------------------------------------------ | ----------------------- |
| 饭卡码一个都刷不上，红字下小字「码过期了」，刷脸正常            | 终端钟比门店系统慢 1 分钟以上，页面还是 #626 以前的旧版            | 第 2 节 ①②              |
| 一部分码刷得上、一部分「码过期了」                              | 终端钟慢 30–60 秒，或员工手机的饭卡码页停在后台太久                | 第 2 节 ①；请员工刷新码 |
| 「码对不上」、终端钟快                                          | 终端钟快 2 分钟以上（门店系统拒 `CLOCK_AHEAD`）                    | 第 2 节 ①②              |
| 终端顶上提示「本机钟慢 N 分钟，已按门店系统时间」               | 已按门店系统走、不影响认码；只是设备没开自动对时                   | 第 2 节 ②               |
| 终端、平板顶上的钟差整几个小时，「几点开饭」不对                | 设备时区没设成上海，页面还是旧版；或 `APP_TIMEZONE` 写错           | 第 2 节 ②③              |
| 北京时间 0–8 点做的单、资料到期判断算成前一天，报表少一天       | 代码拿 UTC 的日子当今天、或按进程时区取钟点                        | 第 3 节                 |
| 前台补单「实际时间不能晚于现在」、维修「要晚于现在」误报        | 电脑钟快；页面还在用本机的钟比                                     | 第 2 节 ①；第 3 节      |
| 用例在北京时间 23 点以后、6 点以前变红，白天又绿                | 用例跨零点、营业日切换（不是终端问题）                             | 可靠性清单 R40          |

饭卡码怎么核对（判断时要知道的）：员工手机按门店系统的钟每 30 秒出一个码；门店系统拿码里的时刻和终端报来的「扫到的时间」比，往前认 90 秒、往后认 30 秒，终端报的时刻比门店系统快 2 分钟以上直接拒。8.2.43（PR #94，提交 `fb6215b9d`）到 #626 之前，终端按自己的钟报「扫到的时间」，钟慢 1 分钟以上就全判过期；刷脸一直按门店系统的钟，所以不受影响。来龙去脉见 `docs/V8243_CANTEEN_TERMINAL.md` 第 6 节、`docs/releases/pr-626.md`。

## 2. 现场排查与修复

① **门店系统的钟准不准、版本对不对**（门店电脑上，地址换成那台门店系统的）：

```bash
curl -s http://门店系统地址/api/ping
date -u +%Y-%m-%dT%H:%M:%SZ
```

`/api/ping` 回的 `time` 是门店系统的钟（UTC），`timezone` 是门店时区，`version`、`commit` 是在跑的版本。`time` 和本机 `date -u` 差一分钟以上，先校门店系统所在机器的时间（开 NTP 自动对时），不要去改终端迁就它。版本早于 #626 的，饭卡码照旧会按终端自己的钟判：等本机 Gemini 发新版，店主放行。

② **终端、平板、收银机**：设置 → 日期和时间 → 打开「自动设置时间」和「自动设置时区」（时区选上海）；然后把页面刷新一次（或关掉浏览器重开），不刷新还是旧页面。刷新后找一位同事扫一次饭卡码，应显示「可以开饭」。还不行的，记下红字下面那行小字（「码过期了」「码对不上」「这不是柚子饭堂的饭卡码」）再查。

③ **门店时区配置**：`.env` 里的 `APP_TIMEZONE` 只写 `Asia/Shanghai` 这种名字（UTC+8 也可写 `Etc/GMT-8`，符号相反），不写 `+08:00`；写错的门店系统启动时就报错停下。`compose.yaml` 给数据库与应用容器设了同样的 `TZ`。改配置、重启属于现场发布，交本机 Gemini，不在开发会话里动正式、试用、影子环境。

## 3. 开发时怎么写

写代码前对一遍：这个时刻是**拿来和门店系统比的**（用门店系统的钟），还是**算门店的哪一天、几点**（用门店时区），还是**只量间隔**（本机钟就行）。

| 要做的事                                     | 服务端                                                 | 页面                                                      |
| -------------------------------------------- | ------------------------------------------------------ | --------------------------------------------------------- |
| 现在（和门店系统比过期、窗口）               | `new Date()` / `Date.now()`（服务端就是门店系统的钟）  | `serverNowMs()`（`src/client/lib/serverClock.ts`）        |
| 门店的今天（自然日）                         | `todayIn(config.timezone)`（`src/server/lib/dates.ts`）| `storeToday()`（`src/client/lib/storeTime.ts`）           |
| 某一刻在门店是哪天 / 几点                    | `dateIn` / `clockIn`；深处没 deps 用 `storeTimeZone()` | `storeParts` / `storeMinuteOfDay`                         |
| 时刻写成文字（导出、小票、提示、显示）       | `stampTextOf` / `zonedText`（`@shared/business-date`） | `formatTime` / `formatDateTime`…（`lib/utils`）；打印页同左 |
| 门店某天几点是哪一刻                         | `zonedTime`（`src/shared/business-date.ts`）           | `storeTimeAt`；输入框来回 `storeWallValue` / `parseStoreWall` |
| 营业日（按切换点）                           | `businessDateOf(at, config.timezone, 切换点)`          | 用会话、接口给的营业日，不自己算                          |
| SQL 截日子                                   | `${todayIn(tz)}::date` 当参数，或 `AT TIME ZONE ${tz}` | —                                                         |

步骤：

1. 新接口要被设备一打开就调的（终端、平板），回复带 `serverTime`（照 `terminalMe`）；别的页面不用管，每分钟一次的连通检查 `/api/ping` 已顺带校正 `serverNowMs()`。
2. 写完跑 `npm run check:code`（第 9 条拦 `getHours` / `setHours` / `getTimezoneOffset`、UTC 当今天、写死 `Asia/Shanghai` 与 `+08:00`、`business-date` 以外自己写的 `Intl.DateTimeFormat` 与 `toLocaleTimeString`、SQL `current_date`）。被拦了照提示换成上表的函数，不加例外；没有要的样式在 `business-date` 的 `STYLES` 里加一条。
3. 用例：vitest 进程固定在 UTC（`tests/app-only-env.ts`），写一条北京时间 0 点到营业日切换之间的时刻（UTC 还是前一天），断言门店的日子，照 `tests/store-time.test.ts`。门店时区按传进去的算，期望值写成 `new Date('2026-12-15T01:30+08:00')`，不写 `new Date(2026, 11, 15, 1, 30)`（那是进程时区）。
4. 设备钟不准的浏览器用例只改页面的 `Date`（照 `e2e-canteen/terminal.spec.ts`「终端时钟慢 3 分钟照样认码」的 `addInitScript`），不用 `page.clock`：它连 `performance.now` 一起改，扫码枪的按键间隔会乱，码被当成乱码。
5. `npm run test:plan` 命中 R42、R43 的逐条在 PR 说明里写核对结果。

## 4. 修过以后怎么验

```bash
npx vitest run -c vitest.unit.config.ts tests/store-time.test.ts tests/check-code.test.ts
npx vitest run tests/canteen-terminal.test.ts
E2E_BASE_URL=http://127.0.0.1:<端口> E2E_CANTEEN_URL=http://127.0.0.1:<员工端口> npx playwright test -c playwright.canteen.config.ts e2e-canteen/terminal.spec.ts
```

最后一条要先起开着员工端口、带 `CANTEEN_CODE_SECRET` 的应用，库里有演示数据的店主（`docs/COMMANDS.md` 员工食堂那一行），用新建的独立合成库，不连试用、影子、正式库。想看别的时区下会不会算错：本机用 `APP_TIMEZONE=Etc/GMT-10`、`Etc/GMT+5` 各跑一次相关用例（R40 的做法）。
