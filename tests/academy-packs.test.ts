// 汤崎学堂的内置课件包（docs/ACADEMY.md 第 6 节，PENDING_DECISIONS XT11）：每一份都能解析、结构够、守住内容红线；表格导入题的解析。不要数据库。

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseAcademyMarkup } from '../src/shared/academy-markup';
import { ACADEMY_PACK_STATE_LABELS } from '../src/shared/academy';
import { parseQuestionTable } from '../src/shared/academy-table';
import { loadPacks } from '../src/server/modules/academy/packs';

const packs = loadPacks();

describe('学堂内置课件包', () => {
  it('35 门课都能解析；十张地图引用的课都在；每门课有测验、题够抽，题库三档难度都有', () => {
    expect(packs.courses).toHaveLength(35);
    expect(Object.values(ACADEMY_PACK_STATE_LABELS)).toEqual(['还没导入', '已导入', '有新内容', '本地改过']);
    expect(packs.paths.map((p) => p.code)).toEqual([
      'new-hire',
      'front-growth',
      'bath-growth',
      'wellness-growth',
      'dining-growth',
      'safety-annual',
      'lead-growth',
      'spa-general',
      'phil-history',
      'art-history',
    ]);
    for (const c of packs.courses) {
      const quiz = c.lessons.find((l) => l.kind === 'quiz');
      expect(quiz, c.code).toBeTruthy();
      expect(c.questions.filter((q) => q.kind !== 'recall').length, c.code).toBeGreaterThanOrEqual(quiz!.quizCount!);
      expect(c.lessons.filter((l) => l.kind === 'article').length, c.code).toBeGreaterThanOrEqual(3);
      expect(new Set(c.questions.map((q) => q.level)).size, c.code).toBe(3);
      if (c.category === 'must_know') expect(c.questions.filter((q) => q.kind === 'recall').length, c.code).toBeGreaterThanOrEqual(4);
    }
  });

  it('人文素养（8.3.1–8.3.2，docs/V830_ACADEMY_HUMANITIES.md 第 4、5 节）：两门课各 8 单元 + 结业考；每课有课中小测，每单元有记忆卡、情景、时间线、对照表与开放思考题；两张地图全员必修 180 天', () => {
    const hum = packs.courses.filter((c) => c.category === 'humanities');
    const units = (p: string) => [...Array.from({ length: 8 }, (_, i) => `${p}-0${i + 1}`), `${p}-final`];
    expect(hum.map((c) => c.code)).toEqual([...units('phil'), ...units('art')]);
    for (const c of hum) {
      const final = c.code.endsWith('-final');
      const articles = c.lessons.filter((l) => l.kind === 'article');
      expect(articles, c.code).toHaveLength(3);
      for (const l of articles) {
        expect(l.minutes, `${c.code} ${l.key}`).toBeGreaterThanOrEqual(5);
        expect(l.minutes, `${c.code} ${l.key}`).toBeLessThanOrEqual(10);
        expect(l.body, `${c.code} ${l.key} 课中小测`).toContain(':::check');
        expect(l.body, `${c.code} ${l.key} 本课小结`).toContain('## 本课小结');
      }
      const body = articles.map((l) => l.body).join('\n');
      for (const block of [':::cards', ':::scenario', ':::steps', ':::table']) expect(body, `${c.code} ${block}`).toContain(block);
      // 单元测验 5 题 80 分；结业考 20 题 70 分（RW4），题库覆盖全部单元
      expect(
        c.lessons.find((l) => l.kind === 'quiz'),
        c.code,
      ).toMatchObject(final ? { quizCount: 20, quizPass: 70 } : { quizCount: 5, quizPass: 80 });
      expect(c.questions.length, c.code).toBeGreaterThanOrEqual(final ? 36 : 16);
      if (final) expect(new Set(c.questions.map((q) => q.skill)).size, c.code).toBeGreaterThanOrEqual(8);
      expect(c.questions.filter((q) => q.kind === 'recall').length, c.code).toBeGreaterThanOrEqual(2);
      expect(
        c.questions.every((q) => q.explanation || q.kind === 'recall'),
        `${c.code} 每题有解析`,
      ).toBe(true);
    }
    for (const p of ['phil', 'art']) {
      const path = packs.paths.find((x) => x.code === `${p}-history`)!;
      expect(path.courses).toEqual(units(p));
      expect(path.assign).toEqual([{ audience: 'all', required: true, dueDays: 180 }]);
    }
  });

  it('看图（8.3.4）：课件里用到的图都在 media/、都登记在 CREDITS.md、每张不超过 200 KB；media/ 里没有没用到的图', () => {
    const dir = new URL('../src/server/academy-packs/media/', import.meta.url);
    const credits = readFileSync(new URL('CREDITS.md', dir), 'utf8');
    const used = new Set(packs.courses.flatMap((c) => c.lessons.flatMap((l) => parseAcademyMarkup(l.body).blocks.flatMap((b) => (b.type === 'figure' ? [b.src.replace('/academy-media/', '')] : [])))));
    const files = readdirSync(dir).filter((f) => f !== 'CREDITS.md');
    for (const f of used) {
      expect(files, f).toContain(f);
      expect(credits, f).toContain(`\`${f}\``);
    }
    for (const f of files) {
      expect(used.has(f), `${f} 没被课件用到`).toBe(true);
      expect(statSync(new URL(f, dir)).size, f).toBeLessThanOrEqual(200 * 1024);
    }
  });

  it('内容红线：不写价格、手机号；不写别家品牌；「沽清」不写错；不承诺疗效', () => {
    const all = packs.courses
      .map((c) => [c.title, c.summary, ...c.lessons.map((l) => l.body), ...c.questions.map((q) => [q.stem, ...q.options, q.answerText, q.explanation].join('\n'))].join('\n'))
      .join('\n');
    expect(all).not.toMatch(/\d+(\.\d+)?\s*元/);
    expect(all).not.toMatch(/1[3-9]\d{9}/);
    expect(all).not.toMatch(/希尔顿|欢朋|Hilton|Hampton/i);
    // 「沽清」的错写（check:code 第 4 条不许源码里出现那两个字，这里用编码写）
    expect(all).not.toContain('\u4f30清');
    // 疗效：课文里不出现（题库的错误选项、「禁忌」卡里的反例会写到，用来教「不能这样说」）
    const lessons = packs.courses.flatMap((c) => c.lessons.map((l) => l.body.replace(/:::ban[\s\S]*?\n:::/g, ''))).join('\n');
    expect(lessons).not.toMatch(/治愈|根治|包治/);
  });
});

