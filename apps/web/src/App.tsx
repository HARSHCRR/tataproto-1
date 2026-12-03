// Workbench layout. Panels are independent modules; restyle via src/styles/tokens.css and the panel files.
import * as RTooltip from "@radix-ui/react-tooltip";
import { PanelBottom, PanelLeft, PanelRight } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { useUI } from "@/store/ui";
import { useResults } from "@/store/results";
import { useBackend } from "@/store/backend";
import { IconButton, cx } from "@/ui/primitives";
import { Viewport } from "@/viewport/Viewport";
import { useViewDesign } from "@/viewport/viewDesign";
import { setSnapshotView } from "@/app/hotkeys";
import { Header } from "@/panels/Header";
import { LeftPanel } from "@/panels/LeftPanel";
import { Inspector } from "@/panels/Inspector";
import { ConnectionsPanel } from "@/panels/ConnectionsPanel";
import { EnvironmentPanel } from "@/panels/EnvironmentPanel";
import { ExperimentsPanel } from "@/panels/ExperimentsPanel";
import { ResultsPanel } from "@/panels/ResultsPanel";
import { ComparePanel, CompareView } from "@/panels/Compare";
import { BottomPanel } from "@/panels/BottomPanel";
import { AssemblyWizard } from "@/panels/AssemblyWizard";
import { PolygonEditor } from "@/panels/PolygonEditor";
import { CommandPalette, ProjectsDialog, ShortcutsDialog, Toasts } from "@/panels/Dialogs";

function useNarrow(px = 1200) {
  const [n, setN] = useState(() => window.innerWidth < px);
  useEffect(() => { const f = () => setN(window.innerWidth < px); window.addEventListener("resize", f); return () => window.removeEventListener("resize", f); }, [px]);
  return n;
}

function RightPanel() {
  const mode = useUI((s) => s.mode);
  const title: Record<string, string> = { design: "Inspector", connections: "Connections", environment: "Environment", experiments: "Experiment", results: "Results", compare: "Compare" };
  return (
    <div className="flex h-full flex-col bg-bg-1" data-testid="right-panel">
      <div className="flex h-8 shrink-0 items-center border-b border-line px-3 text-[11px] font-semibold uppercase tracking-wide text-fg-muted">{title[mode]}</div>
      <div className="min-h-0 flex-1">
        {mode === "design" && <Inspector />}
        {mode === "connections" && <ConnectionsPanel />}
        {mode === "environment" && <EnvironmentPanel />}
        {mode === "experiments" && <ExperimentsPanel />}
        {mode === "results" && <ResultsPanel />}
        {mode === "compare" && <ComparePanel />}
      </div>
    </div>
  );
}

function Drawer({ side, open, children }: { side: "left" | "right"; open: boolean; children: ReactNode }) {
  return (
    <div className={cx("absolute bottom-0 top-0 z-30 w-[320px] border-line shadow-2xl transition-transform", side === "left" ? "left-0 border-r" : "right-0 border-l",
      open ? "translate-x-0" : side === "left" ? "-translate-x-full" : "translate-x-full")} aria-hidden={!open}>
      {children}
    </div>
  );
}

function StatusBar() {
  const mode = useUI((s) => s.mode);
  const sel = useUI((s) => s.selection.length);
  const view = useViewDesign();
  const online = useBackend((s) => s.online);
  const active = useResults((s) => s.active);
  const panels = useUI((s) => s.panels);
  const set = useUI((s) => s.set);
  return (
    <footer className="flex h-6 shrink-0 items-center gap-3 border-t border-line bg-bg-1 px-2 text-[11px] text-fg-dim" data-testid="status-bar">
      <IconButton label="Toggle left panel" className="!h-5 !w-5" active={panels.left} onClick={() => set({ panels: { ...panels, left: !panels.left } })}><PanelLeft size={12} /></IconButton>
      <IconButton label="Toggle bottom panel" className="!h-5 !w-5" active={panels.bottom} onClick={() => set({ panels: { ...panels, bottom: !panels.bottom } })}><PanelBottom size={12} /></IconButton>
      <IconButton label="Toggle right panel" className="!h-5 !w-5" active={panels.right} onClick={() => set({ panels: { ...panels, right: !panels.right } })}><PanelRight size={12} /></IconButton>
      <span>{view.design.name} · rev {view.design.revision}{view.readOnly ? " (snapshot)" : ""}</span>
      <span>{view.design.components.filter((c) => c.type === "cell").length} cells</span>
      <span>{sel ? `${sel} selected` : "nothing selected"}</span>
      {active && (mode === "results" || mode === "compare") && <span>result: {active.run.label}</span>}
      <span className="ml-auto">{online ? "backend connected" : online === null ? "connecting…" : "backend offline"}</span>
      <span>SI internally · +Z up · + current = discharge</span>
    </footer>
  );
}

export default function App() {
  const mode = useUI((s) => s.mode);
  const panels = useUI((s) => s.panels);
  const narrow = useNarrow();
  const view = useViewDesign();
  useEffect(() => { setSnapshotView(view.readOnly); }, [view.readOnly]);
  useEffect(() => { if (narrow) useUI.getState().set({ panels: { left: false, right: false, bottom: panels.bottom } }); }, [narrow]);
  const center = mode === "compare" ? <CompareView /> : <Viewport />;
  const sep = <Separator className="w-px" />;
  return (
    <RTooltip.Provider delayDuration={350}>
      <div className="flex h-full flex-col" data-testid="app">
        <Header />
        <div className="relative min-h-0 flex-1">
          {narrow ? (
            <>
              <Group orientation="vertical" className="h-full">
                <Panel id="center" minSize="30">{center}</Panel>
                {panels.bottom && <><Separator className="h-px" /><Panel id="bottom" defaultSize="32" minSize="15"><BottomPanel /></Panel></>}
              </Group>
              <Drawer side="left" open={panels.left}><LeftPanel /></Drawer>
              <Drawer side="right" open={panels.right}><RightPanel /></Drawer>
            </>
          ) : (
            <Group orientation="horizontal" className="h-full">
              {panels.left && <><Panel id="left" defaultSize={264} minSize={200} maxSize={420}><LeftPanel /></Panel>{sep}</>}
              <Panel id="main" minSize="40">
                <Group orientation="vertical" className="h-full">
                  <Panel id="center" minSize="35">{center}</Panel>
                  {panels.bottom && <><Separator className="h-px" /><Panel id="bottom" defaultSize={250} minSize={120}><BottomPanel /></Panel></>}
                </Group>
              </Panel>
              {panels.right && <>{sep}<Panel id="right" defaultSize={340} minSize={280} maxSize={520}><RightPanel /></Panel></>}
            </Group>
          )}
        </div>
        <StatusBar />
        <AssemblyWizard />
        <PolygonEditor />
        <ProjectsDialog />
        <ShortcutsDialog />
        <CommandPalette />
        <Toasts />
      </div>
    </RTooltip.Provider>
  );
}
