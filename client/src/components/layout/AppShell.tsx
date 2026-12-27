import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Archive,
  ArrowLeftRight,
  Box,
  CalendarCheck2,
  Cpu,
  FileText,
  Hammer,
  Home,
  KeyRound,
  Layers,
  LayoutDashboard,
  LogOut,
  Moon,
  Package,
  Palette,
  Route,
  Search,
  Settings,
  Sun,
  Users,
  X,
  Zap,
} from 'lucide-react';
import { AssetsView } from '../assets/AssetsView';
import { ConsumablesView } from '../assets/ConsumablesView';
import { DocumentsView } from '../assets/DocumentsView';
import { RoomSpecsView } from '../assets/RoomSpecsView';
import { VendorsView } from '../assets/VendorsView';
import { ChangePasswordModal } from '../auth/ChangePasswordModal';
import { FloorsView } from '../floorplan/FloorsView';
import { MaintenanceView } from '../maintenance/MaintenanceView';
import { OverviewView } from '../overview/OverviewView';
import { PanelsView } from '../panel/PanelsView';
import { ProjectsView } from '../projects/ProjectsView';
import { AdminSettingsModal } from '../settings/AdminSettingsModal';
import { BackupModal } from '../settings/BackupModal';
import { SplitTraceView } from '../trace/SplitTraceView';
import { UpgradePlanner } from '../upgrades/UpgradePlanner';
import { SearchPalette } from './SearchPalette';

import { logout } from '../../api/auth';
import { ApiError } from '../../api/client';
import { getSystemPin } from '../../api/systemPins';
import { getInitialDarkMode, saveTheme } from '../../utils/theme';

type SectionKey = 'overview' | 'maintenance' | 'projects' | 'assets' | 'electrical';
type AssetTabKey = 'assets' | 'specs' | 'documents' | 'vendors' | 'consumables';
type ElectricalTabKey = 'panels' | 'floors' | 'trace' | 'upgrades';

interface AppShellProps {
  username: string;
  role: 'admin' | 'member' | 'viewer';
  version: string | null;
  onLoggedOut: () => void;
}

