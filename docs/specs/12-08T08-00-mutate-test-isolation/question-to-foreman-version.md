needle 的编排者，问一件流程规则的事，按 foreman 实现回答即可，不用改代码。

背景：我给 worker 派单时要求它把根 package.json 的 patch 号 +1（0.3.100 → 0.3.101），结果落地被拒，回执是：

  12-08T08-00-mutate-test-isolation--1.1 改了 package.json 的 version（0.3.100 → 0.3.101），未落任何合并。版本由 merge 写，请 git checkout main -- package.json 后重新交活。

所以看起来版本号是 merge 侧统一写的，worker 不该碰。想跟你确认三点：

1) 这条规则在 foreman 侧是哪里实现、判据是什么（是「交付 diff 里不许出现 package.json 的 version 变化」，还是别的）？会不会也管各子包的 package.json / bun.lock？
2) merge 写版本的时机与写法：是在落地树里改还是主仓改、按 contract.versionBump（patch/minor/major）一眼定吗？一个 change 只 +1 一次这条是怎么保证的（多张单同 change 合并时）？
3) 给 worker 的派单文案里，我该怎么写才不踩这个闸？是「不要动版本号」一句话就够，还是需要说明 merge 会写？

给结论就行。
