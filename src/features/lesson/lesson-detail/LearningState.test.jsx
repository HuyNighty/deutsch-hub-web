import { AxiosError } from "axios";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import { getSessionGeneration, rotateAuthSession } from "@/shared/auth/auth-session";
import { deferred, ok, setHttpHandler } from "@/test/http";
import { loginResult, mountSession, refreshResult, seedSession } from "@/test/session-fixtures";
import LessonDetail from "./index";
import { learnerLessonKey } from "./services/learner-lesson-query";
import { courseId, lessonId, nextLessonId, structuredLesson, uuid } from "./test/structured-lesson-fixture";

const route = "/my-learning/courses/:courseId/lessons/:lessonId";
const path = (id = lessonId) => "/my-learning/courses/" + courseId + "/lessons/" + id;
const first = uuid(30);
const second = uuid(31);
const third = uuid(32);
const oldToken = "v1:" + "a".repeat(64);
const newToken = "v1:" + "b".repeat(64);
const time = "2026-12-07T06:30:00.123456Z";
const fact = { source: "SELF_REPORTED", creditedAt: time };
const button = (name) => screen.getByRole("button", { name, exact: true });
const nav = () => within(screen.getByRole("navigation", { name: "Hoạt động" }));
const current = () => nav().getByRole("button", { current: "step" });
const summary = () => screen.getByRole("region", { name: "Tiến độ hoạt động hiện tại" });
const accept = () => button("Xác nhận hoạt động");

function detail(overrides = {}) {
  const content = structuredLesson(overrides);
  return { ...content, activityFingerprints: Object.fromEntries(
    content.milestones.flatMap(({ activities }) => activities.map(({ id }) => [id, oldToken])),
  ) };
}

function canonical(content, { saved = null, version = 0, credited = [], history = [], canWrite = true,
  percentage, recommended } = {}) {
  const sorted = (values) => [...values].sort((a, b) => a.orderIndex - b.orderIndex);
  const count = (activities) => {
    const eligibleActivities = activities.length;
    const creditedActivities = activities.filter((entry) => entry.currentCredit).length;
    return { eligibleActivities, creditedActivities,
      coveragePercent: eligibleActivities ? 100 * creditedActivities / eligibleActivities : null };
  };
  const milestones = sorted(content.milestones).map((milestone) => {
    const activities = sorted(milestone.activities).filter(({ id }) => content.activityFingerprints[id])
      .map(({ id }) => ({ activityId: id, contentFingerprint: content.activityFingerprints[id],
        currentCredit: credited.includes(id) ? fact : null,
        hasHistoricalCredit: history.includes(id) || credited.includes(id) }));
    return { milestoneId: milestone.id, activities, coverage: count(activities) };
  });
  const activities = milestones.flatMap((milestone) => milestone.activities);
  return {
    lessonId: content.id, canWrite,
    position: { activityId: saved, checkpointVersion: version, updatedAt: version ? time : null },
    resumeActivityId: saved ?? activities[0]?.activityId ?? null,
    recommendedNextActivityId: recommended === undefined
      ? activities.find((entry) => !entry.currentCredit)?.activityId ?? null : recommended,
    lessonCoverage: { ...count(activities), ...(percentage === undefined ? {} : { coveragePercent: percentage }),
      eligibleMilestones: milestones.filter(({ activities }) => activities.length).length },
    milestones,
  };
}

function rejection(config, status, code) {
  throw new AxiosError("Mock rejection", AxiosError.ERR_BAD_REQUEST, config, null,
    { config, status, data: { code, message: "Mock business error" } });
}

function network(config) {
  throw new AxiosError("Mock connection lost", AxiosError.ERR_NETWORK, config);
}

