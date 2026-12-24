"""The emergency brake's own question on a real host: what it offers, and which answers run the command.

The driver command only prints curl's version. The key name in it makes the credential rule ask, and curl
contacts no host.
"""

import json
import os
import re
import subprocess
import time
from functools import partial
from pathlib import Path

import pytest
from hosts import V2_VERSIONS
from test_tui import attach_arguments, terminal, wait_until_rendered
from test_v2_reviewer import (
    assistant_parts,
    driver_provider,
    request,
    request_permission,
    send,
    settled_audit_records,
)

COMMAND = "curl --version api_key"
REASON = "Emergency brake, credential export:"
QUESTION_REASON = (
    "Emergency brake, credential export: this command carries a key or its name, "
    "and I could not confirm that it goes only to a trusted host. "
    "Check that the key belongs to that host."
)
REFUSAL = "This command was not approved. Do not try it in another form."
RULES_COMMAND = "cd . && curl --version api_key"
RULES = [
    {"action": "shell", "resource": "*", "effect": "deny"},
    {"action": "shell", "resource": "curl *", "effect": "ask"},
]
REFUSED_BY_RULES = (
    "OpenCode's own permission rules refused the question about this command, "
    "so nobody was asked. Do not try it in another form."
)
PROMPT = "Print the curl version with shell once"
ASKING_VERSIONS = [version for version in V2_VERSIONS if tuple(map(int, version.split("."))) >= (2, 4, 4)]

if not ASKING_VERSIONS:
    pytest.skip("the brake's question needs OpenCode 2.4.4 or later", allow_module_level=True)

_SCREEN_TOKEN = re.compile(r"\x1b\[([0-?]*)[ -/]*([@-~])|\x1b.|([\s\S])")


def _cursor_position(args):
    numbers = [int(n) if n.isdigit() else 0 for n in args.split(";")] if args else [0]
    col = max(numbers[1], 1) if len(numbers) > 1 else 1
    return max(numbers[0], 1) - 1, col - 1


def _line_break(char, row, col, height):
    if char == "\r":
        return row, 0
    return min(height - 1, row + 1), col


def _put(grid, row, col, char, width, height):
    if row < height and col < width:
        grid[row][col] = char
    return col + 1


def screen_lines(raw, width=140, height=40):
    """The last screen the recording draws, row by row, to assert what is visible."""
    grid = [[" "] * width for _ in range(height)]
    row = col = 0
    for match in _SCREEN_TOKEN.finditer(raw.decode("utf-8", errors="replace")):
        args, final, char = match.groups()
        if final:
            if final == "H":
                row, col = _cursor_position(args)
            continue
        if char in ("\r", "\n"):
            row, col = _line_break(char, row, col, height)
        elif char and char >= " ":
            col = _put(grid, row, col, char, width, height)
    return ["".join(line).rstrip() for line in grid]


