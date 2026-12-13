//! Trace the same resolution used by forwarding and the public model list.
//! The report deliberately contains no endpoint, credential, or request header.
use super::{
    normalize_registry_overrides, GatewayApiFormat, GatewayModelMetadata as Metadata,
    GatewayProvider, GatewayProviderModel,
};
use crate::model_capabilities::canonical_model_key;
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::{BTreeMap, HashMap};

pub(super) struct Evidence<'a> {
    catalog: Metadata,
    manual: Option<&'a Metadata>,
    upstream: Option<&'a Metadata>,
    local: &'a Metadata,
}

impl<'a> Evidence<'a> {
    pub(super) fn for_model(
        provider: &'a GatewayProvider,
        model: &'a GatewayProviderModel,
        overrides: &'a HashMap<String, Metadata>,
    ) -> Self {
        let id = model.upstream_model.trim();
        let mut catalog = Metadata::default();
        catalog.apply_registry_fallback(id, model.api_format);
        Self {
            catalog,
            manual: overrides.get(&canonical_model_key(id)),
            upstream: provider
                .cached_models
                .iter()
                .find(|m| m.id == id)
                .map(|m| &m.metadata),
            local: &model.metadata,
        }
    }

    pub(super) fn has_declared_levels(&self, model: &GatewayProviderModel) -> bool {
        [Some(self.local), self.manual, self.upstream]
            .into_iter()
            .flatten()
            .any(|m| !m.reasoning_levels.is_empty())
            || (!self.catalog.reasoning_levels.is_empty()
                && crate::model_capabilities::registry_model_capabilities(
                    &model.upstream_model,
                    Some(model.api_format.as_wire_name()),
                )
                .is_some())
    }

    pub(super) fn effective(&self) -> Metadata {
        let mut result = self.catalog.clone();
        if let Some(manual) = self.manual {
            result.apply_explicit_override(manual);
        }
        if let Some(upstream) = self.upstream {
            result.constrain_with_provider_metadata(upstream);
        }
        result.apply_explicit_override(self.local);
        result
    }

    fn explain(&self, field: Field, effective: &Metadata) -> (&'static str, bool) {
        let catalog = field.value(&self.catalog);
        let manual = self.manual.and_then(|m| field.value(m));
        let upstream = self.upstream.and_then(|m| field.value(m));
        let local = field.value(self.local);
        let mut known = [&catalog, &manual, &upstream, &local].into_iter().flatten();
        let conflict = known
            .next()
            .is_some_and(|first| known.any(|other| first != other));
        let result = field.value(effective);
        let source = if local.is_some() {
            "local"
        } else if upstream.is_some() && upstream == result {
            "upstream"
        } else if manual.is_some() && manual == result {
            "manual"
        } else if catalog.is_some() && catalog == result && manual.is_none() {
            "catalog"
        } else if upstream.is_some() {
            // A partial or empty intersection can be different from either input.
            "intersection"
        } else {
            "unknown"
        };
        (source, conflict)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Ord, PartialOrd, Serialize)]
#[serde(rename_all = "camelCase")]
enum Field {
    ContextLength,
    MaxOutputTokens,
    InputModalities,
    ReasoningLevels,
}

impl Field {
    const ALL: [Self; 4] = [
        Self::ContextLength,
        Self::MaxOutputTokens,
        Self::InputModalities,
        Self::ReasoningLevels,
    ];

