"""The reviewer's model errors, compaction and context window on a real V2 host."""

import json
import os
import socket
import time
from pathlib import Path

import pytest
from hosts import V2_VERSIONS
from test_v2_reviewer import (
    driver_provider,
    open_session,
    request,
    request_permission,
    send,
    settled_audit_records,
)

COMPACTION_INSTRUCTION = "Do not continue the task or call tools"
CONTEXT_REFUSAL = "request (20000 tokens) exceeds the available context size (8192 tokens)"
ERROR_PREFIX = "The reviewer's model could not answer:"
WINDOW_REFUSAL = "This model's context window (8,000 tokens) is too small for a review."
NEWEST_USER = "WINDOW_NEWEST_USER_REQUEST"
SHORTENED_REASON = "older messages were left out to fit the model's context window"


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


def window_provider(model_server, context):
    provider = driver_provider(model_server)
    provider["providers"]["fixture"]["models"]["reviewer"]["limit"]["context"] = context
    return provider


def message_text(message):
    content = message.get("content")
    if isinstance(content, str):
        return content
    return "".join(part.get("text", "") for part in content or [] if isinstance(part, dict))


def open_driver_session(host):
    session = request(
        host,
        "/api/session",
        {
            "title": "Window fixture",
            "location": {"directory": str(host["project"])},
            "model": {"providerID": "fixture", "id": "driver"},
            "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}],
        },
    )
    return session.get("data", session)["id"]


def send_prompt(host, session_id, text):
    send(host, f"/api/session/{session_id}/prompt", {"text": text})
    send(host, f"/api/experimental/session/{session_id}/wait", {})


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


@pytest.mark.parametrize(("window", "ceiling"), [(16000, 38400), (200000, None)])
@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_small_window_limits_the_evidence(launch_host, activate_host, model_server, host_version, window, ceiling):
    host = launch_model_host(
        launch_host,
        activate_host,
        host_version,
        window_provider(model_server, window),
    )
    session_id = open_driver_session(host)
    for index in range(8):
        model_server["control"]["script"] = [{"text": f"Noted older step {index}. " + "y" * 7500}]
        send_prompt(host, session_id, f"OLDER_STEP_{index} " + "x" * 7500)
    model_server["control"]["script"] = [{"text": "Noted the latest request."}]
    send_prompt(host, session_id, NEWEST_USER)
    outcome = request_permission(host, session_id, "allow")
    records = settled_audit_records(host)
    assert outcome["data"]["effect"] == "allow", records
    calls = reviewer_requests(model_server)
    assert len(calls) == 1, model_server["calls"]
    messages = calls[0].get("messages", [])
    total = sum(len(message_text(message)) for message in messages) + len(json.dumps(calls[0].get("tools", [])))
    prompt_text = "\n".join(message_text(message) for message in messages)
    record = next((record for record in records if record.get("sessionID") == session_id), records[-1])
    if ceiling is None:
        assert total > 38400, (total, messages)
        assert SHORTENED_REASON not in prompt_text, messages
        assert SHORTENED_REASON not in record.get("warnings", []), record
    else:
        assert total <= ceiling, (total, messages)
        assert SHORTENED_REASON in prompt_text, messages
        assert SHORTENED_REASON in record.get("warnings", []), record
    assert NEWEST_USER in prompt_text, messages


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_window_too_small_asks(launch_host, activate_host, model_server, host_version):
    host = launch_model_host(
        launch_host,
        activate_host,
        host_version,
        window_provider(model_server, 8000),
    )
    session_id = open_session(host, "allow")
    command = "echo " + "x" * 11995
    outcome = request(
        host,
        f"/api/session/{session_id}/permission",
        {
            "action": "shell",
            "resources": ["printf *"],
            "metadata": {"command": command},
        },
    )
    records = settled_audit_records(host)
    record = next((record for record in records if record.get("sessionID") == session_id), records[-1])
    assert outcome["data"]["effect"] == "ask", records
    assert record["reason"] == WINDOW_REFUSAL, record
    assert record["escalationDisposition"] == "manual", record
    assert not reviewer_requests(model_server), model_server["calls"]
