const HEADING = /^[ \t]{0,3}(#{1,6})[ \t]+(.*)/;
const FENCE = /^\s{0,3}(`{3,}|~{3,})/;
const TABLE_ROW = /^\s*\|/;
function headingPathOf(stack, base) {
    return [base, ...stack]
        .map((part) => part.trim())
        .filter((part) => part !== "")
        .join(" / ");
}
function isFenceEnd(line, fence) {
    const marker = FENCE.exec(line)?.[1] ?? "";
    return marker.startsWith(fence.slice(0, 1)) && marker.length >= fence.length;
}
export function blocksOf(text, base) {
    const blocks = [];
    const stack = [];
    let paragraph = [];
    let fence = null;
    let fenceLines = [];
    let atom = null;
    let atomLines = [];
    const headingNow = () => headingPathOf(stack, base);
    const flushParagraph = () => {
        if (paragraph.length > 0) {
            blocks.push({ heading: headingNow(), text: paragraph.join("\n").trim(), kind: "text" });
            paragraph = [];
        }
    };
    const flushFence = () => {
        if (fenceLines.length > 0) {
            blocks.push({ heading: headingNow(), text: fenceLines.join("\n"), kind: "fence" });
            fenceLines = [];
        }
    };
    const flushAtom = () => {
        if (atomLines.length > 0) {
            blocks.push({ heading: headingNow(), text: atomLines.join("\n"), kind: "atom" });
            atomLines = [];
            atom = null;
        }
    };
    for (const line of text.split("\n")) {
        if (fence !== null) {
            fenceLines.push(line);
            if (isFenceEnd(line, fence)) {
                flushFence();
                fence = null;
            }
            continue;
        }
        if (atom === "math" || (atom === "table" && TABLE_ROW.test(line))) {
            atomLines.push(line);
            if (atom === "math" && line.trim().endsWith("$$")) {
                flushAtom();
            }
            continue;
        }
        if (atom !== null) {
            flushAtom();
        }
        const fenceMatch = FENCE.exec(line);
        if (fenceMatch !== null) {
            flushParagraph();
            fence = fenceMatch[1] ?? "";
            fenceLines = [line];
            continue;
        }
        const trimmed = line.trim();
        if (trimmed.startsWith("$$")) {
            flushParagraph();
            atom = "math";
            atomLines = [line];
            if (trimmed.length > 4 && trimmed.endsWith("$$")) {
                flushAtom();
            }
            continue;
        }
        if (TABLE_ROW.test(line)) {
            flushParagraph();
            atom = "table";
            atomLines = [line];
            continue;
        }
        const headingMatch = HEADING.exec(line);
        if (headingMatch !== null) {
            flushParagraph();
            const level = (headingMatch[1] ?? "").length;
            let title = (headingMatch[2] ?? "").trim();
            while (title.endsWith("#")) {
                title = title.slice(0, -1);
            }
            title = title.trim();
            while (stack.length < level - 1) {
                stack.push("");
            }
            stack.length = level - 1;
            stack.push(title);
            continue;
        }
        if (trimmed === "") {
            flushParagraph();
            continue;
        }
        paragraph.push(line);
    }
    flushParagraph();
    flushFence();
    flushAtom();
    return blocks;
}
