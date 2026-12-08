import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { getLessonDetail } from "../services/lesson-detail.service";
import { selectLessonContent } from "../services/lesson-content";
import { learnerLessonKey } from "../services/learner-lesson-query";
import { useAuth } from "@/features/auth/context/AuthProvider";
import { getSessionGeneration } from "@/shared/auth/auth-session";

export default function useLessonDetail(courseId, lessonId) {
  const { isAuthenticated, user } = useAuth();
  const accountSubject = user?.id;
  const generation = getSessionGeneration();
  const key = learnerLessonKey(accountSubject, generation, courseId, lessonId, "detail");
  const select = useCallback((lesson) => selectLessonContent(lesson, lessonId), [lessonId]);
  const {
    data: content,
    isLoading: loading,
    isFetching,
    error,
    refetch,
  } = useQuery({
    queryKey: key,
    queryFn: () => getLessonDetail(courseId, lessonId, { _sessionGeneration: generation }),
    select,
    enabled: !!courseId && !!lessonId && !!accountSubject && isAuthenticated,
  });

  return {
    lesson: isAuthenticated ? content?.lesson : undefined,
    milestones: isAuthenticated ? content?.milestones : undefined,
    fingerprintStatus: content?.fingerprintStatus,
    learningContract: content?.lesson.learningContract,
    scope: { accountSubject, generation, courseId, lessonId, key },
    loading,
    isFetching,
    error,
    refetch,
  };
}
