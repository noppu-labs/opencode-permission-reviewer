// Assertions on write scope that hold wherever the OS temp directory lives.

import { expect } from "bun:test";

interface Flag {
  value: unknown;
}

export interface WriteEffectsLike {
  workspaceWrite: Flag;
  externalWrite: Flag;
  temporaryWrite: Flag;
}

/**
 * The write lands outside the workspace. A fixture under the OS temp directory is classified as
 * a temporary write on Linux (`/tmp`) and as external on macOS (`/var/folders`, `/private/tmp`),
 * so either counts; it is never a workspace write and never left unresolved.
 */
export function expectLeavesWorkspace(effects: WriteEffectsLike): void {
  expect(effects.workspaceWrite.value).not.toBe(true);
  expect(
    effects.externalWrite.value === true ||
      effects.temporaryWrite.value === true,
  ).toBe(true);
}
