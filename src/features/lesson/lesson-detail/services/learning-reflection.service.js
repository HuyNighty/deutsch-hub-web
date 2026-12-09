import { api } from "@/shared/api/axios";
import { ApiError } from "@/shared/api/api-error";
import { isPracticeFingerprint, matchesLearningContent, parseLearningState } from "./learning-state.service";
import { finalStatus, isPracticeSummary } from "./practice.service";
import { learnerLessonKey, PRACTICE_CONTRACT } from "./learner-lesson-query";

export const REFLECTION_POLICY = "REFLECTION_POLICY_V1";
export const reflectionKey = ({ accountSubject, generation, courseId, lessonId }) =>
  [...learnerLessonKey(accountSubject, generation, courseId, lessonId, "learning-reflection"), REFLECTION_POLICY];

const uuid = (value) => typeof value === "string" && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
const fields = (value, names) => value && typeof value === "object" && !Array.isArray(value)
  && Object.keys(value).length === names.length && names.every((name) => Object.hasOwn(value, name));
const unique = (items, key) => new Set(items.map((item) => item[key])).size === items.length;
const instant = (value) => typeof value === "string"
  && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value)
  && Number.isFinite(Date.parse(value))
  && new Date(value).toISOString().slice(0, 19) === value.slice(0, 19);
// Compare stored end time at wire precision, including sub-millisecond ties.
const normalizedTime = (value) => {
  const [seconds, fraction = ""] = value.slice(0, -1).split(".");
  return seconds + "." + fraction.padEnd(6, "0");
};
const compareEnd = (left, right) => {
  const a = normalizedTime(left.endedAt);
  const b = normalizedTime(right.endedAt);
  if (a !== b) return a > b ? -1 : 1;
  return left.attemptId === right.attemptId ? 0 : left.attemptId > right.attemptId ? -1 : 1;
};
const coverageFields = ["creditedActivities", "eligibleActivities", "coveragePercent"];
const summaryFields = ["attemptId", "activityId", "definitionId", "quizRevisionId", "contentFingerprint",
  "status", "version", "score", "maxScore", "passingScore", "startedAt", "updatedAt", "endedAt"];

function validSummary(summary, activityId) {
  return fields(summary, summaryFields) && isPracticeSummary(summary, activityId)
    && finalStatus(summary.status) && [summary.startedAt, summary.endedAt, summary.updatedAt].every(instant)
    && normalizedTime(summary.startedAt) <= normalizedTime(summary.endedAt)
    && normalizedTime(summary.endedAt) <= normalizedTime(summary.updatedAt);
}

export function isReflectionFact(value) {
  if (!fields(value, ["questionId", "status", "correct", "maxHintLevel", "earnedPoints"]) || !uuid(value.questionId)
    || !Number.isInteger(value.maxHintLevel) || value.maxHintLevel < 0 || value.maxHintLevel > 4) return false;
  if (value.status === "UNANSWERED_FINAL") return value.correct === null && value.earnedPoints === 0;
  return value.status === "EVALUATED" && typeof value.correct === "boolean"
    && value.earnedPoints === Number(value.correct && value.maxHintLevel < 4);
}

function validPractice(practice) {
  if (!fields(practice, ["activityId", "definitionId", "available", "contentFingerprint", "latestCompatible", "recentFinalized"])
    || !uuid(practice.activityId) || !(practice.definitionId === null || uuid(practice.definitionId))
    || typeof practice.available !== "boolean") return false;
  const { activityId, definitionId, available, contentFingerprint, latestCompatible: latest, recentFinalized: recent } = practice;
  if (!Array.isArray(recent) || recent.length > 3 || !recent.every((row) => validSummary(row, activityId))
    || !unique(recent, "attemptId") || recent.some((row, index) => index && compareEnd(recent[index - 1], row) >= 0)) return false;
  if (!available) return contentFingerprint === null && latest === null;
  if (!definitionId || !isPracticeFingerprint(contentFingerprint)) return false;
  const matching = recent.find((row) => row.definitionId === definitionId && row.contentFingerprint === contentFingerprint);
  if (latest === null) return !matching;
  if (!fields(latest, ["summary", "disclosure", "evidence"]) || !validSummary(latest.summary, activityId)
    || latest.summary.definitionId !== definitionId || latest.summary.contentFingerprint !== contentFingerprint
    || (matching && compareEnd(latest.summary, matching) > 0)) return false;
  const repeated = recent.find(({ attemptId }) => attemptId === latest.summary.attemptId);
  if (repeated && !summaryFields.every((name) => repeated[name] === latest.summary[name])) return false;
  if (!repeated && (recent.length < 3 || compareEnd(latest.summary, recent.at(-1)) <= 0)) return false;
  if (latest.disclosure === "RECEIPT") return latest.evidence === null;
  return latest.disclosure === "FULL" && Array.isArray(latest.evidence) && latest.evidence.length === 3
    && latest.evidence.every(isReflectionFact) && unique(latest.evidence, "questionId")
    && latest.evidence.reduce((sum, row) => sum + row.earnedPoints, 0) === latest.summary.score;
}

