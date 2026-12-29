/**
 * 网关 A/B 探针：siliconflow `Kev-4b` vs opencode-go `jev-1.14`（spec 12-08T14-55）。
 *
 * 只读：不写 `data/`、不改 `res/config`、不接生产入口。做法是给同一批真实问题各跑一次
 * `searchForChat`（两侧各一个评判器），记录耗时 / 失败 / 证据条数 / hits 的 unitId 与 top-8 重合；
 * 再把 Kev-4b 判过的候选原样交给 jev 重打一遍（同一问题、同一份 evidence），按「同条数」定等价阈值。
 *
 * 两侧超时都取 3000ms（生产 `retrieval.systemone.timeout_ms`）：只有同值才比得出「换网关后
 * 还超不超时」。同端点不重试（与 `createChatJudge` 一致），失败就让这一轮算失败。
 *
 * 库只开既有的：文件不在就报错退出，不新建。`ENV` 不设时是 dev（`data/teacher_dev.db`），
 * 设成 pro 会找 `data/teacher_pro.db`——那个文件本机没有，脚本不该顺手造一个空库。
 * 索引库另多一道版本闸：它由 `FtsStore` 以 `create: true` + WAL 打开，schema 不符会清表重建。
 *
 * 报告的算式与表格在 `ab-report.ts`：本文件只管取数、打请求、装配。
 *
 * 用法：`ENV=dev bun run scripts/eval/judge-ab.ts`。key 来源：siliconflow 走 viper
 * （`res/config/secrets.local.yml`），opencode-go 走 `~/.pi/agent/auth.json`；两把 key 都不打印。
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Database } from "bun:sqlite";

import { type ChatJudge, chatJudgeConfigFromViper, createChatJudge } from "../../app/chat/judge.ts";
import { queryUnits, type UnitRow } from "../../app/dao/unit.ts";
import { openRagStore, SAG_DB_PATH } from "../../app/sag/index.ts";
import { searchForChat, SearchUnavailableError } from "../../app/sag/search.ts";
import { viper } from "../../app/viper.ts";
import {
  type Candidate,
  EvidenceJudge,
  FtsStore,
  JevClassifier,
  type Judge,
} from "@needle/ai/node";
import { OPENCODE_MODEL } from "../../core/ai/providers/index.ts";
import {
  type CalibrationSample,
  type MessageReport,
  overlapOf,
  requestSummaryOf,
  type RequestTiming,
  type ScoredCandidate,
  type SideOutcome,
  summarizeCalibration,
  summaryOf,
  tableOf,
  TIMEOUT_MS,
  type UserMessage,
} from "./ab-report.ts";

/** 取多少条用户消息：spec 规定 20 条，库里不足就用全部。 */
export const TARGET_MESSAGES = 20;

/** 一次标定请求最多几条候选：与生产 `retrieval.systemone.max_candidates` 同值。 */
export const CALIBRATION_BATCH = 24;

/** 两侧评判器 + 各自的请求计时桶。`kev` 为 `null` = 没配 siliconflow key。 */
export type JudgeBundle = {
  readonly kev: ChatJudge | null;
  readonly jev: Judge;
  readonly kevTimings: RequestTiming[];
  readonly jevTimings: RequestTiming[];
};

/**
 * 打分时顺手记下候选（分数、原文、那一次的 evidence、第几 hop）。
 *
 * evidence 必须跟着候选走：hop 1 的候选是带上一轮证据判的，标定时要拿同一份 evidence 重判。
 * 一次 `judge()` = 一个 hop（`AgenticSearch` 每轮只调一次，批内拆分在 client 里），所以第几次
 * 调用就是第几 hop。
 */
class RecordingJudge implements Judge {
  private readonly _inner: Judge;
  private _calls = 0;
  public readonly scored = new Map<string, ScoredCandidate>();

  public constructor(inner: Judge) {
    this._inner = inner;
  }

