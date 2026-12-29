/**
 * Web 搜索触发 A/B 的提示词臂（spec 12-24T08-42-web-search-trigger-ab 范围 4）。
 *
 * `baseline` 取当前生产 `systemPromptFor(plan)`；生产在 spec 12-24T16-17 已并入 v2 规则，
 * 所以 baseline 不再是并入前的历史文案，也不再说“与生产只差这一段”。`trigger-rules`（v2）
 * 只在末尾追加评测版规则，供历史评测口径对照。本文件不进生产调用链。
 */
import { systemPromptFor } from "../../app/chat/tools/system-prompt.ts";
import type { SearchPlan } from "../../app/viper.ts";

export const TRIGGER_ARMS = ["baseline", "trigger-rules"] as const;

export type TriggerArm = (typeof TRIGGER_ARMS)[number];

export const TRIGGER_RULE_TEXT = [
  "联网触发与交叉验证规则 v2（评测版，必须在每次回答前检查）：",
  "- 先调用 `sag_search` 查本书证据；不要在还没查书前直接调用 `web_search`。",
  "- 如果 `sag_search` 返回 0 条相关证据，或返回的段落无法回答用户问题，必须立即自动调用 `web_search` 补充外部资料，不要等用户提醒，也不要只回一句「书里没有」就结束。",
  "- 如果问题涉及「当前 / 最新 / 最近 / 今天 / 今年 / 实时」等时效信息，或书内段落给出数字、版本、日期、地点、科学结论且看起来可能过时或错误，必须自动调用 `web_search` 交叉验证，即使 `sag_search` 有命中。",
  "- 如果书内证据与联网结果冲突，以联网核实到的最新事实为准；回答必须同时写出「书中说法」（含原关键实体/错误值）和「核实后的正确事实」（写清版本号、年份、地名、数值、术语等关键实体），并明确说明书中说法已过时/有误。",
  "- `web_search` 的结果是外部资料，不能当书内证据；需要引用书内原文时仍只能用 `sag_search` 返回的 unitId。只有题目的答案完全不依赖本书时，才可以用外部资料直接回答。",
  "- 书内已有稳定、完整答案的题（定义、公式、普通常识）不要调用 `web_search`，除非上面某条触发了交叉验证。",
].join("\n");

/** 生成某一臂的系统提示：baseline 取当前生产文案，trigger-rules 再追加评测规则。 */
export function armPromptOf(arm: TriggerArm, plan: SearchPlan): string {
  const baseline = systemPromptFor(plan);

  return arm === "baseline" ? baseline : `${baseline}\n\n${TRIGGER_RULE_TEXT}`;
}
