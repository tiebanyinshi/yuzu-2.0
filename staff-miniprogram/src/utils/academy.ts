// 汤崎学堂（员工小程序线 F，docs/STAFF_MP.md 第 2.3、5.3 节）：内容、规则、学分都归主线的学堂（docs/ACADEMY.md），
// 员工小程序端口把学堂的员工端接口原样挂上（/api/staffmp/academy/…）。这里只有调接口与把回包变成页面要画的样子：
//   · 课件的块由门店系统用学堂自己的解析解析好了带回来（StaffMpAcademyLesson.blocks），这里只把 **加粗** 切开、加上作答的样子；
//   · 文字（分类、课时种类、等级）与学堂的一样，tests/academy.test.ts 核对两边一字不差。

import type {
  AcademyAssigned,
  AcademyCategory,
  AcademyCertificate,
  AcademyCoachItem,
  AcademyCompletion,
  AcademyCourseDetail,
  AcademyCourseSummary,
  AcademyDaily,
  AcademyDailyAnswer,
  AcademyHome,
  AcademyLessonKind,
  AcademyLessonSummary,
  AcademyMastery,
  AcademyMe,
  AcademyMeDetail,
  AcademyPathDetail,
  AcademyPathSummary,
  AcademyQuizResult,
  AcademyQuizView,
  AcademyRank,
  AcademyRankBoard,
  AcademyRankPeriod,
  AcademyRankRow,
  AcademyRankScope,
  AcademySignoff,
  AcademyTutorAnswer,
  AcademyTutorView,
} from '../../../src/shared/academy';
import type { AcademyBlock, AcademyQuestionKind } from '../../../src/shared/academy-markup';
import type { StaffMpAcademyLesson } from '../../../src/shared/staffmp';
import { call } from './api';

// ── 接口（员工小程序端口上的 /api/staffmp/academy/…）──

/**
 * 这一版能做的新题型（学堂 8.3.4：排序 order、配对 match）。开卷、每日一练取题与答题、取课时都带上，学堂才出这两种题；
 * 不带的（1.9.0 以前的版本）学堂不出，课中小测里这两种块也不给
 */
export const CLIENT_KINDS = 'order,match';

export const loadAcademyHome = () => call<AcademyHome>('GET', '/academy/home');
export const loadDaily = () => call<AcademyDaily>('GET', `/academy/daily?kinds=${CLIENT_KINDS}`);
export const loadCourses = (category: AcademyCategory | '') => call<AcademyCourseSummary[]>('GET', `/academy/courses${category ? `?category=${category}` : ''}`);
export const searchCourses = (q: string) => call<AcademyCourseSummary[]>('GET', `/academy/courses?q=${encodeURIComponent(q)}`);
export const loadCourse = (id: number) => call<AcademyCourseDetail>('GET', `/academy/courses/${id}`);
export const loadPath = (id: number) => call<AcademyPathDetail>('GET', `/academy/paths/${id}`);
export const loadLesson = (id: number) => call<StaffMpAcademyLesson>('GET', `/academy/lessons/${id}?kinds=${CLIENT_KINDS}`);
export const pingLesson = (id: number, seconds: number) => call<{ added: number }>('POST', `/academy/lessons/${id}/ping`, { seconds });
export const loadQuizResult = (attemptId: number) => call<AcademyQuizResult>('GET', `/academy/attempts/${attemptId}`);
// 第二版：我的（证书、掌握度）、榜单、课程评分、问柚子、带教签核
export const loadAcademyMe = () => call<AcademyMeDetail>('GET', '/academy/me');
export const loadRank = (q: { board: AcademyRankBoard; period: AcademyRankPeriod; scope: AcademyRankScope }) =>
  call<AcademyRank>('GET', `/academy/rank?board=${q.board}&period=${q.period}&scope=${q.scope}`);
/** 课程评分：学完了才能评；同一门课再评一次是改成新的（覆盖），原样重发不会多一条 */
export const rateCourse = (courseId: number, rating: number, comment: string) => call<{ rating: number; comment: string }>('POST', `/academy/courses/${courseId}/feedback`, { rating, comment });
export const loadTutor = (courseId: number) => call<AcademyTutorView>('GET', `/academy/courses/${courseId}/tutor`);
export const loadCoachQueue = () => call<AcademyCoachItem[]>('GET', '/academy/coach');

