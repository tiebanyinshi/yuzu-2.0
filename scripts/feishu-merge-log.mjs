#!/usr/bin/env node
// 往飞书云文档「浴族 yuzu · 主线合并记录」追加一条合并记录（店主 2026-12-02，规则见 docs/releases/README.md「飞书合并记录」）。
//
// 用法：node scripts/feishu-merge-log.mjs <记录.md>          写入
//       node scripts/feishu-merge-log.mjs <记录.md> --dry    只打印会写成什么，不连飞书
//
// 记录文件是简单的 Markdown：
//   # v8.3.16 · 一句话（#135，合并提交 0a7cb82，2026-12-02，主线开发会话）   → 这一条的标题
//   ## 新增 / ## 移除 / ## 修复 / ## 可以完善的点 / ## 存在风险的点       → 分板块（五个都要有，没有的写「无」）
//   - 一条                                                                 → 列表项
//   其他行                                                                 → 普通段落
// 凭据只从环境变量读：FEISHU_APP_ID、FEISHU_APP_SECRET（云端环境设置里配，不进仓库、不打印）。

import { readFileSync } from 'node:fs';

export const MERGE_LOG_DOC = 'WhardfZLJoCllUxSagGcwUubnq5';
export const SECTIONS = ['新增', '移除', '修复', '可以完善的点', '存在风险的点'];
const API = 'https://open.feishu.cn/open-apis';

const text = (content) => ({ elements: [{ text_run: { content } }] });

/** 把记录文件转成飞书文档的块；缺了哪个板块直接报错，免得漏写 */
export function toBlocks(markdown) {
  const blocks = [];
  const seen = new Set();
  let title = null;
  for (const raw of markdown.split(/\r?\n/)) {
    const line = raw.trimEnd();
    if (!line.trim()) continue;
    if (line.startsWith('## ')) {
      const name = line.slice(3).trim();
      seen.add(name);
      blocks.push({ block_type: 5, heading3: text(name) });
    } else if (line.startsWith('# ')) {
      title = line.slice(2).trim();
      blocks.push({ block_type: 4, heading2: text(title) });
    } else if (/^\s*[-*] /.test(line)) {
      blocks.push({ block_type: 12, bullet: text(line.replace(/^\s*[-*] /, '')) });
    } else {
      blocks.push({ block_type: 2, text: text(line.trim()) });
    }
  }
  if (!title) throw new Error('记录文件第一行要写「# 版本 · 一句话（PR、合并提交、日期、哪个 AI）」');
  const missing = SECTIONS.filter((s) => !seen.has(s));
  if (missing.length) throw new Error(`缺少板块：${missing.join('、')}（没有的写一行「无」）`);
  return blocks;
}

async function call(method, path, body, token) {
  const res = await fetch(API + path, {
    method,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await res.json();
  if (json.code !== 0) throw new Error(`飞书接口 ${path} 出错：${json.code} ${json.msg}`);
  return json.data ?? json;
}

async function main() {
  const [file, flag] = process.argv.slice(2);
  if (!file) throw new Error('用法：node scripts/feishu-merge-log.mjs <记录.md> [--dry]');
  const blocks = [{ block_type: 22, divider: {} }, ...toBlocks(readFileSync(file, 'utf8'))];
  if (flag === '--dry') {
    console.log(JSON.stringify(blocks, null, 2));
    return;
  }
  const { FEISHU_APP_ID: appId, FEISHU_APP_SECRET: appSecret } = process.env;
  if (!appId || !appSecret) throw new Error('没有 FEISHU_APP_ID / FEISHU_APP_SECRET（云端环境设置里配好后新开会话才载入）');
  const { tenant_access_token: token } = await call('POST', '/auth/v3/tenant_access_token/internal', { app_id: appId, app_secret: appSecret });
  // 一次最多 50 块，按顺序接在文档最后
  for (let i = 0; i < blocks.length; i += 50) {
    await call('POST', `/docx/v1/documents/${MERGE_LOG_DOC}/blocks/${MERGE_LOG_DOC}/children?document_revision_id=-1`, { children: blocks.slice(i, i + 50) }, token);
  }
  console.log(`✓ 已写入飞书「主线合并记录」：${blocks.length} 块（https://vcnuaf02d9z2.feishu.cn/docx/${MERGE_LOG_DOC}）`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => {
    console.error(`✗ ${e.message}`);
    process.exit(1);
  });
}
