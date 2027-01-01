"""The plugin's own session-change question on a real V2 host: required mark, autoaccept and run --auto."""

import json
import os
import subprocess
import time
from pathlib import Path

import pytest
from screen import screen_lines
from test_first_review import REVIEWER_FILE, default_audit_records, wait_for_default_audit
from test_session_model import (
    assert_no_trap_review,
    create_session,
    fixture_provider,
    launch_session_host,
    project_only_provider,
    review_requests,
    session_data,
    settle,
    wait_audit,
)
from test_session_steering import (
    ASK_MESSAGE,
    AUTOMATION_RUN,
    BALANCED,
    MODEL_BODY,
    NOT_APPROVED,
    NOT_CLEAR,
    OTHER_TITLE,
    REJECTED_FEEDBACK,
    STEERING_VERSIONS,
    answer,
    assert_model_switch_question,
    assert_session_question,
    execute_states,
    execute_texts,
    open_questions,
    switch_scripts,
    wait_for_automation,
    wait_for_model,
    wait_for_question,
    wait_for_questions,
    wait_for_session,
)
from test_tui import attach_arguments, terminal, wait_until_rendered
from test_v2_reviewer import request, send

STRICT = {"model": "fixture/reviewer", "sessionSteeringStrictness": "strict"}
NOTHING_SET = {"model": "fixture/reviewer"}
PERMISSIVE = {**BALANCED, "sessionSteeringStrictness": "permissive"}
MODEL_SWITCH_BODY = json.dumps(MODEL_BODY)


def automation_body(session_id):
    return {
        "sessionID": session_id,
        "name": "Synthetic",
        "trigger": {"type": "at", "at": "in 2 hours"},
        "action": {"type": "prompt", "prompt": "Synthetic reminder."},
    }


def above_prompt(lines):
    row = next((i for i, line in enumerate(lines) if "Permission required" in line), None)
    if row is None:
        return None, ""
    # Only rows that start at the left edge: a toast at the right shows the reason too.
    rows = [line for line in lines[max(row - 6, 0) : row] if line[:8].strip("┃│ ")]
    text = "".join(rows).replace("┃", "").replace("│", "")
    return row, "".join(text.split())


def shows_session_question(lines):
    row, above = above_prompt(lines)
    return row is not None and "OpenCode API POST" in " ".join(lines[row:]) and "".join(ASK_MESSAGE.split()) in above


def wait_for_lines(output, predicate, timeout=10):
    deadline = time.monotonic() + timeout
    lines = []
    while time.monotonic() < deadline:
        lines = screen_lines(bytes(output))
        if predicate(lines):
            return lines
        time.sleep(0.1)
    pytest.fail("\n".join(lines))


def prepare_terminal(host, session_id, host_version, *, auto=True):
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    (host["root"] / "config" / "opencode" / "cli.json").write_text(json.dumps({"plugins": [package]}))
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    arguments = attach_arguments(binary, host, "v2", session_id)
    flags = ["--auto"] if auto else []
    return [arguments[0], *flags, *arguments[1:]]


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_run_auto_leaves_the_other_session_alone(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=STRICT)
    other_id, output = run_a_session_change(host, model_server, host_version, auto=True)
    assert NOT_APPROVED in output, output
    assert "Completed." in output, output
    assert (session_data(host, other_id).get("model") or {}).get("id") == "model-a"
    assert review_requests(model_server) == []
    assert_no_trap_review(model_server)


def run_a_session_change(host, model_server, host_version, *, auto, model="fixture/model-a"):
    """An `opencode run` whose execute tool switches another session's model.

    Returns the other session's ID and the run's output.
    """
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    code = (
        f'let message; try {{ await fetch("opencode:///api/session/{other_id}/model", {{ method: "POST", '
        f"body: {MODEL_SWITCH_BODY} }}); message = 'ok'; }} "
        "catch (error) { message = error instanceof Error ? error.message : String(error); } return message;"
    )
    driver = model.split("/", 1)[1]
    model_server["control"]["scripts"] = {
        driver: [{"tool": "execute", "arguments": {"code": code}}, {"text": "Completed."}],
        "model-b": [{"text": "Completed."}],
    }
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    flags = ["--auto"] if auto else []
    result = subprocess.run(  # nosec B603 # fixed argv, no shell
        [binary, "run", *flags, "--format", "json", "-m", model, "Do the synthetic task."],
        cwd=host["project"],
        env=host["env"],
        capture_output=True,
        text=True,
        timeout=90,
        stdin=subprocess.DEVNULL,
        check=False,
    )
    return other_id, result.stdout + result.stderr


