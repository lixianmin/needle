needle 的编排者，报一个你们仓的日志 bug，人类要求转给你们修。

现象：/Users/xmli/me/code/teacher/logs/info.log 有 759 行，debug.log 只有 582 行，且 debug.log 里一条 [D] 都没有。按 @needle/logo 的设计，info.log 只收 info/warn/error，debug.log 收 debug/info/warn/error，行数应当 debug ≥ info。

根因（已定位，不是 logo 的级联坏了）：

- info.log 里有 175 行不是日志行，形如 {"lane":"info","kind":"kick","data":{...}}，没有时间戳前缀；debug.log 里 0 行这种内容。
- 扣掉这 175 行，两边真正的日志行是 584 vs 582，级别分布一致（I 560 / W 10 / E 7），所以 logo 的文件 sink 行为是对的。
- 写这种行的是 teacher/scripts/mutate-host.ts:52 的 LOG_FILE = "info.log" 与 :475-485 的 emit()：它把变异看护事件以裸 JSON appendFileSync 进 logs/info.log。

后果三条：
1. 行数关系被破坏，误导「debug 不全」这类判断。
2. 格式污染：packages/logo 的 parseLine 按「日期T时间 [级别] {json}」解析，这 175 行全部解析不出，会被当成坏行。
3. 同一文件混两种 JSON 形状，grep / 按行解析都会误判。

建议修法：变异看护的日志口子写到自己的文件（例如 logs/mutate.log，或复用 .worktree/.orch/mutate.log 这种既有落点），不要写 info.log；已有的 175 行要么按时间戳剥离出来、要么整份归档后重建 info.log（这一点你们定）。

另附一个观察，不一定要处理：logger.filter_level 当前是 info，所以 debug.log 本来就不会再增长，它只是历史遗留（之前用 debug 跑过）。

请你们决定怎么修、要不要开单。我这边只负责把问题转到你们。
