/** 数字 id 按数值比，非数字退化为字典序。 */
export function compareIds(left, right) {
    if (left !== right && /^\d+$/u.test(left) && /^\d+$/u.test(right)) {
        return Number(left) - Number(right);
    }
    return left < right ? -1 : left > right ? 1 : 0;
}
/** 按分数降序，平分时保召回顺序，再按 id 稳定排序。 */
export function rank(candidates) {
    return [...candidates].sort((left, right) => right.score - left.score || left.order - right.order || compareIds(left.id, right.id));
}
/** 多份候选按位置交替合并（同 id 去重）。 */
export function interleave(lists, limit) {
    const seen = new Set();
    const result = [];
    for (let position = 0; position < limit; position += 1) {
        for (const list of lists) {
            const candidate = list[position];
            if (candidate === undefined || seen.has(candidate.id)) {
                continue;
            }
            seen.add(candidate.id);
            result.push({ ...candidate, order: result.length });
            if (result.length === limit) {
                return result;
            }
        }
    }
    return result;
}
/** 多组候选按 id 合并：同一 id 取最后一组。 */
export function mergeById(...groups) {
    const merged = new Map();
    for (const group of groups) {
        for (const candidate of group) {
            merged.set(candidate.id, candidate);
        }
    }
    return [...merged.values()];
}
/** 并集后按最高分取前 limit 条：同一 id 只留最高分那条，按首次出现定序。 */
export function mergeBest(lists, limit) {
    if (lists.length === 1) {
        return [...(lists[0] ?? [])];
    }
    const best = new Map();
    const order = [];
    const longest = lists.reduce((max, list) => Math.max(max, list.length), 0);
    for (let position = 0; position < longest; position += 1) {
        for (const list of lists) {
            const candidate = list[position];
            if (candidate === undefined) {
                continue;
            }
            const seen = best.get(candidate.id);
            if (seen === undefined) {
                order.push(candidate.id);
            }
            if (seen === undefined || candidate.score > seen.score) {
                best.set(candidate.id, candidate);
            }
        }
    }
    return order
        .slice(0, limit)
        .map((id, index) => ({ ...best.get(id), order: index }));
}
