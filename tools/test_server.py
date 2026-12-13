#!/usr/bin/env python3
"""Run the debug server in a disposable directory with loopback-only traffic."""
from __future__ import annotations
import argparse
import gzip
import http.client
import json
import os
import socket
import sqlite3
import subprocess
import tempfile
import threading
import time
from http.server import ThreadingHTTPServer
from pathlib import Path

import mock_upstream
import smoke_test


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("binary", type=Path)
    binary = parser.parse_args().binary.resolve()
    os.environ["NO_PROXY"] = os.environ["no_proxy"] = "127.0.0.1,localhost"
    observed = []
    model_requests = []

    class CheckUpstream(mock_upstream.MockHandler):
        def do_GET(self):
            model_requests.append(self.path)
            if len(model_requests) == 1 and self.path == "/v1/models":
                self.send_json(200, {"data": [{"id": "mock-chat", "context_length": 32000,
                                              "architecture": {"input_modalities": ["text"]}}]})
            else:
                self.send_response(302)
                self.send_header("Location", "/must-not-follow")
                self.end_headers()

        def do_POST(self):
            observed.append({k.lower(): v for k, v in self.headers.items()})
            super().do_POST()

        def log_message(self, *args):
            pass

    with tempfile.TemporaryDirectory() as tmp, ThreadingHTTPServer(("127.0.0.1", 0), CheckUpstream) as mock:
        threading.Thread(target=mock.serve_forever, daemon=True).start()
        sockets = [socket.socket() for _ in range(3)]
        for sock in sockets:
            sock.bind(("127.0.0.1", 0))
        api, admin, edge = [s.getsockname()[1] for s in sockets]
        for sock in sockets:
            sock.close()
        env = dict(os.environ, GATEWAY_DATA_DIR=tmp, GATEWAY_API_PORT=str(api),
                   GATEWAY_ADMIN_PORT=str(admin), GATEWAY_EDGE_PORT=str(edge),
                   HOME=tmp, USERPROFILE=tmp, HERMES_HOME=tmp, LLM_GATEWAY_TEST_HOME=tmp, GATEWAY_PUBLIC_BASE="")

        def request(port, path, status, key=None, obj=None, headers=None, method=None):
            conn = http.client.HTTPConnection("127.0.0.1", port, timeout=20)
            try:
                auth = {"Authorization": "Bearer " + key} if key else {}
                data = obj if isinstance(obj, bytes) or obj is None else json.dumps(obj).encode()
                conn.request(method or ("POST" if obj is not None else "GET"), path, data,
                             {"Content-Type": "application/json", **auth, **(headers or {})})
                resp = conn.getresponse()
                raw = resp.read()
                assert resp.status == status, (path, status, resp.status, len(raw))
                return json.loads(raw) if raw and status < 400 else None
            finally:
                conn.close()

        def start():
            proc = subprocess.Popen([str(binary)], cwd=tmp, env=env)
            try:
                for _ in range(150):
                    if proc.poll() is not None:
                        raise RuntimeError("Server exited on startup")
                    try:
                        request(api, "/health", 200)
                        return proc
                    except OSError:
                        time.sleep(.1)
                raise RuntimeError("Server startup timed out")
            except Exception:
                stop(proc)
                raise

        def stop(proc):
            if proc.poll() is None:
                proc.terminate()
            proc.wait(timeout=25)

        proc = start()
        try:
            root = (Path(tmp) / "admin.token").read_text().strip()
            def manage(path, data=None, status=200):
                return request(admin, "/manage/" + path, status, root, data)

            def issue(name, public, daily=100):
                return manage("keys", dict(name=name, public=public, rpm=100, daily=daily))

            assert manage("state")["publicHost"] == ""
            request(admin, "/manage/state", 401)
            request(admin, "/manage/state", 401, "invalid")
            request(api, "/v1/models", 401, root)
            request(api, "/v1/gateway/status", 404, root)
            request(edge, "/manage/state", 404, root)
            request(edge, "/health", 404)
            manage("access", {"host": "api.example.org"}, 400)
            print("PASS  admin and model authentication are separate")
            phone, bot = issue("phone", False), issue("bot", True, daily=1)
            private = phone["key"]
            public = bot["key"]
            request(admin, "/manage/state", 401, private)
            request(api, "/v1/models", 401, public, headers={"x-api-key": private})
            request(api, "/v1/models", 200, headers={"x-api-key": private})
            for path in ("/v1/messages", "/v1/responses", "/v1/responses/compact", "/v1/chat/completions"):
                request(api, path, 401, "invalid", {})
            assert not observed
            config = manage("state")
            provider = dict(name="Mock", enabled=True, authStyle="auto", maxConcurrentRequests=4,
                            baseUrl=f"http://127.0.0.1:{mock.server_port}",
                            apiKey="fixture-upstream",
                            models=[dict(alias="demo", upstreamModel="mock-chat", apiFormat="openai_chat")])
            change = dict(providers=[provider], revision=config["revision"], policies={})
            manage("providers", change, 204)
            manage("providers", change, 409)
            info = manage("state")
            assert all(key not in json.dumps(info) for key in (private, public, root, "fixture-upstream"))
            provider["id"] = info["providers"][0]["id"]
            provider.pop("apiKey")
            change["revision"] = info["revision"]
            original = provider["baseUrl"]
            provider["baseUrl"] = "https://example.org"
            manage("providers", change, 400)
            provider["baseUrl"] = original
            manage("providers", change, 204)
            print("PASS  no key disclosure, stale writes and credential reuse blocked")

            def capabilities():
                return manage("state?capabilities=true")

            before = capabilities()
            assert before["capabilities"][0]["routes"][0]["sources"]["contextLength"] == "unknown"
            refresh = dict(providerId=provider["id"], revision=before["revision"])
            request(admin, "/manage/refresh-models", 401, private, refresh)
            request(api, "/manage/refresh-models", 404, private, refresh)
            assert not model_requests
            manage("refresh-models", refresh, 204)
            manage("refresh-models", refresh, 409)
            refreshed = capabilities()
            assert refreshed["capabilities"][0]["effective"]["contextLength"] == 32000
            assert refreshed["capabilities"][0]["routes"][0]["sources"]["inputModalities"] == "upstream"
            assert "fixture-upstream" not in json.dumps(refreshed)
            manage("refresh-models", dict(refresh, revision=refreshed["revision"]), 400)
            assert model_requests == ["/v1/models", "/v1/models"]
            edit = dict(canonicalModel="mock-chat", revision=refreshed["revision"],
                        metadata={"contextLength": 64000, "maxOutputTokens": 4000})
            request(admin, "/manage/capabilities", 401, private, edit)
            request(edge, "/manage/capabilities", 404, public, edit)
            manage("capabilities", dict(edit, metadata={"contextLength": 0}), 400)
            manage("capabilities", dict(edit, canonicalModel="missing"), 400)
            manage("capabilities", edit, 204)
            manage("capabilities", edit, 409)
            changed = capabilities()
            route = changed["capabilities"][0]["routes"][0]
            assert route["conflicts"] == ["contextLength"] and route["sources"]["maxOutputTokens"] == "manual"
            model_info = request(api, "/v1/models", 200, private)["data"][0]
            assert model_info["context_length"] == 32000 and model_info["max_output_tokens"] == 4000
            assert "sources" not in model_info and "upstream" not in model_info
            manage("capabilities", dict(edit, metadata={}, revision=changed["revision"]), 204)
            assert capabilities()["overrides"] == {}
            assert "max_output_tokens" not in request(api, "/v1/models", 200, private)["data"][0]
            print("PASS  capability recognition, conflicts, admin-only refresh, revision and reset")

            proxy = {"Host": "api.example.org", "X-Forwarded-Proto": "https"}
            request(edge, "/v1/models", 404, public, headers=proxy)
            manage("access", {"host": "api.example.org"}, 204)
            request(edge, "/v1/models", 404, public)
            request(edge, "/v1/models", 404, public, headers={**proxy, "Host": "other.example.org"})
            request(edge, "/v1/models", 403, private, headers=proxy)
            request(edge, "/v1/models", 401, headers=proxy)
            request(edge, "/v1/models", 200, public, headers=proxy)
            body = dict(model="demo", messages=[dict(role="user", content="hello")])
            path = "/v1/chat/completions"
            request(edge, path, 200, public, gzip.compress(json.dumps(body).encode()),
                    {**proxy, "Content-Encoding": "gzip", "Cookie": "test-marker", "Tailscale-User-Login": "test-marker"})
            assert len(observed) == 1 and not any("test-marker" in v or public in v for v in observed[0].values())
            request(edge, path, 429, public, body, proxy)
            assert len(observed) == 1
            manage("access", {"host": ""}, 204)
            request(edge, "/v1/models", 404, public, headers=proxy)
            print("PASS  independent public switch, HTTPS host, scope, quota, header filtering")
            request(api, path, 413, private, gzip.compress(b"x" * (16 * 1024 * 1024 + 1)), {"Content-Encoding":"gzip"})
            results = smoke_test.run(argparse.Namespace(base_url=f"http://127.0.0.1:{api}", api_key=private, model="demo", check_tools=True))
            assert all(r.ok for r in results), [r.name for r in results if not r.ok]
            print("PASS  10 HTTP and streaming cases through server and real Rust router")
            for _ in range(25):
                info = manage("state")
                if info["recent"] and sum(k["tokens"] for k in info["keys"]):
                    break
                time.sleep(.1)
            assert info["recent"] and sum(k["tokens"] for k in info["keys"])>0
            request(admin, "/manage/keys/"+phone["id"], 204, root, method="DELETE")
            request(api, "/v1/models", 401, private)
            request(api, "/v1/models", 200, public)
            stop(proc)
            proc = start()
            request(api, "/v1/models", 401, private)
            request(edge, "/v1/models", 404, public, headers=proxy)
            request(api, path, 429, public, body)
            info = manage("state")
            assert info["providers"] and info["recent"] and len(info["keys"]) == 1
            print("PASS  usage, revocation, route and quota persistence across restart")
            stop(proc)
            env["GATEWAY_PUBLIC_BASE"] = "https://api.example.org/llm"
            proc = start()
            assert manage("state")["publicTarget"] == "api.example.org/llm"
            manage("access", {"host": "api.example.org"}, 400)
            manage("access", {"host": "api.example.org/llm"}, 204)
            request(edge, "/v1/models", 404, public, headers=proxy)
            request(edge, "/llm/v1/models", 200, public, headers=proxy)
            request(edge, "/llm/manage/state", 404, root, headers=proxy)
            request(admin, "/manage/keys/"+bot["id"], 204, root, method="DELETE")
            assert manage("state")["publicHost"] == ""
            request(edge, "/llm/v1/models", 404, public, headers=proxy)
            print("PASS  shared-site path isolation, pinned HTTPS address and last-key shutdown")
            stop(proc)

            # Start with an initialized, empty server and a pre-existing private app key.
            directory = Path(tmp) / "migration"
            env.update(GATEWAY_DATA_DIR=str(directory), GATEWAY_PUBLIC_BASE="")
            proc = start()
            root = (directory / "admin.token").read_text().strip()
            private = issue("existing", False)["key"]
            stop(proc)

            def stored():
                with sqlite3.connect(directory / "llm-gateway.db") as db:
                    return json.loads(db.execute(
                        "SELECT value FROM settings WHERE key='unified_gateway_config_v1'"
                    ).fetchone()[0])

            def load_routes(payload, success):
                result = subprocess.run(
                    [str(binary), "--import-desktop"], cwd=tmp, env=env,
                    input=json.dumps(payload).encode(), capture_output=True, timeout=20,
                )
                assert b"fixture-secret" not in result.stdout + result.stderr
                assert (result.returncode == 0) == success, result.returncode

            before = stored()
            model = dict(alias="demo", upstreamModel="demo", apiFormat="openai_chat",
                         metadata={"maxOutputTokens": 1024}, recordBodies=True)
            remote = dict(id="a", name="Remote", baseUrl="https://one.example.org/v1",
                          apiKey="fixture-secret", customHeaders={"X-Account": "fixture-secret"},
                          customUserAgent="example", queueLimit=23, recordBodies=True,
                          cachedModels=[{"id": "demo"}], maxConcurrentRequests=0, models=[model])
            routes = dict(schemaVersion=1, providers=[
                remote, dict(remote, id="b", baseUrl="http://localhost:8080"),
                dict(remote, id="c", enabled=False, models=[]),
            ], routingPolicies={"demo": "weighted_round_robin"}, routingWeights={"demo": {"a": 3}},
                modelRegistryOverrides={"demo": {"contextLength": 4096}})
            load_routes(dict(routes, localApiKey="fixture-secret"), False)
            load_routes(dict(routes, providers=[dict(remote, baseUrl="https://fixture-secret@example.org")]), False)
            assert stored() == before
            load_routes(routes, True)
            load_routes(routes, False)
            proc = start()
            info = manage("state")
            assert "fixture-secret" not in json.dumps(info) and not info["publicHost"]
            assert info["overrideCount"] == 1
            assert [p["enabled"] for p in info["providers"]] == [True, False, False]
            models = request(api, "/v1/models", 200, private)["data"]
            assert len(models) == 1 and models[0]["context_length"] == 4096
            assert models[0]["max_output_tokens"] == 1024
            change = dict(revision=info["revision"], policies=info["policies"],
                          providers=[{k: v for k, v in p.items() if k != "hasKey"} for p in info["providers"]])
            first, local, draft = change["providers"]
            for inactive in (local, draft):
                inactive["enabled"] = True
                manage("providers", change, 400)
                inactive["enabled"] = False
            first["name"] = "Edited"
            manage("providers", change, 204)
            after = stored()
            assert after["localApiKey"] == before["localApiKey"]
            for field in ("routingWeights", "routingPolicies", "modelRegistryOverrides"):
                assert after[field] == routes[field]
            saved = after["providers"][0]
            for field in ("apiKey", "queueLimit", "customHeaders", "customUserAgent", "maxConcurrentRequests"):
                assert saved[field] == remote[field]
            assert saved["cachedModels"][0]["id"] == "demo"
            assert not saved["recordBodies"] and "recordBodies" not in saved["models"][0]
            change["revision"] = after["revision"]
            first.update(baseUrl="https://two.example.org", apiKey="new-key")
            manage("providers", change, 204)
            moved = stored()["providers"][0]
            assert not moved["customHeaders"] and not moved["customUserAgent"] and not moved["cachedModels"]
            print("PASS  offline import, existing credentials, capability limits and safe Web edits")
        finally:
            stop(proc)
            mock.shutdown()


if __name__ == "__main__":
    main()
