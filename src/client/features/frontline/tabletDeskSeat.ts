/**
 * 前端线第三波：平板点餐与上菜新版的「F2 平板开台」（就地问一句，不弹窗；页面在 TabletDeskPage.tsx）。
 * 需求方 5 B：先刷这一桌客人的手牌（一桌可以连着刷几张，重复的不二次读取），再输人数（默认填刷到的张数）。
 *   · 每张手牌按「餐厅入口」的预览看一眼（GET /api/dining/meal-entries/preview：有没有在店的客人、这一餐登记没有、怎么收）；
 *   · 只敲数字（8062）的先补成全号：能开平板点餐的按平板的「按数字找在店客人」（GET /api/emenu/guest，几张数字一样的写出来让敲全号），
 *     别的在出品单的手牌里找数字对上唯一一张的；都对不上的提示敲全号；
 *   · 有「餐饮点单」没有「在餐厅下单」的看不了预览，按点单页的 GET /api/dining/guest?tag= 核对有没有在店的客人；
 *   · 这一餐还没登记的：在供餐时间就地问「登记并开台」，登记走 POST /api/dining/meal-entries（每位一个操作编号，「结果待确认」，
 *     页面给 register）；不在供餐时间的，今天已经登记过进餐的照开（两餐之间，照 demo），还没登记过的写「开不了台」
 *     （今天登记过谁读 GET /api/dining/meal-entries）；
 *   · 选的桌要是后台启用的桌；桌台那边已经开着的先问一句（同桌加人接着刷，换一桌客人先去桌台页结账清台）；
 *   · 开台记到桌上、桌上的平板记住手牌（清台前点菜不用再输）柚子没有接口（DN-60），这一步写「暂未开放」：客人下单时照旧在平板上输手牌、桌号、人数。
 */
import type { DiningGuest } from '@shared/dining';
import type { MealEntryPreview, MealEntryRow } from '@shared/dining-meals';
import type { EmenuGuest } from '@shared/emenu';
import { normalizeTagCode } from '@shared/frontdesk';
import { formatYuan } from '@shared/money';
import { api, ApiError, errorMessage } from '../../lib/api';
import { formatTime } from '../../lib/utils';
import type { useAsk } from './deskKit';
import { isDigitsOnly, looksLikeTag, parseGuests, tableOf, tagByDigits, type DeskRow } from './tabletDeskModel';
import { noMealText } from './mealGateDeskModel';

export interface SeatCtx {
  kit: ReturnType<typeof useAsk>;
  say: (title: string, body: string | undefined, row: DeskRow | null, tone?: 'ok' | 'warn' | 'error') => void;
  no: (title: string, body?: string) => void;
  /** 能不能看、登记进餐（「点单：在餐厅下单」） */
  canMeal: boolean;
  /** 「餐饮点单」：没有「在餐厅下单」时按点单页的按手牌找客人核对在不在店 */
  canOrder: boolean;
  /** 「打开平板点餐」：只敲数字时按平板的找法补全号 */
  canEmenu: boolean;
  /** 桌台看板上启用的桌（名称、区；开着的带人数、开台时刻） */
  tables: { name: string; area: string; busy: boolean; guests: number | null; openedAt: string | null }[];
  rows: DeskRow[];
  selected: DeskRow | null;
  /** 正在问手牌：页面认刷卡时把刷到的牌填进去（tabletSwipeRoute 的 fill），这一桌已经刷过的「本次已刷」 */
  seating: { asking: boolean; tags: string[]; seq: number };
  /** 登记一位：成功返回 true；没登上返回原因；没收到结果返回 'pending'（页面右下出「结果待确认」） */
  register: (p: MealEntryPreview) => Promise<true | string | 'pending'>;
  /** 待确认没处理完：拦下 */
  blocked: () => boolean;
  setBusy: (what: string | null) => void;
}

const chargeText = (p: MealEntryPreview) =>
  !p.period
    ? `${p.tagCode} 现在不是供餐时间`
    : p.kind === 'ticket'
      ? `${p.tagCode} 随门票结（结账时按吃了哪几餐定票种）`
      : p.kind === 'included'
        ? `${p.tagCode} 含餐折 0（${p.ticketName ?? '票'}含 ${p.allowance} 餐，这是第 ${p.used + 1} 餐）`
        : `${p.tagCode} 照价 ${formatYuan(p.period.price)}（${p.allowance ? `含的 ${p.allowance} 餐用完了` : noMealText(p.ticketName)}）`;

