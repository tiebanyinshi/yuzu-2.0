-- yuzu:no-transaction
-- 风险已知：只校验 1173 的新增表，不修改既有数据。
-- 回滚：docs/rollback/1174_netcafe_requests_validate.down.sql。
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_store_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_machine_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_target_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_space_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_dest_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_visit_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_usage_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_staff_fk;
ALTER TABLE netcafe_requests VALIDATE CONSTRAINT nc_req_fields;
ALTER TABLE netcafe_request_ops VALIDATE CONSTRAINT nc_op_store_fk;
ALTER TABLE netcafe_request_ops VALIDATE CONSTRAINT nc_op_request_fk;
ALTER TABLE netcafe_request_ops VALIDATE CONSTRAINT nc_op_staff_fk;
ALTER TABLE netcafe_request_ops VALIDATE CONSTRAINT nc_op_fields;
ALTER TABLE netcafe_power_events VALIDATE CONSTRAINT nc_power_store_fk;
ALTER TABLE netcafe_power_events VALIDATE CONSTRAINT nc_power_device_fk;
ALTER TABLE netcafe_power_events VALIDATE CONSTRAINT nc_power_staff_fk;
ALTER TABLE netcafe_power_events VALIDATE CONSTRAINT nc_power_usage_fk;
ALTER TABLE netcafe_power_events VALIDATE CONSTRAINT nc_power_fields;
