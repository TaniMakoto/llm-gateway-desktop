import { lazy, memo, Suspense } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import rehypeHighlight from "rehype-highlight";
import { mayContainMath, normalizeMathDelimiters } from "@/gateway/markdown";

const MathMarkdown = lazy(() => import("./MathMarkdown"));

/**
 * 将模型回复的 Markdown 源文本渲染为富文本。
 *
 * - remark-gfm：表格、删除线、任务列表、自动链接。
 * - remark-math + rehype-katex：数学公式（KaTeX），配合定界符规范化，
 *   支持上游常见的 `\[ … \]` / `\( … \)` 写法。
 * - rehype-highlight：代码块语法高亮（hljs 仅负责给 token 加 class，配色由
 *   `.markdown-body` 下的样式表按主题变量统一提供，见 src/index.css）。
 *
 * react-markdown 默认对原始 HTML 转义，不使用 dangerouslySetInnerHTML，
 * 因此可安全渲染来自上游模型的文本。
 */
export const Markdown = memo(function Markdown({
  content,
}: {
  content: string;
}) {
  const text = normalizeMathDelimiters(content);
  const plain = (
    <ReactMarkdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={[rehypeHighlight]}
    >
      {text}
    </ReactMarkdown>
  );
  return (
    <div className="markdown-body">
      {mayContainMath(text) ? (
        <Suspense fallback={plain}>
          <MathMarkdown text={text} />
        </Suspense>
      ) : (
        plain
      )}
    </div>
  );
});
