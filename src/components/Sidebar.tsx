import React, { useState } from 'react';
import {
  BookOpen,
  ClipboardList,
  Cpu,
  FileCheck2,
  FileCode2,
  FolderOpen,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Moon,
  Scale,
  ScrollText,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { AuthSessionState, NavSection, SecuritySettings } from '../types/legal';
import { AdvocateBandIcon } from './AdvocateBandIcon';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  isOnline: boolean;
  aiConfigured: boolean;
  settings: SecuritySettings;
  sessionState?: AuthSessionState | null;
  onLogout?: () => Promise<void>;
  onLockChamber: () => void;
  onToggleTheme: () => void;
  onOpenCustomize: (tab: 'theme' | 'ai') => void;
  counts: {
    cases: number;
    drafts: number;
    templates: number;
    documents: number;
    mentionMemos?: number;
  };
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Chamber Dashboard', icon: LayoutDashboard },
  { id: 'studio', label: 'Drafting Studio', icon: ScrollText },
  { id: 'mention_memo', label: 'Mention Memo', icon: ClipboardList },
  { id: 'proceedings', label: 'Proceeding Library', icon: Scale },
  { id: 'templates', label: 'Master Template Library', icon: FileCode2 },
  { id: 'documents', label: 'Document Centre', icon: FolderOpen },
  { id: 'knowledge', label: 'Legal Knowledge Base', icon: BookOpen },
  { id: 'vault', label: 'Vault & Security', icon: ShieldCheck },
];

