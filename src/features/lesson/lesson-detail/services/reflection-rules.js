import { isReflectionFact } from "./learning-reflection.service";

export function classifyReflectionFact(fact) {
  if (!isReflectionFact(fact)) return null;
  if (fact.status === "UNANSWERED_FINAL") return "EV05";
  if (fact.maxHintLevel === 4) return "EV03";
  if (!fact.correct) return "EV04";
  return fact.maxHintLevel === 0 ? "EV01" : "EV02";
}

const suggestions = [
  { id: "REC04", role: "VOCABULARY", label: "Thử nhớ lại sau khi đã xem đáp án",
    matches: (facts) => facts.some(({ maxHintLevel }) => maxHintLevel === 4) },
  { id: "REC01", role: "CONTEXT", label: "Xem lại hội thoại cho câu chưa đúng",
    matches: (facts) => facts.some(({ correct }) => correct === false) },
  { id: "REC03", role: "PRACTICE", label: "Thử trả lời độc lập ở lượt khác",
    matches: (facts) => facts.some((fact) => classifyReflectionFact(fact) === "EV02") },
  { id: "REC05", role: "PRACTICE", label: "Luyện thêm khi bạn muốn",
    matches: (facts) => facts.some((fact) => classifyReflectionFact(fact) === "EV05") },
  { id: "REC06", role: "CONTEXT", label: "Thử dùng lời thoại trong tình huống tương tự",
    matches: (facts) => facts.every((fact) => classifyReflectionFact(fact) === "EV01") },
];

export function reflectionRecommendations(data, milestones, onlyActivityId) {
  const choices = [];
  const canPractice = (activity) => activity.role === "PRACTICE" && data.learningState.canWrite
    && activity.practice.available && !!activity.contentFingerprint;
  data.milestones.forEach(({ practices }, milestoneIndex) => {
    const { activities } = milestones[milestoneIndex];
    for (const practice of practices) {
      if (onlyActivityId && practice.activityId !== onlyActivityId) continue;
      const latest = practice.latestCompatible;
      const available = activities.filter(({ role }) => role === "CONTEXT" || role === "VOCABULARY");
      const intro = activities.find((activity) => activity.id === practice.activityId && canPractice(activity));
      const facts = latest?.disclosure === "FULL" ? latest.evidence : null;
      const rules = facts ? suggestions.filter(({ matches }) => matches(facts)) : [{
        id: "REC05", role: latest ? "CONTEXT" : "PRACTICE",
        label: latest ? "Khám phá nội dung trong tình huống này" : "Xem một hoạt động khi bạn muốn",
      }];
      for (const rule of rules) {
        const destination = rule.role === "PRACTICE" ? intro ?? available[0]
          : available.find(({ role }) => role === rule.role) ?? available[0] ?? intro;
        choices.push({ id: rule.id, label: rule.label, activityId: destination?.id ?? null, role: destination?.role ?? null });
      }
    }
  });
  if (!choices.length && !onlyActivityId) {
    const first = milestones.flatMap(({ activities }) => activities).find(({ role }) => role !== "PRACTICE");
    choices.push({ id: "REC05", label: "Khám phá nội dung bài học", activityId: first?.id ?? null, role: first?.role ?? null });
  }
  const chosen = new Map();
  for (const { id } of suggestions) {
    for (const item of choices) {
      if (item.id === id && !chosen.has(item.activityId)) chosen.set(item.activityId, item);
    }
  }
  return [...chosen.values()].slice(0, 3);
}