describe('表格导入题', () => {
  it('认表头；有选项的按答案字母认单选 / 多选，对错认判断，只有问答两列的导成问答卡；不对的标出行号', () => {
    const rows = [
      ['题型', '知识点', '题干', '选项A', '选项B', '选项C', '答案', '解析', '难度'],
      ['', '接待', '见到客人先做什么？', '微笑问候', '低头玩手机', '', 'A', '先问候', '1'],
      ['', '接待', '哪些是接待要做的？', '问候', '核对人数', '玩手机', 'A、B', '', '中'],
      ['', '安全', '酒后可以马上泡汤。', '', '', '', '错', '', '难'],
      ['', '', '客人丢了手牌怎么办？', '', '', '', '先安抚，核对后挂失补牌', '', ''],
      ['', '接待', '少了答案的单选', '甲', '乙', '', '', '', ''],
      ['', '', '', '', '', '', '', '', ''],
    ];
    const { questions, problems } = parseQuestionTable(rows, '前厅接待');
    expect(questions.map((q) => q.kind)).toEqual(['single', 'multi', 'judge', 'recall']);
    expect(questions[1]).toMatchObject({ answer: [0, 1], level: 2 });
    expect(questions[2]).toMatchObject({ options: ['对', '错'], answer: [1], level: 3 });
    expect(questions[3]).toMatchObject({ skill: '前厅接待', answerText: '先安抚，核对后挂失补牌', options: [] });
    expect(problems).toEqual([{ row: 6, message: '选择题的答案写选项字母（如 A 或 AC）' }]);
    expect(parseQuestionTable([['问题', '答案']], 'x').problems[0]!.message).toBe('表格里没有题');
    expect(parseQuestionTable([['名字', '电话']], 'x').problems[0]!.message).toContain('题干');
  });

  it('选项按字母对答案：中间空一格的整行拒绝，不往前挤；答案指向没有的选项拒绝；表头跳过字母也照字母算（Codex 审查 a69d88e）', () => {
    const head = ['题干', '选项A', '选项B', '选项C', '答案'];
    const gap = parseQuestionTable([head, ['空了 A 的题', '', '正确选项', '错误选项', 'B']], 'x');
    expect(gap.questions).toEqual([]);
    expect(gap.problems).toEqual([{ row: 2, message: '选项要从 A 开始连着填：选项A空着，后面的选项却有内容' }]);
    const beyond = parseQuestionTable([head, ['只有两个选项', '甲', '乙', '', 'C']], 'x');
    expect(beyond.problems).toEqual([{ row: 2, message: '答案里的 C 没有对应的选项' }]);
    const skipped = parseQuestionTable(
      [
        ['题干', '选项A', '选项B', '选项D', '答案'],
        ['表头少了 C', '甲', '乙', '丁', 'D'],
      ],
      'x',
    );
    expect(skipped.problems[0]!.message).toContain('选项C空着');
    const ok = parseQuestionTable([head, ['B 是对的', '甲', '乙', '丙', 'B']], 'x');
    expect(ok.questions[0]).toMatchObject({ options: ['甲', '乙', '丙'], answer: [1] });
  });

  it('超过 6 个选项（A–F）整张表拒绝；答案里有 G 以后的字母整行拒绝，不悄悄丢掉（Codex 审查 bb22802）', () => {
    const seven = parseQuestionTable(
      [
        ['题干', '选项A', '选项B', '选项C', '选项D', '选项E', '选项F', '选项G', '答案'],
        ['七个选项', '一', '二', '三', '四', '五', '六', '七', 'ACG'],
      ],
      'x',
    );
    expect(seven.questions).toEqual([]);
    expect(seven.problems).toEqual([{ row: 1, message: '一道题最多 6 个选项（A–F），表里有选项G' }]);
    const letter = parseQuestionTable(
      [
        ['题干', '选项A', '选项B', '答案'],
        ['答案写了 G', '甲', '乙', 'AG'],
      ],
      'x',
    );
    expect(letter.questions).toEqual([]);
    expect(letter.problems).toEqual([{ row: 2, message: '答案里的 G 没有对应的选项' }]);
  });
});
