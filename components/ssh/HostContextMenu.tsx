"use client";

import { Icon } from "@/components/ui/icon";
import { useEffect } from "react";

interface HostContextMenuProps {
  hostAlias: string;
  x: number;
  y: number;
  isFavorite: boolean;
  onToggleFavorite: () => void;
  onShowDetails: () => void;
  onOpenExternalTerminal: () => void;
  onClose: () => void;
}

export function HostContextMenu({
  hostAlias,
  x,
  y,
  isFavorite,
  onToggleFavorite,
  onShowDetails,
  onOpenExternalTerminal,
  onClose,
}: HostContextMenuProps) {
  useEffect(() => {
    function handleClick() {
      onClose();
    }
    function handleKey(e: KeyboardEvent) {
      if (e.key === "Escape") onClose();
    }
    document.addEventListener("click", handleClick);
    document.addEventListener("keydown", handleKey);
    return () => {
      document.removeEventListener("click", handleClick);
      document.removeEventListener("keydown", handleKey);
    };
  }, [onClose]);

  return (
    <div
      className="win-flyout fixed z-50 min-w-56 p-1 text-sm"
      style={{ top: y, left: x }}
      onClick={(e) => e.stopPropagation()}
    >
      <div className="px-2.5 py-1.5 text-xs font-semibold text-muted-foreground">
        {hostAlias}
      </div>
      <button
        onClick={() => {
          onToggleFavorite();
          onClose();
        }}
        className="win-row h-8 w-full"
      >
        <Icon name={isFavorite ? "starOutline" : "star"} className="w-4 text-center" />
        {isFavorite ? "Retirer des favoris" : "Ajouter aux favoris"}
      </button>
      <button
        onClick={() => {
          onShowDetails();
          onClose();
        }}
        className="win-row h-8 w-full"
      >
        <Icon name="info" className="w-4 text-center" />
        Afficher les details
      </button>
      <button
        onClick={() => {
          onOpenExternalTerminal();
          onClose();
        }}
        className="win-row h-8 w-full"
      >
        <Icon name="terminal" className="w-4 text-center" />
        Ouvrir dans le terminal
      </button>
    </div>
  );
}
