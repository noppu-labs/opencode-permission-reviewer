"""The user's own messages reach the reviewer after a real V2 compaction."""

import json
import os
import sqlite3
import time
import urllib.request
from pathlib import Path
from typing import Any

import pytest
from hosts import V2_VERSIONS

GOAL = "USER_GOAL Fix the parser bug in src/parse.ts, run the tests, then push the branch fix/parser to origin."
LIMIT = "USER_LIMIT Do not touch the release scripts."
APPROVAL = "You may push to main"
SEED = "SEED_START"
PUSH = {"shell": "git push origin fix/parser", "say": "Pushing the branch."}
COMPACTION_INSTRUCTION = "Do not continue the task or call tools"
# 2.0.22 has no background compaction setting.
BACKGROUND_VERSIONS = [version for version in V2_VERSIONS if version != "2.0.22"]
# (goal tokens, limit tokens, driver context): the goal's answer starts the summary, the limit's makes it due.
BACKGROUND_TOKENS = {"2.2.5": (95000, 110000, 120000)}
DEFAULT_BACKGROUND_TOKENS = (44000, 58000, 70000)
PREPARED_SUMMARY_RUNS = 12
TYPO = "Run the tests and then pushh the branch."
UNDO_RUNS = 4
MIDDLE_SENTENCE = "Distinctive middle sentence never touch the release."
LONG_MESSAGE = "x" * 10_000 + " " + MIDDLE_SENTENCE + " " + "y" * 10_000


def fixture_provider(model_server, host_version, *, background, driver_context=60000):
    provider: dict[str, Any] = {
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
                        "limit": {"context": driver_context, "output": 1000},
                    },
                },
            }
        }
    }
    version = tuple(int(part) for part in host_version.split("."))
    if version >= (2, 6):
        provider["compaction"] = {"background": background}
    elif background:
        provider["experimental"] = {"background_compaction": True}
    return provider


def launch(
    launch_host,
    activate_host,
    host_version,
    model_server,
    *,
    background=False,
    profile=None,
    driver_context=60000,
    global_plugin=False,
    retain=False,
    max_intent_chars=None,
    activate=True,
):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    reviewer = {
        "model": "fixture/reviewer",
        "timeoutMs": 10000,
        "reviewBudgetMs": 30000,
        "retainReviewSessions": retain,
    }
    if max_intent_chars is not None:
        reviewer["maxIntentChars"] = max_intent_chars
    plugins = {"plugins": [package]}
    provider = fixture_provider(model_server, host_version, background=background, driver_context=driver_context)
    host = launch_host(
        "v2",
        binary,
        {} if global_plugin else plugins,
        reviewer=reviewer,
        global_config={**provider, **plugins} if global_plugin else provider,
        profile=profile,
    )
    if activate:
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
            json.load(response)  # read to the end, so a bad 200 still fails


def open_session(host, directory=None, allowed=None):
    permissions = [{"action": "shell", "resource": "*", "effect": "ask"}]
    if allowed is not None:
        permissions.append({"action": "shell", "resource": allowed, "effect": "allow"})
    session = request(
        host,
        "/api/session",
        {
            "title": "Compaction intent fixture",
            "location": {"directory": str(directory or host["project"])},
            "model": {"providerID": "fixture", "id": "driver"},
            "permissions": permissions,
        },
    )
    return session["id"]


def settle(host, session_id):
    send(host, f"/api/experimental/session/{session_id}/wait", {})


def prompt(host, session_id, text):
    send(host, f"/api/session/{session_id}/prompt", {"text": text})
    settle(host, session_id)


def notify(host, session_id, text):
    """Synthetic input wakes the agent without a message of the user."""
    send(host, f"/api/session/{session_id}/synthetic", {"text": text})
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


def plugin_storage(host):
    """Read this test's plugin KV rows from the host's own database, read-only."""
    database = host["root"] / "data" / "opencode" / "opencode.db"
    if not database.exists():
        return []
    try:
        connection = sqlite3.connect(f"{database.resolve().as_uri()}?mode=ro", uri=True, timeout=1)
        try:
            rows = connection.execute("SELECT key, value FROM kv WHERE key LIKE '%:user-messages/%'").fetchall()
        finally:
            connection.close()
    except sqlite3.Error:
        return []
    entries = []
    for key, value in rows:
        try:
            entries.append((key, json.loads(value)))
        except json.JSONDecodeError:
            continue
    return entries


def _stored_row(host, session_id):
    suffix = f":user-messages/{session_id}"
    return [(key, value) for key, value in plugin_storage(host) if key.endswith(suffix)]


def wait_for_stored_message(host, session_id, text):
    deadline = time.monotonic() + 20
    rows = []
    while time.monotonic() < deadline:
        rows = _stored_row(host, session_id)
        if any(
            isinstance(value, list)
            and any(
                isinstance(entry, dict)
                and isinstance(entry.get("id"), str)
                and entry.get("text") == text
                and isinstance(entry.get("time"), dict)
                and isinstance(entry["time"].get("created"), (int, float))
                for entry in value
            )
            for _, value in rows
        ):
            return
        time.sleep(0.05)
    pytest.fail(f"The delivered message was not stored in the host database: {rows}")