/** 选桌：选中的是后台启用的桌就用它；不是就问在哪一桌（列没开着的桌，或敲桌号） */
async function pickTable(c: SeatCtx, preset: string | null): Promise<string | null> {
  if (preset) return preset;
  const names = c.tables.map((t) => t.name);
  const sel = c.selected?.kind === 'table' ? c.selected.label : null;
  // 后台一张桌台都没建的：平板上照输入的记（柚子 resolveTable），这里也照收
  if (sel && (!names.length || names.includes(sel))) return sel;
  const free = c.tables.filter((t) => !t.busy && !c.rows.some((r) => r.kind === 'table' && r.label === t.name && r.open.length));
  const v = await c.kit.askFor({
    title: '平板开台',
    prompt: `${sel ? `「${sel}」不是后台启用的桌（是出品单上写的送到哪）。` : ''}${free.length ? '在哪一桌开台？按数字选，或敲桌号回车' : '在哪一桌开台？敲桌号回车'}`,
    options: free.slice(0, 9).map((t) => ({ label: t.name, sub: t.area || '空桌', value: `=${t.name}` })),
    placeholder: '桌号',
  });
  if (v === null) return null;
  if (v.startsWith('=')) return v.slice(1);
  const hit = names.length ? tableOf(v, names) : v.trim().toUpperCase();
  if (!hit) c.no(`没有「${v.trim()}」这张桌`, free[0] ? `敲桌号，例如 ${free[0].name}` : '请核对桌号');
  return hit;
}

/** 桌台那边已经开着的桌：先问一句（同桌又来了人接着刷；换一桌客人要先在桌台页结账清台）。接着开返回 true */
async function busyOk(c: SeatCtx, table: string): Promise<boolean> {
  const t = c.tables.find((x) => x.name === table);
  if (!t?.busy) return true;
  const v = await c.kit.askFor({
    title: `平板开台 · ${table} 已经开台了`,
    prompt: `桌台那边开着（${t.guests ?? '—'} 位${t.openedAt ? `，${formatTime(t.openedAt)} 开的` : ''}）；同桌又来了客人就接着刷他们的手牌，换一桌客人先到桌台页结账清台`,
    options: [
      { label: '接着在这一桌刷手牌', sub: '同桌加人：核对手牌、登记这一餐', value: 'yes' },
      { label: '不在这一桌开', sub: '再按 F2 选别的桌', value: 'no' },
    ],
  });
  if (v === 'no') c.no(`${table} 没开台`, '再按 F2 选别的桌');
  return v === 'yes';
}

/**
 * 只敲了数字（8062）：补成全号。能开平板点餐的按平板的找法（在店的客人里数字对上的，几张一样的写出来）；
 * 平板点餐没开、没有这个权限、没取到的，在出品单的手牌里找数字对上唯一一张的。对不上返回 null（已提示）
 */
async function fullTag(c: SeatCtx, digits: string): Promise<string | null> {
  if (c.canEmenu) {
    try {
      return (await api.get<EmenuGuest>(`/api/emenu/guest?tag=${encodeURIComponent(digits)}`)).tagCode;
    } catch (e) {
      if (e instanceof ApiError && e.code === 'TAG_AMBIGUOUS') {
        const list = Array.isArray(e.details?.candidates) ? (e.details.candidates as string[]) : [];
        c.no(`有几张在店的手牌数字是 ${digits}`, list.length ? `敲全号：${list.join('、')}` : '敲全号（例如 A8062）');
        return null;
      }
      if (e instanceof ApiError && e.code === 'TAG_NOT_IN_STORE') {
        c.no(`手牌 ${digits} 开不了台`, '现在没有在店的客人；核对牌号，或敲全号（例如 A8062）');
        return null;
      }
    }
  }
  const hit = tagByDigits(digits, c.rows);
  if (!hit) c.no(`只敲数字「${digits}」对不上一张手牌`, '敲全号（例如 A8062），或刷手牌');
  return hit;
}

