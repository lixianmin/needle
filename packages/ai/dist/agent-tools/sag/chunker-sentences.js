const JOIN_SEPARATOR = "\n\n";
const SENTENCE_ENDS = "。！？!?";
const TRAILING_CHARS = "。！？!?\"'”’）)]}";
/** 判断 index 处是不是句末：中文标点直接断，句号须后跟空白或收尾。 */
function isSentenceEnd(text, index) {
    const char = text[index] ?? "";
    const next = text[index + 1];
    return (SENTENCE_ENDS.includes(char) ||
        (char === "." && (next === undefined || /\s/.test(next) || `"'”’）)]}`.includes(next))));
}
function sentencesOf(text) {
    const sentences = [];
    let cursor = 0;
    let index = 0;
    while (index < text.length) {
        if (!isSentenceEnd(text, index)) {
            index += 1;
            continue;
        }
        let cut = index + 1;
        while (cut < text.length &&
            (/\s/.test(text[cut] ?? "") || TRAILING_CHARS.includes(text[cut] ?? ""))) {
            cut += 1;
        }
        sentences.push(text.slice(cursor, cut));
        cursor = cut;
        index = cut;
    }
    if (cursor < text.length) {
        sentences.push(text.slice(cursor));
    }
    return sentences;
}
function sentencesOfBlock(block) {
    const pieces = block.text.split("\n");
    return block.kind === "atom"
        ? []
        : block.kind === "text"
            ? sentencesOf(block.text)
            : pieces
                .map((piece, index) => (index === pieces.length - 1 ? piece : `${piece}\n`))
                .filter((line) => line !== "");
}
function pushSentences(draft, sentences) {
    if (sentences.length === 0) {
        draft.sentences.length = 0;
        return;
    }
    const last = draft.sentences.length - 1;
    if (last >= 0) {
        draft.sentences[last] = `${draft.sentences[last] ?? ""}${JOIN_SEPARATOR}`;
    }
    draft.sentences.push(...sentences);
}
function partsOf(text, sentences, bodyLimit) {
    if (text.length <= bodyLimit) {
        return [{ text, sentences }];
    }
    const parts = [];
    let group = [];
    let length = 0;
    for (const sentence of sentences) {
        if (group.length > 0 && length + sentence.length > bodyLimit) {
            parts.push({ text: group.join(""), sentences: group });
            group = [];
            length = 0;
        }
        group.push(sentence);
        length += sentence.length;
    }
    if (group.length > 0) {
        parts.push({ text: group.join(""), sentences: group });
    }
    return parts;
}
export function draftsOf(blocks, bodyLimit) {
    const drafts = [];
    let current = null;
    const flush = () => {
        if (current !== null) {
            drafts.push(current);
            current = null;
        }
    };
    const append = (heading, part) => {
        if (current !== null && current.heading !== heading) {
            flush();
        }
        if (current !== null &&
            current.body.length + JOIN_SEPARATOR.length + part.text.length <= bodyLimit) {
            current.body += JOIN_SEPARATOR + part.text;
            pushSentences(current, part.sentences);
            return;
        }
        flush();
        current = { heading, body: part.text, sentences: [...part.sentences] };
    };
    for (const block of blocks) {
        const sentences = sentencesOfBlock(block);
        if (block.kind !== "text") {
            append(block.heading, { text: block.text, sentences: [...sentences] });
            continue;
        }
        for (const part of partsOf(block.text, sentences, bodyLimit)) {
            append(block.heading, part);
        }
    }
    flush();
    return drafts;
}
export function applyOverlap(drafts, overlapChars) {
    if (overlapChars === 0) {
        return;
    }
    for (let index = drafts.length - 1; index >= 1; index -= 1) {
        const current = drafts[index];
        const previous = drafts[index - 1];
        if (current === undefined ||
            previous === undefined ||
            current.heading !== previous.heading ||
            current.sentences.length === 0) {
            continue;
        }
        const tail = [];
        let used = 0;
        for (let at = previous.sentences.length - 1; at >= 0; at -= 1) {
            const sentence = previous.sentences[at] ?? "";
            if (tail.length > 0 && used + sentence.length > overlapChars) {
                break;
            }
            tail.unshift(sentence);
            used += sentence.length;
            if (used >= overlapChars) {
                break;
            }
        }
        const prefix = tail.join("");
        current.body =
            prefix === ""
                ? current.body
                : prefix.endsWith("\n") || current.body.startsWith("\n")
                    ? prefix + current.body
                    : prefix + JOIN_SEPARATOR + current.body;
    }
}
