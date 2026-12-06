import fixture from "./deutschhub-gl01-s1-text-fixture-r1.json";

export const uuid = (number) => "c1000000-0000-4000-8000-" + String(number).padStart(12, "0");
export const courseId = uuid(1);
export const lessonId = uuid(2);
export const nextLessonId = uuid(3);
export const timestamp = "2026-10-02T09:30:00";
const dates = { createdAt: timestamp, updatedAt: timestamp };
const bySymbol = new Map(fixture.contentInventory.map(({ id }, index) => [id, uuid(10 + index)]));

export function structuredLesson(overrides = {}) {
  const items = fixture.contentInventory.map(({ id, type, ...payload }, orderIndex) => ({
    id: bySymbol.get(id), type, orderIndex, title: id, description: "", estimatedMinutes: 2,
    mediaId: null, quizId: null, ...dates, textFormat: "STRUCTURED_V1",
    content: "Generated fallback for " + id, structuredText: structuredClone({ version: 1, ...payload }),
  }));
  const milestones = fixture.milestones.map((milestone, index) => ({
    id: uuid(20 + index), title: milestone.titleDe, orderIndex: milestone.orderIndex,
    activities: milestone.activities.map((activity, activityIndex) => ({
      id: uuid(30 + index * 2 + activityIndex), orderIndex: activity.orderIndex, role: activity.role,
      contentRefs: activity.contentRefs.map((id) => bySymbol.get(id)),
    })),
  }));
  return {
    id: lessonId, title: fixture.lesson.titleDe, description: "", orderIndex: 0, level: fixture.lesson.cefr,
    estimatedMinutes: 15, completed: false, freePreview: false, previousLessonId: null, nextLessonId,
    ...dates, structureMode: "C_LITE", items, milestones, ...overrides,
  };
}

export { fixture };
