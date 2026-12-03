// 从评审卡片生成工程文档第 3 节（逐条）和业务文档的「评审结论」：卡片上的「已定」「工程说明」「要定」就是文档的内容，两边一个口径
// 用法：node gen-docs.js <items 目录> <旧 02-engineering.md> <verdicts 目录> <输出目录>
const fs = require('fs'), vm = require('vm'), path = require('path');
const [ITEMS_DIR, OLD_ENG, VERDICTS, OUT] = process.argv.slice(2);
const ITEMS = [], PAGES = []; const ctx = { item: (x) => ITEMS.push(x), page: (x) => PAGES.push(x), console }; vm.createContext(ctx);
for (const f of fs.readdirSync(ITEMS_DIR).sort()) vm.runInContext('"use strict";' + fs.readFileSync(path.join(ITEMS_DIR, f), 'utf8'), ctx, { filename: f }); // 和评审页一样按严格模式跑：块里的函数不漏成全局
const ORIG = vm.runInContext('typeof ORIG === "undefined" ? {} : ORIG', ctx);
const V = {};
for (const f of fs.readdirSync(VERDICTS)) { const d = JSON.parse(fs.readFileSync(path.join(VERDICTS, f), 'utf8')); V[f.replace(/\.json$/, '')] = d.data || d; }
const status = (x) => { const v = V[x.id]; if (!v) return '待评'; if ((v.rev || 1) < (x.rev || 1)) return `待重评（第 ${x.rev} 版）`; return v.verdict === 'pass' ? '通过' : '不通过'; };
const isTest = (s) => /^测[：:]/.test(s);
const meta = JSON.parse(fs.readFileSync(path.join(__dirname, 'eng-meta.json'), 'utf8'));

