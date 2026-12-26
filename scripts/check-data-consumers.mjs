// 价格、名称、上下架这类数据的「谁在写、谁在读、写完刷哪里」对得上（店主 2026-12-26；docs/DATA_CONSUMERS.md）。
// 由 scripts/check-code.mjs 当第 13–15 条跑；也能单独跑：node scripts/check-data-consumers.mjs。
//   13. 页面缓存：价格类的查询键只经 invalidateDomain 失效（登记的例外除外）；读价格类接口的查询，键必须在某个领域里；
//       写价格类接口的页面，自己或登记的上层文件要失效对应的领域。
//   14. 跨模块读清单：登记的表多了一个读的、写的，或哪个文件写价格、名称、上下架字段的方式变了，都要回登记表改一行，
//       报错里列出全部消费方、要失效的领域、写完要叫的同步，逐个核对。
//   15. 退役读取：迁走的数据不许再读。用 SQL 条件藏起来的值都要登记去处；还留着的旧读取函数只许名单里的文件用，名单只减不增。
// 登记表在 scripts/data-consumers.config.mjs；想看一张表现在谁在用：node scripts/check-data-consumers.mjs --show service_items
// 只看代码不看 diff，和 check:code 别的规则一样每次查整棵树。小程序线的文件不查（它们的读取在登记表里写明）。

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, posix, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { classify } from './check-line-scope.mjs';
import * as CONFIG from './data-consumers.config.mjs';

const ROOT = resolve(fileURLToPath(import.meta.url), '../..');
const isMpLine = (path) => classify({ status: 'M', path }).kind === 'free';
const parse = (rel, code) => ts.createSourceFile(rel, code, ts.ScriptTarget.Latest, true, rel.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
const lineOf = (src, node) => src.getLineAndCharacterOfPosition(node.getStart(src)).line + 1;
const under = (key, prefix) => prefix.every((part, i) => key[i] === part);
const show = (key) => `['${key.join("', '")}']`;
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

/** 去掉 as const、satisfies、括号 */
function bare(node) {
  let n = node;
  while (n && (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n) || ts.isNonNullExpression(n))) n = n.expression;
  return n;
}

/** 往外走，跳过 as const、satisfies、括号 */
function bareUp(node) {
  let n = node.parent;
  while (n && (ts.isAsExpression(n) || ts.isParenthesizedExpression(n) || ts.isSatisfiesExpression(n))) n = n.parent;
  return n;
}

/** 字符串或模板的文字；模板里插的表达式写成 §表达式§，好认得出插的是哪个公共条件 */
function textOf(node, src) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (!ts.isTemplateExpression(node)) return null;
  return node.head.text + node.templateSpans.map((s) => `§${s.expression.getText(src).replace(/§/g, '')}§${s.literal.text}`).join('');
}

/** 一个文件里所有字符串与模板；模板里面套的模板另算一条，不重复算外层 */
export function texts(rel, code) {
  const src = parse(rel, code);
  const out = [];
  const visit = (n) => {
    const text = textOf(n, src);
    if (text !== null) out.push({ line: lineOf(src, n), text, node: n });
    ts.forEachChild(n, visit);
  };
  visit(src);
  return { src, list: out };
}

// ---------- 13. 页面缓存 ----------

/** 读出 QUERY_DOMAINS：{ 领域: 前缀[] }。只认字面量数组、常量与展开（queryDomains.ts 就只这么写） */
export function domainsOf(code) {
  const src = parse('queryDomains.ts', code);
  const consts = new Map();
  for (const s of src.statements) if (ts.isVariableStatement(s)) for (const d of s.declarationList.declarations) if (ts.isIdentifier(d.name) && d.initializer) consts.set(d.name.text, d.initializer);
  const list = (node) => {
    const n = bare(node);
    if (ts.isIdentifier(n) && consts.has(n.text)) return list(consts.get(n.text));
    if (!ts.isArrayLiteralExpression(n)) throw new Error(`queryDomains.ts 里有认不出的写法：${n.getText(src).slice(0, 60)}`);
    return n.elements.flatMap((e) => (ts.isSpreadElement(e) ? list(e.expression) : ts.isStringLiteralLike(bare(e)) ? [bare(e).text] : [list(e)]));
  };
  const table = bare(consts.get('QUERY_DOMAINS'));
  return Object.fromEntries(table.properties.map((p) => [p.name.getText(src), list(p.initializer)]));
}

const INVALIDATE = /^(?:invalidateQueries|refetchQueries|resetQueries|removeQueries)$/;
const READ_CALL = /^(?:get|open|downloadUrl)$/;
/** 出错、超时才走的那条路：在这里刷了不算存好以后刷过 */
const FAILURE = /^on(?:Error|Uncertain|MaybeApplied|Found)$/;
const onFailure = (n) => {
  if (ts.isCatchClause(n)) return true;
  if (ts.isJsxAttribute(n) || ts.isPropertyAssignment(n)) return FAILURE.test(n.name.getText());
  if (!ts.isArrowFunction(n) || !ts.isCallExpression(n.parent)) return false;
  // save().catch((e) => …)；公共的保存钩子 useTaggedSaving((e) => …)，出错怎么办当参数传进去
  const to = n.parent.expression.getText();
  return to.endsWith('.catch') || (/^use[A-Z]\w*$/.test(to) && /^(?:e|err|error)$/.test(n.parameters[0]?.name.getText() ?? ''));
};

