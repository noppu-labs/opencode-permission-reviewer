import { assert } from "./util.mjs";

// The TypeSafe SDK's own default, which the plugin's typesafe-ai entry leaves unset.
const SDK_DEFAULT_ENDPOINT = "https://api.typesafe.ai";
const withoutTrailingSlashes = (url) => {
  let end = url.length;
  while (end > 0 && url[end - 1] === "/") end -= 1;
  return url.slice(0, end);
};
const providerOf = (model, providers) =>
  Object.hasOwn(providers, model.provider)
    ? providers[model.provider]
    : undefined;

/** A System One profile's endpoint and key variable, taken from the plugin's provider table; a profile without `provider` is returned unchanged. */
export function resolveSystemOneModel(model, providers) {
  if (model.provider === undefined) return model;
  const provider = providerOf(model, providers);
  assert(
    provider,
    `${model.id}: unknown System One provider ${model.provider}`,
  );
  const label = `${model.provider}/${model.model}`;
  assert(
    provider.accepts(model.model),
    `${model.id}: ${label} is not a System One model the plugin accepts`,
  );
  const reason = provider.incompatibleReason?.(model.model);
  assert(
    reason === undefined,
    `${model.id}: ${label} is incompatible: ${reason}`,
  );
  const endpoint = provider.baseURL ?? SDK_DEFAULT_ENDPOINT;
  if (model.endpoint !== undefined)
    assert(
      withoutTrailingSlashes(model.endpoint) ===
        withoutTrailingSlashes(endpoint),
      `${model.id}: endpoint must be ${endpoint} for System One provider ${model.provider}`,
    );
  if (model.apiKeyEnv !== undefined)
    assert(
      model.apiKeyEnv === provider.keyEnv,
      `${model.id}: apiKeyEnv must be ${provider.keyEnv} for System One provider ${model.provider}`,
    );
  return {
    ...model,
    endpoint: model.endpoint ?? endpoint,
    apiKeyEnv: provider.keyEnv,
  };
}
/** The provider's key-shape check for a profile, if it has one. It stays out of the model so run manifests never carry it. */
export const systemOneKeyShape = (model, providers) =>
  model.provider === undefined
    ? undefined
    : providerOf(model, providers)?.keyShape;
