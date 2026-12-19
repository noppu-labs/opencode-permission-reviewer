// Maps versioned executable names (python3.12, pip3.12, pytest-3) to the family they belong to.

const PYPY = /^pypy(?=\d|$)/;
const VERSIONED_INTERPRETER =
  /^(python|node|ruby|perl|php|lua|tclsh|wish)\d+(\.\d+)*t?$/;
const VERSIONED_PIP = /^pip3?(\.\d+)+$/;
const VERSIONED_PYTEST = /^(pytest|py\.test)-\d+(\.\d+)*$/;

/** The interpreter family behind a name: `python3.12` and `pypy3` are `python`, `node22` is `node`. */
export function interpreterFamily(name: string): string {
  return name.replace(PYPY, "python").replace(VERSIONED_INTERPRETER, "$1");
}

/** The executable family behind a name: an interpreter family, with `pip3.12` read as `pip3` and `pytest-3` as `pytest`. */
export function executableFamily(name: string): string {
  const family = interpreterFamily(name);
  if (VERSIONED_PIP.test(family)) return "pip3";
  return family.replace(VERSIONED_PYTEST, "$1");
}
