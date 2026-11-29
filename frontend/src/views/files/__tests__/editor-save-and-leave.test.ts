// @vitest-environment jsdom
//
// What Save, Close and Back write, and when they leave.
//
// "Edit as Text" on a CSV file (or a ?edit=true URL) mounts the Editor
// while the file is fetched again; its Ace editor is created only once the
// file has arrived. A save in that window (Ctrl+S, the Save button, or
// "Save changes" in the discard question that Close and Back asked although
// nothing was typed) sent a PUT without a body, and the server emptied the
// file. Now nothing is saved, and nothing asked, until the editor has its
// text; a file the user emptied on purpose is still saved empty.
//
// Real Files.vue, Editor, Prompts, header actions, router (memory history),
// api/files.ts and logout; only fetch (the server's answers), the toolbar
// animation and the header bar's frame are mocked.
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (window as any).FileBrowser = {
    AuthMethod: "json",
    BaseURL: "",
    StaticURL: "/static",
    Name: "",
    DisableExternal: true,
    LoginPage: true,
    LogoutPage: "/login",
    Theme: "light",
    TusSettings: { chunkSize: 1, retryCount: 0 },
  };
  (window as any).matchMedia ??= () => ({
    matches: false,
    addListener() {},
    removeListener() {},
  });
});

vi.mock("@/router", async () => {
  const { createRouter, createMemoryHistory } = await import("vue-router");
  const { h } = await import("vue");
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      {
        path: "/files/:path*",
        // lazily: Files.vue imports this module in turn (through
        // utils/auth), which must get this router, the one the test drives
        component: () => import("@/views/Files.vue"),
        meta: { requiresAuth: true },
      },
      {
        path: "/login",
        name: "Login",
        component: { render: () => h("p", "login") },
      },
      // outside the files: a jump in the history can lead here
      {
        path: "/settings",
        component: { render: () => h("p", { id: "settings" }, "settings") },
        meta: { requiresAuth: true },
      },
      { path: "/403", component: { render: () => h("p", "forbidden") } },
    ],
  });
  return { default: router, router };
});
vi.mock("@/utils/buttons", () => ({
  default: { loading: vi.fn(), success: vi.fn(), done: vi.fn() },
}));
vi.mock("@/views/files/Preview.vue", async () => {
  const { h } = await import("vue");
  // __esModule: defineAsyncComponent unwraps .default only for a module
  return {
    __esModule: true,
    default: { render: () => h("p", { id: "preview" }, "preview") },
  };
});
vi.mock("@/views/files/FileListing.vue", async () => {
  const { h } = await import("vue");
  return { default: { render: () => h("p", { id: "listing" }, "listing") } };
});

import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import { h } from "vue";
import { RouterView } from "vue-router";
import ace from "ace-builds";
import router from "@/router";
import i18n from "@/i18n";
import Prompts from "@/components/prompts/Prompts.vue";
import buttons from "@/utils/buttons";
import { logout, parseToken } from "@/utils/auth";
import { useAuthStore } from "@/stores/auth";
import { useLayoutStore } from "@/stores/layout";
import { fingerprint } from "@/utils/unsavedEdit";

const b64 = (o: object) =>
  btoa(JSON.stringify(o))
    .replace(/=+$/, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
const token = `${b64({ alg: "HS256" })}.${b64({
  user: {
    id: 1,
    username: "alice",
    locale: "en",
    perm: { modify: true },
    aceEditorTheme: "",
  },
  exp: Math.floor(Date.now() / 1000) + 3600,
})}.sig`;

const file = (name: string, content: string) => ({
  name,
  path: "/" + name,
  type: "text",
  extension: "." + name.split(".").pop(),
  content,
  isDir: false,
  size: content.length,
  modified: "2026-11-18T10:00:00Z",
});
let RESOURCES: Record<string, any> = {};
const reset = () => {
  RESOURCES = {
    "/api/resources/": {
      name: "",
      path: "/",
      isDir: true,
      type: "",
      items: [],
    },
    "/api/resources/a.txt": file("a.txt", "the content of a"),
    "/api/resources/b.txt": file("b.txt", "the content of b"),
    "/api/resources/a.csv": file("a.csv", "a1,a2"),
    "/api/resources/b.csv": file("b.csv", "b1,b2"),
  };
};

let wrapper: VueWrapper | null = null;
// body: null when the PUT carried no body at all
let puts: { url: string; body: string | null }[] = [];
// the status the server answers a PUT with
let putStatus = 200;
// a request of this method and path waits for release()
const hold = { method: "GET", path: "", release: () => {} };
const showError = vi.fn();
// The suite also runs on builders short of CPU: the waits are given up to
// 10 s (and the tests 60 s).
const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
const promptNames = () => useLayoutStore().prompts.map((p) => p.prompt);
const editorEl = () => document.getElementById("editor");
const isAce = () => editorEl()?.classList.contains("ace_editor") === true;
const kept = () =>
  JSON.parse(sessionStorage.getItem("editor-unsaved") ?? "null")?.edits ?? null;
const button = (label: string) =>
  [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label
  )!;
// "Save changes" in the discard question, once it is shown
const saveChanges = async () => {
  await waitFor(() => expect(button("Save changes")).toBeDefined());
  button("Save changes").click();
};
const saveButton = () => document.getElementById("save-button");
const editorMounted = () =>
  document.getElementById("editor-container") !== null;
const currentPath = () => router.currentRoute.value.fullPath;

// The editor the page shows, once it shows the file's content.
async function shownEditor(content: string) {
  await waitFor(() => {
    expect(isAce()).toBe(true);
    expect(ace.edit(editorEl()!).getValue()).toBe(content);
  });
  return ace.edit(editorEl()!);
}

beforeAll(async () => {
  // load the editor (and Ace) once, outside the tests' time limits
  await import("@/views/files/Editor.vue");
}, 120_000);

async function open(path: string) {
  puts = [];
  globalThis.fetch = vi.fn(async (url: any, init?: any) => {
    const path = String(url).split("?")[0];
    const method = init?.method ?? "GET";
    if (method === "PUT") {
      // recorded when sent, before any answer
      puts.push({
        url: path,
        body: init.body === undefined ? null : String(init.body),
      });
    }
    if (path === hold.path && method === hold.method) {
      await new Promise<void>((resolve, reject) => {
        hold.release = resolve;
        init?.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("aborted"), { name: "AbortError" }))
        );
      });
    }
    if (method === "PUT") {
      if (putStatus !== 200) {
        return new Response("500 Internal Server Error", { status: putStatus });
      }
      // what the server stores: a PUT without a body empties the file
      const body = puts[puts.length - 1].body;
      RESOURCES[path] = { ...RESOURCES[path], content: body ?? "" };
      return new Response("", { status: 200 });
    }
    const body = RESOURCES[path];
    return body
      ? new Response(JSON.stringify(body), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      : new Response("404 Not Found", { status: 404 });
  }) as any;
  const pinia = createPinia();
  setActivePinia(pinia);
  parseToken(token);
  await router.push(path);
  await router.isReady();
  wrapper = mount(
    { render: () => [h(RouterView), h(Prompts)] },
    {
      attachTo: document.body,
      global: {
        plugins: [pinia, router, i18n],
        provide: { $showError: showError, $showSuccess: vi.fn() },
        stubs: {
          Breadcrumbs: true,
          // its actions (the real ones) without the bar around them
          HeaderBar: {
            render(this: any) {
              return h("header", this.$slots.default?.());
            },
          },
        },
      },
    }
  );
}