/** 学习时长一次最多报几秒（学堂那边封顶 600 秒，这里每 30 秒报一次） */
export const PING_SECONDS = 30;

// ── 文字（与 src/shared/academy.ts 一样）──

export const CATEGORY_LABELS: Record<AcademyCategory, string> = {
  culture: '汤崎之道',
  must_know: '应知应会',
  industry: '行业通识',
  skill: '岗位技能',
  system: '系统小课堂',
  safety: '安全',
  management: '管理',
  humanities: '人文素养',
};

export const KIND_LABELS: Record<AcademyLessonKind, string> = { article: '图文课件', file: '视频 / 文件', quiz: '测验', practical: '实操签核' };

/** 汤主题的六级（学堂 XT05）：学分到了门槛就升级 */
export const LEVELS: readonly { level: number; title: string; min: number }[] = [
  { level: 1, title: '初试水温', min: 0 },
  { level: 2, title: '温汤渐暖', min: 60 },
  { level: 3, title: '汤中好手', min: 150 },
  { level: 4, title: '独当一面', min: 300 },
  { level: 5, title: '汤崎匠人', min: 500 },
  { level: 6, title: '一代宗师', min: 800 },
];

/** 问答卡自评的四档（FSRS 的 1–4） */
export const GRADES: readonly { grade: 1 | 2 | 3 | 4; label: string }[] = [
  { grade: 1, label: '忘了' },
  { grade: 2, label: '模糊' },
  { grade: 3, label: '记得' },
  { grade: 4, label: '很熟' },
];

const monthDay = (date: string) => `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8, 10))} 日`;

// ── 首页 ──

export interface LevelView {
  title: string;
  credits: string;
  /** 离下一级还差多少（满级写「已满级」） */
  next: string;
  /** 这一级里走了百分之几（0–100） */
  pct: number;
  minutes: string;
}

export function levelView(me: AcademyMe): LevelView {
  const pct = me.nextLevel ? Math.max(0, Math.min(100, Math.round(((me.credits - me.level.min) / (me.nextLevel.min - me.level.min)) * 100))) : 100;
  return {
    title: `LV${me.level.level} · ${me.level.title}`,
    credits: `${me.credits} 学分`,
    next: me.nextLevel ? `再 ${me.nextLevel.min - me.credits} 分升「${me.nextLevel.title}」` : '已满级',
    pct,
    minutes: `本月学了 ${Math.round(me.monthSeconds / 60)} 分钟`,
  };
}

export interface AssignedRow {
  key: string;
  kind: 'path' | 'course';
  id: number;
  title: string;
  sub: string;
  required: boolean;
  overdue: boolean;
  completed: boolean;
}

/** 我的必修 / 推荐：完成到哪、什么时候截止（逾期的标出来），学完的排后面 */
export function assignedRows(list: readonly AcademyAssigned[]): AssignedRow[] {
  const rows = list.map((a) => {
    const progress = a.completed ? '已学完' : `完成 ${a.done}/${a.total}`;
    const due = a.dueOn && !a.completed ? ` · ${monthDay(a.dueOn)}${a.overdue ? '已过截止' : '截止'}` : '';
    return {
      key: `${a.kind}-${a.id}`,
      kind: a.kind,
      id: a.id,
      title: a.title,
      sub: `${a.kind === 'path' ? '学习地图' : '课程'} · ${progress}${due}`,
      required: a.required,
      overdue: a.overdue && !a.completed,
      completed: a.completed,
    };
  });
  return rows.filter((r) => !r.completed).concat(rows.filter((r) => r.completed));
}

export interface PathRow {
  id: number;
  title: string;
  sub: string;
  done: boolean;
}

export function pathRow(p: AcademyPathSummary): PathRow {
  const done = p.courseCount > 0 && p.doneCount >= p.courseCount;
  return { id: p.id, title: p.title, sub: `${p.courseCount} 个阶段 · ${done ? '已学完' : `完成 ${p.doneCount}/${p.courseCount}`} · ${p.credits} 学分`, done };
}

