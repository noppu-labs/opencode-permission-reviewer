"""OpenCode product V2 process harness, not the historical V1 SDK /v2 path."""

import json
import os
import shutil
import subprocess
import urllib.parse
from pathlib import Path

import pytest
from hosts import V2_VERSIONS
from test_v2_reviewer import request, reviewer_provider


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_v2_isolated_server(launch_host, activate_host, probe_package, host_version):
    binary = os.environ.get(f"OPENCODE_V2_{host_version.replace('.', '_')}")
    if not binary:
        pytest.fail(f"Set the pinned OpenCode {host_version} binary")
    host = launch_host("v2", binary, {"plugins": [probe_package]})
    activate_host(host, "v2")
    assert (host["project"] / "host-probe.txt").read_text() == f"setup:v2:{host_version}\n"
    capabilities = json.loads((host["project"] / "host-capabilities.json").read_text())
    # Hosts from 2.0.22 expose session.remove to plugins; the reviewer deletes
    # sessions through its own client, so either shape is supported.
    assert capabilities == {
        "sessionRemove": tuple(map(int, host_version.split("."))) >= (2, 0, 22),
        "sessionGenerate": True,
        "generateText": True,
        "generateKeys": ["text"],
    }


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_native_context_fork_and_form_contracts(launch_host, model_server, host_version):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    provider = {
        "providers": {
            "fixture": {
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": model_server["url"], "apiKey": "synthetic-fixture"},
                "models": {
                    "reviewer": {
                        "name": "Reviewer",
                        "capabilities": {"tools": True, "input": ["text"], "output": ["text"]},
                        "limit": {"context": 32000, "output": 1000},
                    }
                },
            }
        }
    }
    host = launch_host("v2", binary, {}, global_config=provider)
    script = Path(__file__).with_name("capture-contracts.ts")
    bun = shutil.which("bun")
    assert bun is not None, "bun is not on PATH"
    captured = subprocess.run(  # nosec B603 # fixed argv, no shell
        [bun, str(script), host["url"], str(host["project"]), host_version],
        env=host["env"],
        capture_output=True,
        text=True,
        timeout=30,
    )
    assert captured.returncode == 0, captured.stderr
    contract = json.loads(captured.stdout)
    assert contract["fork"]["sourceMatches"] is True
    assert contract["formReplied"]["answer"] == {"scope": "read"}
    assert any(message.get("matchesAdmission") for message in contract["context"])
    expected = Path(__file__).parent / "fixtures" / "v2-native.json"
    assert contract == json.loads(expected.read_text())
    (host["root"] / "native-contracts.json").write_text(json.dumps(contract, indent=2))


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_reviewer_rpc_answers_without_an_escalation_reviewer(launch_host, activate_host, model_server, host_version):
    """The host answers 500 when a reply holds a value that is not JSON."""
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    host = launch_host(
        "v2",
        os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"],
        {"plugins": [package]},
        reviewer={"model": "fixture/reviewer"},
        global_config=reviewer_provider(model_server),
    )
    activate_host(host, "v2")
    query = urllib.parse.urlencode({"location[directory]": str(host["project"])})
    replies = {
        method: request(host, f"/api/rpc/opencode-permission-reviewer/{method}?{query}", {"input": {}})
        for method in ("identity", "snapshot", "status")
    }
    assert "fixture/reviewer" in json.dumps(replies["status"]), replies
