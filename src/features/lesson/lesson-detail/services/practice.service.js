import apiClient from "@/shared/api/api-client";
import { ApiError } from "@/shared/api/api-error";
import { isPracticeFingerprint } from "./learning-state.service";

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const id = (value) => typeof value === "string" && uuid.test(value);
const utc = (value) => typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value));
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const version = (value) => integer(value, 0, Number.MAX_SAFE_INTEGER);
const text = (value) => typeof value === "string" && value.trim().length > 0;
const policy = (value) => value?.maxScore === 3 && value.passingScore === 2;
const sameContent = (left, right) => left?.activityId === right.activityId
  && left.definitionId === right.definitionId && left.contentFingerprint === right.contentFingerprint
  && (!right.quizRevisionId || left.quizRevisionId === right.quizRevisionId);
const unique = (values) => new Set(values).size === values.length;
const fields = (value, names) => value && typeof value === "object" && Object.keys(value).length === names.length
  && names.every((name) => Object.hasOwn(value, name));

function requireValid(valid) {
  if (!valid) throw new ApiError({ code: "INVALID_PRACTICE_RESPONSE", message: "Dữ liệu luyện tập nhận được không hợp lệ." });
}

function question(value, index) {
  return id(value?.questionId) && value.type === "SINGLE_CHOICE" && value.order === index
    && text(value.prompt) && value.maxPoints === 1 && Array.isArray(value.options) && integer(value.options.length, 2, 6)
    && value.options.every((option, position) => fields(option, ["answerId", "text", "order"])
      && id(option.answerId) && text(option.text) && option.order === position)
    && unique(value.options.map(({ answerId }) => answerId))
    && unique(value.options.map(({ text: label }) => label.trim()));
}

function questions(values, validate) {
  return Array.isArray(values) && values.length === 3
    && values.every((value, index) => question(value, index) && validate(value))
    && unique(values.map(({ questionId }) => questionId));
}

function hint(value) {
  return integer(value?.level, 1, 4) && text(value.text) && (value.level === 4
    ? fields(value, ["level", "text", "answerId"]) && id(value.answerId)
    : fields(value, ["level", "text"]));
}

function evaluation(value) {
  return fields(value, ["questionId", "selectedAnswerId", "correct", "earnedPoints", "maxHintLevel",
    "feedback", "explanation", "evaluatedAt"]) && id(value.questionId) && id(value.selectedAnswerId) && typeof value.correct === "boolean"
    && integer(value.maxHintLevel, 0, 4) && integer(value.earnedPoints, 0, 1)
    && typeof value.feedback === "string" && typeof value.explanation === "string" && utc(value.evaluatedAt);
}

function questionState(value) {
  if (!fields(value, ["questionId", "type", "order", "prompt", "maxPoints", "options",
    "status", "maxHintLevel", "revealedHints", "evaluation"])) return false;
  const { maxHintLevel, options, revealedHints, status, evaluation: result } = value;
  if (!integer(maxHintLevel, 0, 4) || !Array.isArray(revealedHints)
    || !revealedHints.every((entry, index) => hint(entry) && (index === 0 || revealedHints[index - 1].level < entry.level)
      && (entry.level !== 4 || options.some((option) => option.answerId === entry.answerId && option.text === entry.text)))
    || (revealedHints.at(-1)?.level ?? 0) !== maxHintLevel) return false;
  if (status === "UNANSWERED" || status === "UNANSWERED_FINAL") return result === null;
  return status === "EVALUATED" && evaluation(result) && result.questionId === value.questionId
    && result.maxHintLevel === maxHintLevel && options.some((option) => option.answerId === result.selectedAnswerId);
}

export const finalStatus = (status) => status === "PASSED" || status === "FAILED";
const validFinalScore = ({ status, score }) => status === "PASSED" ? integer(score, 2, 3) : integer(score, 0, 1);

export function isPracticeSummary(value, activityId) {
  return id(value?.attemptId) && value.activityId === activityId
    && id(value.definitionId) && id(value.quizRevisionId) && isPracticeFingerprint(value.contentFingerprint)
    && version(value.version) && policy(value) && utc(value.startedAt) && utc(value.updatedAt)
    && (finalStatus(value.status) ? validFinalScore(value) && utc(value.endedAt)
      : value.score === null && (value.status === "OPEN" ? value.endedAt === null
        : value.status === "ABANDONED" ? utc(value.endedAt)
          : value.status === "STALE" && (value.endedAt === null || utc(value.endedAt))));
}

