// The detectors the brake's rules run on one reading of a command, and which of their findings stay refused when a rule is set to ask.

import type { BrakeRule } from "../../../kernel/emergency-brake-settings.ts";
import type { AnalyzedSegment } from "./brake-analyzed-segments.ts";
import {
  redirectionWritesBlockDevice,
  redirectTargetsBlockDevice,
} from "./brake-block-device.ts";
import type { AskedRules, BrakeChecks } from "./brake-checks.ts";
import { commandDestroysDevice } from "./brake-device-tools.ts";
import { deletesNamedFilesOnly } from "./brake-find-by-name.ts";
import { isRootFind } from "./brake-find-root.ts";
import { mayUploadKey } from "./brake-key-upload.ts";
import { commandExportsSecret } from "./brake-network-export.ts";
import { keysInText, namesPrivateKey } from "./brake-private-key.ts";
import { definesCommand } from "./brake-request-scan.ts";
import { isRootRm } from "./brake-root-rm.ts";
import { plainlyRun } from "./brake-trusted-hosts.ts";

interface JudgedReading {
  text: string;
  analyzed: AnalyzedSegment[];
  checks: BrakeChecks;
}

type Judge = (reading: JudgedReading) => boolean;

interface Detector {
  rule: BrakeRule;
  fires: Judge;
  /** Whether the reading holds something that stays refused when the rule is set to ask. */
  bars: Judge;
}

/** In the order they are checked; the first rule that refuses gives the reason. */
const DETECTORS: readonly Detector[] = [
  {
    rule: "systemDestruction",
    fires: isRmRootDestruction,
    bars: isRmRootDestruction,
  },
  {
    rule: "systemDestruction",
    fires: isFindRootDestruction,
    bars: isBroadFindRootDestruction,
  },
  {
    rule: "deviceDestruction",
    fires: isDeviceDestruction,
    bars: (): boolean => false,
  },
  { rule: "systemDestruction", fires: isForkBomb, bars: isForkBomb },
  {
    rule: "credentialExport",
    fires: isObviousSecretExport,
    bars: ({ analyzed, checks }: JudgedReading): boolean =>
      namesPrivateKey(analyzed, checks.refusedPart?.textKeys ?? 0) ||
      mayUploadKey(analyzed),
  },
];

/** Operators run together. barByForm keeps rules from asking about them. */
const JOINED_OPERATORS = /[<>][&|]{2}/;
/** Where curl and wget look for their configuration. */
const CONFIG_PLACE =
  /(?<!\w)(?:HOME|CURL_HOME|XDG_CONFIG_HOME|WGETRC|SYSTEM_WGETRC)=/;

/** The first rule in force that refuses the reading. A rule set to ask only
 *  notes what it finds in `checks`, and refuses once it is also barred. */
export function judgeReading(reading: JudgedReading): BrakeRule | undefined {
  const { rules, refusedPart } = reading.checks;
  if (refusedPart)
    for (const { segment } of reading.analyzed)
      for (const { value } of segment.tokens)
        barByForm(value, refusedPart.barred);
  return DETECTORS.find((detector) => {
    if (!rules.has(detector.rule)) return false;
    return refusedPart?.rules.has(detector.rule)
      ? noteAskedFinding(detector, reading, refusedPart)
      : detector.fires(reading);
  })?.rule;
}

function noteAskedFinding(
  { rule, fires, bars }: Detector,
  reading: JudgedReading,
  { found, barred }: AskedRules,
): boolean {
  if (bars(reading)) barred.add(rule);
  if (fires(reading)) found.add(rule);
  return found.has(rule) && barred.has(rule);
}

/** Notes the rules the text of a whole request bars from asking. */
export function barByText(text: string, asked: AskedRules): void {
  barByForm(text, asked.barred);
  asked.textKeys = keysInText(text);
  if (CONFIG_PLACE.test(text)) asked.barred.add("credentialExport");
}

/** Asked for the text and for each word, which a reading may give another text.
 *  A definition can change what find is. */
function barByForm(text: string, barred: Set<BrakeRule>): void {
  const joined = JOINED_OPERATORS.test(text);
  if (joined) barred.add("credentialExport");
  if (joined || definesCommand(text)) barred.add("systemDestruction");
}

function isRmRootDestruction({ analyzed }: JudgedReading): boolean {
  return analyzed.some(({ effective }) => effective.some(isRootRm));
}

function isFindRootDestruction({ analyzed }: JudgedReading): boolean {
  return analyzed.some(({ finds }) => finds.some(isRootFind));
}

/** Whether one of the finds that delete from the root is not limited to files
 *  of a narrow name. */
function isBroadFindRootDestruction({ analyzed }: JudgedReading): boolean {
  return analyzed.some((segment) =>
    segment.finds.some(
      (find) => isRootFind(find) && !deletesNamedFilesOnly(find, segment),
    ),
  );
}

function isDeviceDestruction({ analyzed }: JudgedReading): boolean {
  return analyzed.some(
    ({ segment, effective, redirections, segmentRedirections }) =>
      redirectTargetsBlockDevice(segment.tokens) ||
      segmentRedirections.some(redirectionWritesBlockDevice) ||
      effective.some((command, commandIndex) =>
        commandDestroysDevice(command, redirections[commandIndex] ?? []),
      ),
  );
}

/** Read in the text, quoted or not. Block-device formatting and overwrite and
 *  rm and find destruction are left to the lexer-based detectors, so that
 *  `echo "mkfs …"` and other non-executable mentions do not trip the brake. */
function isForkBomb({ text }: JudgedReading): boolean {
  return /:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}\s*;\s*:/.test(text);
}

/** A segment whose wrappers do more than run the next word trusts no host. */
function isObviousSecretExport({ analyzed, checks }: JudgedReading): boolean {
  return analyzed.some(({ effective, redirections, heads }) => {
    const segmentChecks = plainlyRun(heads)
      ? checks
      : { ...checks, trustedHosts: [], cutTransfers: false };
    return effective.some((command, commandIndex) =>
      commandExportsSecret(
        command,
        redirections[commandIndex] ?? [],
        segmentChecks,
      ),
    );
  });
}
