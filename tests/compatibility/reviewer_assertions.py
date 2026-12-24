"""Assertions over the synthetic model calls made by the reviewer compatibility tests."""

import json


def assert_reviewer_offered_only_its_result_tool(model_server):
    assert model_server["calls"]
    for call in model_server["calls"]:
        assert {tool["function"]["name"] for tool in call.get("tools", [])} <= {"permission_reviewer_result"}


def assert_rejected_decision_explained(model_server):
    calls = [
        call
        for call in model_server["calls"]
        if call.get("model") == "reviewer"
        and any(tool["function"]["name"] == "permission_reviewer_result" for tool in call.get("tools", []))
    ]
    assert len(calls) == 2, calls
    assert "was rejected" not in json.dumps(calls[0]["messages"])
    assert (
        "Your last permission_reviewer_result call was rejected: outcome, risk_level, "
        "user_authorization, scope_alignment, evidence_completeness, rationale, confidence "
        "is missing or invalid. Call it again with every required field."
    ) in json.dumps(calls[1]["messages"])
