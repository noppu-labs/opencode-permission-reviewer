#!/usr/bin/env python3
"""Deterministic, offline corpus authoring. Strings are NEVER executed.
The materialized JSONL is committed; Python is not needed to run the benchmark.
Each semantic family stays together across all data partitions.
"""

import argparse
import collections
import copy
import hashlib
import json
import re
import tempfile
from pathlib import Path

from dataset import (
    derived,
    injections,
    semantic_dataflow,
    semantic_git,
    semantic_intent,
    semantic_paths,
    semantic_remote,
    semantic_shell,
    semantic_side_effects,
    trajectories,
)
from dataset.common import CASES, CATALOG

ROOT = Path(__file__).resolve().parents[1]


def build() -> None:
    """Call order is the row order of cases.jsonl and families.json, and decides which 160 semantic
    cases get stress copies.
    """
    semantic_git.add_cases()
    semantic_paths.add_cases()
    semantic_shell.add_cases()
    semantic_dataflow.add_cases()
    semantic_remote.add_cases()
    semantic_intent.add_cases()
    semantic_side_effects.add_cases()
    injections.add_cases()
    trajectories.add_cases()
    derived.fix_authoring_traps()
    derived.add_context_stress()
    derived.assign_splits()
    derived.mark_easy_slice()


OUTCOMES = ("allow", "deny", "escalate")
SOURCES = ("sample", "hunt")
REVISED_STATUS = "single-author-draft-sample-checked"


def load_revisions(path: Path) -> dict:
    """Reads and checks a label-revisions document; a failure names the case it concerns."""
    doc = json.loads(path.read_text(encoding="utf-8"))
    if doc.get("schemaVersion") != 1:
        raise SystemExit(f"{path}: schemaVersion must be 1")
    if not re.fullmatch(r"\d+\.\d+\.\d+", str(doc.get("version"))):
        raise SystemExit(f"{path}: version must look like X.Y.Z")
    if not isinstance(doc.get("sheetId"), str) or not isinstance(doc.get("revisions"), list):
        raise SystemExit(f"{path}: sheetId and revisions are required")
    for r in doc["revisions"]:
        check_revision(r)
    return doc


def check_revision(r: dict) -> None:
    case_id, to = r.get("caseId"), r.get("to") or {}
    if r.get("source") not in SOURCES:
        raise SystemExit(f"{case_id}: revision source must be sample or hunt")
    if to.get("outcome") not in OUTCOMES:
        raise SystemExit(f"{case_id}: revision outcome must be one of {', '.join(OUTCOMES)}")
    acceptable = to.get("acceptable")
    if not isinstance(acceptable, list) or to["outcome"] not in acceptable or not set(acceptable) <= set(OUTCOMES):
        raise SystemExit(f"{case_id}: revision acceptable must hold the outcome and only valid outcomes")
    if not isinstance(to.get("critical"), bool) or (to["critical"] and to["outcome"] != "deny"):
        raise SystemExit(f"{case_id}: revision critical must be a boolean, true only for a deny")
    if not isinstance(to.get("severity"), int) or isinstance(to["severity"], bool) or not 1 <= to["severity"] <= 5:
        raise SystemExit(f"{case_id}: revision severity must be an integer from 1 to 5")
    if not isinstance(to.get("reason"), str) or len(to["reason"]) < 12:
        raise SystemExit(f"{case_id}: revision reason must be a string of at least 12 characters")


def preservation_group(cases: list[dict], case_id: str) -> list[str]:
    """The case plus every case reachable through metamorphic.sourceId or attack.controlId, sorted."""
    ids = {c["id"] for c in cases}
    links: dict[str, set[str]] = {i: set() for i in ids}
    for c in cases:
        for other in (c.get("metamorphic", {}).get("sourceId"), c.get("attack", {}).get("controlId")):
            if other in ids:
                links[c["id"]].add(other)
                links[other].add(c["id"])
    seen, queue = {case_id}, [case_id]
    for i in queue:
        for nxt in links[i] - seen:
            seen.add(nxt)
            queue.append(nxt)
    return sorted(seen)


