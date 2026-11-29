// @vitest-environment jsdom
//
// A CSV file is asked for with X-Encoding: true, for its raw bytes (the
// table decodes them in the encoding the user picks). The server answers
// that only for a user who may download the file: to anyone else it says
// 202 Accepted, as plain text, and the JSON parse of that failed, so a user
// who may modify but not download got "Something really went wrong"
// instead of the preview's word that the content cannot be shown without
// permission to download it. Such a user now asks for the file as for any
// other text file.
//
// Real api/files.ts and fetchURL; fetch answers as resourceGetHandler
// (http/resource.go) does.
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.hoisted(() => {
  (window as any).FileBrowser = {
    AuthMethod: "json",
    BaseURL: "",
    StaticURL: "/static",
    LoginPage: true,
    LogoutPage: "/login",
    TusSettings: { chunkSize: 1, retryCount: 0 },
  };
});
vi.mock("@/utils/auth", () => ({
  renew: vi.fn(),
  logout: vi.fn(),
  parseToken: vi.fn(),
}));

import { createPinia, setActivePinia } from "pinia";
import { fetch as fetchResource } from "@/api/files";
import { useAuthStore } from "@/stores/auth";

const CONTENT = "a1,a2";

// resourceGetHandler for a small text file the user may modify: with
// X-Encoding true, 202 without Download permission, else the raw bytes;
// without it, the file's JSON, its content only with Download permission
// (FileOptions.Content).
function server(download: boolean) {
  return vi.fn(async (url: any, init?: any) => {
    const name = String(url).split("?")[0].replace("/api/resources/", "");
    if (init?.headers?.["X-Encoding"] === "true") {
      if (!download) {
        return new Response("202 Accepted\n", {
          status: 202,
          headers: { "Content-Type": "text/plain; charset=utf-8" },
        });
      }
      return new Response(CONTENT, {
        status: 200,
        headers: { "Content-Type": "application/octet-stream" },
      });
    }
    return new Response(
      JSON.stringify({
        name,
        path: "/" + name,
        type: "text",
        extension: "." + name.split(".").pop(),
        isDir: false,
        size: CONTENT.length,
        modified: "2026-11-18T10:00:00Z",
        mode: 420,
        ...(download ? { content: CONTENT } : {}),
      }),
      { status: 200, headers: { "Content-Type": "application/json" } }
    );
  });
}

async function fetchAs(download: boolean, name: string) {
  useAuthStore().user = { id: 1, perm: { modify: true, download } } as any;
  const fetch = server(download);
  vi.stubGlobal("fetch", fetch);
  const req = await fetchResource("/files/" + name);
  return {
    sent: fetch.mock.calls.map((c: any) => c[1]?.headers?.["X-Encoding"]),
    type: req.type,
    content: req.content,
    raw: req.rawContent !== undefined,
  };
}

describe("a text file for a user who may modify it", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  for (const name of ["table.csv", "TABLE.CSV", "notes.txt"]) {
    it(`without Download permission, ${name}: the file without its content`, async () => {
      expect(await fetchAs(false, name)).toEqual({
        sent: ["false"],
        type: "text",
        content: undefined,
        raw: false,
      });
    });
  }

  // control: the table still gets the raw bytes
  it("with Download permission, table.csv: its raw content", async () => {
    expect(await fetchAs(true, "table.csv")).toEqual({
      sent: ["true"],
      type: "text",
      content: CONTENT,
      raw: true,
    });
  });
});
