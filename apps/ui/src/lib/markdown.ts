// A small, safe reading of the Markdown that review text uses: paragraphs split by blank lines, "- " or "* " list items,
// and `inline code` spans. Everything else stays plain text; nothing becomes HTML.
export type Inline = { code: boolean; text: string };
export type MarkdownBlock = { kind: "paragraph"; inlines: Inline[] } | { kind: "list"; items: Inline[][] };

// Splits a line into plain and code spans at backticks. An unmatched backtick stays literal.
export function inlines(line: string): Inline[] {
  const parts = line.split("`");
  if (parts.length % 2 === 0) return [{ code: false, text: line }];
  return parts.map((text, index) => ({ code: index % 2 === 1, text })).filter((part) => part.text !== "");
}

export function markdownBlocks(text: string): MarkdownBlock[] {
  return text.trim().split(/\n\s*\n/).map((chunk): MarkdownBlock => {
    const lines = chunk.split("\n");
    if (lines.every((line) => /^\s*[-*] /.test(line))) return { kind: "list", items: lines.map((line) => inlines(line.replace(/^\s*[-*] /, ""))) };
    return { kind: "paragraph", inlines: inlines(lines.join(" ")) };
  });
}
