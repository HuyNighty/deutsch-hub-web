import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountSession, seedSession } from "@/test/session-fixtures";
import { getSessionGeneration } from "@/shared/auth/auth-session";
import { deferred, fail, ok, setHttpHandler } from "@/test/http";
import LessonDetail from "./index";
import { selectLessonContent } from "./services/lesson-content";
import { learnerLessonKey } from "./services/learner-lesson-query";
import { courseId, fixture, lessonId, nextLessonId, structuredLesson, uuid } from "./test/structured-lesson-fixture";

const route = "/my-learning/courses/:courseId/lessons/:lessonId";
const path = (id = lessonId) => `/my-learning/courses/${courseId}/lessons/${id}`;
const url = (id = lessonId) => `/me/courses/${courseId}/lessons/${id}`;
const detailKey = () => learnerLessonKey("learner-a", getSessionGeneration(), courseId, lessonId, "detail");
const button = (name) => screen.getByRole("button", { name, exact: true });
const situations = () => screen.getByRole("navigation", { name: "Tình huống" });
const activities = () => screen.getByRole("navigation", { name: "Hoạt động" });
const unavailable = "Nội dung bài học hiện không khả dụng";
const context = fixture.contentInventory[0];
const vocabulary = fixture.contentInventory[1];

afterEach(() => vi.unstubAllGlobals());

function setup(handler, options = {}) {
  seedSession();
  const http = vi.fn(handler);
  setHttpHandler(http);
  return {
    http,
    user: userEvent.setup(),
    ...mountSession([{ path: route, element: <LessonDetail /> }], { path: path(), ...options }),
  };
}

function read(initial = structuredLesson()) {
  return setup((request) => {
    expect(request.method).toBe("get");
    expect(request.url).toBe(url());
    expect(request.headers.get("Authorization")).toMatch(/^Bearer /);
    return ok(request, initial);
  });
}

function textWithLanguage(row, text, lang) {
  expect(within(row).getByText(text, { exact: true })).toHaveAttribute("lang", lang);
}

function itemHeading() {
  return within(screen.getByRole("article")).getByRole("heading", { level: 3 }).textContent;
}

