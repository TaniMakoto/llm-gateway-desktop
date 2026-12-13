/**
 * 将 LaTeX 风格的定界符规范化为 remark-math 认识的 `$` / `$$`。
 *
 * 上游模型常用 `\[ … \]`（块级）和 `\( … \)`（行内），但 remark-math 只识别
 * `$`。若不转换，CommonMark 会把定界符里的反斜杠当转义符吃掉，只剩裸 `[` `(`，
 * 而 `\sum`、`\frac` 等命令原样漏出成纯文本——这正是渲染错乱的根因。
 *
 * 两点必须保护：
 * - `\\`（aligned 环境里的换行）不能被误当作定界符拆开；用单次交替匹配把 `\\`
 *   先吃掉即可，避免在第二个反斜杠上错误命中 `\(` / `\)`。
 * - 代码块 / 行内代码里字面出现的 `\[`、`\(` 等不应被改写（否则会破坏“如何书写
 *   LaTeX”这类回复）；将代码片段作为整体匹配。
 */
export function normalizeMathDelimiters(src: string): string {
  // An unfinished fenced block is still code while a reply is streaming.
  return src.replace(
    /```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`|\\\\|\\\[|\\\]|\\\(|\\\)/g,
    (match) => {
      switch (match) {
        case "\\[":
        case "\\]":
          return "$$";
        case "\\(":
        case "\\)":
          return "$";
        default:
          return match;
      }
    },
  );
}

export function mayContainMath(normalized: string) {
  return (
    normalized.includes("$") || /(?:`{3,}|~{3,})[ \t]*math\b/.test(normalized)
  );
}
