-- 回滚 781_canteen_duties_v8244.sql（8.2.44 柚子饭堂改菜单、核餐、柚子信箱三项权限的建议）。先停服务、先备份；只在回到这一版以前的版本时执行。
-- 删掉所有岗位上这三项与「岗位权限」「管理员工账号」的建议权限（旧版本不认前四项；「管理员工账号」旧版本只属于总裁）；岗位权限页上后来加的也一起删。变更记录只追加、不删（留着迁移当时那几条）。
BEGIN;
DELETE FROM position_suggestions WHERE permission IN ('canteen.menu', 'canteen.checkin', 'canteen.mailbox', 'positions.manage', 'staff.manage');
DELETE FROM schema_migrations WHERE version = '781_canteen_duties_v8244.sql';
COMMIT;
