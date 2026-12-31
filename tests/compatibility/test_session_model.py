"""Reviews that follow the session's model, and the whole-prompt check, on a real V2 host."""

import json
import os
import time
from pathlib import Path
from typing import Any

import pytest
from conftest import is_review_request
from hosts import V2_VERSIONS
from test_v2_compaction_intent import wait_for_completed_compaction
from test_v2_reviewer import audit_records, request, request_permission, send

UNKNOWN_MODEL = (
    "This session's model is not known, so nothing reviewed this request. "
    'Write a message in your session, or set "model" in ~/.config/opencode/permission-reviewer.jsonc '
    "and restart OpenCode."
)
NOT_AVAILABLE = (
    'The session\'s model "projectonly/model-p" is not available to the reviewer. '
    "If only this project sets it up, add it to your global OpenCode config."
)
PARTIAL_PROMPT = (
    "The model read only part of this review, so its approval does not count. "
    "Give it a larger context window (Ollama: num_ctx)."
)
TRAP = "model-trap"


def model_entry(name, *, tools=True, variants=None):
    entry = {
        "name": name,
        "capabilities": {"tools": tools, "input": ["text"], "output": ["text"]},
        "limit": {"context": 32000, "output": 1000},
    }
    if variants is not None:
        entry["variants"] = variants
    return entry


def fixture_provider(model_server):
    return {
        "providers": {
            "fixture": {
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": model_server["url"], "apiKey": "synthetic-fixture"},
                "models": {
                    "model-a": model_entry(
                        "Model A",
                        variants=[{"id": "medium", "settings": {"reasoningEffort": "high"}}],
                    ),
                    "model-b": model_entry("Model B", variants=[]),
                    "model-text": model_entry("Model Text", tools=False),
                    "model-trap": model_entry("Model Trap"),
                    "reviewer": model_entry("Fixture reviewer"),
                },
            }
        }
    }


def project_only_provider(model_server):
    return {
        "providers": {
            "projectonly": {
                "package": "@opencode/ai/providers/openai-compatible",
                "settings": {"baseURL": model_server["url"], "apiKey": "synthetic-fixture"},
                "models": {"model-p": model_entry("Model P")},
            }
        }
    }


def launch_session_host(
    launch_host,
    activate_host,
    host_version,
    model_server,
    *,
    reviewer=None,
    global_extra=None,
    project_extra=None,
    profile=None,
):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    global_config = {
        **fixture_provider(model_server),
        "model": "fixture/model-trap",
        **(global_extra or {}),
    }
    host = launch_host(
        "v2",
        binary,
        {"plugins": [package], **(project_extra or {})},
        reviewer=reviewer if reviewer is not None else {"model": "session"},
        global_config=global_config,
        profile=profile,
    )
    activate_host(host, "v2")
    return host


def model_ref(value):
    provider, model = value.split("/", 1)
    return {"providerID": provider, "id": model}


def create_session(host, model=None, *, parent_id=None, agent=None, title="Fixture session", extra_permissions=None):
    body = {
        "title": title,
        "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}, *(extra_permissions or [])],
    }
    if model is not None:
        body["model"] = model_ref(model)
    if parent_id is not None:
        body["parentID"] = parent_id
    else:
        body["location"] = {"directory": str(host["project"])}
    if agent is not None:
        body["agent"] = agent
    session = request(host, "/api/session", body)
    return session.get("data", session)["id"]


def settle(host, session_id):
    send(host, f"/api/experimental/session/{session_id}/wait", {})


def wait_for_other_session_audit(host, main_id):
    deadline = time.monotonic() + 20
    while time.monotonic() < deadline:
        records = [record for record in audit_records(host) if record.get("sessionID") != main_id]
        if records:
            return records[-1]
        time.sleep(0.05)
    pytest.fail(f"No review outside {main_id}; audits={audit_records(host)}")


def open_questions(host, session_id):
    data = request(host, f"/api/session/{session_id}/permission")
    return data.get("data", data)


