// 代码整洁检查（8.1.3，docs/RESILIENCE_V813.md 第 3.1 节，WL1）：CI 跑，挂了不能合。npm run check:code
//   1. 没用到的导入、变量、参数（tsc --noUnusedLocals --noUnusedParameters；用不到的参数写成下划线开头）；
//   2. 事务里没等结果的查询：tx`…`、tx.unsafe(…) 写成一句单独的语句（没有 await / return / 赋值）。postgres.js 3.x
//      在事务结束以后才发出的语句会落到别的连接上、不在事务里（4.0 的更新日志），这种写法一律不许；
//   3. 只用到类型的导入写成 import type（import { type A, type B } 改成 import type { A, B }）；
//   4. 名词统一（8.1.15，docs/CONVENTIONS.md「名词」）：菜卖完写「沽清」，不写「估清」（页面、提示、导出、用例、注释都一样）。
//      2026-12-13（店主）起供应链术语换成一看就懂的说法：库存长期不动的物料写「久未出库」，「呆滞」「待滞」都不再用
//      （2026-12-09《ERP 供应链模块优化》需求 6 定的「待滞」作废）；「受管物料」写「库存物料」，「未建期初」写「未录初始库存」。
//   5. 点按热区 .tap 的元素自己要是定位元素（styles.css 里 .tap::after 是 absolute 的外扩层）：同一串样式里带 relative / absolute / sticky / fixed。
//      没带的在触屏上（平板、商米）外扩层按最近的定位祖先铺开，盖住整列、别的按钮点不到（8.4.5 后厨格子，CI 平板竖屏用例点不到；VERIFICATION 第 6 节）。
//   6. 锁里按操作编号查到就返回、不核对内容（2026-12-09 验收 P1；VERIFICATION 第 6 节）：服务端事务里 tx`SELECT 一列 FROM … WHERE client_key = …`
//      紧跟「查到了就 return」的不许，要连请求摘要或关键字段一起取出来比，不一样的拒绝。
//   7. 写了浅色字或浅色描边（text-paper / border-paper / …-white）的 <button> 自己写明底色（bg-…，透明的写 bg-transparent）：
//      商米终端的 QQ 浏览器上没写底色的按钮画成白底，深底上的浅色字整个看不见（2026-12-09 饭堂终端「重新打开摄像头」；VERIFICATION 第 6 节）。
//   8. 页面里不写自带边框的原生 <select>（className 里有 border 却没有 appearance-none）：浏览器各画各的箭头，Mac 的 Chrome 上箭头错位、
//      和别的下拉不一样（2026-12-11 店主截图「库存板块 icon 显示错位」；VERIFICATION 第 6 节）。用 components/ui 的 Select（统一的箭头）。
//   9. 门店的日期、钟点按门店时区与门店系统的钟（店主 2026-12-15「饭卡码一个都刷不上」之后，docs/CONVENTIONS.md 第 7 节）：src 里
//      不用按进程、设备时区的 getHours / setHours / getDate / getTimezoneOffset 这些；不拿 new Date().toISOString().slice(0, 10) 当今天；
//      时区名 Asia/Shanghai 只写在 src/shared/business-date.ts（DEFAULT_STORE_TIMEZONE）；不写死 +08:00 去拼时刻；
//      日期、钟点写成文字只走 business-date 的 zonedText 等几个函数：别处不新建 Intl.DateTimeFormat，不对时刻用 toLocaleString /
//      toLocaleDateString / toLocaleTimeString（没写 timeZone 的按设备、进程的时区；写了的每次新建一份 Intl 对象，几千行的导出会占住整个门店系统）；
//      不把日子和钟点拼成一串直接 new Date(`${日子}T${几点}:00`)（按设备时区）；页面核对授权过没过期用 serverNowMs()，不用 Date.now()；
//      服务端的 SQL 不用 current_date / now()::date / localtimestamp（数据库会话的时区：正式库随容器是门店时区，CI 是 UTC），传门店的日子进去。
//  10. 会滚动的内容区（页面里的 <main>、外壳的 data-testid="app-content"，样式里有 overflow-auto / overflow-y-auto）自己做定位参照：同一串样式里带
//      relative / absolute / sticky / fixed / @container（不带屏宽前缀）。没带的，里面没有定位参照的 sr-only 标题、隐藏输入框以整页为准，
//      画到内容区外面把整页撑高：内容区滚到底整页跟着滚，外壳被推上去、屏幕下面只剩底色（2026-12-20 后台「房间」；VERIFICATION 第 6 节）。
//  11. 浏览器用例里换账号不直接调退出接口，用 e2e/session.ts 的 logoutByApi（先离开页面再退出）：页面还开着就退出的话，晚到的请求吃到 401、
//      跳到 /login 记下「登录后回到原页」，接着 goto('/login') 等于刷新，下一个账号登录后被送回上一个账号的页面
//      （main 4d3ecc1 的 approvals、#894 全量 CI 的 warehouses；VERIFICATION 第 6 节 2026-12-20）。
//  12. 仓库里的 .sh（品牌资料除外）不写紧挨非 ASCII 字符的 $变量名（「$KEYSTORE。」「$VERSION_NAME（」），写成 ${变量名}：macOS 自带的
//      bash 3.2 把多字节字符的字节当成变量名的一部分，set -u 下报 unbound variable（2026-12-20 本机打门店安卓包；VERIFICATION 第 6 节）。
//  13–15. 价格、名称、上下架的「谁在写、谁在读、写完刷哪里」对得上登记（店主 2026-12-26；docs/DATA_CONSUMERS.md）：
//      13 页面缓存按领域失效、14 跨模块读清单、15 迁走的数据不再读。规则在 scripts/check-data-consumers.mjs，登记表在 scripts/data-consumers.config.mjs。
//  16. 工位页（src/client/features/frontline）写完放进看板的用 lib/putFresh，不直接 setQueryData：在动作之前发出、之后才回来的那次刷新是旧的，
//      会把屏上盖回动作之前，接着按的键就照旧样子发（2027-01-01 内测复盘；VERIFICATION 第 6 节）。放进去以后紧接着重取同一份的放过
//      （重取会取消在路上的那次）；别的确实要直接放的，在上一行写「// 直接放：原因」。
//  17. 工位页里选中的不在清单里了，不许悄悄换成第一条、不许按第几行记（find(…) ?? list[0]、list[Math.min(cur, …)]）：接着按的键会做到
//      别的客人头上（同上）。用 deskRowPick 的 useRowPick；清单不会自己变的，在上一行写「// 退回第一条：原因」。
// 第 1 条顺带就是类型检查（CI 里不再单独跑一遍 npm run typecheck）：编译器没跑完——被信号终止（内存不够被系统杀掉）、
// 退出码不是 0 却一条诊断也没有——算检查没做完，照样不过，不当成「没查出问题」。
// 小程序线的目录与文件（scripts/check-line-scope.mjs 的 classify 认作小程序线自己的）不查，由小程序线决定什么时候接上。
// 退出码：0 通过，1 有问题。

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { classify } from './check-line-scope.mjs';
import { dataConsumerProblems } from './check-data-consumers.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const isMpLine = (path) => classify({ status: 'M', path }).kind === 'free';

