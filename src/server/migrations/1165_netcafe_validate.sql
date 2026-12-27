-- yuzu:no-transaction
-- 校验 1164_netcafe.sql 的外键和 CHECK。
-- 风险已知：只校验新增表，不修改已有行。
-- 回滚：docs/rollback/1165_netcafe_validate.down.sql。

ALTER TABLE netcafe_machines VALIDATE CONSTRAINT netcafe_machines_store_fk;
ALTER TABLE netcafe_machines VALIDATE CONSTRAINT netcafe_machines_space_fk;
ALTER TABLE netcafe_machines VALIDATE CONSTRAINT netcafe_machines_staff_fk;
ALTER TABLE netcafe_machines VALIDATE CONSTRAINT netcafe_machines_identity_check;
ALTER TABLE netcafe_machines VALIDATE CONSTRAINT netcafe_machines_binding_check;
ALTER TABLE netcafe_machines VALIDATE CONSTRAINT netcafe_machines_report_check;
ALTER TABLE netcafe_games VALIDATE CONSTRAINT netcafe_games_store_fk;
ALTER TABLE netcafe_games VALIDATE CONSTRAINT netcafe_games_content_check;
ALTER TABLE netcafe_game_launches VALIDATE CONSTRAINT netcafe_game_launches_store_fk;
ALTER TABLE netcafe_game_launches VALIDATE CONSTRAINT netcafe_game_launches_machine_fk;
ALTER TABLE netcafe_game_launches VALIDATE CONSTRAINT netcafe_game_launches_game_fk;
ALTER TABLE netcafe_admin_ops VALIDATE CONSTRAINT netcafe_admin_ops_store_fk;
ALTER TABLE netcafe_admin_ops VALIDATE CONSTRAINT netcafe_admin_ops_request_check;
ALTER TABLE netcafe_admin_ops VALIDATE CONSTRAINT netcafe_admin_ops_machine_fk;
ALTER TABLE netcafe_admin_ops VALIDATE CONSTRAINT netcafe_admin_ops_game_fk;