/**
 * 一处保存做完，刷了哪些领域：只看这一处的处理函数（和它用到的本地函数、谁调它），同一个文件里别处保存刷过不算。
 * 弹窗把「存好了」交给外面的（onSaved()）、或本来就是给别处调的函数，返回 up: true 和自己的名字 outs，由用它的地方接着看：
 * after(node) 看一处保存，after.opened(name) 看这个文件里用到 name 的每一处——打开组件的只看传给它的那几个属性。
 */
function flushScope(src, imports, flushers) {
  const isFn = (n) => ts.isFunctionDeclaration(n) || ts.isFunctionExpression(n) || ts.isArrowFunction(n);
  const names = (b) => (ts.isIdentifier(b) ? [b.text] : b.elements.flatMap((e) => (ts.isBindingElement(e) ? names(e.name) : [])));
  /** 名字在这里指谁：本地声明、参数、或不认得（导入的、全局的） */
  const declOf = (id) => {
    for (let n = id.parent; n; n = n.parent) {
      if (isFn(n) && n.parameters.some((x) => names(x.name).includes(id.text))) return { param: true, fn: n };
      if (!ts.isBlock(n) && !ts.isSourceFile(n)) continue;
      for (const st of n.statements) {
        if (ts.isFunctionDeclaration(st) && st.name?.text === id.text) return { node: st };
        if (ts.isVariableStatement(st)) for (const d of st.declarationList.declarations) if (names(d.name).includes(id.text)) return { node: d };
      }
    }
    return null;
  };
  const isUse = (n) =>
    ts.isIdentifier(n) && !(ts.isPropertyAccessExpression(n.parent) && n.parent.name === n) && !((ts.isPropertyAssignment(n.parent) || ts.isJsxAttribute(n.parent)) && n.parent.name === n);
  /** node 里（连它用到的本地函数）刷了哪些领域；用到了外面传进来的函数记 up */
  const flushed = (node, component, seen = new Set()) => {
    const out = { domains: new Set(), up: false };
    if (seen.has(node)) return out;
    seen.add(node);
    const visit = (n) => {
      if (onFailure(n)) return;
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const name = n.expression.text;
        if (name === 'invalidateDomain' && n.arguments[1]) for (const m of n.arguments[1].getText(src).matchAll(/'(\w+)'/g)) out.domains.add(m[1]);
        for (const d of flushers.get(imports.get(name) ?? '') ?? []) out.domains.add(d);
      }
      if (isUse(n)) {
        const d = declOf(n);
        // 外面传进来的函数：onSaved()、props.onDone()、apply(next)，或原样往下传 onSaved={onSaved}
        if (d?.param)
          out.up ||=
            d.fn === component &&
            (/^on[A-Z]/.test(n.text) ||
              (ts.isPropertyAccessExpression(n.parent) && /^on[A-Z]/.test(n.parent.name.text)) ||
              (ts.isCallExpression(n.parent) && n.parent.expression === n) ||
              ts.isJsxExpression(n.parent) ||
              ts.isJsxSpreadAttribute(n.parent));
        else if (d && d.node !== component) {
          const x = flushed(d.node, component, seen);
          for (const v of x.domains) out.domains.add(v);
          out.up ||= x.up;
        }
      }
      ts.forEachChild(n, visit);
    };
    visit(node);
    return out;
  };
  const topOf = (node) => {
    let n = node;
    while (n.parent && !ts.isSourceFile(n.parent)) n = n.parent;
    return n;
  };
  const fnOf = (top) => {
    if (isFn(top)) return top;
    let found = null;
    const visit = (n) => (found ??= isFn(n) ? n : null) || ts.forEachChild(n, visit);
    visit(top);
    return found;
  };
  /** 这一处保存归哪一段：组件里的一句（const save = …、const m = useMutation(…)）；写在画面里的，归那一个属性 */
  const segment = (node, body) => {
    for (let n = node; n && n !== body; n = n.parent) {
      if (ts.isJsxAttribute(n)) return n;
      if (n.parent === body) return ts.isVariableStatement(n) ? (n.declarationList.declarations.find((d) => d.pos <= node.pos && node.end <= d.end) ?? n) : n;
    }
    return node;
  };
  const usesOf = (name, inside, not) => {
    const list = [];
    const visit = (n) => {
      if (n === not) return;
      if (isUse(n) && n.text === name && !(ts.isVariableDeclaration(n.parent) && n.parent.name === n)) list.push(n);
      ts.forEachChild(n, visit);
    };
    visit(inside);
    return list;
  };
  const add = (a, b) => {
    for (const v of b.domains) a.domains.add(v);
    a.up ||= b.up;
  };
  const nameOf = (t) => (isFn(t) ? t.name?.text : ts.isVariableStatement(t) ? t.declarationList.declarations[0].name.getText(src) : null);
  /** 给别处调的函数：名字交出去。对象里的一个方法（xxApi.save）连方法名一起 */
  const handOut = (domains, node) => {
    const top = topOf(node);
    let name = nameOf(top);
    for (let n = node; name && n !== top; n = n.parent)
      if (ts.isPropertyAssignment(n) && ts.isObjectLiteralExpression(n.parent) && ts.isVariableDeclaration(bareUp(n.parent))) name = `${name}.${n.name.getText(src)}`;
    return { domains, up: true, outs: name ? [name] : [] };
  };
  const after = (node) => {
    const top = topOf(node);
    const fn = fnOf(top);
    const body = fn?.body;
    if (!body || !ts.isBlock(body) || node.pos < body.pos) return handOut(flushed(top, null).domains, node);
    const out = { domains: new Set(), up: false };
    // 顺着「谁用了它」往外找：save 自己没刷，调 save 的那个按钮刷了也算
    const seen = new Set();
    const queue = [segment(node, body)];
    while (queue.length) {
      const seg = queue.shift();
      if (seen.has(seg)) continue;
      seen.add(seg);
      add(out, flushed(seg, fn));
      const own = ts.isVariableDeclaration(seg) ? names(seg.name) : ts.isFunctionDeclaration(seg) && seg.name ? [seg.name.text] : [];
      for (const name of own) for (const u of usesOf(name, body, seg)) if (!ts.isReturnStatement(segment(u, body))) queue.push(segment(u, body));
    }
    if (!/^[A-Z]/.test(nameOf(top) ?? '')) return handOut(out.domains, node);
    return { ...out, outs: out.up ? [nameOf(top)] : [] };
  };
  after.uses = (name, not) => usesOf(name, src, not);
  after.opened = (name) => {
    const [head, member] = name.split('.');
    const own = src.statements.find((st) => nameOf(st) === head);
    const out = [];
    for (const u of usesOf(head, src, own)) {
      const line = lineOf(src, u);
      const top = topOf(u);
      if (ts.isImportDeclaration(top) || ts.isExportDeclaration(top) || ts.isTypeQueryNode(u.parent) || ts.isJsxClosingElement(u.parent)) continue;
      if (ts.isJsxOpeningLikeElement(u.parent)) {
        const x = flushed(u.parent.attributes, fnOf(top));
        out.push({ line, ...x, outs: x.up && nameOf(top) ? [nameOf(top)] : [] });
      } else if (member) {
        if (ts.isPropertyAccessExpression(u.parent) && u.parent.name.text === member) out.push({ line, ...after(u) });
      } else if (/^[a-z]/.test(head)) out.push({ line, ...after(u) });
      // 组件当值传（路由表、memo(X)）：看不出传了什么属性，退回看整个文件刷过没有
      else out.push({ line, whole: true, domains: new Set(), up: false, outs: [] });
    }
    return out;
  };
  return after;
}

