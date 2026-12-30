"""The reviewer's model errors and compaction on a real V2 host."""

import json
import os
import socket
import time
from pathlib import Path

import pytest
from hosts import V2_VERSIONS
from test_v2_reviewer import driver_provider, open_session, request_permission, settled_audit_records

COMPACTION_INSTRUCTION = "Do not continue the task or call tools"
CONTEXT_REFUSAL = "request (20000 tokens) exceeds the available context size (8192 tokens)"
ERROR_PREFIX = "The reviewer's model could not answer:"


def package_path():
    return os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))


def launch_model_host(launch_host, activate_host, host_version, provider, *, host_url=False):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    host = launch_host(
        "v2",
        binary,
        {"plugins": [package_path()]},
        reviewer={"model": "fixture/reviewer", "timeoutMs": 15000, "reviewBudgetMs": 30000},
        global_config=provider,
        host_url=host_url,
    )
    activate_host(host, "v2")
    return host


def reviewer_requests(model_server):
    return [call for call in model_server["calls"] if call.get("model") == "reviewer"]


def compaction_requests(model_server):
    return [
        call for call in model_server["calls"] if COMPACTION_INSTRUCTION in json.dumps(call.get("messages", [])[-1:])
    ]


def stopped_provider(model_server):
    """The reviewer provider points to a closed port on 127.0.0.1."""
    provider = driver_provider(model_server)
    with socket.socket() as probe:
        probe.bind(("127.0.0.1", 0))
        port = probe.getsockname()[1]
    provider["providers"]["fixture"]["settings"]["baseURL"] = f"http://127.0.0.1:{port}/v1"
    return provider


@pytest.mark.parametrize("host_version", V2_VERSIONS)
@pytest.mark.parametrize("host_url", [False, True])
def test_stopped_model_server_asks(launch_host, activate_host, model_server, host_version, host_url):
    provider = stopped_provider(model_server)
    host = launch_model_host(launch_host, activate_host, host_version, provider, host_url=host_url)
    session_id = open_session(host, "allow")
    started = time.monotonic()
    outcome = request_permission(host, session_id, "allow")
    elapsed = time.monotonic() - started
    records = settled_audit_records(host)
    record = next((record for record in records if record.get("sessionID") == session_id), records[-1])
    assert outcome["data"]["effect"] == "ask", records
    assert elapsed < 10, elapsed
    assert ERROR_PREFIX in record["reason"], record
    assert record["escalationDisposition"] == "manual", record


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_context_refusal_is_named(launch_host, activate_host, model_server, host_version):
    model_server["control"]["refuse"] = [(400, CONTEXT_REFUSAL)]
    host = launch_model_host(launch_host, activate_host, host_version, driver_provider(model_server))
    outcome = request_permission(host, open_session(host, "allow"), "allow")
    records = settled_audit_records(host)
    assert outcome["data"]["effect"] == "ask", records
    assert CONTEXT_REFUSAL in records[-1]["reason"], records[-1]
    assert records[-1]["escalationDisposition"] == "manual", records[-1]
    assert len(reviewer_requests(model_server)) == 1, model_server["calls"]
    assert not compaction_requests(model_server), model_server["calls"]


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_short_overload_is_retried(launch_host, activate_host, model_server, host_version):
    model_server["control"]["refuse"] = [(503, "upstream overloaded")]
    host = launch_model_host(launch_host, activate_host, host_version, driver_provider(model_server))
    outcome = request_permission(host, open_session(host, "allow"), "allow")
    records = settled_audit_records(host)
    assert outcome["data"]["effect"] == "allow", records
    assert len(reviewer_requests(model_server)) == 2, model_server["calls"]


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_review_session_is_not_compacted(launch_host, activate_host, model_server, host_version):
    model_server["control"]["invalid_first"] = True
    model_server["control"]["reviewer_tokens"] = [31000]
    host = launch_model_host(launch_host, activate_host, host_version, driver_provider(model_server))
    outcome = request_permission(host, open_session(host, "allow"), "allow")
    records = settled_audit_records(host)
    assert not compaction_requests(model_server), model_server["calls"]
    assert outcome["data"]["effect"] == "allow", records