describe("published C-Lite lesson detail", () => {
  it("orders the full pinned fixture, renders all six items through guided navigation and never writes progress", async () => {
    const initial = structuredLesson();
    initial.milestones.reverse();
    initial.milestones.forEach((milestone) => Object.freeze(milestone.activities.reverse()));
    Object.freeze(initial.milestones);
    const { user, http } = read(initial);
    await screen.findByRole("heading", { name: initial.title, level: 1 });
    expect(within(situations()).getAllByRole("button").map(({ textContent }) => textContent.replace(/^✓\s*/, "")))
      .toEqual(fixture.milestones.map(({ titleDe }) => titleDe));
    expect(within(situations()).getByRole("button", { current: true })).toHaveTextContent(fixture.milestones[0].titleDe);
    expect(within(activities()).getByRole("button", { current: "step" })).toHaveAccessibleName("Hội thoại");
    expect(button("Hoạt động trước")).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Hoàn thành bài học" })).not.toBeInTheDocument();

    const visited = [itemHeading()];
    for (let index = 1; index < fixture.contentInventory.length; index++) {
      await user.click(button("Tiếp tục"));
      visited.push(itemHeading());
      expect(screen.getAllByRole("article")).toHaveLength(1);
    }
    expect(visited).toEqual(fixture.contentInventory.map(({ id }) => id));
    expect(button("Tiếp tục")).toBeDisabled();
    expect(screen.getByText("Đây là hoạt động cuối của bài học.")).toBeVisible();
    await user.click(button("Hoạt động trước"));
    expect(itemHeading()).toBe(visited.at(-2));
    expect(screen.queryByText(/Generated fallback for/)).not.toBeInTheDocument();
    expect(initial.milestones[0].title).toBe(fixture.milestones.at(-1).titleDe);
    expect(initial.milestones[0].activities[0].role).toBe("VOCABULARY");
    expect(http.mock.calls.map(([request]) => [request.method, request.url])).toEqual([["get", url()]]);
  });

  it("preserves the authored context, speakers and ordered language rows, with independent translation controls", async () => {
    const { user } = read();
    const rows = within(await screen.findByRole("list", { name: "Các lượt thoại" })).getAllByRole("listitem");
    expect(screen.getByText(context.contextVi)).toHaveAttribute("lang", "vi");
    for (const [index, line] of context.dialogue.entries()) {
      const row = rows[index];
      expect(within(row).getByText(line.speaker)).toBeVisible();
      textWithLanguage(row, line.de, "de");
      textWithLanguage(row, line.en, "en");
      textWithLanguage(row, line.vi, "vi");
    }

    expect(button("Tiếng Anh")).toHaveAttribute("aria-pressed", "true");
    expect(button("Tiếng Việt")).toHaveAttribute("aria-pressed", "true");
    await user.click(button("Tiếng Anh"));
    expect(button("Tiếng Anh")).toHaveAttribute("aria-pressed", "false");
    expect(within(rows[0]).queryByText(context.dialogue[0].en)).not.toBeInTheDocument();
    expect(within(rows[0]).getByText(context.dialogue[0].vi)).toBeVisible();
    await user.click(button("Tiếng Việt"));
    expect(within(rows[0]).queryByText(context.dialogue[0].vi)).not.toBeInTheDocument();
    expect(within(rows[0]).getByText(context.dialogue[0].de)).toBeVisible();
    expect(screen.getByText(context.contextVi)).toBeVisible();

    button("Từ vựng").focus();
    await user.keyboard("{Enter}");
    expect(button("Từ vựng")).toHaveAttribute("aria-current", "step");
    await user.click(button("Tiếng Anh"));
    await user.click(button("Tiếng Việt"));
    const words = within(screen.getByRole("list", { name: "Các mục từ" })).getAllByRole("listitem");
    for (const [index, entry] of vocabulary.entries.entries()) {
      textWithLanguage(words[index], entry.de, "de");
      textWithLanguage(words[index], entry.en, "en");
      textWithLanguage(words[index], entry.vi, "vi");
    }
    await user.click(within(situations()).getByRole("button", { name: fixture.milestones[2].titleDe }));
    expect(within(situations()).getByRole("button", { current: true })).toHaveAccessibleName(fixture.milestones[2].titleDe);
    expect(itemHeading()).toBe(fixture.contentInventory[4].id);
  });

  it("renders ordered references in both roles, including an item shared across activities", async () => {
    const original = structuredLesson();
    original.milestones[0].activities[0].contentRefs = [original.items[2].id, original.items[0].id];
    original.milestones[0].activities[1].contentRefs = [original.items[3].id, original.items[1].id];
    const { user } = read(original);
    await screen.findByRole("heading", { name: original.items[2].title });
    const titles = () => screen.getAllByRole("article").map((card) => within(card).getByRole("heading").textContent);
    expect(titles()).toEqual([original.items[2].title, original.items[0].title]);
    await user.click(button("Từ vựng"));
    expect(titles()).toEqual([original.items[3].title, original.items[1].title]);
    await user.click(within(situations()).getByRole("button", { name: original.milestones[1].title }));
    expect(titles()).toEqual([original.items[2].title]);
    expect(screen.queryByText(/Generated fallback for/)).not.toBeInTheDocument();
  });

  it("retains matching IDs on canonical refresh, falls back when an activity disappears, and resets on lesson changes", async () => {
    let current = structuredLesson();
    const second = structuredLesson({ id: nextLessonId, title: "Second structured lesson", nextLessonId: null });
    const { user, client, router } = setup((request) => ok(request, request.url === url() ? current : second));
    await screen.findByRole("button", { name: current.milestones[1].title });
    const retained = current.milestones[1];
    await user.click(within(situations()).getByRole("button", { name: retained.title }));
    await user.click(button("Từ vựng"));
    await user.click(button("Tiếng Anh"));

    const refresh = async () => {
      await act(async () => { await client.invalidateQueries({ queryKey: detailKey() }); });
    };
    current = structuredClone(current);
    current.milestones[1].title = "Renamed situation";
    current.milestones[1].orderIndex = 6;
    current.milestones[1].activities[1].orderIndex = 4;
    await refresh();
    expect(await within(situations()).findByRole("button", { name: "Renamed situation", current: true })).toBeVisible();
    expect(within(activities()).getByRole("button", { current: "step" })).toHaveAccessibleName("Từ vựng");
    expect(button("Tiếng Anh")).toHaveAttribute("aria-pressed", "false");

    current = structuredClone(current);
    current.milestones[1].activities.pop();
    await refresh();
    expect(await within(activities()).findByRole("button", { name: "Hội thoại", current: "step" })).toBeVisible();
    expect(itemHeading()).toBe(fixture.contentInventory[2].id);

    await user.click(button("Bài học tiếp theo"));
    await screen.findByRole("heading", { name: second.title, level: 1 });
    expect(router.state.location.pathname).toBe(path(nextLessonId));
    expect(itemHeading()).toBe(fixture.contentInventory[0].id);
    expect(button("Tiếng Anh")).toHaveAttribute("aria-pressed", "true");
  });

  it("renders hostile-looking authored strings as text and preserves German and Vietnamese characters", async () => {
    const original = structuredLesson();
    const hostile = '<img src=x onerror="alert(1)"> Länge – Grüße aus Köln';
    original.items[0].structuredText.dialogue[0].de = hostile;
    original.items[0].structuredText.dialogue[0].speaker = "<script>speaker</script>";
    const { container } = read(original);
    expect(await screen.findByText(hostile, { exact: true })).toHaveAttribute("lang", "de");
    expect(screen.getByText("<script>speaker</script>")).toBeVisible();
    expect(container.querySelector("article img, article script")).toBeNull();
  });
});