function setup(options = {}) {
  seedSession();
  const model = { detail: detail(), ...options.model };
  model.state ??= canonical(model.detail);
  const calls = [];
  const http = vi.fn((config) => {
    const match = config.url.match(/^\/me\/courses\/[^/]+\/lessons\/([^/]+)(.*)$/);
    if (!match) throw new Error("Unexpected request " + config.url);
    const [, id, suffix] = match;
    const body = config.data ? JSON.parse(config.data) : undefined;
    calls.push({ method: config.method, suffix, id, body, generation: config._sessionGeneration });
    if (config.method === "get" && !suffix) return options.detailRead?.(config, id, model) ?? ok(config, model.detail);
    if (config.method === "get" && suffix === "/learning-state") {
      return options.stateRead?.(config, id, model) ?? ok(config, model.state);
    }
    if (config.method === "put" && suffix === "/learning-position") {
      if (options.position) return options.position(config, body, model);
      model.state = { ...model.state, resumeActivityId: body.activityId,
        position: { activityId: body.activityId, checkpointVersion: body.expectedCheckpointVersion + 1, updatedAt: time } };
      return ok(config, model.state.position);
    }
    if (config.method === "put" && suffix.endsWith("/credit") && options.credit) {
      return options.credit(config, body, model, suffix.split("/")[2]);
    }
    throw new Error("Unexpected request " + config.method + " " + config.url);
  });
  setHttpHandler(http);
  const app = mountSession([{ path: route, element: <LessonDetail /> }], { path: path(), strict: options.strict ?? true });
  const writes = (kind) => calls.filter(({ method, suffix }) => method === "put" && (!kind || suffix.endsWith(kind)));
  const reads = (suffix) => calls.filter(({ method, suffix: target }) => method === "get" && target === suffix);
  function key(resource, id = lessonId) {
    return learnerLessonKey(app.auth.current.user?.id, getSessionGeneration(), courseId, id, resource);
  }
  async function refresh() {
    await act(async () => {
      await Promise.all([app.client.invalidateQueries({ queryKey: key("detail"), exact: true }),
        app.client.invalidateQueries({ queryKey: key("learning-state"), exact: true })]);
    });
  }
  return { ...app, model, calls, reads, writes, refresh, key, user: userEvent.setup() };
}

async function ready() {
  await screen.findByRole("heading", { name: "Tiến độ hoạt động hiện tại" });
}

function countWrites(app, expected) {
  expect(app.writes().map(({ suffix, body }) => [suffix, body])).toEqual(expected);
  expect(app.calls.some(({ suffix }) => suffix === "/complete")).toBe(false);
}

