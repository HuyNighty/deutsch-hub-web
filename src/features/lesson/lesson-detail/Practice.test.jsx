import { describe, expect, it } from "vitest";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { AxiosError } from "axios";
import { setHttpHandler } from "@/test/http";
import { getSessionGeneration, rotateAuthSession } from "@/shared/auth/auth-session";
import { loginResult, mountSession, refreshResult, seedSession } from "@/test/session-fixtures";
import LessonDetail from "./index";
import { learnerLessonKey } from "./services/learner-lesson-query";
import { selectLessonContent } from "./services/lesson-content";
import { parseAttempt, parseDefinition, parseHistory, parseReceipt } from "./services/practice.service";
import { courseId, lessonId, nextLessonId, structuredLesson, uuid } from "./test/structured-lesson-fixture";

const contract = "practice-v1";
const fp = contract + ":" + "a".repeat(64);
const textFp = "v1:" + "b".repeat(64);
const date = "2026-12-07T06:30:00.123456Z";
const activityId = uuid(90);
const definitionId = uuid(91);
const quizRevisionId = uuid(92);
const quizItem = uuid(93);
const attemptId = uuid(94);
const startId = uuid(95);
const button = (name) => screen.getByRole("button", { name, exact: true });
const route = "/my-learning/courses/:courseId/lessons/:lessonId";
const path = (id) => `/my-learning/courses/${courseId}/lessons/${id}`;
const next = () => button("Câu 2");
const activePanel = () => screen.getByRole("region", { name: "Lượt luyện tập hiện tại" });

function mixed(available = true) {
  const lesson = structuredLesson();
  lesson.learningContract = contract;
  lesson.activityFingerprints = Object.fromEntries(lesson.milestones.flatMap(({ activities }) =>
    activities.map(({ id }) => [id, textFp])));
  if (available) lesson.activityFingerprints[activityId] = fp;
  lesson.milestones[0].activities.push({
    id: activityId, role: "PRACTICE", orderIndex: 2, contentRefs: [quizItem],
    practice: { definitionId, available },
  });
  lesson.items.push({
    ...lesson.items[0], type: "QUIZ", textFormat: "PLAIN_TEXT", structuredText: null,
    id: quizItem, quizId: uuid(96), orderIndex: 6, title: "Lời chào",
  });
  return lesson;
}

const questions = Array.from({ length: 3 }, (_, order) => ({
  questionId: uuid(100 + order),
  type: "SINGLE_CHOICE", order, prompt: `Đề bài ${order + 1}`, maxPoints: 1,
  options: [{ answerId: uuid(110 + order), text: "Hallo!", order: 0 },
    { answerId: uuid(120 + order), text: "Tschüss!", order: 1 }],
}));
const identity = { activityId, definitionId, quizRevisionId, contentFingerprint: fp };
const defaults = { maxScore: 3, passingScore: 2 };
const definition = (openAttemptId, canWrite = true) =>
  ({ ...identity, ...defaults, openAttemptId, canWrite, policyId: "PRACTICE_POLICY_V1", questions });
const newAttempt = (id = attemptId) => ({
  summary: { ...identity, ...defaults, attemptId: id, status: "OPEN", version: 0, score: null,
    startedAt: date, updatedAt: date, endedAt: null },
  canWrite: true, disclosure: "FULL",
  questions: questions.map((entry) => ({ ...entry, status: "UNANSWERED", maxHintLevel: 0, revealedHints: [], evaluation: null })),
});
const fact = { source: "PRACTICE_PASSED", creditedAt: date };
const receiptBase = (intent, id = attemptId, attemptVersion = 1) =>
  ({ commandId: intent.commandId, attemptId: id, attemptVersion, recordedAt: date });

