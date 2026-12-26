export function truncate(text, maxChars) {
    return text.length <= maxChars
        ? text
        : `${text.slice(0, maxChars)}\n…（已截断，原文 ${text.length} 字符）`;
}