const ctrlS = () =>
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true })
  );
// a real Escape key press (the Editor checks event.code)
const escape = () =>
  window.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      code: "Escape",
      bubbles: true,
    })
  );

// "Edit as Text" on the CSV file shown in the preview, its answer held:
// the Editor is mounted, the file still loading.
async function editAsTextLoading(name: string, from = "a.csv") {
  await open("/files/" + from);
  await waitFor(() =>
    expect(document.getElementById("preview")).not.toBe(null)
  );
  hold.path = "/api/resources/" + name;
  const going = router.push(`/files/${name}?edit=true`);
  await waitFor(() => {
    expect(useLayoutStore().loading).toBe(true);
    expect(editorMounted()).toBe(true);
  });
  return going;
}

describe("Save, Close and Back in the editor", { timeout: 60_000 }, () => {
  afterEach(async () => {
    hold.path = "";
    hold.method = "GET";
    hold.release();
    putStatus = 200;
    wrapper?.unmount();
    wrapper = null;
    sessionStorage.clear();
    vi.mocked(buttons.success).mockClear();
    showError.mockClear();
    await router.push("/login");
  });

  it("no Save button and no save by Ctrl+S while 'Edit as Text' loads", async () => {
    reset();
    const going = await editAsTextLoading("a.csv");
    // the PUT, if any, is sent synchronously: recorded by now
    ctrlS();
    expect(puts).toEqual([]);
    expect(saveButton()).toBe(null);

    hold.path = "";
    hold.release();
    await going;
    await shownEditor("a1,a2");
    expect(saveButton()).not.toBe(null);
    expect(puts).toEqual([]);
    expect(RESOURCES["/api/resources/a.csv"].content).toBe("a1,a2");
  });

  it("Close while 'Edit as Text' loads asks nothing and writes nothing", async () => {
    reset();
    await editAsTextLoading("a.csv");
    escape();
    const asked = promptNames();
    // what the old code then did: "Save changes", a PUT without a body
    if (asked.includes("discardEditorChanges")) await saveChanges();
    expect({ asked, puts }).toEqual({ asked: [], puts: [] });
    // closed: the folder
    await waitFor(() => expect(currentPath()).toBe("/files/"));
    expect(RESOURCES["/api/resources/a.csv"].content).toBe("a1,a2");
  });

  it("Back while 'Edit as Text' loads asks nothing and writes nothing", async () => {
    reset();
    await editAsTextLoading("a.csv");
    void router.back();
    await waitFor(() =>
      expect(promptNames().length > 0 || currentPath() === "/files/a.csv").toBe(
        true
      )
    );
    const asked = promptNames();
    if (asked.includes("discardEditorChanges")) await saveChanges();
    expect({ asked, puts }).toEqual({ asked: [], puts: [] });
    expect(currentPath()).toBe("/files/a.csv");
    expect(RESOURCES["/api/resources/a.csv"].content).toBe("a1,a2");
  });

  it("Ctrl+S during a jump to another CSV file's ?edit=true writes nothing", async () => {
    reset();
    const going = await editAsTextLoading("b.csv", "a.csv");
    ctrlS();
    expect(puts).toEqual([]);

    hold.path = "";
    hold.release();
    await going;
    await shownEditor("b1,b2");
    expect(puts).toEqual([]);
    expect(RESOURCES["/api/resources/b.csv"].content).toBe("b1,b2");
  });

  // Two jumps in the history while a file loads slowly (the Back and
  // Forward buttons' menus): from a.csv's preview to b.csv?edit=true, then
  // to a.csv?edit=true before b.csv has arrived. The Editor mounted for
  // b.csv (keyed by the file still shown, a.csv) is kept, and gets a.csv's
  // text: it saved that over b.csv.
  it("saves the text it shows to the file it was fetched for, not to one asked for before", async () => {
    reset();
    await open("/files/a.csv");
    await waitFor(() =>
      expect(document.getElementById("preview")).not.toBe(null)
    );
    hold.path = "/api/resources/b.csv";
    void router.push("/files/b.csv?edit=true");
    await waitFor(() => {
      expect(useLayoutStore().loading).toBe(true);
      expect(editorMounted()).toBe(true);
    });
    await router.push("/files/a.csv?edit=true");
    const editor = await shownEditor("a1,a2");
    editor.setValue("a1,a2\nadded to a");
    ctrlS();
    await waitFor(() => expect(vi.mocked(buttons.success)).toHaveBeenCalled());
    expect({
      route: currentPath(),
      puts,
      a: RESOURCES["/api/resources/a.csv"].content,
      b: RESOURCES["/api/resources/b.csv"].content,
    }).toEqual({
      route: "/files/a.csv?edit=true",
      puts: [{ url: "/api/resources/a.csv", body: "a1,a2\nadded to a" }],
      a: "a1,a2\nadded to a",
      b: "b1,b2",
    });
  });

  it("a file the user emptied is saved empty, on purpose", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("");
    ctrlS();
    await waitFor(() => expect(vi.mocked(buttons.success)).toHaveBeenCalled());
    // a PUT with an empty body, not one without a body
    expect(puts).toEqual([{ url: "/api/resources/a.txt", body: "" }]);
    expect(RESOURCES["/api/resources/a.txt"].content).toBe("");
    // and saved: Close leaves without asking
    escape();
    expect(promptNames()).toEqual([]);
    await waitFor(() => expect(currentPath()).toBe("/files/"));
  });
  it("a failed 'Save changes' in the leave question stays on the file, with the edits", async () => {
    reset();
    await open("/files/b.txt");
    const editor = await shownEditor("the content of b");
    editor.setValue("precious edits of b");
    putStatus = 500;
    const going = router.push("/files/a.txt");
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    await saveChanges();
    await going;
    expect(puts).toEqual([
      { url: "/api/resources/b.txt", body: "precious edits of b" },
    ]);
    expect(showError).toHaveBeenCalled();
    expect({
      route: currentPath(),
      shown: isAce() ? ace.edit(editorEl()!).getValue() : null,
      prompts: promptNames(),
      kept: kept(),
    }).toEqual({
      route: "/files/b.txt",
      shown: "precious edits of b",
      prompts: [],
      kept: null,
    });
    // still unsaved: Close asks again
    escape();
    expect(promptNames()).toEqual(["discardEditorChanges"]);
  });
  // In the browser the Editor's code is loaded by then, and it is mounted
  // before the answer comes; here its first render takes a few microtasks,
  // so the answer is held until it is mounted.
  it("'Edit as Text' shows the content fetched for it, not the preview's older copy", async () => {
    reset();
    // edits of a.csv a forced logout kept, written over the file's new
    // content
    sessionStorage.setItem(
      "editor-unsaved",
      JSON.stringify({
        user: 1,
        username: "alice",
        edits: [
          {
            path: "/files/a.csv",
            content: "kept for a",
            base: fingerprint("a1,a2\nsaved,elsewhere"),
          },
        ],
      })
    );
    await open("/files/a.csv");
    await waitFor(() =>
      expect(document.getElementById("preview")).not.toBe(null)
    );
    // someone else saves a.csv meanwhile
    RESOURCES["/api/resources/a.csv"] = file("a.csv", "a1,a2\nsaved,elsewhere");
    hold.path = "/api/resources/a.csv";
    const going = router.push("/files/a.csv?edit=true");
    await waitFor(() => {
      expect(useLayoutStore().loading).toBe(true);
      expect(editorMounted()).toBe(true);
    });
    hold.path = "";
    hold.release();
    await going;
    await waitFor(() => {
      expect(useLayoutStore().loading).toBe(false);
      expect(isAce()).toBe(true);
    });
    expect(ace.edit(editorEl()!).getValue()).toBe("a1,a2\nsaved,elsewhere");
    // the restore question judges the kept edits against that content
    await waitFor(() =>
      expect(promptNames()).toEqual(["restoreEditorChanges"])
    );
    expect(useLayoutStore().prompts[0].props).toEqual({ changed: false });
  });
  it("text typed while a save is on its way stays unsaved", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("saved text");
    hold.method = "PUT";
    hold.path = "/api/resources/a.txt";
    ctrlS();
    expect(puts).toEqual([{ url: "/api/resources/a.txt", body: "saved text" }]);
    // typed before the server answers
    editor.navigateFileEnd();
    editor.insert(", typed meanwhile");
    hold.path = "";
    hold.release();
    await waitFor(() => expect(vi.mocked(buttons.success)).toHaveBeenCalled());
    // not in the file: Close asks
    escape();
    expect(promptNames()).toEqual(["discardEditorChanges"]);
    expect(currentPath()).toBe("/files/a.txt");
  });

  it("text typed right after a save, in the same burst of typing, stays unsaved", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    // Ace adds a key typed within 2 s of the last ones to the same undo
    // step, by Date.now(): the clock stands still for the three keys, or a
    // slow builder would start a new step by itself and the test would pass
    // without the fix.
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now());
    try {
      editor.navigateFileEnd();
      editor.execCommand("insertstring", "x");
      editor.execCommand("insertstring", "y");
      ctrlS();
      await waitFor(() =>
        expect(vi.mocked(buttons.success)).toHaveBeenCalled()
      );
      expect(puts).toEqual([
        { url: "/api/resources/a.txt", body: "the content of axy" },
      ]);
      editor.execCommand("insertstring", "z");
    } finally {
      now.mockRestore();
    }
    expect(editor.getValue()).toBe("the content of axyz");
    escape();
    expect(promptNames()).toEqual(["discardEditorChanges"]);
    expect(currentPath()).toBe("/files/a.txt");
  });
});

