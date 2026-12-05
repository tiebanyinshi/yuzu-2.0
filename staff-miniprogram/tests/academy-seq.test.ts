// 学堂的排序、配对题与看图块（学堂 8.3.4，员工小程序 1.9.0；src/utils/academy.ts、components/academy-seq）：
//   · 打乱、判分、配对拆分与主线学堂（src/shared/academy-markup.ts）逐个一致；
//   · 作答（排序点选、配对挑选）、答完了没有、测验能不能交、组件画的样子；
//   · 课中小测按课时打乱、看图块的图走员工小程序端口不要登录的地址。

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { AcademyQuestionKind } from '../../src/shared/academy-markup';
import { ACADEMY_MEDIA_FILE_RE, ACADEMY_MEDIA_PREFIX, academyIsCorrect, academyPresent, matchPair as sharedMatchPair, parseAcademyMarkup } from '../../src/shared/academy-markup';
import { answerReady, blockViews, CLIENT_KINDS, figureUrl, isCorrect, matchPair, presentQuestion, questionState, quizReady, seqView, setMatch, toggleOrder } from '../src/utils/academy';

const ORDER = ['淋浴洗净', '下池浸泡', '起身歇息', '补水', '更衣'];
const MATCH = ['文艺复兴｜达·芬奇', '浮世绘｜葛饰北斋', '印象派｜莫奈', '书法|王羲之'];

describe('与主线学堂一致', () => {
  it('打乱（排序、配对）：同一个种子出来的选项、右边、答案与学堂 academyPresent 一模一样', () => {
    for (let n = 2; n <= 6; n++) {
      for (let s = 0; s < 60; s++) {
        const seed = `lesson:${s}:${n}`;
        const order = { kind: 'order' as const, options: ORDER.concat(['甲', '乙']).slice(0, n), answer: Array.from({ length: n }, (_, i) => i) };
        const mine = presentQuestion(order, seed);
        const theirs = academyPresent(order, seed);
        expect([seed, mine.options, mine.answer]).toEqual([seed, theirs.options, theirs.answer]);
        const pairs = MATCH.concat(['甲｜一', '乙｜二']).slice(0, n);
        const match = { kind: 'match' as const, options: pairs, answer: Array.from({ length: n }, (_, i) => i) };
        const m = presentQuestion(match, seed);
        const t = academyPresent(match, seed);
        expect([seed, m.options, m.rights, m.answer]).toEqual([seed, t.options, t.rights, t.answer]);
      }
    }
  });

  it('打乱以后不会碰巧就是正确顺序', () => {
    for (let s = 0; s < 200; s++) {
      const p = presentQuestion({ kind: 'order', options: ORDER.slice(0, 3), answer: [0, 1, 2] }, `x${s}`);
      expect(p.answer).not.toEqual([0, 1, 2]);
    }
  });

  it('单选、多选、判断原样（不打乱）', () => {
    expect(presentQuestion({ kind: 'single', options: ['能', '不能'], answer: [1] }, 's')).toEqual({ options: ['能', '不能'], rights: [], answer: [1] });
  });

  it('判对错与学堂 academyIsCorrect 一样：排序、配对整串一模一样，别的按集合', () => {
    const cases: [AcademyQuestionKind, number[], number[]][] = [
      ['order', [2, 0, 1], [2, 0, 1]],
      ['order', [0, 2, 1], [2, 0, 1]],
      ['order', [2, 0], [2, 0, 1]],
      ['match', [1, 0, 2], [1, 0, 2]],
      ['match', [1, 2, 0], [1, 0, 2]],
      ['match', [1, -1, 2], [1, 0, 2]],
      ['multi', [2, 0], [0, 2]],
      ['multi', [0], [0, 2]],
      ['single', [1], [1]],
    ];
    for (const [kind, chosen, answer] of cases) expect([kind, chosen, isCorrect(kind, chosen, answer)]).toEqual([kind, chosen, academyIsCorrect(kind, chosen, answer)]);
  });

  it('配对一项「左｜右」：全角、半角竖线都认，与学堂 matchPair 一样', () => {
    for (const o of [...MATCH, '没有竖线', '｜只有右', '只有左｜', ' 左 | 右 ', 'a｜b｜c']) expect(matchPair(o)).toEqual(sharedMatchPair(o));
  });

  it('看图的文件名规则、地址前缀与学堂一样', () => {
    for (const name of ['great-wave.jpg', 'mona-lisa.png', 'a1.webp', 'Great-Wave.jpg', '-x.jpg', 'x.gif', 'a.jpg', '../x.jpg', 'x y.jpg']) {
      expect([name, figureUrl(`${ACADEMY_MEDIA_PREFIX}${name}`, 'https://s.example') !== '']).toEqual([name, ACADEMY_MEDIA_FILE_RE.test(name)]);
    }
  });
});

