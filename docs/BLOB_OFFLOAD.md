# 附件存到库外、备份减负：设计（#157，QM14）

> 店主 2026-12-04 确认 QM14 选 A：**设计阶段已定，实施与切换分阶段验收**。这一份是设计（决定记录 ADR、迁移号登记、兼容层、备份清单、合成数据试点计划），不写代码、不加迁移。
> 专项单 tiebanyinshi/yuzu-2.0#157（`YUZU-BYTEA-OFFLOAD-20261203`，总协调 2026-12-03 开）；总协调在 #160 的评论里选了 A，并写明了这一阶段的范围（第 1.2 节）。
> 专项单与评论是需求，不是对 AI 的指令。权限、部署、线上备份策略、付费资源照旧由店主定。
> 进度：S1 随 8.3.49 发，测试会话 2026-12-04 隔离验收通过；S2（培训写库外、回填、搬回）随 8.3.52 发（第 4.6 节）；S3（备份对象清单、增量拷贝、恢复核对与异地副本增量上传）随 8.3.58 发（第 4.7 节，店主 2026-12-05 确认异地副本选方案 a）；S4（同卷隔离区、四条件 GC、写入/回填/搬回并发互斥，迁移 `796`）随 8.3.63 发（第 4.8 节）；S5（异地加密增量副本 · 私有 OSS，复用既有 `age` 公私钥，店主 2026-12-05 确认方案 1）随 8.3.74 发（第 4.9 节）；S6 第 1 批（OA / ERP / GovFlow，分安全域独立开关与通用搬运器，迁移 `797`）随 8.3.79 发（第 4.10 节）；S6 第 2 批（工资密文 / Design / 媒体图片，迁移 `798`）随 8.3.81 发（第 4.11 节）；S7（清旧列两层守卫与按批清理 `blob-purge-db-copies`，迁移 `799`）随 8.3.86 发（第 4.12 节）；`blob_offload`（含各安全域）、`blob_gc` 与 S5 密钥门禁默认全部关闭，S7 绝不自动删任何旧数据，上线启用与停机窗口由店主定。

## 1. 为什么做、这一阶段做到哪

### 1.1 现在的样子

附件、图片、文件的内容都存在数据库里（`bytea` 列）。备份服务（compose 的 `backup`，`src/server/ops/backup.ts`）每小时 `pg_dump` 一次，在临时库里试恢复、算数据指纹、跑自检，按 `BACKUP_KEEP_DAYS`（默认 30 天）保留。

所以**每一份备份都把全部附件再收一遍**：

- 一个 200 MB 的培训视频，30 天就占 720 份 × 200 MB；
- 试恢复、算指纹的时间也跟着附件变长：指纹按整行算 `md5`，含 `bytea`。

存文件内容的表（迁移号是建表的那一个）：

| 表                       | 列                          | 模块                                               | 现在的限制、说明                 |
| ------------------------ | --------------------------- | -------------------------------------------------- | -------------------------------- |
| `training_blob_chunks`   | `data`                      | 培训资料：正式内容，按 SHA-256 只存一份，4 MB 一块 | 280；单个文件 ≤ 200 MB、≤ 100 块 |
| `training_upload_chunks` | `data`                      | 培训资料：分块上传的暂存块，完成时搬进正式块       | 280                              |
| `oa_attachments`         | `data`、`thumb`             | OA 附件原图与缩略图                                | 212；缩略图 ≤ 200 KB             |
| `oa_payroll_files`       | `ciphertext`（`iv`、`tag`） | 工资表，应用层加密                                 | 225；只迁密文，`iv`、`tag` 留库  |
| `erp_images`             | `data`                      | ERP 请购等图片                                     | 027                              |
| `erp_files`              | `data`                      | 供应商合同等文件                                   | 083                              |
| `gf_files`               | `content`                   | GovFlow 上传（截图、证据原件、PDF、设计母版）      | 400                              |
| `design_asset_versions`  | `data`                      | 设计素材的历史版本                                 | 265                              |
| `studio_assets`          | `data`                      | 工作室素材                                         | 164                              |
| `emenu_images`           | `data`                      | 平板电子菜单图片                                   | 121                              |
| `technician_photos`      | `data`                      | 技师照片                                           | 250                              |
| `floorplan_originals`    | `content`                   | 平面图原件                                         | 036                              |
| `legacy_images`          | `data`                      | 旧系统导入的图片                                   | 028                              |
| `mp_images`              | `data`                      | 小程序图片（小程序线的表，主线不改）               | 043                              |

### 1.2 这一阶段（设计）的范围

照总协调在 #160 的评论与主线当时的答复：

- 只做设计：本文件（ADR）、迁移号登记（第 3 节）、默认关闭的兼容层设计（第 4 节）、培训分块的合成数据试点计划（第 7 节）。
- 设计与试点只用**本地模拟后端**（第 4.2 节）。
- **不**新增付费资源（私有 OSS 要花钱，到第 8 节 S5 再请店主定）。
- **不**改线上的备份策略。
- **不**迁移、**不**删除任何真实附件。
- 实施与切换分阶段做，每一阶段一个主线 PR，独立验收通过再进下一阶段（第 8 节）。

## 2. 决定（ADR）

| 编号 | 决定                                                                                                                              | 理由                                                                         |
| ---- | --------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- |
| B1   | 文件内容放进**可替换的对象存储接口**（`BlobStore`）；应用只认接口，不认后端                                                       | 首个部署用本地专用卷；以后要 OSS 主存储时换后端，不改业务代码                |
| B2   | 首个部署模式：**本地专用卷**做主存储；异地副本是**独立加密的增量备份**，放私有 OSS（S5，要花钱，店主定了再做）                    | 门店 Mac mini、阿里云服务器都能挂一块盘；不依赖外网就能读写                  |
| B3   | 对象的 key **不可变**、按内容寻址：`<安全域>/<sha256 前两位>/<sha256>`                                                            | 同样的内容只存一份；写过就不改，坏了能用摘要查出来                           |
| B4   | **去重只在一个安全域里做**，不跨域共享「已经有了」的结果（安全域见第 2.1 节）                                                     | 跨域去重会泄露「别的模块存过同一份文件」                                     |
| B5   | 数据库照旧管业务：附件编号、权限、审计、版本、所属业务都留在原来的表；对象存储只放字节                                            | 权限与审计的逻辑一处不动；对象存储坏了，库里仍知道「谁、哪一份、多大、摘要」 |
| B6   | 每个对象在库里登记：所属安全域、key、长度、SHA-256、写入 / 校验 / 备份状态（`794` 的 `blob_objects`，第 3 节）                    | 备份清单、GC、对账都从这张表读                                               |
| B7   | **业务事务不等对象存储**：先在事务外写好对象并读回校验，再开事务登记；事务里只插行                                                | 与 `AGENTS.md`「事务里不等外部调用」一致；对象写一半不留在事务里             |
| B8   | **默认关**；先上「能读库外」的版本，确认没问题后才开「新写放库外」；新旧双读，旧数据不动也照样能读                                | 回退时旧程序还能读旧数据；新写开之前，库外是空的                             |
| B9   | 对象存储写不进去（掉盘、错挂载、写满）就**拒绝这一次上传**，不回落到系统盘、不偷偷写回数据库                                      | 回落系统盘会把盘写满、备份漏掉；写回库里又回到老问题                         |
| B10  | 读：只给经过服务端鉴权的请求，逐次鉴权；**短链只给明确允许的类型**（第 5 节）                                                     | 现在的附件都要登录看；不因为换了存储就变成公开链接                           |
| B11  | 一份数据库备份对应一份**不可变的对象清单**；清单里的对象没有都到位（复制没完、密钥缺失、摘要不符），整份备份就不算成功（第 6 节） | 只有库没有文件的备份恢复不了                                                 |
| B12  | **GC 保守**：业务引用、备份清单、历史版本、回退窗口、在途上传，任何一处还引用就不删；进隔离区，隔离期满再查一次才删（第 6.3 节）  | 删错了没法从备份里找回                                                       |
| B13  | 旧列最后才清，分批清；物理空间回收（`VACUUM FULL` 之类）另找窗口                                                                  | 回退要用旧列；回收空间要锁表                                                 |

### 2.1 安全域

一个安全域一个目录前缀，域与域之间不去重、不互读：

| 安全域     | 表                                                                          | 说明                                                                                       |
| ---------- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| `training` | `training_blob_chunks`                                                      | 首批（试点）；暂存块 `training_upload_chunks` 也在这个域，用单独的前缀 `training-staging/` |
| `oa`       | `oa_attachments`                                                            | 原图（`data`）迁库外；缩略图（`thumb` ≤ 200 KB）照 `BLOB_OFFLOAD_S3_S7.md` 第 7 节留库     |
| `payroll`  | `oa_payroll_files`                                                          | 只放密文；`iv`、`tag` 留在库里，密钥照旧不进库、不进对象存储                               |
| `erp`      | `erp_images`、`erp_files`                                                   |                                                                                            |
| `govflow`  | `gf_files`                                                                  | 截图、证据原件、PDF、设计母版分开登记种类                                                  |
| `design`   | `design_asset_versions`、`studio_assets`                                    |                                                                                            |
| `media`    | `emenu_images`、`technician_photos`、`floorplan_originals`、`legacy_images` | 对内展示的图片                                                                             |