  public async judge(
    query: string,
    candidates: readonly Candidate[],
    evidence: readonly Candidate[],
  ): Promise<{ candidates: Candidate[]; skipped: string[] }> {
    const hop = this._calls;
    this._calls += 1;
    const result = await this._inner.judge(query, candidates, evidence);
    for (const candidate of result.candidates) {
      // 同一片段可能在两轮里各判一次：留后一次（分数与 evidence 来自同一轮）
      this.scored.set(candidate.id, {
        id: candidate.id,
        score: candidate.score,
        candidate,
        evidence: [...evidence],
        hop,
      });
    }

    return result;
  }

  public list(): ScoredCandidate[] {
    return [...this.scored.values()];
  }
}

/** 取最近若干条用户消息：按时间倒序，取不满就按实际条数返回。 */
export function recentUserMessages(db: Database, limit: number): UserMessage[] {
  const rows = db
    .query(
      `SELECT m.id, m.chat_id, c.book_id, m.body
         FROM chat_message m JOIN chat c ON c.id = m.chat_id
        WHERE m.role = 'user'
        ORDER BY m.created_at DESC, m.id DESC
        LIMIT ?`,
    )
    .all(limit) as { id: string; chat_id: string; book_id: string; body: string }[];

  return rows.map((row) => ({
    id: row.id,
    chatId: row.chat_id,
    bookId: row.book_id,
    text: row.body,
  }));
}

/** opencode-go 的 key：读 `~/.pi/agent/auth.json` 的 `opencode-go.key`，只回值、不打印。 */
export async function readOpencodeKey(
  path: string = join(homedir(), ".pi", "agent", "auth.json"),
): Promise<string> {
  const file = Bun.file(path);
  if (!(await file.exists())) {
    throw new Error(`没有 opencode-go.key：${path}（文件不存在）`);
  }

  const text = await file.text();
  const parsed = JSON.parse(text) as Record<string, { key?: unknown } | undefined>;
  const key = parsed["opencode-go"]?.key;
  if (typeof key !== "string" || key.trim() === "") {
    throw new Error(`没有 opencode-go.key：${path}`);
  }

  return key.trim();
}

/** 给每个请求计时（成败都记）：判断是否撞 3000ms 要看单请求，不是整轮。 */
export function timingFetch(sink: RequestTiming[], base: typeof fetch = fetch): typeof fetch {
  const wrapped = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const startedAt = performance.now();
    try {
      const response = await base(input, init);
      sink.push({ durationMs: Math.round(performance.now() - startedAt), ok: response.ok });

      return response;
    } catch (cause) {
      sink.push({ durationMs: Math.round(performance.now() - startedAt), ok: false });

      throw cause;
    }
  };

  return Object.assign(wrapped, { preconnect: base.preconnect });
}

/** 失败原因：`searchForChat` 把真原因塞在 `cause` 里，外面那层文案对排查没用。 */
export function errorTextOf(cause: unknown): string {
  const real = cause instanceof SearchUnavailableError ? cause.cause : cause;

  return real instanceof Error ? real.message : String(real);
}

/** 开既有的主库：文件不在就抛错，不新建（`create: false` 兜住检查与打开之间的删除）。 */
export function openExistingDb(path: string): Database {
  if (!existsSync(path)) {
    throw new Error(`库不存在：${path}（本脚本不新建库；ENV=dev 才有 data/teacher_dev.db）`);
  }

  const db = new Database(path, { create: false });
  // 只读：主库是 dev 库，脚本不该写它（WAL 仍需建 -shm，所以不用文件级 readonly）
  db.run("PRAGMA query_only = ON");

  return db;
}

/**
 * Needle `FtsStore` 的 `SCHEMA_VERSION`：本仓的索引库当前是第 3 版。
 *
 * 它没导出，本单边界又不许改生产代码，所以这里抄一份。抄错的方向是安全的：代码升版、这里没跟时
 * `openExistingStore` 会拒开并同时报出两个数字，人一看就知道该改这里——不会反过来静默清表。
 */
export const STORE_SCHEMA_VERSION = 3;

/** 直接读库的 schema 版本（`PRAGMA user_version`）：不建表、不写库。 */
function storeVersionOf(path: string): number {
  const db = new Database(path, { create: false });
  try {
    const row = db.query("PRAGMA user_version").get() as { user_version: number };

    return row.user_version;
  } finally {
    db.close();
  }
}

