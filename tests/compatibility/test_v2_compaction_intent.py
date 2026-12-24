"""The user's own messages reach the reviewer after a real V2 compaction."""

import json
import os
import time
import urllib.request
from pathlib import Path

import pytest
from hosts import V2_VERSIONS

GOAL = "USER_GOAL Fix the parser bug in src/parse.ts, run the tests, then push the branch fix/parser to origin."
LIMIT = "USER_LIMIT Do not touch the release scripts."
APPROVAL = "You may push to main"
PUSH = {"shell": "git push origin fix/parser", "say": "Pushing the branch."}


def fixture_provider(model_server, *, background):
    return {
        "providers": {
            "fixture": {
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": model_server["url"], "apiKey": "synthetic-fixture"},
                "models": {
                    "reviewer": {
                        "name": "Fixture reviewer",
                        "capabilities": {"tools": True, "input": ["text"], "output": ["text"]},
                        "limit": {"context": 64000, "output": 1000},
                    },
                    "driver": {
                        "name": "Fixture driver",
                        "capabilities": {"tools": True, "input": ["text"], "output": ["text"]},
                        "limit": {"context": 60000, "output": 1000},
                    },
                },
            }
        },
        "compaction": {"background": background},
    }


def launch(launch_host, activate_host, host_version, model_server, *, background=False, profile=None):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    reviewer = {"model": "fixture/reviewer", "timeoutMs": 10000, "reviewBudgetMs": 30000}
    host = launch_host(
        "v2",
        binary,
        {"plugins": [package]},
        reviewer=reviewer,
        global_config=fixture_provider(model_server, background=background),
        profile=profile,
    )
    activate_host(host, "v2")
    return host


def _open(host, path, body):
    req = urllib.request.Request(
        host["url"] + path,
        data=None if body is None else json.dumps(body).encode(),
        headers={**host["headers"], "Content-Type": "application/json"},
    )
    return urllib.request.urlopen(req, timeout=45)  # nosec B310 # local 127.0.0.1 host under test


def request(host, path, body=None):
    with _open(host, path, body) as response:
        assert response.status != 204, f"{path} answered 204"
        result = json.load(response)
        return result.get("data", result) if isinstance(result, dict) else result


def send(host, path, body=None) -> None:
    with _open(host, path, body) as response:
        if response.status != 204:
            json.load(response)  # read to the end: wait routes block on the body, and a bad 200 still fails


def open_session(host):
    session = request(
        host,
        "/api/session",
        {
            "title": "Compaction intent fixture",
            "location": {"directory": str(host["project"])},
            "model": {"providerID": "fixture", "id": "driver"},
            "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}],
        },
    )
    return session["id"]


def settle(host, session_id):
    send(host, f"/api/experimental/session/{session_id}/wait", {})


def prompt(host, session_id, text):
    send(host, f"/api/session/{session_id}/prompt", {"text": text})
    settle(host, session_id)


def wait_for_completed_compaction(host, session_id):
    deadline = time.monotonic() + 30
    context = []
    while time.monotonic() < deadline:
        context = request(host, f"/api/session/{session_id}/context")
        assert not any(
            message.get("type") == "compaction" and message.get("status") == "failed" for message in context
        ), context
        if any(message.get("type") == "compaction" and message.get("status") == "completed" for message in context):
            return
        time.sleep(0.05)
    pytest.fail(f"Session context has no completed compaction: {context}")


def compact(host, session_id):
    send(host, f"/api/session/{session_id}/compact", {})
    settle(host, session_id)
    wait_for_completed_compaction(host, session_id)


def wait_for_message_gone(host, session_id, text):
    deadline = time.monotonic() + 10
    context = []
    while time.monotonic() < deadline:
        context = request(host, f"/api/session/{session_id}/context")
        if not any(message.get("type") == "user" and message.get("text") == text for message in context):
            return
        time.sleep(0.05)
    pytest.fail(f"Session context still holds the undone message: {context}")


def last_reviewer_call(model_server):
    calls = [call for call in model_server["calls"] if call.get("model") == "reviewer"]
    assert calls, [call.get("model") for call in model_server["calls"]]
    return calls[-1]


def reviewer_text(call):
    lines = []
    for message in call.get("messages", []):
        content = message.get("content")
        if isinstance(content, str):
            lines.append(content)
        else:
            lines.extend(part.get("text", "") for part in content or [] if isinstance(part, dict))
    return "\n".join(lines)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_manual_compaction_keeps_user_messages(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server)
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        {"text": "Understood."},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    prompt(host, session_id, LIMIT)
    compact(host, session_id)
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert text.count(GOAL) == 1, text
    assert text.count(LIMIT) == 1, text
    assert "SUMMARY_CLAIM" not in text, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_automatic_compaction_keeps_the_goal(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server)
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"shell": "echo tests", "tokens": 58000},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    wait_for_completed_compaction(host, session_id)
    text = reviewer_text(last_reviewer_call(model_server))
    assert GOAL in text, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_message_sent_during_background_compaction_is_kept(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server, background=True)
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it. " + "x" * 400, "tokens": 44000},
        {"shell": "echo tests", "tokens": 58000},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    prompt(host, session_id, LIMIT)
    wait_for_completed_compaction(host, session_id)
    text = reviewer_text(last_reviewer_call(model_server))
    assert GOAL in text, text
    assert LIMIT in text, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_restart_keeps_user_messages(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server, profile="compaction-intent")
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        {"text": "Understood."},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    prompt(host, session_id, LIMIT)
    compact(host, session_id)
    host["stop"]()
    host = launch(launch_host, activate_host, host_version, model_server, profile="compaction-intent")
    wait_for_completed_compaction(host, session_id)
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert text.count(GOAL) == 1, text
    assert text.count(LIMIT) == 1, text
    assert "SUMMARY_CLAIM" not in text, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_undone_approval_is_gone(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server)
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        {"text": "Understood."},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    prompt(host, session_id, APPROVAL)
    context = request(host, f"/api/session/{session_id}/context")
    approval = next(message for message in context if message.get("type") == "user" and message.get("text") == APPROVAL)
    request(host, f"/api/session/{session_id}/revert/stage", {"messageID": approval["id"], "files": False})
    send(host, f"/api/session/{session_id}/revert/commit", {})
    wait_for_message_gone(host, session_id, APPROVAL)
    compact(host, session_id)
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert GOAL in text, text
    assert APPROVAL not in text, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_message_right_after_start_is_kept(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server)
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    compact(host, session_id)
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert GOAL in text, text