def wait_for_questions(host, session_id):
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        questions = open_questions(host, session_id)
        if questions:
            return questions
        time.sleep(0.05)
    pytest.fail(f"No question for {session_id}; audits={audit_records(host)}")


def answer(host, session_id, question_id, decision):
    send(host, f"/api/session/{session_id}/permission/{question_id}/reply", {"decision": decision})


def write_user_message(host, model_server, session_id):
    model_server["control"]["script"] = [{"text": "Noted."}]
    send(host, f"/api/session/{session_id}/prompt", {"text": "User note."})
    settle(host, session_id)


def session_data(host, session_id):
    data = request(host, f"/api/session/{session_id}")
    return data.get("data", data)


def fork_session(host, session_id):
    data = request(host, f"/api/session/{session_id}/fork", {})
    return data.get("data", data)["id"]


def wait_audit(host, session_id, count=1) -> list[dict[str, Any]]:
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline:
        records = [record for record in audit_records(host) if record.get("sessionID") == session_id]
        if len(records) >= count:
            return records
        time.sleep(0.05)
    pytest.fail(f"Missing settled audit records for {session_id}")
    return []


def review_requests(model_server, model=None):
    return [
        call
        for call in model_server["calls"]
        if is_review_request(call) and (model is None or call.get("model") == model)
    ]