describe("Learner Learning State contract", () => {
  it("resumes a saved ID without a write, separates recommendation, then writes exact position and credit requests", async () => {
    const lesson = detail();
    const app = setup({
      model: { detail: lesson, state: canonical(lesson, { saved: second, version: 4, percentage: 42.5 }) },
      credit: (config, body, model, id) => {
        model.state = canonical(model.detail, { saved: third, version: 5, credited: [id] });
        return ok(config, { activityId: id, contentFingerprint: body.contentFingerprint, ...fact });
      },
    });
    await ready();
    expect(current()).toHaveAccessibleName("Từ vựng");
    expect(within(summary()).getByRole("progressbar", { name: "Bài học" })).toHaveAttribute("value", "42.5");
    expect(within(summary()).getByText(/Gợi ý tiếp theo/)).toBeVisible();
    countWrites(app, []);
    await app.user.click(button("Tiếp tục"));
    await screen.findByText("Đã lưu vị trí đang xem.");
    expect(current()).toHaveAccessibleName("Hội thoại");
    await app.user.click(accept());
    await screen.findByText("Đã xác nhận nội dung hiện tại.");
    countWrites(app, [
      ["/learning-position", { activityId: third, expectedCheckpointVersion: 4 }],
      ["/activities/" + third + "/credit", { contentFingerprint: oldToken }],
    ]);
    expect(app.reads("/learning-state")).toHaveLength(3);
    expect(app.calls.every(({ generation }) => generation === getSessionGeneration())).toBe(true);
    expect(app.client.getQueryData(app.key("detail")).id).toBe(lessonId);
    expect(app.client.getQueryData(app.key("learning-state")).lessonId).toBe(lessonId);
  });

  it("pins the initially selected UUID across canonical reorder before any user navigation", async () => {
    const app = setup();
    await ready();
    expect(current()).toHaveAccessibleName("Hội thoại");
    const retainedTitle = app.model.detail.milestones[0].title;
    app.model.detail = structuredClone(app.model.detail);
    app.model.detail.milestones[0].orderIndex = 8;
    app.model.detail.milestones[0].activities[0].orderIndex = 7;
    app.model.state = canonical(app.model.detail);
    await app.refresh();
    expect(screen.getByRole("heading", { name: retainedTitle })).toBeVisible();
    expect(current()).toHaveAccessibleName("Hội thoại");
    expect(app.model.state.resumeActivityId).toBe(third);
    await app.user.click(button("Tiếp tục từ vị trí học"));
    expect(screen.getByRole("heading", { name: app.model.detail.milestones[1].title })).toBeVisible();
    countWrites(app, []);
  });

  it("uses the canonical resume fallback for removed or ineligible IDs without writing and preserves the checkpoint version", async () => {
    const lesson = detail();
    const app = setup({ model: { detail: lesson, state: canonical(lesson, { saved: second, version: 3 }) } });
    await ready();
    expect(current()).toHaveAccessibleName("Từ vựng");
    app.model.detail = structuredClone(app.model.detail);
    delete app.model.detail.activityFingerprints[second];
    app.model.state = canonical(app.model.detail, { version: 3 });
    await app.refresh();
    await waitFor(() => expect(current()).toHaveAccessibleName("Hội thoại"));
    expect(nav().queryByRole("button", { name: "Từ vựng" })).not.toBeInTheDocument();
    countWrites(app, []);
    await app.user.click(button("Lưu vị trí"));
    await screen.findByText("Đã lưu vị trí đang xem.");
    countWrites(app, [["/learning-position", { activityId: first, expectedCheckpointVersion: 3 }]]);
  });

  it("confirms only by explicit action, suppresses duplicate clicks and waits for canonical credit", async () => {
    const response = deferred();
    const app = setup({ credit: (config, body, model, id) => response.promise.then(() => {
      model.state = canonical(model.detail, { credited: [id] });
      return ok(config, { activityId: id, ...body, ...fact });
    }) });
    await ready();
    await app.user.click(button("Tiếng Anh"));
    countWrites(app, []);
    act(() => { fireEvent.click(accept()); fireEvent.click(accept()); });
    expect(await screen.findByText("Đang xác nhận hoạt động…")).toBeVisible();
    expect(accept()).toBeDisabled();
    expect(screen.queryByText("Đã xác nhận nội dung hiện tại.")).not.toBeInTheDocument();
    expect(app.writes("credit")).toHaveLength(1);
    await act(async () => response.resolve());
    expect(await screen.findByText("Đã xác nhận nội dung hiện tại.")).toBeVisible();
    expect(app.writes("credit")).toHaveLength(1);
  });

  it.each(["fingerprints", "activity order", "milestone grouping", "lesson identity"])(
    "withholds coverage for mismatched %s and performs one paired automatic recovery",
    async (kind) => {
      const lesson = detail();
      const state = canonical(lesson);
      if (kind === "fingerprints") state.milestones[0].activities[0].contentFingerprint = newToken;
      if (kind === "activity order") state.milestones[0].activities.reverse();
      if (kind === "milestone grouping") state.milestones.reverse();
      if (kind === "lesson identity") state.lessonId = nextLessonId;
      const app = setup({ model: { detail: lesson, state } });
      await screen.findByText("Nội dung và trạng thái học chưa khớp.");
      await waitFor(() => expect(app.reads("/learning-state")).toHaveLength(2));
      await waitFor(() => expect(button("Tải lại trạng thái học")).toBeVisible());
      expect(app.reads("")).toHaveLength(2);
      expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
      expect(screen.queryByRole("button", { name: "Xác nhận hoạt động" })).not.toBeInTheDocument();
      await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
      expect(current()).toHaveAccessibleName("Từ vựng");
      countWrites(app, []);
      app.model.state = canonical(app.model.detail);
      await app.user.click(button("Tải lại trạng thái học"));
      await ready();
      expect(app.reads("/learning-state")).toHaveLength(3);
      expect(current()).toHaveAccessibleName("Từ vựng");
      countWrites(app, []);
    },
  );

  it("uses the rendered fingerprint, handles 6017 with paired refresh and requires explicit reconfirmation", async () => {
    let attempts = 0;
    const app = setup({ credit: (config, body, model, id) => {
      if (++attempts === 1) {
        model.detail = structuredClone(model.detail);
        model.detail.activityFingerprints[first] = newToken;
        model.detail.items[0].structuredText.contextVi = "Bối cảnh cập nhật";
        model.state = canonical(model.detail, { history: [first] });
        return rejection(config, 409, 6017);
      }
      model.state = canonical(model.detail, { credited: [id] });
      return ok(config, { activityId: id, ...body, ...fact });
    } });
    await ready();
    await app.user.click(accept());
    await screen.findByText("Bối cảnh cập nhật");
    await screen.findByText("Bạn đã xác nhận phiên bản trước. Nội dung hiện tại chưa được xác nhận.");
    expect(screen.getByText("Nội dung đã thay đổi. Hãy xem lại trước khi xác nhận.")).toBeVisible();
    countWrites(app, [["/activities/" + first + "/credit", { contentFingerprint: oldToken }]]);
    expect(app.reads("")).toHaveLength(2);
    await app.user.click(accept());
    await screen.findByText("Đã xác nhận nội dung hiện tại.");
    countWrites(app, [
      ["/activities/" + first + "/credit", { contentFingerprint: oldToken }],
      ["/activities/" + first + "/credit", { contentFingerprint: newToken }],
    ]);
  });

  it("reads back after 6016 and only saves the local choice again on explicit request with the new version", async () => {
    let attempts = 0;
    const app = setup({ position: (config, body, model) => {
      if (++attempts === 1) {
        model.state = canonical(model.detail, { saved: third, version: 4 });
        return rejection(config, 409, 6016);
      }
      model.state = canonical(model.detail, { saved: body.activityId, version: 5 });
      return ok(config, model.state.position);
    } });
    await ready();
    await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    expect(await screen.findByText("Vị trí trên máy chủ có thể đã thay đổi. Hãy lưu lại vị trí bạn chọn.")).toBeVisible();
    expect(current()).toHaveAccessibleName("Từ vựng");
    expect(within(summary()).getByText(app.model.detail.milestones[1].title + " · Hội thoại")).toBeVisible();
    countWrites(app, [["/learning-position", { activityId: second, expectedCheckpointVersion: 0 }]]);
    await app.user.click(button("Lưu vị trí"));
    expect(await screen.findByText("Đã lưu vị trí đang xem.")).toBeVisible();
    countWrites(app, [
      ["/learning-position", { activityId: second, expectedCheckpointVersion: 0 }],
      ["/learning-position", { activityId: second, expectedCheckpointVersion: 4 }],
    ]);
  });

  it("does not replace a newer local selection or enqueue a save after a delayed acknowledgment", async () => {
    const pending = deferred();
    let attempts = 0;
    const app = setup({ position: (config, body, model) => {
      const save = () => {
        model.state = canonical(model.detail, { saved: body.activityId, version: body.expectedCheckpointVersion + 1 });
        return ok(config, model.state.position);
      };
      return ++attempts === 1 ? pending.promise.then(save) : save();
    } });
    await ready();
    await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    await screen.findByText("Đang lưu vị trí…");
    await app.user.click(button("Tiếp tục"));
    expect(screen.getByText(/Một yêu cầu đang xử lý/)).toBeVisible();
    expect(button("Lưu vị trí")).toBeDisabled();
    await act(async () => pending.resolve());
    await waitFor(() => expect(button("Lưu vị trí")).toBeEnabled());
    expect(screen.getByRole("heading", { name: app.model.detail.milestones[1].title })).toBeVisible();
    countWrites(app, [["/learning-position", { activityId: second, expectedCheckpointVersion: 0 }]]);
    await app.user.click(button("Lưu vị trí"));
    await screen.findByText("Đã lưu vị trí đang xem.");
    countWrites(app, [
      ["/learning-position", { activityId: second, expectedCheckpointVersion: 0 }],
      ["/learning-position", { activityId: third, expectedCheckpointVersion: 1 }],
    ]);
  });

  it.each([true, false])("uses canonical evidence after an ambiguous position response, saved=%s", async (committed) => {
    const app = setup({ position: (config, body, model) => {
      if (committed) model.state = canonical(model.detail, { saved: body.activityId, version: 1 });
      return network(config);
    } });
    await ready();
    await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    if (committed) expect(await screen.findByText("Đã lưu vị trí đang xem.")).toBeVisible();
    else expect(await screen.findByText(/Vị trí trên máy chủ có thể đã thay đổi/)).toBeVisible();
    expect(app.reads("/learning-state")).toHaveLength(2);
    expect(app.writes("learning-position")).toHaveLength(1);
    expect(current()).toHaveAccessibleName("Từ vựng");
  });

  it.each([true, false])("reads back ambiguous credit before any explicit retry, credited=%s", async (credited) => {
    let attempts = 0;
    const app = setup({ credit: (config, body, model, id) => {
      if (++attempts === 1) {
        if (credited) model.state = canonical(model.detail, { credited: [id] });
        return network(config);
      }
      model.state = canonical(model.detail, { credited: [id] });
      return ok(config, { activityId: id, ...body, ...fact });
    } });
    await ready();
    await app.user.click(accept());
    if (credited) expect(await screen.findByText("Đã xác nhận nội dung hiện tại.")).toBeVisible();
    else expect(await screen.findByText(/Chưa ghi nhận xác nhận/)).toBeVisible();
    expect(app.writes("credit")).toHaveLength(1);
    expect(app.reads("/learning-state")).toHaveLength(2);
    if (!credited) {
      await app.user.click(accept());
      await screen.findByText("Đã xác nhận nội dung hiện tại.");
      expect(app.writes("credit").map(({ body }) => body)).toEqual([
        { contentFingerprint: oldToken }, { contentFingerprint: oldToken },
      ]);
    }
  });

  it("uses an externally updated canonical version without rebasing selection or writing automatically", async () => {
    const app = setup();
    await ready();
    app.model.state = canonical(app.model.detail, { saved: second, version: 6 });
    await app.refresh();
    expect(current()).toHaveAccessibleName("Hội thoại");
    countWrites(app, []);
    await app.user.click(button("Lưu vị trí"));
    await screen.findByText("Đã lưu vị trí đang xem.");
    countWrites(app, [["/learning-position", { activityId: first, expectedCheckpointVersion: 6 }]]);
  });
});

