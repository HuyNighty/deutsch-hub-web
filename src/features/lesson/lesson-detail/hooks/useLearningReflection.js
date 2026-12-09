import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { isCurrentSession } from "@/shared/auth/auth-session";
import { decodeJwtPayload } from "@/shared/auth/jwt";
import { getAccessToken } from "@/shared/auth/token";
import { learnerLessonKey } from "../services/learner-lesson-query";
import { getLearningReflection, matchesReflectionContent, reflectionKey } from "../services/learning-reflection.service";

export function reflectionSession({ generation, accountSubject }) {
  return isCurrentSession(generation) && decodeJwtPayload(getAccessToken())?.sub === accountSubject;
}

function authority(state) {
  return JSON.stringify([
    state.canWrite,
    state.lessonCoverage.coveragePercent,
    state.milestones.map(({ milestoneId, activities }) => [milestoneId, activities.map((activity) => [
      activity.activityId, activity.contentFingerprint, activity.currentCredit?.source, activity.currentCredit?.creditedAt,
      activity.hasHistoricalCredit,
    ])]),
  ]);
}

export default function useLearningReflection(detail, learning, open) {
  const { scope } = detail;
  const client = useQueryClient();
  const repair = useRef(null);
  const queryKey = reflectionKey(scope);
  const enabled = open && detail.fingerprintStatus === "valid" && !!scope.accountSubject && reflectionSession(scope);
  const query = useQuery({
    queryKey,
    queryFn: ({ signal }) => getLearningReflection(scope, signal),
    enabled,
    retry: false,
    refetchOnMount: "always",
    refetchOnWindowFocus: "always",
  });
  const subscribe = useCallback((listener) => client.getQueryCache().subscribe(listener), [client]);
  const snapshot = () => {
    const read = client.getQueryState(queryKey);
    const prefix = learnerLessonKey(scope.accountSubject, scope.generation, scope.courseId, scope.lessonId, "practice");
    const latest = new Map(query.data?.milestones.flatMap(({ practices }) => practices.flatMap(({ latestCompatible }) =>
      latestCompatible?.disclosure === "FULL" ? [[latestCompatible.summary.attemptId, latestCompatible.summary.version]] : [])));
    const practiceQueries = client.getQueryCache().findAll({ queryKey: prefix });
    const settling = practiceQueries.some(({ queryKey: key, state }) =>
      key.at(-1) === "command" && state.data?.pending && state.data.unresolved?.kind === "finalize");
    const disclosureChanged = practiceQueries.some(({ queryKey: key, state }) => {
      if (!latest.has(key.at(-1)) || !["attempt", "review"].includes(key[prefix.length + 1])) return false;
      const observed = state.data;
      return state.status === "error" || (observed && (observed.disclosure !== "FULL"
        || observed.summary.version > latest.get(key.at(-1))));
    });
    return [!!read?.isInvalidated, settling, disclosureChanged].map(Number).join("");
  };
  const cacheStatus = useSyncExternalStore(subscribe, snapshot);
  const [invalidated, settling, disclosureChanged] = [...cacheStatus].map((value) => value === "1");
  const waiting = query.isPending || query.isFetching || query.isPaused || invalidated
    || settling || learning.busy || learning.loading || detail.isFetching;
  const renderedAuthority = learning.state && authority(learning.state);
  const reflectedAuthority = query.data && authority(query.data.learningState);
  const mismatch = query.isSuccess && !!learning.state && (!matchesReflectionContent(query.data, detail)
    || renderedAuthority !== reflectedAuthority || disclosureChanged);

  useEffect(() => {
    if (!enabled || waiting || !reflectionSession(scope)) return;
    if (!mismatch) {
      repair.current = null;
      return;
    }
    const conflict = JSON.stringify([renderedAuthority, reflectedAuthority, disclosureChanged,
      detail.milestones.map(({ activities }) => activities.map(({ id, contentFingerprint, practice }) =>
        [id, contentFingerprint, practice?.definitionId, practice?.available]))]);
    if (repair.current === conflict) return;
    repair.current = conflict;
    // A canonical content/state change can precede a Reflection read, or vice versa.
    const filter = { queryKey: reflectionKey(scope), exact: true };
    void client.cancelQueries(filter).then(() => {
      if (reflectionSession(scope)) return client.invalidateQueries({ ...filter, refetchType: "active" });
    });
  }, [client, detail.milestones, disclosureChanged, enabled, mismatch, reflectedAuthority, renderedAuthority, scope, waiting]);

  if (!open) return { status: "closed" };
  const retry = () => { if (enabled && reflectionSession(scope)) void query.refetch(); };
  if (detail.fingerprintStatus !== "valid") return { status: "unavailable" };
  if (!enabled || learning.unavailable) return { status: "unavailable", retry: learning.retry };
  if (query.isError && query.fetchStatus === "idle") return { status: query.error.code === "REFLECTION_UNSUPPORTED" || query.error.code === 6013
    ? "unsupported" : "unavailable", retry };
  if (waiting) return { status: "loading" };
  if (mismatch || !learning.state) return { status: "unavailable", retry };
  return { status: "ready", data: query.data };
}
