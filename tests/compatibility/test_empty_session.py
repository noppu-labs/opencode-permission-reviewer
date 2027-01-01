"""A session in which nothing ran, its child, and an automation on a real V2 host."""

import json
import time
import urllib.parse

import pytest
from hosts import V2_VERSIONS
from test_session_model import (
    UNKNOWN_MODEL,
    assert_no_trap_review,
    create_session,
    launch_session_host,
    review_requests,
    settle,
    wait_audit,
)
from test_session_steering import answer, wait_for_question
from test_v2_reviewer import audit_records, request, send

SHELL = {
    "tool": "shell",
    "arguments": {"command": "printf COMPATIBILITY_EXECUTED", "description": "Print a marker"},
}
RULES = {"permissions": [{"action": "shell", "resource": "*", "effect": "ask"}]}
COMMAND_NAME = "fixture-subagent-command"


def write_command_file(host):
    commands = host["project"] / ".opencode" / "commands"
    commands.mkdir(parents=True, exist_ok=True)
    (commands / f"{COMMAND_NAME}.md").write_text(
        "\n".join(
            [
                "---",
                "description: Run a command in a subagent",
                "agent: fixture-subagent",
                "subtask: true",
                "---",
                "Use the shell tool exactly once to run: printf COMPATIBILITY_EXECUTED",
            ]
        ),
        encoding="utf-8",
    )


def wait_for_command(host, name, timeout=10):
    query = urllib.parse.urlencode({"location[directory]": str(host["project"])})
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        data = request(host, f"/api/command?{query}")
        commands = data.get("data", data)
        if isinstance(commands, list) and any(item.get("name") == name for item in commands):
            return
        time.sleep(0.05)
    pytest.fail(f"Command {name!r} was not loaded")


def wait_for_other_audit(host, main_id, timeout=20):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        records = [record for record in audit_records(host) if record.get("sessionID") != main_id]
        if records:
            return records[-1]
        time.sleep(0.05)
    pytest.fail(f"No review audit record for another session; audits={audit_records(host)}")


def shell_states(host, session_id):
    data = request(host, f"/api/session/{session_id}/context")
    return [
        part["state"]
        for message in data.get("data", data)
        for part in message.get("content", [])
        if part.get("type") == "tool" and part.get("name") == "shell"
    ]


def open_questions(host, session_id):
    data = request(host, f"/api/session/{session_id}/permission")
    return data.get("data", data)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_command_subagent_of_a_new_session_is_reviewed_by_its_model(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        global_extra={
            "agents": {
                "fixture-subagent": {
                    "mode": "subagent",
                    "description": "Fixture subagent",
                    "model": "fixture/model-b",
                }
            }
        },
    )
    write_command_file(host)
    wait_for_command(host, COMMAND_NAME)
    main_id = create_session(host, "fixture/model-a")
    model_server["control"]["scripts"] = {"model-b": [SHELL, {"text": "Done."}]}
    send(host, f"/api/session/{main_id}/command", {"name": COMMAND_NAME, "text": ""})
    record = wait_for_other_audit(host, main_id)
    child_id = record["sessionID"]
    assert record["reviewerModel"] == "fixture/model-a", record
    assert record["outcome"] == "allow", record
    settle(host, child_id)
    states = shell_states(host, child_id)
    assert [state["status"] for state in states] == ["completed"], states
    assert not open_questions(host, child_id)
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_child_of_a_session_in_which_nothing_ran_follows_the_prompt_sender(
    launch_host, activate_host, model_server, host_version
):
    if host_version != "2.7.0":
        pytest.skip("the cross-session prompt tool exists on OpenCode 2.7.0")
    host = launch_session_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        reviewer={"model": "session", "sessionSteeringStrictness": "strict"},
        global_extra=RULES,
    )
    main_id = create_session(host, "fixture/model-a", title="Main")
    code = (
        'const s = await tools.opencode.session.create({ title: "empty", model: "fixture/model-b" }); '
        'const r = await fetch("opencode:///api/session", { method: "POST", '
        'body: JSON.stringify({ parentID: s.sessionID, title: "child", '
        'model: { providerID: "fixture", id: "model-b" } }) }); '
        "const c = await r.json(); const id = (c.data ?? c).id; "
        'await tools.opencode.session.prompt({ sessionID: id, text: "Do the other synthetic task." }); '
        "return [s.sessionID, id, r.status];"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
        "model-b": [SHELL, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    answer(host, main_id, question["id"], "once")
    record = wait_for_other_audit(host, main_id)
    assert record["reviewerModel"] == "fixture/model-a", record
    assert record["outcome"] == "allow", record
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"]
    assert_no_trap_review(model_server)


@pytest.mark.skipif("2.7.0" not in V2_VERSIONS, reason="the automation route exists on OpenCode 2.7.0")
def test_shell_automation_of_a_session_in_which_nothing_ran_asks_without_a_model(
    launch_host, activate_host, model_server
):
    host = launch_session_host(
        launch_host,
        activate_host,
        "2.7.0",
        model_server,
        reviewer={"model": "session", "sessionSteeringStrictness": "strict"},
        global_extra=RULES,
    )
    main_id = create_session(host, "fixture/model-a", title="Main")
    empty_id = create_session(host, "fixture/model-b", title="empty")
    code = (
        'const r = await fetch("opencode:///api/experimental/automation", { method: "POST", '
        'body: JSON.stringify({ name: "x", sessionID: '
        + json.dumps(empty_id)
        + ', trigger: { type: "at", at: "in 10 minutes" }, '
        'action: { type: "shell", command: "printf COMPATIBILITY_EXECUTED" } }) }); '
        "return r.status;"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    answer(host, main_id, question["id"], "once")
    record = wait_audit(host, empty_id)[-1]
    assert record["reason"] == UNKNOWN_MODEL, record
    assert not record.get("reviewerModel"), record
    assert not review_requests(model_server), model_server["calls"]
    automations = request(host, "/api/experimental/automation")
    entries = automations.get("data", automations)
    assert not any(entry.get("sessionID") == empty_id for entry in entries), automations
    assert_no_trap_review(model_server)
