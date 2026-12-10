// 差评评查的演示数据（店主 2026-12-09，docs/CS_REVIEWS.md）：客服部差评评查台代码包里的 22 条样例（demo/cs-reviews-demo.json），
// 日期按「今天往前几天」放；只在独立演示库写（试用 / 正式环境与已有真实差评时拒绝，AGENTS.md 环境隔离），标 synthetic。
// 另建三个演示账号：客服部 kefu、前厅部负责人 qianting、出品部负责人 chupin（密码同其它演示账号），
// 让「抄送给负责人」「负责人回复」「超时标红」在演示库里都看得到。固定预期见 demo/cs-reviews-expected.json。

import { randomUUID } from 'node:crypto';
import { shiftDate } from '@shared/labels';
import { CS_STATUS_LABELS, type CsStatus } from '@shared/cs-reviews';
import type { PositionKey } from '@shared/positions';
import type { AppConfig } from './config';
import type { Sql } from './db';
import { todayIn } from './lib/dates';
import { csDepartments } from './modules/cs-reviews';
import { notify } from './modules/oa/index';
import { createStaff } from './modules/staff';
import { DEMO_PASSWORD } from './seed';
import records from './demo/cs-reviews-demo.json' with { type: 'json' };

interface DemoRecord {
  id: string;
  daysAgo: number;
  deptKey: string;
  content: string;
  summary: string;
  status: CsStatus;
  note: string;
  owner: string;
}

/** 代码包里没写结论的（已核实、整改中）补一句，库里「已核实及以后要有结论」 */
const FILL_NOTE: Partial<Record<CsStatus, string>> = { checking: '客服部已核实，情况属实。', rectifying: '已核实，交部门整改中。' };