export function AppShell({ username, role, version, onLoggedOut }: AppShellProps) {
  const isAdmin = role === 'admin';
  const isViewer = role === 'viewer';
  const [activeSection, setActiveSection] = useState<SectionKey>('overview');
  const [assetTab, setAssetTab] = useState<AssetTabKey>('assets');
  const [electricalTab, setElectricalTab] = useState<ElectricalTabKey>('panels');
  const jumpSeqRef = useRef(0);
  const hashPinSeqRef = useRef(0);

  const [panelJump, setPanelJump] = useState<{
    panelId: string;
    breakerId: string | null;
    accessoryId?: string | null;
    nonce: number;
  } | null>(null);
  const [floorJump, setFloorJump] = useState<{
    floorId: string;
    fixtureId: string | null;
    roomId?: string | null;
    systemPinId?: string | null;
    nonce: number;
  } | null>(null);
  const [maintenanceJump, setMaintenanceJump] = useState<{
    taskId: string;
    nonce: number;
  } | null>(null);
  const [projectJump, setProjectJump] = useState<{
    projectId: string;
    nonce: number;
  } | null>(null);
  const [assetJump, setAssetJump] = useState<{
    assetId: string;
    nonce: number;
  } | null>(null);
  const [specRoomJump, setSpecRoomJump] = useState<{
    roomId: string | null;
    nonce: number;
  } | null>(null);
  const [documentJump, setDocumentJump] = useState<{
    documentId: string;
    nonce: number;
  } | null>(null);
  const [vendorJump, setVendorJump] = useState<{
    vendorId: string;
    nonce: number;
  } | null>(null);
  const [consumableJump, setConsumableJump] = useState<{
    consumableId: string;
    nonce: number;
  } | null>(null);
  const [deepLinkError, setDeepLinkError] = useState<string | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const handlePanelJumpConsumed = useCallback((nonce: number) => {
    setPanelJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleFloorJumpConsumed = useCallback((nonce: number) => {
    setFloorJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleMaintenanceJumpConsumed = useCallback((nonce: number) => {
    setMaintenanceJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleProjectJumpConsumed = useCallback((nonce: number) => {
    setProjectJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleAssetJumpConsumed = useCallback((nonce: number) => {
    setAssetJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleDocumentJumpConsumed = useCallback((nonce: number) => {
    setDocumentJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleVendorJumpConsumed = useCallback((nonce: number) => {
    setVendorJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  const handleConsumableJumpConsumed = useCallback((nonce: number) => {
    setConsumableJump((prev) => (prev && prev.nonce === nonce ? null : prev));
  }, []);

  function handleSelectSection(section: SectionKey) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (section !== activeSection) {
      setPanelJump(null);
      setFloorJump(null);
      setMaintenanceJump(null);
      setProjectJump(null);
      setAssetJump(null);
      setSpecRoomJump(null);
      setDocumentJump(null);
      setVendorJump(null);
      setConsumableJump(null);
    }
    setActiveSection(section);
  }

  function handleSelectAssetTab(tab: AssetTabKey) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (tab !== assetTab) {
      setAssetJump(null);
      setSpecRoomJump(null);
      setDocumentJump(null);
      setVendorJump(null);
      setConsumableJump(null);
    }
    setAssetTab(tab);
  }

  function handleSelectElectricalTab(tab: ElectricalTabKey) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (tab !== electricalTab) {
      setPanelJump(null);
      setFloorJump(null);
    }
    setElectricalTab(tab);
  }

  function openPanel(
    panelId: string,
    breakerId: string | null = null,
    accessoryId: string | null = null
  ) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    setPanelJump({
      panelId,
      breakerId,
      accessoryId,
      nonce: ++jumpSeqRef.current,
    });
    setActiveSection('electrical');
    setElectricalTab('panels');
  }

  function openFloor(
    floorId: string,
    fixtureId: string | null = null,
    roomId: string | null = null,
    systemPinId: string | null = null
  ) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    setFloorJump({
      floorId,
      fixtureId,
      roomId,
      systemPinId,
      nonce: ++jumpSeqRef.current,
    });
    setActiveSection('electrical');
    setElectricalTab('floors');
  }

  function openMaintenance(taskId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (taskId) {
      setMaintenanceJump({ taskId, nonce: ++jumpSeqRef.current });
    }
    setActiveSection('maintenance');
  }

  function openProject(projectId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (projectId) {
      setProjectJump({ projectId, nonce: ++jumpSeqRef.current });
    }
    setActiveSection('projects');
  }

  function openAsset(assetId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (assetId) {
      setAssetJump({ assetId, nonce: ++jumpSeqRef.current });
    }
    setActiveSection('assets');
    setAssetTab('assets');
  }

  function openRoomSpecs(roomId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    setSpecRoomJump({ roomId, nonce: ++jumpSeqRef.current });
    setActiveSection('assets');
    setAssetTab('specs');
  }

  function openDocuments(documentId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (documentId) {
      setDocumentJump({ documentId, nonce: ++jumpSeqRef.current });
    } else {
      setDocumentJump(null);
    }
    setActiveSection('assets');
    setAssetTab('documents');
  }

  function openVendors(vendorId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (vendorId) {
      setVendorJump({ vendorId, nonce: ++jumpSeqRef.current });
    } else {
      setVendorJump(null);
    }
    setActiveSection('assets');
    setAssetTab('vendors');
  }

  function openConsumables(consumableId: string | null = null) {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    if (consumableId) {
      setConsumableJump({ consumableId, nonce: ++jumpSeqRef.current });
    } else {
      setConsumableJump(null);
    }
    setActiveSection('assets');
    setAssetTab('consumables');
  }

  function openElectrical(tab: ElectricalTabKey = 'panels') {
    hashPinSeqRef.current += 1;
    setDeepLinkError(null);
    setActiveSection('electrical');
    setElectricalTab(tab);
  }

  const [darkMode, setDarkMode] = useState<boolean>(() => getInitialDarkMode());
  const [showPasswordModal, setShowPasswordModal] = useState(false);
  const [showSearch, setShowSearch] = useState(false);
  const [showBackup, setShowBackup] = useState(false);
  const [showAdminSettings, setShowAdminSettings] = useState(false);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  function handleToggleTheme() {
    const next = !darkMode;
    setDarkMode(next);
    saveTheme(next);
  }

  useEffect(() => {
    let cancelled = false;
    function handleHash() {
      hashPinSeqRef.current += 1;
      setDeepLinkError(null);
      const raw = window.location.hash.replace(/^#/, '');
      if (!raw) return;
      const eq = raw.indexOf('=');
      if (eq <= 0) return;
      const key = raw.slice(0, eq);
      let decoded: string;
      try {
        decoded = decodeURIComponent(raw.slice(eq + 1));
      } catch {
        return;
      }
      const id = decoded.trim();
      if (!id) return;
      if (key === 'panel') openPanel(id);
      else if (key === 'asset') openAsset(id);
      else if (key === 'project') openProject(id);
      else if (key === 'task') openMaintenance(id);
      else if (key === 'pin') {
        const seq = ++hashPinSeqRef.current;
        void getSystemPin(id)
          .then((pin) => {
            if (!cancelled && seq === hashPinSeqRef.current) {
              openFloor(pin.floor_id, null, null, pin.id);
            }
          })
          .catch((err) => {
            if (!cancelled && seq === hashPinSeqRef.current) {
              if (err instanceof ApiError && err.status === 404) {
                setDeepLinkError(`Linked system pin "${id}" was not found.`);
              } else if (err instanceof ApiError) {
                setDeepLinkError(err.message);
              } else {
                setDeepLinkError(`Could not open linked system pin "${id}".`);
              }
            }
          });
      }
    }
    handleHash();
    window.addEventListener('hashchange', handleHash);
    return () => {
      cancelled = true;
      window.removeEventListener('hashchange', handleHash);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    function handleKeyDown(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setShowSearch((prev) => !prev);
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, []);

  async function handleLogout() {
    try {
      await logout();
    } finally {
      onLoggedOut();
    }
  }

  const sectionItems: { key: SectionKey; label: string; icon: typeof Home }[] = [
    { key: 'overview', label: 'Overview', icon: LayoutDashboard },
    { key: 'maintenance', label: 'Maintenance', icon: CalendarCheck2 },
    { key: 'projects', label: 'Projects', icon: Hammer },
    { key: 'assets', label: 'Assets', icon: Box },
    { key: 'electrical', label: 'Electrical', icon: Zap },
  ];

  const assetItems: { key: AssetTabKey; label: string; icon: typeof Box }[] = [
    { key: 'assets', label: 'Appliances & Assets', icon: Box },
    { key: 'consumables', label: 'Consumables & Parts', icon: Package },
    { key: 'specs', label: 'Room Specs', icon: Palette },
    { key: 'documents', label: 'Documents', icon: FileText },
    { key: 'vendors', label: 'Vendors', icon: Users },
  ];

  const electricalItems: { key: ElectricalTabKey; label: string; icon: typeof Cpu }[] = [
    { key: 'panels', label: 'Panels', icon: Cpu },
    { key: 'floors', label: 'Floors', icon: Layers },
    { key: 'trace', label: 'Trace', icon: Route },
    { key: 'upgrades', label: 'Upgrades', icon: ArrowLeftRight },
  ];

  const isWideTrace = activeSection === 'electrical' && electricalTab === 'trace';

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 pb-20 lg:pb-0">
      <header className="no-print sticky top-0 z-30 border-b border-slate-200 bg-white/90 backdrop-blur-md dark:border-slate-800 dark:bg-slate-900/90">
        <div className="mx-auto flex h-14 max-w-7xl items-center justify-between gap-2 px-3 sm:px-4">
          <div className="flex shrink-0 items-center gap-2 sm:gap-3">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-amber-500/15 text-amber-600 ring-1 ring-amber-500/30 dark:text-amber-400">
              <Home className="h-4 w-4" />
            </div>
            <div className="flex items-baseline gap-2">
              <span className="whitespace-nowrap text-sm sm:text-base font-semibold tracking-tight">
                Home Ops
              </span>
              {version && (
                <span className="hidden xl:inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400">
                  <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                  v{version}
                </span>
              )}
            </div>
          </div>

          <nav className="hidden lg:flex shrink-0 items-center gap-1">
            {sectionItems.map((item) => {
              const Icon = item.icon;
              const active = activeSection === item.key;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => handleSelectSection(item.key)}
                  className={`flex whitespace-nowrap items-center gap-1.5 rounded-lg px-2.5 xl:px-3 py-1.5 text-xs font-medium transition ${
                    active
                      ? 'bg-amber-500/15 text-amber-700 dark:text-amber-400'
                      : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
                  }`}
                >
                  <Icon className="h-3.5 w-3.5 shrink-0" />
                  {item.label}
                </button>
              );
            })}
          </nav>

          <div className="flex shrink-0 items-center gap-1 sm:gap-2">
            <button
              type="button"
              onClick={() => setShowSearch(true)}
              className="hidden lg:inline-flex shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 px-2 py-1.5 xl:px-2.5 text-xs text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Search (Cmd/Ctrl+K)"
            >
              <Search className="h-3.5 w-3.5" />
              <span className="hidden xl:inline">Search</span>
              <kbd className="hidden xl:inline rounded-sm bg-slate-200 px-1 text-[10px] font-mono text-slate-600 dark:bg-slate-800 dark:text-slate-400">
                ⌘K
              </kbd>
            </button>

            {isViewer && (
              <span className="inline-flex shrink-0 whitespace-nowrap items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[10px] font-medium text-sky-700 dark:text-sky-300">
                View Only
              </span>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowAdminSettings(true)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Household, Notifications & Share Links"
                aria-label="Admin Settings"
              >
                <Settings className="h-4 w-4" />
              </button>
            )}

            {isAdmin && (
              <button
                type="button"
                onClick={() => setShowBackup(true)}
                className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
                title="Backup & Restore"
                aria-label="Backup & Restore"
              >
                <Archive className="h-4 w-4" />
              </button>
            )}

            <button
              type="button"
              onClick={handleToggleTheme}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              title="Toggle theme"
              aria-label="Toggle theme"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>

            <button
              type="button"
              onClick={() => setShowPasswordModal(true)}
              className="rounded-lg border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
              title={`Account (${username})`}
              aria-label="Change password"
            >
              <KeyRound className="h-4 w-4" />
            </button>

            <button
              type="button"
              onClick={handleLogout}
              title="Sign Out"
              aria-label="Sign Out"
              className="flex items-center gap-1.5 rounded-lg border border-slate-200 px-2 sm:px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              <LogOut className="h-3.5 w-3.5" />
              <span className="hidden sm:inline whitespace-nowrap">Sign Out</span>
            </button>
          </div>
        </div>

        {activeSection === 'assets' && (
          <div className="border-t border-slate-200/80 bg-slate-50/90 dark:border-slate-800/80 dark:bg-slate-950/60">
            <div className="mx-auto flex max-w-7xl items-center gap-1 overflow-x-auto px-3 py-1.5 sm:px-4">
              {assetItems.map((item) => {
                const Icon = item.icon;
                const active = assetTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleSelectAssetTab(item.key)}
                    className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'bg-white text-amber-700 shadow-xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-amber-400 dark:ring-slate-700'
                        : 'text-slate-600 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {activeSection === 'electrical' && (
          <div className="border-t border-slate-200/80 bg-slate-50/90 dark:border-slate-800/80 dark:bg-slate-950/60">
            <div className="mx-auto flex max-w-7xl items-center gap-1 overflow-x-auto px-3 py-1.5 sm:px-4">
              {electricalItems.map((item) => {
                const Icon = item.icon;
                const active = electricalTab === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    onClick={() => handleSelectElectricalTab(item.key)}
                    className={`flex shrink-0 items-center gap-1.5 rounded-lg px-2.5 py-1 text-xs font-medium transition ${
                      active
                        ? 'bg-white text-amber-700 shadow-xs ring-1 ring-slate-200 dark:bg-slate-800 dark:text-amber-400 dark:ring-slate-700'
                        : 'text-slate-600 hover:bg-slate-200/60 dark:text-slate-400 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <Icon className="h-3.5 w-3.5" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </header>

      <main className={`mx-auto px-4 py-6 ${isWideTrace ? 'max-w-[1680px]' : 'max-w-7xl'}`}>
        {deepLinkError && (
          <div
            role="alert"
            className="no-print mb-4 flex items-center justify-between gap-3 rounded-xl border border-red-500/30 bg-red-500/10 px-3.5 py-2 text-xs text-red-700 dark:text-red-300"
          >
            <span>{deepLinkError}</span>
            <button
              type="button"
              onClick={() => setDeepLinkError(null)}
              aria-label="Dismiss message"
              className="rounded p-0.5 hover:bg-red-500/15"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}
        {isViewer && (
          <div className="no-print mb-4 rounded-xl border border-sky-500/30 bg-sky-500/10 px-3.5 py-2 text-xs text-sky-800 dark:text-sky-200">
            Signed in as a read-only viewer. Editing and admin actions are restricted.
          </div>
        )}
        {activeSection === 'overview' && (
          <OverviewView
            key={`overview-${refreshNonce}`}
            readOnly={isViewer}
            onOpenMaintenance={openMaintenance}
            onOpenProject={openProject}
            onOpenAsset={openAsset}
            onOpenDocuments={() => openDocuments()}
            onOpenConsumables={() => openConsumables()}
            onOpenPanel={(panelId, accessoryId = null) => openPanel(panelId, null, accessoryId)}
            onOpenBreaker={(panelId, breakerId) => openPanel(panelId, breakerId, null)}
            onOpenElectrical={() => openElectrical('panels')}
          />
        )}

        {activeSection === 'maintenance' && (
          <MaintenanceView
            key={`maintenance-${refreshNonce}`}
            readOnly={isViewer}
            initialTaskId={maintenanceJump?.taskId ?? null}
            jumpNonce={maintenanceJump?.nonce ?? null}
            onJumpConsumed={handleMaintenanceJumpConsumed}
            onOpenPanel={(panelId) => openPanel(panelId, null, null)}
            onOpenFloor={(floorId, roomId = null) => openFloor(floorId, null, roomId)}
            onOpenAsset={(assetId) => openAsset(assetId)}
          />
        )}

        {activeSection === 'projects' && (
          <ProjectsView
            key={`projects-${refreshNonce}`}
            readOnly={isViewer}
            initialProjectId={projectJump?.projectId ?? null}
            jumpNonce={projectJump?.nonce ?? null}
            onJumpConsumed={handleProjectJumpConsumed}
            onOpenFloor={(floorId, roomId = null) => openFloor(floorId, null, roomId)}
            onOpenUpgrades={() => openElectrical('upgrades')}
          />
        )}

        {activeSection === 'assets' && assetTab === 'assets' && (
          <AssetsView
            key={`assets-${refreshNonce}`}
            readOnly={isViewer}
            initialAssetId={assetJump?.assetId ?? null}
            jumpNonce={assetJump?.nonce ?? null}
            onJumpConsumed={handleAssetJumpConsumed}
            onOpenFloor={(floorId, roomId = null) => openFloor(floorId, null, roomId)}
            onOpenPanel={(panelId) => openPanel(panelId, null, null)}
          />
        )}

        {activeSection === 'assets' && assetTab === 'specs' && (
          <RoomSpecsView
            key={`specs-${refreshNonce}-${specRoomJump?.nonce ?? 0}`}
            readOnly={isViewer}
            initialRoomId={specRoomJump?.roomId ?? null}
          />
        )}

        {activeSection === 'assets' && assetTab === 'documents' && (
          <DocumentsView
            key={`documents-${refreshNonce}`}
            readOnly={isViewer}
            initialDocumentId={documentJump?.documentId ?? null}
            jumpNonce={documentJump?.nonce ?? null}
            onJumpConsumed={handleDocumentJumpConsumed}
          />
        )}

        {activeSection === 'assets' && assetTab === 'consumables' && (
          <ConsumablesView
            key={`consumables-${refreshNonce}`}
            readOnly={isViewer}
            initialConsumableId={consumableJump?.consumableId ?? null}
            jumpNonce={consumableJump?.nonce ?? null}
            onJumpConsumed={handleConsumableJumpConsumed}
            onOpenAsset={(assetId) => openAsset(assetId)}
            onOpenMaintenance={(taskId) => openMaintenance(taskId)}
          />
        )}

        {activeSection === 'assets' && assetTab === 'vendors' && (
          <VendorsView
            key={`vendors-${refreshNonce}`}
            readOnly={isViewer}
            initialVendorId={vendorJump?.vendorId ?? null}
            jumpNonce={vendorJump?.nonce ?? null}
            onJumpConsumed={handleVendorJumpConsumed}
          />
        )}

        {activeSection === 'electrical' && electricalTab === 'panels' && (
          <PanelsView
            key={`panels-${refreshNonce}`}
            readOnly={isViewer}
            initialPanelId={panelJump?.panelId ?? null}
            initialSelectedBreakerId={panelJump?.breakerId ?? null}
            initialSelectedAccessoryId={panelJump?.accessoryId ?? null}
            jumpNonce={panelJump?.nonce ?? null}
            onJumpConsumed={handlePanelJumpConsumed}
          />
        )}

        {activeSection === 'electrical' && electricalTab === 'floors' && (
          <FloorsView
            key={`floors-${refreshNonce}`}
            forceReadOnly={isViewer}
            initialFloorId={floorJump?.floorId ?? null}
            initialSelectedFixtureId={floorJump?.fixtureId ?? null}
            initialSelectedRoomId={floorJump?.roomId ?? null}
            initialSelectedSystemPinId={floorJump?.systemPinId ?? null}
            jumpNonce={floorJump?.nonce ?? null}
            onJumpConsumed={handleFloorJumpConsumed}
            onOpenPanel={(panelId, breakerId = null) => openPanel(panelId, breakerId, null)}
            onOpenRoomSpecs={(roomId) => openRoomSpecs(roomId)}
            onOpenAsset={(assetId) => openAsset(assetId)}
          />
        )}

        {activeSection === 'electrical' && electricalTab === 'trace' && (
          <SplitTraceView
            key={`trace-${refreshNonce}`}
            readOnly={isViewer}
            initialPanelId={panelJump?.panelId ?? null}
            initialBreakerId={panelJump?.breakerId ?? null}
            initialFloorId={floorJump?.floorId ?? null}
            initialFixtureId={floorJump?.fixtureId ?? null}
            panelJumpNonce={panelJump?.nonce ?? null}
            floorJumpNonce={floorJump?.nonce ?? null}
            onPanelJumpConsumed={handlePanelJumpConsumed}
            onFloorJumpConsumed={handleFloorJumpConsumed}
          />
        )}

        {activeSection === 'electrical' && electricalTab === 'upgrades' && (
          <UpgradePlanner
            readOnly={isViewer}
            onMutatedLiveData={() => setRefreshNonce((n) => n + 1)}
          />
        )}
      </main>

      <nav className="no-print fixed inset-x-0 bottom-0 z-30 flex border-t border-slate-200 bg-white/95 backdrop-blur-md lg:hidden dark:border-slate-800 dark:bg-slate-900/95">
        {sectionItems.map((item) => {
          const Icon = item.icon;
          const active = activeSection === item.key;
          return (
            <button
              key={item.key}
              type="button"
              onClick={() => handleSelectSection(item.key)}
              className={`flex flex-1 flex-col items-center justify-center gap-1 py-2.5 text-[10px] font-medium ${
                active ? 'text-amber-700 dark:text-amber-400' : 'text-slate-600 dark:text-slate-400'
              }`}
            >
              <Icon className="h-4 w-4" />
              {item.label}
            </button>
          );
        })}
        <button
          type="button"
          onClick={() => setShowSearch(true)}
          className="flex flex-1 flex-col items-center justify-center gap-1 py-2.5 text-[10px] font-medium text-slate-600 dark:text-slate-400"
        >
          <Search className="h-4 w-4" />
          Search
        </button>
      </nav>

      {showSearch && (
        <SearchPalette
          onSelectPanel={openPanel}
          onSelectFloor={openFloor}
          onSelectSystemPin={(floorId, pinId) => openFloor(floorId, null, null, pinId)}
          onSelectMaintenance={(taskId) => openMaintenance(taskId)}
          onSelectProject={(projectId) => openProject(projectId)}
          onSelectAsset={(assetId) => openAsset(assetId)}
          onSelectRoomSpec={(roomId) => openRoomSpecs(roomId)}
          onSelectDocuments={(documentId) => openDocuments(documentId)}
          onSelectVendors={(vendorId) => openVendors(vendorId)}
          onSelectConsumables={(consumableId) => openConsumables(consumableId)}
          onClose={() => setShowSearch(false)}
        />
      )}

      {showBackup && isAdmin && (
        <BackupModal
          onRestored={() => setRefreshNonce((n) => n + 1)}
          onClose={() => setShowBackup(false)}
        />
      )}

      {showAdminSettings && isAdmin && (
        <AdminSettingsModal onClose={() => setShowAdminSettings(false)} />
      )}

      {showPasswordModal && (
        <ChangePasswordModal onClose={() => setShowPasswordModal(false)} />
      )}
    </div>
  );
}
