export function truncate(text: string, maxChars: number): string {
  return text.length <= maxChars
    ? text
    : `${text.slice(0, maxChars)}\n…（已截断，原文 ${text.length} 字符）`;
}
