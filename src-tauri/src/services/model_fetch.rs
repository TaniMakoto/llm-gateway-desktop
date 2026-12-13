//! 模型列表获取服务
//!
//! 通过 OpenAI 兼容的 GET /v1/models 端点获取供应商可用模型列表。
//! 主要面向第三方聚合站（硅基流动、OpenRouter 等），以及把 Anthropic
//! 协议挂在兼容子路径上的官方供应商（DeepSeek、Kimi、智谱 GLM 等）。

use reqwest::header::{HeaderMap, HeaderName, HeaderValue, AUTHORIZATION, USER_AGENT};
use reqwest::StatusCode;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::time::Duration;

/// 获取到的模型信息
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FetchedModel {
    pub id: String,
    pub owned_by: Option<String>,
    pub display_name: Option<String>,
    #[serde(default)]
    pub context_length: Option<u64>,
    #[serde(default)]
    pub max_output_tokens: Option<u64>,
    #[serde(default)]
    pub input_modalities: Vec<String>,
    #[serde(default)]
    pub reasoning_levels: Vec<String>,
}

// Some gateways describe an advertised model and its selected endpoint separately.
// Respect the tighter positive limit. A zero/invalid placeholder is not a limit.
fn limit(value: &Value, keys: &[&str]) -> Option<u64> {
    keys.iter()
        .filter_map(|path| {
            let raw = value.pointer(path)?;
            raw.as_u64().or_else(|| raw.as_str()?.trim().parse().ok())
        })
        .filter(|v| (1..=9_007_199_254_740_991).contains(v))
        .min()
}

fn labels(value: &Value, paths: &[&str]) -> Vec<String> {
    for path in paths {
        let Some(items) = value.pointer(path).and_then(Value::as_array) else {
            continue;
        };
        let mut result = Vec::new();
        for item in items.iter().filter_map(Value::as_str) {
            let label = item.trim().to_ascii_lowercase();
            if !label.is_empty()
                && label.len() <= 64
                && !label.contains(char::is_control)
                && !result.contains(&label)
            {
                result.push(label);
            }
        }
        if !result.is_empty() {
            return result;
        }
    }
    Vec::new()
}

fn modalities(entry: &Value) -> Vec<String> {
    let inputs = labels(
        entry,
        &[
            "/input_modalities",
            "/inputModalities",
            "/supportedInputModalities",
            "/supported_input_modalities",
            "/architecture/input_modalities",
            "/capabilities/input_modalities",
        ],
    );
    if !inputs.is_empty() {
        return inputs;
    }
    // Claude's Models API describes optional inputs as individual support flags.
    let caps = &entry["capabilities"];
    if caps["image_input"]["supported"].is_boolean() && caps["pdf_input"]["supported"].is_boolean()
    {
        let mut supported = vec!["text".to_owned()];
        for kind in ["image", "pdf"] {
            if caps[format!("{kind}_input")]["supported"] == true {
                supported.push(kind.to_owned());
            }
        }
        return supported;
    }
    Vec::new()
}

fn reasoning(entry: &Value) -> Vec<String> {
    let values = labels(
        entry,
        &[
            "/reasoning/levels",
            "/thinking/levels",
            "/reasoning_levels",
            "/supported_reasoning_levels",
            "/reasoningLevels",
            "/supported_reasoning_efforts",
            "/capabilities/reasoning_levels",
        ],
    );
    if !values.is_empty() {
        return values;
    }
    let effort = &entry["capabilities"]["effort"];
    if effort["supported"] != true {
        return Vec::new();
    }
    ["minimal", "low", "medium", "high", "xhigh", "max"]
        .into_iter()
        .filter(|level| effort[*level]["supported"] == true)
        .map(str::to_owned)
        .collect()
}

const FETCH_TIMEOUT_SECS: u64 = 15;

