import type { Editor, JSONContent } from "@tiptap/core";
import {
  type VoidComponent,
  Show,
  createEffect,
  createMemo,
  createResource,
  createSignal,
  on,
  onCleanup,
  untrack,
} from "solid-js";
import { useBeforeLeave, useLocation, useNavigate } from "@solidjs/router";
import { revealBlock } from "./editor/core/blockLinks";
import { fileUploadStatuses } from "./editor/files/filePasteState";
import { imageUploadStatuses } from "./editor/images/imagePasteState";
import { NOTE_LINK_NAVIGATE_EVENT } from "./editor/extensions/NoteLinkSuggestion";
import { toaster } from "~/components/ui/toast";
import { normalizeMarkdownToHtml } from "~/server/lib/markdown";
import type { NoteDoc } from "~/lib/note-content/types";
import {
  fetchDoc,
  fetchDocLatest,
  type MetaRecord,
} from "~/services/docs.service";
import { useRemoteNoteChanges } from "~/features/live-sync/useRemoteNoteChanges";
import { shouldCheckRemote } from "~/features/live-sync/remote-note-change";
import { fetchDocContentVersion } from "~/services/docs.queries";
import { topLevelHashes } from "~/lib/note-content/markdown";
import { applyRemoteContent } from "./editor/core/applyRemoteContent";
import { newNoteTitle, titleFromFirstLine } from "./new-note-title";
import { useNoteMutations } from "~/hooks/useNoteMutations";
import TiptapEditor from "./TiptapEditor";
import { DocPropertiesCompactEditors } from "./DocPropertiesCompactEditors";
import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm-dialog";
import { Input } from "~/components/ui/input";
import { Text } from "~/components/ui/text";
import { Box, HStack, Stack } from "styled-system/jsx";

export type DocumentEditorApi = {
  save: () => Promise<void>;
  /** Appends blocks at the end of the note; autosave persists them. */
  appendBlocks: (blocks: JSONContent[]) => void;
  /** Uploads files at a screen point (else the cursor) as cards or pictures. */
  insertFiles: (files: File[], at?: { x: number; y: number }) => void;
  canSave: () => boolean;
  saving: () => boolean;
  /** True while leaving would lose text or an attachment. */
  dirty: () => boolean;
  error: () => string | undefined;
  /** What to ask before the user leaves a dirty note. */
  leavePrompt: () => { title: string; description: string };
  focus: () => void;
  /** The live TipTap editor, once mounted. */
  editor: () => Editor | undefined;
};

// Quiet period after the last keystroke before an autosave fires.
const AUTOSAVE_DELAY_MS = 1500;
// A failed save retries on its own, waiting longer each time up to the cap.
const RETRY_BASE_MS = 2000;
const RETRY_MAX_MS = 30_000;

// The note just created here. Its page puts the caret at the end, so the next
// keystroke lands in the note.
let caretAtEndOfNote: string | undefined;

// Reads the first H1 straight from the editor state so entities and marks
// never leak into the title the way regex-on-HTML would.
const firstH1Text = (ed: Editor) => {
  let text: string | undefined;
  ed.state.doc.descendants((node) => {
    if (text !== undefined) return false;
    if (node.type.name === "heading" && node.attrs.level === 1) {
      text = node.textContent.replace(/\s+/g, " ").trim();
      return false;
    }
    return true;
  });
  return text || undefined;
};

