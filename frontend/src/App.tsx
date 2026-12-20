import {
  lazy,
  startTransition,
  Suspense,
  useCallback,
  useEffect,
  useState,
  type ComponentType,
} from "react";
import { ConsoleStoreProvider, useDataStore } from "./store";
import type { NavTab } from "./types";
import { Sidebar } from "./components/Sidebar";
import { TopBar } from "./components/TopBar";
import { CommandPalette } from "./components/CommandPalette";
import { ShortcutsModal } from "./components/ShortcutsModal";
import { ToastStack } from "./components/Toast";
import { SkeletonCard, SkeletonRow } from "./components/Skeleton";
import { OverviewView } from "./views/OverviewView";

type OptionalNavView = ComponentType<{ onNavigate?: (tab: NavTab) => void }>;

const loadConversationsView = () =>
  import("./views/ConversationsOrdersView").then((m) => ({
    default: m.ConversationsOrdersView as OptionalNavView,
  }));

const loadSandboxView = () =>
  import("./views/SandboxView").then((m) => ({
    default: m.SandboxView,
  }));

const loadCampaignsView = () =>
  import("./views/CampaignsView").then((m) => ({
    default: m.CampaignsView,
  }));

const loadFaqStudioView = () =>
  import("./views/FaqStudioView").then((m) => ({
    default: m.FaqStudioView,
  }));

const loadHandoffsLedgerView = () =>
  import("./views/HandoffsLedgerView").then((m) => ({
    default: m.HandoffsLedgerView,
  }));

const loadLatencyTelemetryView = () =>
  import("./views/LatencyTelemetryView").then((m) => ({
    default: m.LatencyTelemetryView,
  }));

const loadIntegrationsView = () =>
  import("./views/IntegrationsView").then((m) => ({
    default: m.IntegrationsView as OptionalNavView,
  }));

const PREFETCH_MAP: Partial<Record<NavTab, () => Promise<unknown>>> = {
  conversations: loadConversationsView,
  sandbox: loadSandboxView,
  campaigns: loadCampaignsView,
  faqs: loadFaqStudioView,
  handoffs: loadHandoffsLedgerView,
  telemetry: loadLatencyTelemetryView,
  integrations: loadIntegrationsView,
};

const prefetchedTabs = new Set<NavTab>(["overview"]);

export function prefetchView(tab: NavTab): void {
  if (prefetchedTabs.has(tab)) return;
  const loader = PREFETCH_MAP[tab];
  if (!loader) return;
  prefetchedTabs.add(tab);
  void loader().catch(() => {
    prefetchedTabs.delete(tab);
  });
}

const ConversationsOrdersView = lazy(loadConversationsView);
const SandboxView = lazy(loadSandboxView);
const CampaignsView = lazy(loadCampaignsView);
const FaqStudioView = lazy(loadFaqStudioView);
const HandoffsLedgerView = lazy(loadHandoffsLedgerView);
const LatencyTelemetryView = lazy(loadLatencyTelemetryView);
const IntegrationsView = lazy(loadIntegrationsView);

const VALID_TABS: NavTab[] = [
  "overview",
  "conversations",
  "sandbox",
  "campaigns",
  "faqs",
  "handoffs",
  "telemetry",
  "integrations",
];

function getInitialTab(): NavTab {
  const hash = window.location.hash.replace("#", "") as NavTab;
  return VALID_TABS.includes(hash) ? hash : "overview";
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return (
    tag === "INPUT" ||
    tag === "TEXTAREA" ||
    tag === "SELECT" ||
    target.isContentEditable
  );
}

function ViewFallback() {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
        <SkeletonCard />
      </div>
      <div className="surface-card rounded-xl">
        <SkeletonRow columns={4} />
        <SkeletonRow columns={4} />
        <SkeletonRow columns={4} />
        <SkeletonRow columns={4} />
      </div>
    </div>
  );
}