/// 已知的「Anthropic 协议兼容子路径」后缀；按长度降序，最长前缀优先匹配。
/// baseURL 命中这些后缀时，候选列表会追加「剥离后缀再拼 /v1/models / /models」的版本。
const KNOWN_COMPAT_SUFFIXES: &[&str] = &[
    "/api/claudecode",
    "/api/anthropic",
    "/apps/anthropic",
    "/api/coding",
    "/claudecode",
    "/anthropic",
    "/step_plan",
    "/coding",
    "/claude",
];

/// 获取供应商的可用模型列表
///
/// 使用 OpenAI 兼容的 GET /v1/models 端点，按候选列表顺序尝试。
pub async fn fetch_models(
    base_url: &str,
    api_key: &str,
    is_full_url: bool,
    models_url_override: Option<&str>,
    user_agent: Option<HeaderValue>,
) -> Result<Vec<FetchedModel>, String> {
    let custom_headers = HashMap::new();
    fetch_models_with_options(
        base_url,
        api_key,
        is_full_url,
        models_url_override,
        user_agent,
        "bearer",
        "openai_chat",
        &custom_headers,
    )
    .await
}

/// Fetch models using the same public HTTP compatibility settings as normal
/// gateway traffic. This supports both OpenAI-style Bearer authentication and
/// Anthropic-style `x-api-key` + `anthropic-version` authentication.
pub async fn fetch_models_with_options(
    base_url: &str,
    api_key: &str,
    is_full_url: bool,
    models_url_override: Option<&str>,
    user_agent: Option<HeaderValue>,
    auth_style: &str,
    api_format: &str,
    custom_headers: &HashMap<String, String>,
) -> Result<Vec<FetchedModel>, String> {
    if api_key.trim().is_empty() {
        return Err("API Key is required to fetch models".to_string());
    }

    let candidates = build_models_url_candidates(base_url, is_full_url, models_url_override)?;
    let client = crate::proxy::http_client::model_list_client()?;
    let mut last_err: Option<String> = None;

    for url in &candidates {
        log::debug!("[ModelFetch] Requesting provider model list");
        let headers = build_fetch_headers(
            api_key,
            auth_style,
            api_format,
            custom_headers,
            user_agent.as_ref(),
        )?;
        let mut response = match client
            .get(url)
            .headers(headers)
            .timeout(Duration::from_secs(FETCH_TIMEOUT_SECS))
            .send()
            .await
        {
            Ok(r) => r,
            Err(e) => return Err(format!("Request failed: {}", e.without_url())),
        };

        let status = response.status();

        if status.is_success() {
            let mut bytes = Vec::new();
            while let Some(chunk) = response
                .chunk()
                .await
                .map_err(|_| "Incomplete model list")?
            {
                if bytes.len() + chunk.len() > 8 * 1024 * 1024 {
                    return Err("Model list exceeds 8 MiB".to_owned());
                }
                bytes.extend_from_slice(&chunk);
            }
            let payload: Value =
                serde_json::from_slice(&bytes).map_err(|_| "Invalid model list JSON")?;
            let mut models = parse_models_payload(&payload)?;
            models.sort_by(|a, b| a.id.cmp(&b.id));
            models.dedup_by(|a, b| a.id == b.id);
            return Ok(models);
        }

        if status == StatusCode::NOT_FOUND || status == StatusCode::METHOD_NOT_ALLOWED {
            last_err = Some(format!("HTTP {status}"));
            continue;
        }

        return Err(format!("HTTP {status}"));
    }

    Err(format!(
        "All candidates failed: {}",
        last_err.unwrap_or_else(|| "no candidates".to_string())
    ))
}