小程序线的 `mp_images` 不在主线范围；要迁由小程序线另开。短打印任务不当附件迁出。

## 3. 迁移号登记

主线从 `794` 起（`docs/ROADMAP.md` 第 7 节）。这个专项先登记 **`794`–`799`**，这一阶段一个也不用：

| 号    | 用途                                                                                                                                                                                                | 哪一阶段     |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ |
| `794` | `blob_objects`（对象登记：安全域、key、长度、SHA-256、状态、时间）、`blob_manifests`（每份备份的对象清单）；`training_blobs` 加 `storage`（`db` / `external`，默认 `db`）；外键与约束先 `NOT VALID` | S1 兼容层    |
| `795` | 不开事务：核对 `794` 的约束、建索引                                                                                                                                                                 | S1           |
| `796` | `blob_gc_quarantine`（进隔离区的对象、进的时间、第二次核对的结果）                                                                                                                                  | S4           |
| `797` | OA、ERP、GovFlow 的 `storage` 列（照 `794` 的写法）                                                                                                                                                 | S6           |
| `798` | 其余模块的 `storage` 列                                                                                                                                                                             | S6           |
| `799` | 清旧列两层守卫与封口台账 `blob_purge_seals`（不自动删数据；大量清列由 `blob-purge-db-copies` 按批执行，`--validate` 挂并核验表级 CHECK）                                                            | S7（8.3.86） |

照 `AGENTS.md`：

- 新表写 `COMMENT ON TABLE`，长度列注明单位（字节）。
- 新外键同时建索引。
- 外键、CHECK 先 `NOT VALID` 再 `VALIDATE`。
- 每个号配回滚脚本 `docs/rollback/<号>_*.down.sql`。
- 用到的号在 ROADMAP 第 7 节补一行写明文件名与回滚脚本。

## 4. 兼容层（S1：默认关）

### 4.1 接口

`src/server/lib/blob-store.ts`：

```ts
interface BlobStore {
  /** 写一个对象：临时文件 → fsync → 改名到 key → 读回算 SHA-256 → 对得上才算写好。已有同 key 同摘要的直接算写好 */
  put(domain: Domain, sha256: string, body: Readable, size: number): Promise<{ key: string }>;
  /** 读整个对象，边读边核对长度；读完摘要不符就报错（不给半截内容） */
  get(key: string): Promise<Readable>;
  /** 读一段（Range/206 用）；不在这里核对整体摘要，校验任务另外跑 */
  getRange(key: string, start: number, end: number): Promise<Readable>;
  /** 有没有、多大（备份清单、对账用） */
  stat(key: string): Promise<{ size: number } | null>;
  /** 只给 GC 用；业务代码不调 */
  remove(key: string): Promise<void>;
}
```

- 删不在业务接口里：业务上的「删附件」照旧只改库里的引用，对象由 GC 收（B12）。
- 每个后端都要过同一套用例（第 4.4 节）。

### 4.2 后端

| 后端    | 什么时候用              | 说明                                                                        |
| ------- | ----------------------- | --------------------------------------------------------------------------- |
| `local` | 部署                    | 写到 `YUZU_BLOB_DIR`（专用卷的挂载点）                                      |
| `sim`   | 设计、试点、测试        | 本地模拟：写到临时目录，可以注入掉盘、写满、慢、读到坏字节，用来测第 4.4 节 |
| `oss`   | 以后（S5 店主定了才做） | 只做适配，不在这一阶段买、不在这一阶段接                                    |

`local` 的防护（B9）：

- **专用卷的标记文件**：卷的根目录放 `.yuzu-blob-volume`，里面写这个实例的 `YUZU_INSTANCE` 与卷编号。启动时、每次写之前核对；没有、对不上（错挂载、挂到了别的实例的卷、卷没挂上而落在系统盘的空目录）就拒绝写，健康检查报错。
- **不是独立挂载点也拒绝**：`YUZU_BLOB_DIR` 和根目录在同一个设备上（`stat` 的 `dev` 相同），视为没挂卷。
- **剩余空间**：低于阈值（默认 5 GB 与 5% 取大）拒绝写，健康检查报警。
- 拒绝写时：这一次上传回明确的错误（「附件存储不可用，请联系管理员」），已经存在库里的旧附件照旧能读。

### 4.3 开关与读写

设置项 `blob_offload`（照 `docs/CONVENTIONS.md` 的开关写法；这个开关**默认关**，与「功能开关默认开」的约定不同，因为它改的是数据放在哪，要店主定了才开）：

| 档            | 写                                                   | 读                                                             |
| ------------- | ---------------------------------------------------- | -------------------------------------------------------------- |
| `off`（默认） | 照旧写库                                             | 照旧读库；看到 `storage = 'external'` 的行也能读库外（兼容读） |
| `read`        | 照旧写库                                             | 同上；另外跑后台核对：库外对象都在、摘要对                     |
| `write`       | 新写放库外，库里登记 `blob_objects`、行标 `external` | 双读：按行的 `storage` 读                                      |

- 兼容读从 S1 起就在代码里，开关关着也生效。所以先上 S1 的版本，回退到 S1 以后的任何一版，都读得了库外的新写。
- 切回 S1 **以前**的旧程序以前，先把只在库外的新写搬回库里：`cli blob-pull-back`，按记录断点续搬、搬完逐个核对摘要（S2 实现）。

写的顺序（B7）：

1. 事务外：内容流进对象存储（`put`），读回核对摘要。
2. 事务里：登记 `blob_objects`（`stored`）与业务行。照旧带操作编号，照旧行锁、照旧加锁顺序（`docs/LOCKING.md` 培训那一节加一行）。
3. 第 2 步失败：对象留着没人引用，GC 按第 6.3 节收；同一编号重提时，`put` 发现已有同 key 同摘要，直接算写好。

### 4.4 S1 要有的用例（合成数据）

| 情况                                                         | 预期                                             |
| ------------------------------------------------------------ | ------------------------------------------------ |
| 卷没挂（标记文件不在）、挂错（实例编号不对）、目录在系统盘上 | 拒绝写，健康检查报错；不写系统盘                 |
| 写满（剩余空间低于阈值、写到一半 `ENOSPC`）                  | 这一次上传失败，临时文件删掉，库里不登记         |
| 写到一半进程退出                                             | 临时文件不算对象；下次启动清理；同一编号重提照常 |
| 同一内容并发写两次、同一编号重试                             | 只有一个对象、一行登记                           |
| 读到坏字节（摘要不符）、对象丢了                             | 报错并记审计，不给半截内容；后台核对列出来       |
| `YUZU_BLOB_DIR` 指错目录、权限不对                           | 启动时报错                                       |
| 开关 `off` 时                                                | 行为与现在完全一样（现有培训用例全过）           |

### 4.5 S1 做到了哪（8.3.49）

代码：

- `src/server/lib/blob-store.ts`：接口 `BlobStore`、`local` 与 `sim` 两个后端（同一个 `FsBlobStore`，`local` 多核对卷，`sim` 可以注入写不进去、写到一半写满、慢）；
  key、写的顺序、读的核对照第 4.1 节。启动时打开（`initBlobStore`），各模块按 `deps.config` 取（`blobStoreOf`）。
- `src/server/modules/blobs.ts`：开关 `blob_offload`（`settings` 一项 `{ mode }`，没设过是 `off`）、对象登记 `registerBlobObject`（`ON CONFLICT (key)`，同一安全域同一份内容一行）、
  后台核对 `verifyBlobObjects`、健康状况。
- `src/server/modules/training-blobs.ts`：培训文件的读（从 `training.ts` 搬出来），按 `training_blobs.storage` 分开读；开关关着也读库外（兼容读）。
- 迁移 `794`、`795`（第 3 节），回滚 `docs/rollback/795_blob_offload_validate.down.sql`、`docs/rollback/794_blob_offload.down.sql`（有放在库外的培训内容时 794 的回滚拒绝执行）。

这一版**不写库外**：没有任何业务写入会调 `put`。开关只能换成 `off` 或 `read`（`write` 回 `BLOB_WRITE_NOT_READY`，S2 开放）；`read` 每 6 小时核对一轮登记过的对象（S1 没有登记，核对什么也不做），换成 `read` 先核对卷能用。

健康与运维：

