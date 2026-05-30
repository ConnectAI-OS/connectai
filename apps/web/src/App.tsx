import { useCallback, useEffect, useState } from "react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import { AppShell, type NavItem } from "@cobrain/ui";
import {
  mockConnections,
  mockLiveWorkItems,
  mockWorkspaceSummary
} from "@cobrain/fixtures";
import {
  CommandPalette,
  DrawerStack,
  createLedgerDrawer,
  createLiveWorkDrawer,
  type OpenDrawer
} from "./components/InteractionLayer";
import { AskPage } from "./pages/AskPage";
import { BrainPage } from "./pages/BrainPage";
import { CalendarPage } from "./pages/CalendarPage";
import { CampaignsPage } from "./pages/CampaignsPage";
import { CashPage } from "./pages/CashPage";
import { CommandCenterPage } from "./pages/CommandCenterPage";
import { CommunicationPage } from "./pages/CommunicationPage";
import { ConnectPage } from "./pages/ConnectPage";
import { ConnectionsPage } from "./pages/ConnectionsPage";
import { LedgerPage } from "./pages/LedgerPage";
import { OperationsPage } from "./pages/OperationsPage";
import { WebsitePage } from "./pages/WebsitePage";

const connectionNavHealth = mockConnections.some((connection) => connection.health === "needs_attention")
  ? "needs_attention"
  : mockConnections.some((connection) => connection.health === "recommended_gap")
    ? "recommended_gap"
    : "connected";

const navItems: NavItem[] = [
  {
    label: "Command Center",
    path: "/",
    icon: "command",
    badge: mockWorkspaceSummary.counts.pendingApprovals
  },
  {
    label: "Manual",
    path: "/ask",
    icon: "ask"
  },
  {
    label: "Brain",
    path: "/brain",
    icon: "brain",
    badge: mockWorkspaceSummary.counts.proposedBrainUpdates
  },
  {
    label: "Connections",
    path: "/connections",
    icon: "connections",
    health: connectionNavHealth
  },
  {
    label: "Ledger",
    path: "/ledger",
    icon: "ledger"
  }
];

function ShellRoutes() {
  const location = useLocation();
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [drawerStack, setDrawerStack] = useState<Parameters<OpenDrawer>[0][]>([]);

  const openDrawer = useCallback<OpenDrawer>((request) => {
    setDrawerStack((current) => [...current, request]);
  }, []);

  const closeDrawers = useCallback(() => {
    setDrawerStack([]);
  }, []);

  const backDrawer = useCallback(() => {
    setDrawerStack((current) => current.slice(0, -1));
  }, []);

  const openLiveWork = useCallback(() => {
    openDrawer(createLiveWorkDrawer());
  }, [openDrawer]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      const targetTag = target instanceof HTMLElement ? target.tagName.toLowerCase() : "";
      const typing = targetTag === "input" || targetTag === "textarea" || targetTag === "select";

      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setPaletteOpen(true);
      }

      if (!typing && event.key === "/") {
        event.preventDefault();
        setPaletteOpen(true);
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  return (
    <AppShell
      activePath={location.pathname}
      liveWorkItems={mockLiveWorkItems}
      navItems={navItems}
      onOpenCommandPalette={() => setPaletteOpen(true)}
      onOpenLiveWork={openLiveWork}
      workspace={mockWorkspaceSummary}
    >
      <Routes>
        <Route element={<CommandCenterPage />} path="/" />
        <Route element={<ConnectPage />} path="/connect" />
        <Route element={<AskPage />} path="/ask" />
        <Route element={<CommunicationPage />} path="/communication" />
        <Route element={<CashPage />} path="/cash" />
        <Route element={<CampaignsPage />} path="/campaigns" />
        <Route element={<OperationsPage />} path="/operations" />
        <Route element={<CalendarPage />} path="/calendar" />
        <Route element={<WebsitePage />} path="/website" />
        <Route element={<BrainPage />} path="/brain" />
        <Route element={<ConnectionsPage />} path="/connections" />
        <Route element={<LedgerPage onOpenLedgerEntry={(entry) => openDrawer(createLedgerDrawer(entry))} />} path="/ledger" />
      </Routes>
      <CommandPalette onClose={() => setPaletteOpen(false)} onOpenDrawer={openDrawer} open={paletteOpen} />
      <DrawerStack onBack={backDrawer} onClose={closeDrawers} onOpenDrawer={openDrawer} stack={drawerStack} />
    </AppShell>
  );
}

export function App() {
  return (
    <BrowserRouter>
      <ShellRoutes />
    </BrowserRouter>
  );
}
