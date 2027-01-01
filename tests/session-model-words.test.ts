import { describe, expect, test } from "bun:test";
import type { PanelSettings } from "../src/modules/config/models/panel-keys.ts";
import { SECTIONS } from "../src/ui/permissions-menu-section-list.ts";
import {
  type RowSpec,
  rowTitle,
  type StoredPanel,
} from "../src/ui/permissions-menu-sections.ts";
import { shortWarning } from "../src/ui/short-warning.ts";

function reviewerRow(key: string): RowSpec {
  const reviewer = SECTIONS.find((section) => section.id === "reviewer");
  const row = reviewer?.rows.find((item) => item.key === key);
  if (row === undefined) throw new Error(`missing reviewer row ${key}`);
  return row;
}

const stored = (settings: PanelSettings): StoredPanel => ({
  status: "ok",
  settings,
});

describe("session words in the settings menu", () => {
  test("the model row says session follows the main session", () => {
    const model = reviewerRow("model");
    expect(model.hint).toBe("provider/model, or session");
    expect(model.detail).toBe(
      "provider/model that reviews each permission request, or session for the model of the main session",
    );
  });

  test("the variant row says when session uses a variant", () => {
    expect(reviewerRow("variant").detail).toBe(
      "the reviewer model's variant, such as medium; with session, a variant is used only when the model has it",
    );
  });

  test("the model row with session fits 77 cells", () => {
    const model = reviewerRow("model");
    const title = rowTitle(
      model,
      { model: "session" },
      stored({ model: "session" }),
    );
    expect(title.length + 1 + (model.hint?.length ?? 0)).toBeLessThanOrEqual(
      77,
    );
  });

  test("only the whole model value session is spelled out", () => {
    expect(
      rowTitle(
        reviewerRow("model"),
        { model: "acme/session" },
        stored({ model: "acme/session" }),
      ),
    ).toBe("Reviewer model  acme/session");
    expect(
      rowTitle(
        reviewerRow("variant"),
        { variant: "session" },
        stored({ variant: "session" }),
      ),
    ).toBe("Reasoning variant  session");
    expect(
      rowTitle(
        reviewerRow("escalationReviewerModel"),
        { escalationReviewerModel: "session" },
        stored({ escalationReviewerModel: "session" }),
      ),
    ).toBe("Escalation reviewer model  session");
  });
});

describe("session words in the sidebar", () => {
  test("the sidebar warning names the session's model in words", () => {
    expect(shortWarning("session has not been benchmarked as a reviewer")).toBe(
      "the session's model not benchmarked",
    );
    expect(
      shortWarning("acme/session is known to reject the reviewer's request"),
    ).toBe("session is incompatible");
  });
});
