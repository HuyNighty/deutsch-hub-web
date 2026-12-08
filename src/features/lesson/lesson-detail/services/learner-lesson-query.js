export const PRACTICE_CONTRACT = "practice-v1";

export function learnerLessonKey(accountSubject, generation, courseId, lessonId, resource) {
  return ["learner", accountSubject, generation, "courses", courseId, "lessons", lessonId, PRACTICE_CONTRACT, resource];
}
