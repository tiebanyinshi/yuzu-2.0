-- 回滚 1191_cabinet_parity_odd_upper.sql（前台发卡台手牌锁柜上下柜口径调整：默认单号上柜、双号下柜）。
-- 先停服务、先备份；只在回到这一版以前的版本时执行。
-- 无法从库里区分哪些设置与单张手牌是由 1191 同步、哪些是升级后店里手工调过的，因此不反向改写 settings / store_settings 与 hand_tags，
-- 只去掉迁移记录；回退到旧版本后如需调整，请在「后台 → 手牌与前台 → 前台规则 / 手牌池」手动设置。
DELETE FROM schema_migrations WHERE version = '1191_cabinet_parity_odd_upper.sql';