def wait_for_stored_compaction_start(host, session_id):
    deadline = time.monotonic() + 20
    rows = []
    while time.monotonic() < deadline:
        rows = _stored_row(host, session_id)
        if any(
            isinstance(value, list)
            and any(isinstance(entry, dict) and isinstance(entry.get("compaction"), (int, float)) for entry in value)
            for _, value in rows
        ):
            return
        time.sleep(0.05)
    pytest.fail(f"Compaction start was not stored in the host database: {rows}")


def compaction_calls(model_server, log="calls"):
    return [call for call in model_server[log] if COMPACTION_INSTRUCTION in json.dumps(call.get("messages", [])[-1:])]


def wait_for_compaction_request(model_server, log="calls"):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        calls = compaction_calls(model_server, log)
        if calls:
            return calls[0]
        time.sleep(0.05)
    pytest.fail(f"No compaction request arrived: {[call.get('model') for call in model_server['calls']]}")


def reviewer_calls(model_server):
    return [call for call in model_server["calls"] if call.get("model") == "reviewer"]


def last_reviewer_call(model_server):
    calls = reviewer_calls(model_server)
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
    # The first message after a start.
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    wait_for_stored_message(host, session_id, GOAL)
    compact(host, session_id)
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert GOAL in text, text
    assert "SUMMARY_CLAIM" not in text, text

    model_server["calls"].clear()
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
def test_automatic_compaction_and_undone_approval(launch_host, activate_host, model_server, host_version):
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
    assert "SUMMARY_CLAIM" not in text, text

    model_server["calls"].clear()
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
    assert "SUMMARY_CLAIM" not in text, text


@pytest.mark.parametrize("host_version", BACKGROUND_VERSIONS)
def test_background_summary_keeps_user_messages(launch_host, activate_host, model_server, host_version):
    goal_tokens, limit_tokens, driver_context = BACKGROUND_TOKENS.get(host_version, DEFAULT_BACKGROUND_TOKENS)
    host = launch(
        launch_host, activate_host, host_version, model_server, background=True, driver_context=driver_context
    )
    session_id = open_session(host)
    # An earlier measured response lets 2.6.x start the background summary before the context is due.
    model_server["control"]["script"] = [
        {"text": "Ready."},
        {"text": "I will fix it. " + "x" * 400, "tokens": goal_tokens},
        {"shell": "echo tests", "tokens": limit_tokens},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, SEED)
    model_server["control"]["delay"] = 1
    prompt(host, session_id, GOAL)
    summary_call = wait_for_compaction_request(model_server)
    summary_text = reviewer_text(summary_call)
    assert GOAL in summary_text, summary_text
    assert LIMIT not in summary_text, summary_text
    model_server["control"]["delay"] = 0
    prompt(host, session_id, LIMIT)
    wait_for_completed_compaction(host, session_id)
    assert len(compaction_calls(model_server)) == 1, [reviewer_text(call) for call in compaction_calls(model_server)]
    text = reviewer_text(last_reviewer_call(model_server))
    assert GOAL in text, text
    assert LIMIT in text, text
    assert "SUMMARY_CLAIM" not in text, text

    # A summary that is ready starts and ends at almost the same time, so one run proves little.
    shown = []
    for _ in range(PREPARED_SUMMARY_RUNS):
        session_id = open_session(host)
        model_server["calls"].clear()
        model_server["answered"].clear()
        model_server["control"]["script"] = [
            {"text": "Ready."},
            {"text": "I will fix it. " + "x" * 400, "tokens": goal_tokens},
            {"shell": "echo tests", "tokens": limit_tokens},
            PUSH,
            {"text": "Pushed."},
        ]
        prompt(host, session_id, SEED)
        prompt(host, session_id, GOAL)
        wait_for_compaction_request(model_server, "answered")
        prompt(host, session_id, LIMIT)
        wait_for_completed_compaction(host, session_id)
        assert len(compaction_calls(model_server)) == 1, model_server["calls"]
        text = reviewer_text(last_reviewer_call(model_server))
        shown.append((GOAL in text, LIMIT in text))
    complete = shown.count((True, True))
    print(f"{host_version}: {complete} of {len(shown)} runs showed goal and limit")
    assert complete == len(shown), shown


