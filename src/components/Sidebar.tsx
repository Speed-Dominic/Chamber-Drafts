import React from 'react';
import {
  BookOpen,
  FileCheck2,
  FileCode2,
  FolderOpen,
  LayoutDashboard,
  Lock,
  Scale,
  ScrollText,
  ShieldCheck,
  Wifi,
  WifiOff,
} from 'lucide-react';
import { NavSection, SecuritySettings } from '../types/legal';

interface SidebarProps {
  activeSection: NavSection;
  onSelectSection: (section: NavSection) => void;
  isOnline: boolean;
  settings: SecuritySettings;
  onLockChamber: () => void;
  counts: {
    cases: number;
    drafts: number;
    templates: number;
    documents: number;
  };
}

const NAV_ITEMS: Array<{
  id: NavSection;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Chamber Dashboard', icon: LayoutDashboard },
  { id: 'studio', label: 'Drafting Studio', icon: ScrollText },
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
  settings,
  onLockChamber,
  counts,
}) => {
  return (
    <aside className="w-64 shrink-0 bg-[#0A1628] text-slate-100 flex flex-col border-r border-[#182B49] min-h-screen select-none">
      {/* Chamber Brand Wordmark */}
      <div className="px-6 py-6 border-b border-[#182B49]">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-md bg-[#132644] border border-[#C59B43]/50 flex items-center justify-center shrink-0">
            <Scale className="w-5 h-5 text-[#D4AE5D]" />
          </div>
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
      <nav className="flex-1 px-3 py-5 space-y-1" aria-label="Chamber Navigation">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          let countNum: number | undefined;
          if (item.id === 'templates') countNum = counts.templates;
          if (item.id === 'documents') countNum = counts.documents;

          return (
            <button
              key={item.id}
              type="button"
              onClick={() => onSelectSection(item.id)}
              className={`w-full flex items-center justify-between gap-2.5 px-3.5 py-2.5 rounded-md text-sm font-medium transition-colors text-left focus-visible:outline-2 focus-visible:outline-[#C59B43] ${
                isActive
                  ? 'bg-[#132644] text-[#E6C885] border border-[#C59B43]/35'
                  : 'text-slate-300 hover:text-white hover:bg-[#102038] border border-transparent'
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

      {/* Local-First Storage & Connectivity Summary */}
      <div className="px-4 py-4 border-t border-[#182B49] space-y-3 text-xs">
        <div className="flex items-center justify-between text-slate-300">
          <span className="flex items-center gap-2">
            {isOnline ? (
              <Wifi className="w-3.5 h-3.5 text-emerald-400 shrink-0" />
            ) : (
              <WifiOff className="w-3.5 h-3.5 text-amber-400 shrink-0" />
            )}
            <span>{isOnline ? 'Local + Cloud AI Ready' : 'Offline Chamber Mode'}</span>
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

        <div className="pt-2 border-t border-[#182B49] flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-xs font-medium text-white truncate">
              {settings.advocateName}
            </div>
            <div className="text-[11px] text-slate-400 truncate">
              {settings.chamberLocation}
            </div>
          </div>
          {settings.lockEnabled ? (
            <button
              type="button"
              onClick={onLockChamber}
              title="Lock Chamber Vault"
              className="p-2 rounded-md bg-[#132644] hover:bg-[#1B3359] text-[#D4AE5D] border border-[#243E67] transition-colors shrink-0"
            >
              <Lock className="w-3.5 h-3.5" />
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onSelectSection('vault')}
              title="Configure Chamber Password"
              className="p-2 rounded-md bg-[#132644] hover:bg-[#1B3359] text-slate-300 border border-[#243E67] transition-colors shrink-0"
            >
              <FileCheck2 className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      </div>
    </aside>
  );
};
