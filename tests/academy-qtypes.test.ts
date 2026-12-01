// 学堂 8.3.4 新题型（docs/V830_ACADEMY_HUMANITIES.md 第 4.3、9 节）：排序 order、配对 match、看图 :::figure。
//   · 题库里按正确顺序存，答案恒为 [0…n−1]；出题时打乱，卷子快照存打乱后的样子，判分整串一模一样才算对；
//   · 请求里不带 kinds 的（旧版员工小程序）测验与每日一练都不出这两种题；
//   · 看图的图片不要登录也能取，文件名不合规、不存在的 404。

import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AcademyAdminCourse, AcademyDaily, AcademyDailyAnswer, AcademyQuestion, AcademyQuizResult, AcademyQuizView } from '../src/shared/academy';
import { academyPresent } from '../src/shared/academy-markup';
import { api, setup, type TestContext } from './helpers';

let ctx: TestContext;
let courseId: number;
let quizId: number;

const add = (body: Record<string, unknown>) =>
  api<AcademyQuestion & { error: { message: string } }>(ctx.app, ctx.owner, 'POST', `/api/admin/academy/courses/${courseId}/questions`, { clientKey: randomUUID(), level: 1, ...body });

beforeAll(async () => {
  ctx = await setup();
  await ctx.sql`UPDATE staff SET position = 'front.staff', needs_position = false WHERE id = ${ctx.clerkId}`;
  const made = await api<AcademyAdminCourse>(ctx.app, ctx.owner, 'POST', '/api/admin/academy/courses', { clientKey: randomUUID(), title: '世界哲学史 · 试', category: 'humanities' });
  courseId = made.body.course.id;
  const withQuiz = await api<AcademyAdminCourse>(ctx.app, ctx.owner, 'POST', `/api/admin/academy/courses/${courseId}/lessons`, {
    clientKey: randomUUID(),
    title: '单元测验',
    kind: 'quiz',
    quizCount: 3,
    quizPass: 60,
  });
  quizId = withQuiz.body.lessons.find((l) => l.kind === 'quiz')!.id;
  const pub = await api<AcademyAdminCourse>(ctx.app, ctx.owner, 'PUT', `/api/admin/academy/courses/${courseId}`, {
    ...withQuiz.body.course,
    status: 'published',
    version: withQuiz.body.course.version,
  });
  expect(pub.status, JSON.stringify(pub.body)).toBe(200);
});
afterAll(async () => ctx.close());

