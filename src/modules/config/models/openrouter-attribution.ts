// Attribution headers for requests to OpenRouter, so its app page can name this
// plugin. The URL decides: only the exact https://openrouter.ai origin gets them.
const OPENROUTER_ATTRIBUTION: Readonly<Record<string, string>> = Object.freeze({
  "HTTP-Referer": "https://github.com/noppu-labs/opencode-permission-reviewer",
  "X-OpenRouter-Title": "Noppu Permission Reviewer",
  "X-OpenRouter-Categories": "security",
});

export const openRouterHeaders = (
  url: string,
): Readonly<Record<string, string>> => {
  try {
    return new URL(url).origin === "https://openrouter.ai"
      ? OPENROUTER_ATTRIBUTION
      : {};
  } catch {
    return {};
  }
};