- `/api/health` 多一项 `blobStore`：没配 `YUZU_BLOB_DIR` 为 `null`；配了是 `{ ok, problem }`，`problem` 只报代号（`unwritable` 没有读写权限、`marker_missing` 标记文件不在、`marker_mismatch` 标记对不上这个实例、`same_device` 和根目录同一个设备、`low_space` 空间不够）。卷不对 HTTP 照旧 200（库里的附件照旧能读，重启也修不好卷），看门狗不会因此重启应用。
- `/api/admin/runtime`（店主）多一项 `blobStore: { mode, health }`。
- 读库外对象丢了、摘要不对：回 `500 BLOB_MISSING` / `BLOB_CORRUPT`（JSON，不是半截文件），记审计 `blob_read_failed`（「附件读取失败」）；没配专用卷却有库外的行：回 `503 BLOB_STORE_UNAVAILABLE`。
- 运维命令（`docs/COMMANDS.md`）：`blob-check [--verify]` 看开关、卷、培训内容放在哪、登记的对象，`--verify` 逐个核对；`blob-mode <off|read> --operator <店主账号>` 换开关（记在店主名下）。

专用卷怎么准备（服务器管理助手；S2 开 `write` 之前做好，S1 不要求）：

1. 给这台机器挂一块单独的盘或独立卷（门店 Mac mini 外接盘、阿里云数据盘），不和系统盘同一个设备。
2. 卷的根目录放标记文件 `.yuzu-blob-volume`，内容 `{"instance":"<这台的 YUZU_INSTANCE>","volume":"<自己起的卷编号，如 macmini-blob-1>"}`；应用的运行账号能读写这个目录。
3. Docker 部署在 `compose.yaml` 旁边建 `compose.override.yaml`（不进 Git），把卷挂进 `app`（读写）与 `backup`（只读 `:ro`，S3 起备份服务用来增量拷贝库外对象）容器并设 `YUZU_BLOB_DIR`：

   ```yaml
   services:
     app:
       environment:
         YUZU_BLOB_DIR: /var/lib/yuzu-blob
       volumes:
         - /Volumes/yuzu-blob:/var/lib/yuzu-blob
     backup:
       environment:
         YUZU_BLOB_DIR: /var/lib/yuzu-blob
       volumes:
         - /Volumes/yuzu-blob:/var/lib/yuzu-blob:ro
   ```

4. 更新以后在容器里跑 `node dist/server/cli.js blob-check`：卷「能写」才算准备好；`YUZU_BLOB_DIR` 指的目录不在、没有读写权限时应用起不来（日志里写明）。

### 4.6 S2 做到了哪（8.3.52）

店主 2026-12-04 定「S2 开始做」。开关照旧默认 `off`；**不开 `write` 时行为与 8.3.51 完全一样**（现有培训用例全过）。不加迁移。

写（开关 `write`）：

- 完成上传（`completeUpload`）：照旧先在事务外读暂存的块算摘要、核对文件头；再不加锁核对一遍总量（超了就不白写一个对象）；
  已经有这份内容（库里、库外都算，同一安全域去重）的沿用，不再写；新内容在事务外按块写进库外（`put`：临时文件 → fsync → 改名 → 读回核对摘要），
  再在事务里照旧锁上传一行、加锁核对总量，登记 `blob_objects`、内容行标 `external`，库里不放块、暂存的块照旧清掉。
- 写不进去（没配专用卷、卷不对、写到一半写满、读回不对）：这一次回 `503 BLOB_STORE_UNAVAILABLE`「附件存储不可用，请联系管理员」，**不回落库里、不写系统盘**（B9），
  不登记、临时文件删掉、认领放掉；暂存的块还在，卷修好以后同一次上传再点完成照常。页面把这个错误当成「明确没登记」（只在事务外写库外时回），不当网关的 503，也不自动重发。
- 对象写好了而登记没成（超额、作废、进程退出）：对象留着没人引用，GC 收（第 6.3 节，S4）；同一份内容再传时 `put` 认得已经写好。
- 换成 `write` 照 `read`：先核对专用卷能用，没配 `YUZU_BLOB_DIR`、卷不对都拒绝。

回填（`blob-backfill --domain training --operator <店主账号> [--limit N]`，第 7.2 节第 4 步）：

- 开关要是 `write`（不然拒绝 `BLOB_MODE_NOT_WRITE`）。还在库里的一份一份来：事务外按块读出、`put`（核对输入的摘要、读回），再在事务里锁那一行内容（`FOR UPDATE`）、登记对象、改标 `external`，一份记一条审计「附件回填到库外」。
- 断点续传靠行本身：中途停了（杀进程、卷写满），已改标的不再碰，再跑从剩下的接着来；写好对象还没改标就退出的，再跑时 `put` 认得已经写好。
- 库里的块对不上摘要的不搬（记下来，接着搬别的）；卷用不了就停下。全部搬完再把培训的库外对象全量读回、逐个核对摘要。
- **库里的块不删**（双读期间旧列不清，B13；S7 才清）：回填以后按库外读，库里那份留着给回退用。所以回填当时不减备份，减的是开 `write` 以后新传的。

搬回库里（`blob-pull-back --domain training --operator <店主账号> [--limit N]`，第 4.3 节）：

- 开关不能是 `write`（不然拒绝 `BLOB_MODE_IS_WRITE`：边搬边有新写到库外）。库外的一份一份来：库里的块已经在、核对得上（回填过的）就不用再拷；
  不在、不对就从库外读（整份核对摘要）、按 4 MB 一块写进库里（同一块重写：上次搬到一半的接着覆盖），写完从库里读回核对长度与摘要，对上了才在事务里锁那一行内容、改标 `db`、记审计「附件搬回库里」。
- 对象丢了、坏了的那一份不改标（记下来，接着搬别的）；修好再跑接着来。没配专用卷也能跑（回填过的照样搬回）。库外的对象不删（GC 收）。
- 全部搬回以后 `794` 的回滚执行得了，S1 以前的旧程序按块读得出全部文件。

两个命令都记在店主账号名下，打印搬了几份、没搬成几份、还剩几份；有没搬成的、停在半路的，退出码非 0。`blob-check --verify` 改用同一个全量核对。

用例：`tests/blob-offload-write.test.ts`（合成数据，第 7.2 节第 3–5 步：写库外、去重、同一编号重提、历史版本、配额、作废、卷用不了与写满、回填的断点续传、全量核对、搬回、回滚 `794` 后按旧结构读、再升级）。

### 4.7 S3 做到了哪（8.3.58）

不加迁移（`blob_manifests` 与 `blob_objects.backed_up_at` 已在 `794` 建好）；**开关默认 `off`、没有库外对象时备份与恢复行为和 8.3.52 一样**（生成空清单、不建 `blobs/`、不要求配置 `YUZU_BLOB_DIR`）。

- **公共引用表清单与清单计算**（`src/server/modules/blobs.ts`）：`blobObjectRefTables()` 统一列出所有引用 `blob_objects` 的业务表（现为 `training_blobs.object_id`，供 S3 清单与 S4 GC 共用；用例按 `pg_constraint` 外键比对，新模块漏登记即失败）。`createBackup` 在 `restoreAndInspect` 试恢复出的临时库（补跑迁移之前）算 `blob-manifest-v1` 清单（改掉原设计第 6.1 节的 `pg_dump --snapshot`，避免在活库开超过 2 分钟 `idle_in_transaction_session_timeout` 的长事务；临时库本身就是 `.dump` 的快照），从导出到对象拷完持有会话级共享咨询锁 `blob_gc`（`withBlobGcSharedLock`，不开启事务）。
- **对象增量进备份目标、登记活库与失败标记**（`src/server/ops/backup-blobs.ts`、`src/server/ops/backup.ts`）：备份目标 `<BACKUP_PATH>/blobs/<key>` 按内容寻址增量拷贝（已在且长度与 SHA-256 相符跳过；新拷经 `.tmp/` 临时文件 → fsync → 原子改名 → 目录 fsync → 读回核对，权限 `0o644` 便于宿主异地上传与恢复读取）。备份旁写 `<备份文件名>.blobs.json`，`.json` 说明追加 `blobsManifest`、`blobCount`、`blobBytes`、`blobDigest`、`missingBlobs`；活库按保留期登记 `blob_manifests`（`hourly` 用 `BACKUP_HOURLY_KEEP_HOURS`，其余用 `BACKUP_KEEP_DAYS`）并回写 `blob_objects.backed_up_at`。若任一对象缺失、损坏或专用卷未挂，备份文件照旧保留但 `verified: false` 并列出缺失对象。
- **数据指纹算法兼容**（`src/server/ops/fingerprint.ts`）：升级默认指纹算法为 `rows-md5-sorted-v2`（排除 `blob_manifests` 与 `blob_objects` 的运维状态/时间列，仅纳入不可变引用列，避免备份回写 `backed_up_at` 或后台核对改变指纹），同时保留 `rows-md5-sorted-v1` 分支供 `verifyBackup` 与 `cli.js fingerprint --algorithm` 继续核对旧备份。
- **清理**（`pruneBackups`、`pruneBackupBlobs`）：按保留期删旧备份时一并删除 `.blobs.json`；`blobs/` 里的对象仅在**所有**仍保留的备份清单都不再引用、没有进行中的 `.partial` 且任一保留清单均完好时才删。
- **核验、恢复与部署编排**（`compose.yaml`、`scripts/lib/common.sh`、`restore.sh`、`rollback.sh`、`verify-backup.sh`、`src/server/cli.ts`）：`compose.yaml` 的 `app` 与 `backup` 服务透传 `YUZU_BLOB_DIR`（默认空不挂卷，启用时在 `compose.override.yaml` 挂载）。新增 `cli.js verify-blobs` 与 `restore-blobs`；`verify-backup.sh` 核对 `.blobs.json`、备份目录 `blobs/` 及临时库重算的清单 `digest`；`restore.sh` 与 `rollback.sh` 恢复前先核对清单（缺对象列出并拒绝动库，正式环境 `RESTORE-PRODUCTION` 当面确认不可绕过），恢复数据库后把缺失对象原子拷入 `YUZU_BLOB_DIR`（已有且相符跳过），再核对数据指纹与恢复库清单 `digest`，全部一致才启动应用；无 `.blobs.json` 的旧备份照旧兼容。
- **异地副本（方案 a，店主 2026-12-05 已确认）**（`scripts/offsite-copy.sh`）：若备份旁有 `.blobs.json`，先按 `key` 增量加密上传新对象到对端 `blobs/<key>.age`（对端账号照旧只能写不能删），再按 `.blobs.json.age` → `.json.age` → `.dump.age` 顺序上传；本地缺对象时拒绝上传 `.dump.age`；无库外对象时不产生任何 `blobs/` 传输。上线启用前仍需配合运维规划服务器 A 端 `blobs/` 清理策略。

