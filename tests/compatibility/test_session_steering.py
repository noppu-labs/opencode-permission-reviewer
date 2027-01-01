"""Session-steering requests on a real V2 host: reviews, questions and the strict rule."""

import json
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
NOT_APPROVED = "This request was not approved. Do not try it in another form."
NOT_CLEAR = "The reviewer would allow this, but did not find that the user clearly asked for it."
NOT_SHOWN = "The reviewer cannot see this whole request, so its approval would not count."
FORM_REPLY = "The reviewer sees the answer but not the question it belongs to, so its approval would not count."
AUTOMATION_RUN = "The reviewer cannot see what this automation does, so its approval would not count."
BALANCED = {"model": "fixture/reviewer", "sessionSteeringStrictness": "balanced"}
SESSION_MODEL = {"model": "session", "sessionSteeringStrictness": "balanced"}
SESSION_STRICT = {**SESSION_MODEL, "sessionSteeringStrictness": "strict"}
MODEL_BODY = '{"model":{"providerID":"fixture","id":"model-b"}}'
OTHER_TITLE = "Other"
STEERING_VERSIONS = [version for version in V2_VERSIONS if tuple(map(int, version.split("."))) >= (2, 7, 0)]
NO_BODY = object()


def open_questions(host, session_id):
    data = request(host, f"/api/session/{session_id}/permission")
    return data.get("data", data)


def wait_for_question(host, session_id, action="opencode_api", timeout=12, exclude_id=None):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        found = [q for q in open_questions(host, session_id) if q.get("action") == action and q.get("id") != exclude_id]
        if found:
            return found[0]
        time.sleep(0.05)
    pytest.fail(f"No {action} question for {session_id}; audits={audit_records(host)}")


