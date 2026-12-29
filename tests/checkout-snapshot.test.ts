// 只取本次结账挂到的账单。两张同名项目要合并，另一个已结账单及还在店的同名明细都不能混进来。
import { expect, it } from 'vitest';
import { api, setup } from './helpers';
import { addItem, chargeVisit, checkinTags, frontdeskChecksOk, payInCash } from './desk-kit';

it('多账单合结只快照本单有效明细，同名归并与原分摊函数一致', async () => {
  const ctx = await setup();
  try {
    const tags = await api(ctx.app, ctx.owner, 'POST', '/api/frontdesk/tags/batch', { prefix: 'K', from: 1, to: 4, width: 3, zone: 'male' });
    expect(tags.status).toBe(200);
    const itemId = await addItem(ctx, { name: '合成浴巾', category: '洗浴', price: 1800 });
    const visits = await checkinTags(ctx, ['K001', 'K002', 'K003', 'K004']);
    for (const [i, visit] of visits.entries()) await chargeVisit(ctx, visit.id, [{ itemId, quantity: i + 1 }], 1800 * (i + 1));
    await payInCash(ctx, [visits[0]!.id]);
    const result = await payInCash(ctx, [visits[1]!.id, visits[2]!.id]);
    const rows = await ctx.sql`SELECT * FROM checkout_items WHERE checkout_id=${result.id} ORDER BY category,name`;
    expect(rows).toContainEqual(expect.objectContaining({ name: '合成浴巾', quantity: 5, amount: 9000, discount: 0 }));
    expect(rows.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(result.totalAmount);
    await ctx.sql.begin(async (tx) => {
      await tx`CREATE TEMP TABLE checkout_items (LIKE public.checkout_items INCLUDING ALL) ON COMMIT DROP`;
      await tx`SELECT yuzu_snapshot_checkout_items(${result.id},true)`;
      expect(rows).toEqual(await tx`SELECT * FROM pg_temp.checkout_items ORDER BY category,name`);
    });
    await frontdeskChecksOk(ctx);
  } finally {
    await ctx.close();
  }
});