/**
 * 开既有的 sag 索引库：文件不在就抛错，schema 版本不符也抛错、不动库。
 *
 * 索引库不是只读打开的：`openRagStore` 走 `new FtsStore({ path })`（`create: true`、WAL），
 * 打开时就在跑 `openSchema`。`openSchema` 对两个方向的处理不同：
 * - 库比代码旧（`user_version` 小于代码那一版）：清掉四张表重建——索引是派生数据，重建后重跑导入；
 * - 库比代码新：抛错、不动库（旧代码清表会毁掉新版本的数据）。
 *
 * 所以开库前先只读比版本，两个方向都在这里拦下：不替人清旧表，也不让新库在打开时才炸。
 */
export function openExistingStore(path = viper.getString("sag.db_path", SAG_DB_PATH)): FtsStore {
  if (!existsSync(path)) {
    throw new Error(`索引库不存在：${path}（本脚本不新建；先跑一次导入 / 检索把索引建起来）`);
  }

  const version = storeVersionOf(path);
  if (version !== STORE_SCHEMA_VERSION) {
    // 两个方向的后果不同，文案也分开：旧库被打开会清表，新库被打开会抛错
    const hint =
      version < STORE_SCHEMA_VERSION
        ? "打开它会把旧表清掉重建；重建索引后再跑本脚本"
        : "库比代码新，打开它会直接抛错；先升级代码再跑本脚本";
    throw new Error(
      `索引库 schema 版本 ${String(version)} 与代码认识的 ${String(STORE_SCHEMA_VERSION)} 不符：${path}（${hint}）`,
    );
  }

  return openRagStore(path);
}

/** 两侧评判器：Kev-4b 与生产同一份装配，jev 走 Needle `JevClassifier`（会话头由它补）。
 *
 * 注意：`kev` 侧读的是生产配置（`chatJudgeConfigFromViper()`），所以本脚本要求
 * `retrieval.systemone.client: siliconflow`；切到 `opencode` 后两侧会变成同一家、A/B 语义失效，
 * 那时候要先改这里的 judge 构造，再跑标定。
 */
export function buildJudges(input: { kevApiKey: string; jevApiKey: string }): JudgeBundle {
  const kevTimings: RequestTiming[] = [];
  const jevTimings: RequestTiming[] = [];
  const kev = createChatJudge(chatJudgeConfigFromViper(), {
    apiKey: input.kevApiKey,
    fetchImpl: timingFetch(kevTimings),
  });
  const jev = new EvidenceJudge(
    new JevClassifier({
      apiKey: input.jevApiKey,
      clientKind: "opencode",
      // 会话 id 每进程一个，不落配置（写进 yml 会让所有进程撞同一个 id）
      session: crypto.randomUUID(),
      model: OPENCODE_MODEL,
      timeoutMs: TIMEOUT_MS,
      // 不重试：与生产评判器同一口径，超时就是这一轮失败
      retries: 0,
      fetchImpl: timingFetch(jevTimings),
    }),
  );

  return { kev, jev, kevTimings, jevTimings };
}

/** 一侧跑一轮：失败折成 `error` 文本，不吞也不降级。 */
async function runSide(
  judge: Judge,
  options: { store: FtsStore; candidateK: number; units: readonly UnitRow[] },
  queries: readonly string[],
): Promise<SideOutcome> {
  const recorder = new RecordingJudge(judge);
  const startedAt = performance.now();
  try {
    const result = await searchForChat({
      store: options.store,
      judge: recorder,
      candidateK: options.candidateK,
      scorer: "systemone",
      queries,
      scope: { kind: "book" },
      units: options.units,
    });

    return {
      durationMs: Math.round(performance.now() - startedAt),
      error: null,
      hits: result.hits.map((hit) => hit.documentId),
      scored: recorder.list(),
    };
  } catch (cause) {
    return {
      durationMs: Math.round(performance.now() - startedAt),
      error: errorTextOf(cause),
      hits: [],
      scored: recorder.list(),
    };
  }
}

