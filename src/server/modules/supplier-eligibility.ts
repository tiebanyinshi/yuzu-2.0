// 22：明确停用优先于可配置的“只允许已准入”。业务单据锁内按档案编号升序取共享锁。
// 跨库只按统一信用代码识别同一主体。无代码的旧档案不能用空值关联其他供应商。
import type { Db } from '../db';
import { unprocessable } from '../lib/errors';

type Supplier = { id: number; active: boolean; admission: string; creditCode: string };
function checkErp(rows: Supplier[]) {
  for (const s of rows) {
    if (!s.active) throw unprocessable('SUPPLIER_INACTIVE', '供应商已停用，请更换供应商。停用前已履约的欠款请走存量结算。');
    if (s.admission === 'suspended') throw unprocessable('SUPPLIER_NOT_ADMITTED', '供应商已暂停，不能发起新交易。请联系供应链负责人核实。');
  }
}
function checkOa(rows: { status: string }[]) {
  if (rows.some((r) => r.status === 'disabled' || r.status === 'exited')) {
    throw unprocessable('GF_SUPPLIER_STOPPED', '供应商已停用或退出。请更换供应商，停用前已履约的欠款须从原单申请存量结算。');
  }
}
export async function assertSupplyOpen(db: Db, ...ids: (number | null)[]) {
  const list = [...new Set(ids.filter((id): id is number => id != null).map(Number))];
  if (!list.length) return;
  const rows = await db<Supplier[]>`SELECT id,active,admission,credit_code FROM suppliers WHERE id IN ${db(list)} ORDER BY id FOR SHARE`;
  if (rows.length !== list.length) throw unprocessable('SUPPLIER_INACTIVE', '供应商不存在，请重新核对。');
  checkErp(rows);
  const codes = rows.map((r) => r.creditCode?.trim().toUpperCase()).filter(Boolean);
  if (!codes.length) return;
  checkOa(await db<{ status: string }[]>`SELECT status FROM gf_suppliers WHERE credit_code IN ${db(codes)} ORDER BY id FOR SHARE`);
}

// 从 OA 发起时复核同一档案在 ERP 的停用状态，OA 本身的准入规则仍由供应链模块校验。
export async function assertErpSupplyOpen(db: Db, creditCode: string) {
  const code = creditCode.trim().toUpperCase();
  if (!code) return;
  checkErp(await db<Supplier[]>`SELECT id,active,admission,credit_code FROM suppliers WHERE credit_code=${code} ORDER BY id FOR SHARE`);
}

// 未关联 ERP 档案的零采仍要核对 OA 中同名或同编码的档案，既不自动认领也不授予准入。
export async function assertUnlinkedSupplyOpen(db: Db, key: string) {
  if (!key) return;
  checkOa(
    await db<{ status: string }[]>`SELECT status FROM gf_suppliers WHERE credit_code=${key.toUpperCase()} OR lower(supplier_no)=${key}
 OR lower(regexp_replace(normalize(name,NFKC),'[[:space:]]+','','g'))=${key} ORDER BY id FOR SHARE`,
  );
}
export async function assertRequestSupplyOpen(db: Db, id: number) {
  const rows = await db<{ supplierId: number }[]>`SELECT DISTINCT supplier_id FROM purchase_request_lines WHERE request_id=${id} AND supplier_id IS NOT NULL`;
  await assertSupplyOpen(db, ...rows.map((r) => r.supplierId));
}
