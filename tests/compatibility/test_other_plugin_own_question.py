"""Our own question for another plugin's shell request on a real V2 host: autoaccept, long messages, automations.

The code automation is created by a real agent tool call, so its silent permission checks run exactly as they do
when a model creates one. The shell automation is the case where our own question must open.
"""

import json
import time

import pytest
from hosts import V2_VERSIONS
from test_other_plugin_ask import (
    ALLOW_PERMISSIONS,
    AUTOMATION_VERSIONS,
    CODE_AUTOMATION,
    COMMAND,
    GUARD_MESSAGE,
    LONG_GUARD_MESSAGE,
    OWN_QUESTION_VERSIONS,
    STRICT_TEXT,
    answer_question,
    assert_the_agent_reads_our_refusal,
    launch_other_plugin_host,
    open_questions,
    prompt_tool,
    question_metadata,
    run_opencode,
    session_ids,
    shell_ran,
    shows_question_with_line,
    wait_for_questions,
    wait_tool_settled,
    wait_until,
)
from test_session_model import create_session, review_requests, settle, wait_audit
from test_session_questions import prepare_terminal, wait_for_lines
from test_session_steering import wait_for_automation
from test_tui import terminal, wait_until_rendered
from test_v2_reviewer import audit_records

FIVE_SECONDS = 5
PROJECT_EXTRA = {"experimental": {"full_codemode": True}}


def automation_scripts(arguments):
    """One driver step that creates the automation, then finishes."""
    return {"model-a": [{"tool": "automation_create", "arguments": arguments}, {"text": "Completed."}]}


def automation_request(name, action):
    return {"name": name, "trigger": {"type": "at", "at": "in 10 minutes"}, "action": action}


def question_buttons_on_screen(lines):
    text = " ".join(lines)
    return "Permission required" in text and "Allow once" in text and "Reject" in text


def plugin_question_records(host):
    return [record for record in audit_records(host) if record.get("resolution") == "plugin-question"]


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_run_own_server_strict_allow_keeps_the_command_off(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(launch_host, activate_host, host_version, model_server, strictness="strict")
    model_server["decision"].update(outcome="allow", user_authorization="high")
    before = session_ids(host)
    result = run_opencode(host, host_version, own_server=True)
    new_id = wait_until(
        lambda: next(iter(session_ids(host) - before), None),
        f"No new session from opencode run: {result.stdout[-2000:]}{result.stderr[-2000:]}",
    )
    parts = wait_tool_settled(host, new_id)
    assert parts, result.stdout + result.stderr
    if host_version in OWN_QUESTION_VERSIONS:
        assert not shell_ran(host, new_id)
        assert_the_agent_reads_our_refusal(host, new_id)
    else:
        assert shell_ran(host, new_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    assert not open_questions(host, new_id)


@pytest.mark.parametrize("host_version", OWN_QUESTION_VERSIONS)
@pytest.mark.parametrize(
    ("guard_message", "message_start", "label"),
    [
        (GUARD_MESSAGE, GUARD_MESSAGE, "short"),
        (LONG_GUARD_MESSAGE, "Long guard message start", "long"),
    ],
    ids=["short-message", "long-message"],
)
def test_autoaccept_keeps_our_question_open(
    launch_host, activate_host, model_server, host_version, guard_message, message_start, label
):
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        guard_message=guard_message,
    )
    model_server["decision"].update(outcome="allow", user_authorization="high")
    session_id = create_session(host, "fixture/driver", title="Reviewer UI fixture")
    arguments = prepare_terminal(host, session_id, host_version, auto=True)
    with terminal(arguments, host["env"]) as (output, proc):
        wait_until_rendered(output, proc)
        prompt_tool(host, session_id)
        questions = wait_for_questions(host, session_id)
        opened_at = time.monotonic()
        assert len(questions) == 1, questions
        question = questions[0]
        assert question_metadata(question).get("required") is True, question
        time.sleep(max(0.0, opened_at + FIVE_SECONDS - time.monotonic()))
        assert not shell_ran(host, session_id)
        remaining = open_questions(host, session_id)
        assert [item["id"] for item in remaining] == [question["id"]], remaining
        if label == "short":
            lines = wait_for_lines(
                output,
                lambda current: shows_question_with_line(current, message_start),
                timeout=10,
            )
        else:
            lines = wait_for_lines(output, question_buttons_on_screen, timeout=10)
        assert time.monotonic() - opened_at >= FIVE_SECONDS
        (host["root"] / f"terminal-own-question-{host_version}-{label}.txt").write_text(
            "\n".join(lines), encoding="utf-8"
        )
        answer_question(host, session_id, question["id"], "once")
        wait_until(lambda: shell_ran(host, session_id), f"The command did not run for {session_id}")
        settle(host, session_id)
        assert not open_questions(host, session_id)


@pytest.mark.parametrize("host_version", OWN_QUESTION_VERSIONS)
def test_shell_command_with_a_star_resource_opens_our_own_question(
    launch_host, activate_host, model_server, host_version
):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    model_server["control"]["command"] = f"{COMMAND} || *"
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
    )
    session_id = create_session(host, "fixture/driver")
    prompt_tool(host, session_id)
    questions = wait_for_questions(host, session_id)
    assert len(questions) == 1, questions
    question = questions[0]
    metadata = question_metadata(question)
    assert metadata.get("required") is True, question
    assert metadata.get("pluginQuestion"), question
    assert question["message"] == STRICT_TEXT, question
    assert not shell_ran(host, session_id)
    answer_question(host, session_id, question["id"], "reject")
    wait_tool_settled(host, session_id)
    assert not shell_ran(host, session_id)
    assert not open_questions(host, session_id)
    assert_the_agent_reads_our_refusal(host, session_id)


