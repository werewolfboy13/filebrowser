<template>
  <div id="editor-container">
    <header-bar>
      <action icon="close" :label="t('buttons.close')" @action="close()" />
      <title>{{ fileStore.req?.name ?? "" }}</title>

      <action
        icon="add"
        @action="increaseFontSize"
        :label="t('buttons.increaseFontSize')"
      />
      <span class="editor-font-size">{{ fontSize }}px</span>
      <action
        icon="remove"
        @action="decreaseFontSize"
        :label="t('buttons.decreaseFontSize')"
      />

      <action
        v-if="authStore.user?.perm.modify && editor"
        id="save-button"
        icon="save"
        :label="t('buttons.save')"
        @action="save()"
      />

      <action
        icon="preview"
        :label="t('buttons.preview')"
        @action="preview()"
        v-show="isMarkdownFile"
      />
    </header-bar>

    <!-- preview container -->
    <div class="loading delayed" v-if="layoutStore.loading">
      <div class="spinner">
        <div class="bounce1"></div>
        <div class="bounce2"></div>
        <div class="bounce3"></div>
      </div>
    </div>
    <template v-else>
      <div class="editor-header">
        <Breadcrumbs base="/files" noLink />

        <div>
          <button
            :disabled="isSelectionEmpty"
            @click="executeEditorCommand('copy')"
          >
            <span><i class="material-icons">content_copy</i></span>
          </button>
          <button
            :disabled="isSelectionEmpty"
            @click="executeEditorCommand('cut')"
          >
            <span><i class="material-icons">content_cut</i></span>
          </button>
          <button @click="executeEditorCommand('paste')">
            <span><i class="material-icons">content_paste</i></span>
          </button>
          <button @click="executeEditorCommand('openCommandPalette')">
            <span><i class="material-icons">more_vert</i></span>
          </button>
        </div>
      </div>

      <div
        v-show="isPreview && isMarkdownFile"
        id="preview-container"
        class="md_preview"
        v-html="previewContent"
      ></div>
      <form v-show="!isPreview || !isMarkdownFile" id="editor"></form>
    </template>
  </div>
</template>

<script setup lang="ts">
import { files as api } from "@/api";
import buttons from "@/utils/buttons";
import url from "@/utils/url";
import ace, { Ace } from "ace-builds";
import "ace-builds/src-noconflict/ext-language_tools";
import modelist from "ace-builds/src-noconflict/ext-modelist";

import Breadcrumbs from "@/components/Breadcrumbs.vue";
import Action from "@/components/header/Action.vue";
import HeaderBar from "@/components/header/HeaderBar.vue";
import { useAuthStore } from "@/stores/auth";
import { useFileStore } from "@/stores/file";
import { useLayoutStore } from "@/stores/layout";
import { getEditorTheme } from "@/utils/theme";
import { configureAce } from "@/utils/ace";
import { sanitizeMarkdownHtml } from "@/utils/sanitize";
import { marked } from "marked";
import markedKatex from "marked-katex-extension";
import { inject, onBeforeUnmount, onMounted, ref, watchEffect } from "vue";
import { useI18n } from "vue-i18n";
import {
  onBeforeRouteLeave,
  onBeforeRouteUpdate,
  useRoute,
  useRouter,
  type NavigationGuardNext,
} from "vue-router";
import { read, copy } from "@/utils/clipboard";
import { hasText } from "@/utils/fileText";
import {
  clearUnsavedSource,
  dropUnsaved,
  fingerprint,
  rebaseUnsaved,
  setUnsavedSource,
  unsavedFor,
} from "@/utils/unsavedEdit";

const $showError = inject<IToastError>("$showError")!;

const fileStore = useFileStore();
const authStore = useAuthStore();
const layoutStore = useLayoutStore();

const { t } = useI18n();

const route = useRoute();
const router = useRouter();
// The file whose text this editor holds: what it saves and keeps, whatever
// the route says by then. Until that text has arrived, the file it was
// opened for (see initEditor).
let filePath = route.path;

const editor = ref<Ace.Editor | null>(null);
const fontSize = ref(parseInt(localStorage.getItem("editorFontSize") || "14"));

const isPreview = ref(false);
const previewContent = ref("");
const isMarkdownFile =
  fileStore.req?.name.endsWith(".md") ||
  fileStore.req?.name.endsWith(".markdown");