// 旧文档里每条的「需求」「现状与根因」照留（代码核对的结果）；改法、验收、待定换成卡片上的
const old = fs.readFileSync(OLD_ENG, 'utf8');
const oldSec = {};
for (const m of old.matchAll(/^### (I\d\d) ([^\n]*)\n([\s\S]*?)(?=^### |^## )/gm)) {
  const body = m[3];
  const cut = body.search(/^- \*\*改法\*\*|^\*\*建议的统一做法\*\*/m);
  let keep = (cut < 0 ? body : body.slice(0, cut)).replace(/^\*\*定性\*\*[^\n]*\n\n?/m, '').trim();
  oldSec[m[1]] = { title: m[2], keep };
}
const ids = Object.keys(meta).sort();
const cardsFor = (I) => ITEMS.filter((x) => x.ids.includes(I));
const primary = (I) => ITEMS.find((x) => x.id === I.toLowerCase());
const bullets = (xs, ind = '  ') => xs.map((s) => `${ind}- ${s}`).join('\n');

let sec3 = '';
for (const I of ids) {
  const m = meta[I], o = oldSec[I] || { title: m.title, keep: '' };
  const p = primary(I), others = cardsFor(I).filter((x) => x !== p);
  const all = [p, ...others].filter(Boolean);
  const st = all.map((x) => `\`${x.id}\` ${status(x)}`).join('、');
  sec3 += `### ${I} ${o.title}\n\n**定性**：${m.kind} · ${m.side} · ${m.mig} · ${m.size} · ${m.pri} · 评审：${st || '无卡片'}\n\n`;
  if (o.keep) sec3 += o.keep.replace(/^- \*\*需求\*\*(（要点）)?：/m, '- **业务原提**：') + '\n';
  const decided = p ? p.decided || [] : [];
  if (decided.length) sec3 += `- **已定**（店主评审）：\n${bullets(decided)}\n`;
  if (p) {
    const eng = (p.eng || []).filter((s) => !isTest(s));
    if (eng.length) sec3 += `- **改法（MVP）**：\n${bullets(eng)}\n`;
  }
  for (const x of others) {
    const eng = [...(x.decided || []).map((s) => `已定：${s}`), ...(x.eng || []).filter((s) => !isTest(s))];
    if (eng.length) sec3 += `- **${x.group === '后台配置' ? '后台' : '同组卡片'}：${x.short}**（卡片 \`${x.id}\`）：\n${bullets(eng)}\n`;
  }
  const tests = all.flatMap((x) => (x.eng || []).filter(isTest).map((s) => s.replace(/^测[：:]\s*/, '')));
  if (tests.length) sec3 += `- **测（白盒 / 灰盒）**：\n${bullets(tests)}\n`;
  if (all.length) sec3 += `- **页面对照**：${all.map((x) => `\`${x.id}\`（${x.steps.length} 步，\`img/after/${x.id}-1.png\` 起）`).join('、')}\n`;
  const asks = all.flatMap((x) => x.ask || []), biz = all.flatMap((x) => x.bizAsk || []);
  if (asks.length) sec3 += `- **还要店主定**：\n${bullets(asks)}\n`;
  if (biz.length) sec3 += `- **要和业务确认**：\n${bullets(biz)}\n`;
  if (m.extra) sec3 += m.extra.trim() + '\n';
  sec3 += '\n';
}
// 总表
let table = '| 编号 | 主题 | 结论 | 改哪端 | 迁移 | 高风险 | 规模 | 优先级 | 评审卡片 | 店主评审 |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |\n';
for (const I of ids) {
  const m = meta[I]; const all = cardsFor(I);
  table += `| ${I} | ${m.short} | ${m.kind} | ${m.side} | ${m.mig} | ${m.risk} | ${m.size} | ${m.pri} | ${all.map((x) => x.id).join(' ') || '—'} | ${all.map((x) => status(x)).join(' / ') || '—'} |\n`;
}
fs.writeFileSync(path.join(OUT, 'eng-sec3.md'), sec3);
fs.writeFileSync(path.join(OUT, 'eng-table.md'), table);

// 业务文档：评审结论（给业务评审时看：你们提的，店主定成了什么、还要你们确认什么）
let biz = '';
for (const I of ids) {
  const all = cardsFor(I); if (!all.length) continue;
  const decided = all.flatMap((x) => x.decided || []), bq = all.flatMap((x) => x.bizAsk || []);
  biz += `### ${I} ${meta[I].short}\n\n`;
  biz += `- **改成**：${all.map((x) => x.title).join('；')}\n`;
  if (decided.length) biz += `- **已定**：\n${bullets(decided)}\n`;
  if (bq.length) biz += `- **请业务确认**：\n${bullets(bq)}\n`;
  biz += `- **评审卡片**：${all.map((x) => `\`${x.id}\``).join('、')}\n\n`;
}
fs.writeFileSync(path.join(OUT, 'biz-review.md'), biz);
// 后台卡片清单（03-admin 用）
let adm = '';
for (const x of ITEMS.filter((y) => y.group === '后台配置')) {
  adm += `### ${x.title}（卡片 \`${x.id}\`，${x.ids.join('、')}，评审：${status(x)}）\n\n`;
  if ((x.now || []).length) adm += `- **现在**：${x.now.map((n) => n.note).join(' ')}\n`;
  adm += `- **改成**：\n${bullets(x.steps.map((s) => `${s.label}：${s.cap}`))}\n`;
  if ((x.decided || []).length) adm += `- **已定**：\n${bullets(x.decided)}\n`;
  const eng = (x.eng || []).filter((s) => !isTest(s)), tests = (x.eng || []).filter(isTest);
  if (eng.length) adm += `- **工程**：\n${bullets(eng)}\n`;
  if (tests.length) adm += `- **测**：${tests.map((s) => s.replace(/^测[：:]\s*/, '')).join(' ')}\n`;
  if ((x.ask || []).length) adm += `- **还要店主定**：\n${bullets(x.ask)}\n`;
  if ((x.bizAsk || []).length) adm += `- **要和业务确认**：\n${bullets(x.bizAsk)}\n`;
  adm += '\n';
}
fs.writeFileSync(path.join(OUT, 'admin-cards.md'), adm);
// 还要店主定 / 要和业务确认：汇总成两张表（工程文档第 5 节、业务文档用）
const cell = (t) => t.replace(/\|/g, '／');
let askT = '| 需求 | 卡片 | 问题与建议 |\n| --- | --- | --- |\n', bizT = askT;
for (const x of ITEMS) {
  for (const a of x.ask || []) askT += `| ${x.ids.join('、')} | \`${x.id}\` | ${cell(a)} |\n`;
  for (const a of x.bizAsk || []) bizT += `| ${x.ids.join('、')} | \`${x.id}\` | ${cell(a)} |\n`;
}
fs.writeFileSync(path.join(OUT, 'asks.md'), askT);
fs.writeFileSync(path.join(OUT, 'bizasks.md'), bizT);
fs.writeFileSync(path.join(OUT, 'cards.json'), JSON.stringify(ITEMS.map((x) => ({ id: x.id, ids: x.ids, title: x.title, short: x.short, group: x.group, rev: x.rev || 1, tweak: !!x.tweak, decided: x.decided || [], bizAsk: x.bizAsk || [], ask: x.ask || [], status: status(x), steps: x.steps.length })), null, 1));
// 按页面：同一个页面上几条需求的改动合在一起（评审页最前面的「按页面」几块），一个状态一张图、一张表
const CIRC = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
let pages = '';
for (const p of PAGES) {
  const reqs = [...new Set(p.states.flatMap((st) => (st.notes || []).map((n) => n.req)))];
  pages += `### ${p.title}（${reqs.join('、')}）\n\n`;
  p.states.forEach((st, i) => {
    pages += `**${i + 1}. ${st.label}**\n\n![${p.title} · ${st.label}](img/after/${p.id}-${i + 1}.png)\n\n| # | 需求 | 改了什么 | 评审卡片 | 店主评审 |\n| --- | --- | --- | --- | --- |\n`;
    (st.notes || []).forEach((n, j) => { const x = ITEMS.find((y) => y.id === n.card); pages += `| ${CIRC[j]} | ${n.req} | ${cell(n.what)} | \`${n.card}\` | ${x ? status(x) : ''} |\n`; });
    pages += '\n';
  });
}
fs.writeFileSync(path.join(OUT, 'pages.md'), pages);
console.log('ok', ids.length, 'items', ITEMS.length, 'cards', PAGES.length, 'pages');