export const Sidebar: React.FC<SidebarProps> = ({
  activeSection,
  onSelectSection,
  isOnline,
  aiConfigured,
  settings,
  sessionState,
  onLogout,
  onLockChamber,
  onToggleTheme,
  onOpenCustomize,
  counts,
}) => {
  const isAmoled = settings.theme === 'amoled';
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const currentUser = sessionState?.currentUser;
  const isAdmin = !currentUser || currentUser.role === 'admin';

  const handleNavClick = (section: NavSection) => {
    onSelectSection(section);
    setMobileMenuOpen(false);
  };

  return (
    <>
      {/* Mobile Compact Header Bar (< lg) */}
      <div className="lg:hidden bg-[#0A1628] dark:bg-black text-slate-100 px-4 py-3 border-b border-[#182B49] dark:border-[#1A202C] flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5 min-w-0">
          <AdvocateBandIcon className="w-8 h-8 shrink-0" />
          <div className="min-w-0">
            <div className="font-serif-legal text-base font-bold tracking-wide text-white whitespace-nowrap">
              CHAMBER DRAFT
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              M.P. High Court &amp; District Courts
            </div>
          </div>
        </div>

        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          aria-expanded={mobileMenuOpen}
          aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
          className="p-2 rounded-lg bg-[#132644] dark:bg-[#0D1119] border border-[#243E67] dark:border-[#232B3A] text-slate-200 shrink-0"
        >
          {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
        </button>
      </div>

      <aside
        className={`${
          mobileMenuOpen ? 'flex' : 'hidden'
        } lg:flex w-full lg:w-[272px] shrink-0 bg-[#0A1628] dark:bg-black text-slate-100 flex-col border-b lg:border-b-0 lg:border-r border-[#182B49] dark:border-[#1A202C] lg:min-h-screen select-none transition-colors`}
      >
        {/* Chamber Brand Wordmark (Desktop) */}
        <div className="hidden lg:block px-5 py-6 border-b border-[#182B49] dark:border-[#1A202C]">
          <div className="flex items-center gap-3">
            <AdvocateBandIcon className="w-9 h-9 shrink-0" />
            <div className="min-w-0">
              <h1 className="font-serif-legal text-lg font-bold tracking-wide text-white whitespace-nowrap">
                CHAMBER DRAFT
              </h1>
              <p className="text-[11px] text-slate-400 truncate">
                M.P. High Court &amp; District Courts
              </p>
            </div>
          </div>
        </div>

        {/* Primary Navigation */}
        <nav className="flex-1 px-3 py-4 lg:py-5 space-y-1" aria-label="Chamber Navigation">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = activeSection === item.id;
            let countNum: number | undefined;
            if (item.id === 'templates') countNum = counts.templates;
            if (item.id === 'documents') countNum = counts.documents;
            if (item.id === 'mention_memo' && (counts.mentionMemos ?? 0) > 0) {
              countNum = counts.mentionMemos;
            }

            return (
              <button
                key={item.id}
                type="button"
                onClick={() => handleNavClick(item.id)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-[13.5px] font-medium transition-colors text-left focus-visible:outline-2 focus-visible:outline-[#C59B43] ${
                isActive
                  ? 'bg-[#132644] dark:bg-[#0D1119] text-[#E6C885] border border-[#C59B43]/35 dark:border-[#C59B43]/45'
                  : 'text-slate-300 hover:text-white hover:bg-[#102038] dark:hover:bg-[#0B0E14] border border-transparent'
              }`}
            >
              <span className="flex items-center gap-2.5 min-w-0">
                <Icon
                  className={`w-4 h-4 shrink-0 ${
                    isActive ? 'text-[#D4AE5D]' : 'text-slate-400'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {countNum !== undefined && (
                <span className="text-xs font-mono-tabular text-slate-400 shrink-0">
                  {countNum}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Customization & AI API Quick Controls */}
      <div className="px-3 pb-3 space-y-1.5">
        <div className="grid grid-cols-2 gap-1.5">
          <button
            type="button"
            onClick={onToggleTheme}
            title={isAmoled ? 'Switch to Parchment Light' : 'Switch to AMOLED Black'}
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium bg-[#102038] dark:bg-[#0B0E14] hover:bg-[#162C4D] dark:hover:bg-[#121824] border border-[#1E3458] dark:border-[#1E2533] text-slate-200 transition-colors whitespace-nowrap"
          >
            {isAmoled ? (
              <>
                <Sun className="w-3.5 h-3.5 text-[#D4AE5D]" />
                <span>Light</span>
              </>
            ) : (
              <>
                <Moon className="w-3.5 h-3.5 text-[#D4AE5D]" />
                <span>AMOLED</span>
              </>
            )}
          </button>

          <button
            type="button"
            onClick={() => onOpenCustomize('theme')}
            title="Workspace Display & Preferences"
            className="flex items-center justify-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium bg-[#102038] dark:bg-[#0B0E14] hover:bg-[#162C4D] dark:hover:bg-[#121824] border border-[#1E3458] dark:border-[#1E2533] text-slate-200 transition-colors whitespace-nowrap"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#D4AE5D]" />
            <span>Customize</span>
          </button>
        </div>

        {isAdmin && (
        <button
          type="button"
          onClick={() => onOpenCustomize('ai')}
          className="w-full flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium bg-[#102038] dark:bg-[#0B0E14] hover:bg-[#162C4D] dark:hover:bg-[#121824] border border-[#1E3458] dark:border-[#1E2533] text-slate-200 transition-colors"
        >
          <span className="flex items-center gap-2 min-w-0">
            <Cpu className="w-3.5 h-3.5 text-[#D4AE5D] shrink-0" />
            <span className="truncate">AI API Setup</span>
          </span>
          <span
            className={`text-[11px] font-medium shrink-0 ${
              aiConfigured ? 'text-emerald-400' : 'text-amber-300'
            }`}
          >
            {aiConfigured ? 'Active' : 'Setup'}
          </span>
        </button>
        )}
      </div>

      {/* Local-First Storage & Connectivity Summary */}
      <div className="px-4 py-4 border-t border-[#182B49] dark:border-[#1A202C] space-y-3 text-xs">
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2">
            {sessionState?.networkHostingEnabled ? (
              <Server className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : isOnline ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            <span>
              {sessionState?.networkHostingEnabled
                ? 'Central Server Hosting Active'
                : isOnline
                  ? 'Local + Server Ready'
                  : 'Offline Chamber Mode'}
            </span>
          </span>
        </div>

        <div className="text-[11px] text-slate-400 leading-relaxed">
          <div className="flex items-center justify-between">
            <span>Local Matters</span>
            <span className="font-mono-tabular text-slate-200">{counts.cases}</span>
          </div>
          <div className="flex items-center justify-between mt-1">
            <span>Saved Drafts</span>
            <span className="font-mono-tabular text-slate-200">{counts.drafts}</span>
          </div>
        </div>

        <div className="pt-2 border-t border-[#182B49] dark:border-[#1A202C] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-white truncate">
              {currentUser && !sessionState?.standaloneLocalMode
                ? `${currentUser.displayName} (${currentUser.role})`
                : settings.advocateName}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {sessionState?.currentDevice && !sessionState?.standaloneLocalMode
                ? `${sessionState.currentDevice.deviceName}`
                : settings.chamberLocation}
            </div>
          </div>
          {sessionState && !sessionState.standaloneLocalMode && onLogout ? (
            <button
              type="button"
              onClick={() => void onLogout()}
              title="Sign Out of Chamber Draft"
              className="p-2 rounded-lg bg-[#132644] dark:bg-[#0D1119] hover:bg-[#1B3359] dark:hover:bg-[#151B28] text-slate-200 border border-[#243E67] dark:border-[#232B3A] transition-colors shrink-0"
            >
              <LogOut className="w-3.5 h-3.5" />
            </button>
          ) : settings.lockEnabled ? (
            <button
              type="button"
              onClick={onLockChamber}
              title="Lock Chamber Vault"
              className="p-2 rounded-lg bg-[#132644] dark:bg-[#0D1119] hover:bg-[#1B3359] dark:hover:bg-[#151B28] text-[#D4AE5D] border border-[#243E67] dark:border-[#232B3A] transition-colors shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelectSection('vault')}
              title="Vault & Network Access Settings"
              className="p-2 rounded-lg bg-[#132644] dark:bg-[#0D1119] hover:bg-[#1B3359] dark:hover:bg-[#151B28] text-slate-300 border border-[#243E67] dark:border-[#232B3A] transition-colors shrink-0"
            >
              <FileCheck2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </aside>
    </>
  );
};
