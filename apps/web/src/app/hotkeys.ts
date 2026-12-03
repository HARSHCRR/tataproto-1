// Global keyboard shortcuts. Never captured while typing in an input, select, textarea or contenteditable,
// and suspended while a modal G/R operation owns the keyboard.
import { activeDesign, useProject } from "@/store/project";
import { deleteComponents, duplicateComponents, expandSelection, groupComponents } from "@/store/commands";
import { useResults, usePlayback } from "@/store/results";
import { useUI } from "@/store/ui";
import { modalStore } from "@/viewport/interaction";
import { lastPointer, startModal } from "@/viewport/Scene";
import { saveNow } from "./session";

export const SHORTCUTS: [string, string][] = [
  ["G", "Grab/move selection (then X/Y/Z to lock, type a value in mm, Enter/click to confirm, Esc/RMB to cancel)"],
  ["R", "Rotate selection about Z (X/Y/Z to change axis; type degrees)"],
  ["Shift+D", "Duplicate selection (then move)"],
  ["Delete / X", "Delete selection"],
  ["Ctrl/Cmd+G", "Group selection into a module"],
  ["H / Alt+H", "Hide selection / unhide all"],
  ["/ (slash)", "Isolate selection (toggle)"],
  ["F", "Frame selection"],
  ["Home", "Frame all"],
  ["1 / 3 / 7 / 0", "Front / right / top / isometric view (Ctrl+1/3 for back/left)"],
  ["5", "Toggle perspective / orthographic"],
  ["A / Alt+A", "Select all / deselect"],
  ["M", "Measure tool"],
  ["Esc", "Cancel operation, clear measure, then deselect"],
  ["Ctrl/Cmd+Z", "Undo"],
  ["Ctrl/Cmd+Shift+Z, Ctrl+Y", "Redo"],
  ["Ctrl/Cmd+S", "Save now"],
  ["Ctrl/Cmd+K", "Command palette"],
  ["Space", "Play / pause result playback"],
  ["?", "Show shortcuts"],
  ["MMB drag · Shift+MMB · wheel", "Orbit · pan · zoom (Alt+LMB orbit, RMB pan)"],
];

export function isTyping(t: EventTarget | null) {
  const el = t as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable || !!el.closest?.("[cmdk-root]");
}

/** Which design the shortcuts act on; read-only snapshots cannot be edited. */
function editableDesign() {
  const ui = useUI.getState();
  const { active } = useResults.getState();
  const inResult = (ui.mode === "results" || ui.mode === "compare") && active;
  return { design: activeDesign(useProject.getState().project), readOnly: !!inResult && isSnapshotView() };
}
let snapshotView = false;
export const setSnapshotView = (v: boolean) => (snapshotView = v);
const isSnapshotView = () => snapshotView;

export function installHotkeys() {
  const onKey = (e: KeyboardEvent) => {
    if (modalStore.getState().kind) return; // modal operation handles its own keys
    if (isTyping(e.target)) return;
    if (document.querySelector("[role=dialog]") && e.key !== "Escape") return;
    const ui = useUI.getState();
    const P = useProject.getState();
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    const { design, readOnly } = editableDesign();
    const canEdit = !readOnly && (ui.mode === "design" || ui.mode === "connections");
    const sel = ui.selection;

    if (mod && k === "z" && !e.shiftKey) { e.preventDefault(); P.undo(); return; }
    if (mod && ((k === "z" && e.shiftKey) || k === "y")) { e.preventDefault(); P.redo(); return; }
    if (mod && k === "s") { e.preventDefault(); void saveNow().then((ok) => ui.notify(ok ? "Project saved." : "Saved locally (backend unavailable).", ok ? "info" : "warn")); return; }
    if (mod && k === "k") { e.preventDefault(); ui.set({ dialog: ui.dialog === "palette" ? null : "palette" }); return; }
    if (mod && k === "g") { e.preventDefault(); if (canEdit && sel.length > 1) groupComponents(sel); return; }
    if (mod && (k === "1" || k === "3")) { e.preventDefault(); ui.requestView(k === "1" ? "back" : "left"); return; }
    if (mod || e.altKey && !["h", "a"].includes(k)) return;

    switch (true) {
      case k === "g" && !e.shiftKey:
        if (canEdit && sel.length && lastPointer.inside) { e.preventDefault(); if (ui.mode !== "design") ui.set({ mode: "design" }); startModal("grab", design, sel); ui.set({ gizmo: "translate" }); }
        else if (canEdit && sel.length) { ui.set({ gizmo: "translate" }); ui.notify("Move the pointer over the viewport and press G again for a modal grab, or drag the gizmo.", "info"); }
        return;
      case k === "r" && !e.shiftKey:
        if (canEdit && sel.length && lastPointer.inside) { e.preventDefault(); if (ui.mode !== "design") ui.set({ mode: "design" }); startModal("rotate", design, sel); ui.set({ gizmo: "rotate" }); }
        else if (canEdit && sel.length) ui.set({ gizmo: "rotate" });
        return;
      case k === "d" && e.shiftKey:
        if (canEdit && sel.length) {
          e.preventDefault();
          const ids = duplicateComponents(sel, [0, 0, 0]);
          if (ids.length && lastPointer.inside) startModal("grab", activeDesign(useProject.getState().project), ids);
        }
        return;
      case k === "delete" || k === "backspace" || (k === "x" && !e.shiftKey):
        if (canEdit && sel.length) { e.preventDefault(); deleteComponents(sel); }
        return;
      case k === "h" && e.altKey:
        e.preventDefault(); ui.set({ hidden: [] }); return;
      case k === "h":
        if (sel.length) ui.set({ hidden: [...new Set([...ui.hidden, ...expandSelection(design, sel)])], selection: [] }); return;
      case k === "/":
        e.preventDefault();
        ui.set({ isolated: ui.isolated ? null : sel.length ? expandSelection(design, sel) : null });
        return;
      case k === "f": ui.requestView(sel.length ? "frame" : "frameAll"); return;
      case k === "home": ui.requestView("frameAll"); return;
      case k === "1": ui.requestView("front"); return;
      case k === "3": ui.requestView("right"); return;
      case k === "7": ui.requestView("top"); return;
      case k === "0": ui.requestView("iso"); return;
      case k === "5": ui.set({ projection: ui.projection === "persp" ? "ortho" : "persp" }); return;
      case k === "a" && e.altKey: e.preventDefault(); ui.set({ selection: [] }); return;
      case k === "a": e.preventDefault(); ui.select(design.components.filter((c) => !ui.hidden.includes(c.id)).map((c) => c.id)); return;
      case k === "m": ui.set({ tool: ui.tool === "measure" ? "select" : "measure", measure: [] }); return;
      case k === " ":
        if (useResults.getState().active) { e.preventDefault(); const pb = usePlayback.getState(); pb.set({ playing: !pb.playing }); }
        return;
      case e.key === "?": ui.set({ dialog: "shortcuts" }); return;
      case k === "escape":
        if (ui.measure.length) ui.set({ measure: [] });
        else if (ui.tool !== "select") ui.set({ tool: "select" });
        else if (ui.isolated) ui.set({ isolated: null });
        else ui.set({ selection: [] });
        return;
    }
  };
  window.addEventListener("keydown", onKey);
  return () => window.removeEventListener("keydown", onKey);
}