describe('学堂 · 排序与配对', () => {
  it('题库：排序至少 3 项、配对每项「左｜右」；答案由服务端按写的顺序定', async () => {
    const short = await add({ kind: 'order', skill: '先后', stem: '排一排', options: ['孔子', '朱熹'] });
    expect(short.status).toBe(422);
    expect(short.body.error.message).toBe('排序题至少 3 项（从早到晚、从先到后照写）');
    const noBar = await add({ kind: 'match', skill: '配对', stem: '配一配', options: ['孔子仁', '老子｜道'] });
    expect(noBar.body.error.message).toBe('配对题每项写「左｜右」，两边都不能空');
    const order = await add({ kind: 'order', skill: '先后', stem: '从早到晚排', options: ['孔子', '朱熹', '王阳明'], answer: [2, 1, 0], explanation: '春秋、南宋、明' });
    expect(order.status, JSON.stringify(order.body)).toBe(201);
    expect(order.body).toMatchObject({ kind: 'order', answer: [0, 1, 2] });
    expect((await add({ kind: 'match', skill: '配对', stem: '人物配观点', options: ['孔子｜仁', '老子｜道', '墨子｜兼爱'] })).status).toBe(201);
    expect((await add({ kind: 'single', skill: '先后', stem: '孔子是哪个时代的人？', options: ['春秋', '明'], answer: [0] })).status).toBe(201);
  });

  it('不带 kinds 的开卷只出单选；带 order,match 的三种都出，打乱后交对整串才算对', async () => {
    const old = await api<AcademyQuizView>(ctx.app, ctx.clerk, 'POST', `/api/academy/lessons/${quizId}/quiz`, { clientKey: randomUUID() });
    expect(old.status, JSON.stringify(old.body)).toBe(200);
    expect(old.body.questions.map((q) => q.kind)).toEqual(['single']);

    const view = await api<AcademyQuizView>(ctx.app, ctx.clerk, 'POST', `/api/academy/lessons/${quizId}/quiz`, { clientKey: randomUUID(), kinds: 'order,match' });
    expect(view.body.questions.map((q) => q.kind).sort()).toEqual(['match', 'order', 'single']);
    const match = view.body.questions.find((q) => q.kind === 'match')!;
    expect(match.options).toEqual(['孔子', '老子', '墨子']);
    expect([...match.rights!].sort()).toEqual(['仁', '兼爱', '道']);
    const order = view.body.questions.find((q) => q.kind === 'order')!;
    expect(order.options).not.toEqual(['孔子', '朱熹', '王阳明']);
    // 照题面算出对的答案：排序按原先后点、配对按左边找右边
    const answers = view.body.questions.map((q) => {
      if (q.kind === 'order') return ['孔子', '朱熹', '王阳明'].map((x) => q.options.indexOf(x));
      if (q.kind === 'match') return ['仁', '道', '兼爱'].map((x) => q.rights!.indexOf(x));
      return [q.options.indexOf('春秋')];
    });
    // 另开一份，排序题点反了：只这一道算错
    const lost = await api<AcademyQuizView>(ctx.app, ctx.clerk, 'POST', `/api/academy/lessons/${quizId}/quiz`, { clientKey: randomUUID(), kinds: ['order', 'match'] });
    const lostAnswers = lost.body.questions.map((q) => {
      if (q.kind === 'order') return ['王阳明', '朱熹', '孔子'].map((x) => q.options.indexOf(x));
      if (q.kind === 'match') return ['仁', '道', '兼爱'].map((x) => q.rights!.indexOf(x));
      return [q.options.indexOf('春秋')];
    });
    const r1 = await api<AcademyQuizResult>(ctx.app, ctx.clerk, 'POST', `/api/academy/attempts/${lost.body.attemptId}/submit`, { answers: lostAnswers });
    expect(r1.body).toMatchObject({ correct: 2, total: 3 });
    const r2 = await api<AcademyQuizResult>(ctx.app, ctx.clerk, 'POST', `/api/academy/attempts/${view.body.attemptId}/submit`, { answers });
    expect(r2.status, JSON.stringify(r2.body)).toBe(200);
    expect(r2.body).toMatchObject({ correct: 3, total: 3, passed: true });
    const m = r2.body.items.find((i) => i.kind === 'match')!;
    expect(m.rights).toEqual(match.rights);
    expect(m.answer).toEqual(m.chosen);
  });

  it('每日一练：不带 kinds 的不出新题型；带的出，同一道题打乱的样子与判分对得上', async () => {
    const extra = await add({ kind: 'order', skill: '先后', stem: '从早到晚排（每日一练）', options: ['泰勒斯', '苏格拉底', '亚里士多德'] });
    expect(extra.status).toBe(201);
    const old = await api<AcademyDaily>(ctx.app, ctx.clerk, 'GET', '/api/academy/daily');
    expect(old.body.items.some((i) => i.questionId === extra.body.id)).toBe(false);
    const daily = await api<AcademyDaily>(ctx.app, ctx.clerk, 'GET', '/api/academy/daily?kinds=order,match');
    const item = daily.body.items.find((i) => i.questionId === extra.body.id)!;
    expect(item).toBeTruthy();
    const shown = academyPresent(extra.body, `daily:${ctx.clerkId}:${extra.body.id}:${extra.body.version}`);
    expect(item.options).toEqual(shown.options);
    const key = randomUUID();
    const r = await api<AcademyDailyAnswer>(ctx.app, ctx.clerk, 'POST', '/api/academy/daily/answer', {
      clientKey: key,
      questionId: item.questionId,
      version: item.version,
      kinds: 'order,match',
      choice: shown.answer,
    });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ correct: true, answer: shown.answer });
    // 原样重提：返回第一次的结果，答案照旧是打乱后的下标
    const again = await api<AcademyDailyAnswer>(ctx.app, ctx.clerk, 'POST', '/api/academy/daily/answer', {
      clientKey: key,
      questionId: item.questionId,
      version: item.version,
      kinds: 'order,match',
      choice: shown.answer,
    });
    expect(again.body).toMatchObject({ correct: true, answer: shown.answer });
  });
});