export interface CategoryRow {
  category: AcademyCategory;
  label: string;
  sub: string;
}

export function categoryRows(list: AcademyHome['categories']): CategoryRow[] {
  return list.filter((c) => c.count > 0).map((c) => ({ category: c.category, label: CATEGORY_LABELS[c.category] ?? c.category, sub: `${c.count} 门课` }));
}

export function dailyLine(d: Pick<AcademyDaily, 'doneToday' | 'target' | 'streak'>): string {
  const today = d.doneToday >= d.target ? '今天做完了' : `今天 ${d.doneToday}/${d.target}`;
  return d.streak > 0 ? `${today} · 连续 ${d.streak} 天` : today;
}

// ── 课程与课时 ──

export interface CourseRow {
  id: number;
  title: string;
  sub: string;
  progress: string;
  done: boolean;
}

export function courseRow(c: AcademyCourseSummary): CourseRow {
  const done = c.lessonCount > 0 && c.doneCount >= c.lessonCount;
  return {
    id: c.id,
    title: c.title,
    sub: `${CATEGORY_LABELS[c.category] ?? ''} · ${c.lessonCount} 节 · 约 ${c.minutes} 分钟 · ${c.credits} 学分`,
    progress: done ? '已学完' : c.doneCount > 0 ? `已学 ${c.doneCount}/${c.lessonCount}` : '',
    done,
  };
}

export interface LessonRow {
  id: number;
  title: string;
  sub: string;
  state: string;
  done: boolean;
}

const STATE_LABELS = { todo: '', started: '学过一点', done: '已完成' } as const;

export function lessonRow(l: AcademyLessonSummary): LessonRow {
  const what = l.kind === 'quiz' && l.quiz ? `测验 · 每次 ${l.quiz.count} 题、${l.quiz.pass} 分及格` : `${KIND_LABELS[l.kind]} · 约 ${l.minutes} 分钟`;
  return { id: l.id, title: `${l.seq}. ${l.title}`, sub: `${what} · ${l.credits} 学分`, state: STATE_LABELS[l.state], done: l.state === 'done' };
}

/** 学完一个课时（或测验及格）以后给人看的一句：几分、这门课 / 哪张地图学完了、升级了 */
export function completionText(c: AcademyCompletion | null): string {
  if (!c) return '';
  const parts = [c.credits > 0 ? `+${c.credits} 学分` : '这一节以前学完过，不再加学分'];
  if (c.courseCompleted) parts.push('这门课学完了');
  for (const p of c.pathsCompleted) parts.push(`学完了「${p.title}」${p.certNo ? `，证书 ${p.certNo}` : ''}`);
  if (c.levelUp) parts.push(`升到 LV${c.levelUp.level}「${c.levelUp.title}」`);
  return parts.join('；');
}

// ── 课件的块 ──

export interface Seg {
  text: string;
  bold: boolean;
}

/** 正文里的 **加粗** 切成一段段（与学堂网页的 splitBold 同一个写法） */
export function segs(text: string): Seg[] {
  const out: Seg[] = [];
  const re = /\*\*(.+?)\*\*/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m.index > last) out.push({ text: text.slice(last, m.index), bold: false });
    out.push({ text: m[1]!, bold: true });
    last = m.index + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), bold: false });
  return out;
}

export interface QuestionView {
  kind: AcademyQuestionKind;
  stem: string;
  /** 排序题打乱过；配对题是左边 */
  options: string[];
  /** 配对题：打乱后的右边；别的题空着 */
  rights: string[];
  /** 排序、配对是打乱后的下标串 */
  answer: number[];
  answerText: string;
  explanation: string;
  multi: boolean;
  /** 排序、配对（用 academy-seq 组件画） */
  seq: boolean;
}