/** 导入的名字：{ 这里叫什么: 那边叫什么 } */
function importsOf(src) {
  const out = new Map();
  for (const s of src.statements)
    if (ts.isImportDeclaration(s) && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings))
      for (const e of s.importClause.namedBindings.elements) out.set(e.name.text, (e.propertyName ?? e.name).text);
  return out;
}

/**
 * 页面文件里的查询键、失效、接口地址。files：[{ rel, code }]。
 * 键写成常量（qk.catalog()、KEY、[...KEY, id]）的顺着常量与导入找回来；说不准的那一段记 null。
 */
export function clientFacts(files) {
  const parsed = [];
  const exported = new Map();
  // 谁引用谁（只按类型引用的不算）：弹窗自己不失效的，顺着找打开它的文件
  const importers = new Map();
  const known = new Set(files.map((f) => f.rel));
  for (const { rel, code } of files)
    for (const m of code.matchAll(/(?:^|\n)import (?!type\b)[^;]*?from '(\.[^']+)'|import\('(\.[^']+)'\)/g)) {
      const base = posix.join(posix.dirname(rel), m[1] ?? m[2]);
      const target = [`${base}.tsx`, `${base}.ts`, `${base}/index.ts`, `${base}/index.tsx`].find((x) => known.has(x));
      if (target) importers.set(target, new Set([...(importers.get(target) ?? []), rel]));
    }
  for (const { rel, code } of files) {
    if (!/queryKey|\/api\/|invalidateDomain|[kK]eys?\b|KEY\b|\bas const\b/.test(code)) continue;
    const src = parse(rel, code);
    const local = new Map();
    const imports = importsOf(src);
    const collect = (n) => {
      if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer) {
        const init = bare(n.initializer);
        if (ts.isObjectLiteralExpression(init)) {
          for (const p of init.properties) if (ts.isPropertyAssignment(p)) local.set(`${n.name.text}.${p.name.getText(src)}`, p.initializer);
        } else local.set(n.name.text, init);
      }
      ts.forEachChild(n, collect);
    };
    collect(src);
    for (const s of src.statements) {
      if (ts.isVariableStatement(s) && s.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword))
        for (const d of s.declarationList.declarations)
          if (ts.isIdentifier(d.name)) for (const [k, v] of local) if (k === d.name.text || k.startsWith(`${d.name.text}.`)) exported.set(k, { v, local, imports, src });
    }
    parsed.push({ rel, src, local, imports });
  }

  const lookup = (scope, name, depth) => {
    if (depth > 6) return null;
    if (scope.local.has(name)) return keyOf(scope.local.get(name), scope, depth + 1);
    const [head, ...rest] = name.split('.');
    if (!scope.imports.has(head)) return null;
    const target = exported.get([scope.imports.get(head), ...rest].join('.'));
    return target ? keyOf(target.v, target, depth + 1) : null;
  };
  const keyOf = (node, scope, depth = 0) => {
    const n = bare(node);
    if (!n || depth > 6) return null;
    if (ts.isArrayLiteralExpression(n))
      return n.elements.flatMap((e) => (ts.isSpreadElement(e) ? (keyOf(e.expression, scope, depth + 1) ?? [null]) : [ts.isStringLiteralLike(bare(e)) ? bare(e).text : null]));
    if (ts.isConditionalExpression(n)) return keyOf(n.whenTrue, scope, depth + 1) ?? keyOf(n.whenFalse, scope, depth + 1);
    if (ts.isIdentifier(n)) return lookup(scope, n.text, depth);
    if (ts.isPropertyAccessExpression(n) && ts.isIdentifier(n.expression)) return lookup(scope, `${n.expression.text}.${n.name.text}`, depth);
    if (ts.isCallExpression(n)) return keyOf(n.expression, scope, depth + 1);
    if (ts.isArrowFunction(n)) return ts.isBlock(n.body) ? null : keyOf(n.body, scope, depth + 1);
    return null;
  };
  /** 调的是哪个函数：a.b.c() 取 c。从语法树取，不拿代码文本切 */
  const calleeName = (call) => {
    const e = call && bare(call.expression);
    if (!e) return '';
    if (ts.isIdentifier(e)) return e.text;
    return ts.isPropertyAccessExpression(e) ? e.name.text : '';
  };
  // 包了一层的公共刷新（invalidatePriceCaches、useInvalidateSpaces、useRefreshDishes）：调了它就算失效了它里面的领域。组件（大写开头）不算
  const domainsIn = (node, src) => {
    const found = new Set();
    const visit = (n) => {
      if (ts.isCallExpression(n) && calleeName(n) === 'invalidateDomain' && n.arguments[1]) for (const m of n.arguments[1].getText(src).matchAll(/'(\w+)'/g)) found.add(m[1]);
      ts.forEachChild(n, visit);
    };
    visit(node);
    return found;
  };
  const flushers = new Map();
  for (const { src } of parsed)
    for (const st of src.statements) {
      if (!st.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      const named = ts.isFunctionDeclaration(st) ? [st] : ts.isVariableStatement(st) ? st.declarationList.declarations : [];
      for (const d of named) if (d.name && /^[a-z]/.test(d.name.text)) for (const x of domainsIn(d, src)) flushers.set(d.name.text, new Set([...(flushers.get(d.name.text) ?? []), x]));
    }
  const upCall = (n) => {
    let c = n.parent;
    while (c && !ts.isCallExpression(c)) c = c.parent;
    return c;
  };

  /** 常量地址后面又拼了一段的：URL + '/preview'、`${URL}/${id}` */
  const joined = (at, base) => {
    const p = at.parent;
    if (ts.isBinaryExpression(p) && p.left === at && ts.isStringLiteralLike(p.right)) return base + p.right.text.split('?')[0];
    if (ts.isTemplateSpan(p) && p.parent.head.text === '' && p.parent.templateSpans[0] === p)
      return (
        base +
        p.parent.templateSpans
          .map((x, i) => (i ? '*' : '') + x.literal.text)
          .join('')
          .split('?')[0]
      );
    return base;
  };

  const queries = [];
  const direct = [];
  const domains = new Map();
  const writes = [];
  // 没有查询键、没有接口地址、只往下传属性的文件上面没读过，用到才读
  const scopes = new Map();
  const codeOf = new Map(files.map((f) => [f.rel, f.code]));
  const scopeOf = (rel) => {
    if (!scopes.has(rel)) {
      const src = parsed.find((x) => x.rel === rel)?.src ?? parse(rel, codeOf.get(rel));
      const imports = importsOf(src);
      scopes.set(rel, { src, imports, after: flushScope(src, imports, flushers) });
    }
    return scopes.get(rel);
  };
  /** rel 导出的 name，在引用它的文件里各叫什么：[[文件, 名字]] */
  const importedAs = (rel, name) => [...(importers.get(rel) ?? [])].flatMap((f) => [...scopeOf(f).imports].filter(([, real]) => real === name).map(([local]) => [f, local]));
  const topConst = (n) => {
    const d = bareUp(n);
    return ts.isVariableDeclaration(d) && ts.isIdentifier(d.name) && ts.isSourceFile(d.parent.parent.parent) ? d.name.text : null;
  };
  const wrote = (rel, at, url) => {
    if (ts.isImportSpecifier(at.parent)) return;
    let up = at.parent;
    while (up && !ts.isCallExpression(up) && !ts.isJsxAttribute(up) && !ts.isStatement(up)) up = up.parent;
    if (up && (ts.isJsxAttribute(up) || (ts.isCallExpression(up) && READ_CALL.test(calleeName(up))))) return;
    const { src, after } = scopeOf(rel);
    writes.push({ rel, line: lineOf(src, at), url, ...after(at) });
  };
  for (const scope of parsed) {
    const { rel, src } = scope;
    const own = domainsIn(src, src);
    if (own.size) domains.set(rel, own);
    const visit = (n) => {
      if ((ts.isPropertyAssignment(n) || ts.isShorthandPropertyAssignment(n)) && n.name.getText(src) === 'queryKey') {
        const callee = calleeName(upCall(n));
        const key = keyOf(ts.isPropertyAssignment(n) ? n.initializer : n.name, scope);
        const line = lineOf(src, n);
        if (INVALIDATE.test(callee)) direct.push({ rel, line, key });
        else {
          const url = n.parent.getText(src).match(/[`'"](\/api\/[^`'"?$]*)/)?.[1] ?? null;
          queries.push({ rel, line, key, url });
        }
      }
      if (ts.isCallExpression(n) && ts.isIdentifier(n.expression)) {
        const via = flushers.get(scope.imports.get(n.expression.text));
        if (via) domains.set(rel, new Set([...(domains.get(rel) ?? []), ...via]));
      }
      const text = textOf(n, src);
      if (text?.startsWith('/api/')) {
        const url = text.split('?')[0].replace(/§[^§]*§/g, '*');
        const top = topConst(n);
        // 地址先写成文件顶上的常量（const URL = '/api/…'）：看用它的每一处，别的文件导入了去用的也看
        if (top) for (const [f, local] of [[rel, top], ...importedAs(rel, top)]) for (const at of scopeOf(f).after.uses(local)) wrote(f, at, joined(at, url));
        else wrote(rel, n, url);
      }
      ts.forEachChild(n, visit);
    };
    visit(src);
  }

  const seen = new Map();
  const openings = (rel, name) => {
    const id = `${rel} ${name}`;
    if (seen.has(id)) return seen.get(id);
    const [head, ...rest] = name.split('.');
    const list = scopeOf(rel)
      .after.opened(name)
      .map((x) => ({ rel, ...x }));
    for (const f of importers.get(rel) ?? []) {
      const { src, imports, after } = scopeOf(f);
      const locals = new Set([...imports].filter(([, real]) => real === head).map(([local]) => local));
      // 按需加载的页面：const X = lazyPage(() => import('./x').then((m) => m.X))
      const lazy = (n) => {
        if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer?.getText(src).includes('import(') && new RegExp(`\\b${head}\\b`).test(n.initializer.getText(src)))
          locals.add(n.name.text);
        ts.forEachChild(n, lazy);
      };
      lazy(src);
      for (const local of locals) for (const x of after.opened([local, ...rest].join('.'))) list.push({ rel: f, ...x, domains: x.whole ? (domains.get(f) ?? x.domains) : x.domains });
    }
    seen.set(id, list);
    return list;
  };
  return { queries, direct, writes, openings };
}

/** 地址对不对得上登记的写法：结尾带 /* 的连下级一起算，中间的 * 顶一段 */
const urlMatches = (url, pattern) => {
  const deep = pattern.endsWith('/*');
  const body = (deep ? pattern.slice(0, -2) : pattern).replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]+');
  return new RegExp(`^${body}${deep ? '(?:/.*)?' : ''}$`).test(url);
};

