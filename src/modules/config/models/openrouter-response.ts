// Which returned model names OpenRouter may answer a requested model ID with.

export const OPENROUTER_ROUTING_SUFFIX = /:[a-z0-9-]+$/;
const OPENROUTER_ALIAS = /^~(.+)-latest$/;

export const escapeRegExp = (value: string): string =>
  value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// A release puts its version after any part of the family name: `d1-ultra` is
// answered by `d1.3-ultra`, `guardian-decider` by `guardian-1-decider`.
const RELEASE_VERSION = "(?:\\.\\d+)*(?:-v?\\d+(?:\\.\\d+)*)?";
const aliasPattern = (alias: string): RegExp => {
  const nameStart = alias.indexOf("/") + 1;
  const name = alias
    .slice(nameStart)
    .split("-")
    .map(escapeRegExp)
    .join(`${RELEASE_VERSION}-`);
  return new RegExp(
    `^${escapeRegExp(alias.slice(0, nameStart))}${name}(?:$|[-.])`,
  );
};

// OpenRouter answers with the dated canonical slug, and an alias with the
// slug of whichever release it points at.
export const openRouterAcceptsResponse = (
  modelID: string,
  returned: string,
): boolean => {
  const base = modelID.replace(OPENROUTER_ROUTING_SUFFIX, "");
  const alias = OPENROUTER_ALIAS.exec(base)?.[1];
  if (alias !== undefined) return aliasPattern(alias).test(returned);
  return (
    returned === base ||
    new RegExp(`^${escapeRegExp(base)}-\\d{8}$`).test(returned)
  );
};
