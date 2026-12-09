import { useEffect, useRef } from "react";
import { useInfiniteQuery, useQuery, useQueryClient } from "@tanstack/react-query";
import { isCurrentSession } from "@/shared/auth/auth-session";
import { decodeJwtPayload } from "@/shared/auth/jwt";
import { getAccessToken } from "@/shared/auth/token";
import { getLearningState, matchesLearningContent } from "../services/learning-state.service";
import { reflectionKey } from "../services/learning-reflection.service";
import { learnerLessonKey } from "../services/learner-lesson-query";
import {
  finalStatus, getPracticeAttempt, getPracticeDefinition, getPracticeHistory, matchesAttempt, sendPracticeCommand,
} from "../services/practice.service";

const readOptions = { retry: false, refetchOnMount: "always", refetchOnWindowFocus: "always" };
const empty = Object.freeze({});
const exact = (queryKey) => ({ queryKey, exact: true });
const invalidBinding = (error) => [6013, 6014, 6015, 6017, 6020, 6021, 6030].includes(error?.code);
const denied = (error) => [401, 403, 404, 410].includes(error?.status)
  || [5012, 6005, 8005, 8009].includes(error?.code);
const ambiguous = (error) => error.status == null || error.status === 408 || error.status >= 500;
const messages = {
  6017: "Nội dung đã thay đổi. Hãy tải lại bài học.",
  6018: "Lượt làm không còn khả dụng.",
  6020: "Không tìm thấy câu hỏi hoặc lựa chọn trong lượt làm này.",
  6021: "Hoạt động luyện tập hiện không khả dụng.",
  6022: "Câu trả lời đã được khóa.",
  6023: "Yêu cầu bị trùng mã. Hãy kiểm tra lại lượt làm trước khi tiếp tục.",
  6024: "Lượt làm đã kết thúc.",
  6025: "Hãy xác nhận nộp bài với các câu chưa trả lời.",
  6029: "Máy chủ chưa lưu yêu cầu. Bạn có thể thử lại yêu cầu này.",
  6030: "Hãy tải lại bài học để dùng phiên bản luyện tập tương thích.",
};

function current(query) {
  return query.isSuccess && !query.isFetching && !query.isPaused ? query.data : null;
}

function canonical(client, key) {
  const state = client.getQueryState(key);
  return state?.status === "success" && !state.isInvalidated && state.fetchStatus === "idle" ? state.data : null;
}

function committed(intent, attempt, state, receipt) {
  if (!attempt || (receipt && attempt.summary.version < receipt.attemptVersion)
    || (!receipt && attempt.summary.version < (intent.attemptVersion ?? 0))) return false;
  const { status } = attempt.summary;
  const question = attempt.questions?.find(({ questionId }) => questionId === intent.questionId);
  switch (intent.kind) {
    case "start": return status === "OPEN" || finalStatus(status) || status === "ABANDONED";
    case "hint": return !!question?.revealedHints.some(({ level }) => level === intent.body.level);
    case "answer": return question?.evaluation?.selectedAnswerId === intent.body.answerId;
    case "abandon": return status === "ABANDONED";
    case "finalize":
      return finalStatus(status) && (!receipt || (status === receipt.status && attempt.summary.score === receipt.score))
        && !!state?.milestones.some(({ activities }) => activities.some((entry) => entry.activityId === attempt.summary.activityId
          && entry.contentFingerprint === intent.body.contentFingerprint
          && (status === "FAILED" || entry.currentCredit?.source === "PRACTICE_PASSED")));
    default: return false;
  }
}