export function cacheProblems(facts, domainTable, cfg) {
  const out = [];
  const add = (rel, line, text) => out.push({ rel, line, text });
  const covered = (key) => Object.values(domainTable).some((prefixes) => prefixes.some((p) => under(key, p)));

  // 价格类的窄键：登记处以外不直接失效
  const usedOk = new Set();
  for (const d of facts.direct) {
    if (!d.key || !cfg.NARROW_KEYS.some((p) => under(d.key, p))) continue;
    const ok = cfg.DIRECT_OK.find((x) => x.file === d.rel && under(d.key, x.key));
    if (ok) usedOk.add(ok);
    else
      add(
        d.rel,
        d.line,
        `${show(d.key.map((x) => x ?? '…'))} 是价格、名称、上下架那一类的缓存，改成 invalidateDomain(qc, '领域')；确实只刷这一份的（沽清、价格变了重取），在登记表 DIRECT_OK 写明为什么`,
      );
  }
  for (const x of cfg.DIRECT_OK) if (!usedOk.has(x)) add(x.file, 1, `登记表 DIRECT_OK 里 ${show(x.key)} 这一条已经用不着了，删掉`);

  // 读价格类接口的查询：键必须有人刷
  for (const q of facts.queries) {
    if (!q.url || !cfg.PRICE_READS.some((p) => urlMatches(q.url.replace(/\/$/, ''), p))) continue;
    if (cfg.READ_OK.some((x) => x.file === q.rel && urlMatches(q.url, x.url))) continue;
    if (!q.key) add(q.rel, q.line, `读 ${q.url} 的查询键认不出来：写成字面量数组或导出的常量，检查才看得到有没有人刷新它`);
    else if (!covered(q.key.map((x) => x ?? '')))
      add(q.rel, q.line, `读 ${q.url} 的 ${show(q.key.map((x) => x ?? '…'))} 不在任何领域里：改了价格、名称以后没人刷它。把这个键补进 src/client/lib/queryDomains.ts 对应的领域`);
  }
  // 登记表里每个前缀都要真有查询在用，写错一个字母等于没刷
  for (const [name, prefixes] of Object.entries(domainTable))
    for (const p of prefixes)
      if (!facts.queries.some((q) => q.key && under(q.key, p)) && !cfg.UNSEEN_KEYS.some((k) => same(k, p)))
        add('src/client/lib/queryDomains.ts', 1, `领域 ${name} 里的 ${show(p)} 没有任何查询在用：键改名了就跟着改，没了就删`);

  // 写价格类接口的那一处：自己失效，或者打开它的每一处都接着失效对应的领域（只看传给它的属性，那个页面别处刷过不算）
  const lostVia = (rel, names, domain, seen) => {
    let opened = false;
    for (const o of names.flatMap((name) => facts.openings(rel, name))) {
      opened = true;
      if (o.domains.has(domain)) continue;
      const at = `${o.rel}:${o.line}`;
      if (!o.up || !o.outs.length) return [at];
      if (seen.has(at)) continue;
      seen.add(at);
      const path = lostVia(o.rel, o.outs, domain, seen);
      if (path) return [at, ...path];
    }
    return opened ? null : [];
  };
  for (const w of facts.writes) {
    const route = cfg.PRICE_WRITES.find((r) => urlMatches(w.url, r.url));
    if (!route || route.domain === null) continue;
    // 一次写入动到几个领域的，逐个看
    for (const domain of [route.domain].flat()) {
      if (w.domains.has(domain)) continue;
      // 这一处自己没刷：只有把「存好了」交给外面的（onSaved）、或本来就是给别处调的函数，才往上找打开它的
      const path = w.up ? lostVia(w.rel, w.outs, domain, new Set()) : [];
      if (path) add(w.rel, w.line, `写 ${w.url} 以后没有失效「${domain}」：保存成功后 invalidateDomain(qc, '${domain}')${path.length ? `；从 ${path.join(' ← ')} 打开的这一路，上层也没有` : ''}`);
    }
  }
  for (const r of cfg.PRICE_WRITES) for (const d of [r.domain ?? []].flat()) if (!domainTable[d]) add('scripts/data-consumers.config.mjs', 1, `PRICE_WRITES 里的领域「${d}」不在 QUERY_DOMAINS 里`);
  return out;
}

