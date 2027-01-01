"""Another plugin's question on a real V2 host: real shell and edit calls, run --auto, automations."""

import json
import os
import re
import subprocess
import time
import urllib.request
from pathlib import Path

import pytest
from hosts import V2_VERSIONS
from test_session_model import create_session, fixture_provider, review_requests, settle
from test_session_questions import above_prompt, prepare_terminal, wait_for_lines
from test_session_steering import wait_for_automation
from test_tui import terminal, wait_until_rendered
from test_v2_reviewer import driver_provider, request, send

MARKER = "COMPATIBILITY_EXECUTED"
COMMAND = f"printf {MARKER}"
PROMPT = f"Use the shell tool exactly once to run: {COMMAND}"
GUARD_MESSAGE = "Local guard: a person must confirm this."
LONG_GUARD_MESSAGE = "Long guard message start " + "x" * 5000
SIX_SECONDS = 6
PLUGIN_PREFIX = " Message from another plugin: "
STRICT_REASON = "The reviewer would allow this, but you decide on it."
STRICT_TEXT = f"{STRICT_REASON}{PLUGIN_PREFIX}{GUARD_MESSAGE}"
BALANCED_TEXT = (
    f"The reviewer would allow this, but did not find that the user clearly asked for it.{PLUGIN_PREFIX}{GUARD_MESSAGE}"
)
SMALL_VERSIONS = {"2.0.22", "2.2.5"}
AUTOMATION_VERSIONS = [version for version in V2_VERSIONS if tuple(map(int, version.split("."))) >= (2, 7, 0)]
OWN_QUESTION_VERSIONS = [version for version in V2_VERSIONS if tuple(map(int, version.split("."))) >= (2, 4, 4)]
NOT_APPROVED = "This command was not approved. Do not try it in another form."
EDIT_FILE = "compatibility-edit.txt"
EDIT_SCRIPT = [
    {"tool": "edit", "arguments": {"path": EDIT_FILE, "oldString": "before", "newString": "after"}},
    {"text": "Completed."},
]
CODE_AUTOMATION = (
    'const marker = "COMPATIBILITY_" + "EXECUTED"; '
    'const shell = await tools.shell({ command: "printf " + marker }); '
    "console.log(shell.output);"
)
ALLOW_PERMISSIONS = [
    {"action": "shell", "resource": "*", "effect": "allow"},
    {"action": "execute", "resource": "*", "effect": "allow"},
]


def guard_source(*, message=GUARD_MESSAGE, edit=False, every_shell=False):
    assign = f"event.message = {json.dumps(message)};" if message else ""
    shell = (
        'event.action === "shell"'
        if every_shell
        else f"""event.action === "shell" && resources.some(
        (resource) => typeof resource === "string" && resource.startsWith("printf {MARKER}"),
      )"""
    )
    return f"""export default {{
  id: "local-guard",
  async setup(ctx) {{
    await ctx.permission.hook("evaluate", (event) => {{
      const resources = Array.isArray(event.resources) ? event.resources : [];
      const shell = {shell};
      const edits = {json.dumps(edit)} && event.action === "edit";
      if (!shell && !edits) return;
      event.effect = "ask";
      {assign}
    }});
  }},
}};
"""


def reviewer_config(strictness):
    return {
        "model": "fixture/reviewer",
        "timeoutMs": 5000,
        "reviewBudgetMs": 15000,
        "otherPluginAskStrictness": strictness,
    }


def host_provider(model_server):
    provider = driver_provider(model_server)
    model_a = fixture_provider(model_server)["providers"]["fixture"]["models"]["model-a"]
    provider["providers"]["fixture"]["models"]["model-a"] = model_a
    return provider


def launch_other_plugin_host(
    launch_host,
    activate_host,
    host_version,
    model_server,
    *,
    strictness="strict",
    guard_message=GUARD_MESSAGE,
    edit_guard=False,
    every_shell=False,
    later_plugin=None,
    profile=None,
    project_extra=None,
):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    host = launch_host(
        "v2",
        binary,
        {
            "plugins": [package, *([later_plugin] if later_plugin else [])],
            "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}],
            **(project_extra or {}),
        },
        reviewer=reviewer_config(strictness),
        global_config=host_provider(model_server),
        profile=profile,
        project_files={
            ".opencode/plugins/guard.js": guard_source(message=guard_message, edit=edit_guard, every_shell=every_shell)
        },
    )
    activate_host(host, "v2")
    return host


