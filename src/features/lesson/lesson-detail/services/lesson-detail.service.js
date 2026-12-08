import apiClient from "@/shared/api/api-client";
import { PRACTICE_CONTRACT } from "./learner-lesson-query";

export function getLessonDetail(courseId, lessonId, config = {}) {
  return apiClient.get(`/me/courses/${courseId}/lessons/${lessonId}`, {
    ...config, params: { ...config.params, contract: PRACTICE_CONTRACT },
  });
}