/** 逐条消息跑两侧：同一顺序、同一候选上限、同一批 units。 */
export async function runAb(
  messages: readonly UserMessage[],
  deps: {
    readonly store: FtsStore;
    readonly judges: { readonly kev: Judge; readonly jev: Judge };
    readonly candidateK: number;
    readonly unitsOf: (bookId: string) => readonly UnitRow[];
  },
): Promise<MessageReport[]> {
  const reports: MessageReport[] = [];
  for (const message of messages) {
    const options = {
      store: deps.store,
      candidateK: deps.candidateK,
      units: deps.unitsOf(message.bookId),
    };
    const kev = await runSide(deps.judges.kev, options, [message.text]);
    const jev = await runSide(deps.judges.jev, options, [message.text]);
    reports.push({ message, kev, jev, overlap: overlapOf(kev.hits, jev.hits) });
  }

  return reports;
}

/** 按 hop 分组：同一轮的候选共用同一份 evidence，标定时要一起重判。 */
export function hopGroupsOf(
  scored: readonly ScoredCandidate[],
): { readonly evidence: readonly Candidate[]; readonly entries: readonly ScoredCandidate[] }[] {
  const byHop = new Map<number, ScoredCandidate[]>();
  for (const entry of scored) {
    const list = byHop.get(entry.hop);
    if (list === undefined) {
      byHop.set(entry.hop, [entry]);
    } else {
      list.push(entry);
    }
  }

  return [...byHop.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, entries]) => ({ evidence: (entries[0] as ScoredCandidate).evidence, entries }));
}

/** 一批候选交给 jev 重判：带同一份 evidence，与原问题对齐的是 state 里的 `original_question`。 */
async function judgeInBatches(
  judge: Judge,
  message: string,
  candidates: readonly ScoredCandidate[],
  evidence: readonly Candidate[],
): Promise<Map<string, number>> {
  const scores = new Map<string, number>();
  for (let start = 0; start < candidates.length; start += CALIBRATION_BATCH) {
    const batch = candidates.slice(start, start + CALIBRATION_BATCH);
    const result = await judge.judge(
      message,
      batch.map((entry) => entry.candidate),
      evidence,
    );
    for (const candidate of result.candidates) {
      scores.set(candidate.id, candidate.score);
    }
  }

  return scores;
}

/** 标定：把 Kev-4b 判过的候选按 hop 分组，jev 用同一个问题、同一份 evidence 重判一遍。 */
export async function calibrate(
  judge: Judge,
  reports: readonly MessageReport[],
): Promise<CalibrationSample[]> {
  const samples: CalibrationSample[] = [];
  for (const report of reports) {
    for (const group of hopGroupsOf(report.kev.scored)) {
      const jevScores = await judgeInBatches(
        judge,
        report.message.text,
        group.entries,
        group.evidence,
      );
      for (const entry of group.entries) {
        const jevScore = jevScores.get(entry.id);
        if (jevScore !== undefined) {
          samples.push({ kevScore: entry.score, jevScore });
        }
      }
    }
  }

  return samples;
}

/** 报告主体：跑 A/B、标定，拼出三段文本。 */
export async function reportOf(deps: {
  readonly db: Database;
  readonly store: FtsStore;
  readonly messages: readonly UserMessage[];
  readonly candidateK: number;
  readonly judges: { readonly kev: Judge; readonly jev: Judge };
  readonly kevTimings: readonly RequestTiming[];
  readonly jevTimings: readonly RequestTiming[];
}): Promise<string> {
  const unitsCache = new Map<string, readonly UnitRow[]>();
  const unitsOf = (bookId: string): readonly UnitRow[] => {
    const cached = unitsCache.get(bookId);
    if (cached !== undefined) {
      return cached;
    }

    const units = queryUnits(deps.db, { bookId });
    unitsCache.set(bookId, units);

    return units;
  };

  const reports = await runAb(deps.messages, {
    store: deps.store,
    judges: deps.judges,
    candidateK: deps.candidateK,
    unitsOf,
  });
  // 标定会再打一批请求：先固定 A/B 阶段的请求清单，单请求统计只算这一段
  const abRequests = { kev: [...deps.kevTimings], jev: [...deps.jevTimings] };
  const calibration = summarizeCalibration(await calibrate(deps.judges.jev, reports));

  return [
    tableOf(reports, calibration.threshold),
    "",
    summaryOf(reports, calibration),
    requestSummaryOf(abRequests.kev, abRequests.jev),
  ].join("\n");
}