fn build_fetch_headers(
    api_key: &str,
    auth_style: &str,
    api_format: &str,
    custom_headers: &HashMap<String, String>,
    user_agent: Option<&HeaderValue>,
) -> Result<HeaderMap, String> {
    let mut headers = HeaderMap::new();

    // Authentication is controlled by the dedicated setting. Ignore auth-like
    // custom headers to avoid duplicate credentials and accidental key leakage.
    for (name, value) in custom_headers {
        if name.eq_ignore_ascii_case("authorization")
            || name.eq_ignore_ascii_case("x-api-key")
            || name.eq_ignore_ascii_case("host")
            || name.eq_ignore_ascii_case("content-length")
            || name.eq_ignore_ascii_case("user-agent")
        {
            continue;
        }
        let header_name = HeaderName::from_bytes(name.trim().as_bytes())
            .map_err(|e| format!("Invalid custom header name {name:?}: {e}"))?;
        let header_value = HeaderValue::from_str(value.trim())
            .map_err(|e| format!("Invalid custom header value for {name:?}: {e}"))?;
        headers.insert(header_name, header_value);
    }

    let use_x_api_key = auth_style.eq_ignore_ascii_case("x-api-key")
        || (auth_style.eq_ignore_ascii_case("auto")
            && api_format.eq_ignore_ascii_case("anthropic"));
    if use_x_api_key {
        headers.insert(
            HeaderName::from_static("x-api-key"),
            HeaderValue::from_str(api_key.trim())
                .map_err(|e| format!("Invalid API key header value: {e}"))?,
        );
        if !headers.contains_key("anthropic-version") {
            headers.insert(
                HeaderName::from_static("anthropic-version"),
                HeaderValue::from_static("2023-06-01"),
            );
        }
    } else {
        headers.insert(
            AUTHORIZATION,
            HeaderValue::from_str(&format!("Bearer {}", api_key.trim()))
                .map_err(|e| format!("Invalid API key header value: {e}"))?,
        );
    }

    if let Some(ua) = user_agent {
        headers.insert(USER_AGENT, ua.clone());
    }

    Ok(headers)
}

fn parse_models_payload(payload: &Value) -> Result<Vec<FetchedModel>, String> {
    let entries = payload
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| payload.get("models").and_then(Value::as_array))
        .or_else(|| payload.as_array())
        .ok_or_else(|| "Model list response does not contain a data/models array".to_string())?;

    let models = entries.iter().filter_map(parse_model).collect::<Vec<_>>();

    if models.is_empty() {
        Err("Model list response contained no model IDs".to_string())
    } else {
        Ok(models)
    }
}

pub(crate) fn parse_model(entry: &Value) -> Option<FetchedModel> {
    let id = entry
        .get("id")
        .and_then(Value::as_str)
        .or_else(|| entry.get("name")?.as_str()?.strip_prefix("models/"))?
        .trim();
    if id.is_empty() {
        return None;
    }
    Some(FetchedModel {
        id: id.to_string(),
        owned_by: entry
            .get("owned_by")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        display_name: entry
            .get("display_name")
            .and_then(Value::as_str)
            .map(ToString::to_string),
        context_length: limit(
            entry,
            &[
                "/context_length",
                "/context_window",
                "/inputTokenLimit",
                "/contextLength",
                "/max_input_tokens",
                "/top_provider/context_length",
            ],
        ),
        max_output_tokens: limit(
            entry,
            &[
                "/max_output_tokens",
                "/max_completion_tokens",
                "/outputTokenLimit",
                "/maxOutputTokens",
                "/max_tokens",
                "/top_provider/max_completion_tokens",
            ],
        ),
        input_modalities: modalities(entry),
        reasoning_levels: reasoning(entry),
    })
}

