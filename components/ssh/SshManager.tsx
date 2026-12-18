"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import dynamic from "next/dynamic";
import { HostList, type HostListMode } from "@/components/ssh/HostList";
import { ConfigEditorDialog } from "@/components/ssh/ConfigEditorDialog";
import { KeysExplorerDialog } from "@/components/ssh/KeysExplorerDialog";
import { HistoryDialog } from "@/components/ssh/HistoryDialog";
import { SftpConnectDialog } from "@/components/ssh/SftpConnectDialog";
import { ZoomGuard } from "@/components/ssh/ZoomGuard";
import { Icon } from "@/components/ui/icon";
import { useHistory } from "@/lib/use-history";
import { cn } from "@/lib/utils";
import type { HostEntry } from "@/types/ssh";
import type { SftpPasswordCredentials } from "@/types/sftp";

const SessionTabs = dynamic(
  () => import("@/components/ssh/SessionTabs").then((m) => m.SessionTabs),
  { ssr: false }
);

interface SshManagerProps {
  hosts: HostEntry[];
}

export function SshManager({ hosts: initialHosts }: SshManagerProps) {
  const tokenRef = useRef(0);
  const historyIdsRef = useRef<Map<number, string>>(new Map());
  const [hosts, setHosts] = useState(initialHosts);
  const [openSignal, setOpenSignal] = useState<{
    hostAlias: string;
    kind: "terminal" | "explorer";
    credentials?: SftpPasswordCredentials;
    token: number;
  } | null>(null);
  const [configEditorOpen, setConfigEditorOpen] = useState(false);
  const [keysExplorerOpen, setKeysExplorerOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [sftpConnectOpen, setSftpConnectOpen] = useState(false);
  const [listMode, setListMode] = useState<HostListMode>("terminal");
  const { history, recordConnectionStart, updateConnectionStatus, clearHistory } =
    useHistory();
  const hostAliases = useMemo(() => hosts.map((h) => h.name), [hosts]);

  useEffect(() => {
    fetch("/api/ssh/hosts")
      .then((res) => res.json())
      .then(setHosts)
      .catch(() => {});
  }, []);

  function handleOpenSession(hostAlias: string) {
    tokenRef.current += 1;
    const token = tokenRef.current;
    setOpenSignal({ hostAlias, kind: "terminal", token });
    historyIdsRef.current.set(token, recordConnectionStart(hostAlias, "terminal"));
  }

  function handleOpenExplorer(hostAlias: string) {
    tokenRef.current += 1;
    const token = tokenRef.current;
    setOpenSignal({ hostAlias, kind: "explorer", token });
    historyIdsRef.current.set(token, recordConnectionStart(hostAlias, "explorer"));
  }

  function handleOpenExternalSession(hostAlias: string) {
    const id = recordConnectionStart(hostAlias, "external");
    updateConnectionStatus(id, "connected");
  }

  function handleSftpConnect(label: string, credentials: SftpPasswordCredentials) {
    tokenRef.current += 1;
    const token = tokenRef.current;
    setOpenSignal({ hostAlias: label, kind: "explorer", credentials, token });
    historyIdsRef.current.set(token, recordConnectionStart(label, "explorer"));
  }

  function handleSessionStatusChange(
    hostAlias: string,
    token: number,
    status: "connecting" | "connected" | "disconnected" | "error",
    errorMessage?: string
  ) {
    const id = historyIdsRef.current.get(token);
    if (!id) return;
    updateConnectionStatus(id, status, errorMessage);
    if (status === "disconnected" || status === "error") {
      historyIdsRef.current.delete(token);
    }
  }

  async function handleConfigSaved() {
    const res = await fetch("/api/ssh/hosts");
    setHosts(await res.json());
  }

  return (
    <div className="flex h-screen w-screen flex-col overflow-hidden">
      <ZoomGuard />
      <div className="grid min-h-0 flex-1 grid-cols-[240px_1fr] grid-rows-[48px_1fr]">
        {/* Contrôle segmenté WinUI : segment actif = pastille claire + trait d'accent. */}
        <div className="flex h-full shrink-0 items-center px-2">
          <div className="flex w-full gap-0.5 rounded-md border bg-muted p-0.5">
            {(
              [
                { mode: "terminal", label: "Shell", icon: "terminal" },
                { mode: "explorer", label: "Explorer", icon: "folder" },
              ] as const
            ).map((item) => (
              <button
                key={item.mode}
                onClick={() => setListMode(item.mode)}
                className={cn(
                  "relative flex h-7 flex-1 items-center justify-center gap-2 rounded-sm border text-xs transition-colors",
                  listMode === item.mode
                    ? "border-border bg-card font-semibold shadow-xs after:absolute after:bottom-0 after:left-1/2 after:h-0.5 after:w-4 after:-translate-x-1/2 after:rounded-full after:bg-primary"
                    : "border-transparent text-muted-foreground hover:bg-accent hover:text-foreground"
                )}
              >
                <Icon name={item.icon} className="text-[0.8rem]" />
                {item.label}
              </button>
            ))}
          </div>
        </div>
        <div className="col-start-2 row-span-2 row-start-1 min-h-0 min-w-0 overflow-hidden">
          <SessionTabs
            openSignal={openSignal}
            hostAliases={hostAliases}
            onSessionStatusChange={handleSessionStatusChange}
          />
        </div>
        <HostList
          hosts={hosts}
          mode={listMode}
          onOpenSession={handleOpenSession}
          onOpenExternalSession={handleOpenExternalSession}
          onOpenExplorer={handleOpenExplorer}
          onOpenKeys={() => setKeysExplorerOpen(true)}
          onOpenConfig={() => setConfigEditorOpen(true)}
          onOpenHistory={() => setHistoryOpen(true)}
          onOpenSftpConnect={() => setSftpConnectOpen(true)}
        />
      </div>
      <ConfigEditorDialog
        open={configEditorOpen}
        onClose={() => setConfigEditorOpen(false)}
        onSaved={handleConfigSaved}
      />
      <KeysExplorerDialog
        open={keysExplorerOpen}
        onClose={() => setKeysExplorerOpen(false)}
      />
      <HistoryDialog
        open={historyOpen}
        history={history}
        onClose={() => setHistoryOpen(false)}
        onClear={clearHistory}
        onOpenSession={handleOpenSession}
      />
      <SftpConnectDialog
        open={sftpConnectOpen}
        onClose={() => setSftpConnectOpen(false)}
        onConnect={handleSftpConnect}
      />
    </div>
  );
}
