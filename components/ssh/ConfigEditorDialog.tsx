"use client";

import { Icon } from "@/components/ui/icon";
import { Button } from "@/components/ui/button";
import { useEffect, useState } from "react";

interface ConfigEditorDialogProps {
  open: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export function ConfigEditorDialog({ open, onClose, onSaved }: ConfigEditorDialogProps) {
  const [content, setContent] = useState("");
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError(null);
      try {
        const res = await fetch("/api/ssh/config");
        const data = await res.json();
        if (cancelled) return;
        setContent(data.content);
      } catch {
        if (cancelled) return;
        setError("Impossible de charger le fichier de configuration.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [open]);

  async function handleSave() {
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/ssh/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ content }),
      });
      const data = await res.json();
      if (!res.ok) {
        setError(data.error ?? "Erreur lors de l'enregistrement.");
        return;
      }
      onSaved();
      onClose();
    } catch {
      setError("Erreur lors de l'enregistrement.");
    } finally {
      setSaving(false);
    }
  }

  if (!open) return null;

  return (
    <div className="win-smoke">
      <div className="win-dialog flex h-full max-h-180 w-full max-w-3xl flex-col">
        <div className="win-dialog-header">
          <h2 className="win-dialog-title">
            <Icon name="settings" />
            ~/.ssh/config
          </h2>
          <button
            onClick={onClose}
            className="win-icon-btn"
            aria-label="Fermer"
          >
            <Icon name="close" className="text-xs" />
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-hidden px-4 pb-4">
          {loading ? (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              Chargement...
            </div>
          ) : (
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              spellCheck={false}
              className="win-field win-scroll h-full w-full resize-none rounded-md p-3 font-mono text-xs leading-relaxed"
            />
          )}
        </div>

        {error && (
          <div className="shrink-0 border-t bg-destructive/10 px-4 py-2 text-sm text-destructive">
            {error}
          </div>
        )}

        <div className="win-dialog-footer">
          <Button onClick={handleSave} disabled={loading || saving} className="min-w-32">
            {saving ? "Enregistrement..." : "Enregistrer"}
          </Button>
          <Button variant="outline" onClick={onClose} disabled={saving} className="min-w-32">
            Annuler
          </Button>
        </div>
      </div>
    </div>
  );
}
