// The wording and metadata key of the plugin's own questions: the emergency
// brake's, a session change's and another plugin's.
export interface QuestionTexts {
  /** The metadata key that holds the question's ID. */
  readonly key: "brakeQuestion" | "sessionQuestion" | "pluginQuestion";
  readonly notApproved: string;
  readonly refusedByRules: string;
  readonly unanswered: string;
  readonly closed: string;
  readonly otherQuestion: string;
  /** Logged when the host cannot be told that the question is closed. */
  readonly notClosed: string;
}

export const BRAKE_TEXTS: QuestionTexts = {
  key: "brakeQuestion",
  notApproved: "This command was not approved. Do not try it in another form.",
  refusedByRules:
    "OpenCode's own permission rules refused the question about this command, so nobody was asked. Do not try it in another form.",
  unanswered:
    "Nobody answered the question about this command within 30 minutes.",
  closed:
    "The question about this command was closed before anyone answered it.",
  otherQuestion:
    "This request carries the ID of another question of the emergency brake, so it was refused.",
  notClosed: "An emergency brake question could not be closed",
};

export const SESSION_TEXTS: QuestionTexts = {
  key: "sessionQuestion",
  notApproved: "This request was not approved. Do not try it in another form.",
  refusedByRules:
    "OpenCode's own permission rules refused the question about this request, so nobody was asked. Do not try it in another form.",
  unanswered:
    "Nobody answered the question about this request within 30 minutes.",
  closed:
    "The question about this request was closed before anyone answered it.",
  otherQuestion:
    "This request carries the ID of another question of the permission reviewer, so it was refused.",
  notClosed: "A session question could not be closed",
};

export const PLUGIN_TEXTS: QuestionTexts = {
  key: "pluginQuestion",
  notApproved: BRAKE_TEXTS.notApproved,
  refusedByRules: BRAKE_TEXTS.refusedByRules,
  unanswered: BRAKE_TEXTS.unanswered,
  closed: BRAKE_TEXTS.closed,
  otherQuestion: SESSION_TEXTS.otherQuestion,
  notClosed: "A plugin question could not be closed",
};
