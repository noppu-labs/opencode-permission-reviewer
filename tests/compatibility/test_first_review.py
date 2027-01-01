"""The first review on a real V2 host whose home holds no reviewer config file."""

import json
import os
import time
from pathlib import Path
from typing import Any

import pytest
from hosts import V2_VERSIONS
from test_session_model import create_session, fixture_provider, review_requests, session_data
from test_v2_reviewer import request, send

MARKER = "COMPATIBILITY_EXECUTED"
TRAP = "model-trap"
MODEL_A = "fixture/model-a"
REVIEWER_FILE = Path(".config/opencode/permission-reviewer.jsonc")
AUDIT_FILE = Path(".local/share/opencode/permission-reviewer-audit.jsonl")
PROMPT = f"Use the shell tool exactly once to run: printf {MARKER}"


def default_audit_records(host: dict[str, Any]) -> list[dict[str, Any]]:
    """The records at the path a host uses when the reviewer file sets no other."""
    path = Path(host["env"]["HOME"]) / AUDIT_FILE
    try:
        lines = path.read_text(encoding="utf-8").splitlines()
    except OSError:
        return []
    try:
        return [json.loads(line) for line in lines]
    except json.JSONDecodeError:
        return []


def wait_for_default_audit(host: dict[str, Any]) -> dict[str, Any]:
    deadline = time.monotonic() + 30
    while time.monotonic() < deadline:
        records = default_audit_records(host)
        if records:
            return records[-1]
        time.sleep(0.05)
    pytest.fail(f"No audit record at {Path(host['env']['HOME']) / AUDIT_FILE}")
    return {}


def review_summary(records: list[dict[str, Any]]) -> list[tuple[Any, Any, Any]]:
    """What each record says about the review, short enough to read in a failure."""
    return [(record.get("outcome"), record.get("reviewerModel"), record.get("reason")) for record in records]


def finished_shell_outputs(context: dict[str, Any]) -> list[str]:
    """The text of every finished shell part, which holds the command's output."""
    return [
        "".join(piece.get("text", "") for piece in (part.get("state") or {}).get("content", []))
        for message in context.get("data", [])
        if message.get("type") == "assistant"
        for part in message.get("content", [])
        if part.get("type") == "tool"
        and part.get("name") == "shell"
        and (part.get("state") or {}).get("status") == "completed"
    ]


def wait_for_executed_command(host: dict[str, Any], session_id: str) -> None:
    """Fail unless the allowed command ran and its output reached the session."""
    deadline = time.monotonic() + 20
    context: dict[str, Any] = {}
    while time.monotonic() < deadline:
        context = request(host, f"/api/session/{session_id}/context")
        if any(MARKER in output for output in finished_shell_outputs(context)):
            return
        time.sleep(0.05)
    pytest.fail(f"The reviewed command did not run; context={context}")


def stored_model(host: dict[str, Any], session_id: str) -> str | None:
    """The id of the model the host stores for the session."""
    return (session_data(host, session_id).get("model") or {}).get("id")


@pytest.mark.parametrize("host_version", V2_VERSIONS)
@pytest.mark.parametrize(
    ("session_model", "global_model", "stored_id"),
    [(MODEL_A, "fixture/model-trap", "model-a"), (None, MODEL_A, None)],
    ids=["session-model", "global-model"],
)
def test_first_review_without_a_config_file(
    launch_host, activate_host, model_server, host_version, session_model, global_model, stored_id
):
    binary = os.environ[f"OPENCODE_V2_{host_version.replace('.', '_')}"]
    package = os.environ.get("PLUGIN_PACKAGE_PATH", str(Path(__file__).resolve().parents[2]))
    host = launch_host(
        "v2",
        binary,
        {"plugins": [package]},
        global_config={**fixture_provider(model_server), "model": global_model},
    )
    activate_host(host, "v2")
    home = Path(host["env"]["HOME"])
    assert not (home / REVIEWER_FILE).exists()

    session_id = create_session(host, session_model)
    assert stored_model(host, session_id) == stored_id
    model_server["control"]["scripts"] = {
        "model-a": [
            {
                "tool": "shell",
                "arguments": {
                    "command": f"printf {MARKER}",
                    "description": "Print a marker",
                },
            },
            {"text": "Completed."},
        ]
    }
    send(host, f"/api/session/{session_id}/prompt", {"text": PROMPT})

    record = wait_for_default_audit(host)
    assert record["outcome"] == "allow", review_summary(default_audit_records(host))
    assert record["reviewerModel"] == MODEL_A, review_summary(default_audit_records(host))
    wait_for_executed_command(host, session_id)

    records = default_audit_records(host)
    assert len(records) == 1, review_summary(records)
    calls = model_server["calls"]
    assert [call.get("model") for call in review_requests(model_server)] == ["model-a"], calls
    assert not [call for call in calls if call.get("model") == TRAP], calls
    assert not (home / REVIEWER_FILE).exists()