export type BlockView =
  | { i: number; type: 'heading'; text: string }
  | { i: number; type: 'paragraph'; segs: Seg[] }
  | { i: number; type: 'list'; ordered: boolean; items: Seg[][] }
  | { i: number; type: 'quote'; segs: Seg[] }
  | { i: number; type: 'callout'; tone: 'tip' | 'warn' | 'ban'; title: string; lines: { segs: Seg[]; bullet: boolean }[] }
  | { i: number; type: 'steps'; title: string; steps: { no: number; title: string; detail: string }[] }
  | { i: number; type: 'cards'; title: string; cards: { front: string; back: string; flipped: boolean }[] }
  | { i: number; type: 'table'; title: string; head: string[]; rows: string[][] }
  | { i: number; type: 'scenario'; title: string; situation: string; options: { text: string; feedback: string; best: boolean }[]; picked: number }
  | { i: number; type: 'question'; check: boolean; q: QuestionView; st: QuestionState }
  | { i: number; type: 'figure'; src: string; alt: string; caption: string; credit: string; broken: boolean };

/** 课中小测的作答：选了哪几个、亮出答案没有（亮出以后对不对、每个选项的样子） */
export interface QuestionState {
  chosen: number[];
  /** 答完了没有（多选选了、排序排完、配对选全）：「对答案」按它亮 */
  ready: boolean;
  revealed: boolean;
  correct: boolean | null;
  opts: OptionView[];
}

export function questionState(q: QuestionView, chosen: number[], revealed: boolean): QuestionState {
  return {
    chosen,
    ready: answerReady(q.kind, q.options.length, chosen),
    revealed,
    correct: revealed && q.kind !== 'recall' ? isCorrect(q.kind, chosen, q.answer) : null,
    // 排序、配对由 academy-seq 组件按 chosen 画
    opts: q.seq ? [] : optionViews(q.options, chosen, revealed ? q.answer : null),
  };
}

const CALLOUT_TITLES = { tip: '要点', warn: '注意', ban: '禁忌' } as const;

function questionView(q: { kind: AcademyQuestionKind; stem: string; options: string[]; answer: number[]; answerText: string; explanation: string }, seed: string): QuestionView {
  // 课中小测的排序、配对：块里按正确顺序存，页面自己打乱（与学堂 academyPresent 同一个打乱法）
  const p = presentQuestion(q, seed);
  return {
    kind: q.kind,
    stem: q.stem,
    options: p.options,
    rights: p.rights,
    answer: p.answer,
    answerText: q.answerText,
    explanation: q.explanation,
    multi: q.kind === 'multi',
    seq: isSeqKind(q.kind),
  };
}

/**
 * 课件的块 → 页面要画的样子。「:::question」是题库题（进测验、每日一练），学堂网页的课件页不画，这里也不画、不算课中小测；
 * 课中小测只有「:::check」
 */
export function blockViews(blocks: readonly AcademyBlock[], opts: { seed?: string; mediaBase?: string } = {}): BlockView[] {
  const out: BlockView[] = [];
  // i 是在画出来的这一串里的位置（页面按它改某一块：blocks[i]）
  blocks.forEach((b, n) => {
    const v = blockView(b, out.length, `${opts.seed ?? ''}:${n}`, opts.mediaBase ?? '');
    if (v) out.push(v);
  });
  return out;
}

function blockView(b: AcademyBlock, i: number, seed: string, mediaBase: string): BlockView | null {
  switch (b.type) {
    case 'heading':
      return { i, type: 'heading', text: b.text };
    case 'paragraph':
      return { i, type: 'paragraph', segs: segs(b.text) };
    case 'list':
      return { i, type: 'list', ordered: b.ordered, items: b.items.map(segs) };
    case 'quote':
      return { i, type: 'quote', segs: segs(b.text) };
    case 'callout':
      return { i, type: 'callout', tone: b.tone, title: b.title || CALLOUT_TITLES[b.tone], lines: b.lines.map((l) => ({ segs: segs(l.text), bullet: l.bullet })) };
    case 'steps':
      return { i, type: 'steps', title: b.title, steps: b.steps.map((s, n) => ({ no: n + 1, title: s.title, detail: s.detail })) };
    case 'cards':
      return { i, type: 'cards', title: b.title, cards: b.cards.map((c) => ({ front: c.front, back: c.back, flipped: false })) };
    case 'table':
      return { i, type: 'table', title: b.title, head: b.head, rows: b.rows };
    case 'scenario':
      return { i, type: 'scenario', title: b.title, situation: b.situation, options: b.options, picked: -1 };
    case 'check': {
      const q = questionView(b.question, seed);
      return { i, type: 'question', check: true, q, st: questionState(q, [], false) };
    }
    case 'question':
      return null;
    // 看图（8.3.4，1.9.0）：图从员工小程序端口不要登录的地址取（<image> 带不了令牌）；认不出的地址不画
    case 'figure': {
      const src = figureUrl(b.src, mediaBase);
      return src ? { i, type: 'figure', src, alt: b.alt, caption: b.caption, credit: [b.credit, b.license].filter(Boolean).join(' · '), broken: false } : null;
    }
  }
}