describe("closed failure and legacy compatibility", () => {
  it.each([
    ["unknown mode", (value) => { value.structureMode = "FUTURE"; }],
    ["missing mode with a hierarchy", (value) => { delete value.structureMode; }],
    ["missing milestones", (value) => { delete value.milestones; }],
    ["empty milestones", (value) => { value.milestones = []; }],
    ["empty activities", (value) => { value.milestones[0].activities = []; }],
    ["empty references", (value) => { value.milestones[0].activities[0].contentRefs = []; }],
    ["foreign reference", (value) => { value.milestones[0].activities[0].contentRefs = [uuid(999)]; }],
    ["duplicate reference", (value) => { value.milestones[0].activities[0].contentRefs.push(value.items[0].id); }],
    ["incompatible reference", (value) => { value.milestones[0].activities[0].contentRefs = [value.items[1].id]; }],
    ["unsupported role", (value) => { value.milestones[0].activities[0].role = "SHADOWING"; }],
    ["future payload version", (value) => { value.items[0].structuredText.version = 2; }],
    ["empty dialogue", (value) => { value.items[0].structuredText.dialogue = []; }],
    ["missing translation", (value) => { delete value.items[0].structuredText.dialogue[0].vi; }],
    ["blank context", (value) => { value.items[0].structuredText.contextVi = "\n  "; }],
    ["malformed activity ID", (value) => { value.milestones[0].activities[0].id = "symbolic"; }],
    ["duplicate activity ID", (value) => { value.milestones[1].activities[0].id = value.milestones[0].activities[0].id; }],
    ["duplicate milestone ID", (value) => { value.milestones[1].id = value.milestones[0].id; }],
    ["duplicate item ID", (value) => { value.items[5].id = value.items[0].id; }],
    ["duplicate order", (value) => { value.milestones[1].orderIndex = value.milestones[0].orderIndex; }],
    ["invalid activity order", (value) => { value.milestones[1].activities[0].orderIndex = -1; }],
    ["invalid item order", (value) => { value.items[0].orderIndex = 0.5; }],
    ["wrong lesson identity", (value) => { value.id = nextLessonId; }],
    ["structured item in explicit legacy mode", (value) => { value.structureMode = "LEGACY_FLAT"; value.milestones = []; }],
  ])("rejects %s without opening the flat renderer", (_label, corrupt) => {
    const source = structuredLesson();
    corrupt(source);
    expect(() => selectLessonContent(source, lessonId)).toThrow(unavailable);
  });

  it("shows unavailable content on a malformed refresh and can retry without revealing legacy fallback", async () => {
    const valid = structuredLesson();
    let current = valid;
    const { client, user } = setup((request) => ok(request, current));
    await screen.findByRole("heading", { name: valid.milestones[0].title });
    current = structuredClone(valid);
    current.milestones[0].activities[0].contentRefs = [uuid(99)];
    await act(async () => { await client.invalidateQueries({ queryKey: detailKey() }); });
    expect(await screen.findByRole("heading", { name: unavailable, level: 1 })).toBeVisible();
    expect(screen.queryByRole("article")).not.toBeInTheDocument();
    expect(screen.queryByText(/Generated fallback/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Hoàn thành bài học" })).not.toBeInTheDocument();
    current = valid;
    await user.click(button("Tải lại bài học"));
    expect(await screen.findByRole("heading", { name: valid.milestones[0].title })).toBeVisible();
  });

  it("keeps explicit legacy TEXT, MEDIA and completion on the existing route", async () => {
    const NativeURL = URL;
    vi.stubGlobal("URL", class extends NativeURL {
      static createObjectURL = () => "blob:legacy-lesson";
      static revokeObjectURL = () => {};
    });
    const original = structuredLesson({ title: "Legacy lesson", structureMode: "LEGACY_FLAT", milestones: [], items: [
      { id: uuid(6), type: "TEXT", title: "Legacy text", content: "<strong>Hallo</strong><script>evil</script>",
        textFormat: "PLAIN_TEXT", structuredText: null },
      { id: uuid(7), type: "MEDIA", title: "Legacy media", textFormat: "PLAIN_TEXT", structuredText: null },
    ] });
    const { user, http } = setup((request) => {
      if (request.url.endsWith("/media")) {
        return { config: request, status: 200, data: new Blob(["legacy"], { type: "text/plain" }) };
      }
      return request.method === "post"
        ? ok(request, { completedLessons: 1, totalLessons: 2, completionPercentage: 50, totalStudyMinutes: 15 })
        : ok(request, original);
    });
    expect((await screen.findByText("Hallo", { exact: true })).tagName).toBe("STRONG");
    expect(await screen.findByRole("link", { name: "Tải tài liệu" })).toHaveAttribute("href", "blob:legacy-lesson");
    expect(screen.queryByRole("navigation", { name: "Tình huống" })).not.toBeInTheDocument();
    await user.click(button("Hoàn thành bài học"));
    expect(await screen.findByText("Đã hoàn thành bài học")).toBeVisible();
    expect(http.mock.calls.some(([request]) => request.method === "post" && request.url === url() + "/complete")).toBe(true);
  });

  it("keeps loading and access feedback for the authenticated detail GET", async () => {
    const waiting = deferred();
    setup(async (request) => {
      await waiting.promise;
      return fail(request, 403);
    });
    expect(screen.getByText(/Đang tải/)).toBeVisible();
    await act(async () => waiting.resolve());
    expect(await screen.findByRole("heading", { name: /quyền truy cập/i })).toBeVisible();
  });
});