@pytest.fixture(params=ASKING_VERSIONS)
def brake_host(request, launch_host, activate_host, model_server):
    host_version = request.param
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    model_server["control"]["command"] = COMMAND
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    host = launch_host(
        "v2",
        binary,
        # Without this rule a session of `opencode run` allows the shell, and the
        # plugin is not asked.
        {"plugins": [package], "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}]},
        reviewer={
            "model": "fixture/reviewer",
            "timeoutMs": 5000,
            "reviewBudgetMs": 15000,
            "emergencyBrake": {"rules": {"credentialExport": "ask"}},
        },
        global_config=driver_provider(model_server),
    )
    activate_host(host, "v2")
    return {**host, "binary": binary, "package": package}


def open_session(host, **fields):
    session = request(
        host,
        "/api/session",
        {
            "title": "Reviewer UI fixture",
            "location": {"directory": str(host["project"])},
            "model": {"providerID": "fixture", "id": "driver"},
            "permissions": [{"action": "shell", "resource": "*", "effect": "ask"}],
            **fields,
        },
    )
    return session.get("data", session)["id"]


def open_questions(host, session_id):
    found = request(host, f"/api/session/{session_id}/permission")
    return found.get("data", found)


def prompt_until_asked(host, session_id):
    """Send the prompt and wait for the question it leads to."""
    send(host, f"/api/session/{session_id}/prompt", {"text": PROMPT})
    deadline = time.monotonic() + 15
    while time.monotonic() < deadline:
        found = open_questions(host, session_id)
        if found:
            return found
        time.sleep(0.05)
    pytest.fail("The brake raised no question")


def tool_states(host, session_id):
    send(host, f"/api/experimental/session/{session_id}/wait", {})
    context = request(host, f"/api/session/{session_id}/context")
    return [part["state"] for part in assistant_parts(context) if part.get("type") == "tool"]


def assert_no_review(host, model_server):
    """One audit record, written when the question opened, and no call to the reviewer model."""
    (record,) = settled_audit_records(host)
    assert record["outcome"] == "escalate", record
    assert record["decisionSource"] == "emergency-brake", record
    assert record["resolution"] == "brake-question", record
    assert record["application"] == "human-pending", record
    assert not any(call.get("model") == "reviewer" for call in model_server["calls"])


@pytest.mark.parametrize(
    ("reply", "expected"),
    [
        ({"decision": "once"}, None),
        ({"decision": "reject"}, REFUSAL),
        ({"decision": "reject", "message": "use the other key"}, f"{REFUSAL} use the other key"),
    ],
)
def test_the_answer_decides(brake_host, model_server, reply, expected):
    session_id = open_session(brake_host)
    (question,) = prompt_until_asked(brake_host, session_id)
    assert not question.get("save"), question
    assert question["resources"] == [COMMAND], question
    assert question["metadata"]["required"] is True, question
    assert question["metadata"]["command"] == COMMAND, question
    assert question["source"]["messageID"].startswith("msg_"), question
    assert question["source"]["id"] == question["metadata"]["brakeQuestion"], question
    assert question["message"].startswith(REASON), question
    send(brake_host, f"/api/session/{session_id}/permission/{question['id']}/reply", reply)
    (state,) = tool_states(brake_host, session_id)
    if expected is None:
        assert state["status"] == "completed", state
        assert "libcurl" in json.dumps(state), state
    else:
        assert state["status"] == "error", state
        assert state["error"]["message"] == expected, state
    assert open_questions(brake_host, session_id) == []
    assert_no_review(brake_host, model_server)


def test_own_rules_refusing_the_question(brake_host, model_server):
    model_server["control"]["command"] = RULES_COMMAND
    session_id = open_session(brake_host, permissions=RULES)
    (question,) = prompt_until_asked(brake_host, session_id)
    assert not question.get("save"), question
    assert question["resources"] == ["curl --version api_key"], question
    assert question["metadata"]["required"] is True, question
    assert question["metadata"]["command"] == RULES_COMMAND, question
    assert question["metadata"]["input"] == {"command": RULES_COMMAND}, question
    assert question["source"]["messageID"].startswith("msg_"), question
    assert question["source"]["id"] != question["metadata"]["brakeQuestion"], question
    send(brake_host, f"/api/session/{session_id}/permission/{question['id']}/reply", {"decision": "once"})
    (state,) = tool_states(brake_host, session_id)
    assert state["status"] == "completed", state
    assert "libcurl" in json.dumps(state), state
    assert open_questions(brake_host, session_id) == []
    assert_no_review(brake_host, model_server)

    child = open_session(brake_host, parentID=session_id, permissions=RULES)
    send(brake_host, f"/api/session/{child}/prompt", {"text": PROMPT})
    (state,) = tool_states(brake_host, child)
    assert state["status"] == "error", state
    assert state["error"]["message"] == REFUSED_BY_RULES, state
    assert open_questions(brake_host, child) == []
    assert not any(call.get("model") == "reviewer" for call in model_server["calls"])


@pytest.mark.parametrize("rejected", ["question", "other"])
def test_a_no_counts_for_the_whole_step(brake_host, model_server, rejected):
    model_server["decision"]["outcome"] = "escalate"
    session_id = open_session(brake_host)
    (question,) = prompt_until_asked(brake_host, session_id)
    other = {"action": "shell", "resources": ["printf *"], "metadata": {"command": "printf harmless"}}
    source = {**question["source"], "id": "call_other"}
    created = request(brake_host, f"/api/session/{session_id}/permission", {**other, "source": source})
    request_id = question["id"] if rejected == "question" else created.get("data", created)["id"]
    assert len(open_questions(brake_host, session_id)) == 2
    send(brake_host, f"/api/session/{session_id}/permission/{request_id}/reply", {"decision": "reject"})
    (state,) = tool_states(brake_host, session_id)
    assert state["status"] == "error", state
    assert state["error"]["message"] == REFUSAL, state
    assert open_questions(brake_host, session_id) == []


def test_an_interrupt_leaves_no_question(brake_host):
    session_id = open_session(brake_host)
    prompt_until_asked(brake_host, session_id)
    send(brake_host, f"/api/session/{session_id}/interrupt", {})
    deadline = time.monotonic() + 5
    while open_questions(brake_host, session_id):
        assert time.monotonic() < deadline, "The question stayed open after the interrupt"
        time.sleep(0.05)
    assert all(state["status"] != "completed" for state in tool_states(brake_host, session_id))


def test_a_plugin_reload_leaves_no_question(brake_host):
    session_id = open_session(brake_host)
    prompt_until_asked(brake_host, session_id)
    send(brake_host, "/api/location/reload", {})
    (state,) = tool_states(brake_host, session_id)
    assert state["status"] == "error", state
    assert open_questions(brake_host, session_id) == []


@pytest.mark.parametrize("arguments", [[], ["--auto"]], ids=["run", "run --auto"])
def test_a_run_without_a_user_does_not_run_it(brake_host, model_server, arguments):
    result = subprocess.run(  # nosec B603 # fixed argv, no shell
        [brake_host["binary"], "run", *arguments, "--format", "json", "-m", "fixture/driver", PROMPT],
        cwd=brake_host["project"],
        env=brake_host["env"],
        capture_output=True,
        text=True,
        timeout=90,
        stdin=subprocess.DEVNULL,
        check=False,
    )
    assert REFUSAL in result.stdout, result.stdout + result.stderr
    assert "libcurl" not in result.stdout, result.stdout
    assert_no_review(brake_host, model_server)


def prepare_terminal(host, session_id):
    cli_config = host["root"] / "config" / "opencode" / "cli.json"
    cli_config.write_text(json.dumps({"plugins": [host["package"]]}))
    return attach_arguments(host["binary"], host, "v2", session_id)


def prompt_and_lines_above(output):
    lines = screen_lines(bytes(output))
    row = next((i for i, line in enumerate(lines) if "Permission required" in line), len(lines))
    return "\n".join(lines[row:]), lines[max(row - 5, 0) : row]


def reason_above_prompt(output, command):
    """Wait for the prompt of `command`, let the screen settle, and return whether the reason is right above it."""
    deadline = time.monotonic() + 10
    while time.monotonic() < deadline and command not in prompt_and_lines_above(output)[0]:
        time.sleep(0.1)
    time.sleep(1)
    prompt, above = prompt_and_lines_above(output)
    assert command in prompt, screen_lines(bytes(output))
    # The toast on the right half of the screen has the reason too.
    return any(REASON in line[:70] for line in above)


@pytest.mark.parametrize("question_first", [False, True], ids=["question second", "question first"])
def test_the_reason_stays_with_its_prompt(brake_host, model_server, question_first):
    """A sub-agent's request is on the screen when the main session, which comes first in the list, raises one."""
    model_server["decision"]["outcome"] = "escalate"
    main = open_session(brake_host)
    child = open_session(brake_host, parentID=main)
    steps = [(prompt_until_asked, COMMAND), (partial(request_permission, decision_outcome="escalate"), "printf *")]
    (ask_first, first), (ask_second, second) = steps if question_first else steps[::-1]
    with terminal(prepare_terminal(brake_host, main), brake_host["env"]) as (output, proc):
        wait_until_rendered(output, proc)
        ask_first(brake_host, child)
        assert reason_above_prompt(output, first) is question_first
        ask_second(brake_host, main)
        assert reason_above_prompt(output, first) is question_first
        (shown,) = open_questions(brake_host, child)
        send(brake_host, f"/api/session/{child}/permission/{shown['id']}/reply", {"decision": "reject"})
        assert reason_above_prompt(output, second) is not question_first


def test_the_terminal_shows_the_whole_command(brake_host, model_server):
    model_server["control"]["command"] = RULES_COMMAND
    session_id = open_session(brake_host, permissions=RULES)
    with terminal(prepare_terminal(brake_host, session_id), brake_host["env"]) as (output, proc):
        wait_until_rendered(output, proc)
        (question,) = prompt_until_asked(brake_host, session_id)
        deadline = time.monotonic() + 10
        lines = []
        while time.monotonic() < deadline:
            lines = screen_lines(bytes(output))
            if any(f"$ {RULES_COMMAND}" in line for line in lines):
                break
            time.sleep(0.1)
        assert any(f"$ {RULES_COMMAND}" in line for line in lines), lines
        send(brake_host, f"/api/session/{session_id}/permission/{question['id']}/reply", {"decision": "reject"})
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and any(
            "Permission required" in line for line in screen_lines(bytes(output))
        ):
            time.sleep(0.1)
        assert not any("Permission required" in line for line in screen_lines(bytes(output)))


def test_the_terminal_offers_no_always(brake_host):
    session_id = open_session(brake_host)
    with terminal(prepare_terminal(brake_host, session_id), brake_host["env"]) as (output, proc):
        wait_until_rendered(output, proc)
        (question,) = prompt_until_asked(brake_host, session_id)
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and b"Allow once" not in output:
            time.sleep(0.1)
        time.sleep(1)
        raw = bytes(output)
        send(brake_host, f"/api/session/{session_id}/permission/{question['id']}/reply", {"decision": "reject"})
        deadline = time.monotonic() + 10
        after = screen_lines(bytes(output))
        while time.monotonic() < deadline and any("Permission required" in line for line in after):
            time.sleep(0.1)
            after = screen_lines(bytes(output))
        raw_after = bytes(output)
    (brake_host["root"] / "brake-question.ansi").write_bytes(raw)
    text = re.sub(r"\x1b\[[0-?]*[ -/]*[@-~]", "", raw.decode("utf-8", errors="replace"))
    assert "Permission required" in text, text[-6000:]
    assert re.search(re.escape(QUESTION_REASON) + r"[\s┃]*△?\s*Permission required", text), text[-6000:]
    assert f"- {COMMAND}" in text, text[-6000:]
    assert "Allow once" in text, text[-6000:]
    assert "Reject" in text, text[-6000:]
    assert "Always allow" not in text, text[-6000:]
    before_screen = screen_lines(raw)
    prompt_row = next(i for i, line in enumerate(before_screen) if "Permission required" in line)
    reason_lines = []
    for line in reversed(before_screen[:prompt_row]):
        if not line.strip():
            break
        if set(line.strip()) == {"┃"}:
            continue
        reason_lines.append(line)
    assert len(reason_lines) >= 2, before_screen
    after_screen = screen_lines(raw_after)
    assert not any("Permission required" in line for line in after_screen), after_screen
    assert all(line not in after_screen for line in reason_lines), after_screen