/** 课中小测还有几道没答（学堂第 4 节：图文课件读到最后、课中小测答过才算学完；没答完不给点「学完了」） */
export function unansweredCount(views: readonly BlockView[]): number {
  return views.filter((v) => v.type === 'question' && !v.st.revealed).length;
}

// ── 作答（课中小测、测验、每日一练共用）──

/** 点一个选项：单选、判断换成这一个；多选加上或去掉 */
export function toggleChoice(chosen: readonly number[], option: number, multi: boolean): number[] {
  if (!multi) return [option];
  return chosen.indexOf(option) >= 0 ? chosen.filter((c) => c !== option) : chosen.concat(option).sort((a, b) => a - b);
}

export function sameChoice(a: readonly number[], b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  const x = a.slice().sort((m, n) => m - n);
  const y = b.slice().sort((m, n) => m - n);
  return x.every((v, k) => v === y[k]);
}

export interface OptionView {
  text: string;
  /** 选中没有；交了以后：对的、选错的 */
  chosen: boolean;
  right: boolean;
  wrong: boolean;
}

/** 选项的样子：没交的只标选中；交了的标出对的与选错的 */
export function optionViews(options: readonly string[], chosen: readonly number[], answer: readonly number[] | null): OptionView[] {
  return options.map((text, k) => {
    const isChosen = chosen.indexOf(k) >= 0;
    const isAnswer = !!answer && answer.indexOf(k) >= 0;
    return { text, chosen: isChosen, right: !!answer && isAnswer, wrong: !!answer && isChosen && !isAnswer };
  });
}

/** 测验：每题都答完了才能交（排序要排完每一项，配对左边每一项都要选） */
export function quizReady(questions: readonly AcademyQuizView['questions'][number][], answers: readonly (readonly number[])[]): boolean {
  return questions.length > 0 && questions.every((q, k) => answerReady(q.kind, q.options.length, answers[k] ?? []));
}

// ── 排序、配对（学堂 8.3.4，员工小程序 1.9.0；docs/V830_ACADEMY_HUMANITIES.md 第 9 节）──
// 排序：交上来的是选项下标按先后排的整串；配对：第 i 个是左边第 i 项选的右边下标。整串一模一样才算对。

export const isSeqKind = (kind: AcademyQuestionKind): boolean => kind === 'order' || kind === 'match';

/** 判对错：排序、配对整串一模一样；单选、多选、判断按选中的集合（与学堂 academyIsCorrect 一样） */
export function isCorrect(kind: AcademyQuestionKind, chosen: readonly number[], answer: readonly number[]): boolean {
  if (isSeqKind(kind)) return chosen.length === answer.length && chosen.every((v, i) => v === answer[i]);
  return sameChoice(chosen, answer);
}

/** 答完了没有：排序排完每一项（不重复），配对左边每一项都选了；别的题选了就算 */
export function answerReady(kind: AcademyQuestionKind, n: number, chosen: readonly number[]): boolean {
  if (kind === 'order') return chosen.length === n && new Set(chosen).size === n;
  if (kind === 'match') return chosen.length === n && chosen.every((c) => c >= 0);
  return chosen.length > 0;
}

/** 排序：点一项排到最后；点已经排上的取消它（后面的往前挪） */
export function toggleOrder(chosen: readonly number[], k: number): number[] {
  return chosen.indexOf(k) >= 0 ? chosen.filter((c) => c !== k) : chosen.concat(k);
}

