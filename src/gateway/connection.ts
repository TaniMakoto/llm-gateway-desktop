import type {
  ApiFormat,
  GatewayConfig,
  GatewayProvider,
  ProviderModel,
  ProxyStatus,
} from "./types";

export const endpoints: Record<ApiFormat, string> = {
  openai_chat: "/v1/chat/completions",
  openai_responses: "/v1/responses",
  anthropic: "/v1/messages",
};

export function clientAddress(saved: GatewayConfig, status: ProxyStatus) {
  const host = (status.running ? status.address : saved.listenAddress).trim();
  const port = status.running ? status.port : saved.listenPort;
  if (host.includes(":")) {
    // Invalid legacy addresses must not prevent opening Settings to correct them.
    let ipv6 = host.startsWith("[") ? host : `[${host}]`;
    try {
      ipv6 = new URL(`http://${ipv6}`).hostname;
    } catch {
      return "";
    }
    return `http://${ipv6 === "[::]" ? "[::1]" : ipv6}:${port}`;
  }
  return `http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`;
}

export type Shell = "curl" | "PowerShell";

// Only emit data as single-quoted literals. The key is read at runtime by the shell.
export function requestExample(
  baseUrl: string,
  alias: string,
  protocol: ApiFormat,
  requireAuth: boolean,
  shell: Shell,
) {
  const anthropic = protocol === "anthropic";
  const url = baseUrl + endpoints[protocol];
  const body = JSON.stringify({
    model: alias,
    ...(protocol === "openai_responses"
      ? { input: "Hello" }
      : { messages: [{ role: "user", content: "Hello" }] }),
    ...(anthropic ? { max_tokens: 256 } : {}),
  });

  if (shell === "PowerShell") {
    const quote = (text: string) =>
      "'" + text.replace(/['‘’‚‛]/g, "$&$&") + "'";
    const headers = [
      ...(requireAuth
        ? [
            anthropic
              ? "  'x-api-key' = $env:LLM_GATEWAY_API_KEY"
              : '  Authorization = "Bearer $env:LLM_GATEWAY_API_KEY"',
          ]
        : []),
      ...(anthropic ? ["  'anthropic-version' = '2023-06-01'"] : []),
    ];
    return [
      ...(headers.length ? ["$headers = @{", ...headers, "}"] : []),
      "$body = " + quote(body),
      "Invoke-RestMethod -Method Post -Uri " + quote(url) + " `",
      "  -ContentType 'application/json; charset=utf-8' " +
        (headers.length ? "-Headers $headers " : "") +
        "`",
      "  -Body ([Text.Encoding]::UTF8.GetBytes($body))",
    ].join("\n");
  }

  const quote = (text: string) => "'" + text.replace(/'/g, "'\\''") + "'";
  return [
    "curl " + quote(url),
    "-H 'Content-Type: application/json'",
    ...(requireAuth
      ? [
          anthropic
            ? '-H "x-api-key: $LLM_GATEWAY_API_KEY"'
            : '-H "Authorization: Bearer $LLM_GATEWAY_API_KEY"',
        ]
      : []),
    ...(anthropic ? ["-H 'anthropic-version: 2023-06-01'"] : []),
    "-d " + quote(body),
  ].join(" \\" + "\n  ");
}

export function validateModel(
  model: ProviderModel,
  provider: GatewayProvider,
): string | null {
  const alias = model.alias.trim();
  if (!alias) return "请填写本地别名";
  if (!model.upstreamModel.trim()) return "请填写上游模型名";
  if (
    provider.models.some(
      (item) => item !== model && item.alias.trim() === alias,
    )
  ) {
    return "同一供应商内的别名不能重复";
  }
  return null;
}

export function configIssue(config: GatewayConfig) {
  const port = config.listenPort;
  if (!Number.isInteger(port) || port < 1 || port > 65535)
    return "监听端口必须是 1 到 65535 之间的整数";
  if (!config.listenAddress.trim()) return "请填写监听地址";
  if (config.requireAuth && !config.localApiKey.trim())
    return "启用本地鉴权时需要填写 API Key";
  for (const provider of config.providers) {
    for (const [index, model] of provider.models.entries()) {
      const issue = validateModel(model, provider);
      if (issue) return `${provider.name} · 第 ${index + 1} 条路由 · ${issue}`;
    }
  }
  return null;
}
