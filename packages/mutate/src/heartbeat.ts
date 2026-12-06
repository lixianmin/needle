/**
 * 心跳线程的入口：`lock.ts` 的 `startLeaseHeartbeat` 用 `new Worker` 起它。
 *
 * 单独一个文件是因为 Worker 需要一个模块入口；逻辑全在 `startHeartbeatLoop`，
 * 判定在 `mutate-lease.ts`——这里只有「收一条启动消息」。
 *
 * 父进程死了这个线程也跟着死（同一进程），所以 `kill -9` 之后心跳自然停，
 * 租约在 TTL 内过期，不需要任何「清理残骸」的代码。
 */

import { type HeartbeatJob, startHeartbeatLoop } from "./lock.js";

interface HeartbeatGlobal {
  onmessage: ((event: MessageEvent<HeartbeatJob>) => void) | null;
}

(globalThis as unknown as HeartbeatGlobal).onmessage = (event) => {
  void startHeartbeatLoop(event.data);
};
