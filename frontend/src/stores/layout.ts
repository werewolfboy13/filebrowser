import { defineStore } from "pinia";

// Gives every prompt pushed on the stack its own id (see PopupProps.id).
let nextPromptId = 0;
// import { useAuthPreferencesStore } from "./auth-preferences";
// import { useAuthEmailStore } from "./auth-email";

export const useLayoutStore = defineStore("layout", {
  // convert to a function
  state: (): {
    loading: boolean;
    prompts: PopupProps[];
    showShell: boolean | null;
  } => ({
    loading: false,
    prompts: [],
    showShell: false,
  }),
  getters: {
    currentPrompt(state) {
      return state.prompts.length > 0
        ? state.prompts[state.prompts.length - 1]
        : null;
    },
    currentPromptName(): string | null | undefined {
      return this.currentPrompt?.prompt;
    },
    // user and jwt getter removed, no longer needed
  },
  actions: {
    // no context as first argument, use `this` instead
    toggleShell() {
      this.showShell = !this.showShell;
    },
    setCloseOnPrompt(closeFunction: () => Promise<string>, onPrompt: string) {
      const prompt = this.prompts.find((prompt) => prompt.prompt === onPrompt);
      if (prompt) {
        prompt.close = closeFunction;
      }
    },
    // returns the prompt's id (see closeHover)
    showHover(value: PopupProps | string): number {
      const id = ++nextPromptId;
      if (typeof value !== "object") {
        this.prompts.push({
          id,
          prompt: value,
          confirm: null,
          action: undefined,
          saveAction: undefined,
          props: null,
          close: null,
        });
        return id;
      }

      this.prompts.push({
        id,
        prompt: value.prompt,
        confirm: value?.confirm,
        action: value?.action,
        saveAction: value?.saveAction,
        props: value?.props,
        close: value?.close,
      });
      return id;
    },
    showError() {
      this.prompts.push({
        id: ++nextPromptId,
        prompt: "error",
        confirm: null,
        action: undefined,
        props: null,
        close: null,
      });
    },
    showSuccess() {
      this.prompts.push({
        id: ++nextPromptId,
        prompt: "success",
        confirm: null,
        action: undefined,
        props: null,
        close: null,
      });
    },
    closeHovers() {
      this.prompts.pop()?.close?.();
    },
    // That prompt only, wherever it is on the stack (another one may have
    // been shown on top of it since); nothing if it is closed already.
    closeHover(id: number) {
      const i = this.prompts.findIndex((prompt) => prompt.id === id);
      if (i !== -1) this.prompts.splice(i, 1)[0].close?.();
    },
    // easily reset state using `$reset`
    clearLayout() {
      this.$reset();
    },
  },
});
