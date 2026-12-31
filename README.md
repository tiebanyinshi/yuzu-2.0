# 柚子系统

一套给汤泉门店用的经营系统。前台开牌、挂账和结账，餐饮、客房与会员共用同一笔消费。ERP 管采购、库存和应付，后台管价格、岗位权限和审计。

**从一笔业务找到代码**

| 想改什么 | 入口 | 先确认什么 |
| --- | --- | --- |
| 按业务查代码和用例 | [收银结账](docs/FLOW_MAP.md#收银结账) · [会员充值](docs/FLOW_MAP.md#会员充值) · [仓库入库与 ERP SKU](docs/FLOW_MAP.md#仓库入库与-erp-sku) | 核对操作权限、异常查回和入账结果 |
| 员工看到的页面 | [React 界面](src/client/features/) → [请求与错误处理](src/client/lib/api.ts) | 手机、平板、门店电脑，写入超时能否查回 |
| 金额、权限与单据 | [共享规则](src/shared/) → [Fastify 服务](src/server/app.ts) → [业务模块](src/server/modules/) | 金额用整数分，每笔写入有操作编号，账本和单据同事务 |
| 数据库与恢复 | [PostgreSQL 16 迁移](src/server/migrations/) → [自检与对账](src/server/ops/) | 迁移只追加，备份要在独立库里恢复验证 |
| 微信和独立终端 | [顾客端](miniprogram/) · [员工端](staff-miniprogram/) · [网关](src/gateway/) · [客房终端](android-room-terminal/) | 独立发布，先核对工作线与真机验收范围 |

## 第一次接手

用 Node.js 22 以上和 Git，在独立检出中运行。第一条命令无需安装依赖。

```sh
node scripts/yuzu.mjs status
npm ci
npm run test:unit
```

- 看本次改动会跑哪些测试，用 `node scripts/yuzu.mjs test --changed --list`。去掉 `--list` 执行。
- 有本机 Docker 和 `postgres:16-alpine` 后，用 `node scripts/yuzu.mjs test tests/inventory.test.ts` 跑一条库存链路。换成 `node scripts/yuzu.mjs test --all` 跑全部单元与集成。两者都新建临时库并在结束后清理。浏览器验收另跑。
- `node --import tsx src/server/cli.ts --help` 列出运维命令，命令名后加 `--help` 看单项用法，无需连接数据库。启动页面见[开发指南](docs/DEVELOPMENT.md)。

## 从改动到门店

**Claude 在云端开发**，提交 PR 和测试；自己的 PR 检查全绿后自己交给合并列车，合进主线后自己收尾归档。**Gemini 在本机核验与运行**，按完整提交核对源码，在独立环境验收正式标签，按店主授权逐套发布。每件事只有一个执行人。在途任务和经营决策以现行记录为准。

[协作入口](AGENTS.md) → [跨机器交接与离线包](docs/WORKSPACE.md) → [测试](docs/TESTING.md) → [合并列车](docs/MERGE_FLOW.md) → [发布记录](docs/releases/README.md)

`main`、正式标签、独立验收、现场运行是四个状态。确认运行版要同时核对首页脚本、心跳、查库健康结果和完整提交。密钥、真实业务资料和备份始终留在授权环境。

[当前路线](docs/ROADMAP.md) · [门店电脑截图](docs/screenshots/fd-desktop-board.png) · [文档索引](docs/README.md) · [变更记录](CHANGELOG.md) · [安全反馈](SECURITY.md)
