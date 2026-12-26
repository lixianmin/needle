export const MAX_REDIRECTS = 5;
export const FETCH_TIMEOUT_MS = 15_000;
export const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
export const DEFAULT_MAX_CHARS = 20_000;
export const MAX_MAX_CHARS = 100_000;
export const DEFAULT_SEARCH_COUNT = 5;
export const MAX_SEARCH_COUNT = 10;
export const DEEPSEEK_SEARCH_URL = "https://api.deepseek.com/v1/tools/search";
export const DEEPSEEK_KEY_ENV = "DEEPSEEK_API_KEY";
export const MISSING_KEY_REASON =
  "未配置 DEEPSEEK_API_KEY（web_search 只走 DeepSeek 搜索，不回落到别的搜索源）";