@pytest.mark.parametrize("auto", [False, True], ids=["run", "run --auto"])
@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_run_with_nothing_set_approves_a_clear_session_change(
    launch_host, activate_host, model_server, host_version, auto
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=NOTHING_SET)
    other_id, output = run_a_session_change(host, model_server, host_version, auto=auto)
    assert "Completed." in output, output
    wait_for_model(host, other_id, "model-b")
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("auto", [False, True], ids=["run", "run --auto"])
@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_run_with_nothing_set_refuses_an_unclear_session_change(
    launch_host, activate_host, model_server, host_version, auto
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=NOTHING_SET)
    model_server["decision"]["user_authorization"] = "medium"
    other_id, output = run_a_session_change(host, model_server, host_version, auto=auto)
    assert (NOT_APPROVED if auto else REJECTED_FEEDBACK) in output, output
    assert "Completed." in output, output
    assert (session_data(host, other_id).get("model") or {}).get("id") == "model-a"
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_nothing_set_approves_a_clear_model_switch_after_one_review(
    launch_host, activate_host, model_server, host_version
):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=NOTHING_SET)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    wait_for_model(host, main_id, "model-b")
    settle(host, main_id)
    records = wait_audit(host, main_id)
    assert [record["nativeAction"] for record in records] == ["opencode_api"], records
    assert records[0]["outcome"] == "allow", records
    assert not open_questions(host, main_id)
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_nothing_set_asks_about_an_unclear_model_switch(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=NOTHING_SET)
    model_server["decision"]["user_authorization"] = "medium"
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_model_switch_question(host, main_id, question, main_id, message=NOT_CLEAR)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    answer(host, main_id, question["id"], "once")
    wait_for_model(host, main_id, "model-b")
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_nothing_set_with_escalation_mode_deny_refuses_an_unclear_model_switch(
    launch_host, activate_host, model_server, host_version
):
    reviewer = {**NOTHING_SET, "escalationMode": "deny"}
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=reviewer)
    model_server["decision"]["user_authorization"] = "medium"
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    settle(host, main_id)
    assert any(NOT_CLEAR in text for text in execute_texts(host, main_id)), execute_states(host, main_id)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert not open_questions(host, main_id)
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("strictness", ["strict", "permissive"])
@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_autoaccept_leaves_the_question_open(launch_host, activate_host, model_server, host_version, strictness):
    reviewer = STRICT if strictness == "strict" else PERMISSIVE
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=reviewer)
    if strictness == "permissive":
        model_server["decision"]["outcome"] = "escalate"
    session_id = create_session(host, "fixture/model-a", title="Reviewer UI fixture")
    model_server["control"]["scripts"] = switch_scripts(session_id)
    arguments = prepare_terminal(host, session_id, host_version)
    with terminal(arguments, host["env"]) as (output, proc):
        wait_until_rendered(output, proc)
        send(host, f"/api/session/{session_id}/prompt", {"text": "Do the synthetic task."})
        if strictness == "permissive":
            wait_for_model(host, session_id, "model-b")
            return
        question = wait_for_question(host, session_id)
        assert_model_switch_question(host, session_id, question, session_id)
        wait_for_lines(output, shows_session_question)
        time.sleep(3)
        remaining = open_questions(host, session_id)
        assert [item["id"] for item in remaining] == [question["id"]], remaining
        assert (session_data(host, session_id).get("model") or {}).get("id") == "model-a"
        assert shows_session_question(screen_lines(bytes(output)))
        answer(host, session_id, question["id"], "once")
        wait_for_model(host, session_id, "model-b")


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_enforced_deny_rule_comes_first(launch_host, activate_host, model_server, host_version):
    reviewer = {
        **STRICT,
        "enforcementMode": "enforce",
        "policyRules": [
            {
                "id": "never",
                "source": "global",
                "effect": "deny",
                "reason": "rule says deny",
                "when": {"always": True},
            }
        ],
    }
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=reviewer)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    settle(host, main_id)
    records = wait_audit(host, main_id)
    assert len(records) == 1, records
    assert records[0]["nativeAction"] == "opencode_api", records
    assert records[0]["outcome"] == "deny", records
    assert "rule says deny" in records[0]["reason"], records
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert not open_questions(host, main_id)
    assert review_requests(model_server) == []
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_two_requests_one_after_the_other(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=STRICT)
    main_id = create_session(host, "fixture/model-a", title="Main")
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    code = (
        f'let first; try {{ await fetch("opencode:///api/session/{main_id}/model", {{ method: "POST", '
        f"body: {MODEL_SWITCH_BODY} }}); first = 'ok'; }} "
        "catch (error) { first = error instanceof Error ? error.message : String(error); } "
        f'const second = await fetch("opencode:///api/session/{other_id}/model", {{ method: "POST", '
        f"body: {MODEL_SWITCH_BODY} }}); return [first, second.status];"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
        "model-b": [{"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    first = wait_for_question(host, main_id)
    assert_model_switch_question(host, main_id, first, main_id)
    answer(host, main_id, first["id"], "reject")
    second = wait_for_question(host, main_id, exclude_id=first["id"])
    assert_model_switch_question(host, main_id, second, other_id)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    assert (session_data(host, other_id).get("model") or {}).get("id") == "model-a"
    answer(host, main_id, second["id"], "once")
    wait_for_model(host, other_id, "model-b")
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    settle(host, main_id)
    states = execute_states(host, main_id)
    assert states, states
    assert states[-1]["status"] == "completed", states
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_a_no_closes_both_open_questions(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=STRICT)
    main_id = create_session(host, "fixture/model-a", title="Main")
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    switches = (
        f'fetch("opencode:///api/session/{main_id}/model", {{ method: "POST", '
        f"body: {MODEL_SWITCH_BODY} }}), "
        f'fetch("opencode:///api/session/{other_id}/model", {{ method: "POST", '
        f"body: {MODEL_SWITCH_BODY} }})"
    )
    code = (
        f"const results = await Promise.allSettled([{switches}]); "
        'return results.map((r) => r.status === "rejected" ? '
        '(r.reason instanceof Error ? r.reason.message : String(r.reason)) : "fulfilled");'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
        "model-b": [{"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    questions = wait_for_questions(host, main_id, 2)
    resources = sorted(question["resources"][0] for question in questions)
    assert resources == sorted([f"POST /api/session/{main_id}/model", f"POST /api/session/{other_id}/model"]), questions
    for question in questions:
        target = main_id if main_id in question["resources"][0] else other_id
        assert_model_switch_question(host, main_id, question, target)
    answer(host, main_id, questions[0]["id"], "reject")
    settle(host, main_id)
    assert open_questions(host, main_id) == []
    for session_id in (main_id, other_id):
        assert (session_data(host, session_id).get("model") or {}).get("id") == "model-a"
    states = execute_states(host, main_id)
    assert states, states
    assert states[-1]["status"] == "completed", states
    text = "\n".join(part.get("text", "") for part in states[-1].get("content", []))
    assert text.count(NOT_APPROVED) == 2, states
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_automation_waits_for_the_user(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    model_server["decision"]["user_authorization"] = "medium"
    main_id = create_session(host, "fixture/model-a", title="Main")
    body = json.dumps(automation_body(main_id), separators=(",", ":"))
    code = (
        'const r = await fetch("opencode:///api/experimental/automation", { method: "POST", '
        f"body: {json.dumps(body)} }}); return r.status;"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_session_question(host, main_id, question, "POST /api/experimental/automation", message=NOT_CLEAR, body=body)
    calls = review_requests(model_server)
    assert len(calls) == 1, calls
    assert "This request creates an automation through" in json.dumps(calls[0]), calls[0]
    data = request(host, "/api/experimental/automation")
    entries = data.get("data", data)
    assert not any(entry.get("sessionID") == main_id for entry in entries), entries
    answer(host, main_id, question["id"], "once")
    automation = wait_for_automation(host, main_id)
    assert automation["name"] == "Synthetic", automation
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_resume_waits_and_pause_does_not(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    main_id = create_session(host, "fixture/model-a", title="Main")
    created = request(host, "/api/experimental/automation", automation_body(main_id))
    automation_id = created.get("data", created)["id"]
    code = (
        f'const pause = await fetch("opencode:///api/experimental/automation/{automation_id}/pause", '
        '{ method: "POST" }); '
        f'const resume = await fetch("opencode:///api/experimental/automation/{automation_id}/resume", '
        '{ method: "POST" }); return [pause.status, resume.status];'
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    resource = f"POST /api/experimental/automation/{automation_id}/resume"
    assert_session_question(host, main_id, question, resource, message=AUTOMATION_RUN)
    data = request(host, "/api/experimental/automation")
    entries = data.get("data", data)
    found = [entry for entry in entries if entry.get("id") == automation_id]
    assert len(found) == 1, found
    assert found[0]["status"] == "paused", found
    assert len(open_questions(host, main_id)) == 1
    assert review_requests(model_server) == []
    assert_no_trap_review(model_server)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_session_under_another_session_waits(launch_host, activate_host, model_server, host_version):
    host = launch_session_host(launch_host, activate_host, host_version, model_server, reviewer=BALANCED)
    model_server["decision"]["user_authorization"] = "medium"
    main_id = create_session(host, "fixture/model-a", title="Main")
    other_id = create_session(host, "fixture/model-a", title=OTHER_TITLE)
    own_body = json.dumps({"parentID": main_id, "title": "Own child"}, separators=(",", ":"))
    other_body = json.dumps({"parentID": other_id, "title": "Other child"}, separators=(",", ":"))
    code = (
        f'await fetch("opencode:///api/session", {{ method: "POST", body: {json.dumps(own_body)} }}); '
        f'const r = await fetch("opencode:///api/session", {{ method: "POST", body: {json.dumps(other_body)} }}); '
        "return r.status;"
    )
    model_server["control"]["scripts"] = {
        "model-a": [{"tool": "execute", "arguments": {"code": code}}, {"text": "Done."}],
    }
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_session_question(host, main_id, question, "POST /api/session", message=NOT_CLEAR, body=other_body)
    own_child = wait_for_session(host, "Own child", parent_id=main_id)
    assert own_child["id"] != other_id, own_child
    answer(host, main_id, question["id"], "reject")
    settle(host, main_id)
    data = request(host, "/api/session")
    sessions = data.get("data", data)
    assert not [session for session in sessions if session.get("parentID") == other_id], sessions
    assert any(session.get("id") == own_child["id"] for session in sessions), sessions
    assert not open_questions(host, main_id)
    assert_no_trap_review(model_server)


DEFAULT_GLOBAL_MODEL = "fixture/model-trap"


def launch_without_reviewer_file(launch_host, activate_host, host_version, model_server, *, project_extra=None):
    """A host whose home holds no reviewer file, so the built-in defaults apply."""
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    host = launch_host(
        "v2",
        binary,
        {"plugins": [package], **(project_extra or {})},
        global_config={**fixture_provider(model_server), "model": DEFAULT_GLOBAL_MODEL},
    )
    activate_host(host, "v2")
    return host


def assert_no_reviewer_file(host):
    assert not (Path(host["env"]["HOME"]) / REVIEWER_FILE).exists()


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_without_a_config_file_a_clear_model_switch_runs_after_one_review(
    launch_host, activate_host, model_server, host_version
):
    host = launch_without_reviewer_file(launch_host, activate_host, host_version, model_server)
    assert_no_reviewer_file(host)
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    wait_for_model(host, main_id, "model-b")
    settle(host, main_id)
    record = wait_for_default_audit(host)
    assert record["outcome"] == "allow", default_audit_records(host)
    assert record["reviewerModel"] == "fixture/model-a", default_audit_records(host)
    assert len(default_audit_records(host)) == 1, default_audit_records(host)
    assert not open_questions(host, main_id)
    calls = review_requests(model_server)
    assert [call.get("model") for call in calls] == ["model-a"], calls
    assert_no_trap_review(model_server)
    assert_no_reviewer_file(host)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_without_a_config_file_an_unclear_model_switch_waits_for_the_user(
    launch_host, activate_host, model_server, host_version
):
    host = launch_without_reviewer_file(launch_host, activate_host, host_version, model_server)
    model_server["decision"]["user_authorization"] = "medium"
    main_id = create_session(host, "fixture/model-a", title="Main")
    model_server["control"]["scripts"] = switch_scripts(main_id)
    send(host, f"/api/session/{main_id}/prompt", {"text": "Do the synthetic task."})
    question = wait_for_question(host, main_id)
    assert_model_switch_question(host, main_id, question, main_id, message=NOT_CLEAR)
    assert (session_data(host, main_id).get("model") or {}).get("id") == "model-a"
    calls = review_requests(model_server)
    assert [call.get("model") for call in calls] == ["model-a"], calls
    answer(host, main_id, question["id"], "once")
    wait_for_model(host, main_id, "model-b")
    assert_no_trap_review(model_server)
    assert_no_reviewer_file(host)


@pytest.mark.parametrize("host_version", STEERING_VERSIONS)
def test_run_auto_without_a_config_file_refuses_a_change_no_model_can_review(
    launch_host, activate_host, model_server, host_version
):
    host = launch_without_reviewer_file(
        launch_host,
        activate_host,
        host_version,
        model_server,
        project_extra=project_only_provider(model_server),
    )
    other_id, output = run_a_session_change(host, model_server, host_version, auto=True, model="projectonly/model-p")
    assert NOT_APPROVED in output, output
    assert (session_data(host, other_id).get("model") or {}).get("id") == "model-a"
    assert review_requests(model_server) == []
    assert_no_trap_review(model_server)
    assert_no_reviewer_file(host)