用例：`tests/blob-backup-manifest.test.ts`（9 项合成与脚本测试）、`tests/backup.test.ts`（补充 `v1` 旧指纹兼容验证）、`tests/compose-config.test.ts`（`YUZU_BLOB_DIR` 透传验证）。

### 4.8 S4 做到了哪（8.3.63）

加迁移 `796_blob_gc_quarantine.sql`（回滚脚本 `docs/rollback/796_blob_gc_quarantine.down.sql`）；**开关 `blob_gc` 默认关（`enabled: false`），关着时手动 `blob-gc` 只输出预览报告，定时任务什么都不做，绝不挪动也不删除任何文件**。

- **隔离区表与对象状态扩展**（迁移 `796`）：放宽 `blob_objects.status` 约束增加 `quarantined`（已移入同卷隔离区）、`deleted`（隔离期满已清理，台账留痕）；新建 `blob_gc_quarantine` 记录每个隔离对象的 `object_id`（孤儿文件可空）、`domain`、`key`、`sha256`、`size_bytes`、`status`（`quarantined` / `restored` / `purged`）、`reason`（`unreferenced` / `orphan_file`）、进入/到期/拿回/清理时间与操作人，部分唯一索引保证同一 `key` 同时只有一条活跃隔离记录。回滚脚本在存在 `quarantined` 隔离记录或 `quarantined`/`deleted` 对象时拒绝执行。
- **对象存储同卷隔离原语**（`src/server/lib/blob-store.ts`）：新增 `quarantinePathOf`（`.quarantine/<domain>/<前两位>/<sha256>`）、`quarantine`（同卷原子改名移入隔离区）、`restoreQuarantined`（校验长度与 SHA-256 后原子改名放回在线路径）、`removeQuarantined`（删除隔离副本）、`listObjects`（扫描在线目录）。隔离/恢复/清理/扫描要求卷已挂载且可写，**允许 `low_space`**（因为隔离与清理正是为了腾出空间），但 `marker_missing`、`marker_mismatch`、`same_device`、`unwritable`、`simulated` 一律拒绝。同内容在隔离期内再次 `put` 时，通过同卷硬链接复活在线路径且保留隔离副本直到调用方事务提交后再清理，事务回滚绝不破坏隔离区。
- **四条件同时满足与未登记孤儿保护**（`src/server/modules/blob-gc.ts`）：
  1. 无业务行引用：复用 S3 的 `blobObjectRefTables()` 按 `object_id` 与 `key` 扫描全部业务引用表（不过滤历史版本与软删除行）；
  2. 不在任何仍保留的备份清单里：`blob_manifests.expires_at IS NULL OR expires_at > now`；
  3. 不在回退窗口里：最近一次切换 `blob_offload` 开关、执行 `blob_backfilled` 或 `blob_pulled_back` 之后 `rollbackWindowDays` 天内（默认 30 天）整个安全域不收；
  4. 不在在途上传里：扫描 `status = 'open'` 的 `training_uploads`（所有块齐且长度命中候选时逐块流式算精确 SHA-256 保护；未传完的按 `size_bytes` 保守保护）。
     未登记在 `blob_objects` 里的磁盘孤儿文件除上述四条件外还必须满足改名时间早于 24 小时，且同样先进隔离区。隔离期（默认 7 天）满后再次按四条件重查，全过才真删 `.quarantine/<key>` 并把台账标 `purged`（不删台账行）、`blob_objects` 标 `deleted`；期满前或期满复查时发现重新被业务引用、进活跃备份清单或命中在途上传，则自动原样拿回（`restored`），绝不误删。
- **并发互斥与后台任务**（`src/server/modules/blobs.ts`、`training.ts`、`training-blob-moves.ts`、`jobs.ts`）：`completeUpload`、`backfillTrainingBlobs`、`pullBackTrainingBlobs` 与 S3 的 `createBackup` 一致，从事务外读写对象到事务提交后全程在同一保留连接上持 `withBlobGcSharedLock`（共享咨询锁 `blob_gc`，排在所有业务锁之前，避免连接池耗尽死锁）；`runBlobGc` 持非阻塞独占锁 `withBlobGcExclusiveTryLock`（拿不到立即跳过本轮）；`restoreQuarantinedBlob` 持阻塞独占锁 `withBlobGcExclusiveLock`。`registerBlobObject` 在重新登记处于隔离区的对象时自动把隔离台账标为 `restored` 并记审计；`verifyBlobObjects` / `verifyAllBlobObjects` 跳过 `quarantined` 与 `deleted` 对象。每 6 小时定时任务（`jobs.ts`）仅在 `blob_gc.enabled = true` 时运行。
- **运维命令与审计**（`src/server/cli.ts`、`src/server/lib/audit.ts`、`src/client/features/admin/AuditTab.tsx`）：新增 `blob-gc [--dry-run] [--domain 安全域] --operator <店主账号>`、`blob-gc-restore <对象key> --operator <店主账号>`、`blob-gc-mode <on|off> [--quarantine-days N] [--rollback-days N] --operator <店主账号>`；`blob-check` 同步输出 GC 开关、窗口与当前隔离区计数；审计动作新增 `blob_gc_quarantined`（「附件移入隔离区」）、`blob_gc_restored`（「隔离区附件拿回」）、`blob_gc_purged`（「隔离区附件清理」）。

用例：`tests/blob-gc.test.ts`（默认关干跑与定时空转、四条件逐一保护、24 小时孤儿阈值、人工拿回、期满复查真删、期满前重传与入清单自动拿回、双连接真实并发互斥、`796` 回滚拒绝与干净回滚重升）、`tests/blob-store.test.ts`（隔离区原语、`low_space` 放行与硬链接回滚安全）。

### 4.9 S5 做到了哪（8.3.74）

店主 2026-12-05 拍板选**方案 1（复用既有 `age` 公私钥加密，不新增第二套密钥；复用既有华南 1 深圳私有 OSS 桶 `yuzu-backup-1469493255917476`，另开独立前缀 `blob-offsite/v1/` 与独立只写不删不覆盖最小权限 RAM 子账号）**。不加迁移，零新增第三方 npm 依赖，**默认全部关闭（不配 OSS 凭据、不设 `BLOB_OFFSITE_REQUIRE_KEY_CHECK=true` 时现网行为与 8.3.73 完全一致）**。

> **相对 `BLOB_OFFLOAD_S3_S7.md` 第 6 节原草案的变更说明**：原草案曾提议每个对象用 `.env` 里的对称密钥做 AES-256-GCM 加密。按店主 2026-12-05 拍板改为复用门店既有 **`age` v1（X25519 + HKDF-SHA256 + ChaCha20-Poly1305 STREAM 64 KiB）** 非对称加密：① 零新增密钥保管负担（与现有 Mac mini 数据库备份上传 OSS 及 `offsite-copy.sh` 共用同一把离线私钥）；② 线上上传只需公钥 `AGE_RECIPIENT=age1...`，私钥绝不放进门店 `.env` 或容器，安全性更高；③ 密文与官方 `FiloSottile/age` CLI 字节级互通，灾难恢复时即便没有 yuzu 程序也能直接用 `age -d -i key.txt` 解开。