/// 构造「模型列表端点」的候选 URL 列表
///
/// 候选顺序：
/// 1. `models_url_override` 非空 → 只返回它
/// 2. baseURL 拼 `/v1/models`；若已以版本段 `/v{N}` 结尾（`/v1`、智谱
///    `/api/coding/paas/v4` 等），版本号已在路径里，改拼 `/models`
/// 3. 版本段非 `/v1`（如 `/v4`）时再追加 `/v1/models` 作为兜底次候选
/// 4. 若 baseURL 命中 [`KNOWN_COMPAT_SUFFIXES`]，剥离后缀再拼 `/v1/models`、`/models`
///
/// 结果已去重且保持首次出现顺序。
pub fn build_models_url_candidates(
    base_url: &str,
    is_full_url: bool,
    models_url_override: Option<&str>,
) -> Result<Vec<String>, String> {
    if let Some(raw) = models_url_override {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return Ok(vec![trimmed.to_string()]);
        }
    }

    let trimmed = base_url.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        return Err("Base URL is empty".to_string());
    }

    let mut candidates: Vec<String> = Vec::new();

    if is_full_url {
        if let Some(idx) = trimmed.find("/v1/") {
            candidates.push(format!("{}/v1/models", &trimmed[..idx]));
        } else if let Some(idx) = trimmed.rfind('/') {
            let root = &trimmed[..idx];
            if root.contains("://") && root.len() > root.find("://").unwrap() + 3 {
                candidates.push(format!("{root}/v1/models"));
            }
        }
        if candidates.is_empty() {
            return Err("Cannot derive models endpoint from full URL".to_string());
        }
        return Ok(candidates);
    }

    // baseURL 已以版本段 /v{N} 结尾时（如 `/v1`、智谱 `/api/coding/paas/v4`），
    // OpenAI 惯例的模型端点是 `{base}/models`，不能再补 `/v1`
    // （否则 .../coding/paas/v4/v1/models → 404）。
    if ends_with_version_segment(trimmed) {
        candidates.push(format!("{trimmed}/models"));
        // 版本段非 /v1 时，保留旧的 /v1/models 作为兜底次候选（正确路径已在前）。
        if !trimmed.ends_with("/v1") {
            candidates.push(format!("{trimmed}/v1/models"));
        }
    } else {
        candidates.push(format!("{trimmed}/v1/models"));
    }

    if let Some(stripped) = strip_compat_suffix(trimmed) {
        let root = stripped.trim_end_matches('/');
        if !root.is_empty() && root.contains("://") {
            candidates.push(format!("{root}/v1/models"));
            candidates.push(format!("{root}/models"));
        }
    }

    // 候选最多 3 条，线性去重即可，不值得上 HashSet。
    let mut unique: Vec<String> = Vec::with_capacity(candidates.len());
    for url in candidates {
        if !unique.iter().any(|u| u == &url) {
            unique.push(url);
        }
    }

    Ok(unique)
}

/// 若 baseURL 以任一已知兼容子路径结尾，返回剥离后的剩余部分；否则 `None`。
///
/// 依赖 [`KNOWN_COMPAT_SUFFIXES`] 按长度降序排列，确保最长前缀优先命中
/// （否则 `/anthropic` 会提前匹配掉 `/api/anthropic` 的场景）。
fn strip_compat_suffix(base_url: &str) -> Option<&str> {
    for suffix in KNOWN_COMPAT_SUFFIXES {
        if base_url.ends_with(*suffix) {
            return Some(&base_url[..base_url.len() - suffix.len()]);
        }
    }
    None
}

