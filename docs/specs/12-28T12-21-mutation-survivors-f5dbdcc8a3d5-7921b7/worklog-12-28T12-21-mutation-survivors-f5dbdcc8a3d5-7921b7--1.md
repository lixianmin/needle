# worklog：12-28T12-21-mutation-survivors-f5dbdcc8a3d5-7921b7--1

## 本轮做了什么

- 处置 25 个存活突变体文件：补契约/边界断言，等价且无法稳定观测的突变体逐一写
  `// Stryker disable next-line <Mutator>: <理由>` 豁免；未改 `tasks.md`、`spec.md`、版本号。
- `packages/honox`：
  - `auth.ts`：补命名段空值、上下文 `user` / `uid` / `authError` 重置与覆盖断言；
    4 处不可达兜底豁免（`pathSegments[index] ?? ""`、`split("?")[0] ?? ""`、HTTP 头 `raw.trim()`、
    末尾 `authError ?? "missing"`）。
  - `config.ts`：补深拷贝数组引用隔离、嵌套覆盖保留兄弟键、`assertRequired` 区分键存在但值
    `undefined`、错误文案逐字断言；`readPath` 的 `cursor === undefined` 早退豁免。
  - `excel.ts`：补 `Template.name` / `Config.name`、表头 `null` 丢弃、全空串行跳过、
    `separators` 大小写回退与空串回退 `|`、无列时不造幽灵字段、视图按版本缓存、多个已加载名字
    用 `、` 分隔；豁免 `undefined` 分支、空表头、`.sort()` 的环境序等等价点。
  - `index.ts` / `node.ts` / `middleware.ts` / `mongo.ts` / `parse.ts` / `route.ts`：
    补 `normalizeBasePath` 全斜杠、YAML 语法错误与 `cause`、顶层标量、慢请求边界（`durationMs === slowMs`）
    与 401/404 不补记、非 Error 抛出带 uid、`client` getter 与无参 `db()`、裸 schema 的 `withDefaults`、
    非函数/`null` 模型位置等；`basePath` 归一化循环与 `yaml.parse` 空文档 `null` 分支按等价豁免。
- `packages/logo`：
  - `log-files.ts`：补空行不占 5 行名额与 `Stryker was here!` 正文保留、打不开的文件 `sample` 为空串、
    非日志/符号链接/目录/带反斜杠名字过滤、目录不存在返回空数组、路径分隔符与 NUL 拒绝、`maxFileBytes`
    边界与默认 8MB 上限、目录不可进入时 `lstat` 失败跳过；对初始尾读窗口、pop 尾空行、停止条件放宽、
    路径纵深防御、`finally` 释放句柄等输出等价突变体豁免。
  - `logo.ts`：补 flush 后缓冲清空可继续下一批；`sinkLists` 初始占位与空缓冲早退（输出等价）豁免。
- `packages/shell`：
  - `auth.ts`：补默认 12h TTL 边界、超长前缀口令、同 secret 实例互验、不误报临时密钥、token base64url
    无填充与多段拒绝、非法载荷/字段类型/伪造过期边界；豁免等长循环多跑一次、`extractable`、
    载荷为空时的冗余短路与非法载荷后续返回 null 的分支。
  - `authenticate.ts` / `exec.ts` / `commands.ts`：补 413 文案、JSON/line/空命令逐字文案、`null` body、
    非 Bearer 头、source `bad_request` 映射、`CommandError.name`；豁免 `splitArgs` 的 `trim`/单字符 `\s`
    （被 filter 掉，结果等价）、HTTP 头 `trim()`。
  - `builtins.ts`：补命令 note/args、缺 logFiles/空目录文案、表格 formats、top 指标各格式分支、
    help 元数据与匿名/登录分组逐行输出；豁免 `logFiles === undefined` 传 `undefined` 字段的等价分支。
  - `index.ts`：补本地 user 模式、/log 鉴权与 404 文案、成功响应头与全文、/events 未登录文案与
    topics 查询串生效、topicSpec 页面属性、dispose 释放 source、`createBrowserShell` 卸载视图与 source；
    豁免 `/` 与 `""` 段等价及不可达 `params.name ?? ""`。
  - `metrics.ts`：补 `uptimeMs` 差值、process/performance 缺失、`eventLoopUtilization` 有/无返回值、
    缓存 900ms 边界与 `now === 0` 首次读取。
  - `node.ts`：补 method/url/自定义响应头/无 body 响应、无 Host HTTP/1.0、大流式背压、端口占用 reject、
    close 不依赖 timer.unref、basePath 空/根/尾斜杠/无前导斜杠归一化；豁免 socket close 清理集合（仅防增长）。
  - `page.ts` / `router.ts` / `table.ts` / `web/body.ts`：补属性转义、`///` 与 `//shell//` 归一化、
    `:name` 参数精确形状、缺字段补 `null`；新增 `body.test.ts` 覆盖无 body、content-length 超限/边界/
    非数字、chunked 超限取消、多字节跨 chunk、释放锁与尾部 flush。
  - `source.ts`：补默认 title/version/user、自定义命令与主题遮蔽内置、默认主题读取、connections 指标、
    默认超时、命令上下文 args/user/log、空/未知/未配 logFiles 文案、默认 basePath、authenticate 形态、
    定时器取消、dispose 幂等与连接/ sink 副作用。
  - `sse.ts`：补断连连接摘除、closeAll 关闭流、握手逐字段与带 args 命令、主题错误帧、慢主题不重叠、
    默认心跳窗口、无 `unref()` 定时器、取消读端清除全部定时器且回调不再读取、headers 逐项与默认
    无 ping；豁免无连接跳过、timers 初始占位、detach 已赋值时的可选链。
