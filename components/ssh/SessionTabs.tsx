"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";
import { Icon } from "@/components/ui/icon";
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

// Arbre de split : une feuille montre au plus une session (jamais démontée
// tant qu'elle existe), un noeud "split" divise son rectangle en deux selon
// "dir" à la fraction "ratio".
type Node =
  | { type: "leaf"; id: string; sessionId: string | null }
  | { type: "split"; id: string; dir: "row" | "col"; ratio: number; a: Node; b: Node };

type Edge = "left" | "right" | "top" | "bottom";

type DropTarget =
  | { kind: "header-reorder"; index: number }
  | { kind: "leaf-edge"; leafId: string; edge: Edge }
  | { kind: "leaf-center"; leafId: string };

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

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

let idCounter = 0;
function nextId(prefix: string): string {
  idCounter += 1;
  return `${prefix}-${idCounter}`;
}

function makeLeaf(sessionId: string | null = null): Node {
  return { type: "leaf", id: nextId("leaf"), sessionId };
}

// --- Opérations pures sur l'arbre --------------------------------------

function findLeaf(node: Node, leafId: string): (Node & { type: "leaf" }) | null {
  if (node.type === "leaf") return node.id === leafId ? node : null;
  return findLeaf(node.a, leafId) ?? findLeaf(node.b, leafId);
}

function findLeafOfSession(node: Node, sessionId: string): (Node & { type: "leaf" }) | null {
  if (node.type === "leaf") return node.sessionId === sessionId ? node : null;
  return findLeafOfSession(node.a, sessionId) ?? findLeafOfSession(node.b, sessionId);
}

function allLeaves(node: Node): (Node & { type: "leaf" })[] {
  if (node.type === "leaf") return [node];
  return [...allLeaves(node.a), ...allLeaves(node.b)];
}

function mapLeaf(node: Node, leafId: string, fn: (leaf: Node & { type: "leaf" }) => Node): Node {
  if (node.type === "leaf") return node.id === leafId ? fn(node) : node;
  return { ...node, a: mapLeaf(node.a, leafId, fn), b: mapLeaf(node.b, leafId, fn) };
}

function setRatio(node: Node, splitId: string, ratio: number): Node {
  if (node.type === "leaf") return node;
  if (node.id === splitId) return { ...node, ratio: Math.min(0.9, Math.max(0.1, ratio)) };
  return { ...node, a: setRatio(node.a, splitId, ratio), b: setRatio(node.b, splitId, ratio) };
}

// Remplace la feuille leafId par un split (leafId d'un côté, une nouvelle
// feuille contenant sessionId de l'autre), selon le bord ciblé.
function splitLeaf(node: Node, leafId: string, edge: Edge, sessionId: string): Node {
  if (node.type === "leaf") {
    if (node.id !== leafId) return node;
    const dir: "row" | "col" = edge === "left" || edge === "right" ? "row" : "col";
    const newLeaf = makeLeaf(sessionId);
    const [a, b] = edge === "right" || edge === "bottom" ? [node, newLeaf] : [newLeaf, node];
    return { type: "split", id: nextId("split"), dir, ratio: 0.5, a, b };
  }
  return {
    ...node,
    a: splitLeaf(node.a, leafId, edge, sessionId),
    b: splitLeaf(node.b, leafId, edge, sessionId),
  };
}

// Retire une feuille de l'arbre ; son parent "split" est remplacé par le
// noeud frère (qui garde son propre id, donc son propre sous-arbre intact).
function removeLeaf(node: Node, leafId: string): Node {
  if (node.type === "leaf") return node;
  if (node.a.type === "leaf" && node.a.id === leafId) return node.b;
  if (node.b.type === "leaf" && node.b.id === leafId) return node.a;
  return { ...node, a: removeLeaf(node.a, leafId), b: removeLeaf(node.b, leafId) };
}

function countLeaves(node: Node): number {
  return node.type === "leaf" ? 1 : countLeaves(node.a) + countLeaves(node.b);
}

