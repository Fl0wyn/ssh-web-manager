"use client";

import { useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Terminal, type ConnectionStatus } from "@/components/ssh/Terminal";
import { Explorer, type ExplorerStatus } from "@/components/ssh/Explorer";
import type { SftpPasswordCredentials } from "@/types/sftp";

type SessionKind = "terminal" | "explorer";
type SessionStatus = ConnectionStatus | ExplorerStatus;

interface Session {
  id: string;
  kind: SessionKind;
  hostAlias: string;
  credentials?: SftpPasswordCredentials;
  token: number;
}

interface Pane {
  id: string;
  tabIds: string[];
  activeId: string | null;
}

type SplitDir = "horizontal" | "vertical";

type DropTarget =
  | { kind: "reorder"; paneId: string; index: number }
  | { kind: "split"; paneId: string; edge: "left" | "right" | "top" | "bottom" };

interface SessionTabsProps {
  openSignal: {
    hostAlias: string;
    kind: SessionKind;
    credentials?: SftpPasswordCredentials;
    token: number;
  } | null;
  hostAliases: string[];
  onSessionStatusChange?: (
    hostAlias: string,
    token: number,
    status: SessionStatus,
    errorMessage?: string
  ) => void;
}

let paneIdCounter = 0;
function makePane(): Pane {
  paneIdCounter += 1;
  return { id: `pane-${paneIdCounter}`, tabIds: [], activeId: null };
}