    // Order and duplicate labels are not capability differences.
    fn value(self, m: &Metadata) -> Option<Value> {
        let values = match self {
            Self::ContextLength => return m.context_length.map(Value::from),
            Self::MaxOutputTokens => return m.max_output_tokens.map(Value::from),
            Self::InputModalities => &m.input_modalities,
            Self::ReasoningLevels => &m.reasoning_levels,
        };
        let mut set: Vec<_> = values.iter().collect();
        set.sort_unstable();
        set.dedup();
        (!set.is_empty()).then(|| json!(set))
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct RouteReport {
    provider_id: String,
    provider_name: String,
    model_index: usize,
    model: String,
    canonical_model: String,
    api_format: GatewayApiFormat,
    active: bool,
    fetched_at: Option<String>,
    default_reasoning_level: Option<String>,
    catalog: Metadata,
    upstream: Option<Metadata>,
    manual: Option<Metadata>,
    local: Metadata,
    effective: Metadata,
    sources: BTreeMap<Field, &'static str>,
    conflicts: Vec<Field>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AliasReport {
    alias: String,
    routes: Vec<RouteReport>,
    // Null indicates that the alias is not published, distinct from unknown metadata.
    effective: Option<Metadata>,
    conflicts: Vec<Field>,
    incomplete: Vec<Field>,
    disjoint: Vec<Field>,
}

pub(crate) fn report(
    providers: &[GatewayProvider],
    overrides: &HashMap<String, Metadata>,
) -> Vec<AliasReport> {
    let mut groups: BTreeMap<String, Vec<RouteReport>> = BTreeMap::new();
    for p in providers {
        for (i, m) in p.models.iter().enumerate() {
            let model = m.upstream_model.trim();
            if model.is_empty() {
                continue;
            }
            let evidence = Evidence::for_model(p, m, overrides);
            let effective = evidence.effective();
            let mut sources = BTreeMap::new();
            let mut conflicts = Vec::new();
            for field in Field::ALL {
                let (source, conflict) = evidence.explain(field, &effective);
                sources.insert(field, source);
                if conflict {
                    conflicts.push(field);
                }
            }
            let alias = m.alias.trim();
            let default_reasoning_level = crate::model_capabilities::registry_model_capabilities(
                model,
                Some(m.api_format.as_wire_name()),
            )
            .and_then(|c| c.default_reasoning_level)
            .filter(|level| effective.reasoning_levels.contains(level));
            groups
                .entry(alias.to_owned())
                .or_default()
                .push(RouteReport {
                    provider_id: p.id.clone(),
                    provider_name: p.name.clone(),
                    model_index: i,
                    model: model.to_owned(),
                    canonical_model: canonical_model_key(model),
                    api_format: m.api_format,
                    active: p.enabled && m.enabled && !alias.is_empty(),
                    fetched_at: p.models_fetched_at.clone(),
                    default_reasoning_level,
                    catalog: evidence.catalog,
                    upstream: evidence.upstream.cloned(),
                    manual: evidence.manual.cloned(),
                    local: evidence.local.clone(),
                    effective,
                    sources,
                    conflicts,
                });
        }
    }
    let mut reports = Vec::new();
    for (alias, routes) in groups {
        let active: Vec<_> = routes.iter().filter(|r| r.active).collect();
        let effective = active
            .iter()
            .map(|r| r.effective.clone())
            .reduce(|mut a, b| {
                a.merge_failover_capabilities(&b);
                a
            });
        let mut conflicts = Vec::new();
        let mut incomplete = Vec::new();
        let mut disjoint = Vec::new();
        for field in Field::ALL {
            let known: Vec<_> = active
                .iter()
                .filter_map(|r| field.value(&r.effective))
                .collect();
            let unknown = active.iter().any(|r| r.sources[&field] == "unknown");
            if !known.is_empty() && unknown {
                incomplete.push(field);
            }
            if known.windows(2).any(|w| w[0] != w[1]) {
                conflicts.push(field);
            }
            if !unknown && effective.as_ref().is_some_and(|m| field.value(m).is_none()) {
                disjoint.push(field);
            }
        }
        reports.push(AliasReport {
            alias,
            routes,
            effective,
            conflicts,
            incomplete,
            disjoint,
        });
    }
    reports.sort_by_key(|item| item.effective.is_none());
    reports
}

// Desktop drafts can change before saving. Resolve the batch once, without doing I/O.
#[cfg_attr(feature = "desktop", tauri::command)]
pub fn inspect_gateway_capabilities(
    providers: Vec<GatewayProvider>,
    overrides: HashMap<String, Metadata>,
) -> Vec<AliasReport> {
    report(&providers, &normalize_registry_overrides(overrides))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn provider(id: &str, metadata: Value) -> GatewayProvider {
        serde_json::from_value(json!({
            "id": id, "name": id, "baseUrl": "https://example.org",
            "apiKey": "hidden-test-key", "customHeaders": {"x-private": "private-header"},
            "models": [{"upstreamModel":"relic", "alias":"shared", "apiFormat":"openai_chat"}],
            "cachedModels": [{"id":"relic", "metadata":metadata}]
        }))
        .unwrap()
    }

    #[test]
    fn only_active_routes_contribute_to_alias_limits_and_warnings() {
        let a = provider(
            "a",
            json!({"contextLength": 8000,"inputModalities":["text","image"],"maxOutputTokens":500}),
        );
        let b = provider(
            "b",
            json!({"contextLength": 4000,"inputModalities":["image","text"]}),
        );
        let mut off = provider(
            "off",
            json!({"contextLength": 100,"inputModalities":["audio"]}),
        );
        off.enabled = false;
        let result = report(&[a, b, off], &HashMap::new());
        let item = &result[0];
        assert_eq!(item.conflicts, [Field::ContextLength]);
        assert_eq!(item.incomplete, [Field::MaxOutputTokens]);
        let public = item.effective.as_ref().unwrap();
        assert_eq!(public.context_length, Some(4000));
        assert_eq!(public.max_output_tokens, None);
        assert_eq!(public.input_modalities, ["text", "image"]);
        let wire = serde_json::to_string(&result).unwrap();
        for private in ["hidden-test-key", "private-header", "example.org"] {
            assert!(!wire.contains(private));
        }
    }

    #[test]
    fn missing_evidence_is_distinct_from_disjoint_capabilities() {
        let a = provider("a", json!({"reasoningLevels":["low"]}));
        let b = provider("b", json!({"reasoningLevels":["high"]}));
        let clash = report(&[a.clone(), b], &HashMap::new());
        assert_eq!(clash[0].disjoint, [Field::ReasoningLevels]);
        assert!(clash[0].incomplete.is_empty());
        let unknown = report(&[a, provider("c", json!({}))], &HashMap::new());
        assert_eq!(unknown[0].incomplete, [Field::ReasoningLevels]);
        assert!(unknown[0].disjoint.is_empty());
        assert!(unknown[0].conflicts.is_empty());
    }

    #[test]
    fn report_explains_wire_limits_and_legacy_overrides_without_guessing() {
        let mut p = provider(
            "a",
            json!({"contextLength":3000,"reasoningLevels":["max"],"inputModalities":["text","audio"]}),
        );
        let overrides = HashMap::from([(
            "relic".to_string(),
            Metadata {
                context_length: Some(9000),
                reasoning_levels: vec!["high".into()],
                input_modalities: vec!["text".into(), "image".into()],
                ..Default::default()
            },
        )]);
        p.models[0].metadata.max_output_tokens = Some(99);
        let r = &report(&[p.clone()], &overrides)[0].routes[0];
        assert_eq!(r.sources[&Field::ContextLength], "upstream");
        assert_eq!(r.sources[&Field::InputModalities], "intersection");
        assert_eq!(r.sources[&Field::MaxOutputTokens], "local");
        assert_eq!(r.effective.reasoning_levels, ["max"]);
        assert_eq!(r.conflicts.len(), 3);
        assert_eq!(
            json!(r.effective),
            json!(super::super::effective_provider_model_metadata(
                &p,
                &p.models[0],
                &overrides
            ))
        );
        p.cached_models.clear();
        p.models[0].metadata = Metadata::default();
        let result = report(&[p], &HashMap::new());
        assert!(result[0].routes[0]
            .sources
            .values()
            .all(|s| *s == "unknown"));
        assert!(result[0].conflicts.is_empty());
    }

    #[test]
    fn draft_uses_protocol_catalog_and_inactive_alias_is_not_published() {
        let mut p = provider("x", json!({}));
        p.models[0].upstream_model = "vendor/gpt-5.5-high".into();
        p.models[0].enabled = false;
        let report = inspect_gateway_capabilities(vec![p], HashMap::new());
        assert!(report[0].effective.is_none());
        assert_eq!(report[0].routes[0].canonical_model, "gpt-5.5");
        assert_eq!(
            report[0].routes[0].sources[&Field::ContextLength],
            "catalog"
        );
    }
}