function exactState(state) {
  const stateFields = ["lessonId", "canWrite", "position", "resumeActivityId", "recommendedNextActivityId", "lessonCoverage", "milestones"];
  return fields(state, state?.learningContract === undefined ? stateFields : [...stateFields, "learningContract"])
    && fields(state.position, ["activityId", "checkpointVersion", "updatedAt"])
    && (state.position.updatedAt === null || instant(state.position.updatedAt))
    && fields(state.lessonCoverage, [...coverageFields, "eligibleMilestones"])
    && Array.isArray(state.milestones) && state.milestones.every((m) =>
      fields(m, ["milestoneId", "coverage", "activities"]) && fields(m.coverage, coverageFields)
      && Array.isArray(m.activities) && m.activities.every((a) =>
        fields(a, ["activityId", "contentFingerprint", "currentCredit", "hasHistoricalCredit"])
        && (a.currentCredit === null || (fields(a.currentCredit, ["creditedAt", "source"])
          && instant(a.currentCredit.creditedAt)))));
}

const invalid = () => new ApiError({ code: "INVALID_REFLECTION_RESPONSE", message: "Dữ liệu nhìn lại chưa hợp lệ." });

export function parseReflection(response, lessonId) {
  const data = response?.result;
  const envelope = response?.message === undefined ? ["code", "result"] : ["code", "result", "message"];
  if (!fields(response, envelope) || (envelope.length === 3 && typeof response.message !== "string")
    || response.code !== 200 || !fields(data, ["lessonId", "reflectionPolicyId", "learningState", "milestones"])
    || !uuid(data.lessonId) || data.lessonId !== lessonId || data.reflectionPolicyId !== REFLECTION_POLICY
    || !exactState(data.learningState) || data.learningState.lessonId !== lessonId
    || !Array.isArray(data.milestones) || !data.milestones.every((m) =>
      fields(m, ["milestoneId", "practices"]) && uuid(m.milestoneId)
      && Array.isArray(m.practices) && m.practices.every(validPractice))
    || !unique(data.milestones, "milestoneId") || !unique(data.milestones.flatMap((m) => m.practices), "activityId")) throw invalid();
  const state = parseLearningState(data.learningState);
  const eligible = state.milestones.flatMap(({ activities }) => activities);
  const eligibleIds = new Set(eligible.map(({ activityId }) => activityId));
  const countsMatch = (coverage, activities) => coverage.eligibleActivities === activities.length
    && coverage.creditedActivities === activities.filter(({ currentCredit }) => currentCredit !== null).length;
  if (eligibleIds.size !== eligible.length || !countsMatch(state.lessonCoverage, eligible)
    || state.lessonCoverage.eligibleMilestones !== state.milestones.filter(({ activities }) => activities.length > 0).length
    || state.milestones.some(({ coverage, activities }) => !countsMatch(coverage, activities))
    || [state.position.activityId, state.resumeActivityId, state.recommendedNextActivityId]
      .some((id) => id !== null && !eligibleIds.has(id))) throw invalid();
  return data;
}

export function matchesReflectionContent(data, detail) {
  const { milestones, learningContract, scope: { lessonId } } = detail;
  return data.milestones.length === milestones.length
    && matchesLearningContent(lessonId, milestones, data.learningState, learningContract)
    && milestones.every(({ id, activities }, index) => {
      const projection = data.milestones[index];
      const practice = activities.filter(({ role }) => role === "PRACTICE");
      return projection.milestoneId === id && projection.practices.length === practice.length
        && practice.every((activity, i) => {
          const reflected = projection.practices[i];
          return reflected.activityId === activity.id && reflected.definitionId === activity.practice.definitionId
            && reflected.available === activity.practice.available && reflected.contentFingerprint === activity.contentFingerprint;
        });
    });
}

export async function getLearningReflection({ courseId, lessonId, generation }, signal) {
  const path = `/me/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}/learning-reflection`;
  try {
    const response = await api.get(path, { signal, params: { contract: PRACTICE_CONTRACT }, _sessionGeneration: generation });
    return parseReflection(response.data, lessonId);
  } catch (error) {
    if (!error.response) throw error;
    const { status, data } = error.response;
    // Only a specific unsupported response is classified as such. An ordinary 404 may be access denial.
    const routeMissing = status === 404 && data?.status === 404 && data?.path?.endsWith("/api/v1" + path)
      && data?.error === "Not Found" && data?.code == null;
    throw new ApiError({ status, code: routeMissing ? "REFLECTION_UNSUPPORTED" : data?.code });
  }
}
