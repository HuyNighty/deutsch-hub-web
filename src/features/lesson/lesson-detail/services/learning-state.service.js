import apiClient from "@/shared/api/api-client";
import { ApiError } from "@/shared/api/api-error";
import { PRACTICE_CONTRACT } from "./learner-lesson-query";

const activityId = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const fingerprint = /^(?:v1|practice-v1):[a-f0-9]{64}$/;

export const isContentFingerprint = (value) => typeof value === "string" && fingerprint.test(value);

export const isPracticeFingerprint = (value) => isContentFingerprint(value) && value.startsWith("practice-v1:");

const isId = (value) => typeof value === "string" && activityId.test(value);
const isNullableId = (value) => value === null || isId(value);
const isCount = (value) => Number.isSafeInteger(value) && value >= 0;
const isUtc = (value) => typeof value === "string" && value.endsWith("Z") && Number.isFinite(Date.parse(value));
const isCoverage = (value) => isCount(value?.creditedActivities) && isCount(value?.eligibleActivities)
  && value.creditedActivities <= value.eligibleActivities
  && (value.eligibleActivities === 0 ? value.coveragePercent === null
    : Number.isFinite(value.coveragePercent) && value.coveragePercent >= 0 && value.coveragePercent <= 100);
const isActivity = (value) => isId(value?.activityId) && isContentFingerprint(value.contentFingerprint)
  && typeof value.hasHistoricalCredit === "boolean"
  && (value.currentCredit === null || (value.currentCredit?.source === (isPracticeFingerprint(value.contentFingerprint) ? "PRACTICE_PASSED" : "SELF_REPORTED")
    && isUtc(value.currentCredit.creditedAt) && value.hasHistoricalCredit));

const basePath = (courseId, lessonId) => `/me/courses/${encodeURIComponent(courseId)}/lessons/${encodeURIComponent(lessonId)}`;

const withContract = (config) => ({
  ...config, params: { ...config?.params, contract: PRACTICE_CONTRACT },
});

export async function getLearningState(courseId, lessonId, config) {
  return parseLearningState(await apiClient.get(`${basePath(courseId, lessonId)}/learning-state`, withContract(config)));
}

export function parseLearningState(state) {
  const position = state?.position;
  // Compare the lesson identity with the displayed snapshot, even if it is another valid UUID.
  if ((state?.learningContract !== undefined && state.learningContract !== PRACTICE_CONTRACT)
    || !isId(state?.lessonId) || typeof state.canWrite !== "boolean"
    || !isNullableId(position?.activityId) || !isCount(position.checkpointVersion)
    || !(position.updatedAt === null || isUtc(position.updatedAt))
    || !isNullableId(state.resumeActivityId) || !isNullableId(state.recommendedNextActivityId)
    || !isCoverage(state.lessonCoverage) || !isCount(state.lessonCoverage.eligibleMilestones)
    || !Array.isArray(state.milestones) || !state.milestones.every((milestone) =>
      isId(milestone?.milestoneId) && isCoverage(milestone.coverage)
        && Array.isArray(milestone.activities) && milestone.activities.every((activity) => isActivity(activity)
          && (state.learningContract === PRACTICE_CONTRACT || !isPracticeFingerprint(activity.contentFingerprint))))) {
    throw new ApiError({ message: "Trạng thái học nhận được không hợp lệ." });
  }
  return state;
}

export function saveLearningPosition(courseId, lessonId, activityId, expectedCheckpointVersion, config) {
  return apiClient.put(`${basePath(courseId, lessonId)}/learning-position`,
    { activityId, expectedCheckpointVersion }, withContract(config));
}

export function confirmLearningActivity(courseId, lessonId, activityId, contentFingerprint, config) {
  return apiClient.put(`${basePath(courseId, lessonId)}/activities/${encodeURIComponent(activityId)}/credit`,
    { contentFingerprint }, config);
}

export function matchesLearningContent(lessonId, milestones, state, learningContract) {
  if (state?.lessonId !== lessonId || state.learningContract !== learningContract
    || state.milestones.length !== milestones.length) return false;
  if (learningContract === PRACTICE_CONTRACT) {
    const eligible = state.milestones.flatMap(({ activities }) => activities);
    const ids = new Set(eligible.map(({ activityId }) => activityId));
    const countsMatch = (coverage, activities) => coverage.eligibleActivities === activities.length
      && coverage.creditedActivities === activities.filter(({ currentCredit }) => currentCredit !== null).length;
    if (!countsMatch(state.lessonCoverage, eligible)
      || state.lessonCoverage.eligibleMilestones !== state.milestones.filter(({ activities }) => activities.length).length
      || state.milestones.some(({ coverage, activities }) => !countsMatch(coverage, activities))
      || [state.position.activityId, state.resumeActivityId, state.recommendedNextActivityId].some((id) => id !== null && !ids.has(id))) return false;
  }
  return milestones.every((milestone, index) => {
    const snapshot = state.milestones[index];
    const eligible = milestone.activities.filter(({ contentFingerprint }) => contentFingerprint !== null);
    return snapshot.milestoneId === milestone.id && snapshot.activities.length === eligible.length
      && eligible.every((activity, activityIndex) => {
        const projected = snapshot.activities[activityIndex];
        return projected.activityId === activity.id && projected.contentFingerprint === activity.contentFingerprint;
      });
  });
}