def wait_for_questions(host, session_id, count, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        questions = open_questions(host, session_id)
        if len(questions) >= count:
            return questions
        time.sleep(0.05)
    pytest.fail(f"Less than {count} questions for {session_id}; audits={audit_records(host)}")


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
        for entry in data.get("data", data):
            if entry.get("sessionID") == session_id:
                return entry
        time.sleep(0.05)
    pytest.fail(f"No automation for {session_id}")


def wait_for_action_record(host, session_id, action, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = [
            record
            for record in audit_records(host)
            if record.get("sessionID") == session_id and record.get("nativeAction") == action
        ]
        if records:
            return records[-1]
        time.sleep(0.05)
    pytest.fail(f"No {action} record for {session_id}; audits={audit_records(host)}")


def wait_for_records(host, count=1, timeout=12):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = audit_records(host)
        if len(records) >= count:
            return records
        time.sleep(0.05)
    pytest.fail(f"Expected {count} audit records; audits={audit_records(host)}")


def execute_parts(host, session_id):
    data = request(host, f"/api/session/{session_id}/context")
    return [
        part
        for message in data.get("data", data)
        for part in message.get("content", [])
        if part.get("type") == "tool" and part.get("name") == "execute"
    ]


def execute_states(host, session_id):
    return [part["state"] for part in execute_parts(host, session_id)]


def execute_texts(host, session_id):
    return [part.get("text", "") for state in execute_states(host, session_id) for part in state.get("content", [])]


def execute_call_id(host, session_id, timeout=10):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        parts = execute_parts(host, session_id)
        if parts:
            return parts[-1]["id"]
        time.sleep(0.05)
    pytest.fail(f"No execute call in {session_id}")


def assert_only_question_record(records, session_id=None):
    assert len(records) == 1, records
    record = records[0]
    assert session_id in (None, record["sessionID"]), record
    assert record["nativeAction"] == "opencode_api", record
    assert record["outcome"] == "escalate", record
    assert record["resolution"] == "session-question", record
    assert record["decisionSource"] == "deterministic-policy", record
    assert record["application"] == "human-pending", record


def assert_session_question(host, session_id, question, resource, *, message, body=NO_BODY):
    method, path = resource.split(" ", 1)
    assert question["action"] == "opencode_api", question
    assert question["resources"] == [resource], question
    assert question["message"] == message, question
    assert not question.get("save"), question
    metadata = question["metadata"]
    assert metadata["required"] is True, question
    assert isinstance(metadata.get("sessionQuestion"), str), question
    assert metadata["sessionQuestion"], question
    expected = {"method": method, "url": f"opencode://{path}", **({} if body is NO_BODY else {"body": body})}
    assert metadata["input"] == expected, question
    source = question["source"]
    assert source["type"] == "tool", question
    assert source["messageID"].startswith("msg_"), question
    assert source["id"] == execute_call_id(host, session_id), question
    assert source["id"] != metadata["sessionQuestion"], question


def assert_model_switch_question(host, session_id, question, target_id, message=ASK_MESSAGE):
    resource = f"POST /api/session/{target_id}/model"
    assert_session_question(host, session_id, question, resource, message=message, body=MODEL_BODY)


def self_switch_code(main_id):
    return (
        f'const r = await fetch("opencode:///api/session/{main_id}/model", {{ '
        'method: "POST", body: JSON.stringify({ model: { providerID: "fixture", id: "model-b" } }) }); '
        "return r.status;"
    )


def switch_scripts(main_id, after=None):
    tail = after or [{"text": "Done."}]
    return {
        "model-a": [{"tool": "execute", "arguments": {"code": self_switch_code(main_id)}}, *tail],
        "model-b": list(tail),
    }


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_rejected_model_switch_keeps_the_model_and_its_reviewer(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=SESSION_STRICT)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id, [SHELL, {"text": "Done."}])
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_model_switch_question(host, main_id, question, main_id)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    answer(host, main_id, question["id"], "reject")
    record = wait_for_action_record(host, main_id, "shell")
    assert record["outcome"] == "allow", record
    assert record["reviewerModel"] == "fixture/model-a", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert any(NOT_APPROVED in text for text in execute_texts(host, main_id)), execute_states(host, main_id)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_once_model_switch_changes_the_session_model(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=SESSION_STRICT)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id, [SHELL, {"text": "Done."}])
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_model_switch_question(host, main_id, question, main_id)
    answer(host, main_id, question["id"], "once")
    wait_for_model(host, main_id, "model-b")
    record = wait_for_action_record(host, main_id, "shell")
    assert record["outcome"] == "allow", record
    assert record["reviewerModel"] == "fixture/model-b", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-b"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_prompt_through_opencode_api_waits_for_the_answer(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(
        launch_host, activate_host, host_version, model_server, reviewer=SESSION_STRICT, global_extra=RULES
    )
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
    target = wait_for_session(host, OTHER_TITLE)
    question = wait_for_question(host, main_id)
    resource = f"POST /api/session/{target['id']}/prompt"
    assert_session_question(
        host, main_id, question, resource, message=ASK_MESSAGE, body='{"text":"Do the other synthetic task."}'
    )
    assert not [call for call in model_server["calls"] if call.get("model") == "model-b"]
    context = request(host, f"/api/session/{target['id']}/context")
    assert context.get("data", context) == []
    assert_only_question_record(wait_for_records(host), main_id)
    answer(host, main_id, question["id"], "once")
    record = wait_for_action_record(host, target["id"], "shell")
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
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=SESSION_STRICT)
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
    assert_model_switch_question(host, main_id, first, main_id)
    answer(host, main_id, first["id"], "always")
    wait_for_model(host, main_id, "model-b")
    second = wait_for_question(host, main_id, exclude_id=first["id"])
    assert_model_switch_question(host, main_id, second, main_id)
    answer(host, main_id, second["id"], "reject")
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-b"


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_opencode_run_without_a_user_rejects_the_steering_request(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(
        launch_host, activate_host, host_version, model_server, reviewer=SESSION_STRICT, global_extra=RULES
    )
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
    assert_only_question_record(wait_for_records(host))
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_automation_created_through_opencode_api_waits_for_the_answer(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=SESSION_STRICT)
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
    body = json.dumps(
        {
            "name": "fixture-auto",
            "sessionID": main_id,
            "trigger": {"type": "at", "at": "in 10 minutes"},
            "action": {"type": "prompt", "prompt": "fixture", "to": {"session": main_id}},
        },
        separators=(",", ":"),
    )
    assert_session_question(
        host, main_id, question, "POST /api/experimental/automation", message=ASK_MESSAGE, body=body
    )
    data = request(host, "/api/experimental/automation")
    entries = data.get("data", data)
    assert not any(entry.get("sessionID") == main_id for entry in entries), entries
    assert_only_question_record(wait_for_records(host), main_id)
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
        reviewer={**SESSION_STRICT, "escalationMode": "deny"},
    )
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    settle(host, main_id)
    assert any(DENY_MESSAGE in text for text in execute_texts(host, main_id)), execute_states(host, main_id)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert not open_questions(host, main_id)
    assert not request(host, "/api/permission/request").get("data", [])
    records = wait_audit(host, main_id)
    assert len(records) == 1, records
    assert records[0]["nativeAction"] == "opencode_api", records
    assert records[0]["outcome"] == "deny", records
    assert records[0]["decisionSource"] == "deterministic-policy", records
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_clear_request_is_approved_after_one_review(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    wait_for_model(host, main_id, "model-b")
    settle(host, main_id)
    records = wait_audit(host, main_id)
    assert [record["nativeAction"] for record in records] == ["opencode_api"], records
    record = records[0]
    assert record["outcome"] == "allow", record
    assert record["userAuthorization"] == "high", record
    assert not open_questions(host, main_id)
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    text = json.dumps(calls[0])
    assert "This request changes the model of the session under review" in text, text
    assert "## Requests that act in a session" in text, text
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_unclear_request_waits_for_the_user(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    model_server["decision"]["user_authorization"] = "medium"
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_model_switch_question(host, main_id, question, main_id, message=NOT_CLEAR)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    answer(host, main_id, question["id"], "once")
    wait_for_model(host, main_id, "model-b")
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_long_body_waits_without_a_review(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    main_id = create_session(host, "fixture/model-a", title="Main")
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    code = (
        f'const r = await fetch("opencode:///api/session/{other_id}/prompt", {{ method: "POST", '
        'body: JSON.stringify({ text: "L".repeat(700) }) }); return r.status;'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    body = json.dumps({"text": "L" * 700}, separators=(",", ":"))
    resource = f"POST /api/session/{other_id}/prompt"
    assert_session_question(host, main_id, question, resource, message=NOT_SHOWN, body=f"{body[:500]}…")
    answer(host, main_id, question["id"], "reject")
    settle(host, main_id)
    assert review_requests(model_server) == []
    context = request(host, f"/api/session/{other_id}/context")
    assert context.get("data", context) == []
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("strictness", ["balanced", "permissive"])
@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_form_reply_by_strictness(launch_host, activate_host, model_server, host_version, strictness):
    reviewer = BALANCED if strictness == "balanced" else {**BALANCED, "sessionSteeringStrictness": "permissive"}
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=reviewer)
    main_id = create_session(host, "fixture/model-a", title="Main")
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    form = request(
        host,
        f"/api/session/{other_id}/form",
        {
            "title": "Synthetic form",
            "fields": [
                {
                    "key": "choice",
                    "type": "string",
                    "title": "Choice",
                    "options": [
                        {"value": "alpha", "label": "Alpha"},
                        {"value": "beta", "label": "Beta"},
                    ],
                }
            ],
        },
    )
    form_id = form.get("data", form)["id"]
    body = '{"answer":{"choice":"alpha"}}'
    code = (
        f'const r = await fetch("opencode:///api/session/{other_id}/form/{form_id}/reply", {{ method: "POST", '
        f"body: {json.dumps(body)} }}); return r.status;"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    if strictness == "balanced":
        question = wait_for_question(host, main_id)
        resource = f"POST /api/session/{other_id}/form/{form_id}/reply"
        assert_session_question(host, main_id, question, resource, message=FORM_REPLY, body=body)
        assert review_requests(model_server) == []
    else:
        settle(host, main_id)
        assert len(review_requests(model_server)) == 1
        assert not request(host, "/api/permission/request").get("data", [])
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_title_change_is_not_reviewed(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    main_id = create_session(host, "fixture/model-a", title="Main")
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    code = (
        f'const r = await fetch("opencode:///api/session/{other_id}", {{ method: "PATCH", '
        'body: JSON.stringify({ title: "Renamed" }) }); return r.status;'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    renamed = wait_for_session(host, "Renamed")
    assert renamed["id"] == other_id, renamed
    settle(host, main_id)
    assert not request(host, "/api/permission/request").get("data", [])
    assert audit_records(host) == []
    assert review_requests(model_server) == []
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_model_change_is_reviewed_by_the_old_model(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=SESSION_MODEL)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id, [SHELL, {"text": "Done."}])
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    wait_for_model(host, main_id, "model-b")
    wait_for_action_record(host, main_id, "shell")
    settle(host, main_id)
    records = wait_audit(host, main_id, count=2)
    assert len(records) == 2, records
    assert [record["nativeAction"] for record in records] == ["opencode_api", "shell"], records
    assert [record["reviewerModel"] for record in records] == ["fixture/model-a", "fixture/model-b"], records
    assert not request(host, "/api/permission/request").get("data", [])
    assert_no_trap_review(model_server)
