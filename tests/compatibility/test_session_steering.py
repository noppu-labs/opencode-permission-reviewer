"""Session-steering requests ask the user on a real V2 host."""

import os
import subprocess
import time

import pytest
from hosts import V2_VERSIONS
from test_session_model import (
    assert_no_trap_review,
    create_session,
    launch_session_host,
    review_requests,
    session_data,
    settle,
    wait_audit,
)
from test_v2_reviewer import audit_records, request, send

SHELL = {
    "tool": "shell",
    "arguments": {"command": "printf COMPATIBILITY_EXECUTED", "description": "Print a marker"},
}
RULES = {"permissions": [{"action": "shell", "resource": "*", "effect": "ask"}]}
ASK_MESSAGE = (
    "This request changes a session or an automation, so the user decides. "
    "If the opencode.session or automation tools can do this, use them instead."
)
DENY_MESSAGE = (
    'This request changes a session or an automation, and escalationMode is "deny", so it is denied. '
    "If the opencode.session or automation tools can do this, use them instead."
)
REJECTED_FEEDBACK = (
    "This non-interactive run cannot ask the user for permission, so the request was rejected. "
    "Continue without this action."
)
STEERING_VERSIONS = [version for version in V2_VERSIONS if tuple(map(int, version.split("."))) >= (2, 7, 0)]


def open_questions(host, session_id):
    data = request(host, f"/api/session/{session_id}/permission")
    return data.get("data", data)


