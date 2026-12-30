// Model list reads and package lookup for the V2 review: one request shape,
// one lookup of the model in the list, and the package that names its API.
import { splitModel } from "../../../modules/config/services/reviewer-model.ts";
import { modelLookupTimeoutMs } from "../../../modules/review/services/model-window.ts";
import type { ReviewAttempt } from "../../../modules/review/services/review-attempt.ts";
import { isRecord } from "../../../utils/is-record.ts";
import type { V2HostApi } from "./host-api.ts";
import { withAbort } from "./with-abort.ts";

export type ModelCatalog = Awaited<ReturnType<V2HostApi["model"]["list"]>>;

type CatalogModel = ModelCatalog["data"][number];
/** The other fields are unread host data, so they stay unknown. */
export type ListedModel = Pick<CatalogModel, "id" | "providerID"> & {
  readonly [K in Exclude<keyof CatalogModel, "id" | "providerID">]?: unknown;
};
type CatalogModelLookup =
  | { readonly listed: false }
  | { readonly listed: true; readonly model: ListedModel };

/** Bounds a model lookup by its own limit and the review's remaining time. */
export function modelLookupSignal(
  attempt: Pick<ReviewAttempt, "signal" | "remainingMs">,
): AbortSignal {
  const timeout = AbortSignal.timeout(modelLookupTimeoutMs(attempt));
  return AbortSignal.any([attempt.signal, timeout]);
}

export function modelListRequest(
  client: V2HostApi,
  directory: string,
  signal: AbortSignal,
): Promise<ModelCatalog> {
  return client.model.list({ location: { directory } }, { signal });
}

/** A usable list without the model is `{ listed: false }`; no usable list is
 *  unknown (`undefined`). */
export function findCatalogModel(
  catalog: unknown,
  providerID: string,
  modelID: string,
): CatalogModelLookup | undefined {
  if (!isRecord(catalog) || !Array.isArray(catalog.data)) return undefined;
  const model = catalog.data.find(
    (entry): entry is ListedModel =>
      isRecord(entry) &&
      entry.providerID === providerID &&
      entry.id === modelID,
  );
  return model === undefined ? { listed: false } : { listed: true, model };
}

function packageText(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

/** The package of the model that ran the review, bounded by its own limit and
 *  the review's remaining time. Any failure answers undefined. */
export async function lookupModelPackage(
  client: V2HostApi,
  attempt: Pick<ReviewAttempt, "signal" | "remainingMs">,
  model: string,
  directory: string,
): Promise<string | undefined> {
  const { providerID, modelID } = splitModel(model);
  const signal = modelLookupSignal(attempt);
  try {
    const catalog = await withAbort(
      modelListRequest(client, directory, signal),
      signal,
    );
    const found = findCatalogModel(catalog, providerID, modelID);
    if (found === undefined || !found.listed) return undefined;
    const own = packageText(found.model.package);
    if (own !== undefined) return own;
    const provider: unknown = await withAbort(
      client.provider.get({ providerID, location: { directory } }, { signal }),
      signal,
    );
    if (!isRecord(provider)) return undefined;
    return packageText(
      isRecord(provider.data) ? provider.data.package : undefined,
    );
  } catch {
    return undefined;
  }
}