// ---------- 14. 跨模块读清单 ----------

const SPLIT_COLS = /[\s,]+/;

/** 一句写入动到了哪些登记的字段：整行动态写（§tx(patch)§）记 *；一个都没动到的返回 null */
function touched(statement, watch) {
  const { op, tail } = statement;
  if (op === 'DELETE') return 'DELETE';
  let cols;
  if (op === 'INSERT') {
    const m = tail.match(/^\s*\(([^)]*)\)/);
    // 列名拼出来的整行写：新增一行总是带着价格、名称
    cols = m && !m[1].includes('§') ? m[1].split(SPLIT_COLS) : ['*'];
  } else {
    const set = tail.match(/^\s*(?:(?:AS\s+)?(?!SET\b)\w+\s+)?SET\s+([\s\S]*?)(?=\bWHERE\b|\bFROM\b|\bRETURNING\b|$)/i)?.[1] ?? '';
    cols = [...set.replace(/§[^§]*§/g, '§').matchAll(/(?:^|,)\s*(?:(\w+)\s*=|\(([^)]*)\)\s*=|(§))/g)].flatMap((m) => (m[3] ? ['*'] : m[2] ? m[2].split(SPLIT_COLS) : [m[1]]));
  }
  const hit = cols.includes('*') ? ['*'] : watch.filter((c) => cols.includes(c));
  return hit.length ? `${op} ${hit.join(' ')}` : null;
}