export default function usePractice({ detail, activity, learning, historyOpen, reviewId }) {
  const { scope } = detail;
  const repaired = useRef(null);
  const { generation, accountSubject, courseId, lessonId } = scope;
  const client = useQueryClient();
  const expected = {
    activityId: activity.id, definitionId: activity.practice.definitionId, contentFingerprint: activity.contentFingerprint,
  };
  const baseKey = learnerLessonKey(accountSubject, generation, courseId, lessonId, "practice").concat(activity.id);
  const activityKey = (resource, ...parts) => [...baseKey, resource, expected.definitionId, expected.contentFingerprint, ...parts];
  const definitionKey = activityKey("definition");
  const attemptKey = (id) => activityKey("attempt", id);
  const historyKey = activityKey("history");
  const stateKey = learnerLessonKey(accountSubject, generation, courseId, lessonId, "learning-state");
  const commandKey = [...baseKey, "command"];
  const session = () => isCurrentSession(generation) && decodeJwtPayload(getAccessToken())?.sub === accountSubject;
  const { data: command } = useQuery({
    queryKey: commandKey, enabled: false, queryFn: () => empty, initialData: empty, gcTime: Infinity, staleTime: Infinity,
  });
  const access = learning.confirmed && session();
  const available = access && activity.practice.available;
  const reviewKey = activityKey("review", access ? reviewId : null);
  const definitionQuery = useQuery({
    ...readOptions, queryKey: definitionKey, enabled: available,
    queryFn: ({ signal }) => getPracticeDefinition(scope, expected, signal),
  });
  const definition = available && current(definitionQuery);
  const matchingSelection = command.contentFingerprint === expected.contentFingerprint
    && command.definitionId === expected.definitionId;
  const activeId = matchingSelection ? command.selectedId : null;
  const observedId = available ? activeId || definition?.openAttemptId || null : null;
  const attemptQuery = useQuery({
    ...readOptions, gcTime: 0, queryKey: attemptKey(observedId), enabled: available && !!observedId,
    queryFn: ({ signal }) => getPracticeAttempt(scope, activity.id, observedId, signal),
  });
  const candidate = available && current(attemptQuery);
  const currentError = definitionQuery.error || attemptQuery.error;

  const tooOld = candidate && command.ack?.attemptId === observedId
    && candidate.summary.version < command.ack.attemptVersion;
  const active = activeId && candidate?.disclosure === "FULL" && !tooOld && matchesAttempt(candidate, definition)
    && (candidate.summary.status !== "OPEN" || definition.openAttemptId === activeId) ? candidate : null;
  const historyQuery = useInfiniteQuery({
    ...readOptions, queryKey: historyKey, enabled: access && historyOpen && !reviewId,
    initialPageParam: null,
    queryFn: ({ signal, pageParam }) => getPracticeHistory(scope, activity.id, pageParam, signal),
    getNextPageParam: ({ nextCursor }, _pages, _current, cursors) =>
      nextCursor && !cursors.includes(nextCursor) ? nextCursor : undefined,
  });
  const reviewQuery = useQuery({
    ...readOptions, gcTime: 0, queryKey: reviewKey, enabled: access && !!reviewId,
    queryFn: ({ signal }) => getPracticeAttempt(scope, activity.id, reviewId, signal),
  });
  const review = access && reviewId && !denied(currentError) ? current(reviewQuery) : null;
  const readError = currentError || (reviewId && reviewQuery.error);

  useEffect(() => {
    if (definition && !readError) repaired.current = null;
    if (command.pending || (!invalidBinding(readError) && !denied(readError)
      && readError?.code !== "INVALID_PRACTICE_RESPONSE")) return;
    const repairKey = JSON.stringify([expected.definitionId, expected.contentFingerprint, readError.code]);
    if (repaired.current !== repairKey) {
      repaired.current = repairKey;
      void refresh([exact(stateKey), exact(scope.key)]);
    }
  });

  function update(patch) {
    if (session()) client.setQueryData(commandKey, (entry) => ({ ...entry, ...patch }));
  }

  function findResources(resources) {
    return client.getQueryCache().findAll({ queryKey: baseKey }).filter(({ queryKey }) =>
      resources.includes(queryKey[baseKey.length])).map(({ queryKey }) => exact(queryKey));
  }

  async function refresh(queries) {
    await Promise.all(queries.map((query) => client.cancelQueries(query)));
    if (!session()) return;
    await Promise.all(queries.map((query) => client.invalidateQueries({ ...query, refetchType: "active" })));
  }

  async function reconcile(intent, receipt, error) {
    const blocked = invalidBinding(error) || denied(error);
    const queries = findResources(["definition", "attempt", "review", "history"]);
    const refreshState = blocked || intent.kind === "finalize";
    if (refreshState) queries.push(exact(stateKey));
    if (blocked) queries.push(exact(scope.key));
    if (blocked || (intent.kind === "finalize" && (!error || ambiguous(error)))) {
      queries.push(exact(reflectionKey(scope)));
    }
    if (blocked) {
      // Drop inactive sensitive data on a binding or access failure. Mounted readers
      // withhold data during revalidation and replace it with the canonical response.
      for (const query of findResources(["attempt", "review"])) {
        client.removeQueries({ ...query, type: "inactive" });
      }
    }
    await refresh(queries);
    if (!session() || blocked || (error && !ambiguous(error))) return null;

    if (receipt && !client.getQueryCache().find(exact(definitionKey))?.isActive()) {
      // The next observer reads the attempt. An inactive view needs no eager readback.
      return receipt.attemptId;
    }
    const readDefinition = canonical(client, definitionKey) ?? (intent.kind === "start"
      ? await getPracticeDefinition(scope, expected) : null);
    if (!session()) return null;
    const id = receipt?.attemptId ?? intent.attemptId ?? readDefinition?.openAttemptId;
    if (!id) return null;
    const readAttempt = canonical(client, attemptKey(id)) ?? await getPracticeAttempt(scope, activity.id, id);
    if (!session()) return null;
    const readState = intent.kind === "finalize"
      ? canonical(client, stateKey) ?? await getLearningState(courseId, lessonId, { _sessionGeneration: generation })
      : null;
    return session() && matchesAttempt(readAttempt, expected) && committed(intent, readAttempt, readState, receipt)
      ? readAttempt.summary.attemptId : null;
  }

  async function settle(intent, mode) {
    update({ pending: true, unresolved: intent, notice: null });
    let receipt = intent.receipt;
    let error;
    if (mode !== "read") {
      try {
        receipt = await sendPracticeCommand(scope, activity.id, intent);
      } catch (failure) {
        error = failure;
      }
    }
    if (!session()) return;
    let result = null;
    try {
      result = await reconcile(intent, receipt, error);
    } catch {
      // A failed read cannot determine whether the command committed.
    }
    if (!session()) return;
    const uncertain = !result && (!error || error.code === 6029 || ambiguous(error)) && !invalidBinding(error) && !denied(error);
    update({
      pending: false,
      unresolved: uncertain ? Object.freeze({ ...intent, receipt }) : null,
      notice: result ? null : {
        code: error?.code,
        message: messages[error?.code] ?? (uncertain
          ? "Chưa xác nhận được kết quả. Hãy kiểm tra lượt làm hoặc thử lại cùng yêu cầu."
          : "Không thể thực hiện yêu cầu. Hãy kiểm tra lại trạng thái luyện tập."),
      },
      ...(receipt ? { ack: { attemptId: receipt.attemptId, attemptVersion: receipt.attemptVersion } } : {}),
      ...(result && intent.kind === "start" ? {
        selectedId: result, ...expected,
      } : {}),
    });
  }

  const canWrite = learning.canWrite && !!definition?.canWrite && !denied(currentError);
  const latest = () => client.getQueryData(commandKey) ?? empty;
  const currentDefinition = () => canonical(client, definitionKey);
  function canCommand() {
    if (!session() || !learning.canWrite || !currentDefinition()?.canWrite) return false;
    const state = canonical(client, stateKey);
    const lesson = canonical(client, scope.key);
    return state?.canWrite === true && lesson?.activityFingerprints?.[activity.id] === expected.contentFingerprint
      && matchesLearningContent(lessonId, detail.milestones, state, detail.learningContract);
  }
  const queued = command.unresolved;
  const canRecover = !!queued && queued.body.contentFingerprint === expected.contentFingerprint
    && queued.definitionId === expected.definitionId && access;

  const obsoleteIntent = !!queued && !canRecover && canWrite;

  function dismissObsolete() {
    if (!obsoleteIntent || !canCommand() || latest().pending || latest().unresolved !== queued) return;
    update({
      unresolved: null,
      notice: { message: "Đã đóng yêu cầu của phiên bản trước. Bạn có thể kiểm tra lượt làm cũ trong lịch sử." },
    });
  }

  function submit(kind, input = {}) {
    const state = latest();
    if (!canCommand() || state.pending || state.unresolved) return;
    const { questionId, ...fields } = input;
    const attemptId = kind === "start" ? null : activeId;
    const attempt = attemptId ? canonical(client, attemptKey(attemptId)) : null;
    if (kind === "start" && currentDefinition().openAttemptId) return;
    if (kind !== "start" && (!attempt?.canWrite || attemptId !== currentDefinition().openAttemptId)) return;
    if (questionId && !attempt.questions?.some((entry) => entry.questionId === questionId && entry.status === "UNANSWERED")) return;
    const body = Object.freeze({
      commandId: globalThis.crypto.randomUUID(), contentFingerprint: expected.contentFingerprint, ...fields,
    });
    void settle(Object.freeze({
      kind, body, questionId, attemptId, definitionId: expected.definitionId, attemptVersion: attempt?.summary.version,
    }), "write");
  }

  function recover(mode) {
    const state = latest();
    if (!session() || !access || !canRecover || state.pending || state.unresolved !== queued) return;
    if (mode === "write" && (!canCommand() || queued.receipt)) return;
    void settle(queued, mode);
  }

  async function resume() {
    const openId = currentDefinition()?.openAttemptId;
    if (!openId || !access || !session() || latest().pending || latest().unresolved) return;
    update({ selectedId: openId, ...expected, notice: null });
    await refresh([exact(attemptKey(openId))]);
  }

  const historyError = historyQuery.error;
  const cursorInvalid = historyQuery.isFetchNextPageError && historyError?.status === 400;
  const history = access && historyOpen && !denied(currentError) && (!historyError || cursorInvalid)
    && (!historyQuery.isFetching || historyQuery.isFetchingNextPage) ? historyQuery.data : null;

  return {
    definition, active, activeId, resume, submit, canWrite, busy: command.pending || !!queued, pending: command.pending,
    notice: command.notice, obsoleteIntent, dismissObsolete, canRecover, canReplay: canRecover && canWrite && !queued.receipt, recover,
    history, historyError, cursorInvalid, more: historyQuery.hasNextPage ? () => historyQuery.fetchNextPage() : null,
    loadingMore: historyQuery.isFetchingNextPage,
    resetHistory: () => client.resetQueries(exact(historyKey)),
    review, reviewError: reviewQuery.error,
    error: currentError,
    refresh: () => refresh([...findResources(["definition", "attempt", "review", "history"]), exact(stateKey), exact(scope.key), exact(reflectionKey(scope))]),
  };
}