const katexOptions = {
  output: "mathml" as const,
  throwOnError: false,
};
marked.use(markedKatex(katexOptions));

const isSelectionEmpty = ref(true);

const executeEditorCommand = (name: string) => {
  if (name == "paste") {
    read()
      .then((data) => {
        editor.value?.execCommand("paste", {
          text: data,
        });
      })
      .catch((e) => {
        if (
          document.queryCommandSupported &&
          document.queryCommandSupported("paste")
        ) {
          document.execCommand("paste");
        } else {
          console.warn("the clipboard api is not supported", e);
        }
      });
    return;
  }
  if (name == "copy" || name == "cut") {
    const selectedText = editor.value?.getCopyText();
    copy({ text: selectedText });
  }
  editor.value?.execCommand(name);
};

// The file's content as this editor last loaded or saved it.
let baseContent = "";
// The latest save still on its way, if any, with the text it carries.
type Saving = { content: string };
let saving: Saving | null = null;
// What the last Discard put back: that save's text (null: baseContent).
let discarded: Saving | null = null;
let discards = 0;
// A kept text of this file not answered yet (the restore question open,
// or closed with Cancel or Escape): a save of the file keeps it.
let keptPending = false;

let unmounted = false;

// No editor yet (the file still loading): nothing typed, nothing to save.
const isClean = () =>
  editor.value === null || editor.value.session.getUndoManager().isClean();

// What a forced logout keeps of this editor (see utils/unsavedEdit), and
// what it took last: a save on its way then may still go through.
let handedOver: { content: string; base: string } | null = null;
const unsavedSource = () => {
  if (!editor.value || editor.value.session.getUndoManager().isClean()) {
    return null;
  }
  handedOver = {
    content: editor.value.getValue(),
    base: fingerprint(baseContent),
  };
  return { path: filePath, ...handedOver };
};

onMounted(() => {
  window.addEventListener("keydown", keyEvent);
  window.addEventListener("beforeunload", handlePageChange);
  setUnsavedSource(unsavedSource);

  watchEffect(async () => {
    if (isMarkdownFile && isPreview.value) {
      const new_value = editor.value?.getValue() || "";
      try {
        previewContent.value = sanitizeMarkdownHtml(await marked(new_value));
      } catch (error) {
        console.error("Failed to convert content to HTML:", error);
        previewContent.value = "";
      }
    }
  });

  configureAce();

  if (!layoutStore.loading) {
    initEditor(fileStore.req);
  } else {
    const unwatch = watchEffect(() => {
      // Initialize editor when layout is loaded
      if (!layoutStore.loading) {
        setTimeout(() => {
          // the content just fetched, not the copy the store held when this
          // editor was mounted (e.g. the preview's, for "Edit as Text");
          // never once unmounted (ace.edit would take the next editor's form)
          if (!unmounted) initEditor(fileStore.req);
          unwatch();
        }, 50);
      }
    });
  }
});

onBeforeUnmount(() => {
  unmounted = true;
  window.removeEventListener("keydown", keyEvent);
  window.removeEventListener("beforeunload", handlePageChange);
  clearUnsavedSource(unsavedSource);
  editor.value?.destroy();
});

// Discard in the question on leaving or closing: the edits are dropped
// before the navigation is on its way, which the router may not take (a
// newer one replaced it): the editor then shows the file's text, not edits
// it counts as saved. While a save is on its way, the file's text is the
// one that save carries: Discard drops only what is not being saved (never
// the text from before the save, which a later save would write over it).
const discard = () => {
  discards++;
  discarded = saving;
  editor.value?.setValue(saving?.content ?? baseContent, -1);
  editor.value?.session.getUndoManager().reset();
};

