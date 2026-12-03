import { useResults, usePlayback } from "@/store/results";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@/styles/index.css";
import App from "./App";
import { useProject } from "@/store/project";
import { restoreLocal, startSession } from "@/app/session";
import { installHotkeys } from "@/app/hotkeys";
import { pickState, viewportApi } from "@/viewport/interaction";
import { useUI } from "@/store/ui";

const saved = restoreLocal();
if (saved) useProject.getState().load(saved);
startSession();
// test hook (dev builds only): lets e2e tests locate gizmo handles and project points
if (import.meta.env.DEV) (window as any).__vt = { viewportApi, pickState, useUI, useProject, useResults, usePlayback };
installHotkeys();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