export function parseDefinition(value, expected) {
  requireValid(fields(value, ["activityId", "definitionId", "quizRevisionId", "contentFingerprint", "policyId",
    "maxScore", "passingScore", "canWrite", "openAttemptId", "questions"]) && sameContent(value, expected) && id(value.quizRevisionId) && policy(value)
    && value.policyId === "PRACTICE_POLICY_V1" && typeof value.canWrite === "boolean"
    && (value.openAttemptId === null || id(value.openAttemptId))
    && questions(value.questions, (entry) => fields(entry, ["questionId", "type", "order", "prompt", "maxPoints", "options"])));
  return value;
}

export function parseAttempt(value, activityId, attemptId) {
  requireValid(fields(value, ["summary", "canWrite", "disclosure", "questions"]) && isPracticeSummary(value.summary, activityId) && value.summary.attemptId === attemptId
    && typeof value.canWrite === "boolean"
    && (value.disclosure === "RECEIPT" ? !value.canWrite && value.questions === null
      : value.disclosure === "FULL" && value.summary.status !== "STALE" && questions(value.questions, (entry) =>
        questionState(entry) && (entry.status === "EVALUATED"
          || entry.status === (finalStatus(value.summary.status) ? "UNANSWERED_FINAL" : "UNANSWERED")))
        && (!value.canWrite || value.summary.status === "OPEN")));
  return value;
}

export function matchesAttempt(attempt, definition) {
  return !!attempt && !!definition && sameContent(attempt.summary, definition)
    && attempt.summary.status !== "STALE";
}

export function parseHistory(value, activityId) {
  requireValid(Array.isArray(value?.items) && value.items.length <= 20
    && value.items.every((entry) => isPracticeSummary(entry, activityId))
    && (value.nextCursor === null || text(value.nextCursor)));
  return value;
}

export function parseReceipt(value, intent, activityId) {
  const { kind, body, attemptId, questionId, attemptVersion } = intent;
  requireValid(value?.commandId === body.commandId && id(value.attemptId)
    && (!attemptId || value.attemptId === attemptId)
    && version(value.attemptVersion) && value.attemptVersion >= (attemptVersion ?? 0) && utc(value.recordedAt));
  switch (kind) {
    case "start":
      requireValid(typeof value.created === "boolean" && value.contentFingerprint === body.contentFingerprint);
      break;
    case "hint":
      requireValid(value.questionId === questionId && hint(value.hint) && value.hint.level === body.level
        && integer(value.maxHintLevel, body.level, 4));
      break;
    case "answer":
      requireValid(evaluation(value.evaluation) && value.evaluation.questionId === questionId
        && value.evaluation.selectedAnswerId === body.answerId);
      break;
    case "finalize":
      requireValid(finalStatus(value.status) && policy(value) && validFinalScore(value) && utc(value.finalizedAt)
        && (value.status === "FAILED" ? value.credit === null : value.credit?.source === "PRACTICE_PASSED"
          && value.credit.activityId === activityId && value.credit.contentFingerprint === body.contentFingerprint
          && id(value.credit.evidenceAttemptId) && utc(value.credit.creditedAt)));
      break;
    case "abandon":
      requireValid(value.status === "ABANDONED" && utc(value.abandonedAt));
      break;
    default:
      requireValid(false);
  }
  return value;
}

function root({ courseId, lessonId }, activityId) {
  const [course, lesson, activity] = [courseId, lessonId, activityId].map(encodeURIComponent);
  return `/me/courses/${course}/lessons/${lesson}/activities/${activity}/practice`;
}

export async function getPracticeDefinition(scope, expected, signal) {
  const result = await apiClient.get(root(scope, expected.activityId), { signal, _sessionGeneration: scope.generation });
  return parseDefinition(result, expected);
}

export async function getPracticeAttempt(scope, activityId, attemptId, signal) {
  const result = await apiClient.get(`${root(scope, activityId)}/attempts/${attemptId}`, {
    signal, _sessionGeneration: scope.generation,
  });
  return parseAttempt(result, activityId, attemptId);
}

export async function getPracticeHistory(scope, activityId, cursor, signal) {
  const result = await apiClient.get(`${root(scope, activityId)}/attempts`, {
    signal, _sessionGeneration: scope.generation, params: { size: 20, cursor },
  });
  return parseHistory(result, activityId);
}

export async function sendPracticeCommand(scope, activityId, intent) {
  const { kind, attemptId, questionId, body } = intent;
  const url = `${root(scope, activityId)}/attempts`;
  const config = { _sessionGeneration: scope.generation };
  const result = kind === "start" ? await apiClient.post(url, body, config)
    : kind === "hint" || kind === "answer"
      ? await apiClient.put(`${url}/${attemptId}/questions/${questionId}/${kind}`, body, config)
      : await apiClient.post(`${url}/${attemptId}/${kind}`, body, config);
  return parseReceipt(result, intent, activityId);
}