// A file whose text the server did not send: over 10 MB it is a "blob"
// without content (a CSV file can still be asked for with ?edit=true), and a
// user who may modify but not download gets no content at all. The editor
// showed it empty, and Ctrl+S wrote that empty text over the file.
describe(
  "a file whose text the server did not send",
  { timeout: 60_000 },
  () => {
    afterEach(async () => {
      wrapper?.unmount();
      wrapper = null;
      sessionStorage.clear();
      vi.mocked(buttons.success).mockClear();
      await router.push("/login");
    });

    // What the page offers once the file has arrived, and what Ctrl+S sends.
    async function offered() {
      const preview = () => document.getElementById("preview") !== null;
      await waitFor(() => expect(preview() || isAce()).toBe(true));
      ctrlS();
      await new Promise((r) => setTimeout(r, 100));
      return {
        preview: preview(),
        editor: editorMounted(),
        saveButton: saveButton() !== null,
        puts,
      };
    }

    it("a CSV file over 10 MB asked for with ?edit=true opens in the preview", async () => {
      reset();
      RESOURCES["/api/resources/big.csv"] = {
        name: "big.csv",
        path: "/big.csv",
        type: "blob",
        extension: ".csv",
        isDir: false,
        size: 11 * 1024 * 1024,
        modified: "2026-11-18T10:00:00Z",
      };
      await open("/files/big.csv?edit=true");
      expect(await offered()).toEqual({
        preview: true,
        editor: false,
        saveButton: false,
        puts: [],
      });
    });

    it("a text file sent without its content opens in the preview", async () => {
      reset();
      // (undefined: left out of the JSON answer)
      const withoutContent = {
        ...RESOURCES["/api/resources/a.txt"],
        content: undefined,
      };
      RESOURCES["/api/resources/a.txt"] = withoutContent;
      await open("/files/a.txt");
      expect(await offered()).toEqual({
        preview: true,
        editor: false,
        saveButton: false,
        puts: [],
      });
      expect(RESOURCES["/api/resources/a.txt"]).toEqual(withoutContent);
    });

    // The server leaves out the content of an empty file too.
    it("an empty file still opens in the editor, and saves", async () => {
      reset();
      RESOURCES["/api/resources/empty.txt"] = {
        ...file("empty.txt", ""),
        content: undefined,
      };
      await open("/files/empty.txt");
      const editor = await shownEditor("");
      editor.setValue("now with text");
      ctrlS();
      await waitFor(() =>
        expect(vi.mocked(buttons.success)).toHaveBeenCalled()
      );
      expect(puts).toEqual([
        { url: "/api/resources/empty.txt", body: "now with text" },
      ]);
    });
  }
);