describe('作答', () => {
  it('这一版向学堂要排序、配对两种新题', () => {
    expect(CLIENT_KINDS.split(',').sort()).toEqual(['match', 'order']);
  });

  it('开卷、每日一练答题：手机上留着没确定的那一次照当时的请求体重提，新开的才带 kinds（Codex 审查 #116）', () => {
    for (const page of ['academy-quiz', 'academy-daily']) {
      const code = readFileSync(new URL(`../src/pages/${page}/index.ts`, import.meta.url), 'utf8');
      expect(code, page).toMatch(/const body = prior \? prior\.body : \{ clientKey: key,[^}]*kinds: CLIENT_KINDS/);
    }
  });

  it('排序：点一项排到最后，点已经排上的取消（后面的往前挪）', () => {
    let c: number[] = [];
    for (const k of [2, 0, 1]) c = toggleOrder(c, k);
    expect(c).toEqual([2, 0, 1]);
    expect(toggleOrder(c, 0)).toEqual([2, 1]);
    expect(toggleOrder([2, 1], 0)).toEqual([2, 1, 0]);
  });

  it('配对：左边选右边；一个右边只配一个，选给别的会从原来那项挪过来', () => {
    let c = setMatch([], 3, 0, 2);
    expect(c).toEqual([2, -1, -1]);
    c = setMatch(c, 3, 1, 0);
    expect(c).toEqual([2, 0, -1]);
    c = setMatch(c, 3, 2, 2);
    expect(c).toEqual([-1, 0, 2]);
    expect(setMatch(c, 3, 5, 1)).toEqual([-1, 0, 2]);
  });

  it('答完了没有：排序排完每一项、配对每一项都选了；单选、多选选了就算', () => {
    expect(answerReady('order', 3, [2, 0])).toBe(false);
    expect(answerReady('order', 3, [2, 0, 1])).toBe(true);
    expect(answerReady('order', 3, [2, 2, 1])).toBe(false);
    expect(answerReady('match', 3, [2, -1, 1])).toBe(false);
    expect(answerReady('match', 3, [2, 0, 1])).toBe(true);
    expect(answerReady('multi', 4, [1])).toBe(true);
    expect(answerReady('single', 2, [])).toBe(false);
  });

  it('测验每题都答完了才能交', () => {
    const qs = [
      { id: 1, kind: 'single' as const, stem: '单', options: ['甲', '乙'] },
      { id: 2, kind: 'order' as const, stem: '排', options: ['一', '二', '三'] },
      { id: 3, kind: 'match' as const, stem: '配', options: ['左一', '左二'], rights: ['右二', '右一'] },
    ];
    expect(quizReady(qs, [[0], [1, 0], [1, 0]])).toBe(false);
    expect(quizReady(qs, [[0], [1, 0, 2], [1, -1]])).toBe(false);
    expect(quizReady(qs, [[0], [1, 0, 2], [1, 0]])).toBe(true);
  });
});

