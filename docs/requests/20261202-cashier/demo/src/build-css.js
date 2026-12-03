// 把抓到的样式合成一份、改成能放进 Shadow DOM 的样子（按 1440×900 的屏幕定死媒体查询与视口单位）
const fs = require('fs');
const dir = process.argv[2]; const out = process.argv[3];
const W = 1440, H = 900;
function topRules(css) {
  const rules = []; let depth = 0, start = 0, q = null;
  for (let i = 0; i < css.length; i++) {
    const c = css[i];
    if (c === '\\') { i++; continue; }
    if (q) { if (c === q) q = null; continue; }
    if (c === '"' || c === "'") { q = c; continue; }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { rules.push(css.slice(start, i + 1).trim()); start = i + 1; } }
    else if (c === ';' && depth === 0) { rules.push(css.slice(start, i + 1).trim()); start = i + 1; }
  }
  return rules.filter(Boolean);
}
const seen = new Set(); const all = [];
for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.json'))) {
  const { css } = JSON.parse(fs.readFileSync(dir + '/' + f, 'utf8'));
  if (typeof css !== 'string' || !css) continue; // 手牌板数据、手写的空白页没有样式
  for (const r of topRules(css)) if (!seen.has(r)) { seen.add(r); all.push(r); }
}
const len = (n, u) => (u === 'rem' || u === 'em' ? n * 16 : n);
function evalCond(cond) {
  // 只处理宽高类的条件；别的（hover、prefers-*、print……）原样留着
  let unknown = false;
  const parts = cond.split(/\band\b/).map((s) => s.trim());
  const res = parts.map((p) => {
    let m;
    if ((m = p.match(/^\((width|height)\s*(>=|<=|>|<)\s*([\d.]+)(px|rem|em)\)$/))) { const v = m[1] === 'width' ? W : H; const n = len(+m[3], m[4]); return { '>=': v >= n, '<=': v <= n, '>': v > n, '<': v < n }[m[2]]; }
    if ((m = p.match(/^\((min|max)-(width|height):\s*([\d.]+)(px|rem|em)\)$/))) { const v = m[2] === 'width' ? W : H; const n = len(+m[3], m[4]); return m[1] === 'min' ? v >= n : v <= n; }
    if ((m = p.match(/^\(orientation:\s*(landscape|portrait)\)$/))) return m[1] === 'landscape';
    unknown = true; return null;
  });
  if (unknown) return null;
  return res.every(Boolean);
}
function transform(rule) {
  if (rule.startsWith('@font-face')) return '';
  if (rule.startsWith('@import')) return '';
  if (rule.startsWith('@media')) {
    const head = rule.slice(6, rule.indexOf('{')).trim();
    const body = rule.slice(rule.indexOf('{') + 1, rule.lastIndexOf('}'));
    if (/^print\b/.test(head)) return '';
    const conds = head.split(',').map((c) => c.trim().replace(/^screen and /, ''));
    const v = conds.map(evalCond);
    if (v.some((x) => x === true)) return topRules(body).map(transform).join('\n');
    if (v.every((x) => x === false)) return '';
    return `@media ${head}{${topRules(body).map(transform).join('\n')}}`;
  }
  if (rule.startsWith('@layer') || rule.startsWith('@supports') || rule.startsWith('@container')) {
    const i = rule.indexOf('{'); if (i < 0) return rule;
    return rule.slice(0, i + 1) + topRules(rule.slice(i + 1, rule.lastIndexOf('}'))).map(transform).join('\n') + '}';
  }
  // 视口单位只换样式值里的，不碰选择器（类名里也有 92vh 这种字）
  const i = rule.indexOf('{');
  if (i > 0 && !rule.startsWith('@')) return rule.slice(0, i) + fixUnits(rule.slice(i));
  return rule;
}
function fixUnits(decl) {
  return decl
    .replace(/(^|[^\w\\-])([\d.]+)(dvh|svh|lvh|vh)\b/g, (_, p, n) => `${p}calc(var(--yz-h) * ${n} / 100)`)
    .replace(/(^|[^\w\\-])([\d.]+)(dvw|svw|lvw|vw)\b/g, (_, p, n) => `${p}calc(var(--yz-w) * ${n} / 100)`);
}
let css = all.map(transform).filter(Boolean).join('\n');
css = css
  .replace(/:root\[data-theme=['"]?dark['"]?\]/g, ':host(.yz-never)')
  .replace(/:root/g, ':host')
  .replace(/(^|[\s,>}(])body(?=[\s,{.:\[>)])/g, '$1.yz-body')
  .replace(/(^|[\s,}])html(?=[\s,{.:\[>])/g, '$1:host')
  .replace(/Plus Jakarta Sans Variable/g, 'Plus Jakarta Sans');
fs.writeFileSync(out, css);
console.log('rules', all.length, 'bytes', css.length);