// Leaving the files altogether (Files.vue unmounted, and the Editor with it)
// with unsaved text: a jump in the history to the settings (the Back
// button's history menu, Forward), Back again after Cancel in the question
// the first Back asked, or the sidebar's Settings button, still reachable by
// the keyboard behind the editor. Nothing asked, and the text was lost.
describe("leaving the files with unsaved text", { timeout: 60_000 }, () => {
  afterEach(async () => {
    putStatus = 200;
    wrapper?.unmount();
    wrapper = null;
    sessionStorage.clear();
    vi.mocked(buttons.success).mockClear();
    useLayoutStore().prompts.splice(0);
    await router.push("/login");
  });

  // The route and the question once the navigation has asked or gone.
  async function leaving(to: () => unknown) {
    void to();
    await waitFor(() =>
      expect(
        promptNames().length > 0 || !currentPath().startsWith("/files")
      ).toBe(true)
    );
    return { route: currentPath(), prompts: promptNames() };
  }

  it("a jump to the settings asks first; Discard then leaves", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    expect(await leaving(() => router.push("/settings"))).toEqual({
      route: "/files/a.txt",
      prompts: ["discardEditorChanges"],
    });
    button("Discard").click();
    await waitFor(() => expect(currentPath()).toBe("/settings"));
    expect(promptNames()).toEqual([]);
    expect(puts).toEqual([]);
  });

  it("'Save changes' saves, then leaves", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    expect(await leaving(() => router.push("/settings"))).toEqual({
      route: "/files/a.txt",
      prompts: ["discardEditorChanges"],
    });
    await saveChanges();
    await waitFor(() => expect(currentPath()).toBe("/settings"));
    expect(promptNames()).toEqual([]);
    expect(puts).toEqual([
      { url: "/api/resources/a.txt", body: "precious edits of a" },
    ]);
  });

  it("Back, Cancel, Back again out of the files: the second Back asks too", async () => {
    reset();
    // the settings, then the folder, then the file
    await open("/settings");
    await router.push("/files/");
    await router.push("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    expect(await leaving(() => router.back())).toEqual({
      route: "/files/a.txt",
      prompts: ["discardEditorChanges"],
    });
    // Cancel: keep editing
    button("Cancel").click();
    expect(promptNames()).toEqual([]);
    expect(await leaving(() => router.back())).toEqual({
      route: "/files/a.txt",
      prompts: ["discardEditorChanges"],
    });
    expect(ace.edit(editorEl()!).getValue()).toBe("precious edits of a");
  });

  // Never in the way of a logout, nor of the login page.
  it("a forced logout reaches the login page, and keeps the text", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    logout(undefined, useAuthStore().jwt);
    await waitFor(() => expect(router.currentRoute.value.path).toBe("/login"));
    expect(promptNames()).toEqual([]);
    expect(kept()).toEqual([
      {
        path: "/files/a.txt",
        content: "precious edits of a",
        base: fingerprint("the content of a"),
      },
    ]);
  });

  it("a deliberate logout reaches the login page", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    logout();
    await waitFor(() => expect(router.currentRoute.value.path).toBe("/login"));
    expect(promptNames()).toEqual([]);
  });

  // The router sends a user who may not see a page on to /403 (an admin's
  // settings page left in the history): Discard was the answer for that
  // navigation, the question does not ask again.
  it("Discard, then the router sends on elsewhere: asked once", async () => {
    reset();
    const removeGuard = router.beforeResolve((to) =>
      to.path === "/settings" ? { path: "/403" } : undefined
    );
    try {
      await open("/files/a.txt");
      const editor = await shownEditor("the content of a");
      editor.setValue("precious edits of a");
      expect(await leaving(() => router.push("/settings"))).toEqual({
        route: "/files/a.txt",
        prompts: ["discardEditorChanges"],
      });
      button("Discard").click();
      await waitFor(() => expect(currentPath()).not.toBe("/files/a.txt"));
      await new Promise((r) => setTimeout(r, 100));
      expect({ route: currentPath(), prompts: promptNames() }).toEqual({
        route: "/403",
        prompts: [],
      });
      expect(puts).toEqual([]);
    } finally {
      removeGuard();
    }
  });

  // Only a logout passes without a question: a logged-in user's jump to the
  // login page asks too. The router sends such a user on from there to the
  // files (the test above), but the question does not count on it.
  it("a logged-in user's jump to the login page asks first", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    expect(await leaving(() => router.push("/login"))).toEqual({
      route: "/files/a.txt",
      prompts: ["discardEditorChanges"],
    });
    expect(ace.edit(editorEl()!).getValue()).toBe("precious edits of a");
  });

  // The router sends a logged-in user on from the login page to the files,
  // where the question within the files asks: once, not twice.
  it("Back to the login page asks once; Discard goes to the folder", async () => {
    reset();
    const removeGuard = router.beforeResolve((to) =>
      to.name === "Login" && useAuthStore().isLoggedIn
        ? { path: "/files/" }
        : undefined
    );
    try {
      await open("/files/a.txt");
      const editor = await shownEditor("the content of a");
      editor.setValue("precious edits of a");
      expect(await leaving(() => router.push("/login"))).toEqual({
        route: "/files/a.txt",
        prompts: ["discardEditorChanges"],
      });
      button("Discard").click();
      await waitFor(() => expect(currentPath()).toBe("/files/"));
      await new Promise((r) => setTimeout(r, 100));
      expect({ route: currentPath(), prompts: promptNames() }).toEqual({
        route: "/files/",
        prompts: [],
      });
    } finally {
      removeGuard();
    }
  });
});