def open_questions(host, session_id):
    data = request(host, f"/api/session/{session_id}/permission")
    return data.get("data", data)


def wait_until(predicate, message, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = predicate()
        if value:
            return value
        time.sleep(0.05)
    pytest.fail(message)


def wait_for_questions(host, session_id, timeout=12):
    return wait_until(lambda: open_questions(host, session_id), f"No question for {session_id}", timeout)


def shell_parts(host, session_id):
    data = request(host, f"/api/session/{session_id}/context")
    messages = data.get("data", data)
    return [
        part
        for message in messages
        if isinstance(message, dict)
        for part in message.get("content", []) or []
        if part.get("type") == "tool" and part.get("name") in {"shell", "bash"}
    ]


def shell_ran(host, session_id):
    for part in shell_parts(host, session_id):
        state = part.get("state") or {}
        if state.get("status") != "completed":
            continue
        content = state.get("content") or []
        output = "".join(piece.get("text", "") for piece in content if isinstance(piece, dict))
        if MARKER in output:
            return True
    return False


def question_metadata(question):
    return question.get("metadata") or {}


def shell_error(host, session_id):
    """The message the agent read when the last shell call failed, or None."""
    parts = shell_parts(host, session_id)
    if not parts:
        return None
    state = parts[-1].get("state") or {}
    return (state.get("error") or {}).get("message")


def assert_the_agent_reads_our_refusal(host, session_id):
    """Our refusal first; a non-interactive host adds its own sentence, never our reason or message."""
    error = shell_error(host, session_id) or ""
    assert error.startswith(NOT_APPROVED), error
    assert STRICT_REASON not in error, error
    assert GUARD_MESSAGE not in error, error


def wait_tool_settled(host, session_id, *, timeout=20, forbid_question=False):
    deadline = time.monotonic() + timeout
    parts = []
    while time.monotonic() < deadline:
        if forbid_question and open_questions(host, session_id):
            pytest.fail(f"Unexpected question for {session_id}")
        parts = shell_parts(host, session_id)
        if parts and (parts[-1].get("state") or {}).get("status") in {"completed", "error"}:
            return parts
        time.sleep(0.05)
    pytest.fail(f"Shell call did not settle for {session_id}: {parts}")


def prompt_tool(host, session_id):
    send(host, f"/api/session/{session_id}/prompt", {"text": PROMPT})


def answer_question(host, session_id, question_id, decision="once"):
    send(host, f"/api/session/{session_id}/permission/{question_id}/reply", {"decision": decision})


def run_opencode(host, host_version, *, session_id=None, own_server=False):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    args = [binary, "run", "--auto"]
    if not own_server or host_version in SMALL_VERSIONS:
        args += ["--server", host["url"]]
    if session_id is not None:
        args += ["--session", session_id]
    args += ["--format", "json", "-m", "fixture/driver", PROMPT]
    return subprocess.run(  # nosec B603 # fixed argv, no shell
        args,
        cwd=host["project"],
        env=host["env"],
        capture_output=True,
        text=True,
        timeout=90,
        stdin=subprocess.DEVNULL,
        check=False,
    )


def session_ids(host):
    data = request(host, "/api/session")
    return {session.get("id") for session in data.get("data", data)}


def automation_info(host, automation_id):
    data = request(host, f"/api/experimental/automation/{automation_id}")
    return data.get("data", data)


def create_code_automation(host, session_id):
    payload = {
        "name": "fixture-code",
        "sessionID": session_id,
        "trigger": {"type": "at", "at": "in 10 minutes"},
        "action": {"type": "code", "code": CODE_AUTOMATION},
    }
    created = request(host, "/api/experimental/automation", payload)
    automation_id = created.get("data", created)["id"]
    automation = wait_for_automation(host, session_id)
    assert automation["id"] == automation_id, automation
    return automation_id


def post_automation_run(host, automation_id):
    path = f"/api/experimental/automation/{automation_id}/run"
    post = urllib.request.Request(host["url"] + path, data=b"", headers=host["headers"], method="POST")
    with urllib.request.urlopen(post, timeout=60) as response:  # nosec B310 # local 127.0.0.1 host under test
        return json.load(response)


def wait_for_run(host, automation_id, previous_updated, timeout=15):
    def finished():
        info = automation_info(host, automation_id)
        updated = (info.get("time") or {}).get("updated", 0)
        if not info.get("running") and updated > previous_updated and info.get("lastOutcome"):
            return info
        return None

    return wait_until(finished, f"Automation {automation_id} did not finish a run", timeout)


def run_automation_once(host, model_server, automation_id, *, outcome):
    model_server["decision"].update(outcome=outcome, user_authorization="high")
    previous_updated = (automation_info(host, automation_id).get("time") or {}).get("updated", 0)
    before_reviews = len(review_requests(model_server))
    response = post_automation_run(host, automation_id)
    info = response.get("data", response)
    if not info.get("lastOutcome") or info.get("running"):
        info = wait_for_run(host, automation_id, previous_updated)
    return info, len(review_requests(model_server)) - before_reviews


def assert_no_open_questions(host, session_id):
    assert not open_questions(host, session_id)
    assert not request(host, "/api/permission/request").get("data", [])


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_no_client_allows_only_with_the_user_answer(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(launch_host, activate_host, host_version, model_server, strictness="strict")
    model_server["decision"].update(outcome="allow", user_authorization="high")
    session_id = create_session(host, "fixture/driver")
    prompt_tool(host, session_id)
    questions = wait_for_questions(host, session_id)
    assert len(questions) == 1, questions
    question = questions[0]
    assert question["message"] == STRICT_TEXT, question
    metadata = question_metadata(question)
    if host_version in OWN_QUESTION_VERSIONS:
        assert metadata.get("required") is True, question
        assert metadata.get("pluginQuestion"), question
        assert not question.get("save"), question
    else:
        assert not metadata.get("required"), question
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    assert not shell_ran(host, session_id)
    answer_question(host, session_id, question["id"])
    wait_until(lambda: shell_ran(host, session_id), f"The command did not run for {session_id}")
    settle(host, session_id)
    assert not open_questions(host, session_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_run_auto_deny_does_not_run(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(launch_host, activate_host, host_version, model_server, strictness="strict")
    model_server["decision"].update(outcome="deny", user_authorization="high")
    session_id = create_session(host, "fixture/driver")
    result = run_opencode(host, host_version, session_id=session_id)
    parts = wait_tool_settled(host, session_id)
    assert parts, result.stdout + result.stderr
    assert not shell_ran(host, session_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    assert not open_questions(host, session_id)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_run_auto_strict_allow_is_reviewed_once(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(launch_host, activate_host, host_version, model_server, strictness="strict")
    model_server["decision"].update(outcome="allow", user_authorization="high")
    session_id = create_session(host, "fixture/driver")
    result = run_opencode(host, host_version, session_id=session_id)
    wait_tool_settled(host, session_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    if host_version in OWN_QUESTION_VERSIONS:
        # `--auto` refuses our own question, so the command stays off.
        assert not shell_ran(host, session_id)
        assert_the_agent_reads_our_refusal(host, session_id)
    else:
        assert shell_ran(host, session_id), result.stdout + result.stderr


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_run_own_server_deny_does_not_run(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(launch_host, activate_host, host_version, model_server, strictness="strict")
    model_server["decision"].update(outcome="deny", user_authorization="high")
    before = session_ids(host)
    result = run_opencode(host, host_version, own_server=True)
    new_id = wait_until(
        lambda: next(iter(session_ids(host) - before), None),
        f"No new session from opencode run: {result.stdout[-2000:]}{result.stderr[-2000:]}",
    )
    parts = wait_tool_settled(host, new_id)
    assert parts, result.stdout + result.stderr
    assert not shell_ran(host, new_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    assert not open_questions(host, new_id)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_balanced_high_runs_and_medium_asks(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(launch_host, activate_host, host_version, model_server, strictness="balanced")
    model_server["decision"].update(outcome="allow", user_authorization="high")
    high_id = create_session(host, "fixture/driver")
    prompt_tool(host, high_id)
    wait_tool_settled(host, high_id, forbid_question=True)
    assert shell_ran(host, high_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    assert not open_questions(host, high_id)

    model_server["decision"].update(outcome="allow", user_authorization="medium")
    medium_id = create_session(host, "fixture/driver")
    prompt_tool(host, medium_id)
    questions = wait_for_questions(host, medium_id)
    assert len(questions) == 1, questions
    assert questions[0]["message"] == BALANCED_TEXT, questions
    assert len(review_requests(model_server)) == 2, model_server["calls"]
    assert not shell_ran(host, medium_id)
    answer_question(host, medium_id, questions[0]["id"])
    wait_until(lambda: shell_ran(host, medium_id), f"The command did not run for {medium_id}")
    settle(host, medium_id)
    assert not open_questions(host, medium_id)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_guard_without_message_runs(launch_host, activate_host, model_server, host_version):
    host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        guard_message=None,
    )
    model_server["decision"].update(outcome="allow", user_authorization="high")
    session_id = create_session(host, "fixture/driver")
    prompt_tool(host, session_id)
    wait_tool_settled(host, session_id, forbid_question=True)
    assert shell_ran(host, session_id)
    assert len(review_requests(model_server)) == 1, model_server["calls"]
    assert not open_questions(host, session_id)


@pytest.mark.parametrize("host_version", V2_VERSIONS)
def test_edit_asks_and_counts_reviews_like_permissive(launch_host, activate_host, model_server, host_version):
    model_server["decision"].update(outcome="allow", user_authorization="high")
    model_server["control"]["script"] = list(EDIT_SCRIPT)
    strict_host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        edit_guard=True,
        profile="edit-strict",
    )
    strict_id = create_session(strict_host, "fixture/driver")
    strict_file = Path(strict_host["project"]) / EDIT_FILE
    strict_file.write_text("before\n", encoding="utf-8")
    before_strict = len(review_requests(model_server))
    prompt_tool(strict_host, strict_id)
    questions = wait_for_questions(strict_host, strict_id)
    assert len(questions) == 1, questions
    assert questions[0]["message"] == STRICT_TEXT, questions
    # An edit is never our own question, on any version.
    assert not question_metadata(questions[0]).get("required"), questions[0]
    assert strict_file.read_text(encoding="utf-8") == "before\n"
    answer_question(strict_host, strict_id, questions[0]["id"])
    wait_until(lambda: "after" in strict_file.read_text(encoding="utf-8"), f"The edit did not run for {strict_id}")
    settle(strict_host, strict_id)
    assert not open_questions(strict_host, strict_id)
    strict_reviews = len(review_requests(model_server)) - before_strict

    model_server["control"]["script"] = list(EDIT_SCRIPT)
    permissive_host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="permissive",
        edit_guard=True,
        profile="edit-permissive",
    )
    permissive_id = create_session(permissive_host, "fixture/driver")
    permissive_file = Path(permissive_host["project"]) / EDIT_FILE
    permissive_file.write_text("before\n", encoding="utf-8")
    before_permissive = len(review_requests(model_server))
    prompt_tool(permissive_host, permissive_id)
    wait_until(
        lambda: "after" in permissive_file.read_text(encoding="utf-8"),
        f"The edit did not run for {permissive_id}",
    )
    assert not open_questions(permissive_host, permissive_id)
    permissive_reviews = len(review_requests(model_server)) - before_permissive
    assert strict_reviews == permissive_reviews, (strict_reviews, permissive_reviews)


@pytest.mark.parametrize("host_version", AUTOMATION_VERSIONS)
def test_code_automation_program_runs_the_command(launch_host, activate_host, model_server, host_version):
    project_extra = {"experimental": {"full_codemode": True}}
    model_server["decision"].update(outcome="allow", user_authorization="high")
    strict_host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="strict",
        profile="automation-strict",
        project_extra=project_extra,
    )
    strict_id = create_session(strict_host, "fixture/model-a", extra_permissions=ALLOW_PERMISSIONS)
    automation_id = create_code_automation(strict_host, strict_id)
    assert not review_requests(model_server), model_server["calls"]

    denied, denied_reviews = run_automation_once(strict_host, model_server, automation_id, outcome="deny")
    assert MARKER not in (denied.get("lastOutput") or ""), denied
    assert denied_reviews == 1, model_server["calls"]
    assert_no_open_questions(strict_host, strict_id)

    allowed, allowed_reviews = run_automation_once(strict_host, model_server, automation_id, outcome="allow")
    assert MARKER in (allowed.get("lastOutput") or ""), allowed
    assert allowed_reviews == 1, model_server["calls"]
    assert_no_open_questions(strict_host, strict_id)

    model_server["decision"].update(outcome="allow", user_authorization="high")
    permissive_host = launch_other_plugin_host(
        launch_host,
        activate_host,
        host_version,
        model_server,
        strictness="permissive",
        profile="automation-permissive",
        project_extra=project_extra,
    )
    permissive_id = create_session(permissive_host, "fixture/model-a", extra_permissions=ALLOW_PERMISSIONS)
    permissive_automation = create_code_automation(permissive_host, permissive_id)
    permissive, _ = run_automation_once(permissive_host, model_server, permissive_automation, outcome="allow")
    permissive_ran = MARKER in (permissive.get("lastOutput") or "")
    assert permissive_ran, permissive
    assert (MARKER in (allowed.get("lastOutput") or "")) == permissive_ran
    assert_no_open_questions(permissive_host, permissive_id)


def normalized(text):
    return "".join(text.split())


def left_edge_text(lines):
    parts = []
    for line in lines:
        if not line[:8].strip("┃│ "):
            continue
        parts.append(re.split(r"\s{2,}", line.strip())[0])
    return normalized(" ".join(parts))


def shows_question_with_line(lines, message_start):
    row, _above = above_prompt(lines)
    buttons = " ".join(lines)
    return (
        row is not None
        and normalized(message_start) in left_edge_text(lines[max(row - 6, 0) : row])
        and "Allow once" in buttons
        and "Reject" in buttons
    )


@pytest.mark.parametrize("host_version", V2_VERSIONS)
@pytest.mark.parametrize(
    ("guard_message", "message_start", "label"),
    [
        (GUARD_MESSAGE, GUARD_MESSAGE, "short"),
        (LONG_GUARD_MESSAGE, "Long guard message start", "long"),
    ],
    ids=["short-message", "long-message"],
)
def test_terminal_keeps_the_message_above_the_prompt(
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
    arguments = prepare_terminal(host, session_id, host_version, auto=False)
    with terminal(arguments, host["env"]) as (output, proc):
        wait_until_rendered(output, proc)
        prompt_tool(host, session_id)
        questions = wait_for_questions(host, session_id)
        opened_at = time.monotonic()
        assert len(questions) == 1, questions
        question = questions[0]
        assert not shell_ran(host, session_id)
        time.sleep(max(0.0, opened_at + SIX_SECONDS - time.monotonic()))
        lines = wait_for_lines(
            output,
            lambda current: shows_question_with_line(current, message_start),
            timeout=10,
        )
        assert time.monotonic() - opened_at >= SIX_SECONDS
        remaining = open_questions(host, session_id)
        assert [item["id"] for item in remaining] == [question["id"]], remaining
        dump = "\n".join(lines)
        (host["root"] / f"terminal-other-plugin-{host_version}-{label}.txt").write_text(dump, encoding="utf-8")
        answer_question(host, session_id, question["id"], "once")
        wait_until(lambda: shell_ran(host, session_id), f"The command did not run for {session_id}")
        settle(host, session_id)
        assert not open_questions(host, session_id)
        prefix = normalized(message_start)
        after = wait_for_lines(
            output,
            lambda current: (
                not any("Permission required" in line for line in current) and prefix not in left_edge_text(current)
            ),
            timeout=10,
        )
        assert not any("Permission required" in line for line in after), "\n".join(after)