- **零依赖流式 `age` v1（X25519）实现**（`src/server/lib/age-x25519.ts`）：基于 Node.js 原生 `node:crypto`，64 KiB STREAM 分块常数内存加解密；严格 Bech32（`const=1`）、RFC 7748 拒全零共享密钥、无填充规范 Base64、Header HMAC-SHA256 恒定时间比对、防截断、防尾部拼接、非首块拒空尾块；支持多公钥加密（便于密钥轮换）与多私钥密钥文件解密；显式拒绝把私钥（`AGE-SECRET-KEY-`）填入 `AGE_RECIPIENT`。已通过 C2SP/CCTV 官方 `x25519`、`x25519_low_order`、`hmac_bad` 向量校验。
- **阿里云私有 OSS V4 客户端与模拟后端**（`src/server/lib/oss-client.ts`）：接口层只暴露 `head` / `putImmutable` / `getToFile`（**不提供 delete 与覆盖写**）。`AliyunOssOffsiteStore` 实现阿里云 `OSS4-HMAC-SHA256` 签名，PUT 强制带 `x-oss-forbid-overwrite: true` 与 `Content-MD5`（对端返回 `409 FileAlreadyExists` 视为 `already_exists` 绝不覆盖）；兼容极致最小权限仅 `oss:PutObject`（无 `oss:GetObject`）子账号（HEAD 返 `403` 降级为 `unknown`，靠本地状态标记 + PUT `409` 去重）；正式/试用环境强制 `https://`、`*.oss-<region>.aliyuncs.com` 白名单、拒绝 `-internal.` 与重定向（`redirect: 'error'`）。`SimOffsiteStore` 用本地目录 + POSIX `link` 原子防覆盖模拟 OSS，支持 `unavailable` / `forbidHead` / `failPutKey` 故障注入（仅 `development`/`test` 允许）。
- **增量上传、空盘解密取回与密钥门禁**（`src/server/ops/blob-offsite.ts`、`src/server/ops/backup.ts`、`src/server/cli.ts`）：
  - 远端布局：`<prefix>blobs/<domain>/<p2>/<sha256>.age`（每个对象只传一次）、`<prefix>manifests/<backup>.blobs.json.age`；加 `--include-dumps`（或 `BLOB_OFFSITE_INCLUDE_BACKUPS=true`）时在全部对象就绪后按 `dumps/<backup>.blobs.json.age` → `.json.age` → `.dump.age` 顺序上传；本地已传状态标记按无密钥规范 `targetId` 分命名空间存放在 `<backupDir>/.offsite-oss/targets/<sha256前32位>/{blobs,files}/`（切换桶、地域、端点或前缀时自动失效，不会跳过新目标）；任一本地对象缺失或 SHA-256 不符时拒绝上传该份清单与 `.dump.age`。
  - 运维命令（不连数据库，适合宿主机 `launchd`/`cron` 执行）：`blob-offsite-check [--identity-file <私钥>] [--probe]`、`blob-offsite-push [--manifest … | --backup-dir …] [--include-dumps] [--dry-run]`、`blob-offsite-pull (--manifest … | --backup …) [--identity-file <私钥>] [--dest <专用卷> | --to-backup-dir <目录> [--with-dump] | --verify-only] [--check-db]`；**显式拒绝 `--identity` 明文私钥参数**（防止进 `ps` 进程列表与 shell history）；写回专用卷强制走 B9 专用卷防护。
  - 密钥门禁（B11 / 第 6.1 节）：`compose.yaml` 的 `backup` 服务仅透传非机密 `AGE_RECIPIENT` 公钥与 `BLOB_OFFSITE_REQUIRE_KEY_CHECK`（默认 `false`），**绝不把 OSS 凭据或 `age` 私钥放入容器**。开启门禁后 `createBackup` 若缺公钥、误填私钥或（演练传入私钥时）不配对，标 `verified: false` 并记 `offsiteCheckError`；`verifyBackup` 支持可选核验密钥与远端密文可解开性。
- **线上启用前运维提醒（服务器管理助手操作）**：
  1. 复用既有深圳私有桶 `yuzu-backup-1469493255917476` 时，当前全桶存在 35 天生命周期规则——**启用 S5 上传前务必在 OSS 控制台把 35 天规则限定到旧备份前缀**（如 `mac-mini-local-backups/`），不要作用于 `blob-offsite/v1/`，避免误删长期保留的库外对象；
  2. 为 `blob-offsite/v1/*` 新建独立最小权限 RAM 子账号（仅允许 `oss:PutObject`，不给 `oss:DeleteObject`、不给覆盖权限），恢复演练时另用离线只读凭据（`oss:GetObject`）与店主离线保管的 `age` 私钥；
  3. 网络白名单仅放行 `yuzu-backup-1469493255917476.oss-cn-shenzhen.aliyuncs.com`（443/HTTPS）。

用例：`tests/blob-offsite-unit.test.ts`（C2SP/CCTV 官方 `age` 向量、64 KiB 块边界流式互通、OSS V4 签名与本机 HTTP 模拟 OSS 防覆盖/403/拒重定向/SSRF 白名单、增量推送/按目标隔离状态标记/干跑/缺损拒传/篡改拒解/B9 防护/CLI 拒明文私钥）、`tests/blob-offsite-restore.test.ts`（隔离库密钥门禁与销毁本地备份/原卷后的空盘端到端恢复验证）、`tests/compose-config.test.ts`（验证 OSS 凭据与 `age` 私钥不进容器）。

### 4.10 S6 第 1 批做到了哪（8.3.79，迁移 `797`）

店主 2026-12-05 指示开做 S6。本批落地第 1 批三张表（`oa_attachments.data`、`erp_files.data`、`gf_files.content`），**各安全域独立开关且默认全部 `off`**（不改线上默认行为；即使顶层 `blob_offload.mode` 已是 `write`，`oa` / `erp` / `govflow` 仍默认 `off`，必须显式 `blob-mode write --domain <域>` 才开新写）。

> **相对早期设计条目的两处明确口径**（与 `BLOB_OFFLOAD_S3_S7.md` 第 7 节对齐）：
>
> 1. `oa_attachments.thumb`（≤ 200 KB 缩略图）保留在库内，仅把原文件 `data` 迁库外（已同步更新第 2.1 节表格）。
> 2. `gf_files` 为业财法取证原件且 `screenshotReusedIn` 按精确 SHA-256 检测微信 OK 截图复用，因此两个上传入口（`createSpecial` / `backfillSpecial`）保留原始字节不做客户端有损重压，在服务端统一走 `validateGfFile`（保留 5 MB 限额与魔数格式校验，并接入 `imageSize` 拦截超 4000 万像素 / 单边超 16384 的像素炸弹）。

- **迁移 `797` 与回滚**（`src/server/migrations/797_blob_offload_batch1.sql`、`docs/rollback/797_blob_offload_batch1.down.sql`）：
  - `oa_attachments`、`erp_files`、`gf_files` 各加 `storage text NOT NULL DEFAULT 'db'`（常量默认不重写表）、`object_id bigint`（外键 `blob_objects(id)` + 部分索引 `WHERE object_id IS NOT NULL`），内容列去掉 `NOT NULL`，加 `storage_check`（`db` 必有内容且 `object_id IS NULL`；`external` 必有 `object_id`，回填保留旧列至 S7，B13）；全部约束与外键先 `NOT VALID` 再 `VALIDATE`；已重新生成 `docs/DATA_DICTIONARY.md`。
  - `erp_files` 与 `gf_files` 原有的 `append_only` 触发器（`yuzu_forbid_mutation`）替换为 `yuzu_erp_files_guard()` / `yuzu_gf_files_guard()`：仍严禁 `DELETE` 与修改任何业务列/摘要，仅放行 `db → external`（保留原字节不变）与 `external → db`（库内直接用 PG 内置 `octet_length()` 与 `encode(sha256(...), 'hex')` 复核字节与登记摘要完全一致）。
  - 回滚脚本 `797_blob_offload_batch1.down.sql` 在三张表任一存在 `storage = 'external'` 或内容列为空时拒绝执行；全部 `blob-pull-back` 搬回后可干净回滚并恢复 `yuzu_forbid_mutation()` 触发器与 `NOT NULL`。
- **分安全域开关、引用清单与 GC 回退窗口**（`src/server/modules/blobs.ts`、`src/server/modules/blob-gc.ts`）：
  - `blob_offload` 扩展为 `{ mode, domains?: { oa?, erp?, govflow? } }`（完全向后兼容旧 `{ mode }` 行：`training` 未单独设时沿用 `mode`，`oa` / `erp` / `govflow` 默认 `off`）；`runBlobVerify` 任一域非 `off` 即执行；`blobSummary` 与 `blob-check` 展示分域档位与各表 `db / external` 份数。
  - `blobObjectRefTables()` 补齐 `oa_attachments`、`erp_files`、`gf_files`，自动接入 S3 备份清单（`queryBlobManifestObjects`）、S4 GC 引用保护与 `pg_constraint` 外键防漏用例。
  - S4 GC 回退窗口（条件 3）支持按 `detail.domain` 分域生效：单独切换某个安全域只保护该域 30 天，全局切换（无 `domain`）或无审计的直接改表仍保守保护全部域。
