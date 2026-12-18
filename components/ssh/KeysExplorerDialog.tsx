"use client";

import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { useEffect, useState } from "react";

interface KeysExplorerDialogProps {
  open: boolean;
  onClose: () => void;
}

interface KeyEntry {
  name: string;
}

export function KeysExplorerDialog({ open, onClose }: KeysExplorerDialogProps) {
  const [entries, setEntries] = useState<KeyEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [content, setContent] = useState("");
  const [contentLoading, setContentLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setSelected(null);
      setContent("");
      setError(null);
      try {
        const res = await fetch("/api/ssh/keys");
        const data = await res.json();
        if (cancelled) return;
        setEntries(data.entries);
      } catch {
        if (cancelled) return;
        setError("Impossible de lister le repertoire ~/.ssh.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [open]);

  function selectEntry(name: string) {
    setSelected(name);
    setContent("");
    setError(null);
    setContentLoading(true);
    fetch(`/api/ssh/keys/${encodeURIComponent(name)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data.error) setError(data.error);
        else setContent(data.content);
      })
      .catch(() => setError("Impossible de lire ce fichier."))
      .finally(() => setContentLoading(false));
  }

  async function handleCopy() {
    await navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  }

  if (!open) return null;

  return (
    <div className="win-smoke">
      <div className="win-dialog flex h-full max-h-160 w-full max-w-3xl">
        <div className="flex w-60 shrink-0 flex-col bg-background">
          <div className="win-dialog-header">
            <h2 className="win-dialog-title">
              <Icon name="key" />
              Cles SSH
            </h2>
          </div>
          <div className="win-scroll min-h-0 flex-1 overflow-y-auto px-2 pb-2">
            {loading ? (
              <div className="p-3 text-sm text-muted-foreground">Chargement...</div>
            ) : entries.length === 0 ? (
              <div className="p-3 text-sm text-muted-foreground">Aucun fichier.</div>
            ) : (
              <ul className="flex flex-col gap-0.5">
                {entries.map((entry) => (
                  <li key={entry.name}>
                    <button
                      onClick={() => selectEntry(entry.name)}
                      data-selected={selected === entry.name}
                      className={cn("win-row win-pill h-8 w-full")}
                    >
                      <Icon name="key" className="text-muted-foreground" />
                      <span className="truncate">{entry.name}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>

        <div className="flex min-w-0 flex-1 flex-col border-l">
          <div className="win-dialog-header">
            <span className="truncate text-sm text-muted-foreground">
              {selected ?? "Selectionnez un fichier"}
            </span>
            <div className="flex items-center gap-1">
              {selected && content && (
                <button
                  onClick={handleCopy}
                  className="win-icon-btn"
                  aria-label="Copier"
                  title="Copier"
                >
                  <Icon name={copied ? "check" : "copy"} />
                </button>
              )}
              <button
                onClick={onClose}
                className="win-icon-btn"
                aria-label="Fermer"
              >
                <Icon name="close" className="text-xs" />
              </button>
            </div>
          </div>
          <div className="win-scroll min-h-0 flex-1 overflow-auto px-4 pb-4">
            {!selected ? (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                Choisissez une cle publique a gauche pour l&apos;afficher.
              </div>
            ) : contentLoading ? (
              <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
                Chargement...
              </div>
            ) : error ? (
              <div className="text-sm text-destructive">{error}</div>
            ) : (
              <pre className="rounded-md border bg-card p-3 font-mono text-xs leading-relaxed break-all whitespace-pre-wrap select-text">
                {content}
              </pre>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
