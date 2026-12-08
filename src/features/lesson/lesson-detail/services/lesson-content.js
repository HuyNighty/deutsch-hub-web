import { ApiError } from "@/shared/api/api-error";
import { PRACTICE_CONTRACT } from "./learner-lesson-query";
import { isContentFingerprint, isPracticeFingerprint } from "./learning-state.service";

export const UNAVAILABLE_LESSON_CONTENT = "UNAVAILABLE_LESSON_CONTENT";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;
const isId = (value) => typeof value === "string" && uuid.test(value);
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isOrder = (value) => Number.isInteger(value) && value >= 0 && value <= 2_147_483_647;
const distinct = (values) => new Set(values).size === values.length;
const ordered = (entities) => [...entities].sort((left, right) => left.orderIndex - right.orderIndex);

// Match Java String.isBlank, including its nonbreaking-space exceptions.
function hasText(value) {
  if (typeof value !== "string") return false;
  for (const character of value) {
    const code = character.charCodeAt(0);
    if ((code >= 9 && code <= 13) || (code >= 28 && code <= 31)) continue;
    if (!/\p{Z}/u.test(character) || code === 0x00a0 || code === 0x2007 || code === 0x202f) return true;
  }
  return false;
}

function requireContent(valid) {
  if (!valid) {
    throw new ApiError({
      code: UNAVAILABLE_LESSON_CONTENT,
      message: "Nội dung bài học hiện không khả dụng.",
    });
  }
}

function isTranslation(entry) {
  return isObject(entry) && hasText(entry.de) && hasText(entry.en) && hasText(entry.vi);
}

function validText(text) {
  if (!isObject(text) || text.version !== 1) return false;
  switch (text.purpose) {
    case "CONTEXT_TRANSCRIPT":
      return hasText(text.contextVi) && Array.isArray(text.dialogue) && text.dialogue.length > 0
        && text.dialogue.every((line) => isTranslation(line) && hasText(line.speaker));
    case "VOCABULARY":
      return Array.isArray(text.entries) && text.entries.length > 0 && text.entries.every(isTranslation);
    default:
      return false;
  }
}

function requireOrderedEntities(entities) {
  requireContent(Array.isArray(entities) && entities.length > 0
    && entities.every((entity) => isObject(entity) && isId(entity.id) && isOrder(entity.orderIndex))
    && distinct(entities.map(({ id }) => id)) && distinct(entities.map(({ orderIndex }) => orderIndex)));
}