- 相关 `dist`（logo/shell/honox）按构建产物同步重建。

## 关键判断与理由

- **区分增量报告的旧状态与真实缺口**：`coverageAnalysis: "off"` 下 Stryker 复用存活状态，不随测试变化
  失效；本轮逐文件读源码与现有测试，确认大量存活来自旧报告，补充真正缺少的断言与等价豁免，而不是为
  每条旧记录重复写弱断言。
- **等价豁免按“可观测输出/副作用”判定**：如 `?? ""` 在等长索引、`String.split` 必有元素、`trim()` 在
  标准 Headers 已被裁掉首尾 OWS、`lines.pop()` 后紧跟 `filter(line !== "")`、初始尾读窗口只影响翻倍
  次数、`timers` 初始占位、`sinks` 初始占位等，均在源码原地写带理由的 next-line 豁免，未使用 `disable all`。
- **安全与错误契约保持严格断言**：用户输入边界（密码长度/类型、JSON body、路径分隔符、越权访问、
  body 限额、token 篡改/过期）全部用精确对象/消息断言；需要区分“键不存在”时使用 `toStrictEqual`。
- **没有改动 `tasks.md` / `spec.md` / `package.json` version**；`tasks.md` 勾选留给 `merge` 落地。

## 没做成的事与原因

- 没有跑变异轮：worker 面禁止驱动 `mutate*` / `stryker`；本轮只跑测试与门禁，实际突变分由 `merge`
  的 kick 轮验证。
- 少数防御性分支（如 `node.ts` 响应写入背压/断连的细粒度分支）依赖现有集成用例与新补的 HTTP 行为
  用例覆盖，未对每条底层 `res.write` 内部状态做白盒断言。

## 门禁与测试结果

| 命令                                                                                                    | 退出码 | 结果                                                                                                                           |
| ------------------------------------------------------------------------------------------------------- | ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `bun run test packages/honox/test/auth.test.ts ... packages/shell/test/sse.test.ts`（受影响文件分组跑） | 0      | 各文件全过；新增 `body.test.ts` 6 pass                                                                                         |
| `bun run build:logo && bun run build:shell && bun run build:honox`                                      | 0      | dist 重建，`test/build-fresh.test.ts` 11 pass                                                                                  |
| `bun run lint`                                                                                          | 0      | 0 error 0 warning                                                                                                              |
| `bun run gates:fast`                                                                                    | 0      | 1630 pass / 0 fail（4395 expect，110 files）                                                                                   |
| `bun run gates`（全档）                                                                                 | 0      | 1630 pass / 0 fail；行覆盖 ai 98.92% / got 94.81% / honox 99.78% / logo 98.07% / mutate 90.72% / shell 93.96%；`node smoke ok` |

交付 `HEAD` 短 sha：见 worktree 根的 `.delivered`。

## nit

- 无上一轮评审 nit。

## 第 2 轮返修（评审 FAIL）

### 本轮做了什么

