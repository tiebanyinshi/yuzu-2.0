// 学堂课件包的单份核对（docs/ACADEMY.md 第 6 节、docs/V830_ACADEMY_HUMANITIES.md 第 4、6 节）：写课件时随手跑，
//   npx tsx scripts/check-academy-pack.ts src/server/academy-packs/phil-01.md [更多文件…]
// 解析不过的列出行号；解析过了再报结构（课时数、每课分钟、题数与三档难度、题型分布）和内容红线。全过退出 0。

import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseCourseFile } from '../src/server/modules/academy/pack-format';

let failed = false;
for (const file of process.argv.slice(2)) {
  const { course, problems } = parseCourseFile(readFileSync(file, 'utf8'));
  if (!course) {
    failed = true;
    console.log(`✗ ${file}`);
    for (const p of problems) console.log(`  第 ${p.line} 行：${p.message}`);
    continue;
  }
  const issues: string[] = [];
  const articles = course.lessons.filter((l) => l.kind === 'article');
  const quiz = course.lessons.find((l) => l.kind === 'quiz');
  if (articles.length < 3) issues.push('图文课时少于 3 个');
  if (!quiz) issues.push('没有测验课时');
  const objective = course.questions.filter((q) => q.kind !== 'recall');
  if (quiz && objective.length < quiz.quizCount!) issues.push(`客观题 ${objective.length} 道，不够测验每次抽 ${quiz.quizCount} 题`);
  if (new Set(course.questions.map((q) => q.level)).size < 3) issues.push('题库三档难度（level=1/2/3）没有都用到');
  const text = [course.title, course.summary, ...course.lessons.map((l) => l.body), ...course.questions.map((q) => [q.stem, ...q.options, q.answerText, q.explanation].join('\n'))].join('\n');
  if (/\d+(\.\d+)?\s*元/.test(text)) issues.push('出现「数字 + 元」（用例按这个查价格；写成「1271 年，元朝建立」）');
  if (/1[3-9]\d{9}/.test(text)) issues.push('出现像手机号的数字');
  if (/希尔顿|欢朋|Hilton|Hampton/i.test(text)) issues.push('出现别家品牌');
  if (/治愈|根治|包治/.test(articles.map((l) => l.body.replace(/:::ban[\s\S]*?\n:::/g, '')).join('\n'))) issues.push('课文里有疗效承诺的词');
  // 看图块（8.3.4）：图在 media/ 里、不超过 200 KB、登记在 media/CREDITS.md
  const mediaDir = new URL('../src/server/academy-packs/media/', import.meta.url);
  const credits = existsSync(new URL('CREDITS.md', mediaDir)) ? readFileSync(new URL('CREDITS.md', mediaDir), 'utf8') : '';
  for (const m of course.lessons.flatMap((l) => [...l.body.matchAll(/^图[:：]\s*(\S+)\s*$/gm)].map((x) => x[1]!))) {
    const f = new URL(m, mediaDir);
    if (!existsSync(f)) issues.push(`图 ${m} 不在 src/server/academy-packs/media/`);
    else if (statSync(f).size > 200 * 1024) issues.push(`图 ${m} 超过 200 KB`);
    if (!credits.includes(`\`${m}\``)) issues.push(`图 ${m} 没登记在 media/CREDITS.md（文件名写成 \`${m}\`）`);
  }
  const kinds = course.questions.reduce<Record<string, number>>((m, q) => ((m[q.kind] = (m[q.kind] ?? 0) + 1), m), {});
  const minutes = course.lessons.map((l) => `${l.kind === 'quiz' ? '测验' : l.key}:${l.minutes}`).join(' ');
  console.log(
    `${issues.length ? '✗' : '✓'} ${file}  ${course.code}「${course.title}」 课时 ${minutes} · 题 ${course.questions.length}（${Object.entries(kinds)
      .map(([k, n]) => `${k} ${n}`)
      .join('、')}）`,
  );
  for (const i of issues) console.log(`  ${i}`);
  if (issues.length) failed = true;
}
process.exit(failed ? 1 : 0);
