// 这个 sink 依赖 node:fs：放在 `sinks/` 下，但只从 `@needle/logo/node` 导出，
// `.` 入口不会引入它，Workers 打包时也就碰不到 node: 模块。
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { formatLine } from "../line.js";
import { type Level, LEVELS, type LogRecord, type Sink } from "../types.js";

const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_KEEP_DAYS = 7;

/** 可能建文件的级别，从最啰嗦到最严重。 */
const LEVELS_BY_FILE: readonly Level[] = ["debug", "info", "warn", "error"];

export interface FileSinkOptions {
  dir: string;
  /** 单个文件上限，默认 10MB。 */
  maxBytes?: number;
  /** 归档保留天数，默认 7 天。 */
  keepDays?: number;
  /**
   * 建文件的最低级别，默认 info——于是只有 info.log / warn.log / error.log。
   * 打开 debug 日志时传 "debug"，才会多一个 debug.log。
   */
  minLevel?: Level;
  now?: () => number;
}

export type FileSink = Sink & { close(): void };

/**
 * 按级别分文件，且高级别级联写入低级别文件：
 *
 *   info.log  ← info, warn, error
 *   warn.log  ← warn, error
 *   error.log ← error
 *
 * 这样查一个问题不用同时翻三个文件：想先扫全局就看 info.log，只想看告警就
 * 看 warn.log。文件按需创建——没开 debug 就不会冒出一个空的 debug.log。
 *
 * 写盘用 appendFileSync：整个批量设计就是"每 100ms 一次 IO"，一次阻塞写
 * 换来的是「warn/error 立即落盘」和「退出前 flush 就真的写下去了」。
 */
export function createFileSink(options: FileSinkOptions): FileSink {
  const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
  const keepDays = options.keepDays ?? DEFAULT_KEEP_DAYS;
  const now = options.now ?? Date.now;
  const minLevel = options.minLevel ?? "info";
  // 级联的落点是 [minLevel, 记录级别]，所以 error 会进 info/warn/error，
  // 但不会凭空造一个 debug.log。
  const fileLevels = LEVELS_BY_FILE.filter((level) => LEVELS[level] >= LEVELS[minLevel]);

  const bytes = new Map<string, number>();
  let closed = false;
  /** 过期归档每次进程只清一次：低流量时没有轮转，靠它兜底。 */
  let pruned = false;

  function ensureDir(): void {
    // Stryker disable next-line ConditionalExpression: recursive: true 的 mkdir 对已存在的目录是空操作，这条判断只为省一次系统调用
    if (!existsSync(options.dir)) {
      mkdirSync(options.dir, { recursive: true });
    }
  }

  function prune(): void {
    const cutoff = now() - keepDays * 24 * 60 * 60 * 1000;
    for (const name of readdirSync(options.dir)) {
      // 只清归档（带时间戳的），当前正在写的四个文件不动。
      if (!name.endsWith(".log") || !name.includes("-")) {
        continue;
      }

      const path = join(options.dir, name);
      try {
        if (statSync(path).mtimeMs < cutoff) {
          unlinkSync(path);
        }
      } catch {
        // 被别的进程删了/锁了：下一次滚动再处理。
      }
    }
  }

  /** 进程重启后磁盘上已经有同名文件：不清零的话 maxBytes 会按旧大小继续累加。 */
  function seed(level: Level, file: string): void {
    if (bytes.has(level)) {
      return;
    }

    // `throwIfNoEntry: false`：文件还不存在时返回 undefined，按 0 起算。
    // 比 try/catch 少一层：那条 catch 只能装「没有这个文件」一句话，空掉它也等价。
    bytes.set(level, statSync(file, { throwIfNoEntry: false })?.size ?? 0);
  }

  /** 同一毫秒内两次轮转不能让后者覆盖前者，那批日志就永久丢了。 */
  function archivePath(level: Level, stamp: string): string {
    let target = join(options.dir, `${level}-${stamp}.log`);
    let index = 1;
    while (existsSync(target)) {
      target = join(options.dir, `${level}-${stamp}-${index}.log`);
      index += 1;
    }

    return target;
  }

  function rotate(file: string, level: Level): void {
    if (!existsSync(file)) {
      bytes.set(level, 0);
      return;
    }

    const stamp = new Date(now()).toISOString().replace(/[:.]/g, "-");
    renameSync(file, archivePath(level, stamp));
    bytes.set(level, 0);
    prune();
  }

  function write(level: Level, lines: string[]): void {
    // Stryker disable next-line ConditionalExpression,BlockStatement: 调用点只会为有内容的桶调 write（桶是「有行才建」的），这条是护栏
    if (lines.length === 0) {
      return;
    }

    const file = join(options.dir, `${level}.log`);
    const text = `${lines.join("\n")}\n`;
    // Stryker disable next-line StringLiteral: Buffer.byteLength 的默认编码就是 utf8
    const size = Buffer.byteLength(text, "utf8");

    seed(level, file);
    const current = bytes.get(level) ?? 0;
    // Stryker disable next-line ConditionalExpression,EqualityOperator: current 恒 ≥ 0，且首批必然走 rotate 的「文件不存在」早退，`current > 0` 与恒真同解
    if (current > 0 && current + size > maxBytes) {
      rotate(file, level);
    }

    // Stryker disable next-line StringLiteral: appendFileSync 的默认编码就是 utf8
    appendFileSync(file, text, "utf8");
    bytes.set(level, (bytes.get(level) ?? 0) + size);
  }

  const sink = ((batch: readonly LogRecord[]) => {
    if (closed || batch.length === 0) {
      return;
    }

    ensureDir();
    if (!pruned) {
      pruned = true;
      prune();
    }

    // 先按目标文件分组：一条 warn 会同时进 info.log 与 warn.log，
    // 但只做两次批量写，而不是逐条写。
    const buckets = new Map<Level, string[]>();
    for (const record of batch) {
      for (const target of fileLevels) {
        if (LEVELS[record.level] < LEVELS[target]) {
          continue;
        }

        const lines = buckets.get(target) ?? [];
        lines.push(formatLine(record));
        buckets.set(target, lines);
      }
    }

    for (const [level, lines] of buckets) {
      write(level, lines);
    }
  }) as FileSink;

  sink.close = () => {
    closed = true;
  };

  return sink;
}