function learningState(lesson, model) {
  const count = (activities) => ({
    eligibleActivities: activities.length,
    creditedActivities: activities.filter(({ currentCredit }) => currentCredit).length,
    coveragePercent: activities.length ? (activities.some(({ currentCredit }) => currentCredit) ? 14.29 : 0) : null,
  });
  const milestones = lesson.milestones.map(({ id, activities }) => {
    const relevant = activities.filter((entry) => lesson.activityFingerprints?.[entry.id]).map((entry) => ({
      activityId: entry.id, contentFingerprint: lesson.activityFingerprints[entry.id],
      hasHistoricalCredit: !!model.credit && entry.id === activityId,
      currentCredit: entry.id === activityId ? model.credit : null,
    }));
    return { milestoneId: id, coverage: count(relevant), activities: relevant };
  });
  return {
    lessonId: lesson.id, learningContract: lesson.learningContract, canWrite: model.canWrite,
    position: { activityId: model.position, checkpointVersion: model.positionVersion, updatedAt: null },
    resumeActivityId: model.position ?? uuid(30), recommendedNextActivityId: uuid(30),
    lessonCoverage: { ...count(milestones.flatMap(({ activities }) => activities)), eligibleMilestones: 3 }, milestones,
  };
}

function ok(config, result) {
  return { config, status: 200, data: { code: 200, result } };
}

function fail(config, status, code) {
  throw new AxiosError("Mock rejection", AxiosError.ERR_BAD_REQUEST, config, null,
    { config, status, data: { code, message: "Mock business error" } });
}

function disconnect(config) {
  throw new AxiosError("Mock lost response", AxiosError.ERR_NETWORK, config);
}

function gate() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function setup(options = {}) {
  seedSession();
  const model = {
    lesson: mixed(), attempt: options.open ? newAttempt() : null, canWrite: true,
    credit: null, position: activityId, positionVersion: 1, history: [], ...options.model,
  };
  const calls = [];
  const writes = () => calls.filter(({ method, suffix }) => method !== "get" && suffix.includes("/practice"));
  const reads = (suffix) => calls.filter((entry) => entry.method === "get" && entry.suffix.endsWith(suffix));

  function commit(body, suffix) {
    if (suffix.endsWith("/attempts")) {
      model.attempt = newAttempt(startId);
      return { ...receiptBase(body, startId, 0), created: true, contentFingerprint: fp };
    }
    const { attempt } = model;
    const question = attempt.questions.find(({ questionId }) => suffix.includes(questionId));
    attempt.summary.version += 1;
    const common = receiptBase(body, attempt.summary.attemptId, attempt.summary.version);
    if (suffix.endsWith("/hint")) {
      const hint = { level: body.level, text: body.level === 4 ? "Hallo!" : `Gợi ý đã nhận H${body.level}` };
      if (body.level === 4) hint.answerId = question.options[0].answerId;
      question.maxHintLevel = Math.max(question.maxHintLevel, body.level);
      question.revealedHints = [...question.revealedHints.filter(({ level }) => level !== body.level), hint]
        .sort((a, b) => a.level - b.level);
      return { ...common, questionId: question.questionId, hint, maxHintLevel: question.maxHintLevel };
    }
    if (suffix.endsWith("/answer")) {
      if (question.status === "EVALUATED") throw new Error("Mock answer submitted twice");
      const correct = body.answerId === question.options[0].answerId;
      question.status = "EVALUATED";
      question.evaluation = { questionId: question.questionId, selectedAnswerId: body.answerId, correct,
        earnedPoints: Number(correct && question.maxHintLevel < 4), maxHintLevel: question.maxHintLevel,
        feedback: correct ? "Đúng rồi." : "Thử lại lần sau.", explanation: "Giải thích từ máy chủ.", evaluatedAt: date };
      return { ...common, evaluation: question.evaluation };
    }
    attempt.summary.endedAt = date;
    attempt.canWrite = false;
    if (suffix.endsWith("/abandon")) {
      attempt.summary.status = "ABANDONED";
      return { ...common, status: "ABANDONED", abandonedAt: date };
    }
    const score = options.score ?? attempt.questions.reduce((sum, entry) => sum + (entry.evaluation?.earnedPoints ?? 0), 0);
    attempt.summary.status = score >= 2 ? "PASSED" : "FAILED";
    attempt.summary.score = score;
    for (const entry of attempt.questions) if (entry.status === "UNANSWERED") entry.status = "UNANSWERED_FINAL";
    if (score >= 2) model.credit = fact;
    return { ...common, ...defaults, status: attempt.summary.status, score, finalizedAt: date,
      credit: score >= 2 ? { ...fact, activityId, contentFingerprint: fp, evidenceAttemptId: attempt.summary.attemptId } : null };
  }

  setHttpHandler(async (config) => {
    const match = config.url.match(/^\/me\/courses\/[^/]+\/lessons\/([^/]+)(.*)$/);
    if (!match) throw new Error("Unexpected request");
    const [, id, suffix] = match;
    const body = config.data ? JSON.parse(config.data) : null;
    const params = config.params;
    calls.push({ method: config.method, suffix, body, id, params });
    const copy = (value) => ok(config, structuredClone(value));
    if (!suffix) return copy(id === lessonId ? model.lesson : structuredLesson({ id }));
    if (suffix === "/learning-state") return copy(learningState(model.lesson, model));
    if (suffix === "/learning-position") {
      model.position = body.activityId;
      model.positionVersion += 1;
      return copy({ activityId: model.position, checkpointVersion: model.positionVersion, updatedAt: date });
    }
    if (config.method !== "get") {
      return options.mutate ? options.mutate({ config, body, suffix, model, commit, writes }) : copy(commit(body, suffix));
    }
    if (suffix.endsWith("/practice")) {
      return copy(definition(model.attempt?.summary.status === "OPEN" ? model.attempt.summary.attemptId : null, model.canWrite));
    }
    if (suffix.endsWith("/attempts")) {
      return options.history ? options.history(config, model, copy) : copy({
        items: [...(model.attempt ? [model.attempt.summary] : []), ...model.history], nextCursor: null,
      });
    }
    if (options.attemptRead) {
      const response = options.attemptRead(config, model, copy);
      if (response) return response;
    }
    if (!model.attempt || !suffix.endsWith(model.attempt.summary.attemptId)) return fail(config, 404, 6018);
    return copy({ ...model.attempt, canWrite: model.canWrite && model.attempt.canWrite });
  });

  const app = mountSession([{ path: route, element: <LessonDetail /> }], { path: path(lessonId), strict: false });
  return { ...app, user: userEvent.setup(), model, calls, reads, writes, commit };
}