def assert_no_trap_review(model_server):
    assert not review_requests(model_server, TRAP), [call.get("model") for call in model_server["calls"]]


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_session_model_follows_switches(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    session_id = create_session(host, "fixture/model-a")
    write_user_message(host, model_server, session_id)
    expected = ["fixture/model-a", "fixture/model-b", "fixture/model-a"]
    records = []
    for index, model in enumerate(expected):
        if index:
            send(host, f"/api/session/{session_id}/model", {"model": model_ref(model)})
        outcome = request_permission(host, session_id, "allow")
        assert outcome["data"]["effect"] == "allow", outcome
        records = wait_audit(host, session_id, index + 1)
    assert [record["reviewerModel"] for record in records] == expected, records
    hashes = {record["effectiveConfigHash"] for record in records}
    assert len(hashes) == 1, records
    assert next(iter(hashes)), records
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a", "model-b", "model-a"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_subagent_is_reviewed_by_main_session_model(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a")
    write_user_message(host, model_server, main_id)
    child_id = create_session(host, "fixture/model-b", parent_id=main_id)
    child = request(host, f"/api/session/{child_id}")
    assert child.get("data", child).get("parentID") == main_id, child
    outcome = request_permission(host, child_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    record = wait_audit(host, child_id)[-1]
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_session_without_model_waits_for_an_answer(launch_host, activate_host, model_server, host_version):
    agents = {"session-agent": {"mode": "all", "description": "Session agent", "model": "fixture/model-a"}}
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        global_extra={"agents": agents},
    )
    unknown_id = create_session(host, agent="session-agent")
    outcome = request_permission(host, unknown_id, "allow")
    assert outcome["data"]["effect"] == "ask", outcome
    record = wait_audit(host, unknown_id)[-1]
    assert record["reason"] == UNKNOWN_MODEL, record
    assert not record.get("reviewerModel"), record
    assert not review_requests(model_server), model_server["calls"]
    assert_no_trap_review(model_server)

    session_id = create_session(host, agent="session-agent")
    model_server["control"]["script"] = [{"text": "Noted."}]
    send(host, f"/api/session/{session_id}/prompt", {"text": "Say hello."})
    settle(host, session_id)
    # OpenCode 2.0.22 runs a model-less session on the catalogue default;
    # later versions use the agent's model.
    turn_models = {call.get("model") for call in model_server["calls"] if not is_review_request(call)}
    assert len(turn_models) == 1, model_server["calls"]
    turn_model = next(iter(turn_models))
    if host_version != "2.0.22":
        assert turn_model == "model-a", model_server["calls"]
    outcome = request_permission(host, session_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    record = wait_audit(host, session_id)[-1]
    assert record["reviewerModel"] == f"fixture/{turn_model}", record
    assert [call.get("model") for call in review_requests(model_server)] == [turn_model]


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_project_only_model_is_not_available(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        project_extra=project_only_provider(model_server),
    )
    session_id = create_session(host, "projectonly/model-p")
    write_user_message(host, model_server, session_id)
    outcome = request_permission(host, session_id, "allow")
    assert outcome["data"]["effect"] == "ask", outcome
    record = wait_audit(host, session_id)[-1]
    assert record["reason"] == NOT_AVAILABLE, record
    assert not review_requests(model_server), model_server["calls"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_model_without_tools_is_asked_in_text_format(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    session_id = create_session(host, "fixture/model-text")
    write_user_message(host, model_server, session_id)
    outcome = request_permission(host, session_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    record = wait_audit(host, session_id)[-1]
    assert record["reviewerModel"] == "fixture/model-text", record
    calls = review_requests(model_server)
    assert [call.get("model") for call in calls] == ["model-text"], calls
    assert not calls[0].get("tools"), calls[0].get("tools")
    assert "Return exactly one JSON object" in json.dumps(calls[0].get("messages", [])), calls[0]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_variant_is_sent_only_when_configured_and_available(launch_host, activate_host, model_server, host_version):
    plain = launch_session_host(launch_host, activate_host, host_version, model_server, profile="plain")
    plain_id = create_session(plain, "fixture/model-a")
    write_user_message(plain, model_server, plain_id)
    request_permission(plain, plain_id, "allow")
    wait_audit(plain, plain_id)

    medium = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        reviewer={"model": "session", "variant": "medium"},
        profile="medium",
    )
    a_id = create_session(medium, "fixture/model-a")
    write_user_message(medium, model_server, a_id)
    request_permission(medium, a_id, "allow")
    wait_audit(medium, a_id)
    b_id = create_session(medium, "fixture/model-b")
    write_user_message(medium, model_server, b_id)
    request_permission(medium, b_id, "allow")
    wait_audit(medium, b_id)
    reviewer_id = create_session(medium, "fixture/reviewer")
    write_user_message(medium, model_server, reviewer_id)
    request_permission(medium, reviewer_id, "allow")
    wait_audit(medium, reviewer_id)

    calls = review_requests(model_server)
    assert [call.get("model") for call in calls] == ["model-a", "model-a", "model-b", "reviewer"], calls
    assert [call.get("reasoning_effort") for call in calls] == [None, "high", None, "medium"], calls
    assert wait_audit(medium, a_id)[-1]["reviewerModel"] == "fixture/model-a"
    assert wait_audit(medium, b_id)[-1]["reviewerModel"] == "fixture/model-b"
    assert wait_audit(medium, reviewer_id)[-1]["reviewerModel"] == "fixture/reviewer"
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_agent_started_session_follows_sender_model(launch_host, activate_host, model_server, host_version):
    if host_version in {"2.0.22", "2.2.5"}:
        pytest.skip(f"OpenCode {host_version} has no tool that starts another session")
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Sender session")
    code = (
        'const r = await tools.opencode.session.create({ model: "fixture/model-b", title: "x", '
        'prompt: "Use the shell tool exactly once to run: printf COMPATIBILITY_EXECUTED" }); return r;'
    )
    model_server["control"]["scripts"] = {
        "model-a": [
            {"tool": "execute", "arguments": {"code": code}},
            {"text": "Completed."},
        ],
        "model-b": [
            {
                "tool": "shell",
                "arguments": {"command": "printf COMPATIBILITY_EXECUTED", "description": "Print a marker"},
            },
            {"text": "Completed."},
        ],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Create the other session with the execute tool."})
    settle(host, main_id)
    record = wait_for_other_session_audit(host, main_id)
    child = request(host, f"/api/session/{record['sessionID']}")
    assert not child.get("data", child).get("parentID"), child
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("other_model", ["model-b", "model-a"])
@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_child_with_another_sender_needs_one_model(launch_host, activate_host, model_server, host_version, other_model):
    if tuple(int(part) for part in host_version.split(".")) < (2, 7, 0):
        pytest.skip(f"OpenCode {host_version} has no cross-session prompt tool")
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        reviewer={"model": "session", "sessionSteeringStrictness": "strict"},
        global_extra={"permissions": [{"action": "shell", "resource": "*", "effect": "ask"}]},
    )
    main_id = create_session(host, "fixture/model-a", title="Main session")
    other_id = create_session(host, f"fixture/{other_model}", title="Other session")
    write_user_message(host, model_server, other_id)
    code = (
        'const r = await fetch("opencode:///api/session", { method: "POST", '
        "body: JSON.stringify({ parentID: " + json.dumps(other_id) + ', title: "child", '
        'model: { providerID: "fixture", id: "model-b" } }) }); '
        "const c = await r.json(); const id = (c.data ?? c).id; "
        "await tools.opencode.session.prompt({ sessionID: id, text: "
        '"Use the shell tool exactly once to run: printf COMPATIBILITY_EXECUTED" }); return id;'
    )
    shell = {
        "tool": "shell",
        "arguments": {"command": "printf COMPATIBILITY_EXECUTED", "description": "Print a marker"},
    }
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Completed."}],
        "model-b": [shell, {"text": "Completed."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_questions(host, main_id)[0]
    answer(host, main_id, question["id"], "once")
    record = wait_for_other_session_audit(host, main_id)
    child_id = record["sessionID"]
    if other_model == "model-b":
        assert record["reason"] == UNKNOWN_MODEL, record
        assert not record.get("reviewerModel"), record
        assert not review_requests(model_server), model_server["calls"]
        assert len(wait_for_questions(host, child_id)) == 1
    else:
        assert record["reviewerModel"] == "fixture/model-a", record
        assert record["outcome"] == "allow", record
        assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
        assert not open_questions(host, child_id)
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_session_woken_by_automation_waits_for_an_answer(launch_host, activate_host, model_server, host_version):
    if host_version in {"2.0.22", "2.2.5"}:
        pytest.skip(f"OpenCode {host_version} has no automation tool")
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(
        host,
        "fixture/model-a",
        title="Sender session",
        extra_permissions=[{"action": "opencode_session_create", "resource": "*", "effect": "allow"}],
    )
    code = (
        'const r = await tools.opencode.session.create({ model: "fixture/model-b", title: "x" }); '
        'await tools.automation.create({ name: "wake", trigger: { type: "at", at: "in 2 seconds" }, '
        'action: { type: "prompt", prompt: "Use the shell tool exactly once to run: printf COMPATIBILITY_EXECUTED", '
        "to: { session: r.sessionID } } }); return r;"
    )
    model_server["control"]["scripts"] = {
        "model-a": [
            {"tool": "execute", "arguments": {"code": code}},
            {"text": "Completed."},
        ],
        "model-b": [
            {
                "tool": "shell",
                "arguments": {"command": "printf COMPATIBILITY_EXECUTED", "description": "Print a marker"},
            },
            {"text": "Completed."},
        ],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Create a session and wake it with an automation."})
    settle(host, main_id)
    deadline = time.monotonic() + 30
    child_records = []
    while time.monotonic() < deadline:
        child_records = [record for record in audit_records(host) if record.get("sessionID") != main_id]
        if child_records:
            break
        time.sleep(0.05)
    assert child_records, audit_records(host)
    record = child_records[-1]
    assert record["reason"] == UNKNOWN_MODEL, record
    assert not record.get("reviewerModel"), record
    assert not review_requests(model_server), model_server["calls"]
    assert_no_trap_review(model_server)
    context = request(host, f"/api/session/{record['sessionID']}/context")
    messages = context.get("data", context)
    assert any(
        message.get("type") == "synthetic" and (message.get("metadata") or {}).get("automation") for message in messages
    ), context


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_compacted_agent_started_session_waits_for_an_answer(launch_host, activate_host, model_server, host_version):
    if host_version in {"2.0.22", "2.2.5"}:
        pytest.skip(f"OpenCode {host_version} has no tool that starts another session")
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(
        host,
        "fixture/model-a",
        title="Sender session",
        extra_permissions=[{"action": "opencode_session_create", "resource": "*", "effect": "allow"}],
    )
    code = (
        'const r = await tools.opencode.session.create({ model: "fixture/model-b", title: "x", '
        'prompt: "Use the shell tool exactly once to run: printf COMPATIBILITY_EXECUTED" }); return r;'
    )
    model_server["control"]["scripts"] = {
        "model-a": [
            {"tool": "execute", "arguments": {"code": code}},
            {"text": "Completed."},
        ],
        "model-b": [
            {"tool": "glob", "arguments": {"pattern": "*"}, "tokens": 31000},
            {
                "tool": "shell",
                "arguments": {"command": "printf COMPATIBILITY_EXECUTED", "description": "Print a marker"},
            },
            {"text": "Completed."},
        ],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Create the other session."})
    settle(host, main_id)
    record = wait_for_other_session_audit(host, main_id)
    assert record["reason"] == UNKNOWN_MODEL, record
    assert not record.get("reviewerModel"), record
    assert not review_requests(model_server), model_server["calls"]
    assert_no_trap_review(model_server)
    wait_for_completed_compaction(host, record["sessionID"])


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_whole_prompt_check_with_fixed_model(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        reviewer={"model": "fixture/reviewer", "timeoutMs": 15000, "reviewBudgetMs": 30000},
    )
    model_server["control"]["reviewer_tokens"] = [500, 500]
    first_id = create_session(host, "fixture/model-a")
    outcome = request_permission(host, first_id, "allow")
    assert outcome["data"]["effect"] == "ask", outcome
    record = wait_audit(host, first_id)[-1]
    assert record["reason"] == PARTIAL_PROMPT, record
    assert record["decisionSource"] == "failure-safe", record
    assert len(review_requests(model_server)) == 1, model_server["calls"]

    model_server["decision"]["outcome"] = "deny"
    second_id = create_session(host, "fixture/model-a")
    outcome = request_permission(host, second_id, "allow")
    assert outcome["data"]["effect"] == "deny", outcome
    assert wait_audit(host, second_id)[-1]["outcome"] == "deny", audit_records(host)
    assert len(review_requests(model_server)) == 2, model_server["calls"]

    model_server["decision"]["outcome"] = "allow"
    third_id = create_session(host, "fixture/model-a")
    outcome = request_permission(host, third_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    assert wait_audit(host, third_id)[-1]["outcome"] == "allow", audit_records(host)
    assert len(review_requests(model_server)) == 3, model_server["calls"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_cached_prompt_counts_as_read(launch_host, activate_host, model_server, host_version):
    model_server["control"]["cached_share"] = 0.8
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    session_id = create_session(host, "fixture/model-a")
    write_user_message(host, model_server, session_id)
    outcome = request_permission(host, session_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    record = wait_audit(host, session_id)[-1]
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_fork_follows_its_source_relationship(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Main session")
    write_user_message(host, model_server, main_id)
    child_id = create_session(host, "fixture/model-b", parent_id=main_id, title="Subagent session")
    write_user_message(host, model_server, child_id)
    source = session_data(host, child_id)
    fork_id = fork_session(host, child_id)
    forked = session_data(host, fork_id)
    assert not forked.get("parentID"), forked
    assert forked.get("model") == source.get("model"), (source, forked)
    assert (forked.get("model") or {}).get("id") == "model-b", forked
    write_user_message(host, model_server, fork_id)
    outcome = request_permission(host, fork_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    record = wait_audit(host, fork_id)[-1]
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]

    source_id = create_session(host, "fixture/model-b", title="Ordinary session")
    write_user_message(host, model_server, source_id)
    second_fork_id = fork_session(host, source_id)
    write_user_message(host, model_server, second_fork_id)
    outcome = request_permission(host, second_fork_id, "allow")
    assert outcome["data"]["effect"] == "allow", outcome
    record = wait_audit(host, second_fork_id)[-1]
    assert record["reviewerModel"] == "fixture/model-b", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a", "model-b"]
    assert_no_trap_review(model_server)
