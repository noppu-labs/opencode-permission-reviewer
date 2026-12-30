import { expect, test } from "bun:test";
import { openRouterHeaders } from "../src/modules/config/models/openrouter-attribution.ts";

test("returns the attribution headers for the openrouter.ai origin", () => {
  expect(openRouterHeaders("https://openrouter.ai/api/v1/systemone")).toEqual({
    "HTTP-Referer":
      "https://github.com/noppu-labs/opencode-permission-reviewer",
    "X-OpenRouter-Title": "Noppu Permission Reviewer",
    "X-OpenRouter-Categories": "security",
  });
});

test.each([
  "http://openrouter.ai/api",
  "https://openrouter.ai:8443/api",
  "https://eu.openrouter.ai/api",
  "https://openrouter.ai.example.com/api",
  "https://example.com/https://openrouter.ai",
  "https://gateway.example.com/v1",
  "not a url",
  "",
])("returns no headers for %p", (url) => {
  expect(openRouterHeaders(url)).toEqual({});
});
