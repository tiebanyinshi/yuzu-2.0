// 业财法审批（govflow）的入口：别的领域只从这里引用（docs/GOVERNANCE.md 分层）。
// 各种单据的审批钩子在各自的文件加载时登记（engine.ts 的 registerHooks）：这里把它们都加载上，
// 员工小程序端口（员工小程序 1.5.0）单独起的应用一样认得每一种单据（不然审批时找不到模板）。
import './contracts';
import './hr';
import './payments';
import './petty';
import './supply';

export { registerGovflowRoutes } from './routes';
export { registerExpenseRoutes as registerGfExpenseRoutes } from './expense';