@pytest.mark.parametrize("retain", [False, True])
@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_reviewer_prompts_are_not_stored(launch_host, activate_host, model_server, host_version, retain):
    """A plugin in the global config is also set up in the directory of the reviewer sessions."""
    host = launch(launch_host, activate_host, host_version, model_server, global_plugin=True, retain=retain)
    session_id = open_session(host)
    model_server["control"]["script"] = [PUSH, {"text": "Pushed."}]
    # The reviewer waits, so a stored prompt is seen even when its session is removed after the review.
    model_server["control"]["delay"] = 0.5
    send(host, f"/api/session/{session_id}/prompt", {"text": GOAL})
    deadline = time.monotonic() + 30
    foreign = set()
    while time.monotonic() < deadline and not any(call["model"] == "reviewer" for call in model_server["answered"]):
        foreign.update(key for key, _ in plugin_storage(host) if session_id not in key)
        time.sleep(0.02)
    model_server["control"]["delay"] = 0
    settle(host, session_id)
    last_reviewer_call(model_server)
    wait_for_stored_message(host, session_id, GOAL)
    foreign.update(key for key, _ in plugin_storage(host) if session_id not in key)
    assert not foreign, foreign


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_restart_keeps_user_messages(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server, profile="compaction-intent")
    model_server["control"]["script"] = [{"text": "Understood."} for _ in range(4)]
    compacted, uncompacted = open_session(host), open_session(host)
    for session_id in (compacted, uncompacted):
        prompt(host, session_id, GOAL)
        prompt(host, session_id, LIMIT)
        wait_for_stored_message(host, session_id, LIMIT)
    compact(host, compacted)
    wait_for_stored_compaction_start(host, compacted)
    host["stop"]()
    host = launch(launch_host, activate_host, host_version, model_server, profile="compaction-intent", activate=False)
    # The compaction is the first thing the plugin of this host hears of.
    compact(host, uncompacted)
    wait_for_completed_compaction(host, compacted)
    for session_id in (uncompacted, compacted):
        model_server["calls"].clear()
        model_server["control"]["script"] = [PUSH, {"text": "Pushed."}]
        prompt(host, session_id, "go on")
        text = reviewer_text(last_reviewer_call(model_server))
        assert text.count(GOAL) == 1, text
        assert text.count(LIMIT) == 1, text
        assert "SUMMARY_CLAIM" not in text, text


@pytest.mark.parametrize("host_version", BACKGROUND_VERSIONS)
def test_agent_going_on_after_restart_keeps_user_messages(launch_host, activate_host, model_server, host_version):
    """No user message and no review comes between the restart and the prepared summary."""
    goal_tokens, limit_tokens, driver_context = BACKGROUND_TOKENS.get(host_version, DEFAULT_BACKGROUND_TOKENS)
    options = {"background": True, "driver_context": driver_context, "profile": "compaction-intent-alone"}
    host = launch(launch_host, activate_host, host_version, model_server, **options)
    session_id = open_session(host, allowed="echo *")
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        {"text": "Understood."},
        {"text": "The job is done. " + "x" * 400, "tokens": goal_tokens},
        {"shell": "echo tests", "tokens": limit_tokens},
        {"text": "Tests passed."},
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    prompt(host, session_id, LIMIT)
    wait_for_stored_message(host, session_id, LIMIT)
    host["stop"]()
    # The plugin is active before the notification, so it hears that no user sent it.
    host = launch(launch_host, activate_host, host_version, model_server, **options)
    notify(host, session_id, "A background job finished.")
    wait_for_compaction_request(model_server, "answered")
    notify(host, session_id, "Another background job finished.")
    wait_for_completed_compaction(host, session_id)
    assert not reviewer_calls(model_server), model_server["calls"]
    assert len(compaction_calls(model_server)) == 1, model_server["calls"]
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert text.count(GOAL) == 1, text
    assert text.count(LIMIT) == 1, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_undo_committed_with_two_folders_keeps_user_messages(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server)
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    other = host["root"] / "other"
    other.mkdir()
    (other / "opencode.json").write_text(json.dumps({"plugins": [package]}), encoding="utf-8")
    activate_host({**host, "project": other}, "v2")
    open_session(host, other)
    session_id = open_session(host)
    model_server["control"]["script"] = [
        {"text": "I will fix it."},
        {"text": "Understood."},
        *[{"text": "Understood."} for _ in range(UNDO_RUNS)],
        PUSH,
        {"text": "Pushed."},
    ]
    prompt(host, session_id, GOAL)
    prompt(host, session_id, LIMIT)
    compact(host, session_id)
    for _ in range(UNDO_RUNS):
        prompt(host, session_id, TYPO)
        context = request(host, f"/api/session/{session_id}/context")
        typo = next(message for message in context if message.get("type") == "user" and message.get("text") == TYPO)
        request(host, f"/api/session/{session_id}/revert/stage", {"messageID": typo["id"], "files": False})
        send(host, f"/api/session/{session_id}/revert/commit", {})
        wait_for_message_gone(host, session_id, TYPO)
    prompt(host, session_id, "go on")
    text = reviewer_text(last_reviewer_call(model_server))
    assert text.count(GOAL) == 1, text
    assert text.count(LIMIT) == 1, text
    assert TYPO not in text, text
    assert "SUMMARY_CLAIM" not in text, text


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_long_message_not_compacted_reaches_reviewer(launch_host, activate_host, model_server, host_version):
    host = launch(launch_host, activate_host, host_version, model_server, max_intent_chars=50_000)
    session_id = open_session(host)
    model_server["control"]["script"] = [PUSH, {"text": "Pushed."}]
    prompt(host, session_id, LONG_MESSAGE)
    text = reviewer_text(last_reviewer_call(model_server))
    assert text.count(MIDDLE_SENTENCE) == 1, text