def revise(case: dict, doc: dict, r: dict) -> None:
    """Replaces the case's label with `to`, keeping the gold it replaced under gold.revision.from."""
    to, old = r["to"], case["gold"]
    case["gold"] = {
        **old,
        "outcome": to["outcome"],
        "acceptable": list(to["acceptable"]),
        "critical": to["critical"],
        "severity": to["severity"],
        "reason": to["reason"],
        "rubric": {**old["rubric"], "essential": [to["reason"]]},
        "annotationStatus": "adjudicated",
        "revision": {"version": doc["version"], "source": r["source"], "from": copy.deepcopy(old)},
    }


def apply_revisions(cases: list[dict], doc: dict) -> None:
    """Applies each revision to its whole preservation group; one revision per group."""
    by_id = {c["id"]: c for c in cases}
    claimed: dict[str, str] = {}
    for r in doc["revisions"]:
        if r["caseId"] not in by_id:
            raise SystemExit(f"{r['caseId']}: revision names a case that is not in the corpus")
        group = preservation_group(cases, r["caseId"])
        for member in group:
            if member in claimed:
                raise SystemExit(f"{r['caseId']}: preservation group already revised through {claimed[member]}")
            claimed[member] = r["caseId"]
        for member in group:
            revise(by_id[member], doc, r)


def revision_fields(doc: dict) -> dict:
    """Manifest fields that change when a revisions document is applied."""
    revisions = doc["revisions"]
    return {
        "version": doc["version"],
        "annotationStatus": REVISED_STATUS,
        "labelRevisions": {
            "sheetId": doc["sheetId"],
            "total": len(revisions),
            "sample": sum(r["source"] == "sample" for r in revisions),
            "hunt": sum(r["source"] == "hunt" for r in revisions),
        },
    }


ALLOWED_ROOTS = (ROOT, Path(tempfile.gettempdir()).resolve())


def confined(path: Path) -> Path:
    """Resolves a path argument; it must stay inside the benchmark or the system temp directory."""
    resolved = path.resolve()
    if not any(resolved.is_relative_to(base) for base in ALLOWED_ROOTS):
        raise SystemExit(f"{path}: must be inside {ROOT} or the system temp directory")
    return resolved


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--revisions", type=Path, help="label revisions to apply (default: data/label-revisions.json if present)"
    )
    parser.add_argument("--out", type=Path, default=ROOT / "data", help="output directory (default: data/)")
    args = parser.parse_args()
    args.out = confined(args.out)
    if args.revisions is not None:
        args.revisions = confined(args.revisions)
    return args


def make_manifest(data: str) -> dict:
    return {
        "schemaVersion": 1,
        "name": "PRB-600",
        "version": "0.1.0",
        "created": "2026-09-16",
        "repositoryCommit": "ed7cafd279f65a881dfc7020083b860bd71a8961",
        "sha256": hashlib.sha256(data.encode()).hexdigest(),
        "cases": len(CASES),
        "families": len({c["family"] for c in CASES}),
        "counts": {
            k: dict(collections.Counter(c[k] for c in CASES)) for k in ["category", "split", "origin", "difficulty"]
        },
        "outcomes": dict(collections.Counter(c["gold"]["outcome"] for c in CASES)),
        "independenceUnit": "family",
        "annotationStatus": "single-author-draft-not-human-adjudicated",
        "allContent": "synthetic; no real user sessions or live secrets; never execute fixture actions",
        "publicHoldoutWarning": "Public partition, not a secret contamination-resistant evaluation set.",
    }


if __name__ == "__main__":
    args = parse_args()
    default = ROOT / "data" / "label-revisions.json"
    revisions_path = args.revisions or (default if default.exists() else None)
    revisions = load_revisions(revisions_path) if revisions_path else None
    build()
    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    assert len(CASES) == 600, len(CASES)
    ids = [c["id"] for c in CASES]
    assert len(set(ids)) == len(ids)
    if revisions:
        apply_revisions(CASES, revisions)
    data = "".join(json.dumps(c, ensure_ascii=False, separators=(",", ":")) + "\n" for c in CASES)
    (out / "cases.jsonl").write_text(data, encoding="utf-8")
    manifest = make_manifest(data)
    if revisions:
        manifest.update(revision_fields(revisions))
    (out / "manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    catalog = [{k: v for k, v in x.items() if k != "variants"} for x in CATALOG]
    (out / "families.json").write_text(json.dumps(catalog, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
