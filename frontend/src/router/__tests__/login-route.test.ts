// @vitest-environment jsdom
//
// The router sends a logged-in user who asks for the login page on to the
// files. It judged that by the path's end: any path ending in /login, so a
// file or folder named "login" (/files/login, /files/docs/login) could not
// be opened, and the user landed on /files/. Now only the login route
// itself is sent on.
//
// The real router; the views are stand-ins, and the session check of the
// first navigation does nothing (no request is sent).
import { beforeEach, describe, expect, it, vi } from "vitest";

const stub = vi.hoisted(() => {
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
  return (name: string) => ({
    default: { name, render: () => null },
  });
});

vi.mock("@/utils/auth", () => ({
  login: vi.fn(async () => {}),
  validateLogin: vi.fn(async () => {}),
}));
vi.mock("@/views/Login.vue", () => stub("Login"));
vi.mock("@/views/Layout.vue", async () => {
  const { h } = await import("vue");
  const { RouterView } = await import("vue-router");
  return { default: { render: () => h(RouterView) } };
});
vi.mock("@/views/Files.vue", () => stub("Files"));
vi.mock("@/views/Share.vue", () => stub("Share"));
vi.mock("@/views/settings/Users.vue", () => stub("Users"));
vi.mock("@/views/settings/User.vue", () => stub("User"));
vi.mock("@/views/Settings.vue", () => stub("Settings"));
vi.mock("@/views/settings/Global.vue", () => stub("Global"));
vi.mock("@/views/settings/Profile.vue", () => stub("Profile"));
vi.mock("@/views/settings/Shares.vue", () => stub("Shares"));
vi.mock("@/views/Errors.vue", () => stub("Errors"));

import { createPinia, setActivePinia } from "pinia";
import router from "@/router";
import { useAuthStore } from "@/stores/auth";

const goTo = async (path: string) => {
  await router.push(path);
  return router.currentRoute.value.path;
};

describe("the login route", () => {
  beforeEach(async () => {
    setActivePinia(createPinia());
    useAuthStore().user = {
      id: 1,
      username: "alice",
      locale: "en",
      perm: { admin: false },
    } as any;
    // somewhere else first: the next navigation is not the first one
    await router.push("/files/");
  });

  it("a file or folder named login opens", async () => {
    expect(await goTo("/files/login")).toBe("/files/login");
    expect(await goTo("/files/docs/login")).toBe("/files/docs/login");
  });

  it("sends a logged-in user on to the files", async () => {
    await router.push("/files/docs/");
    expect(await goTo("/login")).toBe("/files/");
    await router.push("/files/docs/");
    expect(await goTo("/login/")).toBe("/files/");
  });

  it("opens for a user not logged in", async () => {
    useAuthStore().user = null;
    expect(await goTo("/login")).toBe("/login");
  });
});
