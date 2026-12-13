//! Offline, first-import-only path. No web endpoint accepts a desktop config.
use super::{admin, gateway, AppState, Database};
use anyhow::{anyhow, ensure};
use gateway::{GatewayModelMetadata, GatewayProvider, GatewayRoutingPolicy};
use std::{collections::HashMap, io::Read, sync::Arc};

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Routes {
    schema_version: u32,
    providers: Vec<GatewayProvider>,
    routing_policies: HashMap<String, GatewayRoutingPolicy>,
    routing_weights: HashMap<String, HashMap<String, u32>>,
    model_registry_overrides: HashMap<String, GatewayModelMetadata>,
}

pub(super) async fn import() -> anyhow::Result<()> {
    // Do not echo validation errors. Even a serde error may contain secret input.
    const MAX_BYTES: u64 = 8 * 1024 * 1024;
    let mut bytes = Vec::new();
    std::io::stdin()
        .lock()
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)?;
    ensure!(bytes.len() as u64 <= MAX_BYTES, "Import exceeds 8 MiB");
    let routes: Routes =
        serde_json::from_slice(&bytes).map_err(|_| anyhow!("Invalid route data"))?;
    ensure!(!routes.providers.is_empty(), "No providers to import");
    let db = Arc::new(Database::init()?);
    let mut config = gateway::load_config(&db).map_err(|_| anyhow!("Cannot read server config"))?;
    ensure!(
        config.revision > 0 && config.schema_version == routes.schema_version,
        "Initialize a compatible server before importing"
    );
    ensure!(
        config.providers.is_empty()
            && config.routing_policies.is_empty()
            && config.routing_weights.is_empty()
            && config.model_registry_overrides.is_empty(),
        "Refusing to overwrite existing server routes"
    );
    config.providers = routes.providers;
    config.routing_policies = routes.routing_policies;
    config.routing_weights = routes.routing_weights;
    config.model_registry_overrides = routes.model_registry_overrides;
    let mut config = gateway::normalize_config(config);
    for provider in &mut config.providers {
        if provider.models.is_empty()
            || url::Url::parse(&provider.base_url).is_ok_and(|url| url.scheme() == "http")
        {
            provider.enabled = false;
        }
        admin::check_provider(provider, true).map_err(|_| anyhow!("Invalid upstream settings"))?;
    }
    gateway::validate_config(&config).map_err(|_| anyhow!("Invalid route configuration"))?;
    let state = AppState::new(db);
    let saved = gateway::configuration::save(&state, config)
        .await
        .map_err(|_| anyhow!("Cannot commit imported routes"))?;
    println!(
        "Imported {} providers ({} enabled), {} overrides, revision {}",
        saved.providers.len(),
        saved.providers.iter().filter(|p| p.enabled).count(),
        saved.model_registry_overrides.len(),
        saved.revision
    );
    Ok(())
}