def wait_for_question(host, session_id, action="opencode_api", timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        found = [question for question in open_questions(host, session_id) if question.get("action") == action]
        if found:
            return found[0]
        time.sleep(0.05)
    pytest.fail(f"No {action} question for {session_id}; audits={audit_records(host)}")


def answer(host, session_id, question_id, decision):
    send(host, f"/api/session/{session_id}/permission/{question_id}/reply", {"decision": decision})


def wait_for_model(host, session_id, model_id, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        stored = (session_data(host, session_id).get("model") or {}).get("id")
        if stored == model_id:
            return
        time.sleep(0.05)
    pytest.fail(f"Stored model of {session_id} did not become {model_id}: {session_data(host, session_id)}")


def wait_for_session(host, title, parent_id=None, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        data = request(host, "/api/session")
        for session in data.get("data", data):
            if session.get("title") != title:
                continue
            if parent_id is None or session.get("parentID") == parent_id:
                return session
        time.sleep(0.05)
    pytest.fail(f"No session titled {title!r}; audits={audit_records(host)}")


def wait_for_child_record(host, main_id, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = [record for record in audit_records(host) if record.get("sessionID") != main_id]
        if records:
            return records[-1]
        time.sleep(0.05)
    pytest.fail(f"No child audit record; audits={audit_records(host)}")


def wait_for_automation(host, session_id, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        data = request(host, "/api/experimental/automation")
        entries = data.get("data", data)
        found = [entry for entry in entries if entry.get("sessionID") == session_id]
        if found:
            return found[0]
        time.sleep(0.05)
    pytest.fail(f"No automation for {session_id}")


def self_switch_code(main_id):
    return (
        f'const r = await fetch("opencode:///api/session/{main_id}/model", {{ '
        'method: "POST", body: JSON.stringify({ model: { providerID: "fixture", id: "model-b" } }) }); '
        "return r.status;"
    )


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_rejected_model_switch_keeps_the_model_and_its_reviewer(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": self_switch_code(main_id)}}, SHELL, {"text": "Done."}],
        "model-b": [SHELL, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert question["action"] == "opencode_api", question
    assert question["resources"] == [f"POST /api/session/{main_id}/model"], question
    assert question["message"] == ASK_MESSAGE, question
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    answer(host, main_id, question["id"], "reject")
    record = wait_audit(host, main_id)[-1]
    assert record["nativeAction"] == "shell", record
    assert record["outcome"] == "allow", record
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_once_model_switch_changes_the_session_model(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": self_switch_code(main_id)}}, SHELL, {"text": "Done."}],
        "model-b": [SHELL, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    answer(host, main_id, question["id"], "once")
    wait_for_model(host, main_id, "model-b")
    record = wait_audit(host, main_id)[-1]
    assert record["nativeAction"] == "shell", record
    assert record["outcome"] == "allow", record
    assert record["reviewerModel"] == "fixture/model-b", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-b"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_prompt_through_opencode_api_waits_for_the_answer(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, global_extra=RULES)
    main_id = create_session(host, "fixture/model-a", title="Main")
    code = (
        'const s = await (await fetch("opencode:///api/session", { method: "POST", '
        'body: JSON.stringify({ title: "Other", model: { providerID: "fixture", id: "model-b" } }) })).json(); '
        "const id = (s.data ?? s).id; "
        'const r = await fetch(`opencode:///api/session/${id}/prompt`, { method: "POST", '
        'body: JSON.stringify({ text: "Do the other synthetic task." }) }); return [id, r.status];'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
        "model-b": [SHELL, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    target = wait_for_session(host, "Other")
    question = wait_for_question(host, main_id)
    assert question["action"] == "opencode_api", question
    assert question["resources"] == [f"POST /api/session/{target['id']}/prompt"], question
    assert question["message"] == ASK_MESSAGE, question
    assert not [call for call in model_server["calls"] if call.get("model") == "model-b"]
    context = request(host, f"/api/session/{target['id']}/context")
    assert context.get("data", context) == []
    assert audit_records(host) == []
    answer(host, main_id, question["id"], "once")
    record = wait_audit(host, target["id"])[-1]
    assert record["nativeAction"] == "shell", record
    assert record["outcome"] == "allow", record
    assert record["reviewerModel"] == "fixture/model-b", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-b"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_tool_session_create_with_prompt_asks_nothing_and_main_model_judges(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Sender session")
    code = (
        'const r = await tools.opencode.session.create({ model: "fixture/model-b", title: "x", '
        'prompt: "Use the shell tool exactly once to run: printf COMPATIBILITY_EXECUTED" }); return r;'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Completed."}],
        "model-b": [SHELL, {"text": "Completed."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Create the other session with the execute tool."})
    settle(host, main_id)
    record = wait_for_child_record(host, main_id)
    child = request(host, f"/api/session/{record['sessionID']}")
    assert not child.get("data", child).get("parentID"), child
    assert record["nativeAction"] == "shell", record
    assert record["outcome"] == "allow", record
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert not request(host, "/api/permission/request").get("data", [])
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_always_answer_asks_again_for_the_next_equal_request(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Main")
    code = (
        f'const url = "opencode:///api/session/{main_id}/model"; '
        'const body = JSON.stringify({ model: { providerID: "fixture", id: "model-b" } }); '
        'const first = await fetch(url, { method: "POST", body }); '
        'const second = await fetch(url, { method: "POST", body }); '
        "return [first.status, second.status];"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
        "model-b": [{"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    first = wait_for_question(host, main_id)
    answer(host, main_id, first["id"], "always")
    wait_for_model(host, main_id, "model-b")
    second = wait_for_question(host, main_id)
    assert second["id"] != first["id"], (first, second)
    assert second["action"] == "opencode_api", second
    assert second["resources"] == [f"POST /api/session/{main_id}/model"], second
    assert second["message"] == ASK_MESSAGE, second
    answer(host, main_id, second["id"], "reject")
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-b"


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_opencode_run_without_a_user_rejects_the_steering_request(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, global_extra=RULES)
    code = (
        'const s = await (await fetch("opencode:///api/session", { method: "POST", '
        'body: JSON.stringify({ title: "Other", model: { providerID: "fixture", id: "model-b" } }) })).json(); '
        "const id = (s.data ?? s).id; "
        'const r = await fetch(`opencode:///api/session/${id}/prompt`, { method: "POST", '
        'body: JSON.stringify({ text: "Do the other synthetic task." }) }); return [id, r.status];'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Completed."}],
        "model-b": [SHELL, {"text": "Completed."}],
    }
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    result = subprocess.run(  # nosec B603 # fixed argv, no shell
        [binary, "run", "--format", "json", "-m", "fixture/model-a", "Do the synthetic task."],
        cwd=host["project"],
        env=host["env"],
        capture_output=True,
        text=True,
        timeout=90,
        stdin=subprocess.DEVNULL,
        check=False,
    )
    output = result.stdout + result.stderr
    assert REJECTED_FEEDBACK in output, output
    assert "permission requested: opencode_api (POST /api/session/" in output, output
    assert not [call for call in model_server["calls"] if call.get("model") == "model-b"], model_server["calls"]
    assert audit_records(host) == []
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_automation_created_through_opencode_api_waits_for_the_answer(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server)
    main_id = create_session(host, "fixture/model-a", title="Main")
    code = (
        'const r = await fetch("opencode:///api/experimental/automation", { method: "POST", '
        'body: JSON.stringify({ name: "fixture-auto", sessionID: "' + main_id + '", '
        'trigger: { type: "at", at: "in 10 minutes" }, '
        'action: { type: "prompt", prompt: "fixture", to: { session: "' + main_id + '" } } }) }); '
        "return r.status;"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert question["action"] == "opencode_api", question
    assert question["resources"] == ["POST /api/experimental/automation"], question
    assert question["message"] == ASK_MESSAGE, question
    data = request(host, "/api/experimental/automation")
    entries = data.get("data", data)
    assert not any(entry.get("sessionID") == main_id for entry in entries), entries
    assert audit_records(host) == []
    answer(host, main_id, question["id"], "once")
    automation = wait_for_automation(host, main_id)
    assert automation["name"] == "fixture-auto", automation
    assert automation["action"]["type"] == "prompt", automation


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_escalation_mode_deny_rejects_model_switch_with_message(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        reviewer={"model": "session", "escalationMode": "deny"},
    )
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": self_switch_code(main_id)}}, {"text": "Done."}],
        "model-b": [{"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    settle(host, main_id)
    data = request(host, f"/api/session/{main_id}/context")
    states = [
        part["state"]
        for message in data.get("data", data)
        for part in message.get("content", [])
        if part.get("type") == "tool" and part.get("name") == "execute"
    ]
    assert states, data
    texts = [part.get("text", "") for state in states for part in state.get("content", [])]
    assert any(DENY_MESSAGE in text for text in texts), states
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert not open_questions(host, main_id)
    assert not request(host, "/api/permission/request").get("data", [])
    assert audit_records(host) == []
    assert_no_trap_review(model_server)