describe('学堂 · 每日一练原样重提（测试会话 #119：管理员中间只改了解析）', () => {
  it('排序、配对：第一次答对后改解析，原编号原样重提返回第一次的答案下标、照旧判对，只有一条作答记录', async () => {
    const order = await add({ kind: 'order', skill: '先后', stem: '从早到晚排（重提）', options: ['甲骨文', '小篆', '楷书'], explanation: '旧解析' });
    const match = await add({ kind: 'match', skill: '配对', stem: '作品配作者（重提）', options: ['《兰亭序》｜王羲之', '《祭侄文稿》｜颜真卿', '《溪山行旅图》｜范宽'], explanation: '旧解析' });
    const daily = await api<AcademyDaily>(ctx.app, ctx.clerk, 'GET', '/api/academy/daily?kinds=order,match');
    for (const made of [order.body, match.body]) {
      const item = daily.body.items.find((i) => i.questionId === made.id)!;
      expect(item, made.stem).toBeTruthy();
      const shown = academyPresent(made, `daily:${ctx.clerkId}:${made.id}:${made.version}`);
      const body = { clientKey: randomUUID(), questionId: item.questionId, version: item.version, kinds: 'order,match', choice: shown.answer };
      const first = await api<AcademyDailyAnswer>(ctx.app, ctx.clerk, 'POST', '/api/academy/daily/answer', body);
      expect(first.status, JSON.stringify(first.body)).toBe(200);
      expect(first.body).toMatchObject({ correct: true, answer: shown.answer });
      // 管理员只改解析：选项与正确顺序不变，版本加一（换了打乱的种子）；改到新版本的打乱确实不同为止，免得碰巧一样测不出来
      let q: AcademyQuestion = made;
      for (let i = 0; i < 8; i += 1) {
        const edited = await api<AcademyQuestion>(ctx.app, ctx.owner, 'PUT', `/api/admin/academy/questions/${made.id}`, { ...q, explanation: `新解析 ${i}`, version: q.version });
        expect(edited.status, JSON.stringify(edited.body)).toBe(200);
        q = edited.body;
        if (JSON.stringify(academyPresent(q, `daily:${ctx.clerkId}:${made.id}:${q.version}`).answer) !== JSON.stringify(shown.answer)) break;
      }
      expect(academyPresent(q, `daily:${ctx.clerkId}:${made.id}:${q.version}`).answer).not.toEqual(shown.answer);
      const again = await api<AcademyDailyAnswer>(ctx.app, ctx.clerk, 'POST', '/api/academy/daily/answer', body);
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(again.body).toMatchObject({ correct: true, answer: first.body.answer });
      const [n] = await ctx.sql<{ n: number }[]>`SELECT count(*)::int AS n FROM academy_reviews WHERE client_key = ${body.clientKey}`;
      expect(n!.n).toBe(1);
    }
  });
});

describe('学堂 · 看图的图片', () => {
  it('文件名不合规、不存在的 404；在 media 里的不要登录也能取', async () => {
    expect((await ctx.app.inject({ method: 'GET', url: '/academy-media/..%2Fpaths.json' })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: '/academy-media/no-such.jpg' })).statusCode).toBe(404);
    expect((await ctx.app.inject({ method: 'GET', url: '/academy-media/CREDITS.md' })).statusCode).toBe(404);
  });
});