async function resume(app) {
  await app.user.click(await screen.findByRole("button", { name: "Tiếp tục lượt làm" }));
  await screen.findByText("Đề bài 1");
}

async function navigate(app, id) {
  await act(() => app.router.navigate(path(id)));
}

async function issue(app, kind) {
  if (kind === "start") return app.user.click(await screen.findByRole("button", { name: "Bắt đầu luyện tập" }));
  await resume(app);
  if (kind === "hint") return app.user.click(button("H2"));
  if (kind === "answer") {
    await app.user.click(within(activePanel()).getByRole("radio", { name: "Hallo!" }));
    return app.user.click(button("Gửi câu trả lời"));
  }
  if (kind === "finalize") {
    await app.user.click(button("Nộp bài"));
    expect(app.writes()).toHaveLength(0);
    return app.user.click(button("Xác nhận nộp bài"));
  }
  return app.user.click(button("Bỏ lượt làm"));
}

describe("mixed lesson contract", () => {
  it.each([true, false])("parses visible Practice with availability %s", (available) => {
    const { milestones } = selectLessonContent(mixed(available), lessonId);
    const practice = milestones[0].activities[2];
    expect(practice.role).toBe("PRACTICE");
    expect(practice.contentFingerprint).toBe(available ? fp : null);
  });
  it.each([
    (value) => { delete value.learningContract; },
    (value) => { value.activityFingerprints[activityId] = textFp; },
    (value) => { value.activityFingerprints[uuid(30)] = fp; },
    (value) => { value.milestones[0].activities[2].practice.available = false; },
    (value) => { value.milestones[0].activities[2].contentRefs = [quizItem, uuid(10)]; },
    (value) => { value.milestones[0].activities[2].contentRefs = [uuid(10)]; },
    (value) => { value.milestones[0].activities[2].contentRefs = [uuid(999)]; },
    (value) => { value.items.at(-1).quizId = null; },
  ])("fails closed on a contradictory mixed record %#", (alter) => {
    const value = mixed();
    alter(value);
    expect(() => selectLessonContent(value, lessonId)).toThrow();
  });
  it("rejects mixed Learning State fingerprints and credit sources that contradict rendered content", async () => {
    const app = setup({ model: { credit: { ...fact, source: "SELF_REPORTED" } } });
    await screen.findByText(/Trạng thái học chưa khả dụng/);
    expect(screen.queryByRole("button", { name: "Bắt đầu luyện tập" })).toBeNull();
    expect(app.reads("/practice")).toHaveLength(0);
  });
  it("preserves the visible unavailable Activity outside canonical coverage and position", async () => {
    const app = setup({ model: { lesson: mixed(false), position: null } });
    await screen.findByText("6/7 hoạt động hiện đủ điều kiện tính tiến độ.");
    await app.user.click(button("Luyện tập"));
    expect(screen.getByText("Hoạt động luyện tập hiện không khả dụng.")).toBeVisible();
    expect(app.calls.some(({ method }) => method === "put")).toBe(false);
    expect(app.reads("/practice")).toHaveLength(0);
  });
});