// Leaving this file with unsaved changes (Back, Forward, a link): ask.
// Every navigation that reaches this editor's guards counts here: the
// router takes one at a time, and a newer one drops the one before it.
let navigations = 0;
const askBeforeLeaving = (next: NavigationGuardNext) => {
  if (isClean()) {
    next();

    return;
  }

  const navigation = navigations;
  // the navigation that asked is still the router's (not dropped for a
  // newer one): next(false) to a dropped one would abort it, and the router
  // would then step the history of a dropped Back forward again. A logout
  // to the login page is such a newer one (it reaches these guards, the
  // editor still mounted when it starts); one to an outside logout page
  // unmounts the editor without a navigation, but closes every question
  // first, and a closed question answers nothing.
  const stillAsking = () => navigation === navigations;
  // This question only, closed here (a page outside the files may not close
  // it), not whichever is on top: another may have been asked since.
  const id = layoutStore.showHover({
    prompt: "discardEditorChanges",
    confirm: (event: Event) => {
      event.preventDefault();
      // if the router sends this navigation on elsewhere (to /403, say), it
      // does not ask again; if it no longer takes it (another one since),
      // the user stays, with the file's text
      discard();
      layoutStore.closeHover(id);
      if (stillAsking()) next();
    },
    saveAction: async () => {
      let saved = true;
      try {
        await save(true);
      } catch {
        // not saved (the error is shown): stay, with the edits
        saved = false;
      }
      // taken back while the save was on its way (Cancel, Escape, a click
      // beside the dialog): the user stays, and the navigation is left
      // unanswered, as Cancel leaves it
      const open = layoutStore.prompts.some((prompt) => prompt.id === id);
      layoutStore.closeHover(id);
      if (!open || !stillAsking()) return;
      if (!saved) next(false);
      else if (isClean()) next();
      // typed while the save was on its way: that is not saved, ask again
      else askBeforeLeaving(next);
    },
  });
};

// To another file or folder.
onBeforeRouteUpdate((to, from, next) => {
  navigations++;
  askBeforeLeaving(next);
});
// Out of the files altogether (a jump in the history to the settings, say),
// but never in the way of a logout: the session is over (logout() clears
// the user before it leaves; a forced logout has kept the text already, see
// utils/unsavedEdit, and a deliberate one drops it). A logged-in user's
// jump to the login page asks like any other: the router then sends them
// on to /files/, where nothing is asked again (Discard dropped the edits,
// Save changes saved them).
onBeforeRouteLeave((to, from, next) => {
  navigations++;
  if (!authStore.isLoggedIn) {
    next();
    return;
  }
  askBeforeLeaving(next);
});

const initEditor = (req: Resource | null) => {
  // Only with the file's text (see hasText): without it the editor would show
  // an empty text, and a save would write that over the file. No editor, no
  // Save (nor Ctrl+S, nor a question on leaving).
  if (req === null || !hasText(req)) return;
  // The file this text is of: it was fetched for the latest route, which
  // need not be the one this editor was opened for (a second jump in the
  // history while the first file loaded keeps this editor, and brings
  // another file's text). (api.fetch always sets url; the fallback is for a
  // resource built by hand.)
  filePath = req.url ?? filePath;
  const fileContent = req.content ?? "";
  baseContent = fileContent;
  editor.value = ace.edit("editor", {
    value: fileContent,
    showPrintMargin: false,
    readOnly: req.type === "textImmutable",
    theme: getEditorTheme(authStore.user?.aceEditorTheme ?? ""),
    mode: modelist.getModeForPath(req.name).mode,
    wrap: true,
    enableBasicAutocompletion: true,
    enableLiveAutocompletion: true,
    enableSnippets: true,
  });

  editor.value.setFontSize(fontSize.value);
  editor.value.focus();

  const selection = editor.value?.getSelection();
  selection.on("changeSelection", function () {
    isSelectionEmpty.value = selection.isEmpty();
  });

  offerUnsaved(fileContent);
};

// Unsaved changes to this file kept by a forced logout: ask whether to put
// them back in the editor. Never without asking: the file may have changed
// since. Closing the question without an answer keeps them for next time.
// changed: the file no longer has the content they were written over (or
// that is not known); the question says so.
const offerUnsaved = (fileContent: string) => {
  const path = filePath;
  const kept = unsavedFor(authStore.user, path);
  if (kept === null) return;
  if (kept.content === fileContent) {
    dropUnsaved(path);
    return;
  }
  keptPending = true;
  layoutStore.showHover({
    prompt: "restoreEditorChanges",
    props: { changed: kept.base !== fingerprint(fileContent) },
    // Restore: the kept text replaces the editor's, as unsaved changes
    // (Undo brings back the file's content; nothing is saved yet)
    confirm: () => {
      editor.value?.setValue(kept.content, -1);
      keptPending = false;
      dropUnsaved(path);
      layoutStore.closeHovers();
    },
    // Discard
    action: () => {
      keptPending = false;
      dropUnsaved(path);
      layoutStore.closeHovers();
    },
  });
};