/** 配对：左边第 left 项选右边第 right 项；一个右边只配一个，原来配给别的左边的清掉（没选的是 -1） */
export function setMatch(chosen: readonly number[], n: number, left: number, right: number): number[] {
  const out = Array.from({ length: n }, (_, i) => (chosen[i] === undefined || chosen[i] === right ? -1 : chosen[i]!));
  if (left >= 0 && left < n) out[left] = right;
  return out;
}

/** 配对题的一项「左｜右」（全角、半角竖线都认，只分第一根；与学堂 matchPair 一样） */
export function matchPair(option: string): { left: string; right: string } | null {
  const m = /^(.*?)[｜|](.*)$/.exec(option);
  if (!m) return null;
  const left = m[1]!.trim();
  const right = m[2]!.trim();
  return left && right ? { left, right } : null;
}

/** 打乱用的伪随机：与学堂 academy-markup 的 seededOrder 逐步一样（tests/academy-seq.test.ts 核对） */
function seededOrder(n: number, seed: string): number[] {
  let h = 2166136261;
  for (const ch of seed) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  const idx = Array.from({ length: n }, (_, i) => i);
  for (let i = n - 1; i > 0; i -= 1) {
    h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909);
    const j = (h >>> 0) % (i + 1);
    const t = idx[i]!;
    idx[i] = idx[j]!;
    idx[j] = t;
  }
  // 打乱后碰巧就是正确顺序：挪一位（不然一眼就是答案）
  if (n > 1 && idx.every((v, i) => v === i)) idx.push(idx.shift()!);
  return idx;
}

/** 课中小测（check 块）作答时的样子：排序打乱选项，配对左边照原样、右边打乱；answer 换成打乱后的下标。别的题原样 */
export function presentQuestion(q: { kind: AcademyQuestionKind; options: readonly string[]; answer: readonly number[] }, seed: string): { options: string[]; rights: string[]; answer: number[] } {
  if (q.kind === 'order') {
    const order = seededOrder(q.options.length, seed);
    return { options: order.map((i) => q.options[i]!), rights: [], answer: q.options.map((_, i) => order.indexOf(i)) };
  }
  if (q.kind === 'match') {
    const pairs = q.options.map((o) => matchPair(o) ?? { left: o, right: '' });
    const order = seededOrder(pairs.length, seed);
    return { options: pairs.map((p) => p.left), rights: order.map((i) => pairs[i]!.right), answer: pairs.map((_, i) => order.indexOf(i)) };
  }
  return { options: q.options.slice(), rights: [], answer: q.answer.slice() };
}

/** academy-seq 组件画的一行 */
export interface SeqRow {
  k: number;
  /** 排序：这一项；配对：左边 */
  text: string;
  /** 排序：排在第几（没排的空着）；配对：选的右边 */
  mark: string;
  /** 配对：选了右边第几项（没选 -1，picker 用） */
  pick: number;
  /** 亮出答案以后：对不对；配对该配哪一项；排序这一位自己排的是哪一项（text 是对的那一项） */
  ok: boolean;
  right: string;
  mine: string;
}

export interface SeqView {
  order: boolean;
  revealed: boolean;
  rows: SeqRow[];
  /** 答完了没有 */
  done: boolean;
}

/**
 * 排序、配对的样子。没亮答案：排序按选项列、标出排在第几，配对按左边列、写选的右边；
 * 亮了答案：排序按正确的先后列（每一位写对的那一项与自己排的），配对每一行写对的右边
 */
export function seqView(kind: AcademyQuestionKind, options: readonly string[], rights: readonly string[], chosen: readonly number[], answer: readonly number[] | null): SeqView {
  const n = options.length;
  const done = answerReady(kind, n, chosen);
  if (kind === 'order') {
    if (!answer)
      return {
        order: true,
        revealed: false,
        done,
        rows: options.map((text, k) => ({ k, text, mark: chosen.indexOf(k) >= 0 ? String(chosen.indexOf(k) + 1) : '', pick: -1, ok: false, right: '', mine: '' })),
      };
    return {
      order: true,
      revealed: true,
      done,
      rows: answer.map((a, p) => ({
        k: p,
        text: options[a] ?? '',
        mark: String(p + 1),
        pick: -1,
        ok: chosen[p] === a,
        right: '',
        mine: chosen[p] === undefined ? '没排' : (options[chosen[p]!] ?? ''),
      })),
    };
  }
  return {
    order: false,
    revealed: !!answer,
    done,
    rows: options.map((text, k) => {
      const pick = chosen[k] ?? -1;
      return { k, text, mark: pick >= 0 ? (rights[pick] ?? '') : '', pick, ok: !!answer && pick === answer[k], right: answer ? (rights[answer[k]!] ?? '') : '', mine: '' };
    }),
  };
}

