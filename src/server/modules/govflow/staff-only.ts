// 业财法审批的接口只给在职员工用：平板、专用账号、系统账号登录了也不行。
import type { preHandlerAsyncHookHandler } from 'fastify';
import { guard } from '../../auth/guard';
import { forbidden } from '../../lib/errors';
import { NOT_EMPLOYEE_ROLES } from '../../lib/employee-roles';

const signedIn = guard();
export const staffOnly: preHandlerAsyncHookHandler = async function (req, reply) {
  await signedIn.call(this, req, reply);
  if ((NOT_EMPLOYEE_ROLES as readonly string[]).includes(req.actor.role)) throw forbidden('这个账号不能用业财法审批');
};