const keyEvent = (event: KeyboardEvent) => {
  if (event.code === "Escape") {
    close();
  }

  if (!event.ctrlKey && !event.metaKey) {
    return;
  }

  if (event.key !== "s") {
    return;
  }

  event.preventDefault();
  save();
};

const handlePageChange = (event: BeforeUnloadEvent) => {
  if (!isClean()) {
    event.preventDefault();
    // returnValue is now depecrated, though keeping in for legacy browser support
    // https://developer.mozilla.org/en-US/docs/Web/API/BeforeUnloadEvent/returnValue
    event.returnValue = true;
  }
};

const save = async (throwError?: boolean) => {
  // Not before the editor has the file's text (a PUT of nothing would
  // empty the file). An emptied editor is saved: its text is "".
  if (editor.value === null) return;
  const button = "save";
  buttons.loading("save");

  // Saved: this text, not what is typed while the PUT is on its way or
  // right after it (Ace would add a key typed soon after the last ones to
  // their undo step): that starts a step of its own, and stays unsaved.
  const undoManager = editor.value.session.getUndoManager();
  undoManager.startNewGroup();
  const revision = undoManager.getRevision();
  const content = editor.value.getValue();
  const thisSave: Saving = { content };
  const discardsBefore = discards;
  saving = thisSave;
  try {
    try {
      await api.put(filePath, content);
    } finally {
      if (saving === thisSave) saving = null;
    }
    baseContent = content;
    // A Discard while the PUT was on its way reset the undo history where
    // it put back this text (or a later save's): that is the saved state
    // now, and the revision taken above is no longer in that history.
    if (discards === discardsBefore) undoManager.markClean(revision);
    // Not once unmounted: a forced logout since kept the editor's text,
    // which may hold what was typed after this save began. (If it is only
    // what was saved, opening the file again drops it without asking.) That
    // text was written over what this save stored: the question on opening
    // the file again must not say someone else changed it.
    if (unmounted) {
      if (handedOver !== null) {
        const base = fingerprint(content);
        rebaseUnsaved(filePath, handedOver, base);
        handedOver = { ...handedOver, base };
      }
    } else if (!keptPending) {
      dropUnsaved(filePath);
    }
    buttons.success(button);
  } catch (e: any) {
    // A Discard put back this save's text as the file's, and the file does
    // not hold it: unsaved (no revision is ever at bookmark -1)
    if (discarded === thisSave) undoManager.markClean(-1);
    buttons.done(button);
    $showError(e);
    if (throwError) throw e;
  }
};

const increaseFontSize = () => {
  fontSize.value += 1;
  editor.value?.setFontSize(fontSize.value);
  localStorage.setItem("editorFontSize", fontSize.value.toString());
};

const decreaseFontSize = () => {
  if (fontSize.value > 1) {
    fontSize.value -= 1;
    editor.value?.setFontSize(fontSize.value);
    localStorage.setItem("editorFontSize", fontSize.value.toString());
  }
};

const close = () => {
  if (!isClean()) {
    layoutStore.showHover({
      prompt: "discardEditorChanges",
      confirm: (event: Event) => {
        event.preventDefault();
        discard();
        finishClose();
      },
      saveAction: async () => {
        try {
          await save(true);
          finishClose();
        } catch {}
      },
    });
    return;
  }
  finishClose();
};

const finishClose = () => {
  const uri = url.removeLastDir(route.path) + "/";
  router.push({ path: uri });
};

const preview = () => {
  isPreview.value = !isPreview.value;
};
</script>

<style scoped>
.editor-font-size {
  margin: 0 0.5em;
  color: var(--fg);
}

.editor-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.editor-header > div > button {
  background: transparent;
  color: var(--action);
  border: none;
  outline: none;
  opacity: 0.8;
  cursor: pointer;
}

.editor-header > div > button:hover:not(:disabled) {
  opacity: 1;
}

.editor-header > div > button:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.editor-header > div > button > span > i {
  font-size: 1.2rem;
}
</style>