/** 入口的依赖盒：生产用 `defaultMainDeps()`，测试整盒替掉（不联网、不碰真库）。 */
export type MainDeps = {
  readonly write: (text: string) => void;
  readonly writeError: (text: string) => void;
  readonly readConfig: (key: string, fallback: string) => string;
  readonly readJevKey: () => Promise<string>;
  readonly judgesOf: (keys: { kev: string; jev: string }) => JudgeBundle;
  readonly openDb: (path: string) => Database;
  readonly openStore: (path: string) => FtsStore;
};

export function defaultMainDeps(): MainDeps {
  return {
    write: (text) => {
      process.stdout.write(text);
    },
    writeError: (text) => {
      process.stderr.write(text);
    },
    readConfig: (key, fallback) => viper.getString(key, fallback),
    readJevKey: () => readOpencodeKey(),
    judgesOf: (keys) => buildJudges({ kevApiKey: keys.kev, jevApiKey: keys.jev }),
    openDb: openExistingDb,
    openStore: openExistingStore,
  };
}

/** 缺 siliconflow key 的文案：入口先查一次，装配层再兜一次（`judgesOf` 可被测试替成 `kev: null`）。 */
const MISSING_KEV_KEY = "缺 siliconflow.api_key：在 res/config/secrets.local.yml 里填上再跑\n";

/** 入口：装配 → 开库（只开既有的）→ 跑 A/B → 打印。 */
export async function main(overrides: Partial<MainDeps> = {}): Promise<number> {
  const deps = { ...defaultMainDeps(), ...overrides };
  const dbPath = deps.readConfig("db.path", "data/teacher.db");
  const storePath = deps.readConfig("sag.db_path", SAG_DB_PATH);
  // 先查本仓要用的 key：两把都缺时该报 siliconflow，不是 jev（jev 是本脚本的对照侧）
  const kevApiKey = deps.readConfig("siliconflow.api_key", "");
  if (kevApiKey.trim() === "") {
    deps.writeError(MISSING_KEV_KEY);

    return 1;
  }

  let jevApiKey: string;
  try {
    jevApiKey = await deps.readJevKey();
  } catch (cause) {
    // key 读不到（没有 auth.json、JSON 不对）也算配置问题：给一句话，不扔栈
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  let bundle: JudgeBundle;
  try {
    bundle = deps.judgesOf({ kev: kevApiKey, jev: jevApiKey });
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  if (bundle.kev === null) {
    deps.writeError(MISSING_KEV_KEY);

    return 1;
  }

  let db: Database;
  let store: FtsStore;
  try {
    db = deps.openDb(dbPath);
    store = deps.openStore(storePath);
  } catch (cause) {
    deps.writeError(`${cause instanceof Error ? cause.message : String(cause)}\n`);

    return 1;
  }

  const messages = recentUserMessages(db, TARGET_MESSAGES);
  const longest = messages.reduce((max, message) => Math.max(max, message.text.length), 0);
  deps.write(`库 ${dbPath}：${String(messages.length)} 条用户消息，最长 ${String(longest)} 字\n`);
  if (messages.length === 0) {
    return 0;
  }

  deps.write(
    `${await reportOf({
      db,
      store,
      messages,
      candidateK: bundle.kev.candidateK,
      judges: { kev: bundle.kev.judge, jev: bundle.jev },
      kevTimings: bundle.kevTimings,
      jevTimings: bundle.jevTimings,
    })}\n`,
  );

  return 0;
}

// 只有 `bun run` 才走这里：子进程跑的用例进不了覆盖统计，留着这条会变成 noCoverage 存活体
// Stryker disable next-line BlockStatement: 同上——这段是命令行入口，单测不覆盖它
if (import.meta.main) {
  process.exitCode = await main();
}