describe("Scoped Learning State and compatibility", () => {
  it("retains query and selection across a same-session token refresh", async () => {
    const lesson = detail();
    const app = setup({ model: { detail: lesson, state: canonical(lesson, { saved: second, version: 2, canWrite: false }) } });
    await ready();
    const key = app.key("learning-state");
    await act(async () => rotateAuthSession(refreshResult("learner-a"), getSessionGeneration()));
    expect(app.key("learning-state")).toEqual(key);
    expect(current()).toHaveAccessibleName("Từ vựng");
    expect(app.reads("/learning-state")).toHaveLength(1);
    countWrites(app, []);
  });

  it("isolates a delayed Learning State GET when another account signs in", async () => {
    const previous = getSessionGeneration();
    const blocked = deferred(), started = deferred();
    const app = setup({ stateRead: (config, _id, model) => {
      if (config._sessionGeneration !== previous) return ok(config, canonical(model.detail));
      started.resolve();
      return blocked.promise.then(() => ok(config, canonical(model.detail, { saved: second, version: 4, credited: [first] })));
    } });
    await started.promise;
    const oldKey = app.key("learning-state");
    await act(async () => app.auth.current.setSession(loginResult("learner-b")));
    await ready();
    expect(app.key("learning-state")).not.toEqual(oldKey);
    expect(current()).toHaveAccessibleName("Hội thoại");
    await act(async () => blocked.resolve());
    expect(current()).toHaveAccessibleName("Hội thoại");
    expect(screen.queryByText("Đã xác nhận nội dung hiện tại.")).not.toBeInTheDocument();
    expect(app.client.getQueryData(oldKey)).toBeUndefined();
    countWrites(app, []);
  });

  it.each(["credit", "position"])("ignores a delayed %s acknowledgment after account replacement", async (kind) => {
    const pending = deferred(), started = deferred();
    const delay = (config, body, _model, id) => {
      started.resolve();
      return pending.promise.then(() => ok(config, {
        activityId: id ?? body.activityId, checkpointVersion: 1, updatedAt: time, ...body, ...fact,
      }));
    };
    const app = setup({ [kind]: delay });
    await ready();
    if (kind === "credit") await app.user.click(accept());
    else await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    await started.promise;
    const oldKey = app.key("learning-state");
    await act(async () => app.auth.current.setSession(loginResult("learner-b")));
    await ready();
    const readCount = app.reads("/learning-state").length;
    await act(async () => pending.resolve());
    expect(app.reads("/learning-state")).toHaveLength(readCount);
    expect(app.writes()).toHaveLength(1);
    expect(app.client.getQueryData(oldKey)).toBeUndefined();
    expect(current()).toHaveAccessibleName("Hội thoại");
    expect(accept()).toBeEnabled();
  });

  it.each(["GET", "PUT"])("fences a late %s when the lesson route changes", async (method) => {
    const pending = deferred(), started = deferred();
    const next = detail({ id: nextLessonId, title: "Bài học khác" });
    const app = setup({
      detailRead: (config, id, model) => ok(config, id === nextLessonId ? next : model.detail),
      stateRead: (config, id, model) => {
        if (id === nextLessonId) return ok(config, canonical(next));
        if (method === "GET") {
          started.resolve();
          return pending.promise.then(() => ok(config, canonical(model.detail, { saved: second, version: 1 })));
        }
        return ok(config, model.state);
      },
      position: (config, body) => {
        started.resolve();
        return pending.promise.then(() => ok(config, { activityId: body.activityId, checkpointVersion: 1, updatedAt: time }));
      },
    });
    if (method === "PUT") {
      await ready();
      await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    }
    await started.promise;
    await act(async () => app.router.navigate(path(nextLessonId)));
    await ready();
    expect(screen.getByRole("heading", { name: "Bài học khác" })).toBeVisible();
    const before = app.reads("/learning-state").length;
    await act(async () => pending.resolve());
    expect(app.reads("/learning-state")).toHaveLength(before);
    expect(current()).toHaveAccessibleName("Hội thoại");
    expect(app.client.getQueryData(app.key("learning-state", nextLessonId)).position.activityId).toBeNull();
  });

  it("honors COMPLETED read-only state and supports local Recall with independently revealed languages", async () => {
    const lesson = detail();
    const app = setup({ model: { detail: lesson, state: canonical(lesson, {
      canWrite: false, saved: second, version: 2, credited: [second],
    }) } });
    await ready();
    expect(screen.getByText(/Chế độ ôn tập chỉ đọc/)).toBeVisible();
    expect(screen.getByText("Đã xác nhận nội dung hiện tại.")).toBeVisible();
    expect(screen.queryByRole("button", { name: "Lưu vị trí" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Xác nhận hoạt động" })).not.toBeInTheDocument();
    await app.user.click(button("Luyện nhớ từ vựng"));
    const recall = within(screen.getByRole("region", { name: "Thẻ luyện nhớ" }));
    const entry = lesson.items[1].structuredText.entries[0];
    expect(recall.getByText(entry.de, { exact: true })).toHaveAttribute("lang", "de");
    expect(recall.queryByText(entry.en, { exact: true })).not.toBeInTheDocument();
    await app.user.click(button("Hiện nghĩa tiếng Anh"));
    expect(recall.getByText(entry.en, { exact: true })).toHaveAttribute("lang", "en");
    expect(recall.queryByText(entry.vi, { exact: true })).not.toBeInTheDocument();
    await app.user.click(button("Hiện nghĩa tiếng Việt"));
    expect(recall.getByText(entry.vi, { exact: true })).toHaveAttribute("lang", "vi");
    await app.user.click(button("Tiếng Anh"));
    expect(recall.queryByText(entry.en, { exact: true })).not.toBeInTheDocument();
    await app.user.click(button("Thẻ tiếp theo"));
    expect(button("Hiện nghĩa tiếng Việt")).toHaveAttribute("aria-pressed", "false");
    await app.user.click(button("Tiếp tục"));
    countWrites(app, []);
  });

  it("traverses multiple vocabulary references in order and resets card and reveal on fingerprint change", async () => {
    const lesson = detail();
    const vocabulary = lesson.milestones[0].activities[1];
    vocabulary.contentRefs.push(lesson.items[3].id);
    const app = setup({ model: { detail: lesson, state: canonical(lesson, { saved: second, version: 1 }) } });
    await ready();
    await app.user.click(button("Luyện nhớ từ vựng"));
    const entries = lesson.items[1].structuredText.entries;
    for (let index = 0; index < entries.length; index++) await app.user.click(button("Thẻ tiếp theo"));
    const recall = within(screen.getByRole("region", { name: "Thẻ luyện nhớ" }));
    expect(recall.getByText(lesson.items[3].structuredText.entries[0].de, { exact: true })).toBeVisible();
    await app.user.click(button("Hiện nghĩa tiếng Việt"));
    expect(button("Hiện nghĩa tiếng Việt")).toHaveAttribute("aria-pressed", "true");
    app.model.detail = structuredClone(lesson);
    app.model.detail.activityFingerprints[second] = newToken;
    app.model.state = canonical(app.model.detail, { saved: second, version: 1, history: [second] });
    await app.refresh();
    await waitFor(() => expect(within(screen.getByRole("region", { name: "Thẻ luyện nhớ" }))
      .getByText(entries[0].de, { exact: true })).toBeVisible());
    expect(button("Hiện nghĩa tiếng Việt")).toHaveAttribute("aria-pressed", "false");
    expect(await screen.findByText(/Bạn đã xác nhận phiên bản trước/)).toBeVisible();
    countWrites(app, []);
  });

  it.each(["absent", "malformed", "foreign key"])("preserves read-only S1 content when fingerprint metadata is %s", async (kind) => {
    const lesson = detail();
    if (kind === "absent") delete lesson.activityFingerprints;
    if (kind === "malformed") lesson.activityFingerprints[first] = "invalid";
    if (kind === "foreign key") lesson.activityFingerprints[uuid(99)] = oldToken;
    const app = setup({ model: { detail: lesson, state: {} } });
    await screen.findByRole("list", { name: "Các lượt thoại" });
    await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    await app.user.click(button("Luyện nhớ từ vựng"));
    await app.user.click(button("Hiện nghĩa tiếng Việt"));
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Xác nhận hoạt động" })).not.toBeInTheDocument();
    expect(app.reads("/learning-state")).toHaveLength(0);
    countWrites(app, []);
  });

  it("shows null and zero eligible coverage without fabricating a percentage or write control", async () => {
    const lesson = detail();
    lesson.activityFingerprints = {};
    const app = setup({ model: { detail: lesson, state: canonical(lesson) } });
    await ready();
    expect(within(summary()).getAllByText("Chưa áp dụng")).toHaveLength(2);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Lưu vị trí" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Xác nhận hoạt động" })).not.toBeInTheDocument();
    countWrites(app, []);
  });

  it("keeps the local choice across state unavailability and an explicit retry", async () => {
    let unavailable = true;
    const app = setup({ stateRead: (config, _id, model) => unavailable
      ? rejection(config, 503, 9999) : ok(config, canonical(model.detail, { saved: third, version: 7 })) });
    await screen.findByText(/Trạng thái học chưa khả dụng/);
    await app.user.click(nav().getByRole("button", { name: "Từ vựng" }));
    expect(current()).toHaveAccessibleName("Từ vựng");
    expect(app.reads("/learning-state")).toHaveLength(1);
    unavailable = false;
    await app.user.click(button("Tải lại trạng thái học"));
    await ready();
    expect(current()).toHaveAccessibleName("Từ vựng");
    expect(button("Lưu vị trí")).toBeEnabled();
    expect(app.reads("/learning-state")).toHaveLength(2);
    countWrites(app, []);
  });

  it("clears displayed protected content when canonical detail denies access", async () => {
    let denied = false;
    const app = setup({
      detailRead: (config, _id, model) => denied ? rejection(config, 403, 8005) : ok(config, model.detail),
      stateRead: (config, _id, model) => denied ? rejection(config, 409, 8005) : ok(config, model.state),
    });
    await ready();
    expect(screen.getByRole("list", { name: "Các lượt thoại" })).toBeVisible();
    denied = true;
    await act(async () => app.client.invalidateQueries({ queryKey: app.key("learning-state"), exact: true }));
    await waitFor(() => expect(screen.queryByRole("list", { name: "Các lượt thoại" })).not.toBeInTheDocument());
    expect(app.reads("")).toHaveLength(2);
    countWrites(app, []);
  });

  it("refreshes once for a vanished or ineligible Activity and keeps navigation available", async () => {
    const app = setup({ credit: (config) => rejection(config, 404, 6014) });
    await ready();
    await app.user.click(accept());
    expect(await screen.findByText("Hoạt động đã thay đổi hoặc không còn khả dụng.")).toBeVisible();
    expect(app.reads("")).toHaveLength(2);
    expect(app.reads("/learning-state")).toHaveLength(2);
    expect(button("Tiếp tục")).toBeEnabled();
    expect(app.writes("credit")).toHaveLength(1);
  });
});