const DocumentEditor: VoidComponent<{
  docId?: string;
  class?: string;
  initialTitle?: string;
  initialMarkdown?: string;
  initialHTML?: string;
  onCreated?: (id: string) => void;
  onSaved?: (result: { id: string; updatedAt: string }) => void;
  apiRef?: (api: DocumentEditorApi) => void;
  showTopBar?: boolean;
  showAiPromptsBar?: boolean;
  showTitleInTopBar?: boolean;
  showSaveButtonInTopBar?: boolean;
  showNewDocTitleField?: boolean;
  preferH1TitleForNewDoc?: boolean;
  placeNewDocPropertiesAfterEditor?: boolean;
  selectFirstLineOnMount?: boolean;
  /** Focus the start of the document once the editor mounts. */
  focusOnMount?: boolean;
  pathPopoverPortalled?: boolean;
  /** Save existing docs automatically after a short pause in typing. */
  autosave?: boolean;
  /** Hide the inline error box when the host renders save errors itself. */
  hideInlineError?: boolean;
  /**
   * When true, saves also send the leading H1 as the title so a note whose
   * title mirrors its first heading stays in sync while editing.
   */
  syncTitleFromH1?: boolean;
  onTitleSynced?: (title: string) => void;
  minEditorHeight?: string;
  borderless?: boolean;
  phoneToolbar?: "inline" | "keyboard";
}> = (props) => {
  const [editor, setEditor] = createSignal<Editor | undefined>(undefined);
  const [saving, setSaving] = createSignal(false);
  const [error, setError] = createSignal<string | undefined>(undefined);
  const [dirty, setDirty] = createSignal(false);
  // Uploads live outside the document, so `dirty` cannot see them. A failed one
  // counts too: its file is only in this editor until Retry works.
  const [uploads, setUploads] = createSignal<"none" | "uploading" | "failed">(
    "none",
  );
  const atRisk = () => dirty() || uploads() !== "none";
  const [leaveDialogOpen, setLeaveDialogOpen] = createSignal(false);
  const [pendingRetry, setPendingRetry] = createSignal<(() => void) | null>(
    null,
  );
  let isMounted = true;
  onCleanup(() => {
    isMounted = false;
  });

  const [doc, { mutate }] = createResource(
    () => props.docId,
    (id) => fetchDoc(id),
  );
  const [newPath, setNewPath] = createSignal<string>("");
  const [newMeta, setNewMeta] = createSignal<MetaRecord>({});
  const [newTitle, setNewTitle] = createSignal(
    (props.initialTitle || "").trim() || "Untitled note",
  );
  const { create: runCreateDoc, saveContent: runSaveContent } =
    useNoteMutations();
  let lastAppliedInitialTitle = (props.initialTitle || "").trim();
  let hasAppliedInitialLineSelection = false;

  const isNew = createMemo(() => !props.docId);

  const displayTitle = createMemo(
    () => doc.latest?.title || newTitle().trim() || "Untitled note",
  );

  createEffect(() => {
    const incoming = (props.initialTitle || "").trim();
    if (incoming === lastAppliedInitialTitle) return;
    lastAppliedInitialTitle = incoming;
    setNewTitle(incoming || "Untitled note");
  });

  // Existing notes load their blocks; new notes start from HTML/markdown.
  const initialContent = createMemo(
    () => doc.latest?.content as JSONContent | undefined,
  );

  // This component is reused when the note changes, so code that resumes after
  // an await must check that its note is still the one shown.
  const showsNote = (id: string) => props.docId === id && doc.latest?.id === id;

  // The stored version this editor last agreed with. Saves send it so the
  // server can merge per block when another tab or ChatGPT wrote since.
  let base: {
    docId: string;
    version: number;
    hashes: Record<string, string>;
  } | null = null;
  const setBase = (docId: string, version: number, content: NoteDoc) => {
    base = { docId, version, hashes: topLevelHashes(content) };
  };
  createEffect(() => {
    const d = doc.latest;
    if (!d || base?.docId === d.id) return;
    setBase(d.id, d.contentVersion, d.content);
  });

  // A merged or remote version waiting for the cursor to leave its block.
  // It keeps its note id and version so a note switch cannot apply it to the
  // next note.
  let pendingRemote: {
    docId: string;
    version: number;
    content: NoteDoc;
  } | null = null;
  const adoptRemote = (
    ed: Editor,
    docId: string,
    version: number,
    next: NoteDoc,
  ) => {
    const result = applyRemoteContent(ed, next as JSONContent, {
      deferIfCursorInside: true,
    });
    if (result === "deferred") {
      pendingRemote = { docId, version, content: next };
      return false;
    }
    pendingRemote = null;
    setBase(docId, version, next);
    mutate((current) =>
      current?.id === docId
        ? { ...current, content: next, contentVersion: version }
        : current,
    );
    return true;
  };

  createEffect(() => {
    const ed = editor();
    if (!ed) return;
    const onBlur = () => {
      const d = doc.latest;
      const pending = pendingRemote;
      if (!pending || !d || dirty()) return;
      // A save since the deferral may have moved the note past it.
      if (pending.docId !== d.id || (base && pending.version < base.version)) {
        pendingRemote = null;
        return;
      }
      adoptRemote(ed, pending.docId, pending.version, pending.content);
    };
    ed.on("blur", onBlur);
    onCleanup(() => ed.off("blur", onBlur));
  });

  // Brings an idle editor up to the stored version. A dirty draft is left
  // alone: its next save sends `base`, and the server merges per block.
  // Reads with fetchDocLatest because a server-rendered page leaves the
  // `docs-get` cache entry holding its stale SSR payload.
  let recheckAfterSave = false;
  const checkRemote = async (reason: string, knownVersion?: number | null) => {
    const ed = editor();
    const d = doc.latest;
    if (!ed || !d || !base || !props.autosave || isNew()) return;
    if (dirty() || saving()) {
      if (saving()) recheckAfterSave = true;
      return;
    }
    if (knownVersion !== undefined) {
      if (knownVersion === null || knownVersion <= base.version) return;
    }
    try {
      const fresh = await fetchDocLatest(d.id);
      if (!showsNote(d.id)) return;
      if (fresh.id !== d.id || fresh.contentVersion <= (base?.version ?? 0))
        return;
      if (dirty() || saving() || editor() !== ed || ed.isDestroyed) return;
      console.info("[doc-editor] applying remote version", {
        version: fresh.contentVersion,
        reason,
      });
      adoptRemote(ed, d.id, fresh.contentVersion, fresh.content);
    } catch (e) {
      console.debug("[doc-editor] remote check failed", e);
    }
  };

  // Live: a write elsewhere (ChatGPT, another tab, the CLI) pushes an event.
  useRemoteNoteChanges(
    () => props.docId,
    (change) => {
      if (!shouldCheckRemote(change, doc.latest?.updatedAt)) return;
      void checkRemote("live");
    },
  );

  // Fallback for missed events: poll the stored version while idle.
  const REMOTE_POLL_MS = 15000;
  createEffect(() => {
    const ed = editor();
    if (!ed || !props.autosave || isNew()) return;
    const timer = setInterval(async () => {
      const d = doc.latest;
      if (!d || !base || document.visibilityState !== "visible") return;
      if (dirty() || saving()) return;
      try {
        const version = await fetchDocContentVersion(d.id);
        if (showsNote(d.id)) void checkRemote("poll", version);
      } catch (e) {
        console.debug("[doc-editor] remote check failed", e);
      }
    }, REMOTE_POLL_MS);
    onCleanup(() => clearInterval(timer));
  });

  const initialHTML = createMemo(() => {
    if (props.initialHTML) return props.initialHTML;

    const html = normalizeMarkdownToHtml(
      props.initialMarkdown || "# Untitled\n\nStart writing...",
    );

    return html;
  });

  // Note links dispatch a window event; navigate in-app instead of reloading.
  const navigate = useNavigate();
  createEffect(() => {
    if (!editor()) return;
    const onNavigate = (e: Event) => {
      const href = (e as CustomEvent<string>).detail;
      if (href) navigate(href);
    };
    window.addEventListener(NOTE_LINK_NAVIGATE_EVENT, onNavigate);
    onCleanup(() =>
      window.removeEventListener(NOTE_LINK_NAVIGATE_EVENT, onNavigate),
    );
  });

  // `#b-<blockId>` scrolls to and flashes that block once the note loads.
  const location = useLocation();
  let revealedKey = "";
  createEffect(() => {
    const ed = editor();
    const d = doc.latest;
    const hash = location.hash;
    if (!ed || !d || !hash.startsWith("#b-")) return;
    const key = `${d.id}${hash}`;
    if (key === revealedKey) return;
    revealedKey = key;
    setTimeout(() => {
      if (ed.isDestroyed) return;
      if (!revealBlock(ed.view.dom, hash)) {
        toaster.create({
          title: "That block is no longer in this note",
          type: "info",
        });
      }
    }, 60);
  });

  let autosaveTimer: ReturnType<typeof setTimeout> | undefined;
  const clearAutosave = () => {
    if (!autosaveTimer) return;
    clearTimeout(autosaveTimer);
    autosaveTimer = undefined;
  };
  const scheduleAutosave = () => {
    if (!props.autosave || isNew()) return;
    clearAutosave();
    autosaveTimer = setTimeout(() => {
      autosaveTimer = undefined;
      if (!dirty()) return;
      if (saving()) {
        scheduleAutosave();
        return;
      }
      void onSave(true);
    }, AUTOSAVE_DELAY_MS);
  };
  onCleanup(clearAutosave);

  let failedSaves = 0;
  let retryTimer: ReturnType<typeof setTimeout> | undefined;
  const clearRetry = () => {
    clearTimeout(retryTimer);
    retryTimer = undefined;
  };
  const scheduleRetry = () => {
    if (!isMounted || !props.autosave || isNew()) return;
    clearRetry();
    const delay = Math.min(RETRY_BASE_MS * 2 ** failedSaves, RETRY_MAX_MS);
    failedSaves += 1;
    retryTimer = setTimeout(() => void onSave(true), delay);
  };
  onCleanup(clearRetry);

  // The way back from a failure is often an event: the network returns, or
  // the user signs in on another tab and comes back.
  createEffect(() => {
    if (!props.autosave) return;
    const retryNow = () => {
      if (document.visibilityState === "hidden") return;
      if (error() && dirty()) void onSave(true);
    };
    window.addEventListener("online", retryNow);
    window.addEventListener("focus", retryNow);
    document.addEventListener("visibilitychange", retryNow);
    onCleanup(() => {
      window.removeEventListener("online", retryNow);
      window.removeEventListener("focus", retryNow);
      document.removeEventListener("visibilitychange", retryNow);
    });
  });

  // Switching notes reuses this component, and the old note's state must not
  // follow. A dirty note reaches here only after "Leave".
  createEffect(
    on(
      () => props.docId,
      () => {
        clearAutosave();
        clearRetry();
        pendingRemote = null;
        failedSaves = 0;
        setDirty(false);
        setUploads("none");
        setError(undefined);
      },
      { defer: true },
    ),
  );

  // A new note gets an update on mount, when plugins add block ids and a
  // trailing paragraph. So it is dirty only when its filled blocks, path or
  // details differ from how it opened.
  const newDraftKey = (ed: Editor) => {
    let filled = 0;
    ed.state.doc.forEach((node) => {
      if (node.isLeaf || node.content.size > 0) filled += 1;
    });
    const text = ed.state.doc.textContent;
    return JSON.stringify([filled, text, newPath(), newMeta()]);
  };
  let openedDraftKey = "";
  const markNewDraft = () => {
    const ed = editor();
    if (ed) setDirty(newDraftKey(ed) !== openedDraftKey);
  };

  // Track editor updates to mark dirty
  createEffect(() => {
    const ed = editor();
    if (!ed) return;
    openedDraftKey = untrack(() => newDraftKey(ed));
    const handler = () => {
      if (isNew()) markNewDraft();
      else setDirty(true);
      scheduleAutosave();
    };
    ed.on("update", handler);
    onCleanup(() => {
      ed.off("update", handler);
    });
  });

  createEffect(() => {
    const ed = editor();
    if (!ed) return;
    const read = () => {
      if (editor() !== ed || ed.isDestroyed) return;
      const found = [
        ...fileUploadStatuses(ed.state),
        ...imageUploadStatuses(ed.state),
      ];
      setUploads(
        found.includes("uploading")
          ? "uploading"
          : found.length > 0
            ? "failed"
            : "none",
      );
    };
    // TipTap sends `transaction` before `update`. The upload that lands must
    // make the note dirty before it stops counting as an upload, or the leave
    // check sees a moment with nothing at risk and drops the attachment.
    const onTransaction = () => queueMicrotask(read);
    ed.on("transaction", onTransaction);
    onCleanup(() => {
      ed.off("transaction", onTransaction);
      setUploads("none");
    });
  });

  // Flush pending edits when the tab is hidden so switching away never
  // strands unsaved text.
  createEffect(() => {
    if (!props.autosave) return;
    const onVisibility = () => {
      if (document.visibilityState !== "hidden") return;
      if (!dirty() || saving() || isNew()) return;
      clearAutosave();
      void onSave(true);
    };
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() =>
      document.removeEventListener("visibilitychange", onVisibility),
    );
  });

  createEffect(() => {
    const ed = editor();
    if (!ed || !props.focusOnMount) return;
    queueMicrotask(() => {
      if (ed.isDestroyed) return;
      ed.commands.focus("start");
    });
  });

  // Intercept Cmd+S / Ctrl+S to save
  createEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const isMac = navigator.platform.toLowerCase().includes("mac");
      const isSave =
        (isMac && e.metaKey && e.key.toLowerCase() === "s") ||
        (!isMac && e.ctrlKey && e.key.toLowerCase() === "s");
      if (isSave) {
        // With autosave on, Cmd+S anywhere on the page flushes the draft
        // instead of opening the browser's "Save page" dialog.
        if (!props.autosave && !isEditorFocused(e.target)) return;
        e.preventDefault();
        clearAutosave();
        void onSave();
      }
    };
    window.addEventListener("keydown", onKey);
    onCleanup(() => window.removeEventListener("keydown", onKey));
  });

  createEffect(() => {
    const ed = editor();
    if (!ed) return;
    if (props.selectFirstLineOnMount !== true) return;
    if (hasAppliedInitialLineSelection) return;
    queueMicrotask(() => {
      if (hasAppliedInitialLineSelection) return;
      const { doc: pmDoc } = ed.state;
      let selectionRange: { from: number; to: number } | null = null;
      pmDoc.descendants((node, pos) => {
        if (selectionRange) return false;
        if (!node.isTextblock) return true;
        if (!node.textContent.trim()) return true;
        const from = pos + 1;
        const to = from + node.content.size;
        selectionRange = { from, to };
        return false;
      });
      if (!selectionRange) return;
      ed.commands.focus();
      ed.commands.setTextSelection(selectionRange);
      hasAppliedInitialLineSelection = true;
    });
  });

  createEffect(() => {
    const ed = editor();
    if (!ed || !doc.latest || doc.latest?.id !== caretAtEndOfNote) return;
    caretAtEndOfNote = undefined;
    queueMicrotask(() => {
      if (!ed.isDestroyed) ed.commands.focus("end");
    });
  });

  // Warn on tab close/refresh when something would be lost
  createEffect(() => {
    const handler = (e: BeforeUnloadEvent) => {
      if (!atRisk()) return;
      e.preventDefault();
      e.returnValue = "";
      return "";
    };
    window.addEventListener("beforeunload", handler);
    onCleanup(() => window.removeEventListener("beforeunload", handler));
  });

  // Block client-side route navigation when something would be lost
  useBeforeLeave((evt) => {
    if (!atRisk()) return;
    if (evt.defaultPrevented) return;
    evt.preventDefault();
    setPendingRetry(() => () => evt.retry(true));
    setLeaveDialogOpen(true);
  });

  const canSave = () => {
    if (saving()) return false;
    if (!editor()) return false;
    // For an existing doc, block save until the doc resource loads.
    if (props.docId) return !!doc.latest;
    // Creating the note closes this editor, and the upload with it.
    return uploads() !== "uploading";
  };

  const getEditorView = (ed: Editor) =>
    (
      ed as {
        view?: { dom?: HTMLElement; hasFocus?: () => boolean };
        isDestroyed?: boolean;
      }
    ).view;

  const hasMountedEditorView = (ed: Editor) => {
    if ((ed as { isDestroyed?: boolean }).isDestroyed) return false;
    const dom = getEditorView(ed)?.dom;
    return dom instanceof HTMLElement && dom.isConnected;
  };

  const getEditorFocusState = (ed: Editor) => {
    const view = getEditorView(ed);
    if (!view) return false;
    try {
      return view.hasFocus?.() ?? false;
    } catch {
      return false;
    }
  };

  const clampSelection = (pos: number, max: number) =>
    Math.max(0, Math.min(pos, max));

  const restoreSelection = (
    ed: Editor,
    snapshot: { from: number; to: number; wasFocused: boolean } | null,
  ) => {
    if (!snapshot) return;
    if (!hasMountedEditorView(ed)) return;
    const max = ed.state.doc.content.size;
    const from = clampSelection(snapshot.from, max);
    const to = clampSelection(snapshot.to, max);
    ed.commands.setTextSelection({ from, to });
    if (snapshot.wasFocused) {
      try {
        ed.commands.focus();
      } catch {
        // Navigation/unmount can destroy the editor between save completion and
        // queued selection restoration. Treat that as a no-op.
      }
    }
  };

  const isEditorFocused = (target?: EventTarget | null) => {
    const ed = editor();
    if (!ed) return false;
    const view = getEditorView(ed);
    const dom = view?.dom;
    if (target && dom && target instanceof Node && dom.contains(target))
      return true;
    if (getEditorFocusState(ed)) return true;
    if (dom && typeof document !== "undefined") {
      const active = document.activeElement;
      if (active && dom.contains(active)) return true;
    }
    return false;
  };

  /**
   * `background` is for saves nobody asked for. A failed save keeps showing
   * its error through them, so the status does not flicker on each retry.
   */
  async function onSave(background?: boolean) {
    if (saving()) return;
    const ed = editor();
    const d = doc.latest;
    if (!ed) return;
    // Only an upload is pending, so there is no text to store yet.
    if (!isNew() && !dirty() && uploads() !== "none") return;
    if (isNew() && uploads() === "uploading") {
      toaster.create({
        title: "A file is still uploading",
        description: "Create the note when the upload finishes.",
        type: "info",
      });
      return;
    }
    let shouldRestoreSelection = true;
    const selectionSnapshot = {
      from: ed.state.selection.from,
      to: ed.state.selection.to,
      wasFocused: getEditorFocusState(ed),
    };
    const submittedDocId = d?.id;
    const submittedContent = ed.getJSON();
    const submittedKey = JSON.stringify(submittedContent);
    const draftKey = () => JSON.stringify(ed.getJSON());
    setSaving(true);
    clearRetry();
    if (!background) setError(undefined);
    let failed = false;
    try {
      const content = submittedContent;
      if (isNew()) {
        // First save → create the note
        const typed = newTitle();
        const h1 = firstH1Text(ed);
        const fromBody = props.preferH1TitleForNewDoc
          ? titleFromFirstLine(content)
          : undefined;
        const title = newNoteTitle(typed, h1, fromBody);
        // Text typed now would not be in the note this request creates.
        ed.setEditable(false, false);
        const json = await runCreateDoc({
          title,
          content: fromBody?.content ?? content,
          path: newPath() || undefined,
          meta: newMeta(),
        });
        if (!isMounted) return;
        setDirty(false);
        setUploads("none");
        shouldRestoreSelection = false;
        caretAtEndOfNote = json.id;
        if (props.onCreated) props.onCreated(json.id);
      } else {
        // Update existing
        const syncedTitle = props.syncTitleFromH1 ? firstH1Text(ed) : undefined;
        const titleChanged =
          !!syncedTitle && syncedTitle !== (d!.title || "").trim();
        const saveBase = base?.docId === d!.id ? base : null;
        const updated = await runSaveContent({
          id: d!.id,
          content,
          ...(saveBase
            ? { baseVersion: saveBase.version, baseHashes: saveBase.hashes }
            : {}),
          ...(titleChanged ? { title: syncedTitle } : {}),
        });
        if (titleChanged && syncedTitle) {
          mutate((current) =>
            current?.id === updated.id
              ? { ...current, title: syncedTitle }
              : current,
          );
          if (showsNote(updated.id)) props.onTitleSynced?.(syncedTitle);
        }
        // Back on the same note after a switch, a new editor may have loaded
        // text from before this save. Its own base then merges the two.
        if (showsNote(updated.id) && editor() === ed) {
          const draftUnchanged = !ed.isDestroyed && draftKey() === submittedKey;
          if (updated.mergedContent) {
            // Someone else wrote since our base. Show the merged result when
            // the draft has not moved on; otherwise keep the old base so the
            // next save merges again.
            if (draftUnchanged) {
              adoptRemote(
                ed,
                updated.id,
                updated.contentVersion,
                updated.mergedContent,
              );
              setDirty(false);
            }
            if (updated.conflicts.length) {
              toaster.create({
                title: "Merged with changes made elsewhere",
                description:
                  "A paragraph you edited was also changed elsewhere; the other version is in Versions.",
                type: "info",
              });
            }
            props.onSaved?.(updated);
            return;
          }
          setBase(updated.id, updated.contentVersion, content as NoteDoc);
          if (draftUnchanged) setDirty(false);
          mutate((current) =>
            current?.id === updated.id
              ? {
                  ...current,
                  ...(draftUnchanged ? { content: content as NoteDoc } : {}),
                  contentVersion: updated.contentVersion,
                  updatedAt: updated.updatedAt,
                }
              : current,
          );
          props.onSaved?.(updated);
        }
      }
    } catch (e) {
      // A late failure from a note the user left must not land on this one.
      if (!submittedDocId || submittedDocId === props.docId) {
        failed = true;
        setError((e as Error).message || "Failed to save");
      }
    } finally {
      if (shouldRestoreSelection) {
        queueMicrotask(() => {
          const sameDoc = !submittedDocId || showsNote(submittedDocId);
          if (
            !sameDoc ||
            editor() !== ed ||
            ed.isDestroyed ||
            draftKey() !== submittedKey
          ) {
            return;
          }
          if (
            ed.state.selection.from === selectionSnapshot.from &&
            ed.state.selection.to === selectionSnapshot.to &&
            getEditorFocusState(ed) === selectionSnapshot.wasFocused
          ) {
            restoreSelection(ed, selectionSnapshot);
          }
        });
      }
      setSaving(false);
      if (failed) {
        if (isNew() && !ed.isDestroyed) {
          ed.setEditable(true, false);
          ed.commands.focus();
        }
        scheduleRetry();
      } else {
        failedSaves = 0;
        setError(undefined);
        // Edits made while the request was in flight still need a save.
        if (dirty()) scheduleAutosave();
      }
      // A live event that arrived mid-save may be newer than what we wrote.
      if (recheckAfterSave) {
        recheckAfterSave = false;
        void checkRemote("after-save");
      }
    }
  }

  const leavePrompt = () => {
    if (error()) {
      return {
        title: "This note didn't save",
        description: props.autosave
          ? "Your latest changes aren't saved. If you stay, this note keeps retrying. If you leave now, they will be lost."
          : "You have unsaved changes. If you leave now, they will be lost.",
      };
    }
    const alsoText = dirty() ? " Your unsaved changes will be lost too." : "";
    if (uploads() === "uploading") {
      return {
        title: "A file is still uploading",
        description: `If you leave now, it won't be added to this note.${alsoText}`,
      };
    }
    if (uploads() === "failed") {
      return {
        title: "An upload failed",
        description: `The file is not in this note. If you leave now, you will have to add it again.${alsoText}`,
      };
    }
    return {
      title: "Leave without saving?",
      description:
        "You have unsaved changes. If you leave now, they will be lost.",
    };
  };

  if (props.apiRef) {
    props.apiRef({
      save: onSave,
      editor,
      appendBlocks: (blocks) => {
        const ed = editor();
        if (!ed) return;
        ed.chain().insertContentAt(ed.state.doc.content.size, blocks).run();
      },
      insertFiles: (files, at) => {
        const ed = editor();
        if (!ed) return;
        const hit = at && ed.view.posAtCoords({ left: at.x, top: at.y });
        // A position keeps FilePaste from replacing a selection.
        ed.storage.filePaste.insertFiles(
          files,
          hit?.pos ?? ed.state.selection.from,
        );
      },
      canSave,
      saving,
      dirty: atRisk,
      error,
      leavePrompt,
      focus: () => void editor()?.commands.focus(),
    });
  }

  const shouldShowTopBar = () => props.showTopBar !== false;
  const shouldShowAiPromptsBar = () => props.showAiPromptsBar !== false;
  const shouldShowTitleInTopBar = () => props.showTitleInTopBar !== false;
  const shouldShowSaveButtonInTopBar = () =>
    props.showSaveButtonInTopBar !== false;
  const shouldShowNewDocTitleField = () => props.showNewDocTitleField !== false;
  const shouldPlaceNewDocPropertiesAfterEditor = () =>
    props.placeNewDocPropertiesAfterEditor === true;
  const shouldShowNewDocPropertiesBeforeEditor = () =>
    isNew() && !shouldPlaceNewDocPropertiesAfterEditor();
  const shouldShowNewDocPropertiesAfterEditor = () =>
    isNew() && shouldPlaceNewDocPropertiesAfterEditor();

  const handleNewPath = (nextPath: string) => {
    setNewPath(nextPath);
    markNewDraft();
  };

  const handleNewMeta = (nextMeta: MetaRecord) => {
    setNewMeta(nextMeta);
    markNewDraft();
  };

  const handleLeaveConfirm = () => {
    const retry = pendingRetry();
    setPendingRetry(null);
    if (retry) retry();
  };

  const handleLeaveOpenChange = (open: boolean) => {
    setLeaveDialogOpen(open);
    if (!open) setPendingRetry(null);
  };

  // A save or an upload can land while the dialog is open. Nothing is at risk any more,
  // so finish the navigation the user asked for.
  createEffect(() => {
    if (!leaveDialogOpen() || atRisk()) return;
    const retry = pendingRetry();
    handleLeaveOpenChange(false);
    retry?.();
  });

  return (
    <Box class={props.class} w="full">
      <Show when={shouldShowTopBar()}>
        <HStack gap="2" alignItems="center" mb="2" flexWrap="wrap">
          <Show when={shouldShowTitleInTopBar()}>
            <Text fontSize="sm" fontWeight="medium" truncate>
              <Show when={doc.latest} fallback={<span>{displayTitle()}</span>}>
                {(d) => <span>{d().title}</span>}
              </Show>
            </Text>
          </Show>
          <HStack gap="2" alignItems="center" ml="auto" flexWrap="wrap">
            <Show when={shouldShowSaveButtonInTopBar()}>
              <Button
                size="xs"
                variant="outline"
                colorPalette="gray"
                disabled={!canSave()}
                onClick={() => void onSave()}
              >
                {saving() ? "Saving…" : dirty() ? "Save*" : "Save"}
              </Button>
            </Show>
          </HStack>
        </HStack>
      </Show>
      <Show when={!props.hideInlineError && error()}>
        {(e) => (
          <Box
            mb="2"
            px="2"
            py="1"
            borderWidth="1px"
            borderColor="red.7"
            bg="red.2"
            borderRadius="l2"
          >
            <Text fontSize="xs" color="red.11">
              {e()}
            </Text>
          </Box>
        )}
      </Show>
      <Show when={isNew() && shouldShowNewDocTitleField()}>
        <Stack gap="2" mb="3">
          <Box>
            <Box as="p" fontSize="xs" color="fg.muted">
              Title
            </Box>
            <Input
              id="new-note-title"
              mt="1"
              size="sm"
              value={newTitle()}
              placeholder="Untitled note"
              onInput={(event) => setNewTitle(event.currentTarget.value)}
            />
          </Box>
        </Stack>
      </Show>
      <Show when={shouldShowNewDocPropertiesBeforeEditor()}>
        <Stack gap="2" mb="3">
          <DocPropertiesCompactEditors
            initialPath={newPath()}
            initialMeta={newMeta()}
            onPathChange={handleNewPath}
            onMetaChange={handleNewMeta}
            pathPopoverPortalled={props.pathPopoverPortalled}
          />
        </Stack>
      </Show>
      {/* One editor for each note, so undo history and late pastes cannot
          carry one note's content into the next. */}
      <Show when={doc.latest?.id ?? "new"} keyed>
        {(_id) => {
          // Until the next editor mounts there is none, so nothing pairs the
          // new note with the old editor.
          onCleanup(() => setEditor(undefined));
          return (
            <TiptapEditor
              initialHTML={initialHTML()}
              initialContent={initialContent()}
              onEditor={(ed) => setEditor(ed)}
              noteId={props.docId || doc.latest?.id}
              showAiPromptsMenu={shouldShowAiPromptsBar()}
              minEditorHeight={props.minEditorHeight}
              borderless={props.borderless}
              phoneToolbar={props.phoneToolbar}
            />
          );
        }}
      </Show>
      <Show when={shouldShowNewDocPropertiesAfterEditor()}>
        <Stack gap="2" mt="3">
          <DocPropertiesCompactEditors
            initialPath={newPath()}
            initialMeta={newMeta()}
            onPathChange={handleNewPath}
            onMetaChange={handleNewMeta}
            pathPopoverPortalled={props.pathPopoverPortalled}
          />
        </Stack>
      </Show>
      {/* Mounted on demand: the phone drawer hides every portal that exists
          when it opens from the accessibility tree. */}
      <Show when={leaveDialogOpen()}>
        <ConfirmDialog
          open
          onOpenChange={handleLeaveOpenChange}
          title={leavePrompt().title}
          description={leavePrompt().description}
          confirmLabel="Leave"
          cancelLabel="Stay"
          onConfirm={handleLeaveConfirm}
        />
      </Show>
    </Box>
  );
};

export default DocumentEditor;
