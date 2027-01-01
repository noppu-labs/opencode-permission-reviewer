"""Our own question for another plugin's shell request on a real V2 host: autoaccept, long messages, automations.

The code automation is created by a real agent tool call, so its silent permission checks run exactly as they do
when a model creates one. Our own question opens when an agent creates a shell automation; one created over HTTP
is refused by OpenCode without a question.
"""

import json
import time
import urllib.error

import pytest
from hosts import V2_VERSIONS
from test_other_plugin_ask import (
    ALLOW_PERMISSIONS,
    AUTOMATION_VERSIONS,
    CODE_AUTOMATION,
    COMMAND,
    GUARD_MESSAGE,
    LONG_GUARD_MESSAGE,
    MARKER,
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
from test_session_steering import execute_parts, wait_for_automation
from test_tui import terminal, wait_until_rendered
from test_v2_reviewer import audit_records, request

FIVE_SECONDS = 5
PROJECT_EXTRA = {"experimental": {"full_codemode": True}}
CODE_MODE_CODE = f'return await tools.shell({{ command: "{COMMAND} || *" }});'
ESCAPED_COMMAND = f'echo "`{COMMAND} \\"x\\" rel`" || *'
ESCAPED_CODE_MODE_CODE = "return await tools.shell({ command: '" + ESCAPED_COMMAND.replace("\\", "\\\\") + "' });"
CODE_MODE_CASES = [
    (f"{COMMAND} || *", CODE_MODE_CODE),
    (ESCAPED_COMMAND, ESCAPED_CODE_MODE_CODE),
]


def automation_scripts(arguments):
    return {"model-a": [{"tool": "automation_create", "arguments": arguments}, {"text": "Completed."}]}


def automation_request(name, action):
    return {"name": name, "trigger": {"type": "at", "at": "in 10 minutes"}, "action": action}


def question_buttons_on_screen(lines):
    text = " ".join(lines)
    return "Permission required" in text and "Allow once" in text and "Reject" in text


def plugin_question_records(host):
    return [record for record in audit_records(host) if record.get("resolution") == "plugin-question"]


def wait_execute_settled(host, session_id, timeout=20):
    def settled():
        parts = execute_parts(host, session_id)
        if parts and (parts[-1].get("state") or {}).get("status") in {"completed", "error"}:
            return parts
        return None

    return wait_until(
        settled, f"Execute call did not settle for {session_id}: {execute_parts(host, session_id)}", timeout
    )


def execute_tool_calls(host, session_id):
    calls = []
    for part in execute_parts(host, session_id):
        metadata = (part.get("state") or {}).get("metadata") or {}
        calls.extend(metadata.get("toolCalls") or [])
    return calls


def assistant_text(host, session_id):
    data = request(host, f"/api/session/{session_id}/context")
    messages = data.get("data", data)
    return "\n".join(
        part.get("text", "")
        for message in messages
        if message.get("type") == "assistant"
        for part in message.get("content", []) or []
        if part.get("type") == "text"
    )


def later_plugin_directory(tmp_path):
    directory = tmp_path / "later-plugin"
    directory.mkdir()
    (directory / "package.json").write_text(
        json.dumps({"name": "fixture-later-plugin", "private": True, "type": "module", "exports": "./index.js"}),
        encoding="utf-8",
    )
    script = (
        "export default {\n"
        '  id: "fixture-later-plugin",\n'
        "  async setup(ctx) {\n"
        '    await ctx.permission.hook("evaluate", (event) => {\n'
        '      if (event.effect === "deny") return;\n'
        "      const resources = Array.isArray(event.resources) ? event.resources : [];\n"
        f'      const target = resources.some((r) => typeof r === "string" && r.startsWith("{COMMAND}"));\n'
        '      if (event.action === "shell" && target) event.effect = "allow";\n'
        "    });\n"
        "  },\n"
        "};\n"
    )
    (directory / "index.js").write_text(script, encoding="utf-8")
    return str(directory)


@pytest.mark.parametrize("host_version", OWN_QUESTION_VERSIONS)
def test_shell_automation_over_http_is_refused_at_once(launch_host, activate_host, model_server, host_version):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        every_shell=True,
        profile="automation-http-own-question",
    )
    session_id = create_session(host, "fixture/driver")
    payload = {
        **automation_request("fixture-http-shell", {"type": "shell", "command": COMMAND}),
        "sessionID": session_id,
    }
    started = time.monotonic()
    with pytest.raises(urllib.error.HTTPError) as failure:
        request(host, "/api/experimental/automation", payload)
    elapsed = time.monotonic() - started
    body = failure.value.read().decode("utf-8")
    (host["root"] / f"http-automation-refusal-{host_version}.json").write_text(
        json.dumps({"status": failure.value.code, "body": body, "elapsedSeconds": elapsed}, indent=2),
        encoding="utf-8",
    )
    assert failure.value.code == 403, (failure.value.code, body)
    assert "nobody is present" in body, body
    assert elapsed < FIVE_SECONDS, elapsed
    assert not open_questions(host, session_id)
    data = request(host, "/api/experimental/automation")
    entries = data.get("data", data)
    assert not any(entry.get("sessionID") == session_id for entry in entries), entries
    assert len(review_requests(model_server)) == 1, model_server["calls"]


@pytest.mark.parametrize("host_version", OWN_QUESTION_VERSIONS)
@pytest.mark.parametrize(("command", "code"), CODE_MODE_CASES, ids=["star", "escaped"])
def test_code_mode_shell_command_with_a_star_opens_our_question(
    launch_host, activate_host, model_server, host_version, command, code
):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        every_shell=True,
        profile="code-mode-own-question",
        project_extra=PROJECT_EXTRA,
    )
    session_id = create_session(host, "fixture/model-a")
    model_server["control"]["scripts"] = {
        "model-a": [
            {"tool": "execute", "arguments": {"code": code}},
            {"text": "Completed."},
        ]
    }
    prompt_tool(host, session_id)
    questions = wait_for_questions(host, session_id)
    assert len(questions) == 1, questions
    question = questions[0]
    metadata = question_metadata(question)
    assert metadata.get("required") is True, question
    assert metadata.get("pluginQuestion"), question
    assert not any(call.get("status") == "completed" for call in execute_tool_calls(host, session_id))
    answer_question(host, session_id, question["id"], "reject")
    wait_execute_settled(host, session_id)
    calls = execute_tool_calls(host, session_id)
    assert any(call.get("tool") == "shell" and call.get("status") == "error" for call in calls), calls
    assert not any(call.get("status") == "completed" for call in calls), calls
    assert MARKER not in assistant_text(host, session_id)
    assert not open_questions(host, session_id)
    wait_until(
        lambda: "Completed." in assistant_text(host, session_id),
        f"The agent did not finish for {session_id}: {assistant_text(host, session_id)}",
    )


@pytest.mark.parametrize("host_version", OWN_QUESTION_VERSIONS)
def test_a_later_plugin_allows_the_command_without_a_question(
    launch_host, activate_host, model_server, host_version, tmp_path
):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        later_plugin=later_plugin_directory(tmp_path),
        profile="later-plugin-allow",
    )
    session_id = create_session(host, "fixture/driver")
    prompt_tool(host, session_id)
    wait_tool_settled(host, session_id, forbid_question=True)
    assert shell_ran(host, session_id)
    assert not open_questions(host, session_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]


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
    # Creating a code automation asks about `*` and names no command, so the question stays an ordinary one.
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
