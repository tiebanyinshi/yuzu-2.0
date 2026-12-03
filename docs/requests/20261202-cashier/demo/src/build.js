// 拼评审页：shell.html + core.js + items/*.js（按文件名排序）+ ui.js；把用到的快照、样式、截图复制到发布目录
const fs = require('fs');
const path = require('path');
const R = __dirname;
const S = path.join(R, '..');
const OUT = process.argv[2];
// ONLY=i06,i22 只拼这几条（各自检查时用，免得别人写到一半的文件影响自己）
const only = process.env.ONLY ? process.env.ONLY.split(',') : null;
const items = fs.readdirSync(path.join(R, 'items')).filter((f) => f.endsWith('.js') && (!only || only.some((o) => f.includes(o)))).sort();
const js = [fs.readFileSync(path.join(R, 'core.js'), 'utf8'), ...items.map((f) => fs.readFileSync(path.join(R, 'items', f), 'utf8')), fs.readFileSync(path.join(R, 'ui.js'), 'utf8'), 'boot();'].join('\n\n');
const html = fs.readFileSync(path.join(R, 'shell.html'), 'utf8').replace('/*SCRIPTS*/', () => js.replace(/<\/script/gi, '<\\/script'));
fs.mkdirSync(path.join(OUT, 'snaps'), { recursive: true });
fs.mkdirSync(path.join(OUT, 'img', 'now'), { recursive: true });
fs.writeFileSync(path.join(OUT, 'review.html'), html);
// 本机检查用：套上发布时的外壳（doctype、meta），不发布
fs.writeFileSync(path.join(OUT, '_test.html'), `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover"><style>:root{color-scheme:light;padding-top:env(safe-area-inset-top);padding-bottom:env(safe-area-inset-bottom)}body{margin:0;font:14px system-ui}img{max-width:100%}[hidden]{display:none!important}</style></head><body>${html}</body></html>`);
fs.copyFileSync(path.join(S, 'app.css'), path.join(OUT, 'app.css'));
const used = new Set([...js.matchAll(/snap:\s*'([^']+)'/g)].map((m) => m[1]));
for (const m of js.matchAll(/extra:\s*\[([^\]]*)\]/g)) for (const n of m[1].matchAll(/'([^']+)'/g)) used.add(n[1]);
const imgs = new Set([...js.matchAll(/img\/now\/([\w.-]+\.png)/g)].map((m) => m[1]));
for (const s of used) fs.copyFileSync(path.join(S, 'snaps', s + '.json'), path.join(OUT, 'snaps', s + '.json'));
for (const i of imgs) fs.copyFileSync(path.join(S, 'snaps', i), path.join(OUT, 'img', 'now', i));
console.log('items', items.length, 'snaps', used.size, 'imgs', imgs.size, 'html', html.length);
