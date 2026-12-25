import {
  chmod,
  cp,
  mkdir,
  mkdtemp,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";
import { REPO, VERSIONS_DIR } from "./git-repo.ts";

async function makeWritable(path: string): Promise<void> {
  await chmod(path, 0o755);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) await makeWritable(child);
    else if (entry.isFile()) await chmod(child, 0o644);
  }
}

export async function makeThrowingVersion(
  marker: string,
): Promise<{ root: string; cleanup: () => Promise<void> }> {
  await mkdir(VERSIONS_DIR, { recursive: true });
  const root = await mkdtemp(join(VERSIONS_DIR, "throw-"));
  try {
    await cp(join(REPO, "src"), join(root, "src"), { recursive: true });
    await makeWritable(join(root, "src"));
    await cp(join(REPO, "package.json"), join(root, "package.json"));
    await chmod(join(root, "package.json"), 0o644);
    const engine = `export async function evaluateReview(request: { metadata: { command?: unknown } }) {
  if (request.metadata.command === ${JSON.stringify(marker)}) {
    throw new TypeError("failed " + JSON.stringify(request.metadata.command));
  }
  if (request.metadata.command === "OWN_ERROR_ROW") {
    return { kind: "escalate", reason: "stub ask", decisionSource: "deterministic-policy" };
  }
  return { kind: "deny", reason: "Emergency brake: command exceeded the static analysis budget (stub)", decisionSource: "emergency-brake" };
}
`;
    await writeFile(
      join(root, "src/modules/review/services/review-engine.ts"),
      engine,
    );
  } catch (error) {
    await rm(root, { recursive: true, force: true });
    throw error;
  }
  return {
    root,
    cleanup: () => rm(root, { recursive: true, force: true }),
  };
}
