// @vitest-environment jsdom
//
// The server leaves out the text of a file for a user who may not download
// it. Files.vue opens such a file in the preview, not in the editor (which
// would show it empty, and a save would write that over the file); the
// preview had nothing for a text file, and showed a blank page with no word
// of why. It now says that the content cannot be shown without permission
// to download the file.
import { afterEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (window as any).FileBrowser = {
    AuthMethod: "json",
    BaseURL: "",
    StaticURL: "/static",
    Name: "",
    LoginPage: true,
    LogoutPage: "/login",
    ResizePreview: true,
    TusSettings: { chunkSize: 1, retryCount: 0 },
  };
});

vi.mock("@/utils/auth", () => ({ renew: vi.fn(), logout: vi.fn() }));
vi.mock("@/api", () => ({
  files: {
    fetch: vi.fn().mockResolvedValue({ items: [], isDir: true }),
    getDownloadURL: () => "/api/raw/notes.txt",
    getPreviewURL: () => "/api/preview/big/notes.txt",
    getSubtitlesURL: () => [],
  },
}));
vi.mock("vue-router", () => ({
  useRoute: () => ({
    path: "/files/notes.txt",
    fullPath: "/files/notes.txt",
    query: {},
  }),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
}));
vi.mock("vue-reader", () => ({ VueReader: { render: () => null } }));
vi.mock("@/components/files/ExtendedImage.vue", () => ({
  default: { render: () => null },
}));
vi.mock("@/components/files/VideoViewer.vue", () => ({
  default: { render: () => null },
}));
vi.mock("@/components/files/CsvViewer.vue", () => ({
  default: { render: () => null },
}));
vi.mock("vue-i18n", async (orig) => ({
  ...(await orig<typeof import("vue-i18n")>()),
  useI18n: () => ({ t: (k: string) => k }),
}));

import { flushPromises, mount, type VueWrapper } from "@vue/test-utils";
import { createPinia, setActivePinia } from "pinia";
import Preview from "@/views/files/Preview.vue";
import { useAuthStore } from "@/stores/auth";
import { useFileStore } from "@/stores/file";
import { readFileSync } from "node:fs";
import path from "node:path";

const en = JSON.parse(
  readFileSync(
    path.resolve(import.meta.dirname, "../../../i18n/en.json"),
    "utf8"
  )
);

let wrapper: VueWrapper | null = null;

function signIn(download: boolean) {
  setActivePinia(createPinia());
  useAuthStore().user = {
    id: 1,
    perm: { modify: true, download },
  } as any;
}

// What the preview shows of this file.
async function show(req: Resource) {
  useFileStore().req = req;
  wrapper = mount(Preview, {
    attachTo: document.body,
    global: {
      mocks: { $t: (k: string) => k },
      provide: { $showError: vi.fn() },
      stubs: {
        HeaderBar: true,
        Action: true,
        ExtendedImage: true,
        VideoViewer: true,
        CsvViewer: true,
        VueReader: true,
      },
    },
  });
  await flushPromises();
  // (without the icons' names)
  const preview = document.querySelector(".preview")?.cloneNode(true) as
    Element | undefined;
  preview?.querySelectorAll(".material-icons").forEach((i) => i.remove());
  return {
    text: preview?.textContent?.trim() ?? null,
    links: preview?.querySelectorAll("a").length ?? 0,
  };
}

// What the preview shows of notes.txt (42 bytes), sent as this type and
// without its content, to a user who may modify it and may download it or
// not.
async function previewOf(type: string, download: boolean, name = "notes.txt") {
  signIn(download);
  return show({
    name,
    path: "/" + name,
    url: "/files/" + name,
    type,
    extension: "." + name.split(".").pop(),
    isDir: false,
    items: [],
    size: 42,
  } as any);
}

describe("the preview of a text file sent without its content", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    wrapper?.unmount();
    wrapper = null;
    document.body.innerHTML = "";
  });

  it("says it cannot be shown without permission to download it", async () => {
    expect(await previewOf("text", false)).toEqual({
      text: "files.noPreviewWithoutDownload",
      links: 0,
    });
  });

  it("the same for a file the user may not modify (textImmutable)", async () => {
    expect(await previewOf("textImmutable", false)).toEqual({
      text: "files.noPreviewWithoutDownload",
      links: 0,
    });
  });

  // As the real api/files.ts asks for it and the server answers
  // (resourceGetHandler, http/resource.go): a name ending in ".csv" was
  // asked for with X-Encoding: true, which the server refuses without
  // Download permission (202, plain text): "Something really went wrong".
  it("the same for a CSV file, instead of an empty table", async () => {
    signIn(false);
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any, init?: any) =>
        init?.headers?.["X-Encoding"] === "true"
          ? new Response("202 Accepted\n", {
              status: 202,
              headers: { "Content-Type": "text/plain; charset=utf-8" },
            })
          : new Response(
              JSON.stringify({
                name: "table.csv",
                path: "/table.csv",
                type: "text",
                extension: ".csv",
                isDir: false,
                size: 42,
                modified: "2026-11-18T10:00:00Z",
                mode: 420,
              }),
              { status: 200, headers: { "Content-Type": "application/json" } }
            )
      )
    );
    const { fetch: fetchResource } =
      await vi.importActual<typeof import("@/api/files")>("@/api/files");
    const req = await fetchResource("/files/table.csv");
    expect(await show(req)).toEqual({
      text: "files.noPreviewWithoutDownload",
      links: 0,
    });
  });

  it("the message says what is missing", () => {
    expect(en.files.noPreviewWithoutDownload).toMatch(/permission to download/);
  });

  // controls
  it("a blob still says there is no preview, and offers the download", async () => {
    const shown = await previewOf("blob", true);
    expect(shown.text).toContain("files.noPreview");
    expect(shown.text).not.toContain("files.noPreviewWithoutDownload");
    expect(shown.links).toBeGreaterThan(0);
  });
});
