// The command a V2 shell action runs when its input is the exact {code, language} shell payload.
const SHELL_LANGUAGES = new Set(["shell", "bash", "sh", "zsh"]);

/** Only the exact {code, language} shape of a shell action names a command; for any other shape `code` is not read as one. */
export function shellCodeCommand(
  action: string,
  exactInput: Record<string, unknown> | undefined,
): string | undefined {
  if (action !== "shell" || exactInput === undefined) return undefined;
  const keys = Object.keys(exactInput);
  if (keys.length !== 2 || !keys.includes("code") || !keys.includes("language"))
    return undefined;
  const { code, language } = exactInput;
  if (typeof code !== "string" || code.trim().length === 0) return undefined;
  if (typeof language !== "string" || !SHELL_LANGUAGES.has(language))
    return undefined;
  return code;
}

/** A shell input that carries `code` but is not the exact shape: what runs is unknown, so no command is named for it. */
export function isShellCodeNearMiss(
  action: string,
  exactInput: Record<string, unknown> | undefined,
): boolean {
  return (
    action === "shell" &&
    exactInput !== undefined &&
    Object.hasOwn(exactInput, "code") &&
    shellCodeCommand(action, exactInput) === undefined
  );
}
