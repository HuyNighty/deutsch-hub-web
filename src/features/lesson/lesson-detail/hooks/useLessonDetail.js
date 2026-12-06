import { useCallback } from "react";
import { useQuery } from "@tanstack/react-query";
import { getLessonDetail } from "../services/lesson-detail.service";
import { selectLessonContent } from "../services/lesson-content";
import { useAuth } from "@/features/auth/context/AuthProvider";
import { getSessionGeneration } from "@/shared/auth/auth-session";

export default function useLessonDetail(courseId, lessonId) {
  const { isAuthenticated } = useAuth();
  const generation = getSessionGeneration();
  const select = useCallback((lesson) => selectLessonContent(lesson, lessonId), [lessonId]);
  const {
    data: content,
    isLoading: loading,
    error,
    refetch,
  } = useQuery({
    queryKey: ["courses", courseId, "lessons", lessonId],
    queryFn: () => getLessonDetail(courseId, lessonId, { _sessionGeneration: generation }),
    select,
    enabled: !!courseId && !!lessonId && isAuthenticated,
  });

  return {
    lesson: content?.lesson,
    milestones: content?.milestones,
    loading,
    error,
    refetch,
  };
}