// A second navigation while the question of a first one is open (Back
// again, or a key press reaching the sidebar behind the dialog): the router
// drops the first navigation, and the second asks a question of its own,
// on top of the first.
describe("a question asked over another one", { timeout: 60_000 }, () => {
  afterEach(async () => {
    hold.path = "";
    hold.method = "GET";
    hold.release();
    wrapper?.unmount();
    wrapper = null;
    sessionStorage.clear();
    vi.mocked(buttons.success).mockClear();
    useLayoutStore().prompts.splice(0);
    await router.push("/login");
  });

  async function twoQuestions() {
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    void router.push("/files/b.txt");
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    void router.push("/files/");
    await waitFor(() =>
      expect(promptNames()).toEqual([
        "discardEditorChanges",
        "discardEditorChanges",
      ])
    );
  }

  // Cancel the second question, then Discard in the first, whose navigation
  // the router no longer takes: the user stays. The edits were counted as
  // saved while still on screen: Close or a link then dropped them without
  // asking, and Undo could not bring back the file's text.
  it("Discard in the first discards: the file's text on screen, nothing unsaved", async () => {
    reset();
    await twoQuestions();
    button("Cancel").click();
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    button("Discard").click();
    await new Promise((r) => setTimeout(r, 150));
    const shown = ace.edit(editorEl()!);
    expect({
      route: currentPath(),
      prompts: promptNames(),
      shown: shown.getValue(),
      clean: shown.session.getUndoManager().isClean(),
    }).toEqual({
      route: "/files/a.txt",
      prompts: [],
      shown: "the content of a",
      clean: true,
    });
    expect(puts).toEqual([]);
  });

  // The same Discard while a save (Ctrl+S) is on its way: it put back the
  // text from before that save. The user stays, and once the PUT landed the
  // editor showed that old text as unsaved, while the file held the saved
  // one; the next save wrote the old text over it. Discard drops what is
  // not being saved: the editor shows the text on its way to the file.
  async function discardWhileSaving(answer = 200) {
    putStatus = answer;
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("saved text");
    hold.method = "PUT";
    hold.path = "/api/resources/a.txt";
    ctrlS();
    expect(puts).toEqual([{ url: "/api/resources/a.txt", body: "saved text" }]);
    void router.push("/files/b.txt");
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    void router.push("/files/");
    await waitFor(() => expect(promptNames().length).toBe(2));
    button("Cancel").click();
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    button("Discard").click();
    await new Promise((r) => setTimeout(r, 150));
    return editor;
  }
  const shownNow = () => {
    const shown = ace.edit(editorEl()!);
    return {
      shown: shown.getValue(),
      clean: shown.session.getUndoManager().isClean(),
    };
  };
  const putAnswered = async () => {
    hold.path = "";
    hold.release();
    await waitFor(() =>
      expect(
        vi.mocked(buttons.success).mock.calls.length +
          showError.mock.calls.length
      ).toBeGreaterThan(0)
    );
  };

  it("Discard while a save is on its way: the saved text, and the next save keeps it", async () => {
    reset();
    await discardWhileSaving();
    expect({ route: currentPath(), ...shownNow() }).toEqual({
      route: "/files/a.txt",
      shown: "saved text",
      clean: true,
    });
    await putAnswered();
    expect({
      ...shownNow(),
      file: RESOURCES["/api/resources/a.txt"].content,
    }).toEqual({ shown: "saved text", clean: true, file: "saved text" });
    vi.mocked(buttons.success).mockClear();
    ctrlS();
    await waitFor(() => expect(vi.mocked(buttons.success)).toHaveBeenCalled());
    expect(puts[1]).toEqual({
      url: "/api/resources/a.txt",
      body: "saved text",
    });
    expect(RESOURCES["/api/resources/a.txt"].content).toBe("saved text");
  });

  it("typed after that Discard, before the save lands: unsaved, on top of the saved text", async () => {
    reset();
    const editor = await discardWhileSaving();
    editor.navigateFileEnd();
    editor.insert(", typed after Discard");
    await putAnswered();
    expect(shownNow()).toEqual({
      shown: "saved text, typed after Discard",
      clean: false,
    });
    vi.mocked(buttons.success).mockClear();
    ctrlS();
    await waitFor(() => expect(vi.mocked(buttons.success)).toHaveBeenCalled());
    expect(puts[1]).toEqual({
      url: "/api/resources/a.txt",
      body: "saved text, typed after Discard",
    });
  });

  it("that save then fails: the text it carried stays, unsaved", async () => {
    reset();
    try {
      await discardWhileSaving(500);
      await putAnswered();
      expect(showError).toHaveBeenCalled();
      expect({
        ...shownNow(),
        file: RESOURCES["/api/resources/a.txt"].content,
      }).toEqual({
        shown: "saved text",
        clean: false,
        file: "the content of a",
      });
      // Close asks
      escape();
      expect(promptNames()).toEqual(["discardEditorChanges"]);
    } finally {
      putStatus = 200;
      showError.mockClear();
    }
  });

  // "Save changes" in the first question, then the second navigation asks
  // while the PUT is on its way. The save closed the question on top (the
  // second one), left the first on screen, its buttons answering nothing,
  // and the second navigation waiting on a question nobody could see.
  it("'Save changes' closes its own question, and the newer one still answers its navigation", async () => {
    reset();
    await open("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    void router.push("/files/b.txt");
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    const first = useLayoutStore().prompts[0].id;
    hold.method = "PUT";
    hold.path = "/api/resources/a.txt";
    await saveChanges();
    await waitFor(() => expect(puts.length).toBe(1));
    void router.push("/files/");
    await waitFor(() => expect(promptNames().length).toBe(2));
    const second = useLayoutStore().prompts[1].id;
    hold.path = "";
    hold.release();
    await waitFor(() => expect(vi.mocked(buttons.success)).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 150));
    expect({
      route: currentPath(),
      prompts: useLayoutStore().prompts.map((p) =>
        p.id === first ? "first" : p.id === second ? "second" : p.prompt
      ),
    }).toEqual({ route: "/files/a.txt", prompts: ["second"] });
    // the second question answers its navigation
    button("Discard").click();
    await waitFor(() => expect(currentPath()).toBe("/files/"));
    expect(promptNames()).toEqual([]);
  });

  // The same with a save that fails, the first navigation a Back. Saying
  // "stay" (next(false)) to a navigation the router has dropped aborts it,
  // and the router then steps the history forward again for a Back: the
  // address bar no longer matches the page.
  it("a failed 'Save changes' does not answer a Back the router has dropped", async () => {
    reset();
    putStatus = 500;
    await open("/files/");
    await router.push("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    // (Back itself is a go(-1))
    void router.back();
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    const go = vi.spyOn(router.options.history, "go");
    try {
      hold.method = "PUT";
      hold.path = "/api/resources/a.txt";
      await saveChanges();
      await waitFor(() => expect(puts.length).toBe(1));
      void router.push("/files/b.txt");
      await waitFor(() => expect(promptNames().length).toBe(2));
      const second = useLayoutStore().prompts[1].id;
      hold.path = "";
      hold.release();
      await waitFor(() => expect(showError).toHaveBeenCalled());
      await new Promise((r) => setTimeout(r, 150));
      expect({
        route: currentPath(),
        prompts: useLayoutStore().prompts.map((p) =>
          p.id === second ? "second" : p.prompt
        ),
        go: go.mock.calls,
      }).toEqual({ route: "/files/a.txt", prompts: ["second"], go: [] });
    } finally {
      go.mockRestore();
      putStatus = 200;
      showError.mockClear();
    }
  });

  // A forced logout while "Save changes" is on its way (here: the PUT
  // itself refused with 401): the logout's navigation replaced the Back
  // that asked, and the save does not answer that Back either.
  it("a 'Save changes' refused with 401 does not answer the Back that asked", async () => {
    reset();
    putStatus = 401;
    await open("/settings");
    await router.push("/files/a.txt");
    const editor = await shownEditor("the content of a");
    editor.setValue("precious edits of a");
    // (Back itself is a go(-1))
    void router.back();
    await waitFor(() =>
      expect(promptNames()).toEqual(["discardEditorChanges"])
    );
    const go = vi.spyOn(router.options.history, "go");
    try {
      await saveChanges();
      await waitFor(() =>
        expect(router.currentRoute.value.path).toBe("/login")
      );
      await new Promise((r) => setTimeout(r, 300));
      expect({
        route: router.currentRoute.value.path,
        prompts: promptNames(),
        kept: kept()?.map((e: any) => e.content),
        location: router.options.history.location,
        go: go.mock.calls,
      }).toEqual({
        route: "/login",
        prompts: [],
        kept: ["precious edits of a"],
        location: router.currentRoute.value.fullPath,
        go: [],
      });
    } finally {
      go.mockRestore();
      putStatus = 200;
      showError.mockClear();
    }
  });
});

// "Save changes" in the leave question, its PUT slow (a large file, a slow
// link): the dialog stays as it is meanwhile, and the user may take the
// question back. When the PUT landed, the navigation that asked went on all
// the same, and what was typed meanwhile was dropped without a question.
describe(
  "the leave question while its 'Save changes' is on its way",
  { timeout: 60_000 },
  () => {
    afterEach(async () => {
      hold.path = "";
      hold.method = "GET";
      hold.release();
      wrapper?.unmount();
      wrapper = null;
      sessionStorage.clear();
      vi.mocked(buttons.success).mockClear();
      useLayoutStore().prompts.splice(0);
      await router.push("/login");
    });

    // "Save changes" asked, its PUT held
    async function savingFromTheQuestion() {
      await open("/files/a.txt");
      const editor = await shownEditor("the content of a");
      editor.setValue("precious edits of a");
      void router.push("/files/b.txt");
      await waitFor(() =>
        expect(promptNames()).toEqual(["discardEditorChanges"])
      );
      hold.method = "PUT";
      hold.path = "/api/resources/a.txt";
      await saveChanges();
      await waitFor(() => expect(puts.length).toBe(1));
      return editor;
    }
    const putLands = async () => {
      hold.path = "";
      hold.release();
      await waitFor(() =>
        expect(vi.mocked(buttons.success)).toHaveBeenCalled()
      );
      await new Promise((r) => setTimeout(r, 200));
    };

    // Cancel, Escape: the user stays, and types on
    for (const how of ["Cancel", "Escape"] as const) {
      it(`${how} meanwhile: the user stays, with what was typed since`, async () => {
        reset();
        const editor = await savingFromTheQuestion();
        if (how === "Cancel") button("Cancel").click();
        else escape();
        await waitFor(() => expect(promptNames()).toEqual([]));
        editor.navigateFileEnd();
        editor.insert(", typed after " + how);
        await putLands();
        expect({
          route: currentPath(),
          prompts: promptNames(),
          shown: isAce() ? ace.edit(editorEl()!).getValue() : null,
          file: RESOURCES["/api/resources/a.txt"].content,
        }).toEqual({
          route: "/files/a.txt",
          prompts: [],
          shown: "precious edits of a, typed after " + how,
          file: "precious edits of a",
        });
        // what was typed since is not saved: Close asks
        escape();
        expect(promptNames()).toEqual(["discardEditorChanges"]);
      });
    }

    // The question still open, but text typed while the PUT was on its way
    // (focus can leave the dialog with Tab): that is not saved, so the
    // question is asked again instead of leaving.
    it("typed meanwhile, the question still open: asked again", async () => {
      reset();
      const editor = await savingFromTheQuestion();
      editor.navigateFileEnd();
      editor.insert(", typed meanwhile");
      await putLands();
      expect({
        route: currentPath(),
        prompts: promptNames(),
        file: RESOURCES["/api/resources/a.txt"].content,
      }).toEqual({
        route: "/files/a.txt",
        prompts: ["discardEditorChanges"],
        file: "precious edits of a",
      });
      // the new question answers the same navigation
      button("Discard").click();
      await waitFor(() => expect(currentPath()).toBe("/files/b.txt"));
      expect(promptNames()).toEqual([]);
    });

    // control: answered, nothing typed since: saved, then left
    it("nothing typed meanwhile, the question still open: saved, then left", async () => {
      reset();
      await savingFromTheQuestion();
      await putLands();
      expect({
        route: currentPath(),
        prompts: promptNames(),
        file: RESOURCES["/api/resources/a.txt"].content,
      }).toEqual({
        route: "/files/b.txt",
        prompts: [],
        file: "precious edits of a",
      });
    });
  }
);

// The session ends (another request refused, or the inactivity logout)
// while a PUT sent before is on its way, and the PUT then succeeds. The
// logout kept the editor's text, including what was typed after Save; the
// save, answered once the editor was gone, dropped it, and the file holds
// only the saved part.
describe(
  "a forced logout while a save is on its way",
  { timeout: 60_000 },
  () => {
    afterEach(async () => {
      hold.path = "";
      hold.method = "GET";
      hold.release();
      wrapper?.unmount();
      wrapper = null;
      sessionStorage.clear();
      vi.mocked(buttons.success).mockClear();
      useLayoutStore().prompts.splice(0);
      await router.push("/login");
    });

    it("keeps the text typed after Save", async () => {
      reset();
      await open("/files/a.txt");
      const editor = await shownEditor("the content of a");
      editor.setValue("saved text");
      hold.method = "PUT";
      hold.path = "/api/resources/a.txt";
      ctrlS();
      editor.navigateFileEnd();
      editor.insert(", typed meanwhile");
      logout(undefined, useAuthStore().jwt);
      await waitFor(() =>
        expect(router.currentRoute.value.path).toBe("/login")
      );
      const typed = {
        path: "/files/a.txt",
        content: "saved text, typed meanwhile",
        base: fingerprint("the content of a"),
      };
      expect(kept()).toEqual([typed]);
      // the server answers the save
      hold.path = "";
      hold.release();
      await waitFor(() =>
        expect(vi.mocked(buttons.success)).toHaveBeenCalled()
      );
      expect(RESOURCES["/api/resources/a.txt"].content).toBe("saved text");
      // kept, and now written over what the file holds: the saved text
      expect(kept()).toEqual([{ ...typed, base: fingerprint("saved text") }]);
    });

    // Logged in again and led back to the file: the restore question said
    // the file had changed since the logout (someone saved it, or another
    // file is now at this path), and moved its focus to Cancel. The only
    // change was the user's own save.
    it("the restore question then does not say that someone changed the file", async () => {
      reset();
      await open("/files/a.txt");
      const editor = await shownEditor("the content of a");
      editor.setValue("saved text");
      hold.method = "PUT";
      hold.path = "/api/resources/a.txt";
      ctrlS();
      editor.navigateFileEnd();
      editor.insert(", typed meanwhile");
      logout(undefined, useAuthStore().jwt);
      await waitFor(() =>
        expect(router.currentRoute.value.path).toBe("/login")
      );
      hold.path = "";
      hold.release();
      await waitFor(() =>
        expect(vi.mocked(buttons.success)).toHaveBeenCalled()
      );
      // the same user logs in again on this tab, and is led back to the file
      parseToken(token);
      await router.push("/files/a.txt");
      await shownEditor("saved text");
      await waitFor(() =>
        expect(promptNames()).toEqual(["restoreEditorChanges"])
      );
      expect(useLayoutStore().prompts[0].props).toEqual({ changed: false });
    });

    // A text kept by an earlier logout, its restore question closed without
    // an answer (kept for later), then a save that is answered once the user has left
    // the file: that text was written over the file as it was, not over what
    // this save stored, and the question must still say the file changed.
    it("a text kept before, still unanswered, keeps what it was written over", async () => {
      reset();
      const older = {
        path: "/files/a.txt",
        content: "the content of a, edited before",
        base: fingerprint("the content of a"),
      };
      sessionStorage.setItem(
        "editor-unsaved",
        JSON.stringify({ user: 1, username: "alice", edits: [older] })
      );
      await open("/files/a.txt");
      const editor = await shownEditor("the content of a");
      await waitFor(() =>
        expect(promptNames()).toEqual(["restoreEditorChanges"])
      );
      // closed without an answer (as Escape or a click outside does)
      useLayoutStore().closeHovers();
      editor.setValue("saved text");
      hold.method = "PUT";
      hold.path = "/api/resources/a.txt";
      ctrlS();
      // the user leaves the file while the PUT is on its way (still unsaved
      // until it is answered: asked, Discard)
      void router.push("/settings");
      await waitFor(() =>
        expect(promptNames()).toEqual(["discardEditorChanges"])
      );
      await waitFor(() => expect(button("Discard")).toBeDefined());
      button("Discard").click();
      await waitFor(() => expect(currentPath()).toBe("/settings"));
      hold.path = "";
      hold.release();
      await waitFor(() =>
        expect(vi.mocked(buttons.success)).toHaveBeenCalled()
      );
      expect(RESOURCES["/api/resources/a.txt"].content).toBe("saved text");
      expect(kept()).toEqual([older]);
    });
  }
);
