/** 台账字段上限：与 foreman `core/ledger.ts` 同一口径（标题一行摘要，正文够放需求与验收）。 */
/** 标题上限：一行摘要，超过就不是「一条任务」而是一篇文章。 */
export declare const MAX_TITLE_CHARS = 200;
/** 正文上限：够放一段需求与验收，再长应去 spec 文档。 */
export declare const MAX_BODY_CHARS = 20000;