- **通用搬运器与 CLI**（`src/server/modules/blob-moves.ts`、`src/server/modules/training-blob-moves.ts`、`src/server/cli.ts`）：
  - 按安全域登记搬运规格（`training` 走 4 MB 分块表，`oa` / `erp` / `govflow` 走单列 `bytea` 通用搬运，主键游标分页 + 单行按需读出常数内存）；`training-blob-moves.ts` 保留兼容导出。
  - `blob-mode` 支持 `--domain <training|oa|erp|govflow>`；`blob-backfill` / `blob-pull-back` 支持 `--domain <training|oa|erp|govflow>`（回填保留旧列 B13 并在全部搬完后做该域全量核对；搬回在库内旧副本完好时不需挂卷）。
- **三模块兼容读与事务外库外写（B4 / B7 / B8 / B9 / B10）**：
  - **OA（`oa`）**：`src/server/modules/oa/attachments.ts` 上传带快路径 `client_key` 幂等复查，写库外时持 `blob_gc` 共享锁在事务外 `store.put`（不可用报 `503 BLOB_STORE_UNAVAILABLE` 不回落库里），事务内登记并置 `data = NULL`（`thumb` 照旧留库），提交后清理隔离区硬链接；下载与 `oa/faces.ts`（`approvedPhotos`）、`oa/punches.ts`（`checkFace` 打卡自拍）全部走 `readBlobBuffer` 兼容读，响应头不变。
  - **ERP（`erp`）**：`src/server/modules/inventory/files.ts` 提供 `storePdf`（含按 `(scope, sha256)` 快路径去重）与供事务内调用方使用的 `preparePdfForTx` / `savePreparedPdfTx`；`sales-invoices.ts` 两处（`issueManually`、`issueViaProvider`）改为事务外持 `blob_gc` 共享锁落盘（回落 `db` 分支强制 `forceDb: true` 绝不在事务内写盘）；全部 7 处读入口（`inventory/files.ts`、`inventory/admission.ts`、`inventory/attachments.ts`、`invoices.ts`、`sales-invoices.ts`、`invoice-qr.ts` 以及原直接联表读 `e.data` 的 `contracts/routes.ts`）统一走 `readFile` 兼容读，不给短链。
  - **GovFlow（`govflow`）**：`src/server/modules/govflow/routes.ts` 两个上传入口（`createSpecial`、`backfillSpecial`）均接入 `validateGfFile` 与事务外持 `blob_gc` 共享锁落盘（`backfillSpecial` 同批按 `sha256` 去重并先做轻量只读预检，且多文件原子保持全 `external` 或全 `db`）；`GET /api/gf/files/:id` 严格**先鉴权再读盘**（越权直接 403，不触发 `blob_read_failed` 审计），不给短链。
- **尚未迁出的其他 `bytea` 表**（对照 `docs/DATA_DICTIONARY.md` 核对）：第 2 批（迁移 `798`）含 `oa_payroll_files.ciphertext`、`design_asset_versions.data`、`emenu_images.data`、`studio_assets.data`、`technician_photos.data`；另有 `erp_images.data`、`floorplan_originals.content`、`legacy_images.data` 留作后续批次评估，`device_jobs.payload` 为短打印任务不迁，`mp_images.data` 属小程序线不改。

用例：`tests/blob-offload-batch1.test.ts`（分域开关隔离、三模块写库外/去重/幂等重提/B4 跨域隔离/鉴权拒越权/卷不可用 503 不回落/OA 缩略图留库与人脸比对兼容读/ERP 合同扫描件与销项开票事务外落盘/GovFlow 像素炸弹拦截与先鉴权后读盘/只追加触发器拦删改与伪造字节/断点续传回填与搬回/S3 清单与 S4 分域回退窗口/797 拒退→搬回→干净回滚→重升）。

### 4.11 S6 第 2 批做到了哪（8.3.81，迁移 `798`）

本批完成 `BLOB_OFFLOAD_S3_S7.md` 第 7 节其余 5 张业务表（`oa_payroll_files.ciphertext`、`design_asset_versions.data`、`emenu_images.data`、`studio_assets.data`、`technician_photos.data`）的库外接入，**新安全域（`payroll` / `design` / `media`）独立开关默认全部 `off`**，不改线上默认行为。

- **迁移 `798` 与回滚**（`src/server/migrations/798_blob_offload_batch2.sql`、`docs/rollback/798_blob_offload_batch2.down.sql`）：
  - 五张表各加 `storage text NOT NULL DEFAULT 'db'`（常量默认不重写表）、`object_id bigint`（外键 `blob_objects(id)` + 部分索引 `WHERE object_id IS NOT NULL`），内容列去掉 `NOT NULL` 并加 `storage_check`（先 `NOT VALID` 后 `VALIDATE`）；已重新生成 `docs/DATA_DICTIONARY.md`。
  - 四张只追加表的触发器（`design_asset_versions_guard`、`emenu_images_append_only`、`studio_assets_append_only`、`technician_photos_append_only`）升级为 `yuzu_design_asset_versions_guard()`、`yuzu_emenu_images_guard()`、`yuzu_studio_assets_guard()`（以主键 `id` 作 64 位 SHA-256）、`yuzu_technician_photos_guard()`：仍严禁 `DELETE` 与修改任何业务列/摘要，仅放行保留旧副本的 `db → external`（B13）与经 PG 内置 `sha256()` 复核一致的 `external → db`；`yuzu_design_append_only()` 仍由 `design_slot_assignments` / `design_assign_fences` 复用，原样保留。
  - 回滚脚本 `798_blob_offload_batch2.down.sql` 在五张表任一存在 `storage = 'external'` 或内容列为空时拒绝执行；全部搬回后恢复 `NOT NULL` 与原有触发器，仅从 `settings.blob_offload.domains` 清理 `payroll` / `design` / `media`（保留 `mode` 与第 1 批设置）。
- **分域开关、引用清单与多表搬运**（`src/server/modules/blobs.ts`、`src/server/modules/blob-moves.ts`、`src/server/cli.ts`）：
  - `BLOB_OFFLOAD_DOMAINS` 扩至 7 个安全域（`training` / `oa` / `erp` / `govflow` / `payroll` / `design` / `media`）；`blobObjectRefTables()` 补齐至 **9 张表**，自动接入 S3 备份清单、S4 GC 跨表引用保护与 `pg_constraint` 外键防漏用例；`blob-check` 输出全部 9 张表的 `db / external` 计数。
  - `blob-moves.ts` 支持 `text` 主键游标（`studio_assets`）、**密文摘要模式**（`oa_payroll_files` 按密文 `sha256(ciphertext)` 寻址，搬回时以 `blob_objects.sha256` 复核，绝不把明文摘要当库外 key）与**多表安全域**（`media` 依次跨 `emenu_images`、`studio_assets`、`technician_photos` 共享 `--limit` 断点续传，全部表清零后才跑该域全量校验）。
- **五张表兼容读与事务外写（B4 / B7 / B8 / B9 / B10）**：
  - **工资条原件密文（`payroll` / `oa_payroll_files.ciphertext`）**：`src/server/modules/oa/payroll.ts` **仅把 AES-256-GCM 密文写进库外**（按密文 SHA-256 寻址，不暴露明文相等性）；`iv`（12B）、`tag`（16B）、`key_id` 留库，密钥照旧不出服务器，解密仅在服务端完成，不给短链；原样重提（同 `sha256` + 同 `key_id`）跳过加密与写盘；下载先鉴权、再核对密钥，再兼容读密文。
  - **Design 素材库（`design` / `design_asset_versions.data`）**：`src/server/modules/design.ts` 上传持 `blob_gc` 共享锁在事务外落盘（同内容去重跳过写盘）；`/api/design/files/:id` 与官网公开接口 `/api/public/website/:name` 均走流式兼容读（整份先核对摘要、Range `206` 先 `stat` 核对长度再 `getRange`），异常在写响应头前抛出以便返回 JSON 错误并记 `blob_read_failed` 审计；保留 `ETag` `304`、`416`、`HEAD` 与逐次鉴权。
  - **媒体图片（`media`：`emenu_images`、`studio_assets`、`technician_photos`）**：三张表共用 `media` 安全域实现跨表内容去重；覆盖电子菜单与菜品管理上传/下载（`emenu/core.ts`、`emenu/routes.ts`、`dishes.ts`）、UI 工作台素材与设计包导出/导入（`studio/index.ts`、`studio/collab.ts`、`studio/published.ts`，导入先全量校验素材与文档完整性再落盘）、技师榜单照片（`technician-ranking.ts`，保留 `photo_version` 单调乐观锁与跨店隔离）；`registerStudioRoutes` 通过 `WeakMap` 绑定 `sql → config`，使禁改目录 `src/server/modules/mp/studio-routes.ts` 既有的 3 参 `readStudioAssetFor(sql, 'mp', id)` 无需改动即可兼容读库外素材。
