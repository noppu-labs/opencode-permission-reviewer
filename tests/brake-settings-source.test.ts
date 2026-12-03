import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  mkdtempSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEFAULT_EMERGENCY_BRAKE } from "../src/kernel/emergency-brake-settings.ts";
import { createBrakeSettingsSource } from "../src/modules/config/services/brake-settings-source.ts";
import {
  type ConfigLayer,
  readConfigLayer,
} from "../src/modules/config/services/layer-read.ts";

let directory: string;
let path: string;
let reads: number;

const counting = (path: string): ConfigLayer => {
  reads++;
  return readConfigLayer(path);
};

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "brake-settings-source-"));
  path = join(directory, "config.jsonc");
  reads = 0;
});

afterEach(() => {
  rmSync(directory, { recursive: true, force: true });
});

test("the first call reads and an unchanged file is served from the cache", () => {
  writeFileSync(path, '{ "emergencyBrake": { "enabled": false } }');
  const source = createBrakeSettingsSource(path, counting);
  expect(source.current().enabled).toBe(false);
  expect(reads).toBe(1);
  expect(source.current().enabled).toBe(false);
  expect(reads).toBe(1);
});

test("a rewritten file with a new mtime is read again", () => {
  writeFileSync(path, '{ "emergencyBrake": { "rules": {} } }');
  const source = createBrakeSettingsSource(path, counting);
  expect(source.current().rules.credentialExport).toBe(true);
  writeFileSync(
    path,
    '{ "emergencyBrake": { "rules": { "credentialExport": false } } }',
  );
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  expect(source.current().rules.credentialExport).toBe(false);
  expect(reads).toBe(2);
});

test("an atomic replacement with the same size and mtime is read again", () => {
  const before = '{ "emergencyBrake": { "enabled": true  } }';
  const after = '{ "emergencyBrake": { "enabled": false } }';
  writeFileSync(path, before);
  const source = createBrakeSettingsSource(path, counting);
  expect(source.current().enabled).toBe(true);
  const { mtime } = statSync(path);
  const replacement = join(directory, "config.jsonc.tmp");
  writeFileSync(replacement, after);
  utimesSync(replacement, mtime, mtime);
  renameSync(replacement, path);
  expect(statSync(path).size).toBe(before.length);
  expect(source.current().enabled).toBe(false);
  expect(reads).toBe(2);
});

test("a malformed file gives the defaults", () => {
  writeFileSync(path, '{ "emergencyBrake": { "enabled": false } }');
  const source = createBrakeSettingsSource(path, counting);
  expect(source.current().enabled).toBe(false);
  writeFileSync(path, "{ bad");
  utimesSync(path, new Date(), new Date(Date.now() + 5000));
  expect(source.current()).toEqual(DEFAULT_EMERGENCY_BRAKE);
});

test("a deleted file gives the defaults, and a missing one never throws", () => {
  writeFileSync(path, '{ "emergencyBrake": { "enabled": false } }');
  const source = createBrakeSettingsSource(path, counting);
  expect(source.current().enabled).toBe(false);
  rmSync(path);
  expect(source.current()).toEqual(DEFAULT_EMERGENCY_BRAKE);
  expect(source.current()).toEqual(DEFAULT_EMERGENCY_BRAKE);
  expect(reads).toBe(2);
});

test("a file absent from the start gives the defaults", () => {
  const source = createBrakeSettingsSource(path, counting);
  expect(source.current()).toEqual(DEFAULT_EMERGENCY_BRAKE);
});
