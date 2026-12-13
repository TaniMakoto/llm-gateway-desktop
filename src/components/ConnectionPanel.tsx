import { useState } from "react";
import { ChevronDown, Copy, PlugZap, Terminal } from "lucide-react";
import { endpoints, requestExample, type Shell } from "@/gateway/connection";
import type { ApiFormat, GatewayConfig } from "@/gateway/types";
import { cn } from "@/lib/utils";

const protocols = [
  ["openai_chat", "Chat"],
  ["openai_responses", "Responses"],
  ["anthropic", "Messages"],
] as const;

type CopyText = (value: string, label: string) => void;

function CopyButton({
  label,
  value,
  onCopy,
}: {
  label: string;
  value: string;
  onCopy: CopyText;
}) {
  return (
    <button
      type="button"
      className="icon-button shrink-0 text-muted-foreground hover:text-primary"
      title={`复制${label}`}
      aria-label={`复制${label}`}
      onClick={() => onCopy(value, label)}
    >
      <Copy className="h-3.5 w-3.5" />
    </button>
  );
}

export function ConnectionPanel({
  saved,
  baseUrl,
  aliases,
  onCopy,
  dirty,
}: {
  saved: GatewayConfig;
  baseUrl: string;
  aliases: string[];
  onCopy: CopyText;
  dirty: boolean;
}) {
  const [protocol, setProtocol] = useState<ApiFormat>("openai_chat");
  const [alias, setAlias] = useState("");
  const [shell, setShell] = useState<Shell>("curl");
  const selected = aliases.includes(alias) ? alias : aliases[0];
  if (!baseUrl)
    return (
      <section role="alert" className="panel p-4 text-destructive">
        接入地址无效，请在网关设置中修改监听地址。
      </section>
    );
  const url = protocol === "anthropic" ? baseUrl : baseUrl + "/v1";
  const example =
    selected &&
    requestExample(baseUrl, selected, protocol, saved.requireAuth, shell);
  return (
    <section className="panel min-w-0 p-4 lg:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 font-semibold">
          <PlugZap className="h-[17px] w-[17px] text-primary" />
          客户端接入
        </h2>
        <div
          className="flex rounded-lg bg-muted p-0.5 text-[11px]"
          role="group"
          aria-label="接入协议"
        >
          {protocols.map(([id, name]) => (
            <button
              key={id}
              onClick={() => setProtocol(id)}
              aria-pressed={protocol === id}
              className={cn(
                "rounded-md px-2 py-1 font-medium transition hover:text-foreground",
                protocol === id
                  ? "bg-card text-primary shadow-sm"
                  : "text-muted-foreground",
              )}
            >
              {name}
            </button>
          ))}
        </div>
      </div>
      {dirty && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-300">
          下方使用已保存的配置，待保存的修改尚未生效。
        </p>
      )}
      <div className="mt-3 flex items-center gap-2 text-[11px] text-muted-foreground">
        <span>{protocol === "anthropic" ? "Anthropic" : "OpenAI"}</span>
        <span className="font-mono font-medium text-primary">POST</span>
        <code className="truncate">{endpoints[protocol]}</code>
      </div>
      <div className="mt-3 grid grid-cols-[60px_minmax(0,1fr)] items-center gap-x-2 gap-y-2.5 text-xs">
        <span className="text-muted-foreground">Base URL</span>
        <div className="value-field">
          <code className="flex-1 truncate" title={url}>
            {url}
          </code>
          <CopyButton label="Base URL" value={url} onCopy={onCopy} />
        </div>
        <span className="text-muted-foreground">API Key</span>
        {saved.requireAuth && saved.localApiKey ? (
          <div className="value-field">
            <span
              className="flex-1 truncate tracking-[.14em]"
              aria-label="密钥已隐藏"
            >
              ••••••••••••
            </span>
            <CopyButton
              label="本地 API Key"
              value={saved.localApiKey}
              onCopy={onCopy}
            />
          </div>
        ) : (
          <div className="value-field text-amber-700 dark:text-amber-300">
            {saved.requireAuth ? "未设置" : "未启用本地鉴权"}
          </div>
        )}
        <span className="text-muted-foreground">模型别名</span>
        <div className="value-field">
          {selected ? (
            <>
              <select
                aria-label="接入模型别名"
                className="min-w-0 flex-1 truncate bg-transparent font-mono"
                value={selected}
                onChange={(e) => setAlias(e.target.value)}
              >
                {aliases.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
              <CopyButton label="模型别名" value={selected} onCopy={onCopy} />
            </>
          ) : (
            <span className="text-muted-foreground">
              保存并启用模型路由后可选
            </span>
          )}
        </div>
      </div>
      {example && (
        <details className="group mt-4 border-t pt-3">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-xs font-medium text-muted-foreground hover:text-foreground">
            <Terminal className="h-4 w-4" />
            请求示例
            <ChevronDown className="ml-auto h-4 w-4 group-open:rotate-180" />
          </summary>
          <div className="mt-3 flex items-center justify-between">
            <select
              className="input h-8 text-xs"
              aria-label="命令行环境"
              value={shell}
              onChange={(e) => setShell(e.target.value as Shell)}
            >
              <option value="curl">cURL · Bash</option>
              <option>PowerShell</option>
            </select>
            <button
              className="secondary-button h-8"
              onClick={() => onCopy(example, "请求示例")}
            >
              <Copy className="h-3.5 w-3.5" />
              复制示例
            </button>
          </div>
          {saved.requireAuth && (
            <p className="mt-2 break-words text-xs leading-5 text-muted-foreground">
              请先把本地密钥写入环境变量 <code>LLM_GATEWAY_API_KEY</code>
              。示例中不含密钥。
            </p>
          )}
          <pre className="mt-2 whitespace-pre-wrap break-all rounded-lg bg-muted p-3 font-mono text-[11px] leading-5">
            {example}
          </pre>
        </details>
      )}
    </section>
  );
}