describe("Practice response records", () => {
  it("checks identity, ordered options and disclosure and rejects hidden answer keys", () => {
    const value = definition(null);
    expect(parseDefinition(value, identity)).toEqual(value);
    expect(() => parseDefinition({ ...value, definitionId: uuid(5) }, identity)).toThrow();
    const invalid = structuredClone(value);
    invalid.questions[0].options[0].correct = true;
    expect(() => parseDefinition(invalid, identity)).toThrow();
    invalid.questions.reverse();
    expect(() => parseDefinition(invalid, identity)).toThrow();
    const attempt = newAttempt();
    expect(parseAttempt(attempt, activityId, attemptId)).toEqual(attempt);
    expect(() => parseAttempt({ ...attempt, disclosure: "RECEIPT", canWrite: false }, activityId, attemptId)).toThrow();
    expect(parseAttempt({ ...attempt, disclosure: "RECEIPT", canWrite: false, questions: null }, activityId, attemptId).questions).toBeNull();
    expect(() => parseHistory({ items: [{ ...attempt.summary, activityId: uuid(1) }], nextCursor: null }, activityId)).toThrow();
    expect(() => parseReceipt(receiptBase({ commandId: uuid(4) }), {
      kind: "abandon", attemptId, attemptVersion: 2, body: { commandId: uuid(4) },
    }, activityId)).toThrow();
  });
});

