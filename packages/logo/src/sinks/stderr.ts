import { formatLine } from "../line.js";
import type { Sink } from "../types.js";

/**
 * 把一批记录写到 stderr。
 *
 * 存在的理由与 stdoutSink 是镜像的：宿主进程把 stdout 当协议通道（TUI、RPC）时，
 * 日志只能走 stderr，而把全局单例的 sink 换掉会污染同进程里其它模块的落点。
 *
 * 能同步写 `process.stderr.write` 时整批拼成一个字符串、只调一次 write；
 * 不能的话（浏览器 / Workers）逐条 `console.error`。能力探测放在调用时而不是
 * 模块初始化时——两次 typeof 检查可以忽略不计，换来的是不依赖「进程长什么样」
 * 的模块级快照。不 import 任何 `node:` 模块：根入口要能进浏览器包。
 */
export const stderrSink: Sink = (batch) => {
  if (batch.length === 0) {
    return;
  }

  if (typeof process !== "undefined" && typeof process.stderr?.write === "function") {
    const text = batch.map(formatLine).join("\n");
    process.stderr.write(`${text}\n`);
    return;
  }

  for (const record of batch) {
    console.error(formatLine(record));
  }
};
