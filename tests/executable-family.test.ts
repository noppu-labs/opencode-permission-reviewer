import { expect, test } from "bun:test";
import {
  executableFamily,
  interpreterFamily,
} from "../src/modules/analysis/walk/executable-family.ts";

test.each([
  ["python3.12", "python"],
  ["python3.13t", "python"],
  ["python3", "python"],
  ["pypy3", "python"],
  ["node22", "node"],
  ["ruby3.2", "ruby"],
  ["perl5.38", "perl"],
  ["python2", "python"],
  ["bash", "bash"],
  ["nodejs", "nodejs"],
  ["python3.12-config", "python3.12-config"],
])("interpreterFamily(%s) is %s", (name, family) => {
  expect(interpreterFamily(name)).toBe(family);
});

test.each([
  ["pip3.12", "pip3"],
  ["pytest-3", "pytest"],
  ["py.test-3.1", "py.test"],
  ["py.test-3.11", "py.test"],
  ["python3.12", "python"],
  ["python2", "python"],
  ["pip", "pip"],
  ["pip3", "pip3"],
  ["pytest", "pytest"],
  ["python3.12-config", "python3.12-config"],
  ["bun", "bun"],
  ["rm", "rm"],
])("executableFamily(%s) is %s", (name, family) => {
  expect(executableFamily(name)).toBe(family);
});