function ConsoleShell() {
  const { refreshAll } = useDataStore();
  const [activeTab, setActiveTab] = useState<NavTab>(getInitialTab);
  const [visitedTabs, setVisitedTabs] = useState<Set<NavTab>>(
    () => new Set<NavTab>([getInitialTab()])
  );
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const handleSelectTab = useCallback((tab: NavTab) => {
    prefetchView(tab);
    startTransition(() => {
      setActiveTab(tab);
      setVisitedTabs((prev) => {
        if (prev.has(tab)) return prev;
        const next = new Set(prev);
        next.add(tab);
        return next;
      });
    });
    window.history.replaceState(null, "", `#${tab}`);
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      const next = getInitialTab();
      startTransition(() => {
        setActiveTab(next);
        setVisitedTabs((prev) => {
          if (prev.has(next)) return prev;
          const updated = new Set(prev);
          updated.add(next);
          return updated;
        });
      });
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setShortcutsOpen(false);
        setPaletteOpen((prev) => !prev);
        return;
      }

      if (e.key === "Escape") {
        if (paletteOpen) {
          e.preventDefault();
          setPaletteOpen(false);
          return;
        }
        if (shortcutsOpen) {
          e.preventDefault();
          setShortcutsOpen(false);
          return;
        }
        if (mobileMenuOpen) {
          e.preventDefault();
          setMobileMenuOpen(false);
          return;
        }
        return;
      }

      if (paletteOpen || shortcutsOpen || e.metaKey || e.ctrlKey || e.altKey) {
        return;
      }
      if (isEditableTarget(e.target)) return;

      if (e.key === "?") {
        e.preventDefault();
        setShortcutsOpen((prev) => !prev);
        return;
      }

      if (e.key >= "1" && e.key <= "8") {
        const idx = Number(e.key) - 1;
        const tab = VALID_TABS[idx];
        if (tab) {
          e.preventDefault();
          handleSelectTab(tab);
        }
        return;
      }

      if (e.key.toLowerCase() === "r") {
        e.preventDefault();
        void refreshAll(true);
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [paletteOpen, shortcutsOpen, mobileMenuOpen, handleSelectTab, refreshAll]);

  return (
    <div className="studio-canvas flex min-h-screen text-slate-900">
      <Sidebar
        activeTab={activeTab}
        onSelectTab={handleSelectTab}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar
          activeTab={activeTab}
          onNavigate={handleSelectTab}
          onOpenCommandPalette={() => setPaletteOpen(true)}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onOpenShortcuts={() => setShortcutsOpen(true)}
        />

        <main className="mx-auto w-full max-w-[1440px] flex-1 px-4 py-6 sm:px-6 lg:px-8">
          {visitedTabs.has("overview") && (
            <div className={activeTab === "overview" ? "view-enter" : "hidden"}>
              <OverviewView onNavigate={handleSelectTab} />
            </div>
          )}

          {visitedTabs.has("conversations") && (
            <div
              className={
                activeTab === "conversations" ? "view-enter" : "hidden"
              }
            >
              <Suspense fallback={<ViewFallback />}>
                <ConversationsOrdersView onNavigate={handleSelectTab} />
              </Suspense>
            </div>
          )}

          {visitedTabs.has("sandbox") && (
            <div className={activeTab === "sandbox" ? "view-enter" : "hidden"}>
              <Suspense fallback={<ViewFallback />}>
                <SandboxView onNavigate={handleSelectTab} />
              </Suspense>
            </div>
          )}

          {visitedTabs.has("campaigns") && (
            <div
              className={activeTab === "campaigns" ? "view-enter" : "hidden"}
            >
              <Suspense fallback={<ViewFallback />}>
                <CampaignsView />
              </Suspense>
            </div>
          )}

          {visitedTabs.has("faqs") && (
            <div className={activeTab === "faqs" ? "view-enter" : "hidden"}>
              <Suspense fallback={<ViewFallback />}>
                <FaqStudioView />
              </Suspense>
            </div>
          )}

          {visitedTabs.has("handoffs") && (
            <div className={activeTab === "handoffs" ? "view-enter" : "hidden"}>
              <Suspense fallback={<ViewFallback />}>
                <HandoffsLedgerView onNavigate={handleSelectTab} />
              </Suspense>
            </div>
          )}

          {visitedTabs.has("telemetry") && (
            <div
              className={activeTab === "telemetry" ? "view-enter" : "hidden"}
            >
              <Suspense fallback={<ViewFallback />}>
                <LatencyTelemetryView onNavigate={handleSelectTab} />
              </Suspense>
            </div>
          )}

          {visitedTabs.has("integrations") && (
            <div
              className={
                activeTab === "integrations" ? "view-enter" : "hidden"
              }
            >
              <Suspense fallback={<ViewFallback />}>
                <IntegrationsView onNavigate={handleSelectTab} />
              </Suspense>
            </div>
          )}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        onNavigate={handleSelectTab}
        onOpenShortcuts={() => setShortcutsOpen(true)}
      />

      <ShortcutsModal
        open={shortcutsOpen}
        onClose={() => setShortcutsOpen(false)}
      />

      <ToastStack />
    </div>
  );
}

export function App() {
  return (
    <ConsoleStoreProvider>
      <ConsoleShell />
    </ConsoleStoreProvider>
  );
}

export default App;