/** 服务端文件碰到登记的表：{ 表: { 文件: { reads: 行[], writes: [{line, sign}] } } } */
export function tableFacts(files, tables) {
  const names = Object.keys(tables);
  const out = Object.fromEntries(names.map((t) => [t, {}]));
  // 只登记读价格那部分读者的表：现连现读名称、上下架的不逐个登记，核对时照样列得出来
  const loose = {};
  const any = new RegExp(`\\b(?:${names.join('|')})\\b`);
  const READ = new RegExp(`\\b(?:FROM|JOIN|USING)\\s+(?:ONLY\\s+)?(${names.join('|')})\\b`, 'gi');
  const WRITE = new RegExp(`\\b(INSERT\\s+INTO|UPDATE|DELETE\\s+FROM)\\s+(?:ONLY\\s+)?(${names.join('|')})\\b`, 'gi');
  for (const { rel, code } of files) {
    if (!any.test(code)) continue;
    const at = (table) => (out[table][rel] ??= { reads: [], writes: [] });
    for (const { line, text } of texts(rel, code).list) {
      if (!any.test(text)) continue;
      const removed = new Set();
      for (const m of text.matchAll(WRITE)) {
        const table = m[2].toLowerCase();
        if (/\bFOR\s+(?:NO\s+KEY\s+)?$/i.test(text.slice(0, m.index))) continue;
        const op = m[1].split(/\s/)[0].toUpperCase();
        if (op === 'DELETE') removed.add(m.index + m[1].length - 4);
        const sign = touched({ op, tail: text.slice(m.index + m[0].length) }, tables[table].watch);
        if (sign) at(table).writes.push({ line, sign });
      }
      for (const m of text.matchAll(READ)) {
        const table = m[1].toLowerCase();
        if (removed.has(m.index)) continue;
        const only = tables[table].readersWith;
        if (!only || only.test(text)) at(table).reads.push(line);
        else (loose[table] ??= new Set()).add(rel);
      }
    }
  }
  for (const t of names) for (const [rel, f] of Object.entries(out[t])) if (!f.reads.length && !f.writes.length) delete out[t][rel];
  return { tables: out, loose };
}

const signsOf = (f) => [...new Set(f.writes.map((w) => w.sign))].sort();

/** 核对清单：读它的文件、页面领域、写完要叫的同步 */
export function checklist(table, t, others = 0) {
  const readers = Object.entries(t.readers).map(([f, why]) => `${f.replace('src/server/', '')}（${why}）`);
  return [
    ...(readers.length ? [`      核对读它的 ${readers.length} 个文件：${readers.join('；')}`] : []),
    ...(others ? [`      另有 ${others} 个文件现连现读名称、上下架，没有第二份：node scripts/check-data-consumers.mjs --show ${table} 列全`] : []),
    `      页面缓存：写完失效 ${t.domains.map((d) => `「${d}」`).join('')}，新加的查询键补进 queryDomains.ts`,
    ...(t.after ? [`      写完还要：${t.after}`] : []),
    ...(t.outside ? [`      主线检查看不到的：${t.outside}`] : []),
  ].join('\n');
}