/** 一张牌核对完：在店客人的来访、牌号；能看预览的带预览 */
type Checked = { tagCode: string; visitId: number | null; preview: MealEntryPreview | null };

/**
 * 看一眼这张牌能不能开台：有在店的客人。有「在餐厅下单」的看预览（这一餐登没登记、怎么收）；
 * 只有「餐饮点单」的按点单页的按手牌找客人核对；两样都没有的只认牌号的样子。开不了的写原因、返回 false
 */
async function checkTag(c: SeatCtx, code: string): Promise<Checked | false> {
  try {
    if (c.canMeal) {
      const p = await api.get<MealEntryPreview>(`/api/dining/meal-entries/preview?tag=${encodeURIComponent(code)}`);
      return { tagCode: p.tagCode, visitId: p.visitId, preview: p };
    }
    if (c.canOrder) {
      const g = await api.get<DiningGuest>(`/api/dining/guest?tag=${encodeURIComponent(code)}`);
      return { tagCode: g.tagCode, visitId: g.visitId, preview: null };
    }
  } catch (e) {
    c.no(`手牌 ${code} 开不了台`, errorMessage(e));
    return false;
  }
  return { tagCode: code, visitId: null, preview: null };
}

/** F2 平板开台（或底部敲「桌号 手牌 手牌」「空桌的桌号」回车） */
export async function seatFlow(c: SeatCtx, preset: { table: string | null; tags: string[] }) {
  if (c.blocked()) return;
  const table = await pickTable(c, preset.table);
  if (!table) return;
  if (!(await busyOk(c, table))) return;
  const tags: string[] = [];
  const visits = new Set<number>();
  const previews = new Map<string, MealEntryPreview>();
  const add = async (raw: string) => {
    let code = normalizeTagCode(raw);
    if (!looksLikeTag(code)) return c.no(`「${raw}」不像手牌号`, '刷手牌，或敲牌号（例如 A8062，只敲数字也行）');
    if (isDigitsOnly(code)) {
      const full = await fullTag(c, code);
      if (!full) return;
      code = full;
    }
    if (tags.includes(code)) return c.no(`${code} 本次已刷`, `这一桌已经有 ${tags.length} 张`);
    const p = await checkTag(c, code);
    if (p === false) return;
    if (tags.includes(p.tagCode)) return c.no(`${p.tagCode} 本次已刷`, `这一桌已经有 ${tags.length} 张`);
    if (p.visitId !== null && visits.has(p.visitId)) return c.no(`${p.tagCode} 本次已刷`, '同一位客人');
    tags.push(p.tagCode);
    c.seating.tags = [...tags];
    if (p.visitId !== null) visits.add(p.visitId);
    if (p.preview) previews.set(p.tagCode, p.preview);
  };
  c.seating.seq += 1;
  c.seating.tags = [];
  try {
    for (const t of preset.tags) await add(t);
    for (;;) {
      c.seating.asking = true;
      const v = await c.kit
        .askFor({
          title: `平板开台 · ${table}`,
          prompt: tags.length
            ? `已刷 ${tags.join('、')}（${tags.length} 张）；同桌的接着刷，刷完空着按 Enter`
            : '刷这一桌客人的手牌（一张一张刷，或敲牌号回车，只敲数字也行）；开台只输一次，清台前点菜不用再输',
          placeholder: tags.length ? '接着刷同桌的手牌，刷完空着按 Enter' : '手牌（A8062 或 8062）',
          fallback: '',
        })
        .finally(() => {
          c.seating.asking = false;
        });
      if (v === null) return;
      if (!v.trim()) {
        if (tags.length) break;
        c.no('先刷手牌', '一张一张刷，或敲牌号回车');
        continue;
      }
      for (const part of v.split(/[\s,，、]+/).filter(Boolean)) await add(part);
    }
    const g = await c.kit.askFor({
      title: `平板开台 · ${table} · 人数`,
      prompt: `${tags.length} 张手牌（${tags.join('、')}）；人数默认 ${tags.length} 位，带小孩、没手牌的同伴改一下`,
      placeholder: `人数（1–99），空着回车就是 ${tags.length}`,
      fallback: '',
    });
    if (g === null) return;
    const guests = parseGuests(g, tags.length);
    if (guests === null) return c.no('人数是 1–99', '没有开台，再按 F2 重来');
    const list = [...previews.values()];
    // 不在供餐时间：今天已经登记过进餐的照开（两餐之间，照 demo）；今天还没登记过的开不了（这会儿也登记不了）
    const off = list.filter((p) => !p.period);
    let offNote = '';
    if (off.length) {
      let today: Set<number>;
      try {
        today = new Set((await api.get<{ entries: MealEntryRow[] }>('/api/dining/meal-entries')).entries.filter((e) => !e.voided).map((e) => e.visitId));
      } catch (e) {
        return c.say(`${table} 没开台：今天的进餐登记没取到`, `${errorMessage(e)}；再按 F2 重来`, null, 'error');
      }
      const closed = off.filter((p) => !today.has(p.visitId));
      if (closed.length)
        return c.say(
          `${table} 开不了台：现在不是供餐时间`,
          `手牌 ${closed.map((p) => p.tagCode).join('、')} 今天还没登记进餐，这会儿也登记不了（餐段在后台「餐饮 → 餐饮设置」里设）；今天登记过的照常能开`,
          null,
          'error',
        );
      offNote = `现在不是供餐时间：${off.map((p) => p.tagCode).join('、')} 今天登记过进餐，照常开`;
    }
    // 在供餐时间、这一餐还没登记的：就地问「登记并开台」
    const need = list.filter((p) => p.period && !p.entered);
    const reg: string[] = [];
    if (need.length) {
      const label = need[0]!.period!.label;
      const v = await c.kit.askFor({
        title: `${table} 开台 · 手牌 ${need.map((p) => p.tagCode).join('、')} 这一餐还没登记`,
        prompt: `没在餐厅入口刷过牌；现在是${label}（${need[0]!.period!.range}）`,
        options: [
          { label: `就地登记${label}并开台`, sub: need.map(chargeText).join('；'), value: 'yes' },
          { label: '不开台', sub: '请客人先到餐厅入口登记', value: 'no' },
        ],
      });
      if (v === 'no') return c.say(`${table} 没开台：请客人先到餐厅入口登记`, undefined, null, 'warn');
      if (v !== 'yes') return;
      if (c.blocked()) return;
      c.setBusy(`给 ${table} 登记进餐`);
      try {
        for (const p of need) {
          const r = await c.register(p);
          if (r === 'pending') return c.say(`结果待确认：手牌 ${p.tagCode} 登记进餐`, '网络断了，没收到结果。查回、按原内容重提、确认作废，都在右下；处理完再按 F2 开台', null, 'warn');
          if (r !== true) return c.say(`${table} 没开台：手牌 ${p.tagCode} 登记进餐没成`, [r, reg.length ? `已经登记了 ${reg.join('、')}` : ''].filter(Boolean).join('；'), null, 'error');
          reg.push(p.kind === 'included' ? `${p.tagCode} 含餐折 0` : p.kind === 'ticket' ? `${p.tagCode} 随门票结` : `${p.tagCode} 照价 ${formatYuan(p.period!.price)}`);
        }
      } finally {
        c.setBusy(null);
      }
    }
    c.say(
      `${table} 的客人可以在平板上点了：${guests} 位，主牌 ${tags[0]}${tags.length > 1 ? `，同桌 ${tags.slice(1).join('、')}` : ''}`,
      [
        reg.length ? `就地登记了${need[0]!.period!.label}：${reg.join('、')}` : offNote || (list.length ? '这一餐都登记过了' : ''),
        c.canMeal
          ? ''
          : c.canOrder
            ? '手牌核对过有在店的客人；你的岗位看不了进餐登记（要「点单：在餐厅下单」），这一餐登没登记下单时由门店系统核对'
            : '你的岗位看不了进餐登记（要「点单：在餐厅下单」），手牌有没有在店的客人、登没登记，下单时由门店系统核对',
        '开台记到桌上、平板记住手牌暂未开放：客人在平板上下单时照旧输手牌、桌号、人数',
      ]
        .filter(Boolean)
        .join('\n'),
      c.rows.find((r) => r.kind === 'table' && r.label === table) ?? null,
    );
  } finally {
    c.seating.asking = false;
    c.seating.tags = [];
  }
}