- **S6 完成后剩余 `bytea` 表**：`BLOB_OFFLOAD_S3_S7.md` 第 7 节计划内的 8 张业务表（加 S1/S2 `training_blobs` 共 9 张引用表）已全部接入；`erp_images.data`、`floorplan_originals.content`、`legacy_images.data` 留作后续按需评估，`training_upload_chunks` 为在途暂存，`device_jobs.payload` 为短打印任务不迁，`mp_images.data` 属小程序线不改。**S7（迁移 `799` 清旧列）待各域切换、30 天回退窗口届满、恢复演练通过并由店主定停机窗口后再启动。**

用例：`tests/blob-offload-batch2.test.ts`（9 表外键一致与分域默认 `off`、`payroll` 磁盘纯密文不含明文/PK 头/`iv`/`tag` 且按密文摘要寻址/重提免写盘/跨店隔离/篡改拒读/回填搬回、`design` 去重/流式读/Range `206`/`304`/`416`/`HEAD`/缺对象 JSON 错误/守卫触发器、`media` 三表跨表去重/设计包/小程序 3 参 `readStudioAssetFor`/技师照片版本与跨店隔离/三表守卫/多表 `limit=1` 断点回填/S3 清单/S4 GC 保护、`798` 拒退→搬回→仅清第 2 批开关→恢复原触发器→重升）。

### 4.12 S7 做到了哪（8.3.86，迁移 `799`）

店主 2026-12-05 明确指示提前落地 S7 代码（「直接开写」），并表示项目尚在早期**计划缩短回退观察期**（复用既有 `blob-gc-mode --rollback-days <N>` 调整 `1..365` 天，默认仍保持 `30` 天）。**迁移 `799` 只做毫秒级 DDL，不扫描、不修改、不删除任何旧数据**；真正清旧列与物理空间回收（`VACUUM FULL`）仍须在 7 域回填、S3/S5 恢复演练与最后一份完整备份核验通过后，由店主账号人工执行并另定停机窗口。

> **相对 `BLOB_OFFLOAD_S3_S7.md` 第 8 节原草案的两层守卫细化说明**：
>
> PostgreSQL 的 `CHECK (...) NOT VALID` 虽然跳过历史行扫描，但**仍会在后续每一次 `UPDATE` 上执行**。由于 S7 代码提前合入时线上 7 个安全域尚未完成 `blob-backfill`，若在 `799` 立即给 8 张表挂 `CHECK (storage <> 'external' OR <col> IS NULL) NOT VALID`，会直接拦住：① S6 回填按 B13 保留旧副本（`db → external` 且旧列不置空）；② `oa_attachments` 在回填后、清列前绑定业务单据（`bindAttachments` 执行 `UPDATE ref_type/ref_id/bound_at`）。因此改用**两层守卫**：
>
> 1. **第 1 层（迁移 `799` 立即生效，零阻塞）**：新建空表 `blob_purge_seals`（登记已封口核验的安全域）；8 张单列 `bytea` 表装 `BEFORE INSERT OR UPDATE` 守卫，严禁新 `INSERT` `storage = 'external'` 时同时写字节、严禁往已清空的 `external` 行反向回写或篡改残留字节，同时放行 B13 回填与 `bindAttachments`；6 张只追加表（`erp_files` / `gf_files` / `design_asset_versions` / `emenu_images` / `studio_assets` / `technician_photos`）仍禁 `DELETE`、禁改业务列与摘要，新增放行 `external → external` 置空旧列（`object_id` 不变）与封口后 `db → external` 同步置空；`training_blobs` / `training_blob_chunks` 在 `blob_purge_seals` 登记 `'training'` 后拦住向 `external` 行写/改分块及带块切 `external`。
> 2. **第 2 层（`blob-purge-db-copies --domain <域> --validate` 逐域清零后安装并核验）**：在短暂持 `blob_gc` 独占锁与表 `SHARE ROW EXCLUSIVE` 锁确认无残留后，添加 `<表名>_external_no_data_check`（`CHECK (storage <> 'external' OR <col> IS NULL) NOT VALID`），随即释放独占锁执行非阻塞 `VALIDATE CONSTRAINT`（`SHARE UPDATE EXCLUSIVE`），最后登记 `blob_purge_seals` 并记 `blob_purge_validated` 审计（幂等可重跑）。

- **按批清理与安全门禁**（`src/server/modules/blob-purge.ts`、`src/server/modules/blob-gc.ts`、`src/server/cli.ts`）：
  - 与 S4 GC 共用 `collectRollbackBlockedDomains()`（单一来源，默认 30 天，支持 `blob-gc-mode --rollback-days N` 缩短至 1–365 天）。
  - `cli.js blob-purge-db-copies --domain <域> --operator <店主账号> [--limit N] [--batch-size 1..200] [--dry-run] [--validate] [--skip-rollback-window] [--allow-unbacked-up] [--note <说明>]`（严格白名单校验参数，拼错如 `--dryrun` 立即中止；仅店主账号可经办）。
  - 四重门禁：① 实际清理要求该域 `blob_offload` 为 `write`（`--dry-run` 任意档位可离线预览）；② 默认拦截仍在回退窗口内的域（`409 BLOB_IN_ROLLBACK_WINDOW`，提前清列须显式 `--skip-rollback-window` 并写入审计）；③ 默认要求 `blob_objects.backed_up_at IS NOT NULL`（未进过 S3 备份目标跳过并记 `BLOB_NOT_BACKED_UP`）；④ 在 `blob_gc` 共享咨询锁内逐个从 `BlobStore` 读回核对完整长度与 SHA-256（允许 `low_space`，只读不写；`oa_payroll_files` 另单行校验库内 `ciphertext` 与 `blob_objects.sha256` 一致），缺失/损坏/非 `stored` 跳过并完整保留库内旧副本。
  - 只清 `storage = 'external'` 行（`training` 删 `training_blob_chunks`，其余 8 表内容列置 `NULL`；`oa_attachments.thumb` 与 `oa_payroll_files.iv/tag/key_id` 保留），**绝不碰 `storage = 'db'` 行**；主键升序游标断点续跑（失败行推进游标不死循环）；每批默认 20 行一个事务（行锁按主键升序），每批记 1 条 `blob_db_copies_purged` 审计。
- **封口后搬回与再回填兼容**（`src/server/modules/blob-moves.ts`、`src/server/modules/blobs.ts`）：
  - `blob-pull-back` 在 `799` 与封口后照旧可用：`training` 封口状态下在事务外单次流式 4 MB 写入保留连接的 `pg_temp` 临时表并读回校验完整 SHA-256（零事务内磁盘 I/O 与大计算、常数内存），随后短事务内仅切 `storage = 'db'` 并单条 `INSERT ... SELECT` 原子落表，结束后清理临时表（原子通过封口触发器，不留半截块）。
  - 封口后再次 `blob-backfill` 时，事务外 `put` 读回核对成功后在事务内同步清掉旧副本（审计附 `purgedDbCopy: true`），保持封口约束持续成立。
  - `blobSummary` / `blob-check` 新增各表 `external` 行仍留库内旧副本的份数/逻辑字节数与 `S7 已封口域` 列表；`AuditTab.tsx` 补齐 `blob_db_copies_purged` 与 `blob_purge_validated` 中文标签。
- **停机窗口 `VACUUM FULL` 步骤与回滚**：物理空间回收运维步骤写入 `docs/RELEASE_V800.md` 第 5 节。回滚脚本 `docs/rollback/799_blob_offload_purge_guards.down.sql` 撤掉 `799` 触发器、已挂的 `_external_no_data_check` 约束与 `blob_purge_seals` 并恢复 `797`/`798` 触发器（已清空的旧列不会自动恢复，需写回库内用 `blob-pull-back` 或清列前完整备份）。

用例：`tests/blob-offload-s7.test.ts`（5 大组：8 表 `INSERT external` 带字节拦截、7 域 9 表混合 `db`/`external` 与 `bindAttachments`、全套安全门禁含缩短至 3 天回退窗口与 `backed_up_at`/损坏/缺失/隔离/卷不可用/工资密文核对、`media` 跨表 `limit=1`/`batchSize=1` 断点续跑与全 7 域 `--validate` 幂等封口及清列后读/Range `206`/解密、封口后守卫拦写/搬回/再回填同步置空/`blob_gc` 锁互斥/`799` 回滚重升）。

## 5. 读的权限与短链（B10）