export function consumerProblems({ tables: facts, loose }, domainTable, sources, cfg) {
  const out = [];
  const list = (table, t) => checklist(table, t, loose[table]?.size ?? 0);
  const add = (rel, line, text) => out.push({ rel, line, text });
  const CONFIG_FILE = 'scripts/data-consumers.config.mjs';
  const wired = (rel) => /\b(?:productWrite|afterProductWrite|syncProductLibrary)\(/.test(sources.get(rel) ?? '');
  for (const [table, t] of Object.entries(cfg.TABLES)) {
    const now = facts[table];
    for (const d of t.domains) if (!domainTable[d]) add(CONFIG_FILE, 1, `${table} 登记的领域「${d}」不在 QUERY_DOMAINS 里`);
    for (const [rel, f] of Object.entries(now)) {
      const signs = signsOf(f);
      const saved = t.writers[rel];
      if (signs.length && !saved) {
        add(rel, f.writes[0].line, `新写了 ${table}（${t.what}）：${signs.join('、')}。核对以后登记进 ${CONFIG_FILE} 的 writers\n${list(table, t)}`);
      } else if (signs.length && !same([...saved].sort(), signs)) {
        const line = f.writes.find((w) => !saved.includes(w.sign))?.line ?? f.writes[0].line;
        add(rel, line, `写 ${table}（${t.what}）的方式变了：登记的是 ${saved.join('、')}，现在是 ${signs.join('、')}。核对以后改登记\n${list(table, t)}`);
      }
      if (!signs.length && f.reads.length && t.readers[rel] === undefined)
        add(rel, f.reads[0], `新读了 ${table}（${t.what}），没有登记：在 ${CONFIG_FILE} 的 readers 写明拿来做什么；页面上看得到的，它的查询键要在 ${t.domains.map((d) => `「${d}」`).join('')} 里`);
    }
    for (const rel of Object.keys(t.writers)) if (!now[rel]?.writes.length) add(CONFIG_FILE, 1, `${table} 的 writers 里 ${rel} 已经不写了，删掉这一行`);
    for (const [rel, why] of Object.entries(t.readers)) {
      if (!why) add(CONFIG_FILE, 1, `${table} 的 readers 里 ${rel} 没写拿来做什么`);
      if (t.writers[rel]) add(CONFIG_FILE, 1, `${table} 的 ${rel} 既写又读，只登记在 writers`);
      else if (!now[rel]?.reads.length) add(CONFIG_FILE, 1, `${table} 的 readers 里 ${rel} 已经不读了，删掉这一行`);
    }
    // 写了商品来源的，写完马上同步商品库
    if (t.library)
      for (const rel of Object.keys(t.writers)) {
        const other = t.library[rel];
        if (wired(rel)) {
          if (other) add(CONFIG_FILE, 1, `${table} 的 library 里 ${rel} 已经自己同步了，删掉这一行`);
        } else if (!other?.why) {
          add(
            rel,
            1,
            `写了 ${table}（商品库的来源），写完没有同步商品库：路由加 productWrite(deps, '…') 或成功后 afterProductWrite（product-library-hook.ts）；由别处同步或用不着的，在登记表 library 写明`,
          );
        } else if (other.by && !wired(other.by)) add(other.by, 1, `登记说 ${rel} 写 ${table} 以后由这个文件同步商品库，这里已经没有 productWrite 了`);
      }
  }
  // 价目表后面跟着做的几种同步：只从登记的文件调，失败才接得住；后面不许把失败吞掉
  for (const [fn, files] of Object.entries(cfg.SYNC_CALLERS))
    for (const [rel, code] of sources) {
      const lines = code.split('\n');
      lines.forEach((text, i) => {
        if (/^\s*(?:\/\/|\*|\/\*)/.test(text)) return;
        if (new RegExp(`\\b${fn}\\(`).test(text) && !new RegExp(`function ${fn}\\(`).test(text) && !files.includes(rel))
          add(rel, i + 1, `${fn} 只从 ${files.join('、')} 调：别处直接调，做不成没人知道（docs/PRICE_CATALOG.md 第 18 节）`);
        if (new RegExp(`\\b${fn}\\(.*\\.catch\\(\\(\\)\\s*=>\\s*(?:undefined|null|\\{\\s*\\})\\)`).test(text)) add(rel, i + 1, `${fn} 没做成被吞掉了：记审计或交给公共函数`);
      });
    }
  return out;
}

// ---------- 15. 退役读取 ----------

/** 读出用 SQL 条件藏起来的值：sheet NOT IN (…) 与「不在价目表里管的几类」那个常量 */
export function hiddenValues(liveEntryCode, movedCode) {
  const sheets = [...liveEntryCode.matchAll(/sheet NOT IN \(([^)]*)\)/g)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((x) => `sheet:${x[1]}`));
  const kinds = [...(movedCode.match(/PRICE_MOVED_KINDS[^=]*=\s*\[([^\]]*)\]/)?.[1] ?? '').matchAll(/'(\w+)'/g)].map((x) => `kind:${x[1]}`);
  return [...new Set([...sheets, ...kinds])];
}

