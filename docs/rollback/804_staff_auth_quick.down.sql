-- 回滚 804_staff_auth_quick.sql（8.3.29 当场授权的权限卡与授权密码；先执行 805_staff_auth_quick_validate.down.sql，单独执行这一份也一并撤掉 805）。
-- 先停服务、先备份；只在回到这一版以前的版本时执行。会丢掉：谁绑了哪张权限卡、谁的授权密码（回滚后只能用手机号 + 登录密码授权）；
-- 绑卡、生成授权密码的审计记录与已经签发的授权照旧留着。
BEGIN;
DROP INDEX IF EXISTS staff_auth_card_uid_uq;
ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_auth_pin_pair_chk;
ALTER TABLE staff DROP CONSTRAINT IF EXISTS staff_auth_card_uid_chk;
ALTER TABLE staff DROP COLUMN IF EXISTS auth_quick_version;
ALTER TABLE staff DROP COLUMN IF EXISTS auth_pin_updated_at;
ALTER TABLE staff DROP COLUMN IF EXISTS auth_pin_hash;
ALTER TABLE staff DROP COLUMN IF EXISTS auth_card_uid;
DELETE FROM schema_migrations WHERE version IN ('804_staff_auth_quick.sql', '805_staff_auth_quick_validate.sql');
COMMIT;
