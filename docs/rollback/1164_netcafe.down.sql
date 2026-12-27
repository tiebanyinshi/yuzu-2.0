-- 回滚 1164_netcafe.sql。先停服务、备份、回滚 1165。已有机位、游戏、启动或操作资料时拒绝自动删除。
BEGIN;
LOCK TABLE netcafe_machines, netcafe_games, netcafe_game_launches, netcafe_admin_ops IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM netcafe_machines) OR EXISTS (SELECT 1 FROM netcafe_games) OR EXISTS (SELECT 1 FROM netcafe_game_launches) OR EXISTS (SELECT 1 FROM netcafe_admin_ops) THEN
    RAISE EXCEPTION '已有网吧机位、游戏、启动或操作资料，拒绝自动回滚 1164_netcafe.sql';
  END IF;
END $$;
DROP TABLE netcafe_admin_ops;
DROP TABLE netcafe_game_launches;
DROP TABLE netcafe_games;
DROP TABLE netcafe_machines;
DROP FUNCTION yuzu_netcafe_binding_store();
DELETE FROM schema_migrations WHERE version = '1164_netcafe.sql';
COMMIT;