/** 看图块的图：门店系统上的 /academy-media/<文件名> → 员工小程序端口不要登录的地址（与学堂 ACADEMY_MEDIA_PREFIX、ACADEMY_MEDIA_FILE_RE 一样） */
const MEDIA_PREFIX = '/academy-media/';
const MEDIA_FILE = /^[a-z0-9][a-z0-9-]{1,60}\.(jpg|png|webp)$/;
export function figureUrl(src: string, base: string): string {
  if (!base || !src.startsWith(MEDIA_PREFIX)) return '';
  const name = src.slice(MEDIA_PREFIX.length);
  return MEDIA_FILE.test(name) ? `${base}/api/staffmp/academy-media/${name}` : '';
}

export function quizResultLine(r: Pick<AcademyQuizResult, 'score' | 'passed' | 'passPct' | 'correct' | 'total'>): string {
  return `${r.score} 分 · 答对 ${r.correct}/${r.total} · ${r.passed ? '及格了' : `${r.passPct} 分及格，再来一次`}`;
}

export function dailyAnswerLine(a: Pick<AcademyDailyAnswer, 'correct' | 'dueOn'>, today: string): string {
  const head = a.correct === null ? '记下了' : a.correct ? '答对了' : '答错了';
  return `${head} · ${a.dueOn <= today ? '今天还会再出' : `${monthDay(a.dueOn)}再复习`}`;
}

// ── 第二版：我的、榜单、问柚子、带教签核 ──

/** 掌握度三档（与学堂 academy-algo 的 MASTERY_STATUS_LABELS 一样） */
export const MASTERY_LABELS: Record<AcademyMastery['status'], string> = { mastered: '已掌握', learning: '学习中', weak: '薄弱' };

export interface CertRow {
  id: number;
  title: string;
  sub: string;
  state: 'valid' | 'expired' | 'revoked';
  stateText: string;
}

/** 一张证书：证书号、发证日、到期日；过期、撤销的写清楚 */
export function certRow(c: AcademyCertificate): CertRow {
  const state = c.revoked ? 'revoked' : c.expired ? 'expired' : 'valid';
  return {
    id: c.id,
    title: c.title,
    sub: `证书 ${c.certNo} · ${monthDayYear(c.issuedOn)}发${c.expiresOn ? ` · ${monthDayYear(c.expiresOn)}到期` : ' · 长期有效'}`,
    state,
    stateText: state === 'revoked' ? `已撤销${c.revokeReason ? `：${c.revokeReason}` : ''}` : state === 'expired' ? '已过期' : '有效',
  };
}
const monthDayYear = (date: string) => `${date.slice(0, 4)} 年 ${monthDay(date)}`;

export interface MasteryRow {
  skill: string;
  pct: number;
  status: AcademyMastery['status'];
  label: string;
  sub: string;
}

/** 一项技能的掌握度：薄弱的在前（学堂已经按掌握度从低到高排好） */
export function masteryRow(m: AcademyMastery): MasteryRow {
  return { skill: m.skill, pct: Math.round(m.pKnown * 100), status: m.status, label: MASTERY_LABELS[m.status], sub: `答了 ${m.attempts} 次 · 对了 ${m.correct} 次` };
}

export interface RankRowView {
  key: string;
  rank: number;
  name: string;
  sub: string;
  value: string;
  me: boolean;
}

