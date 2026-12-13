import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type { GatewayConfig } from "./types";
import { draftProviders, type AliasReport } from "./capabilities";

export function useCapabilities(
  { providers, modelRegistryOverrides }: GatewayConfig,
  visible: boolean,
) {
  const [aliases, setAliases] = useState<AliasReport[]>([]);
  const [error, setError] = useState(false);
  const [attempt, retry] = useState(0);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    if (!visible) return;
    let current = true;
    setLoading(true);
    setError(false);
    const timer = window.setTimeout(() => {
      void invoke<AliasReport[]>("inspect_gateway_capabilities", {
        providers: draftProviders(providers),
        overrides: modelRegistryOverrides ?? {},
      })
        .then((result) => {
          if (current) setAliases(result);
        })
        .catch(() => {
          if (current) {
            setAliases([]);
            setError(true);
          }
        })
        .finally(() => {
          if (current) setLoading(false);
        });
    }, 100);
    return () => {
      window.clearTimeout(timer);
      current = false;
    };
  }, [providers, modelRegistryOverrides, visible, attempt]);
  return { aliases, error, loading, retry: () => retry((n) => n + 1) };
}