// Rectangles (fractions 0..1 du conteneur) de chaque feuille et split.
function layout(
  node: Node,
  rect: Rect,
  leafRects: Map<string, Rect>,
  splitRects: Map<string, { rect: Rect; dir: "row" | "col"; ratio: number }>
) {
  if (node.type === "leaf") {
    leafRects.set(node.id, rect);
    return;
  }
  splitRects.set(node.id, { rect, dir: node.dir, ratio: node.ratio });
  if (node.dir === "row") {
    const aRect = { x: rect.x, y: rect.y, w: rect.w * node.ratio, h: rect.h };
    const bRect = {
      x: rect.x + rect.w * node.ratio,
      y: rect.y,
      w: rect.w * (1 - node.ratio),
      h: rect.h,
    };
    layout(node.a, aRect, leafRects, splitRects);
    layout(node.b, bRect, leafRects, splitRects);
  } else {
    const aRect = { x: rect.x, y: rect.y, w: rect.w, h: rect.h * node.ratio };
    const bRect = {
      x: rect.x,
      y: rect.y + rect.h * node.ratio,
      w: rect.w,
      h: rect.h * (1 - node.ratio),
    };
    layout(node.a, aRect, leafRects, splitRects);
    layout(node.b, bRect, leafRects, splitRects);
  }
}