describe("Practice commands and durable readback", () => {
  it.each(["start", "hint", "answer", "finalize", "abandon"])("reconciles %s across A → B → A", async (kind) => {
    const released = gate();
    const sent = gate();
    const app = setup({ open: kind !== "start", score: 2, mutate: async ({ config, body, suffix, commit }) => {
      sent.resolve();
      await released.promise;
      return ok(config, commit(body, suffix));
    } });
    await issue(app, kind);
    await sent.promise;
    await navigate(app, nextLessonId);
    await screen.findByRole("button", { name: "Từ vựng" });
    await navigate(app, lessonId);
    await screen.findByText("Đang kiểm tra thay đổi với máy chủ…");
    await waitFor(() => expect(app.reads("/practice").length).toBeGreaterThanOrEqual(2));
    if (kind !== "start") {
      await screen.findByText("Đề bài 1");
      await app.user.click(next());
    }
    const before = app.reads("/practice").length;
    await act(async () => { released.resolve(); });
    await waitFor(() => expect(app.reads("/practice").length).toBeGreaterThan(before));
    await waitFor(() => expect(screen.queryByText("Đang kiểm tra thay đổi với máy chủ…")).toBeNull());
    if (kind === "start") {
      expect(await screen.findByText("Đề bài 1")).toBeVisible();
      expect(app.writes()[0].body).toEqual({ commandId: expect.any(String), contentFingerprint: fp });
    } else {
      expect(await within(activePanel()).findByText("Đề bài 2")).toBeVisible();
      await app.user.click(within(activePanel()).getByRole("button", { name: /^Câu 1/ }));
      if (kind === "hint") expect(screen.getByText("Gợi ý đã nhận H2", { exact: false })).toBeVisible();
      if (kind === "answer") expect(screen.getByText("Giải thích từ máy chủ.")).toBeVisible();
      if (kind === "finalize") expect(screen.getByText("Đã đạt yêu cầu luyện tập ở phiên bản hiện tại.")).toBeVisible();
      if (kind === "abandon") expect(within(activePanel()).getByText("Đã bỏ lượt")).toBeVisible();
    }
    expect(app.writes()).toHaveLength(1);
    expect(app.calls.filter(({ suffix, id }) => id === nextLessonId && suffix.includes("/practice"))).toHaveLength(0);
  });

  it.each([0, 1, 2, 3])("renders the authoritative final score %s and refreshes current credit", async (score) => {
    const app = setup({ open: true, score, model: { credit: score === 1 ? fact : null } });
    await issue(app, "finalize");
    expect(await within(activePanel()).findByText(`${score}/3 điểm · Cần 2 điểm để đạt`)).toBeVisible();
    expect(app.writes()[0].body.allowUnanswered).toBe(true);
    expect(app.reads("/learning-state").length).toBeGreaterThan(1);
    const credited = score >= 1;
    expect(!!screen.queryByText("Đã đạt yêu cầu luyện tập ở phiên bản hiện tại.")).toBe(credited);
    expect(app.calls.some(({ suffix }) => suffix.endsWith("/credit"))).toBe(false);
  });

  it.each([0, 1, 2, 3, 4])("shows H%s and submits a UUID without client score", async (level) => {
    const app = setup({ open: true });
    await resume(app);
    if (level) {
      await app.user.click(button(`H${level}`));
      await screen.findByText(`Mức gợi ý cao nhất đã dùng · H${level}`);
      await app.user.click(button(`Ẩn H${level}`));
      expect(screen.getByText(`Mức gợi ý cao nhất đã dùng · H${level}`)).toBeVisible();
      if (level === 4) expect(screen.queryByText(/Gợi ý đã nhận H[1-3]/)).toBeNull();
    }
    await app.user.click(within(activePanel()).getByRole("radio", { name: "Hallo!" }));
    expect(app.writes()).toHaveLength(level ? 1 : 0);
    await app.user.click(button("Gửi câu trả lời"));
    expect(await screen.findByText(level === 4 ? "Đúng · 0/1 điểm" : "Đúng · 1/1 điểm")).toBeVisible();
    expect(app.writes().at(-1).body).toEqual({
      commandId: expect.any(String), contentFingerprint: fp, answerId: questions[0].options[0].answerId,
    });
    expect(within(activePanel()).getByRole("radio", { name: "Hallo!" })).toBeDisabled();
    expect(app.calls.some(({ method, suffix }) => method === "put" && suffix === "/learning-position")).toBe(false);
  });

  it("reads through a lost acknowledgment after commit", async () => {
    const app = setup({ open: true, mutate: ({ config, body, suffix, commit }) => {
      commit(body, suffix);
      return disconnect(config);
    } });
    await issue(app, "hint");
    expect(await screen.findByText("Mức gợi ý cao nhất đã dùng · H2")).toBeVisible();
    expect(app.writes()).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Thử lại yêu cầu" })).toBeNull();
  });

  it.each([true, false])("retains immutable recovery after rollback=%s and does not auto-replay", async (rolledBack) => {
    const app = setup({ mutate: ({ config, body, suffix, commit, writes }) => {
      if (writes().length === 1) return rolledBack ? fail(config, 503, 6029) : disconnect(config);
      return ok(config, commit(body, suffix));
    } });
    await issue(app, "start");
    await screen.findByRole("button", { name: "Thử lại yêu cầu" });
    expect(app.writes()).toHaveLength(1);
    if (!rolledBack) {
      await app.user.click(button("Kiểm tra kết quả"));
      await screen.findByText(/Chưa xác nhận được kết quả/);
      expect(app.writes()).toHaveLength(1);
    }
    await app.user.click(button("Thử lại yêu cầu"));
    expect(await screen.findByText("Đề bài 1")).toBeVisible();
    expect(app.writes()).toHaveLength(2);
    expect(app.writes()[0].body).toEqual(app.writes()[1].body);
  });

  it("marks Practice resources stale when the original lesson stays inactive", async () => {
    const released = gate();
    const app = setup({ mutate: async ({ config, body, suffix, commit }) => {
      await released.promise;
      return ok(config, commit(body, suffix));
    } });
    await issue(app, "start");
    await waitFor(() => expect(app.writes()).toHaveLength(1));
    await navigate(app, nextLessonId);
    await screen.findByRole("button", { name: "Từ vựng" });
    const key = [...learnerLessonKey("learner-a", getSessionGeneration(), courseId, lessonId, "practice"),
      activityId, "definition", definitionId, fp];
    const before = app.reads("/practice").length;
    await act(async () => released.resolve());
    await waitFor(() => expect(app.client.getQueryState(key).isInvalidated).toBe(true));
    expect(app.reads("/practice")).toHaveLength(before);
    await navigate(app, lessonId);
    expect(await screen.findByText("Đề bài 1")).toBeVisible();
    expect(app.writes()).toHaveLength(1);
  });

  it.each([false, true])("settles only for the original authenticated session (replacement=%s)", async (replace) => {
    const held = gate();
    const app = setup({ open: true, mutate: async ({ config, body, suffix, commit }) => {
      await held.promise;
      if (replace) return ok(config, { ...receiptBase(body), questionId: questions[0].questionId,
        maxHintLevel: 2, hint: { level: 2, text: "Old session hint" } });
      return ok(config, commit(body, suffix));
    } });
    await issue(app, "hint");
    await waitFor(() => expect(app.writes()).toHaveLength(1));
    const generation = getSessionGeneration();
    const oldKey = learnerLessonKey("learner-a", generation, courseId, lessonId, "practice");
    if (replace) {
      await act(async () => app.auth.current.setSession(loginResult("learner-b")));
      await waitFor(() => expect(screen.getByTestId("auth")).toHaveTextContent("AUTHENTICATED:learner-b"));
    } else {
      await act(async () => rotateAuthSession(refreshResult(), generation));
      expect(getSessionGeneration()).toBe(generation);
    }
    await act(async () => held.resolve());
    if (replace) {
      expect(screen.queryByText("Old session hint")).toBeNull();
      expect(app.client.getQueryCache().findAll({ queryKey: oldKey })).toHaveLength(0);
    } else {
      expect(await screen.findByText("Mức gợi ý cao nhất đã dùng · H2")).toBeVisible();
    }
    expect(app.writes()).toHaveLength(1);
  });

  it("ignores a delayed pre-settlement Attempt read", async () => {
    const heldWrite = gate();
    const older = gate();
    const oldStarted = gate();
    let attemptReads = 0;
    const app = setup({
      open: true,
      mutate: async ({ config, body, suffix, commit }) => {
        await heldWrite.promise;
        return ok(config, commit(body, suffix));
      },
      attemptRead: (config, model, copy) => {
        attemptReads += 1;
        if (attemptReads !== 3) return;
        const snapshot = structuredClone(model.attempt);
        oldStarted.resolve();
        return older.promise.then(() => copy(snapshot));
      },
    });
    await issue(app, "hint");
    await navigate(app, nextLessonId);
    await screen.findByRole("button", { name: "Từ vựng" });
    await navigate(app, lessonId);
    await oldStarted.promise;
    await act(async () => heldWrite.resolve());
    expect(await screen.findByText("Mức gợi ý cao nhất đã dùng · H2")).toBeVisible();
    await act(async () => older.resolve());
    expect(screen.getByText("Mức gợi ý cao nhất đã dùng · H2")).toBeVisible();
    expect(app.writes()).toHaveLength(1);
  });

  it("keeps a locked answer and refreshes after 6022", async () => {
    const app = setup({ open: true, mutate: ({ config, body, suffix, commit }) => {
      commit({ ...body, answerId: questions[0].options[1].answerId }, suffix);
      return fail(config, 409, 6022);
    } });
    await issue(app, "answer");
    expect(await screen.findByText("Câu trả lời đã được khóa.")).toBeVisible();
    expect(await screen.findByText("Chưa đúng · 0/1 điểm")).toBeVisible();
    expect(within(activePanel()).getByRole("radio", { name: "Tschüss!" })).toBeChecked();
    expect(app.writes()).toHaveLength(1);
  });

  it("requires an explicit new confirmation after 6025", async () => {
    const app = setup({ open: true, mutate: ({ config, body, suffix, commit, writes }) =>
      writes().length === 1 ? fail(config, 409, 6025) : ok(config, commit(body, suffix)) });
    await issue(app, "finalize");
    expect(await screen.findByText("Hãy xác nhận nộp bài với các câu chưa trả lời.")).toBeVisible();
    expect(app.writes()).toHaveLength(1);
    await app.user.click(button("Nộp bài"));
    expect(app.writes()).toHaveLength(1);
    await app.user.click(button("Xác nhận nộp bài"));
    expect(await screen.findByText("0/3 điểm · Cần 2 điểm để đạt")).toBeVisible();
    expect(app.writes()[1].body.commandId).not.toBe(app.writes()[0].body.commandId);
  });

  it("deduplicates history, recovers an invalid cursor, and replaces FULL with RECEIPT", async () => {
    const app = setup({ open: true, history: (config, model, copy) => {
      if (config.params.cursor === "expired") return fail(config, 400, 400);
      return copy({ items: [model.attempt.summary, model.attempt.summary],
        nextCursor: config.params.cursor ? "expired" : "opaque" });
    } });
    await screen.findByRole("button", { name: "Tiếp tục lượt làm" });
    await app.user.click(button("Lịch sử lượt làm"));
    await app.user.click(await screen.findByRole("button", { name: "Tải thêm" }));
    await waitFor(() => expect(app.reads("/attempts")).toHaveLength(2));
    expect(screen.getAllByRole("button", { name: "Xem lại" })).toHaveLength(1);
    await app.user.click(button("Tải thêm"));
    expect(await screen.findByText("Trang lịch sử đã hết hiệu lực.")).toBeVisible();
    await app.user.click(button("Tải lại trang đầu"));
    await app.user.click(await screen.findByRole("button", { name: "Xem lại" }));
    expect(await screen.findByText("Đề bài 1")).toBeVisible();
    app.model.attempt = { ...app.model.attempt, disclosure: "RECEIPT", questions: null, canWrite: false };
    await act(async () => app.client.invalidateQueries({
      queryKey: [...learnerLessonKey("learner-a", getSessionGeneration(), courseId, lessonId, "practice"),
        activityId, "review", definitionId, fp, attemptId], exact: true,
    }));
    expect(await screen.findByText("Chỉ có thể xem tóm tắt của lượt làm này.")).toBeVisible();
    expect(screen.queryByText("Đề bài 1")).toBeNull();
    expect(app.writes()).toHaveLength(0);
  });

  it("retires stale binding evidence even when the restored fingerprint is identical", async () => {
    const app = setup({ open: true, mutate: ({ config, model }) => {
      model.attempt = { ...model.attempt, summary: { ...model.attempt.summary, status: "STALE" },
        canWrite: false, disclosure: "RECEIPT", questions: null };
      return fail(config, 409, 6017);
    } });
    await issue(app, "hint");
    await screen.findByText("Nội dung đã thay đổi. Hãy tải lại bài học.");
    expect(screen.queryByText("Đề bài 1")).toBeNull();
    expect(button("Bắt đầu luyện tập")).toBeEnabled();
    await app.user.click(button("Lịch sử lượt làm"));
    await app.user.click(await screen.findByRole("button", { name: "Xem lại" }));
    expect(await screen.findByText("Chỉ có thể xem tóm tắt của lượt làm này.")).toBeVisible();
    expect(app.writes()).toHaveLength(1);
  });

  it("removes write and replay controls when enrollment changes during settlement", async () => {
    const app = setup({ open: true, mutate: ({ config, model }) => {
      model.canWrite = false;
      return fail(config, 409, 8005);
    } });
    await issue(app, "hint");
    await screen.findByText("Chế độ ôn tập chỉ đọc.", { exact: true });
    expect(screen.queryByRole("button", { name: "Thử lại yêu cầu" })).toBeNull();
    expect(screen.queryByRole("button", { name: "H2" })).toBeNull();
    expect(await screen.findByText("Đề bài 1")).toBeVisible();
    expect(app.writes()).toHaveLength(1);
  });
});