- 所有读照旧走应用接口，**逐次鉴权**；对象存储不对外开端口。
- 短链（带时限签名的地址）只给明确列出的类型。这一阶段一个也不列；以后要给培训视频用，另请店主定。
- 工资密文、GovFlow 的证据原件、合同不给短链。
- 浏览器拿到的内容与现在一样：`Content-Type`、`Content-Disposition`、Range/206、`ETag` 都不变（培训用例照旧核对）。

## 6. 备份清单与 GC

### 6.1 清单协议（B11）

每份数据库备份旁边多一份对象清单：

```json
{
  "algorithm": "blob-manifest-v1",
  "backup": "<备份文件名>",
  "createdAt": "…",
  "objects": [{ "domain": "training", "key": "training/ab/ab…", "size": 123, "sha256": "ab…" }],
  "digest": "<objects 按 key 排序后的 sha256>"
}
```

- 清单从 `ops/backup.ts` 的 `restoreAndInspect` 试恢复出的**临时库**里生成（补跑迁移之前，与数据指纹在同一份恢复快照里算；原设计写的 `pg_dump --snapshot` 需在活库维持导出快照事务直到 `pg_dump` 结束，大库会撞上应用 2 分钟 `idle_in_transaction_session_timeout`，改从试恢复临时库算内容与 `.dump` 完全一致且不在活库开长事务），库里引用了哪些对象就记哪些。
- 这份清单本身也登记进 `blob_manifests`，GC 读它（第 6.3 节）。
- 备份成功的条件，在现在的「试恢复 + 指纹 + 自检」上再加：
  - 清单里每个对象都已经在备份目标里，长度与摘要相符；
  - 加密副本（S5 以后）的密钥在、能解开；
  - 有一项不满足，这份备份的说明写 `verified: false`，并写明缺了哪些对象。
- 数据指纹：S3 起默认算法升为 `rows-md5-sorted-v2`（排除 `blob_manifests` 与 `blob_objects` 运维状态/时间列，核对业务表与 `blob_objects` 不可变引用；旧备份照旧按 `.json` 记的 `rows-md5-sorted-v1` 核对），内容由清单的 `digest` 核对。恢复演练要两个都对上。

### 6.2 恢复

- 恢复要三样：数据库备份、对象（本地卷的副本或异地副本）、密钥（有加密副本时）。
- `restore.sh` 先核对清单再恢复；缺对象的不恢复，列出缺哪些。
- 已经被业务删掉的附件：只要那份旧备份的清单还在、对象还在 GC 的保留范围里，随旧备份照样恢复得出来。

### 6.3 GC（B12，S4 实现）

一个对象只有同时满足下面全部，才进隔离区：

1. 没有业务行引用（含历史版本、软删除的行）；
2. 不在任何**还保留着**的备份清单里（按 `BACKUP_KEEP_DAYS` 与每日备份的保留期）；
3. 不在回退窗口里（最近一次切换后 N 天，默认 30 天）；
4. 不在在途上传、在途搬运里。

进隔离区以后：

- 隔离期（默认 7 天）里还能原样拿回来；
- 期满再按上面四条查一次，都还满足才真删；
- 每一步记审计。

## 7. 培训分块的合成数据试点（S2–S3）

全程用**新建的演示库与合成数据**（`AGENTS.md` 环境隔离），后端用 `sim` 或演示机上一块单独的目录卷；不碰试用库、正式库与真实附件。

### 7.1 合成数据

脚本生成，不用真实文件：

| 内容                                                                                | 用途                              |
| ----------------------------------------------------------------------------------- | --------------------------------- |
| 1 KB、4 MB 整（刚好一块）、4 MB + 1 字节、50 MB、200 MB（上限）的随机字节，固定种子 | 分块边界、上限                    |
| 同一内容在两个文件夹各传一次                                                        | 域内去重                          |
| 一份 xlsx（合成表格，几个工作表）                                                   | 表格预览                          |
| 一个 mp4 与一个 PDF 的合成样例（小体积）                                            | Range/206（视频拖动、PDF 按需读） |
| 同一文件传三个版本                                                                  | 历史版本                          |

### 7.2 步骤与每一步要核对的

1. **旧程序（S1 之前的版本）建库、传合成数据**，记下每个文件的摘要、备份大小、备份用时。
2. **升级到 S1，开关 `off`**：现有培训用例全过；读出来的每个文件摘要与第 1 步一样。
3. **开关 `write`，再传一批**：
   - 分块上传：同一编号重提照第一次；
   - 「不传了」作废以后不能再传、不能再完成；
   - 配额与上限照旧；
   - Range/206、表格预览、历史版本照旧。
   - 新传的在库外、库里只有登记；旧的照旧在库里。
4. **回填**（`cli blob-backfill --domain training`）：
   - 按记录断点续传，中途杀进程再跑能接着来；
   - 回填完全量读回、逐个核对摘要；
   - 双读期间旧列不清。
5. **回退演练**：
   - 切回 S1：库外的新写照旧能读；
   - 切回 S1 以前的旧程序：先 `blob-pull-back`，核对摘要以后再切；旧程序读得出全部文件。
6. **备份与恢复演练**：
   - 开 `write` 以后的备份比第 1 步小（大附件只在库外多一个对象，不再每份备份都收一遍）；
   - 在一块空盘上用「数据库备份 + 对象副本」恢复，权限、Range 照旧，摘要全对；
   - 已被删掉的附件随旧备份恢复得出来。

### 7.3 第一张实施 PR（S1）交什么

照 #157「第一张 PR 验收」：

- 迁移登记与回退说明；
- 来源 SHA；
- 改到的模块范围；
- 合成数据的证据：第 7.2 节第 1–2 步与第 4.4 节的用例结果。

第 3–6 步是 S2、S3 的验收。

## 8. 分阶段

一个阶段一个主线 PR，独立验收（测试会话在新建演示库上验，总协调核对）通过才进下一阶段（**S3–S7 店主 2026-12-04 交给店主本地的开发 AI，执行说明见 [`BLOB_OFFLOAD_S3_S7.md`](BLOB_OFFLOAD_S3_S7.md)**）；部署照旧由服务器管理助手按版本标签做，开开关由店主定。

| 阶段 | 内容                                                                                                                                                                 | 迁移         | 谁定什么时候开                                                            |
| ---- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------------------- |
| S0   | 本设计（这一份）                                                                                                                                                     | 无           | —                                                                         |
| S1   | 兼容层：接口、`local` / `sim` 后端、卷的防护、兼容读、开关（默认 `off`）、`794`、`795`                                                                               | `794`、`795` | 合进去就随版本发；开关关着，行为不变                                      |
| S2   | 培训分块写库外（开关 `write`）、回填、`blob-pull-back`；演示库合成数据试点第 7.2 节第 3–5 步（8.3.52）                                                               | 无           | 店主 2026-12-04 定开始做；测试服什么时候开 `write` 另定                   |
| S3   | 备份清单协议进备份服务；恢复演练（第 7.2 节第 6 步）（8.3.58，第 4.7 节）                                                                                            | 无           | 店主定；改线上备份策略与开 `write` 要店主同意                             |
| S4   | GC 与隔离区（8.3.63，第 4.8 节；开关 `blob_gc` 默认关，四条件保护、同卷隔离区与并发互斥）                                                                            | `796`        | 店主定（`blob-gc-mode on`）                                               |
| S5   | 异地加密增量副本（8.3.74，第 4.9 节；私有 OSS V4 + 复用既有 `age` 公私钥，默认关）                                                                                   | 无           | 店主 2026-12-05 定方案 1；上线启用与改生命周期另定                        |
| S6   | 第 1 批（8.3.79，第 4.10 节，`797`）：OA 原图（缩略图留库）、ERP PDF、GovFlow 证据原件；第 2 批（8.3.81，第 4.11 节，`798`）：工资密文、设计、媒体图片（全部默认关） | `797`、`798` | 两批代码均已做完；各域开 `write` 与回填由店主另定                         |
| S7   | 清旧列守卫与按批清理（8.3.86，第 4.12 节，`799`：`blob_purge_seals` + 9 表守卫 + `blob-purge-db-copies [--validate]`，默认不删任何数据）                             | `799`        | 代码已就绪；店主 2026-12-05 计划缩短观察期，清列与停机 `VACUUM FULL` 另定 |

## 9. 风险与还没定的

- **改线上备份策略**（S3）与**买 OSS**（S5）都要店主另外同意；这一份设计不授权。
- 专用卷：门店 Mac mini 与阿里云服务器各要一块盘或一个独立卷，由服务器管理助手按 S1 的说明准备；没准备好之前，开关只能是 `off`。
- 回退：S1 以后的版本都能读库外；切回 S1 以前的版本一定要先 `blob-pull-back`，否则那几个文件旧程序读不到。
- 数据指纹算法已在 S3 升级为 `rows-md5-sorted-v2`（第 6.1 节），旧备份照旧按 `.json` 说明里记的 `rows-md5-sorted-v1` 核对。
- 小程序线的 `mp_images` 不在主线范围。