@pytest.mark.parametrize("host_version", AUTOMATION_VERSIONS)
def test_code_automation_creation_opens_no_question_of_ours(launch_host, activate_host, model_server, host_version):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        every_shell=True,
        profile="automation-code-own-question",
        project_extra=PROJECT_EXTRA,
    )
    session_id = create_session(host, "fixture/model-a", extra_permissions=ALLOW_PERMISSIONS)
    model_server["control"]["scripts"] = automation_scripts(
        automation_request("fixture-code", {"type": "code", "code": CODE_AUTOMATION})
    )
    prompt_tool(host, session_id)
    questions = wait_for_questions(host, session_id)
    (host["root"] / f"code-automation-questions-{host_version}.json").write_text(
        json.dumps(questions, indent=2), encoding="utf-8"
    )
    # OpenCode's silent checks ask about the resource `*`, which keeps an ordinary question.
    assert len(questions) == 1, questions
    metadata = question_metadata(questions[0])
    assert metadata.get("unattended") is True, questions[0]
    assert metadata.get("automation") == "fixture-code", questions[0]
    assert "pluginQuestion" not in metadata, questions[0]
    answer_question(host, session_id, questions[0]["id"], "once")
    settle(host, session_id)
    assert not open_questions(host, session_id)
    assert wait_audit(host, session_id), audit_records(host)
    assert not plugin_question_records(host), audit_records(host)
    automation = wait_for_automation(host, session_id)
    assert automation["name"] == "fixture-code", automation


@pytest.mark.parametrize("host_version", AUTOMATION_VERSIONS)
def test_shell_automation_creation_opens_our_own_question(launch_host, activate_host, model_server, host_version):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        every_shell=True,
        profile="automation-shell-own-question",
        project_extra=PROJECT_EXTRA,
    )
    session_id = create_session(host, "fixture/model-a", extra_permissions=ALLOW_PERMISSIONS)
    model_server["control"]["scripts"] = automation_scripts(
        automation_request("fixture-shell", {"type": "shell", "command": COMMAND})
    )
    prompt_tool(host, session_id)
    questions = wait_for_questions(host, session_id)
    (host["root"] / f"shell-automation-questions-{host_version}.json").write_text(
        json.dumps(questions, indent=2), encoding="utf-8"
    )
    assert len(questions) == 1, questions
    question = questions[0]
    metadata = question_metadata(question)
    assert metadata.get("required") is True, question
    assert metadata.get("automation") == "fixture-shell", question
    assert metadata.get("pluginQuestion"), question
    assert question["message"] == STRICT_TEXT, question
    assert not question.get("save"), question
    answer_question(host, session_id, question["id"], "once")
    automation = wait_for_automation(host, session_id)
    assert automation["name"] == "fixture-shell", automation
    settle(host, session_id)
    assert not open_questions(host, session_id)