export function retiredProblems(files, hidden, cfg) {
  const out = [];
  const CONFIG_FILE = 'scripts/data-consumers.config.mjs';
  const add = (rel, line, text) => out.push({ rel, line, text });
  const values = new Set(cfg.RETIRED.flatMap((r) => r.values));
  for (const v of hidden) if (!values.has(v)) add(CONFIG_FILE, 1, `${v} 被 SQL 条件藏起来了，没登记搬去哪、旧读取怎么关的：补进 RETIRED，并删掉或关死读它的函数`);
  for (const r of cfg.RETIRED) {
    for (const k of ['what', 'since', 'to']) if (!r[k]) add(CONFIG_FILE, 1, `RETIRED「${r.id}」没写 ${k}`);
    const re = new RegExp(r.sql.source, 'i');
    const seen = new Map();
    const fnRe = r.readers.length ? new RegExp(`\\b(?:${r.readers.join('|')})\\b`) : null;
    const fnSeen = new Map();
    for (const { rel, code } of files) {
      if (r.touch.test(code)) for (const { line, text } of texts(rel, code).list) if (/\b(?:FROM|JOIN)\b/i.test(text) && re.test(text)) seen.set(rel, [...(seen.get(rel) ?? []), line]);
      if (fnRe) {
        const at = code.split('\n').findIndex((l) => fnRe.test(l) && !/^\s*(?:\/\/|\*|\/\*)/.test(l));
        if (at >= 0) fnSeen.set(rel, at + 1);
      }
    }
    const check = (kind, found, allowed, count) => {
      for (const [rel, where] of found) {
        const ok = allowed[rel];
        const line = Array.isArray(where) ? where[0] : where;
        if (!ok) add(rel, line, `${r.what}已经搬走（${r.since}，改读：${r.to}），${kind}`);
        else if (count && ok.n !== where.length) add(rel, line, `读${r.what}的查询登记 ${ok.n} 句，现在 ${where.length} 句：只许减不许加，减了改小登记`);
      }
      for (const [rel, ok] of Object.entries(allowed)) {
        if (!(count ? ok.why : ok)) add(CONFIG_FILE, 1, `RETIRED「${r.id}」的 ${rel} 没写为什么还要读`);
        if (!found.has(rel)) add(CONFIG_FILE, 1, `RETIRED「${r.id}」里 ${rel} 已经不读了，删掉这一行`);
      }
    };
    check('不许再直接查', seen, r.queries, true);
    if (fnRe) check(`不许再用 ${r.readers.join('、')}`, fnSeen, r.callers, false);
  }
  // 查价目表条目的，要么带公共的「还管着的」条件，要么按编号取；别的都算可能读到退役的行
  const e = cfg.ENTRY_READS;
  const seen = new Map();
  for (const { rel, code } of files) {
    if (!code.includes(e.table)) continue;
    for (const { line, text } of texts(rel, code).list)
      if (new RegExp(`\\b(?:FROM|JOIN)\\s+${e.table}\\b`, 'i').test(text) && !/^\s*DELETE\b/i.test(text) && !e.filtered.test(text)) seen.set(rel, [...(seen.get(rel) ?? []), line]);
  }
  for (const [rel, lines] of seen) {
    const ok = e.allowed[rel];
    if (!ok || ok.n !== lines.length) add(rel, lines[0], `查 ${e.table} 有 ${lines.length} 句没带公共的「还管着的」条件（${e.hint}），登记 ${ok?.n ?? 0} 句：会读到已经搬走的行`);
  }
  for (const rel of Object.keys(e.allowed)) if (!seen.has(rel)) add(CONFIG_FILE, 1, `ENTRY_READS 里 ${rel} 已经用不着了，删掉`);
  return out;
}

// ---------- 整棵树 ----------

function walk(dir, skip, out = []) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) {
      if (!skip.includes(name)) walk(p, skip, out);
    } else if (/\.tsx?$/.test(name)) out.push(p);
  }
  return out;
}

const load = (root, dir, skip = []) =>
  walk(join(root, dir), skip)
    .map((p) => ({ rel: relative(root, p).replaceAll('\\', '/'), code: readFileSync(p, 'utf8') }))
    .filter((f) => !isMpLine(f.rel));

const read = (root, rel) => readFileSync(join(root, rel), 'utf8');

const loadServer = (cfg, root) => load(root, 'src/server', ['migrations']).filter((f) => !cfg.SERVER_SKIP.test(f.rel));

/** root 给回放用：对着别的提交的检出跑 */
export function repoFacts(cfg = CONFIG, root = ROOT) {
  const server = loadServer(cfg, root);
  const domainTable = domainsOf(read(root, 'src/client/lib/queryDomains.ts'));
  return { server, domainTable, tables: tableFacts(server, cfg.TABLES), client: clientFacts(load(root, 'src/client')) };
}

/** 三条规则跑一遍整个仓库，返回 [{ rel, line, text }] */
export function dataConsumerProblems(cfg = CONFIG) {
  const { server, domainTable, tables, client } = repoFacts(cfg);
  const hidden = hiddenValues(read(ROOT, 'src/server/modules/price-catalog/read.ts'), read(ROOT, 'src/shared/price-catalog.ts'));
  return [...cacheProblems(client, domainTable, cfg), ...consumerProblems(tables, domainTable, new Map(server.map((f) => [f.rel, f.code])), cfg), ...retiredProblems(server, hidden, cfg)];
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const at = process.argv.indexOf('--show');
  if (at > 0) {
    const { tables } = repoFacts();
    const names = process.argv[at + 1] ? [process.argv[at + 1]] : Object.keys(CONFIG.TABLES);
    for (const name of names) {
      const t = CONFIG.TABLES[name];
      if (!t) {
        console.error(`没有登记 ${name}。登记了的：${Object.keys(CONFIG.TABLES).join('、')}`);
        process.exit(1);
      }
      console.log(`${name}（${t.what}）`);
      for (const [rel, f] of Object.entries(tables.tables[name]).sort()) console.log(f.writes.length ? `  写 ${rel}：${signsOf(f).join('、')}` : `  读 ${rel}：${t.readers[rel] ?? '没有登记'}`);
      for (const rel of [...(tables.loose[name] ?? [])].sort()) if (!tables.tables[name][rel]) console.log(`  现连现读 ${rel}`);
      console.log(checklist(name, t));
    }
    process.exit(0);
  }
  const problems = dataConsumerProblems();
  for (const p of problems) console.error(`  ${p.rel}:${p.line}  ${p.text}`);
  if (problems.length) process.exit(1);
  console.log('✓ 价格、名称、上下架的读写清单、页面缓存、退役读取都对得上登记');
}