/// 判断 baseURL 是否以 OpenAI 风格的版本段 `/v{N}` 结尾（`N` 为一个或多个数字），
/// 例如 `/v1`、`.../paas/v4`。这类 URL 版本号已在路径中，模型端点应为
/// `{base}/models`，不能再补 `/v1`（智谱 Coding Plan 即 `.../coding/paas/v4`）。
fn ends_with_version_segment(url: &str) -> bool {
    let last = url.rsplit('/').next().unwrap_or("");
    last.strip_prefix('v')
        .is_some_and(|digits| !digits.is_empty() && digits.bytes().all(|b| b.is_ascii_digit()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_candidates_plain_root() {
        let c = build_models_url_candidates("https://api.siliconflow.cn", false, None).unwrap();
        assert_eq!(c, vec!["https://api.siliconflow.cn/v1/models"]);
    }

    #[test]
    fn test_candidates_trailing_slash() {
        let c = build_models_url_candidates("https://api.example.com/", false, None).unwrap();
        assert_eq!(c, vec!["https://api.example.com/v1/models"]);
    }

    #[test]
    fn test_candidates_with_v1() {
        let c = build_models_url_candidates("https://api.example.com/v1", false, None).unwrap();
        assert_eq!(c, vec!["https://api.example.com/v1/models"]);
    }

    #[test]
    fn test_candidates_zhipu_coding_paas_v4() {
        // 智谱 Coding Plan 端点以 /v4 版本段结尾：模型端点是 {base}/models，
        // 正确路径必须排在 .../v4/v1/models（404）之前。
        let c =
            build_models_url_candidates("https://open.bigmodel.cn/api/coding/paas/v4", false, None)
                .unwrap();
        assert_eq!(
            c,
            vec![
                "https://open.bigmodel.cn/api/coding/paas/v4/models",
                "https://open.bigmodel.cn/api/coding/paas/v4/v1/models",
            ]
        );
    }

    #[test]
    fn test_candidates_zai_coding_paas_v4() {
        let c = build_models_url_candidates("https://api.z.ai/api/coding/paas/v4", false, None)
            .unwrap();
        assert_eq!(
            c,
            vec![
                "https://api.z.ai/api/coding/paas/v4/models",
                "https://api.z.ai/api/coding/paas/v4/v1/models",
            ]
        );
    }

    #[test]
    fn test_ends_with_version_segment() {
        assert!(ends_with_version_segment("https://x.com/v1"));
        assert!(ends_with_version_segment(
            "https://open.bigmodel.cn/api/coding/paas/v4"
        ));
        assert!(ends_with_version_segment("https://x.com/v10"));
        assert!(!ends_with_version_segment("https://x.com/api"));
        assert!(!ends_with_version_segment("https://x.com/vX"));
        assert!(!ends_with_version_segment("https://x.com/models"));
        assert!(!ends_with_version_segment("https://api.siliconflow.cn"));
    }

    #[test]
    fn test_candidates_full_url() {
        let c = build_models_url_candidates(
            "https://proxy.example.com/v1/chat/completions",
            true,
            None,
        )
        .unwrap();
        assert_eq!(c, vec!["https://proxy.example.com/v1/models"]);
    }

    #[test]
    fn test_candidates_empty() {
        assert!(build_models_url_candidates("", false, None).is_err());
    }

    #[test]
    fn test_candidates_override_returns_single() {
        let c = build_models_url_candidates(
            "https://api.deepseek.com/anthropic",
            false,
            Some("https://api.deepseek.com/models"),
        )
        .unwrap();
        assert_eq!(c, vec!["https://api.deepseek.com/models"]);
    }

    #[test]
    fn test_candidates_override_empty_falls_through() {
        let c =
            build_models_url_candidates("https://api.siliconflow.cn", false, Some("   ")).unwrap();
        assert_eq!(c, vec!["https://api.siliconflow.cn/v1/models"]);
    }

    #[test]
    fn test_candidates_deepseek_strip_anthropic() {
        let c =
            build_models_url_candidates("https://api.deepseek.com/anthropic", false, None).unwrap();
        assert_eq!(
            c,
            vec![
                "https://api.deepseek.com/anthropic/v1/models",
                "https://api.deepseek.com/v1/models",
                "https://api.deepseek.com/models",
            ]
        );
    }

    #[test]
    fn test_candidates_zhipu_strip_api_anthropic() {
        let c = build_models_url_candidates("https://open.bigmodel.cn/api/anthropic", false, None)
            .unwrap();
        assert_eq!(
            c,
            vec![
                "https://open.bigmodel.cn/api/anthropic/v1/models",
                "https://open.bigmodel.cn/v1/models",
                "https://open.bigmodel.cn/models",
            ]
        );
    }

    #[test]
    fn test_candidates_bailian_strip_apps_anthropic() {
        let c = build_models_url_candidates(
            "https://dashscope.aliyuncs.com/apps/anthropic",
            false,
            None,
        )
        .unwrap();
        assert_eq!(
            c,
            vec![
                "https://dashscope.aliyuncs.com/apps/anthropic/v1/models",
                "https://dashscope.aliyuncs.com/v1/models",
                "https://dashscope.aliyuncs.com/models",
            ]
        );
    }

    #[test]
    fn test_candidates_stepfun_strip_step_plan() {
        let c =
            build_models_url_candidates("https://api.stepfun.com/step_plan", false, None).unwrap();
        assert_eq!(
            c,
            vec![
                "https://api.stepfun.com/step_plan/v1/models",
                "https://api.stepfun.com/v1/models",
                "https://api.stepfun.com/models",
            ]
        );
    }

    #[test]
    fn test_candidates_doubao_strip_api_coding() {
        let c = build_models_url_candidates(
            "https://ark.cn-beijing.volces.com/api/coding",
            false,
            None,
        )
        .unwrap();
        assert_eq!(
            c,
            vec![
                "https://ark.cn-beijing.volces.com/api/coding/v1/models",
                "https://ark.cn-beijing.volces.com/v1/models",
                "https://ark.cn-beijing.volces.com/models",
            ]
        );
    }

    #[test]
    fn test_candidates_rightcode_strip_claude() {
        let c = build_models_url_candidates("https://www.right.codes/claude", false, None).unwrap();
        assert_eq!(
            c,
            vec![
                "https://www.right.codes/claude/v1/models",
                "https://www.right.codes/v1/models",
                "https://www.right.codes/models",
            ]
        );
    }

    #[test]
    fn test_candidates_longer_suffix_wins() {
        // baseURL 以 /api/anthropic 结尾时，应剥离整个 /api/anthropic，
        // 而不是只剥离 /anthropic（那样会得到残缺的 https://.../api 根）。
        let c = build_models_url_candidates("https://api.z.ai/api/anthropic", false, None).unwrap();
        assert_eq!(
            c,
            vec![
                "https://api.z.ai/api/anthropic/v1/models",
                "https://api.z.ai/v1/models",
                "https://api.z.ai/models",
            ]
        );
    }

    #[test]
    fn test_candidates_no_suffix_no_strip() {
        let c = build_models_url_candidates("https://openrouter.ai/api", false, None).unwrap();
        assert_eq!(c, vec!["https://openrouter.ai/api/v1/models"]);
    }

    #[test]
    fn test_candidates_deduplicate() {
        // 虚构 case：baseURL 就是 "scheme://host"，剥不出子路径，应只有一个候选。
        let c = build_models_url_candidates("https://host.example.com", false, None).unwrap();
        assert_eq!(c.len(), 1);
    }

    #[test]
    fn nested_limits_and_effort_flags_are_explicit_and_conservative() {
        let rows = parse_models_payload(&serde_json::json!({"data":[
            {"id":"router", "context_length":"100000", "top_provider":{"context_length":64000,
             "max_completion_tokens":"8192"}, "architecture":{"input_modalities":["Text", "text", "Image"]},
             "supported_parameters":["reasoning"]},
            {"id":"claude", "max_input_tokens":200000, "max_tokens":16000, "capabilities":{
             "effort":{"supported":true,"low":{"supported":true},"max":{"supported":false}},
             "pdf_input":{"supported":true},"image_input":{"supported":false}}},
            {"name":"models/flash", "inputTokenLimit":0, "outputTokenLimit":-1, "reasoning_levels":[" High "]},
            {"id":"partial", "input_modalities":[], "architecture":{"input_modalities":["image"]}}
        ]})).unwrap();
        assert_eq!(rows[0].context_length, Some(64000));
        assert_eq!(rows[0].max_output_tokens, Some(8192));
        assert_eq!(rows[0].input_modalities, ["text", "image"]);
        assert!(rows[0].reasoning_levels.is_empty());
        assert_eq!(rows[1].context_length, Some(200000));
        assert_eq!(rows[1].max_output_tokens, Some(16000));
        assert_eq!(rows[1].reasoning_levels, ["low"]);
        assert_eq!(rows[1].input_modalities, ["text", "pdf"]);
        assert_eq!(rows[2].id, "flash");
        assert_eq!(rows[2].context_length, None);
        assert_eq!(rows[2].max_output_tokens, None);
        assert_eq!(rows[2].reasoning_levels, ["high"]);
        assert_eq!(rows[3].input_modalities, ["image"]);
    }

    #[test]
    fn test_parse_openai_models_response() {
        let payload = serde_json::json!({
            "object": "list",
            "data": [
                {"id":"gpt-4","object":"model","owned_by":"openai"},
                {"id":"claude-3-sonnet","object":"model","owned_by":"anthropic"}
            ]
        });
        let data = parse_models_payload(&payload).unwrap();
        assert_eq!(data.len(), 2);
        assert_eq!(data[0].id, "gpt-4");
        assert_eq!(data[0].owned_by.as_deref(), Some("openai"));
        assert_eq!(data[1].id, "claude-3-sonnet");
    }

    #[test]
    fn test_parse_model_capability_metadata() {
        let payload = serde_json::json!({
            "data": [
                {
                    "id": "reasoning-model",
                    "context_length": 1000000,
                    "max_completion_tokens": "128000",
                    "input_modalities": ["TEXT", "image"],
                    "reasoning": {"levels": ["low", "medium", "high", "xhigh"]}
                },
                {
                    "id": "gemini-shaped-model",
                    "context_window": 2000000,
                    "max_output_tokens": 65536,
                    "supportedInputModalities": ["TEXT", "IMAGE", "AUDIO"],
                    "thinking": {"levels": ["medium", "high"]}
                }
            ]
        });

        let data = parse_models_payload(&payload).unwrap();
        assert_eq!(data[0].context_length, Some(1_000_000));
        assert_eq!(data[0].max_output_tokens, Some(128_000));
        assert_eq!(data[0].input_modalities, vec!["text", "image"]);
        assert_eq!(
            data[0].reasoning_levels,
            vec!["low", "medium", "high", "xhigh"]
        );
        assert_eq!(data[1].context_length, Some(2_000_000));
        assert_eq!(data[1].max_output_tokens, Some(65_536));
        assert_eq!(data[1].input_modalities, vec!["text", "image", "audio"]);
        assert_eq!(data[1].reasoning_levels, vec!["medium", "high"]);
    }

    #[test]
    fn test_parse_anthropic_models_response() {
        let payload = serde_json::json!({
            "data": [
                {
                    "type": "model",
                    "id": "claude-sonnet-example",
                    "display_name": "Claude Sonnet Example",
                    "created_at": "2025-01-01T00:00:00Z"
                }
            ],
            "has_more": false
        });
        let data = parse_models_payload(&payload).unwrap();
        assert_eq!(data[0].id, "claude-sonnet-example");
        assert_eq!(data[0].display_name.as_deref(), Some("Claude Sonnet Example"));
        assert!(data[0].owned_by.is_none());
    }

    #[test]
    fn test_parse_response_empty_data_is_error() {
        let payload = serde_json::json!({"object":"list","data":[]});
        assert!(parse_models_payload(&payload).is_err());
    }

    #[test]
    fn test_anthropic_fetch_headers() {
        let headers = build_fetch_headers(
            "test-key",
            "auto",
            "anthropic",
            &HashMap::new(),
            None,
        )
        .unwrap();
        assert_eq!(
            headers.get("x-api-key").unwrap().to_str().unwrap(),
            "test-key"
        );
        assert_eq!(
            headers
                .get("anthropic-version")
                .unwrap()
                .to_str()
                .unwrap(),
            "2023-06-01"
        );
        assert!(headers.get(AUTHORIZATION).is_none());
    }
}
