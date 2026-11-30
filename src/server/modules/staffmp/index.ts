// 员工小程序线（docs/STAFF_MP.md）领域对外的入口：启动时开员工小程序端口、主端口挂后台的管理接口。

export { buildStaffMpApp } from './app';
export { registerStaffMpAdminRoutes } from './admin';
// 命令行 staff-retire（8.2.41）停用旧账号时解开饭卡：与后台「解开」同一个做法
export { unlinkCanteen } from './canteen';
