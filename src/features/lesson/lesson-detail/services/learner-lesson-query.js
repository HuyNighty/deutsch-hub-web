export function learnerLessonKey(accountSubject, generation, courseId, lessonId, resource) {
  return ["learner", accountSubject, generation, "courses", courseId, "lessons", lessonId, resource];
}
