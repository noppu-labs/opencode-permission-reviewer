# Security policy

## Reporting a vulnerability

Report suspected vulnerabilities privately through
[GitHub private vulnerability reporting](https://github.com/noppu-labs/opencode-permission-reviewer/security/advisories/new);
please don't open a public issue. Include as much of this as you can:

- a minimal reproduction: the command and the permission policy that trigger it
- the plugin version (`version` in `package.json`) and the OpenCode version you run
- the safety outcome you expected and the one you got

You can expect an initial response within a week.

## Disclosure policy

The project follows coordinated disclosure. A report stays private while it is assessed and fixed.
Once a fixed version is released, the project publishes the vulnerability as a
[GitHub security advisory](https://github.com/noppu-labs/opencode-permission-reviewer/security/advisories)
on this repository, with the affected versions, how to tell whether you are affected, and the
version that fixes it.

## Scope

The plugin approves or denies AI-agent actions on your behalf, so most security bugs are cases
where it approves something it should not. In scope:

- An automatic approval that breaks one of the deterministic invariants in
  [docs/SAFETY.md](SAFETY.md), such as approving an action the reviewer classified as
  critical, or approving after a reviewer failure. An approval by the `escalationReviewer` you
  configured, which reviews the request when System One fails, is not such a case.
- Project or inline configuration that weakens trusted global settings (see the trust rules in
  [docs/CONFIGURATION.md](CONFIGURATION.md)).
- The reviewer session gaining tools, MCP servers, or repository instructions.
- Credentials leaking into reviewer evidence, the audit log, or the TUI.
- The release pipeline: npm publishing, provenance, the GitHub attestation, checksums, and the SBOM.

A reviewer model that misjudges an action's risk is a known limit of the design, not a
vulnerability on its own. The plugin checks a decision's consistency, not its semantic
correctness. Other plugins loaded into the same OpenCode host can also override its decisions. On
OpenCode 2 this plugin also answers questions another plugin raised; see
[Questions from other plugins](CONFIGURATION.md#questions-from-other-plugins-opencode-2).
[docs/SAFETY.md](SAFETY.md) covers the threat model.

This project began as a fork of
[warc0s/opencode-permission-reviewer](https://github.com/warc0s/opencode-permission-reviewer)
and is now developed independently. If an issue also affects that project, report it there as
well.

## Verifying releases

Each release is published to npm with [provenance](https://docs.npmjs.com/generating-provenance-statements),
and its GitHub Release carries the package tarball, SHA-256 checksums, and a CycloneDX SBOM. To
check the registry signatures and provenance attestations of a copy installed with `npm install`
or `npm ci` (npm 8.15.0 or later), run this in the installing project:

```sh
npm audit signatures
```

From 3.10.1, each release's tarball also has a GitHub build provenance attestation, and its Sigstore
bundle (`.intoto.jsonl`) is attached to the GitHub Release. To check a tarball downloaded from the
release, run:

```sh
gh attestation verify noppu-labs-opencode-permission-reviewer-*.tgz --repo noppu-labs/opencode-permission-reviewer
```

The provenance of a release made by this workflow at the tag (automatic, a pushed tag, or a retry
dispatched with `--ref vX.Y.Z`) records the `vX.Y.Z` tag ref (`refs/tags/vX.Y.Z`) and the
`release.yml` workflow, so a verifier that pins the source ref should pin the tag. A dispatch from
another ref records that ref instead.

[docs/SUPPLY-CHAIN.md](SUPPLY-CHAIN.md) describes what the package ships and the known
residual exposure in its dependency tree.