export async function seedCsReviewDemo(sql: Sql, config: AppConfig): Promise<{ skipped: true } | { skipped: false; reviews: number; open: number }> {
  if (config.env === 'production' || config.env === 'trial') {
    throw new Error(`当前是${config.env === 'trial' ? '试用' : '正式'}环境，禁止写入差评演示数据。请另建独立的演示库（APP_ENV=development）再执行。`);
  }
  const [real] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM cs_reviews WHERE NOT synthetic`;
  if (real!.n > 0) throw new Error('库里已有非演示的差评，为避免混入真实数据，已停止。请使用独立的演示库。');
  const [done] = await sql<{ n: number }[]>`SELECT count(*)::int AS n FROM cs_reviews WHERE synthetic`;
  if (done!.n > 0) return { skipped: true };

  const ensure = async (username: string, displayName: string, position: PositionKey) => {
    const [row] = await sql<{ id: number; name: string }[]>`SELECT id, display_name AS name FROM staff WHERE username = ${username}`;
    if (row) return { id: Number(row.id), name: row.name };
    const id = await createStaff(sql, { username, displayName, role: 'clerk', position, password: DEMO_PASSWORD, mustChangePassword: false });
    return { id, name: displayName };
  };
  const cs = await ensure('kefu', '林客服', 'cs.staff');
  const front = await ensure('qianting', '前厅周主管', 'front.lead');
  await ensure('chupin', '出品王主管', 'kitchen.lead');

  const today = todayIn(config.timezone);
  const list = records as DemoRecord[];
  let open = 0;
  await sql.begin(async (tx) => {
    const depts = new Map((await csDepartments(tx)).map((d) => [d.key, d]));
    const at = (date: string, hour: number) => tx<{ t: Date }[]>`SELECT (${date}::date + make_interval(hours => ${hour})) AT TIME ZONE ${config.timezone} AS t`.then((r) => r[0]!.t);
    /** 一次发送 + 抄送这个部门的负责人（与 recordSend 同一个口径），返回发送编号 */
    const send = async (
      kind: 'submit' | 'review' | 'forward',
      reviewId: number,
      deptKey: string,
      when: Date,
      extra: { note?: string; dueAt?: Date | null; to?: { id: number; name: string }[]; read?: boolean } = {},
    ) => {
      const [s] = await tx<{ id: number }[]>`
        INSERT INTO cs_review_sends (client_key, kind, note, due_at, staff_id, created_at) VALUES (${randomUUID()}, ${kind}, ${extra.note ?? ''}, ${extra.dueAt ?? null}, ${cs.id}, ${when}) RETURNING id`;
      const sendId = Number(s!.id);
      await tx`INSERT INTO cs_review_send_items (send_id, review_id) VALUES (${sendId}, ${reviewId})`;
      for (const t of extra.to ?? []) await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, name) VALUES (${sendId}, 'to', ${t.id}, ${t.name})`;
      const head = depts.get(deptKey)?.head ?? null;
      await tx`INSERT INTO cs_review_recipients (send_id, role, staff_id, dept_key, name, read_at)
        VALUES (${sendId}, 'cc', ${head?.id ?? null}, ${deptKey}, ${head?.name ?? '没有负责人'}, ${head && extra.read ? when : null})`;
      return sendId;
    };
    const event = (reviewId: number, kind: 'submit' | 'review' | 'forward' | 'reply', when: Date, e: { status?: CsStatus; note?: string; owner?: string; sendId?: number | null; staffId?: number }) =>
      tx`INSERT INTO cs_review_events (review_id, client_key, kind, status, note, owner_name, send_id, staff_id, created_at)
        VALUES (${reviewId}, ${randomUUID()}, ${kind}, ${e.status ?? null}, ${e.note ?? ''}, ${e.owner ?? ''}, ${e.sendId ?? null}, ${e.staffId ?? cs.id}, ${when})`;

    for (const r of list) {
      const dept = depts.get(r.deptKey);
      if (!dept) throw new Error(`组织架构里没有部门 ${r.deptKey}（${r.id}），请用新的演示库`);
      const occurredOn = shiftDate(today, -r.daysAgo);
      const created = await at(occurredOn, 16);
      const note = r.note || FILL_NOTE[r.status] || '';
      const owner = r.owner || (r.status === 'pending' ? '' : dept.name);
      const steps: CsStatus[] = r.status === 'pending' ? [] : r.status === 'checking' ? ['checking'] : r.status === 'rectifying' ? ['checking', 'rectifying'] : ['checking', 'closed'];
      const [row] = await tx<{ id: number }[]>`
        INSERT INTO cs_reviews (client_key, occurred_on, dept_key, dept_name, content, summary, status, note, owner_name, version, synthetic, created_by, created_at, updated_at)
        VALUES (${randomUUID()}, ${occurredOn}, ${r.deptKey}, ${dept.name}, ${r.content}, ${r.summary}, ${r.status}, ${note}, ${owner}, ${steps.length + 1}, true, ${cs.id}, ${created}, ${created})
        RETURNING id`;
      const id = Number(row!.id);
      // 已闭环的负责人都看过；没闭环的留「未读」
      const read = r.status === 'closed';
      await event(id, 'submit', created, { status: 'pending', note: '客服部登记差评', owner: cs.name, sendId: await send('submit', id, r.deptKey, created, { read }) });
      for (const [i, s] of steps.entries()) {
        const when = await at(occurredOn, 17 + i * 20);
        const stepNote = s === r.status ? note : (FILL_NOTE[s] ?? '');
        await event(id, 'review', when, { status: s, note: stepNote, owner: s === r.status ? owner : '', sendId: await send('review', id, r.deptKey, when, { read }) });
      }
      if (r.status !== 'closed') {
        open += 1;
        const head = dept.head;
        if (head) {
          await notify(tx, [head.id], {
            kind: 'cs_review',
            title: `${dept.name}的差评：${CS_STATUS_LABELS[r.status]}`,
            body: r.content.slice(0, 60),
            link: `/crm/cs-board?review=${id}`,
            ref: { type: 'cs_review_send', id },
          });
        }
      }
    }

    // 转发：前厅部「整改中」那条转发给前厅负责人、限 24 小时回复，已过时限没回复（公示栏标红）；
    // 前厅部「已核实」那条负责人已回复整改，等客服部复核
    const [late] = await tx<{ id: number; createdAt: Date }[]>`SELECT id, created_at FROM cs_reviews WHERE synthetic AND dept_key = 'front' AND status = 'rectifying' ORDER BY id LIMIT 1`;
    if (late) {
      const when = new Date(new Date(late.createdAt).getTime() + 2 * 3600_000);
      const sendId = await send('forward', Number(late.id), 'front', when, { note: '请前厅部 24 小时内给出整改措施', dueAt: new Date(when.getTime() + 24 * 3600_000), to: [] });
      await event(Number(late.id), 'forward', when, { note: '请前厅部 24 小时内给出整改措施', sendId });
    }
    const [replied] = await tx<{ id: number; createdAt: Date }[]>`SELECT id, created_at FROM cs_reviews WHERE synthetic AND dept_key = 'front' AND status = 'checking' ORDER BY id LIMIT 1`;
    if (replied) {
      const when = new Date(new Date(replied.createdAt).getTime() + 26 * 3600_000);
      await tx`INSERT INTO cs_review_events (review_id, client_key, kind, note, plan_date, staff_id, created_at)
        VALUES (${replied.id}, ${randomUUID()}, 'reply', '已在柜台加挂取牌指引，班前会统一说明取回位置。', ${shiftDate(today, 3)}, ${front.id}, ${when})`;
      await tx`UPDATE cs_review_recipients SET read_at = ${when} WHERE staff_id = ${front.id} AND read_at IS NULL
        AND send_id IN (SELECT send_id FROM cs_review_send_items WHERE review_id = ${replied.id})`;
    }
  });
  return { skipped: false, reviews: list.length, open };
}