/** 榜单一行：学分榜写学分、时长榜写分钟 */
export function rankRow(r: AcademyRankRow, board: AcademyRankBoard, myId: number): RankRowView {
  return {
    key: `${r.rank}-${r.staffId}`,
    rank: r.rank,
    name: r.name,
    sub: [r.departmentName, r.storeName].filter(Boolean).join(' · '),
    value: board === 'credits' ? `${r.value} 学分` : `${r.value} 分钟`,
    me: r.staffId === myId,
  };
}

export interface TutorRow {
  id: number;
  question: string;
  answer: string;
  sources: string;
  status: AcademyTutorAnswer['status'];
  time: string;
}

/** 问柚子的一问一答：在想的、没答出来的、门店没配的写清楚 */
export function tutorRow(a: AcademyTutorAnswer): TutorRow {
  const answer =
    a.status === 'done' ? (a.answer ?? '') : a.status === 'answering' ? '柚子在想……' : a.status === 'unconfigured' ? '门店还没开通问柚子' : `没答出来${a.error ? `：${a.error}` : ''}，换个说法再问`;
  return { id: a.id, question: a.question, answer, sources: a.sources.length ? `出自：${a.sources.map((x) => x.title).join('、')}` : '', status: a.status, time: a.createdAt };
}

/** 问柚子的模式与今天的次数 */
export function tutorLine(v: Pick<AcademyTutorView, 'usedToday' | 'limit' | 'mode'>): string {
  if (v.mode === 'off') return '门店还没开通问柚子（要先在后台配好模型服务）';
  return `今天问了 ${v.usedToday}/${v.limit} 次${v.mode === 'mock' ? ' · 模拟回答' : ''}`;
}

export interface CoachRow {
  key: string;
  staffId: number;
  lessonId: number;
  name: string;
  title: string;
  sub: string;
  last: string;
}

/** 带教待签的一项：谁、哪门课的哪个实操、上一次签了什么 */
export function coachRow(c: AcademyCoachItem): CoachRow {
  return {
    key: `${c.staffId}-${c.lessonId}`,
    staffId: c.staffId,
    lessonId: c.lessonId,
    name: c.name,
    title: c.lessonTitle,
    sub: [c.departmentName, c.courseTitle, `${c.items.length} 项`].filter(Boolean).join(' · '),
    last: c.last ? `上次 ${c.last.signedByName} 签了「${c.last.result === 'pass' ? '通过' : '再练'}」` : '还没签过',
  };
}

/** 签核结果的一句（签了以后、实操课时页上的记录） */
export function signoffLine(s: Pick<AcademySignoff, 'result' | 'signedByName' | 'comment'>): string {
  return `${s.signedByName} 签了「${s.result === 'pass' ? '通过' : '再练'}」${s.comment ? `：${s.comment}` : ''}`;
}

/** 带教签核能不能交：每一项都勾了「达标 / 没达标」以后；签「通过」要每项都达标 */
export function signoffReady(checks: readonly (boolean | null)[], result: 'pass' | 'retry' | ''): { ok: boolean; why: string } {
  if (!checks.length || checks.some((c) => c === null)) return { ok: false, why: '每一项都要点「达标」或「没达标」' };
  if (!result) return { ok: false, why: '选「通过」还是「再练」' };
  if (result === 'pass' && checks.some((c) => c === false)) return { ok: false, why: '还有没达标的项：签「再练」，或者全部达标再签「通过」' };
  return { ok: true, why: '' };
}

/** 必修快到期（首页待办）：没学完、有截止日、3 天内到期或已经过了 */
export const DUE_SOON_DAYS = 3;
export function dueSoon(list: readonly AcademyAssigned[], today: string): { kind: 'path' | 'course'; id: number; title: string; dueOn: string; overdue: boolean }[] {
  const limit = addDays(today, DUE_SOON_DAYS);
  return list
    .filter((a) => a.required && !a.completed && a.dueOn && (a.overdue || a.dueOn <= limit))
    .map((a) => ({ kind: a.kind, id: a.id, title: a.title, dueOn: a.dueOn!, overdue: a.overdue }))
    .sort((a, b) => a.dueOn.localeCompare(b.dueOn));
}
function addDays(date: string, n: number): string {
  const t = Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)) - 1, Number(date.slice(8, 10))) + n * 86400000;
  return new Date(t).toISOString().slice(0, 10);
}
