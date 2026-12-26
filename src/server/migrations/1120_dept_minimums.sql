-- 部门最低数量与每天自动开申购单（店主 2026-12-25 放行，设计见 docs/DEPT_ASSETS.md 第 7.2 节，E 线；DA19、DA77 起）：
--   ① dept_minimums：某个部门小仓的某样东西低于多少要补、补到多少，只提醒还是自动开申购单；
--   ② dept_minimum_runs：每个小仓每天早上算一次，一天一行，自动开的申购单一天最多一张。
-- 外键、CHECK 先 NOT VALID，1121 再 VALIDATE；外键各建索引。
-- 风险已知：只加表，不改任何已有数据。
-- 回滚：先 docs/rollback/1121_dept_minimums_validate.down.sql，再 docs/rollback/1120_dept_minimums.down.sql。

CREATE TABLE dept_minimums (
  warehouse_id  bigint NOT NULL,
  material_id   bigint NOT NULL,
  low_milli     bigint NOT NULL,
  fill_milli    bigint NOT NULL,
  mode          text NOT NULL DEFAULT 'notify',
  version       integer NOT NULL DEFAULT 1,
  updated_by    bigint NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (warehouse_id, material_id)
);
ALTER TABLE dept_minimums ADD CONSTRAINT dept_minimums_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE dept_minimums ADD CONSTRAINT dept_minimums_material_id_fkey FOREIGN KEY (material_id) REFERENCES materials (id) NOT VALID;
ALTER TABLE dept_minimums ADD CONSTRAINT dept_minimums_updated_by_fkey FOREIGN KEY (updated_by) REFERENCES staff (id) NOT VALID;
ALTER TABLE dept_minimums ADD CONSTRAINT dept_minimums_amount_check CHECK (low_milli > 0 AND fill_milli > low_milli) NOT VALID;
ALTER TABLE dept_minimums ADD CONSTRAINT dept_minimums_mode_check CHECK (mode IN ('notify', 'auto')) NOT VALID;
CREATE INDEX dept_minimums_material_id_idx ON dept_minimums (material_id);
CREATE INDEX dept_minimums_updated_by_idx ON dept_minimums (updated_by);
COMMENT ON TABLE dept_minimums IS '部门最低数量（docs/DEPT_ASSETS.md 第 7.2 节）：部门小仓现有的加在路上的低于 low 就补到 fill；不要了整行删掉，改动记审计';
COMMENT ON COLUMN dept_minimums.low_milli IS '低于多少（库存单位的千分之一）';
COMMENT ON COLUMN dept_minimums.fill_milli IS '补到多少（库存单位的千分之一），要比 low 多';
COMMENT ON COLUMN dept_minimums.mode IS 'notify 只提醒；auto 自动开申购单（照样留货、超量照样要总经办批）';

CREATE TABLE dept_minimum_runs (
  run_date      date NOT NULL,
  warehouse_id  bigint NOT NULL,
  status        text NOT NULL DEFAULT 'running',
  notified      integer NOT NULL DEFAULT 0,
  request_id    bigint,
  error         text,
  created_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  PRIMARY KEY (run_date, warehouse_id)
);
ALTER TABLE dept_minimum_runs ADD CONSTRAINT dept_minimum_runs_warehouse_id_fkey FOREIGN KEY (warehouse_id) REFERENCES warehouses (id) NOT VALID;
ALTER TABLE dept_minimum_runs ADD CONSTRAINT dept_minimum_runs_request_id_fkey FOREIGN KEY (request_id) REFERENCES purchase_requests (id) NOT VALID;
ALTER TABLE dept_minimum_runs ADD CONSTRAINT dept_minimum_runs_status_check CHECK (status IN ('running', 'done', 'failed')) NOT VALID;
CREATE INDEX dept_minimum_runs_warehouse_id_idx ON dept_minimum_runs (warehouse_id);
CREATE INDEX dept_minimum_runs_request_id_idx ON dept_minimum_runs (request_id) WHERE request_id IS NOT NULL;
COMMENT ON TABLE dept_minimum_runs IS '部门最低数量每天算一次：一个小仓一天一行（门店日期），先占住再算，出错的当天重试';
COMMENT ON COLUMN dept_minimum_runs.request_id IS '自动开的申购单；只提醒、没有要补的为空';

-- 操作编号（在当时的约束上追加）：dept_minimum 设部门最低数量；keeper_order 库管直接下单
DO $$
DECLARE
  c record;
  expression text;
BEGIN
  FOR c IN SELECT * FROM (VALUES
    ('idempotency_keys', 'idempotency_keys_op_type_check'),
    ('op_fences', 'op_fences_op_type_check')
  ) AS v (tbl, con) LOOP
    SELECT pg_get_expr(conbin, conrelid) INTO expression FROM pg_constraint WHERE conrelid = c.tbl::regclass AND conname = c.con;
    IF expression IS NULL THEN RAISE EXCEPTION '原约束 % 不存在', c.con; END IF;
    EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I', c.tbl, c.con);
    EXECUTE format('ALTER TABLE %I ADD CONSTRAINT %I CHECK ((%s) OR op_type IN (''dept_minimum'', ''keeper_order'')) NOT VALID', c.tbl, c.con, expression);
  END LOOP;
END $$;