export function SessionTabs({ openSignal, onSessionStatusChange }: SessionTabsProps) {
  const [sessions, setSessions] = useState<Record<string, Session>>({});
  const [order, setOrder] = useState<string[]>([]); // ordre dans la barre d'onglets globale
  const [tree, setTree] = useState<Node>(() => makeLeaf());
  const [focusedLeafId, setFocusedLeafId] = useState<string>(
    () => (tree as Node & { type: "leaf" }).id
  );
  const [statuses, setStatuses] = useState<Record<string, SessionStatus>>({});
  const [lastHandledToken, setLastHandledToken] = useState<number | null>(null);

  const [dragSessionId, setDragSessionId] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<DropTarget | null>(null);
  const dragStateRef = useRef<{ sessionId: string } | null>(null);
  const dropTargetRef = useRef<DropTarget | null>(null);
  // Miroirs de l'état pour les listeners window (drag, resize) : synchronisés
  // après chaque commit, jamais pendant le rendu.
  const treeRef = useRef<Node>(tree);
  const orderRef = useRef<string[]>(order);
  useLayoutEffect(() => {
    treeRef.current = tree;
    orderRef.current = order;
  }, [tree, order]);

  const headerElRef = useRef<HTMLDivElement | null>(null);
  const tabElsRef = useRef<Map<string, HTMLElement>>(new Map());
  const bodyContainerRef = useRef<HTMLDivElement | null>(null);
  const [resizingSplitId, setResizingSplitId] = useState<string | null>(null);

  function updateDropTarget(target: DropTarget | null) {
    const prev = dropTargetRef.current;
    const same =
      prev === target ||
      (!!prev &&
        !!target &&
        prev.kind === target.kind &&
        ((prev.kind === "header-reorder" &&
          target.kind === "header-reorder" &&
          prev.index === target.index) ||
          (prev.kind === "leaf-edge" &&
            target.kind === "leaf-edge" &&
            prev.leafId === target.leafId &&
            prev.edge === target.edge) ||
          (prev.kind === "leaf-center" &&
            target.kind === "leaf-center" &&
            prev.leafId === target.leafId)));
    if (same) return;
    dropTargetRef.current = target;
    setDropTarget(target);
  }

  function focusFallback(nextTree: Node, preferredLeafId?: string) {
    const leaves = allLeaves(nextTree);
    if (preferredLeafId && leaves.some((l) => l.id === preferredLeafId)) {
      setFocusedLeafId(preferredLeafId);
      return;
    }
    if (!leaves.some((l) => l.id === focusedLeafId)) {
      setFocusedLeafId(leaves[0]?.id ?? "");
    }
  }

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
    setOrder((prev) => [...prev, id]);
    setTree((prev) => mapLeaf(prev, focusedLeafId, (leaf) => ({ ...leaf, sessionId: id })));
  }

  function setStatus(session: Session, status: SessionStatus, errorMessage?: string) {
    setStatuses((prev) => ({ ...prev, [session.id]: status }));
    onSessionStatusChange?.(session.hostAlias, session.token, status, errorMessage);
  }

  function closeSession(id: string) {
    setTree((prev) => {
      const leaf = findLeafOfSession(prev, id);
      let next = prev;
      if (leaf && countLeaves(prev) > 1) {
        next = removeLeaf(prev, leaf.id);
      } else if (leaf) {
        next = mapLeaf(prev, leaf.id, (l) => ({ ...l, sessionId: null }));
      }
      focusFallback(next);
      return next;
    });
    setOrder((prev) => prev.filter((o) => o !== id));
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

  function showInFocusedLeaf(sessionId: string) {
    setTree((prev) => mapLeaf(prev, focusedLeafId, (leaf) => ({ ...leaf, sessionId })));
  }

  // S = session glissée, cible = dropTarget. Voir CLAUDE.md pour la table
  // des cas (edge d'une feuille vide/pleine, centre, header).
  function applyDrop(sessionId: string, target: DropTarget) {
    if (target.kind === "header-reorder") {
      setOrder((prev) => {
        const without = prev.filter((o) => o !== sessionId);
        const draggedIndexInPrev = prev.indexOf(sessionId);
        let insertAt = target.index;
        if (draggedIndexInPrev !== -1 && draggedIndexInPrev < insertAt) insertAt -= 1;
        without.splice(insertAt, 0, sessionId);
        return without;
      });
      return;
    }

    setTree((prev) => {
      const sourceLeaf = findLeafOfSession(prev, sessionId);

      if (target.kind === "leaf-center") {
        const destLeaf = findLeaf(prev, target.leafId);
        if (!destLeaf) return prev;
        if (sourceLeaf?.id === destLeaf.id) return prev;

        if (sourceLeaf) {
          // Swap : la feuille source récupère ce qu'affichait la feuille
          // destination (ou redevient vide).
          const destSessionId = destLeaf.sessionId;
          let next = mapLeaf(prev, destLeaf.id, (l) => ({ ...l, sessionId }));
          next = mapLeaf(next, sourceLeaf.id, (l) => ({ ...l, sessionId: destSessionId }));
          focusFallback(next, destLeaf.id);
          return next;
        }
        const next = mapLeaf(prev, destLeaf.id, (l) => ({ ...l, sessionId }));
        focusFallback(next, destLeaf.id);
        return next;
      }

      // leaf-edge
      const destLeaf = findLeaf(prev, target.leafId);
      if (!destLeaf) return prev;

      if (destLeaf.sessionId === null) {
        // Feuille vide : la session s'y installe simplement, pas de split.
        let next = prev;
        if (sourceLeaf) next = removeLeaf(next, sourceLeaf.id);
        const destStillThere = findLeaf(next, destLeaf.id);
        if (!destStillThere) return prev;
        next = mapLeaf(next, destLeaf.id, (l) => ({ ...l, sessionId }));
        focusFallback(next, destLeaf.id);
        return next;
      }

      if (sourceLeaf?.id === destLeaf.id) {
        // S est affichée dans le panneau visé : le panneau reprend la
        // dernière session masquée (ordre des onglets), S part du côté visé.
        const shown = new Set(allLeaves(prev).map((l) => l.sessionId));
        const hidden = orderRef.current.filter((id) => id !== sessionId && !shown.has(id));
        const replacement = hidden[hidden.length - 1];
        if (!replacement) return prev;
        let next = mapLeaf(prev, destLeaf.id, (l) => ({ ...l, sessionId: replacement }));
        next = splitLeaf(next, destLeaf.id, target.edge, sessionId);
        focusFallback(next, findLeafOfSession(next, sessionId)?.id);
        return next;
      }

      let working = prev;
      if (sourceLeaf && sourceLeaf.id !== destLeaf.id) {
        working = removeLeaf(working, sourceLeaf.id);
      }
      const destStillThere = findLeaf(working, destLeaf.id);
      if (!destStillThere) return prev;
      const next = splitLeaf(working, destLeaf.id, target.edge, sessionId);
      const newLeaf = findLeafOfSession(next, sessionId);
      focusFallback(next, newLeaf?.id);
      return next;
    });
  }

  // --- Hit-test depuis le listener window --------------------------------

  function hitTest(clientX: number, clientY: number): DropTarget | null {
    const header = headerElRef.current;
    if (header) {
      const hRect = header.getBoundingClientRect();
      if (
        clientX >= hRect.left &&
        clientX <= hRect.right &&
        clientY >= hRect.top &&
        clientY <= hRect.bottom
      ) {
        const tabEls = order
          .map((id) => tabElsRef.current.get(id))
          .filter((el): el is HTMLElement => !!el);
        let index = tabEls.length;
        for (let i = 0; i < tabEls.length; i++) {
          const r = tabEls[i].getBoundingClientRect();
          if (clientX < r.left + r.width / 2) {
            index = i;
            break;
          }
        }
        return { kind: "header-reorder", index };
      }
    }

    const container = bodyContainerRef.current;
    if (!container) return null;
    const cRect = container.getBoundingClientRect();
    if (clientX < cRect.left || clientX > cRect.right || clientY < cRect.top || clientY > cRect.bottom) {
      return null;
    }

    const leafRects = new Map<string, Rect>();
    const splitRects = new Map<string, { rect: Rect; dir: "row" | "col"; ratio: number }>();
    layout(treeRef.current, { x: 0, y: 0, w: 1, h: 1 }, leafRects, splitRects);

    for (const [leafId, rect] of leafRects) {
      const left = cRect.left + rect.x * cRect.width;
      const top = cRect.top + rect.y * cRect.height;
      const width = rect.w * cRect.width;
      const height = rect.h * cRect.height;
      if (clientX < left || clientX > left + width || clientY < top || clientY > top + height) continue;

      const fromLeft = (clientX - left) / width;
      const fromTop = (clientY - top) / height;
      const edgeZone = 0.25;

      if (fromLeft < edgeZone) return { kind: "leaf-edge", leafId, edge: "left" };
      if (fromLeft > 1 - edgeZone) return { kind: "leaf-edge", leafId, edge: "right" };
      if (fromTop < edgeZone) return { kind: "leaf-edge", leafId, edge: "top" };
      if (fromTop > 1 - edgeZone) return { kind: "leaf-edge", leafId, edge: "bottom" };
      return { kind: "leaf-center", leafId };
    }

    return null;
  }

  function handleTabPointerDown(e: React.PointerEvent, sessionId: string) {
    if (e.button !== 0) return;
    const startX = e.clientX;
    const startY = e.clientY;
    let dragging = false;

    function onMove(ev: PointerEvent) {
      if (!dragging) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 5) return;
        dragging = true;
        dragStateRef.current = { sessionId };
        setDragSessionId(sessionId);
      }
      updateDropTarget(hitTest(ev.clientX, ev.clientY));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      const drag = dragStateRef.current;
      const target = dropTargetRef.current;
      dragStateRef.current = null;
      dropTargetRef.current = null;
      setDropTarget(null);
      setDragSessionId(null);
      if (dragging && drag && target) {
        applyDrop(drag.sessionId, target);
      }
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  function handleDividerPointerDown(e: React.PointerEvent, splitId: string, dir: "row" | "col") {
    e.preventDefault();
    setResizingSplitId(splitId);
    const container = bodyContainerRef.current;

    const leafRects = new Map<string, Rect>();
    const splitRects = new Map<string, { rect: Rect; dir: "row" | "col"; ratio: number }>();
    layout(treeRef.current, { x: 0, y: 0, w: 1, h: 1 }, leafRects, splitRects);
    const entry = splitRects.get(splitId);

    function onMove(ev: PointerEvent) {
      if (!container || !entry) return;
      const cRect = container.getBoundingClientRect();
      const { rect } = entry;
      const ratio =
        dir === "row"
          ? (ev.clientX - (cRect.left + rect.x * cRect.width)) / (rect.w * cRect.width)
          : (ev.clientY - (cRect.top + rect.y * cRect.height)) / (rect.h * cRect.height);
      setTree((prev) => setRatio(prev, splitId, ratio));
    }
    function onUp() {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      setResizingSplitId(null);
    }
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
  }

  // --- Rendu --------------------------------------------------------------

  function renderDividers(
    node: Node,
    splitRects: Map<string, { rect: Rect; dir: "row" | "col"; ratio: number }>
  ): React.ReactNode[] {
    if (node.type === "leaf") return [];
    const entry = splitRects.get(node.id);
    if (!entry) return [...renderDividers(node.a, splitRects), ...renderDividers(node.b, splitRects)];
    const { rect, dir, ratio } = entry;

    const style: React.CSSProperties =
      dir === "row"
        ? {
            position: "absolute",
            left: `calc(${(rect.x + rect.w * ratio) * 100}% - 3px)`,
            top: `${rect.y * 100}%`,
            width: "6px",
            height: `${rect.h * 100}%`,
            cursor: "col-resize",
          }
        : {
            position: "absolute",
            left: `${rect.x * 100}%`,
            top: `calc(${(rect.y + rect.h * ratio) * 100}% - 3px)`,
            width: `${rect.w * 100}%`,
            height: "6px",
            cursor: "row-resize",
          };

    return [
      <div
        key={node.id}
        style={style}
        onPointerDown={(e) => handleDividerPointerDown(e, node.id, dir)}
        className={cn("z-30 flex items-center justify-center", dir === "row" ? "flex-row" : "flex-col")}
      >
        <div
          className={cn(
            "bg-border transition-colors hover:bg-primary",
            resizingSplitId === node.id && "bg-primary",
            dir === "row" ? "h-full w-px" : "h-px w-full"
          )}
        />
      </div>,
      ...renderDividers(node.a, splitRects),
      ...renderDividers(node.b, splitRects),
    ];
  }

  const leafRectsForRender = new Map<string, Rect>();
  const splitRectsForRender = new Map<string, { rect: Rect; dir: "row" | "col"; ratio: number }>();
  layout(tree, { x: 0, y: 0, w: 1, h: 1 }, leafRectsForRender, splitRectsForRender);

  function percentStyle(rect: Rect): React.CSSProperties {
    return {
      position: "absolute",
      left: `${rect.x * 100}%`,
      top: `${rect.y * 100}%`,
      width: `${rect.w * 100}%`,
      height: `${rect.h * 100}%`,
    };
  }

  const leaves = allLeaves(tree);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        ref={headerElRef}
        className="win-scroll flex h-[48px] min-h-0 shrink-0 items-end gap-0.5 overflow-x-auto px-2 pt-2 shadow-[inset_0_-1px_0_var(--border)]"
      >
        {order.map((sessionId, index) => {
          const session = sessions[sessionId];
          if (!session) return null;
          const leaf = findLeafOfSession(tree, sessionId);
          const isShown = !!leaf;
          const isFocused = leaf?.id === focusedLeafId;
          const isDropHere = dropTarget?.kind === "header-reorder" && dropTarget.index === index;

          return (
            <div key={sessionId} className="flex h-full items-end">
              {isDropHere && <div className="mb-2 h-5 w-0.5 shrink-0 rounded-full bg-primary" />}
              <div
                ref={(el) => {
                  if (el) tabElsRef.current.set(sessionId, el);
                  else tabElsRef.current.delete(sessionId);
                }}
                className={cn(
                  // Onglets façon Windows 11 (Terminal / Explorateur) : coins hauts
                  // arrondis, l'onglet actif est opaque (couleur du contenu) et
                  // recouvre le liseré bas de la bande pour fusionner avec lui.
                  "group/tab relative flex h-full shrink-0 items-center gap-2 rounded-t-lg border border-b-0 pr-1.5 pl-3 text-sm cursor-pointer transition-colors select-none",
                  dragSessionId === sessionId && "opacity-40",
                  isFocused
                    ? session.kind === "terminal"
                      ? "border-transparent bg-[#0a0a0a] text-white"
                      : "border-border bg-layer"
                    : isShown
                      ? "border-transparent bg-accent text-foreground hover:bg-muted"
                      : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
                onPointerDown={(e) => handleTabPointerDown(e, sessionId)}
                onClick={() => {
                  if (leaf) {
                    setFocusedLeafId(leaf.id);
                  } else {
                    showInFocusedLeaf(sessionId);
                  }
                }}
                onMouseDown={(e) => {
                  if (e.button === 1) e.preventDefault();
                }}
                onAuxClick={(e) => {
                  if (e.button === 1) closeSession(sessionId);
                }}
              >
                <span
                  className={cn(
                    "size-2 shrink-0 rounded-full",
                    statuses[sessionId] === "connected" && "bg-green-500",
                    statuses[sessionId] === "error" && "bg-red-500",
                    (statuses[sessionId] === "connecting" ||
                      statuses[sessionId] === "disconnected" ||
                      !statuses[sessionId]) &&
                      "bg-muted-foreground/30"
                  )}
                />
                <Icon
                  name={session.kind === "explorer" ? "folder" : "terminal"}
                  className="text-[0.8rem]"
                />
                <span className="max-w-40 truncate">{session.hostAlias}</span>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    closeSession(sessionId);
                  }}
                  aria-label="Fermer l'onglet"
                  className={cn(
                    "flex size-6 cursor-pointer items-center justify-center rounded-md",
                    isFocused && session.kind === "terminal"
                      ? "text-white/70 hover:bg-white/15 hover:text-white"
                      : "text-muted-foreground hover:bg-accent hover:text-foreground"
                  )}
                >
                  <Icon name="close" className="text-[0.6rem]" />
                </button>
              </div>
            </div>
          );
        })}
        {dropTarget?.kind === "header-reorder" && dropTarget.index === order.length && (
          <div className="mb-2 h-5 w-0.5 shrink-0 rounded-full bg-primary" />
        )}
      </div>

      <div ref={bodyContainerRef} className="relative min-h-0 min-w-0 flex-1 overflow-hidden border-l bg-layer">
        {leaves.map((leaf) => {
          const rect = leafRectsForRender.get(leaf.id);
          if (!rect) return null;
          const session = leaf.sessionId ? sessions[leaf.sessionId] : null;
          const isFocused = leaf.id === focusedLeafId;
          const edgeHighlight =
            dropTarget?.kind === "leaf-edge" && dropTarget.leafId === leaf.id ? dropTarget.edge : null;
          const centerHighlight = dropTarget?.kind === "leaf-center" && dropTarget.leafId === leaf.id;

          return (
            <div
              key={leaf.id}
              style={percentStyle(rect)}
              className={cn(
                "overflow-hidden",
                session?.kind === "terminal" && "bg-[#0a0a0a]",
                isFocused && leaves.length > 1 && "ring-1 ring-inset ring-primary/50"
              )}
              onPointerDownCapture={() => setFocusedLeafId(leaf.id)}
            >
              {!session && (
                <div className="flex h-full w-full items-center justify-center text-sm text-muted-foreground">
                  Panneau vide
                </div>
              )}
              {dragSessionId && (
                <div className="pointer-events-none absolute inset-0 z-20">
                  {edgeHighlight === "left" && (
                    <div className="absolute inset-y-0 left-0 w-1/3 rounded-md border border-primary bg-primary/15" />
                  )}
                  {edgeHighlight === "right" && (
                    <div className="absolute inset-y-0 right-0 w-1/3 rounded-md border border-primary bg-primary/15" />
                  )}
                  {edgeHighlight === "top" && (
                    <div className="absolute inset-x-0 top-0 h-1/3 rounded-md border border-primary bg-primary/15" />
                  )}
                  {edgeHighlight === "bottom" && (
                    <div className="absolute inset-x-0 bottom-0 h-1/3 rounded-md border border-primary bg-primary/15" />
                  )}
                  {centerHighlight && (
                    <div className="absolute inset-0 rounded-md border border-dashed border-primary/70 bg-primary/10" />
                  )}
                </div>
              )}
            </div>
          );
        })}

        {renderDividers(tree, splitRectsForRender)}

        {Object.values(sessions).map((session) => {
          const leaf = findLeafOfSession(tree, session.id);
          const rect = leaf ? leafRectsForRender.get(leaf.id) : null;
          const isVisible = !!leaf && !!rect;
          const isFocused = leaf?.id === focusedLeafId;
          const style: React.CSSProperties = rect
            ? { ...percentStyle(rect) }
            : { position: "absolute", left: 0, top: 0, width: 0, height: 0 };
          const focusLeaf = () => {
            if (leaf) setFocusedLeafId(leaf.id);
          };

          return session.kind === "explorer" ? (
            <div
              key={session.id}
              style={style}
              className={cn("z-10 p-2", !isVisible && "hidden")}
              onPointerDownCapture={focusLeaf}
            >
              <Explorer
                hostAlias={session.hostAlias}
                credentials={session.credentials}
                active={isVisible}
                onStatusChange={(status, errorMessage) => setStatus(session, status, errorMessage)}
              />
            </div>
          ) : (
            <div
              key={session.id}
              style={style}
              className={cn("z-10 p-2", !isVisible && "hidden")}
              onPointerDownCapture={focusLeaf}
            >
              <Terminal
                hostAlias={session.hostAlias}
                active={isVisible}
                focused={isFocused}
                onStatusChange={(status, errorMessage) => setStatus(session, status, errorMessage)}
              />
            </div>
          );
        })}
      </div>
    </div>
  );
}