export function SessionTabs({ openSignal, onSessionStatusChange }: SessionTabsProps) {
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [panes, setPanes] = useState<Pane[]>(() => [makePane()]);
  const [splitDir, setSplitDir] = useState<SplitDir>("horizontal");
  const [splitRatio, setSplitRatio] = useState(0.5);
  const [statuses, setStatuses] = useState<Record<string, SessionStatus>>({});
  const [lastHandledToken, setLastHandledToken] = useState<number | null>(null);
  const [focusedPaneId, setFocusedPaneId] = useState(panes[0].id);

  const [dragTabId, setDragTabId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const dragStateRef = useRef<{ tabId: string; fromPaneId: string } | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  const panesRef = useRef<Pane[]>(panes);
  panesRef.current = panes;

  // Rects des tab bars / zones de corps, mesurés en direct depuis le
  // listener window pointermove — seule façon fiable de hit-tester un drop
  // alors que les corps de session (xterm) sont empilés au-dessus des zones
  // de dépôt et n'en laissent pas remonter les événements.
  const tabBarElsRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const bodyElsRef = useRef<Map<string, HTMLDivElement>>(new Map());

  function updateDropTarget(target: DropTarget | null) {
    const prev = dropTargetRef.current;
    const same =
      prev === target ||
      (prev &&
        target &&
        prev.kind === target.kind &&
        prev.paneId === target.paneId &&
        ((prev.kind === "reorder" && target.kind === "reorder" && prev.index === target.index) ||
          (prev.kind === "split" && target.kind === "split" && prev.edge === target.edge)));
    if (same) return;
    dropTargetRef.current = target;
    setDropTarget(target);
  }

  const [resizing, setResizing] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  if (openSignal && openSignal.token !== lastHandledToken) {
    setLastHandledToken(openSignal.token);

    const id = `${openSignal.kind}-${openSignal.hostAlias}-${openSignal.token}`;
    setSessions((prev) => ({
      ...prev,
      [id]: {
        id,
        kind: openSignal.kind,
        hostAlias: openSignal.hostAlias,
        credentials: openSignal.credentials,
        token: openSignal.token,
      },
    }));
    setPanes((prev) =>
      prev.map((pane) =>
        pane.id === focusedPaneId
          ? { ...pane, tabIds: [...pane.tabIds, id], activeId: id }
          : pane
      )
    );
  }

  function setStatus(session: Session, status: SessionStatus, errorMessage?: string) {
    setStatuses((prev) => ({ ...prev, [session.id]: status }));
    onSessionStatusChange?.(session.hostAlias, session.token, status, errorMessage);
  }

  function closeTab(paneId: string, id: string) {
    setPanes((prev) => {
      const next = prev.map((pane) => {
        if (pane.id !== paneId) return pane;
        const tabIds = pane.tabIds.filter((t) => t !== id);
        const activeId =
          pane.activeId !== id ? pane.activeId : tabIds[tabIds.length - 1] ?? null;
        return { ...pane, tabIds, activeId };
      });
      // Un pane vide (peu importe lequel) referme le split. On garde
      // toujours au moins un pane (même vide) pour que le rendu ait un
      // panes[0] valide.
      if (next.length <= 1) return next;
      const nonEmpty = next.filter((p) => p.tabIds.length > 0);
      const result = nonEmpty.length > 0 ? nonEmpty : [makePane()];
      if (!result.some((p) => p.id === focusedPaneId)) {
        setFocusedPaneId(result[0].id);
      }
      return result;
    });
    setStatuses((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    setSessions((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }

  function moveTab(tabId: string, fromPaneId: string, target: DropTarget) {
    setPanes((prev) => {
      let working = prev.map((p) => ({ ...p, tabIds: [...p.tabIds] }));

      const source = working.find((p) => p.id === fromPaneId);
      if (!source) return prev;
      const fromIndex = source.tabIds.indexOf(tabId);
      if (fromIndex === -1) return prev;

      if (target.kind !== "split") {
        // Réordonnancement (même pane ou pane différent, position précise).
        const dest = working.find((p) => p.id === target.paneId);
        if (!dest) return prev;

        source.tabIds.splice(fromIndex, 1);
        if (source.activeId === tabId) {
          source.activeId = source.tabIds[source.tabIds.length - 1] ?? null;
        }

        let insertIndex = target.index;
        if (dest.id === fromPaneId && fromIndex < insertIndex) {
          insertIndex -= 1;
        }
        dest.tabIds.splice(insertIndex, 0, tabId);
        dest.activeId = tabId;
        setFocusedPaneId(dest.id);

        return working.filter((p) => p.tabIds.length > 0);
      }

      if (working.length === 1) {
        if (source.tabIds.length === 1) {
          // Seul onglet du seul pane : un split n'aurait aucun sens (ça
          // laisserait un pane vide). No-op.
          return prev;
        }
        // Crée le 2e pane : la direction découle du bord ciblé.
        setSplitDir(target.edge === "left" || target.edge === "right" ? "horizontal" : "vertical");
        const newPane = makePane();
        const putInNewPane = target.edge === "right" || target.edge === "bottom";
        source.tabIds.splice(fromIndex, 1);
        if (source.activeId === tabId) {
          source.activeId = source.tabIds[source.tabIds.length - 1] ?? null;
        }
        newPane.tabIds = [tabId];
        newPane.activeId = tabId;
        working = putInNewPane ? [source, newPane] : [newPane, source];
        setFocusedPaneId(newPane.id);
        return working;
      }

      // Deux panes déjà présents : un drop sur un bord déplace juste vers ce
      // pane (pas de 3e pane, scope limité à 2).
      const destPane = working.find((p) => p.id === target.paneId);
      if (!destPane) return prev;
      source.tabIds.splice(fromIndex, 1);
      if (source.activeId === tabId) {
        source.activeId = source.tabIds[source.tabIds.length - 1] ?? null;
      }
      destPane.tabIds.push(tabId);
      destPane.activeId = tabId;
      if (destPane.id !== fromPaneId) {
        setFocusedPaneId(destPane.id);
      }
      return working.filter((p) => p.tabIds.length > 0);
    });
  }

  // Hit-test calculé depuis le listener window, jamais depuis des handlers
  // d'éléments : les corps de session (xterm) sont empilés au-dessus des
  // zones de dépôt et n'en laissent pas remonter les pointermove.
  function hitTestDrop(clientX: number, clientY: number): DropTarget | null {
    for (const [paneId, el] of tabBarElsRef.current) {
      const rect = el.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        const pane = panesRef.current.find((p) => p.id === paneId);
        const tabEls = Array.from(el.querySelectorAll<HTMLElement>("[data-tab-id]"));
        let index = pane?.tabIds.length ?? 0;
        for (let i = 0; i < tabEls.length; i++) {
          const tabRect = tabEls[i].getBoundingClientRect();
          if (clientX < tabRect.left + tabRect.width / 2) {
            index = i;
            break;
          }
        }
        return { kind: "reorder", paneId, index };
      }
    }

    for (const [paneId, el] of bodyElsRef.current) {
      const rect = el.getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        const x = clientX - rect.left;
        const y = clientY - rect.top;
        const edgeZone = 0.25;
        const fromLeft = x / rect.width;
        const fromTop = y / rect.height;

        if (fromLeft < edgeZone) return { kind: "split", paneId, edge: "left" };
        if (fromLeft > 1 - edgeZone) return { kind: "split", paneId, edge: "right" };
        if (fromTop < edgeZone) return { kind: "split", paneId, edge: "top" };
        if (fromTop > 1 - edgeZone) return { kind: "split", paneId, edge: "bottom" };

        const pane = panesRef.current.find((p) => p.id === paneId);
        return { kind: "reorder", paneId, index: pane?.tabIds.length ?? 0 };
      }
    }

    return null;
  }

  function handleTabPointerDown(e: React.PointerEvent, paneId: string, tabId: string) {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    function onMove(ev: PointerEvent) {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        dragging = true;
        dragStateRef.current = { tabId, fromPaneId: paneId };
        setDragTabId(tabId);
      }
      updateDropTarget(hitTestDrop(ev.clientX, ev.clientY));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const drag = dragStateRef.current;
      const target = dropTargetRef.current;
      dragStateRef.current = null;
      dropTargetRef.current = null;
      setDropTarget(null);
      setDragTabId(null);
      if (dragging && drag && target) {
        moveTab(drag.tabId, drag.fromPaneId, target);
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function handleDividerPointerDown(e: React.PointerEvent) {
    e.preventDefault();
    setResizing(true);
    const container = containerRef.current;

    function onMove(ev: PointerEvent) {
      if (!container) return;
      const rect = container.getBoundingClientRect();
      const ratio =
        splitDir === "horizontal"
          ? (ev.clientX - rect.left) / rect.width
          : (ev.clientY - rect.top) / rect.height;
      setSplitRatio(Math.min(0.85, Math.max(0.15, ratio)));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setResizing(false);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  const hasSplit = panes.length > 1;
  const allSessions = Object.values(sessions);

  function paneAreaName(paneId: string): string {
    const index = panes.findIndex((p) => p.id === paneId);
    return index === 1 ? "body2" : "body1";
  }

  function paneOfSession(sessionId: string): Pane | undefined {
    return panes.find((p) => p.tabIds.includes(sessionId));
  }

  function renderTabBar(pane: Pane) {
    return (
      <div
        ref={(el) => {
          if (el) tabBarElsRef.current.set(pane.id, el);
          else tabBarElsRef.current.delete(pane.id);
        }}
        className="flex min-h-0 shrink-0 items-center gap-1 overflow-x-auto border-b bg-muted/40 px-2 py-1.5"
      >
        {pane.tabIds.map((tabId, index) => {
          const session = sessions[tabId];
          if (!session) return null;
          const isActive = pane.activeId === tabId;
          const isDropHere =
            dropTarget?.kind === "reorder" &&
            dropTarget.paneId === pane.id &&
            dropTarget.index === index;
          return (
            <div key={tabId} className="flex items-center">
              {isDropHere && <div className="h-6 w-0.5 shrink-0 rounded-full bg-primary" />}
              <div
                data-tab-id={tabId}
                className={cn(
                  "relative flex shrink-0 items-center gap-1.5 rounded-md px-3 py-1.5 text-sm cursor-pointer transition-colors select-none",
                  dragTabId === tabId && "opacity-40",
                  isActive
                    ? "bg-background font-medium shadow-sm after:absolute after:inset-x-2 after:-bottom-px after:h-0.5 after:rounded-full after:bg-primary"
                    : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                )}
                onPointerDown={(e) => handleTabPointerDown(e, pane.id, tabId)}
                onClick={() => {
                  setPanes((prev) =>
                    prev.map((p) => (p.id === pane.id ? { ...p, activeId: tabId } : p))
                  );
                  setFocusedPaneId(pane.id);
                }}
                onDoubleClick={() => closeTab(pane.id, tabId)}
              >
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    statuses[tabId] === "connected" && "bg-green-500",
                    statuses[tabId] === "error" && "bg-red-500",
                    (statuses[tabId] === "connecting" ||
                      statuses[tabId] === "disconnected" ||
                      !statuses[tabId]) &&
                      "bg-muted-foreground/30"
                  )}
                />
                <span className="shrink-0 text-xs">
                  {session.kind === "explorer" ? "📁" : "🖥️"}
                </span>
                <span className="max-w-40 truncate">{session.hostAlias}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    closeTab(pane.id, tabId);
                  }}
                  className="cursor-pointer rounded p-0.5 hover:bg-accent"
                >
                  <span className="text-xs leading-none">✕</span>
                </button>
              </div>
            </div>
          );
        })}
        {dropTarget?.kind === "reorder" &&
          dropTarget.paneId === pane.id &&
          dropTarget.index === pane.tabIds.length && (
            <div className="h-6 w-0.5 shrink-0 rounded-full bg-primary" />
          )}
      </div>
    );
  }

  // Tab bar + zone de dépôt pour un pane — ne contient PAS les corps de
  // session (Terminal/Explorer), qui sont rendus une seule fois, à part,
  // dans leur PROPRE zone de grille ("bodyN"), pour ne jamais être démontés
  // quand un split se crée/se referme ou qu'un onglet change de pane (cf.
  // CLAUDE.md "remount trap"). La tab bar a sa propre zone ("tabbarN") afin
  // de ne jamais être recouverte par le corps de session empilé au-dessus.
  function renderPaneTabBar(pane: Pane, areaName: string) {
    return (
      <div style={{ gridArea: areaName }} className="min-h-0 min-w-0 overflow-hidden">
        {renderTabBar(pane)}
      </div>
    );
  }

  function renderPaneDropZone(pane: Pane, areaName: string) {
    const activeSession = pane.activeId ? sessions[pane.activeId] : null;
    const edgeHighlight =
      dropTarget?.kind === "split" && dropTarget.paneId === pane.id ? dropTarget.edge : null;

    return (
      <div
        ref={(el) => {
          if (el) bodyElsRef.current.set(pane.id, el);
          else bodyElsRef.current.delete(pane.id);
        }}
        style={{ gridArea: areaName }}
        className={cn("relative min-h-0 min-w-0 overflow-hidden", {
          "bg-[#0a0a0a]": activeSession?.kind === "terminal",
        })}
      >
        {dragTabId && (
          <div className="pointer-events-none absolute inset-0 z-20">
            {edgeHighlight === "left" && (
              <div className="absolute inset-y-0 left-0 w-1/3 border-2 border-primary bg-primary/15" />
            )}
            {edgeHighlight === "right" && (
              <div className="absolute inset-y-0 right-0 w-1/3 border-2 border-primary bg-primary/15" />
            )}
            {edgeHighlight === "top" && (
              <div className="absolute inset-x-0 top-0 h-1/3 border-2 border-primary bg-primary/15" />
            )}
            {edgeHighlight === "bottom" && (
              <div className="absolute inset-x-0 bottom-0 h-1/3 border-2 border-primary bg-primary/15" />
            )}
            {dropTarget?.kind === "reorder" && dropTarget.paneId === pane.id && !edgeHighlight && (
              <div className="absolute inset-0 border-2 border-dashed border-primary/40" />
            )}
          </div>
        )}
      </div>
    );
  }

  const gridTemplate = !hasSplit
    ? {
        gridTemplateAreas: '"tabbar1" "body1"',
        gridTemplateRows: "auto 1fr",
        gridTemplateColumns: "1fr",
      }
    : splitDir === "horizontal"
      ? {
          gridTemplateAreas: '"tabbar1 divider tabbar2" "body1 divider body2"',
          gridTemplateColumns: `${splitRatio}fr 4px ${1 - splitRatio}fr`,
          gridTemplateRows: "auto 1fr",
        }
      : {
          gridTemplateAreas: '"tabbar1" "body1" "divider" "tabbar2" "body2"',
          gridTemplateRows: `auto ${splitRatio}fr 4px auto ${1 - splitRatio}fr`,
          gridTemplateColumns: "1fr",
        };

  return (
    <div ref={containerRef} className="grid h-full min-h-0 min-w-0" style={gridTemplate}>
      {renderPaneTabBar(panes[0], "tabbar1")}
      {renderPaneDropZone(panes[0], "body1")}
      {hasSplit && (
        <>
          <div
            onPointerDown={handleDividerPointerDown}
            style={{ gridArea: "divider" }}
            className={cn(
              "bg-border transition-colors hover:bg-primary",
              splitDir === "horizontal" ? "cursor-col-resize" : "cursor-row-resize",
              resizing && "bg-primary"
            )}
          />
          {renderPaneTabBar(panes[1], "tabbar2")}
          {renderPaneDropZone(panes[1], "body2")}
        </>
      )}
      {allSessions.map((session) => {
        const pane = paneOfSession(session.id);
        if (!pane) return null;
        const isVisible = pane.activeId === session.id;
        const bodyProps = {
          style: { gridArea: paneAreaName(pane.id) },
          className: cn(
            "relative z-10 min-h-0 min-w-0 self-stretch justify-self-stretch",
            !isVisible && "hidden",
            (session.kind === "terminal" || session.kind === "explorer") && "p-2"
          ),
          onPointerDownCapture: () => setFocusedPaneId(pane.id),
        };
        return session.kind === "explorer" ? (
          <div key={session.id} {...bodyProps}>
            <Explorer
              hostAlias={session.hostAlias}
              credentials={session.credentials}
              active={isVisible}
              onStatusChange={(status, errorMessage) => setStatus(session, status, errorMessage)}
            />
          </div>
        ) : (
          <div key={session.id} {...bodyProps}>
            <Terminal
              hostAlias={session.hostAlias}
              active={isVisible}
              onStatusChange={(status, errorMessage) => setStatus(session, status, errorMessage)}
            />
          </div>
        );
      })}
    </div>
  );
}
