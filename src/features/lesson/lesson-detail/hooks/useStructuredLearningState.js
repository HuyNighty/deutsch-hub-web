import { useCallback, useEffect, useRef, useState } from "react";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { isCurrentSession } from "@/shared/auth/auth-session";
import { learnerLessonKey } from "../services/learner-lesson-query";
import {
  confirmLearningActivity, getLearningState, matchesLearningContent, saveLearningPosition,
} from "../services/learning-state.service";

const ambiguous = (error) => error.status == null || error.status === 408 || error.status >= 500;
const lostAccess = (error) => error?.status === 403 || error?.status === 410
  || [5012, 6005, 8005, 8009].includes(error?.code);

export default function useStructuredLearningState(detail) {
  const { scope, milestones, fingerprintStatus, isFetching: fetchingDetail, refetch: refetchDetail } = detail;
  const { accountSubject, generation, courseId, lessonId } = scope;
  const queryClient = useQueryClient();
  const mounted = useRef(false);
  const refreshFlight = useRef(null);
  const reconciled = useRef(false);
  const operation = useRef(null);
  const [refreshing, setRefreshing] = useState(false);
  const [pending, setPending] = useState(null);
  const [notice, setNotice] = useState(null);
  const canQuery = fingerprintStatus === "valid" && !!accountSubject;
  const mutationKey = [...scope.key, "learning-state-write"];
  const transportPending = useIsMutating({ mutationKey, exact: true }) > 0;
  const {
    data, error, isFetching: fetchingState, refetch: refetchState,
  } = useQuery({
    queryKey: learnerLessonKey(accountSubject, generation, courseId, lessonId, "learning-state"),
    queryFn: () => getLearningState(courseId, lessonId, { _sessionGeneration: generation }),
    enabled: canQuery,
    retry: false,
  });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const inScope = useCallback(() => mounted.current && isCurrentSession(generation), [generation]);
  const refresh = useCallback((includeState = canQuery) => {
    if (!inScope()) return;
    if (refreshFlight.current) return refreshFlight.current;
    setRefreshing(true);
    const detailRead = refetchDetail({ cancelRefetch: true });
    const flight = Promise.all(includeState ? [detailRead, refetchState({ cancelRefetch: true })] : [detailRead])
      .finally(() => {
        refreshFlight.current = null;
        if (inScope()) setRefreshing(false);
      });
    refreshFlight.current = flight;
    return flight;
  }, [canQuery, inScope, refetchDetail, refetchState]);

  const mismatch = canQuery && !!data && !matchesLearningContent(lessonId, milestones, data);
  const loading = refreshing || fetchingDetail || (canQuery && (fetchingState || (!data && !error)));
  const state = canQuery && !loading && !error && !mismatch ? data : null;

  useEffect(() => {
    if (state) reconciled.current = false;
    if (!loading && !reconciled.current && (mismatch || lostAccess(error))) {
      // One automatic repair per disagreement. Continued disagreement needs explicit retry.
      reconciled.current = true;
      void refresh(!lostAccess(error));
    }
  }, [error, loading, mismatch, refresh, state]);

  const { mutateAsync } = useMutation({
    mutationKey,
    retry: false,
    mutationFn: (attempt) => {
      if (!inScope()) return;
      const config = { _sessionGeneration: generation };
      if (attempt.kind === "position") {
        return saveLearningPosition(courseId, lessonId, attempt.id, attempt.version, config);
      }
      return confirmLearningActivity(courseId, lessonId, attempt.id, attempt.fingerprint, config);
    },
  });

  const canWrite = state?.canWrite === true;
  const busy = !!pending || transportPending;

  async function submit(attempt) {
    if (!canWrite || !inScope() || operation.current || refreshFlight.current ||
      queryClient.isMutating({ mutationKey, exact: true })) return;

    operation.current = attempt; // Fence a second click before React renders the pending state.
    setPending(attempt);
    setNotice(null);
    try {
      await mutateAsync(attempt);
      if (!inScope()) return;
      const readback = await refetchState({ cancelRefetch: true });
      if (inScope() && !readback.isSuccess) {
        setNotice({ ...attempt, message: "Chưa thể kiểm tra thay đổi. Hãy tải lại trạng thái học." });
      }
    } catch (failure) {
      if (!inScope()) return;
      if ([6014, 6015, 6017].includes(failure.code)) {
        setNotice({ ...attempt, message: failure.code === 6017
          ? "Nội dung đã thay đổi. Hãy xem lại trước khi xác nhận."
          : "Hoạt động đã thay đổi hoặc không còn khả dụng." });
        reconciled.current = true;
        await refresh(true);
      } else if (ambiguous(failure) || failure.code === 6016) {
        const readback = await refetchState({ cancelRefetch: true });
        if (!inScope()) return;
        const current = readback.isSuccess && readback.data?.lessonId === lessonId ? readback.data : null;
        const applied = attempt.kind === "position"
          ? current?.position.activityId === attempt.id
          : current?.milestones.some(({ activities }) => activities.some((activity) =>
            activity.activityId === attempt.id && activity.contentFingerprint === attempt.fingerprint
              && activity.currentCredit !== null));
        if (!applied) {
          setNotice({ ...attempt, message: !current ? "Chưa thể kiểm tra thay đổi. Hãy tải lại trạng thái học."
            : attempt.kind === "position" ? "Vị trí trên máy chủ có thể đã thay đổi. Hãy lưu lại vị trí bạn chọn."
              : "Chưa ghi nhận xác nhận. Hãy kiểm tra nội dung rồi xác nhận lại." });
        }
      } else {
        setNotice({ ...attempt, message: "Không thể lưu thay đổi. Hãy kiểm tra trạng thái học và thử lại." });
        if (lostAccess(failure) || failure.code === 6013) {
          reconciled.current = true;
          await refresh(true);
        }
      }
    } finally {
      if (operation.current === attempt) operation.current = null;
      if (inScope()) setPending(null);
    }
  }

  function savePosition(activity) {
    if (activity?.contentFingerprint && state && state.position.activityId !== activity.id) {
      void submit({ kind: "position", id: activity.id, version: state.position.checkpointVersion });
    }
  }

  function confirmCredit(activity, projection) {
    if (activity?.contentFingerprint && projection?.currentCredit === null
      && projection.contentFingerprint === activity.contentFingerprint) {
      void submit({ kind: "credit", id: activity.id, fingerprint: activity.contentFingerprint });
    }
  }

  return {
    state, canWrite, busy, pending, notice, loading, mismatch,
    unavailable: fingerprintStatus === "invalid" || !!error,
    retry: () => refresh(),
    savePosition, confirmCredit,
  };
}