/** 1. tsc 报的没用到的东西（只留主线的） */
export function unusedFindings(tscOutput) {
  return tscOutput
    .split('\n')
    .filter((line) => /error TS6(133|138|192|196|198|199|205)/.test(line))
    .filter((line) => !isMpLine(line.split('(')[0].trim()));
}

// 8.3.6（CI 提速，docs/TESTING.md 第 7 节）：增量编译，上一次的结果记在 .cache/tsc/（不进 Git；CI 用 actions/cache 带到下一次）。
// 编译器按文件内容的摘要认哪些改了，只重查改到的与受影响的，没改的照旧报上一次的诊断，结论与全量一样；
// 记录对不上（编译器版本、选项变了）时自己全量重来。没有记录（第一次、删了 .cache/）就是全量。
const TSC_ARGS = [
  '--max-old-space-size=8192',
  'node_modules/typescript/bin/tsc',
  '-p',
  'tsconfig.json',
  '--noEmit',
  '--noUnusedLocals',
  '--noUnusedParameters',
  '--incremental',
  '--tsBuildInfoFile',
  '.cache/tsc/check-code.tsbuildinfo',
];

/** 用 node 跑一条命令，把结果收成 { status, signal, code, output }：正常结束 status 是 0；出错时从异常里取退出码、信号、错误码与输出 */
export function runNode(args) {
  try {
    const output = execFileSync(process.execPath, args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
    return { status: 0, signal: null, code: null, output };
  } catch (e) {
    return { status: e.status ?? null, signal: e.signal ?? null, code: e.code ?? null, output: `${e.stdout ?? ''}${e.stderr ?? ''}` };
  }
}

/**
 * 编译器这一趟有没有跑完：跑完了返回 null，没跑完返回一句原因。
 * 跑完的两种样子：退出码 0；退出码不是 0 而且输出里有诊断（error TS…，下面照常分拣）。
 * 其余都算没跑完：被信号终止（哪怕已经吐出一部分诊断，剩下的没查）、输出超出缓冲被截断、退出码不是 0 却没有诊断、根本没起来。
 */
export function compilerIncomplete({ status, signal, code, output }) {
  const tail = (output ?? '').trim().split('\n').slice(-5).join('\n  ');
  const hint = tail ? `\n  ${tail}` : '';
  if (code === 'ENOBUFS') return `类型检查的输出太多、超出缓冲被截断，没有跑完${hint}`;
  if (signal) return `类型检查被信号 ${signal} 终止，没有跑完（多半是内存不够：编译器的堆上限设的是 8 GB）${hint}`;
  if (status === 0) return null;
  if (status === null || status === undefined) return `类型检查没跑起来${code ? `（${code}）` : ''}${hint}`;
  if (!/error TS\d+/.test(output ?? '')) return `类型检查以退出码 ${status} 结束，却没有任何诊断，没有跑完${hint}`;
  return null;
}

/** 编译器这一趟查出来的问题：没跑完只报这一条（输出不全，分拣出来的不可信），跑完了分成「类型本身的错」与「没用到的」 */
export function compilerProblems(result) {
  const incomplete = compilerIncomplete(result);
  if (incomplete) return [`${incomplete}\n  （本机先单独跑 npm run typecheck 看原因）`];
  const problems = [];
  const output = result.output ?? '';
  const unused = unusedFindings(output);
  const otherTscErrors = output.split('\n').filter((l) => /error TS/.test(l) && !/error TS6(133|138|192|196|198|199|205)/.test(l));
  if (otherTscErrors.length) problems.push(`类型检查本身有错（先跑 npm run typecheck）：\n  ${otherTscErrors.slice(0, 20).join('\n  ')}`);
  if (unused.length) problems.push(`没用到的导入、变量、参数 ${unused.length} 处（删掉；用不到的参数写成下划线开头）：\n  ${unused.join('\n  ')}`);
  return problems;
}

const QUERY_NAMES = new Set(['tx', 'db', 'sql', 'trx', 'conn', 'lockConn']);

/** 2. 一份源码里没等结果的查询：返回 [{ line, text }] */
export function floatingQueries(fileName, code) {
  const src = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const found = [];
  const visit = (node) => {
    if (ts.isExpressionStatement(node)) {
      let e = node.expression;
      const voided = ts.isVoidExpression(e);
      if (voided) e = e.expression;
      while (ts.isParenthesizedExpression(e)) e = e.expression;
      let what = null;
      if (ts.isTaggedTemplateExpression(e) && ts.isIdentifier(e.tag) && QUERY_NAMES.has(e.tag.text)) what = `${e.tag.text}\`…\``;
      else if (
        ts.isCallExpression(e) &&
        ts.isPropertyAccessExpression(e.expression) &&
        ts.isIdentifier(e.expression.expression) &&
        QUERY_NAMES.has(e.expression.expression.text) &&
        ['unsafe', 'savepoint'].includes(e.expression.name.text)
      )
        what = `${e.expression.expression.text}.${e.expression.name.text}(…)`;
      if (what) found.push({ line: src.getLineAndCharacterOfPosition(node.getStart()).line + 1, text: `${voided ? 'void ' : ''}${what}` });
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

/**
 * 6. 锁里按操作编号查到就返回、不核对内容（验收 commission-confirm-concurrent-replay-different-amount，2026-12-09）：
 * 事务里 tx`SELECT 一列 FROM … WHERE client_key = ${…}`，紧跟着「查到了就 return」。锁外的核对看不见同时到的那一笔，
 * 锁里这一次才是真核对；只取一列（编号）没法比内容，同一个编号换了内容（金额、对象、动作）也拿回原来那一行、返回成功。
 * 改成连内容（请求摘要或关键字段）一起取出来比，不一样的拒绝（409）。返回 [{ line, text }]
 */
export function keyHitsWithoutCompare(fileName, code) {
  const src = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const found = [];
  const keyLookup = (init) => {
    let e = init;
    while (e && (ts.isAwaitExpression(e) || ts.isParenthesizedExpression(e))) e = e.expression;
    if (!e || !ts.isTaggedTemplateExpression(e) || !ts.isIdentifier(e.tag) || e.tag.text !== 'tx') return null;
    const t = e.template;
    const head = ts.isNoSubstitutionTemplateLiteral(t) ? t.text : t.head.text;
    const m = head.match(/^\s*SELECT\s+([\w.]+)\s+FROM\s+(\w+)[\s\S]*\bclient_key\s*=\s*$/i);
    return m ? `${m[2]}（只取 ${m[1]}）` : null;
  };
  const returnsOnHit = (st, name) => {
    if (!st || !ts.isIfStatement(st) || st.elseStatement) return false;
    let c = st.expression;
    if (ts.isElementAccessExpression(c)) c = c.expression;
    if (!ts.isIdentifier(c) || c.text !== name) return false;
    const then = ts.isBlock(st.thenStatement) && st.thenStatement.statements.length === 1 ? st.thenStatement.statements[0] : st.thenStatement;
    return ts.isReturnStatement(then);
  };
  const visit = (node) => {
    const stmts = ts.isBlock(node) || ts.isSourceFile(node) ? node.statements : null;
    if (stmts) {
      stmts.forEach((st, i) => {
        if (!ts.isVariableStatement(st) || st.declarationList.declarations.length !== 1) return;
        const d = st.declarationList.declarations[0];
        const what = d.initializer && keyLookup(d.initializer);
        if (!what) return;
        let name = null;
        if (ts.isIdentifier(d.name)) name = d.name.text;
        else if (ts.isArrayBindingPattern(d.name) && d.name.elements.length === 1 && ts.isBindingElement(d.name.elements[0]) && ts.isIdentifier(d.name.elements[0].name))
          name = d.name.elements[0].name.text;
        if (name && returnsOnHit(stmts[i + 1], name)) found.push({ line: src.getLineAndCharacterOfPosition(st.getStart()).line + 1, text: what });
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(src);
  return found;
}

/** 3. 一份源码里写成 import { type A, type B } 的（整句都是类型；跨几行的也算） */
export function inlineTypeImports(code, fileName = 'x.ts') {
  const src = ts.createSourceFile(fileName, code, ts.ScriptTarget.Latest, true);
  const found = [];
  for (const st of src.statements) {
    if (!ts.isImportDeclaration(st) || !st.importClause || st.importClause.isTypeOnly || st.importClause.name) continue;
    const named = st.importClause.namedBindings;
    if (!named || !ts.isNamedImports(named) || named.elements.length === 0) continue;
    if (named.elements.every((el) => el.isTypeOnly)) found.push({ line: src.getLineAndCharacterOfPosition(st.getStart()).line + 1, text: st.getText().replace(/\s+/g, ' ') });
  }
  return found;
}

/** 4. 名词统一：一份源码里不该出现的写法，返回 [{ line, text }]；要加别的词在 TERMS 里加一行 */
// 旧写法用转义写（照原来的办法），对照表在 docs/CONVENTIONS.md 第 6 节。
// 2026-12-13（店主：供应链术语换成一看就懂的说法）：库存长期不动的写「久未出库」，「呆滞」与 2026-12-09 定的「待滞」都不再用；
// 「受管物料」写「库存物料」，「未建期初」写「未录初始库存」。只拦不会误伤的整词：单拦「受管」会撞上「接受管理」，
// 「期初」「临期」「现有」在财务、会员、券那边是正常用词，不拦，靠评审。
const TERMS = [
  { wrong: '\u4f30\u6e05', right: '\u6cbd\u6e05' },
  { wrong: '\u5446\u6ede', right: '久未出库' },
  { wrong: '\u5f85\u6ede', right: '久未出库' },
  { wrong: '\u53d7\u7ba1\u7269\u6599', right: '库存物料' },
  { wrong: '\u672a\u5efa\u671f\u521d', right: '未录初始库存' },
];
export function wrongTerms(code) {
  const found = [];
  code.split('\n').forEach((text, i) => {
    for (const t of TERMS) if (text.includes(t.wrong)) found.push({ line: i + 1, text: `「${t.wrong}」应写成「${t.right}」` });
  });
  return found;
}

/**
 * 9. 门店时间（docs/CONVENTIONS.md 第 7 节，店主 2026-12-15）：src 里按进程、设备的时区或时钟算门店日期、钟点的写法。返回 [{ line, text }]
 * 只看代码（整行注释、行尾注释不算）。小程序线的目录不查（main 里跳过）。
 */
const LOCAL_CLOCK = /\.(?:get|set)(?:Hours|Minutes|Seconds|Date|Day|Month|FullYear)\(|\.getTimezoneOffset\(/;
const UTC_TODAY = /new Date\((?:(?:Date\.now|serverNowMs)\(\)[^)]*)?\)\.toISOString\(\)\.slice\(0,\s*10\)/;
// 时刻的 UTC 钟点直接写给人看：发给技师的「预计几点」差了 8 小时（2026-12-31 试营业前排查）
const UTC_CLOCK = /\.toISOString\(\)\.slice\(11\b/;
const ZONE_LITERAL = /['"`]Asia\/Shanghai['"`]/;
const FIXED_OFFSET = /(?:new Date|Date\.parse)\([^;]*\+08:?00/;
const DATE_FORMATTER = /\bIntl\.DateTimeFormat\(|\.toLocale(?:Date|Time)?String\(/g;
const DATE_OPTION = /\b(?:timeZone|dateStyle|timeStyle|hour12|hourCycle|weekday|era|year|month|day|hour|minute|second)\b/;
// 日子和钟点拼成一串直接 new Date、没带 Z 也没带时差：按这台设备的时区（技师预约、团体预约，2026-12-31 试营业前排查）
const WALL_CLOCK_STRING = /new Date\(`\$\{[^}`]+\}T[^`]*(?<!Z)`\)/;
// 页面拿本机的钟核对授权过没过期：电脑的钟快几分钟，刚批下来的授权就当成过期（同上）
const DEVICE_CLOCK_EXPIRY = /expiresAt\b.*\bDate\.now\(\)|\bDate\.now\(\).*\bexpiresAt\b/;
const SQL_SESSION_DATE = /\bcurrent_date\b|\bCURRENT_DATE\b|\bnow\(\)\s*::\s*date\b|\blocaltimestamp\b|\bLOCALTIMESTAMP\b/;
export const STORE_TIME_HOME = 'src/shared/business-date.ts';
export function storeTimeProblems(rel, code) {
  const found = [];
  const server = rel.startsWith('src/server/') || rel.startsWith('src/shared/');
  const lines = code.split('\n').map((raw) => (/^\s*(?:\/\/|\*|\/\*)/.test(raw) ? '' : raw.replace(/(^|[^:'"`\\])\/\/.*$/, '$1')));
  lines.forEach((text, i) => {
    const add = (why) => found.push({ line: i + 1, text: why });
    if (LOCAL_CLOCK.test(text))
      add(
        `按${server ? '服务器进程' : '这台设备'}的时区取、改钟点日子（getHours / setHours / getDate / getTimezoneOffset…）：改用 ${server ? 'lib/dates 的 todayIn / dateIn / clockIn 或 @shared/business-date 的 zonedParts / zonedTime，时区用 config.timezone（深处用 storeTimeZone()）' : 'lib/storeTime 的 storeParts / storeTimeAt / storeToday'}`,
      );
    if (UTC_TODAY.test(text)) add(`拿 UTC 的日子当今天（北京时间 0–8 点是昨天）：${server ? 'lib/dates 的 todayIn(config.timezone)' : 'lib/storeTime 的 storeToday()'}`);
    if (UTC_CLOCK.test(text))
      add(
        `拿 UTC 的钟点写给人看（比北京时间早 8 小时）：${server ? '@shared/business-date 的 clockTextOf（要带日子用 zonedText），时区用 config.timezone（深处用 storeTimeZone()）' : 'lib/utils 的 formatTime'}`,
      );
    if (ZONE_LITERAL.test(text) && rel !== STORE_TIME_HOME)
      add(
        `写死了时区名：${server ? '服务端用 config.timezone（深处用 lib/dates 的 storeTimeZone()）' : '页面用 lib/utils 的 displayTimeZone()'}，缺省值是 @shared/business-date 的 DEFAULT_STORE_TIMEZONE`,
      );
    if (FIXED_OFFSET.test(text)) add(`写死 +08:00 拼时刻：门店时区的「某天几点」用 zonedTime（页面 lib/storeTime 的 parseStoreWall / storeTimeAt）`);
    if (WALL_CLOCK_STRING.test(text) && !FIXED_OFFSET.test(text))
      add(`日子和钟点拼成一串直接 new Date，按${server ? '服务器进程' : '这台设备'}的时区算：${server ? '用 @shared/business-date 的 zonedTime' : '用 lib/storeTime 的 parseStoreWall / storeTimeAt'}`);
    if (rel.startsWith('src/client/') && DEVICE_CLOCK_EXPIRY.test(text)) add('拿本机的钟比过期时间（电脑的钟不准就误判）：用 lib/serverClock 的 serverNowMs()');
    if (rel.startsWith('src/server/') && SQL_SESSION_DATE.test(text))
      add('SQL 里的 current_date / now()::date 按数据库会话的时区（正式库是门店时区、CI 是 UTC）：传门店的日子进去，${todayIn(config.timezone)}::date，或写 AT TIME ZONE ${config.timezone}');
  });
  if (rel === STORE_TIME_HOME) return found;
  const bare = lines.join('\n');
  for (const m of bare.matchAll(DATE_FORMATTER)) {
    // toLocaleString 也写数字（千分位）：选项里有日期钟点的，或直接对 Date(…) 调用的才算（选项常常跨几行，从「(」数到配对的「)」）
    let depth = 0;
    let end = m.index + m[0].length - 1;
    for (; end < bare.length; end += 1) {
      if (bare[end] === '(') depth += 1;
      else if (bare[end] === ')' && (depth -= 1) === 0) break;
    }
    const onDate = /\bDate\([^()]*\)$/.test(bare.slice(Math.max(0, m.index - 200), m.index));
    if (m[0] === '.toLocaleString(' && !onDate && !DATE_OPTION.test(bare.slice(m.index, end))) continue;
    found.push({
      line: bare.slice(0, m.index).split('\n').length,
      text: `日期、钟点自己格式化：改用 @shared/business-date 的 zonedText / stampTextOf / clockTextOf / calendarDateOf${server ? '' : '，或 lib/utils 的 formatTime / formatDateTime / formatDate / formatClock / formatFullDateTime'}；没有要的样式就在 business-date 的 STYLES 里加一条`,
    });
  }
  return found.sort((a, b) => a.line - b.line);
}

/** .tap 没带定位：页面代码里一串样式（引号里、按空白分开、至少一个带「-」的样式名）含 tap 却没有 relative / absolute / sticky / fixed */
export function tapWithoutPosition(code) {
  const found = [];
  const str = /(['"`])((?:(?!\1)[^\\\n]|\\.)*)\1/g;
  code.split('\n').forEach((line, i) => {
    for (const m of line.matchAll(str)) {
      const toks = m[2].split(/\s+/);
      if (!toks.includes('tap') || !toks.some((t) => t.includes('-'))) continue;
      if (!toks.some((t) => /^(relative|absolute|sticky|fixed)$/.test(t))) found.push({ line: i + 1, text: m[2].slice(0, 80) });
    }
  });
  return found;
}

/**
 * 会滚动的内容区没做定位参照：页面代码里每个 <main 和 data-testid="app-content" 的开标签（到同一层的 > 为止），所有引号里的样式合起来看
 * （去掉 lg: 这类前缀），有 overflow-auto / overflow-y-auto / overflow-scroll / overflow-y-scroll 却没有 relative / absolute / sticky / fixed / @container。
 * 没有的话，里面没有定位参照的绝对定位元素（读屏用的 sr-only 标题、隐藏输入框）以整页为准，被画到内容区外面、把整页撑高：
 * 内容区滚到底以后整页跟着滚，外壳被推上去、屏幕下面只剩底色（2026-12-20 后台「房间」；VERIFICATION 第 6 节）。返回 [{ line, text }]
 */
export function scrollAreaWithoutPosition(code) {
  const found = [];
  for (const m of code.matchAll(/<(main|div)(?=[\s>])/g)) {
    let depth = 0;
    let end = m.index + m[0].length;
    const strings = [];
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === '"' || c === "'" || c === '`') {
        const close = code.indexOf(c, end + 1);
        if (close < 0) break;
        strings.push(code.slice(end + 1, close));
        end = close;
      } else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    if (m[1] === 'div' && !strings.includes('app-content')) continue;
    // 会滚：任何屏宽下会滚都算（lg:overflow-y-auto 也算）；定位：要每个屏宽都有，只认不带前缀的（lg:relative 窄屏上没有）
    const toks = strings.flatMap((t) => t.split(/\s+/));
    if (!toks.some((t) => /^overflow(-y)?-(auto|scroll)$/.test(t.slice(t.lastIndexOf(':') + 1)))) continue;
    if (toks.some((t) => /^(relative|absolute|sticky|fixed|@container(\/[\w-]+)?)$/.test(t))) continue;
    const line = code.slice(0, m.index).split('\n').length;
    found.push({ line, text: (strings.find((t) => /overflow(-y)?-(auto|scroll)/.test(t)) ?? '').slice(0, 80) });
  }
  return found;
}

/**
 * 用例里直接调退出接口：浏览器用例（e2e、e2e-canteen）里出现 '/api/auth/logout' 的行，e2e/session.ts 自己除外。
 * 页面还开着就用接口退出，页面晚到的请求吃到 401、跳到 /login 并记下「登录后回到原页」，接着 goto('/login') 等于刷新、那份记录还在，
 * 下一个账号登录后被送回上一个账号的页面（main 4d3ecc1 的 approvals、#894 的 warehouses；VERIFICATION 第 6 节 2026-12-20）。
 * 换账号用 e2e/session.ts 的 logoutByApi（先离开页面再退出）。返回 [{ line, text }]
 */
export function apiLogoutInSpec(code) {
  const found = [];
  code.split('\n').forEach((text, i) => {
    if (/['"`]\/api\/auth\/logout['"`]/.test(text)) found.push({ line: i + 1, text: text.trim().slice(0, 80) });
  });
  return found;
}

/**
 * 浅色字、浅色描边的按钮没写底色：页面代码里每个 <button 的开标签（到同一层的 > 为止）里，所有引号里的样式合起来看，
 * 有 text-paper / border-paper / text-white / border-white（可带 /透明度）却没有一个 bg- 开头的（带 hover: 之类前缀的不算）。返回 [{ line, text }]
 */
export function lightButtonWithoutFill(code) {
  const found = [];
  const light = /^(text|border)-(paper|white)(\/\d+)?$/;
  for (const m of code.matchAll(/<button(?=[\s>])/g)) {
    // 找开标签的结尾：花括号外的 >；引号里的不算
    let depth = 0;
    let end = m.index + m[0].length;
    const strings = [];
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === '"' || c === "'" || c === '`') {
        const close = code.indexOf(c, end + 1);
        if (close < 0) break;
        strings.push(code.slice(end + 1, close));
        end = close;
      } else if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    const toks = strings.flatMap((t) => t.split(/\s+/));
    if (toks.some((t) => light.test(t)) && !toks.some((t) => t.startsWith('bg-'))) {
      const line = code.slice(0, m.index).split('\n').length;
      found.push({ line, text: (strings.find((t) => t.split(/\s+/).some((x) => light.test(x))) ?? '').slice(0, 80) });
    }
  }
  return found;
}

/**
 * 自带边框的原生下拉：页面代码里每个 <select 的开标签（到花括号外的 > 为止）里 className 有 border 这个样式、却没有 appearance-none。返回 [{ line, text }]
 * （没写样式、由页面自己的样式表画的不算；要自己画的写 appearance-none 并自己放箭头）
 */
export function nativeSelectWithBorder(code) {
  const found = [];
  for (const m of code.matchAll(/<select(?=[\s>])/g)) {
    let depth = 0;
    let end = m.index + m[0].length;
    for (; end < code.length; end++) {
      const c = code[end];
      if (c === '{') depth++;
      else if (c === '}') depth--;
      else if (c === '>' && depth === 0) break;
    }
    const tag = code.slice(m.index, end);
    const cls = (/className=(?:"([^"]*)"|'([^']*)'|\{([^}]*)\})/.exec(tag) ?? []).slice(1).join(' ');
    const toks = cls.split(/[\s'"`]+/);
    if (toks.includes('border') && !toks.includes('appearance-none')) found.push({ line: code.slice(0, m.index).split('\n').length, text: cls.trim().slice(0, 80) });
  }
  return found;
}

/** 上一行（或同一行）写了放过的原因：「// 直接放：…」「// 退回第一条：…」 */
const excused = (lines, i, word) => [lines[i], lines[i - 1] ?? ''].some((l) => new RegExp(`//.*${word}：\\S`).test(l));

/**
 * 16. 工位页写完直接 setQueryData、又不接着重取：在路上的那次旧刷新后到，会把屏上盖回动作之前（2027-01-01 内测复盘）。
 * 往下 4 行里有 refetch( / invalidateQueries( / refresh( 的放过。返回 [{ line, text }]
 */
export function boardPutWithoutCancel(code) {
  const lines = code.split('\n');
  const found = [];
  lines.forEach((text, i) => {
    if (/^\s*(\/\/|\*)/.test(text) || !/\bsetQueryData\s*(<[^(]*>)?\(/.test(text) || excused(lines, i, '直接放')) return;
    if (/\b(refetch|invalidateQueries|refresh)\(/.test(lines.slice(i, i + 5).join('\n'))) return;
    found.push({ line: i + 1, text: text.trim().slice(0, 100) });
  });
  return found;
}

/**
 * 17. 工位页里选中的没了就退回第一条、或者按第几行记选中（2027-01-01 内测复盘）：
 * find((x) => x.id === selId) ?? list[0]、list[Math.min(cur, list.length - 1)]。返回 [{ line, text }]
 */
export function selectionFallsToFirst(code) {
  const lines = code.split('\n');
  const found = [];
  lines.forEach((text, i) => {
    if (/^\s*(\/\/|\*)/.test(text) || excused(lines, i, '退回第一条')) return;
    const first = /\.find\(\((\w+)\) => \1\.\w+ === (sel|cur)\w*\)\s*\?\?\s*[\w.]+\[0\]/.test(text);
    const byRow = /([\w.]+)\[Math\.min\(\w*[cC]ur\w*, \1\.length - 1\)\]/.test(text);
    if (first || byRow) found.push({ line: i + 1, text: text.trim().slice(0, 100) });
  });
  return found;
}

/**
 * 用例里建技师用了已经没有的等级（main 红过一次：#331 把等级收成专业 / 资深两档，同时合进来的 #333 用例还写着旧的 standard，2026-12-08）：
 * 用例、浏览器用例里调 /api/admin/technicians 的那几行带的 grade 要在 src/shared/technicians.ts 的 TECH_GRADES 里（故意用旧的那一行写「旧等级」）。返回 [{ line, text }]
 */
export function staleTechGrades(code, grades) {
  const found = [];
  code.split('\n').forEach((text, i) => {
    // 故意用旧等级的（核对被拒、留着不动）在那一行写「旧等级」
    if (!text.includes('/api/admin/technicians') || text.includes('旧等级')) return;
    for (const m of text.matchAll(/grade:\s*['"`]([a-z_]+)['"`]/g)) if (!grades.includes(m[1])) found.push({ line: i + 1, text: `技师等级「${m[1]}」已经没有了（现在是 ${grades.join(' / ')}）` });
  });
  return found;
}
/** 从 src/shared/technicians.ts 读出现在的技师等级 */
function techGrades() {
  const m = readFileSync(join(ROOT, 'src/shared/technicians.ts'), 'utf8').match(/TECH_GRADES\s*=\s*\[([^\]]*)\]/);
  return m ? [...m[1].matchAll(/'([a-z_]+)'/g)].map((x) => x[1]) : [];
}

/**
 * 12. shell 脚本里 $变量名 后面直接跟非 ASCII 字符（「$KEYSTORE。」「$VERSION_NAME（」）：macOS 自带的 bash 3.2 把多字节字符的字节
 * 当成变量名的一部分，set -u 下报 unbound variable、脚本中途退出（2026-12-20 本机打门店安卓包；VERIFICATION 第 6 节）。写成 ${变量名}。
 * 注释行、前面带反斜杠的 \$ 不算。返回 [{ line, text }]
 */
export function bareShellVarBeforeNonAscii(code) {
  const found = [];
  code.split('\n').forEach((text, i) => {
    if (/^\s*#/.test(text)) return;
    for (const m of text.matchAll(/(?<!\\)\$([A-Za-z_][A-Za-z0-9_]*)(?=[^\x00-\x7F])/g)) found.push({ line: i + 1, text: `$${m[1]}${text.slice(m.index + m[0].length).charAt(0)} 写成 \${${m[1]}}` });
  });
  return found;
}

/** 仓库里跟踪的 .sh（品牌资料不参与构建与测试，不查） */
function shellFiles() {
  return execFileSync('git', ['ls-files', '-z', '--', '*.sh'], { cwd: ROOT, encoding: 'utf8' })
    .split('\0')
    .filter((rel) => rel && !rel.startsWith('brand/'));
}

function sourceFiles(dir, out = []) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) sourceFiles(path, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

function main() {
  const problems = compilerProblems(runNode(TSC_ARGS));

  const floating = [];
  const typeImports = [];
  const terms = [];
  const taps = [];
  const scrollAreas = [];
  const logouts = [];
  const unfilled = [];
  const selects = [];
  const grades = techGrades();
  const staleGrades = [];
  const keyHits = [];
  const storeTime = [];
  const directPuts = [];
  const firstRows = [];
  for (const dir of ['src', 'tests', 'e2e', 'e2e-canteen', 'scripts']) {
    let files = [];
    try {
      files = sourceFiles(join(ROOT, dir));
    } catch {
      continue;
    }
    for (const file of files) {
      const rel = relative(ROOT, file).split('\\').join('/');
      if (isMpLine(rel)) continue;
      const code = readFileSync(file, 'utf8');
      if (rel.startsWith('src/server/')) for (const f of floatingQueries(rel, code)) floating.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('src/server/')) for (const f of keyHitsWithoutCompare(rel, code)) keyHits.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('src/')) for (const f of storeTimeProblems(rel, code)) storeTime.push(`${rel}:${f.line}  ${f.text}`);
      for (const f of inlineTypeImports(code, rel)) typeImports.push(`${rel}:${f.line}  ${f.text}`);
      for (const f of wrongTerms(code)) terms.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('src/client/features/frontline/')) {
        for (const f of boardPutWithoutCancel(code)) directPuts.push(`${rel}:${f.line}  ${f.text}`);
        for (const f of selectionFallsToFirst(code)) firstRows.push(`${rel}:${f.line}  ${f.text}`);
      }
      if (rel.startsWith('src/client/') && rel.endsWith('.tsx')) for (const f of tapWithoutPosition(code)) taps.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('src/client/') && rel.endsWith('.tsx')) for (const f of scrollAreaWithoutPosition(code)) scrollAreas.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('e2e') && rel !== 'e2e/session.ts') for (const f of apiLogoutInSpec(code)) logouts.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('src/client/') && rel.endsWith('.tsx')) for (const f of lightButtonWithoutFill(code)) unfilled.push(`${rel}:${f.line}  ${f.text}`);
      if (rel.startsWith('src/client/') && rel.endsWith('.tsx') && rel !== 'src/client/components/ui.tsx') for (const f of nativeSelectWithBorder(code)) selects.push(`${rel}:${f.line}  ${f.text}`);
      if (grades.length && (rel.startsWith('tests/') || rel.startsWith('e2e'))) for (const f of staleTechGrades(code, grades)) staleGrades.push(`${rel}:${f.line}  ${f.text}`);
    }
  }
  if (floating.length) problems.push(`事务里没等结果的查询 ${floating.length} 处（前面加 await，或 return / 交给 Promise.all）：\n  ${floating.join('\n  ')}`);
  if (keyHits.length)
    problems.push(`锁里按操作编号查到就返回、不核对内容 ${keyHits.length} 处（连请求摘要或关键字段一起取出来比，不一样的 409；docs/VERIFICATION.md 第 6 节 2026-12-09）：\n  ${keyHits.join('\n  ')}`);
  if (typeImports.length) problems.push(`只用到类型的导入 ${typeImports.length} 处（改成 import type { … }）：\n  ${typeImports.join('\n  ')}`);
  if (taps.length) problems.push(`点按热区 .tap 没带定位 ${taps.length} 处（同一串样式里加 relative，见 styles.css 的 .tap）：\n  ${taps.join('\n  ')}`);
  if (scrollAreas.length)
    problems.push(
      `会滚动的内容区（<main>、app-content）没做定位参照 ${scrollAreas.length} 处（同一串样式里加 relative；不然里面的 sr-only 以整页为准、把整页撑高，滚到底外壳被推走，docs/VERIFICATION.md 第 6 节 2026-12-20）：\n  ${scrollAreas.join('\n  ')}`,
    );
  if (logouts.length)
    problems.push(
      `浏览器用例里直接调退出接口 ${logouts.length} 处（换账号用 e2e/session.ts 的 logoutByApi，先离开页面再退出；不然下一个账号登录后会被送回上一个账号的页面，docs/VERIFICATION.md 第 6 节 2026-12-20）：\n  ${logouts.join('\n  ')}`,
    );
  if (unfilled.length)
    problems.push(
      `浅色字、浅色描边的按钮没写底色 ${unfilled.length} 处（同一个开标签里加 bg-…，透明的写 bg-transparent；QQ 浏览器上没写底色的按钮是白底，docs/VERIFICATION.md 第 6 节 2026-12-09）：\n  ${unfilled.join('\n  ')}`,
    );
  if (selects.length)
    problems.push(`自带边框的原生下拉 ${selects.length} 处（改用 components/ui 的 Select；Mac 的 Chrome 上箭头错位，docs/VERIFICATION.md 第 6 节 2026-12-11）：\n  ${selects.join('\n  ')}`);
  if (staleGrades.length) problems.push(`用例里建技师用了已经没有的等级 ${staleGrades.length} 处（docs/VERIFICATION.md 第 6 节 2026-12-08）：\n  ${staleGrades.join('\n  ')}`);
  if (storeTime.length)
    problems.push(
      `门店的日期、钟点没按门店时区算 ${storeTime.length} 处（docs/CONVENTIONS.md 第 7 节；饭堂终端按本机时钟报扫码时间、饭卡码一个都刷不上，docs/VERIFICATION.md 第 6 节 2026-12-15）：\n  ${storeTime.join('\n  ')}`,
    );
  if (directPuts.length)
    problems.push(
      `工位页写完直接放进看板 ${directPuts.length} 处（用 lib/putFresh：先取消在路上的旧刷新；确实要直接放的上一行写「// 直接放：原因」，docs/VERIFICATION.md 第 6 节 2027-01-01）：\n  ${directPuts.join('\n  ')}`,
    );
  if (firstRows.length)
    problems.push(
      `工位页选中的没了就悄悄换成第一条、或按第几行记 ${firstRows.length} 处（用 deskRowPick 的 useRowPick；清单不会自己变的上一行写「// 退回第一条：原因」，docs/VERIFICATION.md 第 6 节 2027-01-01）：\n  ${firstRows.join('\n  ')}`,
    );
  const shellVars = [];
  for (const rel of shellFiles()) {
    if (isMpLine(rel)) continue;
    for (const f of bareShellVarBeforeNonAscii(readFileSync(join(ROOT, rel), 'utf8'))) shellVars.push(`${rel}:${f.line}  ${f.text}`);
  }
  if (shellVars.length)
    problems.push(
      `shell 脚本里 $变量名 紧挨着中文等非 ASCII 字符 ${shellVars.length} 处（写成 \${变量名}；macOS 的 bash 3.2 把多字节字符当成变量名的一部分，set -u 下报 unbound variable，docs/VERIFICATION.md 第 6 节 2026-12-20）：\n  ${shellVars.join('\n  ')}`,
    );
  if (terms.length) problems.push(`名词没统一 ${terms.length} 处（docs/CONVENTIONS.md「名词」）：\n  ${terms.join('\n  ')}`);

  const consumers = dataConsumerProblems();
  if (consumers.length)
    problems.push(
      `价格、名称、上下架的读写方、页面缓存对不上登记 ${consumers.length} 处（docs/DATA_CONSUMERS.md）：先逐个核对列出来的读取方、缓存、同步，再改 scripts/data-consumers.config.mjs：\n  ${consumers.map((c) => `${c.rel}:${c.line}  ${c.text}`).join('\n  ')}`,
    );

  if (problems.length) {
    console.error(`✗ 代码整洁检查没过：\n\n${problems.join('\n\n')}`);
    process.exit(1);
  }
  console.log(
    '✓ 代码整洁检查通过：没有没用到的导入与变量、没有不等结果的查询、类型导入写法统一、名词统一、点按热区带定位、会滚动的内容区带定位、用例换账号先离开页面、浅色字的按钮写明底色、没有自带边框的原生下拉、用例里的技师等级都还在、锁里按操作编号查到的都核对了内容、门店的日期钟点都按门店时区、shell 脚本的变量名不紧挨中文、价格名称上下架的读写方与缓存对得上登记（小程序线的目录不查）',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main();
