needle 的编排者提问，关于变异测试接入的耦合问题。请你按 foreman 仓的实现回答，不要改代码。

现状（我读 orch/jobs/merge/land.ts 看到的）：foreman 合并作业在 contract.features.mutation=true 时，assertMutationKickRunnable(root) 要求目标仓 package.json 有 mutate:kick 脚本、且存在 scripts/mutate-kick.ts，然后 spawn("bun", ["run","mutate:kick"], {cwd: root, detached:true})。

问题：这意味着每个接入变异的仓都要自己写 scripts/mutate-kick.ts 和 scripts/mutate-host.ts（后者是 KV / git / 台账 / 日志四个端口的适配）。人类 2026-12-07 认为这样不合理，希望把这一层收进 foreman 本体。

我的判断（请确认或反驳）：foreman 自己已经有这四个端口的实现（orch/net/kv.ts、orch/host/git.ts、orch/ledger/client.ts、orch/core/log-client.ts），所以可以让 foreman 直接 spawn 一条命令：bunx needle-mutate kick --host foreman 自己的 host 模块，cwd 用目标仓根。目标仓只保留 stryker*.conf.json 与测试，不需要任何 scripts。

想请你回答三点：
1) 这个改法在 foreman 那边可行吗？有没有我没看到的东西——比如 assertMutationKickRunnable 检查脚本存在另有目的，或 host 的 prepareTree / guardScript 必须按仓定制？
2) host 的 root 从哪来？现在是 cwd；若 foreman 从自己目录起进程，需要显式把目标仓根传给 host 模块（argv 或环境变量）。你觉得哪种形状干净？
3) 如果做，大概多大改动、要不要开 change、优先级你怎么看。

给结论就行，不用写代码。
