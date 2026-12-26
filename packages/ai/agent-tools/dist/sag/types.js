/**
 * SAG 检索内核的数据形状：候选、扩展词、待灌文档与检索参数。
 *
 * 对外行为由具体类提供，这里的类型只描述数据形状。
 */
/** 缺省组合：50 / 10 / 20 / 1（两轮）/ 10 / 512。 */
export const DEFAULT_RETRIEVAL = {
    candidateK: 50,
    seedK: 10,
    expansionTermLimit: 20,
    maxHops: 1,
    topK: 10,
    chunkChars: 512,
};
