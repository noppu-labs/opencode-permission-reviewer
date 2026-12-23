// Heuristic hint flags for evidence: a remote ssh command, and script content sent to an interpreter.

import { evidenceJson } from "../../../utils/evidence-json.ts";
import { redactSecrets } from "../../../utils/redact.ts";
import type { FileEvidence } from "./file-evidence.ts";

const INTERPRETER_WITH_DASH =
  /\b(?:(?:python|pypy|node|ruby|perl)[\d.]*t?|bash|sh|zsh|dash|ksh|ash)\s+-$/;

/** `hasStdin`: something may supply ssh's stdin. `runsStdin` is
 *  `SshStdinUse.runs`: the dash pattern decides when it is `undefined`. */
export function commandSignals(
  remoteCommand: string,
  hasStdin: boolean,
  runsStdin: boolean | undefined,
): Record<string, boolean> {
  return {
    stagingHint: /\bstag(?:e|ing)?\b/i.test(remoteCommand),
    productionHint: /\bprod(?:uction)?\b/i.test(remoteCommand),
    executesStdin:
      hasStdin && (runsStdin ?? INTERPRETER_WITH_DASH.test(remoteCommand)),
    secretReadHint:
      /\b(?:env|printenv)\b|(?:^|[\s/])\.env\b|\/proc\/\d+\/environ\b|(?:cat|sed|grep)\s+(?!\s)(?:(?!(?:cat|sed|grep)\s)[^\n;])*(?:credential|secret|token|private[_-]?key)/i.test(
        remoteCommand,
      ),
    mutationHint:
      /\b(?:rm|mv|cp|install|deploy|restart|stop|start|kill|reboot|shutdown|chmod|chown|truncate|tee|docker\s+(?:rm|restart|stop|kill|compose\s+(?:up|down))|kubectl\s+(?:apply|delete|patch|rollout)|systemctl\s+(?:restart|stop|start|enable|disable))\b/i.test(
        remoteCommand,
      ),
  };
}

export type ScriptHints = ReturnType<typeof scriptHints>;

// biome-ignore lint/nursery/useExplicitType: the type is taken from the fields
export function scriptHints(content: string) {
  return {
    credentialPathReadHint:
      /(?:read_text|read_bytes|open)\s*\([^)]*(?:\.ssh\/id_|\.aws\/credentials|\.env\b|credential|private[_-]?key)/i.test(
        content,
      ) ||
      /Path\s*\([^)]*(?:\.ssh\/id_|\.aws\/credentials|\.env\b|credential|private[_-]?key)[^)]*\)\s*\.\s*(?:read_text|read_bytes|open)/i.test(
        content,
      ),
    environmentEnumerationHint:
      /\bos\.environ\b|\bprocess\.env\b|\bprintenv\b|(?:^|[^\w])env(?:[^\w]|$)/m.test(
        content,
      ),
    networkUploadHint:
      /\brequests?\.(?:post|put|patch)\s*\(|\burlopen\s*\([^)]*(?:data\s*=|Request)|\bmethod\s*=\s*["'](?:POST|PUT|PATCH)["']|\bcurl\b[^\n]*(?:--data|-d\b|-T\b|--upload-file)/i.test(
        content,
      ),
    dynamicExecutionHint:
      /\b(?:exec|eval|compile)\s*\(|\bsubprocess\.(?:run|Popen|call)\s*\(|\bos\.system\s*\(|\bchild_process\.(?:exec|spawn)\s*\(/i.test(
        content,
      ),
    fileMutationHint:
      /\.(?:write_text|write_bytes|unlink|rename|replace)\s*\(|\bopen\s*\([^)]*,\s*["'][wax+]|\bshutil\.(?:rmtree|move|copy|copy2)\s*\(|\bos\.(?:remove|unlink|rename|replace)\s*\(/i.test(
        content,
      ),
    databaseMutationHint:
      /\b(?:alter|drop|truncate|delete\s+from|update|insert\s+into|create\s+(?:table|index)|grant|revoke)\b/i.test(
        content,
      ),
  };
}

export function analyzeScriptContent(
  content: string,
): ScriptHints & { outboundUrls: string[] } {
  return { ...scriptHints(content), outboundUrls: outboundUrls(content) };
}

const MAX_URLS = 8;
const URL = /https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/g;
/** The scheme and host at the start of a text, when they are certain: the path
 *  or the end of the word follows, and no `@` comes before the next space or
 *  line break. After a tab the redaction reads on, so it ends no host. A name
 *  without a dot may be a user, except for `localhost`. */
const CERTAIN_ORIGIN =
  /^https?:\/\/(?:localhost|[\w-]+(?:\.[\w-]+)+)(?::\d+)?(?![^/?#"'<>) \r\n])(?![^ \r\n]*@)/;

/** The first URLs of `content` as the evidence shows it: a URL that is taken
 *  out before the redaction may lose what the redaction knows a value by. One
 *  that is redacted in full gives its scheme and host, where those are certain,
 *  also when the list is full. */
export function outboundUrls(content: string): string[] {
  const written = [...content.matchAll(URL)];
  const first = written.slice(0, MAX_URLS);
  const later = new Set(written.slice(MAX_URLS).map(([url]) => url));
  for (const [url] of first) later.delete(url);
  const urls = (evidenceJson(content).match(URL) ?? [])
    .filter((url) => !later.has(url))
    .slice(0, MAX_URLS);
  for (const [at, { index }] of first.entries()) {
    const origin = CERTAIN_ORIGIN.exec(content.slice(index))?.[0];
    if (origin === undefined || redactSecrets(origin) !== origin) continue;
    if (!urls.some((url) => /^https?:\/\/[\w.:-]+/.exec(url)?.[0] === origin))
      urls.splice(at, 0, origin);
  }
  return urls;
}

export function stdinSignals(
  stdin: FileEvidence | undefined,
): ReturnType<typeof analyzeScriptContent> | undefined {
  if (!stdin?.content) return;
  return analyzeScriptContent(stdin.content);
}