function resolveStructuredLesson(lesson) {
  requireContent(isId(lesson.id) && hasText(lesson.title) && typeof lesson.description === "string"
    && hasText(lesson.level) && isOrder(lesson.orderIndex)
    && isOrder(lesson.estimatedMinutes) && lesson.estimatedMinutes > 0
    && typeof lesson.freePreview === "boolean" && typeof lesson.completed === "boolean"
    && hasText(lesson.createdAt) && hasText(lesson.updatedAt)
    && [lesson.previousLessonId, lesson.nextLessonId].every((id) => id === null || isId(id)));
  requireOrderedEntities(lesson.items);
  requireOrderedEntities(lesson.milestones);

  const items = new Map();
  for (const item of lesson.items) {
    requireContent(["TEXT", "MEDIA", "QUIZ"].includes(item.type) && hasText(item.title)
      && typeof item.description === "string" && typeof item.content === "string"
      && isOrder(item.estimatedMinutes) && item.estimatedMinutes > 0
      && hasText(item.createdAt) && hasText(item.updatedAt)
      && [item.mediaId, item.quizId].every((id) => id === null || isId(id)));
    if (item.textFormat === "STRUCTURED_V1") {
      requireContent(item.type === "TEXT" && item.mediaId === null && item.quizId === null
        && validText(item.structuredText));
    } else {
      requireContent(item.textFormat === "PLAIN_TEXT" && item.structuredText == null);
    }
    items.set(item.id, item);
  }

  const activityIds = new Set();
  const practiceItems = new Set();
  const mixed = lesson.learningContract === PRACTICE_CONTRACT;
  const milestones = ordered(lesson.milestones).map((milestone) => {
    requireContent(hasText(milestone.title));
    requireOrderedEntities(milestone.activities);
    const activities = ordered(milestone.activities).map((activity) => {
      requireContent(!activityIds.has(activity.id));
      activityIds.add(activity.id);
      if (activity.role === "PRACTICE") {
        requireContent(mixed && isId(activity.practice?.definitionId)
          && typeof activity.practice.available === "boolean"
          && Array.isArray(activity.contentRefs) && activity.contentRefs.length === 1);
        const item = items.get(activity.contentRefs[0]);
        requireContent(item?.type === "QUIZ" && isId(item.quizId) && item.mediaId === null
          && !practiceItems.has(item.id));
        practiceItems.add(item.id);
        return { id: activity.id, role: activity.role, practice: activity.practice, title: item.title };
      }
      requireContent(!Object.hasOwn(activity, "practice"));
      const purpose = activity.role === "CONTEXT" ? "CONTEXT_TRANSCRIPT" : activity.role;
      requireContent((activity.role === "CONTEXT" || activity.role === "VOCABULARY")
        && Array.isArray(activity.contentRefs) && activity.contentRefs.length > 0
        && distinct(activity.contentRefs));
      const content = activity.contentRefs.map((id) => {
        const item = items.get(id);
        requireContent(item?.structuredText?.purpose === purpose);
        return { id, title: item.title, text: item.structuredText };
      });
      return { id: activity.id, role: activity.role, content };
    });
    return { id: milestone.id, title: milestone.title, activities };
  });
  requireContent(mixed === (practiceItems.size > 0));
  return milestones;
}

export function selectLessonContent(lesson, requestedLessonId) {
  requireContent(isObject(lesson) && lesson.id === requestedLessonId);
  const mixed = lesson.learningContract === PRACTICE_CONTRACT;
  requireContent(lesson.learningContract === undefined || (mixed && lesson.structureMode === "C_LITE"));
  if (lesson.structureMode === "C_LITE") {
    const milestones = resolveStructuredLesson(lesson);
    if (!Object.hasOwn(lesson, "activityFingerprints")) {
      requireContent(!mixed);
      return { lesson, milestones, fingerprintStatus: "absent" };
    }
    const fingerprints = lesson.activityFingerprints;
    const activities = new Map(milestones.flatMap(({ activities }) => activities.map((activity) => [activity.id, activity])));
    if (!isObject(fingerprints) || !Object.entries(fingerprints).every(([id, value]) =>
      activities.has(id) && isContentFingerprint(value)
        && isPracticeFingerprint(value) === (activities.get(id).role === "PRACTICE"))) {
      requireContent(!mixed);
      return { lesson, milestones, fingerprintStatus: "invalid" };
    }
    for (const milestone of milestones) {
      for (const activity of milestone.activities) {
        activity.contentFingerprint = Object.hasOwn(fingerprints, activity.id) ? fingerprints[activity.id] : null;
        if (activity.role === "PRACTICE") {
          requireContent(activity.practice.available === (activity.contentFingerprint !== null));
        }
      }
    }
    return { lesson, milestones, fingerprintStatus: "valid" };
  }

  // Legacy responses can omit the new fields. Never pass structured text to the flat renderer.
  requireContent((lesson.structureMode === undefined || lesson.structureMode === "LEGACY_FLAT")
    && (lesson.milestones === undefined || (Array.isArray(lesson.milestones) && !lesson.milestones.length))
    && (lesson.items === undefined || (Array.isArray(lesson.items) && lesson.items.every((item) =>
      isObject(item) && (item.textFormat === undefined || item.textFormat === "PLAIN_TEXT")
      && item.structuredText == null))));
  return { lesson, milestones: null };
}