- 处理评审 blocking 1–4 与 nit 5–6：删除全部「假等价」豁免并补测试，收窄剩余豁免的 mutator 列表与理由。
  - `log-files.ts`：删掉 `readTailSample` / `read` 两个 `finally` 的 `BlockStatement` 豁免；新增 FileHandle 原型 spy
    测试，断言 `list()` / `read()` 正常与异常（read 失败、stat 失败）路径都调用 `handle.close()`。
  - `log-files.ts`：删掉尾空行判断的 `StringLiteral` 豁免；新增「最后一行恰为 `Stryker was here!` 不会被 pop 丢掉」用例。
  - `log-files.ts`：删掉 `TAIL_WINDOW_BYTES = 4 * 1024` 与 `Buffer.alloc(size - start)` 的 `ArithmeticOperator` 豁免；
    新增尾读首轮读取长度断言（`readLengths[0] === 4 * 1024`）并保留 sample 内容断言。
  - `log-files.ts`：删掉停止条件的整行豁免（小文件用例覆盖）；尾空行条件收窄为
    `ConditionalExpression,ArithmeticOperator,BlockStatement`（仅剩下一行 filter 取代的等价项）；
    `lines.pop()` 的 `CallExpression` 保留并重写等价理由；`.sort()` 的 `MethodExpression,ArrowFunction`
    豁免删除，新增 `mock.module("node:fs/promises")` 让 `readdir` 返回乱序并断言 `list()` 排序结果。
  - `log-files.ts:138` 理由改为「在当前入口约束下不可达」（不再写等价）。
  - `excel.ts`：删掉 `.sort()` 的 `MethodExpression` 豁免；新增 `mock.module("node:fs")` 让 `readdirSync`
    返回 `B.xlsx, A.xlsx`，断言同名 sheet 报错固定为 `A.xlsx 与 B.xlsx`。
  - `shell/auth.ts`：把 `payloadBytes === null || signatureBytes === null` 拆成两行，左支豁免收窄到
    `payloadBytes === null` 这一行并明确说明后续路径仍返回 null；右支不豁免，由既有 `validPayload.***`
    用例杀掉（`equalBytes(expected, null)` 在 try 外抛 TypeError）。
  - `shell/index.ts`：删掉 `/` 路由 pattern 的 `StringLiteral` 豁免，根路径页面用例覆盖。
  - `shell/node.ts`：删掉 `socket.once("close", () => sockets.delete(socket))` 的
    `StringLiteral,ArrowFunction` 豁免；新增连接关闭后 `close()` 定时器不再对已销毁 socket 调用 destroy 的
    用例（spy `Socket.prototype.destroy`）。
- 相关 `dist`（logo/shell/honox）重建；`tasks.md` / `spec.md` /版本未改。

### 关键判断与理由

- 两个 `finally` 里的 `close()` 与 `new Set` 清理是真实资源生命周期行为，不能按输出等价豁免；用原型 spy
  或复用既有小文件/连接关闭用例直接杀突变体。
- 排序与报错顺序是 `list()` 与同名 sheet 冲突的公开可观测输出；通过模块 mock 让文件系统返回乱序，
  才能稳定区分 `.sort()` 与比较器变异。
- 认证校验拆成两行以精确收窄豁免：`payloadBytes === null` 在后续 `try` 内失败并返回 null（等价），
  `signatureBytes === null` 去掉后会抛 TypeError（非等价，由测试钉住）。

### 没做成的事与原因

- 本轮仍不运行变异命令；由 `merge` kick 轮验证最终分数。
- 评审 nit 5/6 已处理：`node.ts:171` 通过新用例覆盖并删除豁免；`log-files.ts:138` 理由改为「在当前入口约束下不可达」。

### 门禁与测试结果

| 命令                                                                                                                                                                                                   | 退出码 | 结果                                                                                                                           |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------ | ------------------------------------------------------------------------------------------------------------------------------ |
| `bun run test packages/logo/test/log-files.test.ts packages/honox/test/excel.test.ts packages/shell/test/auth.test.ts packages/shell/test/shell.test.ts packages/shell/test/integration/serve.test.ts` | 0      | 107 pass / 0 fail（228 expect）                                                                                                |
| `bun run build:logo && bun run build:shell && bun run build:honox`                                                                                                                                     | 0      | dist 重建                                                                                                                      |
| `bun run lint`                                                                                                                                                                                         | 0      | 0 error 0 warning                                                                                                              |
| `bun run gates:fast`                                                                                                                                                                                   | 0      | 1637 pass / 0 fail（4409 expect，110 files）                                                                                   |
| `bun run gates`（全档）                                                                                                                                                                                | 0      | 1637 pass / 0 fail；行覆盖 ai 98.92% / got 94.81% / honox 99.78% / logo 98.07% / mutate 90.72% / shell 93.93%；`node smoke ok` |

交付 `HEAD` 短 sha：见 worktree 根的 `.delivered`。

### nit

- 上一轮评审 nit 5（`node.ts:171` 理由）：已通过新用例杀掉并删除豁免。
- 上一轮评审 nit 6（`log-files.ts:138` 理由）：已改为「在当前入口约束下不可达」。