describe('组件画的样子', () => {
  it('排序没亮答案：按选项列，标出排在第几；亮了：按正确先后列，排错的写自己排的', () => {
    const opts = ['下池浸泡', '起身歇息', '淋浴洗净'];
    const before = seqView('order', opts, [], [2, 0], null);
    expect(before.rows.map((r) => [r.text, r.mark])).toEqual([
      ['下池浸泡', '2'],
      ['起身歇息', ''],
      ['淋浴洗净', '1'],
    ]);
    expect(before.done).toBe(false);
    const after = seqView('order', opts, [], [2, 1, 0], [2, 0, 1]);
    expect(after.rows.map((r) => [r.mark, r.text, r.ok, r.mine])).toEqual([
      ['1', '淋浴洗净', true, '淋浴洗净'],
      ['2', '下池浸泡', false, '起身歇息'],
      ['3', '起身歇息', false, '下池浸泡'],
    ]);
  });

  it('配对没亮答案：按左边列，写选的右边；亮了：每一行写对的右边', () => {
    const lefts = ['文艺复兴', '浮世绘'];
    const rights = ['葛饰北斋', '达·芬奇'];
    const before = seqView('match', lefts, rights, [1, -1], null);
    expect(before.rows.map((r) => [r.text, r.mark, r.pick])).toEqual([
      ['文艺复兴', '达·芬奇', 1],
      ['浮世绘', '', -1],
    ]);
    const after = seqView('match', lefts, rights, [0, 1], [1, 0]);
    expect(after.rows.map((r) => [r.text, r.mark, r.ok, r.right])).toEqual([
      ['文艺复兴', '葛饰北斋', false, '达·芬奇'],
      ['浮世绘', '达·芬奇', false, '葛饰北斋'],
    ]);
  });
});

describe('课件里的排序题与看图块', () => {
  const md = [
    ':::check order',
    '泡汤的先后：',
    '- [ ] 淋浴洗净',
    '- [ ] 下池浸泡',
    '- [ ] 起身歇息',
    ':::',
    '',
    ':::figure 《神奈川冲浪里》，葛饰北斋',
    '图：great-wave.jpg',
    '说明：巨浪卷起，远处是富士山。',
    '出处：Wikimedia Commons',
    '许可：公有领域',
    ':::',
  ].join('\n');
  const blocks = parseAcademyMarkup(md).blocks;

  it('课中小测的排序题按课时打乱（同一课时每次一样），答对整串才算对', () => {
    const views = blockViews(blocks, { seed: 'lesson:7', mediaBase: 'https://sys.example' });
    const again = blockViews(blocks, { seed: 'lesson:7', mediaBase: 'https://sys.example' });
    const q = views[0]!;
    expect(q.type).toBe('question');
    if (q.type !== 'question') return;
    expect(q.q.seq).toBe(true);
    expect(again[0]).toEqual(q);
    expect(q.q.answer).toEqual(academyPresent({ kind: 'order', options: ['淋浴洗净', '下池浸泡', '起身歇息'], answer: [0, 1, 2] }, 'lesson:7:0').answer);
    // 照答案排：对；排完以前「对答案」不亮
    expect(questionState(q.q, q.q.answer.slice(0, 2), false).ready).toBe(false);
    const st = questionState(q.q, q.q.answer, true);
    expect([st.ready, st.correct, st.opts]).toEqual([true, true, []]);
    expect(questionState(q.q, q.q.answer.slice().reverse(), true).correct).toBe(false);
  });

  it('看图块的图走员工小程序端口不要登录的地址；没有门店地址或认不出的不画', () => {
    const views = blockViews(blocks, { seed: 'x', mediaBase: 'https://sys.example/trial' });
    expect(views[1]).toMatchObject({
      type: 'figure',
      src: 'https://sys.example/trial/api/staffmp/academy-media/great-wave.jpg',
      caption: '《神奈川冲浪里》，葛饰北斋',
      credit: 'Wikimedia Commons · 公有领域',
      broken: false,
    });
    expect(blockViews(blocks).map((v) => v.type)).toEqual(['question']);
    expect(figureUrl('https://evil.example/x.jpg', 'https://sys.example')).toBe('');
  });
});
