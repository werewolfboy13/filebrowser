// @vitest-environment jsdom
//
// The editor saves only a text it holds: one the server sent. Files.vue opens
// a file whose text the server left out (over its size limit for text, or for
// a user who may modify but not download) in the preview; should the Editor
// still be given one, at mount or once the file has loaded, it offers no Save
// and Ctrl+S sends nothing (a save wrote an empty text over the file).
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (window as any).FileBrowser = {
    AuthMethod: "json",
    BaseURL: "",
    StaticURL: "/static",
    Name: "",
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

vi.mock("@/utils/auth", () => ({ renew: vi.fn(), logout: vi.fn() }));
vi.mock("@/utils/buttons", () => ({
  default: { loading: vi.fn(), success: vi.fn(), done: vi.fn() },
}));
vi.mock("@/api", () => ({ files: { put: vi.fn(async () => undefined) } }));
vi.mock("vue-router", () => ({
  useRoute: () => ({ path: "/files/notes.txt", query: {} }),
  useRouter: () => ({ push: vi.fn() }),
  onBeforeRouteUpdate: vi.fn(),
  onBeforeRouteLeave: vi.fn(),
}));
vi.mock("vue-i18n", async (orig) => ({
  ...(await orig<typeof import("vue-i18n")>()),
  useI18n: () => ({ t: (k: string) => k }),
}));

import { mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import Editor from "@/views/files/Editor.vue";
import { files as api } from "@/api";
import { useAuthStore } from "@/stores/auth";
import { useFileStore } from "@/stores/file";
import { useLayoutStore } from "@/stores/layout";

const waitFor = (check: () => void) => vi.waitFor(check, { timeout: 10_000 });
const notes = (fields: object) =>
  ({
    name: "notes.txt",
    path: "/notes.txt",
    type: "text",
    extension: ".txt",
    isDir: false,
    items: [],
    size: 42,
    ...fields,
  }) as any;
const ctrlS = () =>
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "s", ctrlKey: true, bubbles: true })
  );
const isAce = () =>
  document.getElementById("editor")?.classList.contains("ace_editor") === true;

let wrapper: VueWrapper | null = null;

function mountEditor(req: any, loading = false) {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: 1,
    perm: { modify: true },
    aceEditorTheme: "",
  } as any;
  useFileStore().req = req;
  useLayoutStore().loading = loading;
  wrapper = mount(Editor, {
    attachTo: document.body,
    global: {
      mocks: { $t: (k: string) => k },
      provide: { $showError: vi.fn() },
      stubs: { Breadcrumbs: true },
    },
  });
}

// What the editor offers, and what Ctrl+S sends, after the deferred set-up
// (50 ms after the file has loaded) has had its time.
async function offered() {
  await new Promise((r) => setTimeout(r, 150));
  ctrlS();
  await new Promise((r) => setTimeout(r, 0));
  return {
    editor: isAce(),
    saveButton: document.getElementById("save-button") !== null,
    puts: vi.mocked(api.put).mock.calls,
  };
}

describe(
  "the editor saves only a text the server sent",
  { timeout: 30_000 },
  () => {
    afterEach(() => {
      wrapper?.unmount();
      wrapper = null;
      vi.mocked(api.put).mockClear();
    });

    it("given a file without its content, offers and sends no save", async () => {
      mountEditor(notes({}));
      expect(await offered()).toEqual({
        editor: false,
        saveButton: false,
        puts: [],
      });
    });

    it("nor when the file loaded meanwhile comes without its content", async () => {
      // mounted while the file loads ("Edit as Text"): the preview's copy
      mountEditor(notes({ content: "the preview's copy" }), true);
      useFileStore().req = notes({ type: "blob", size: 11 * 1024 * 1024 });
      useLayoutStore().loading = false;
      expect(await offered()).toEqual({
        editor: false,
        saveButton: false,
        puts: [],
      });
    });

    it("an empty file (sent without content) opens, and saves", async () => {
      mountEditor(notes({ size: 0 }));
      await waitFor(() => expect(isAce()).toBe(true));
      ctrlS();
      await waitFor(() =>
        expect(vi.mocked(api.put).mock.calls).toEqual([
          ["/files/notes.txt", ""],
        ])
      );
    });

    it("a file with its content opens, and saves", async () => {
      mountEditor(notes({ content: "the content" }));
      await waitFor(() => expect(isAce()).toBe(true));
      ctrlS();
      await waitFor(() =>
        expect(vi.mocked(api.put).mock.calls).toEqual([
          ["/files/notes.txt", "the content"],
        ])
      );
    });
  }
);
