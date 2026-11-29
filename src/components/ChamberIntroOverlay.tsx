import React, { useEffect, useState } from 'react';
import { AdvocateBandIcon } from './AdvocateBandIcon';

interface ChamberIntroOverlayProps {
  vaultReady: boolean;
}

export const ChamberIntroOverlay: React.FC<ChamberIntroOverlayProps> = ({ vaultReady }) => {
  const [phase, setPhase] = useState<'enter' | 'exit' | 'done'>(() => {
    if (typeof window === 'undefined') return 'done';
    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') return 'done';
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      return 'done';
    }
    return 'enter';
  });

  useEffect(() => {
    if (phase !== 'enter' || !vaultReady) return;

    const exitTimer = window.setTimeout(() => {
      setPhase('exit');
    }, 1050);

    return () => window.clearTimeout(exitTimer);
  }, [phase, vaultReady]);

  useEffect(() => {
    if (phase !== 'exit') return;
    const doneTimer = window.setTimeout(() => {
      setPhase('done');
    }, 340);
    return () => window.clearTimeout(doneTimer);
  }, [phase]);

  useEffect(() => {
    if (phase === 'done') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'Enter' || e.key === ' ') {
        setPhase('exit');
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [phase]);

  if (phase === 'done') return null;

  return (
    <div
      data-testid="chamber-intro-overlay"
      onClick={() => setPhase('exit')}
      role="presentation"
      className={`fixed inset-0 z-[100] bg-[#050608] text-white flex items-center justify-center p-6 select-none cursor-pointer transition-all duration-300 ease-[cubic-bezier(0.16,1,0.3,1)] ${
        phase === 'exit' ? 'opacity-0 scale-[1.015] pointer-events-none' : 'opacity-100 scale-100'
      }`}
    >
      <div className="flex flex-col items-center text-center max-w-md w-full">
        <div className="chamber-intro-emblem mb-5">
          <AdvocateBandIcon className="w-20 h-20 shadow-2xl" animated />
        </div>

        <div className="chamber-intro-rule w-16 h-px bg-white/40 mb-4 origin-center" />

        <h1 className="chamber-intro-title font-serif-legal text-3xl sm:text-4xl font-bold tracking-[0.14em] text-white">
          CHAMBER DRAFT
        </h1>

        <p className="chamber-intro-subtitle mt-2 text-xs tracking-wider text-slate-400">
          High Court of Madhya Pradesh · Legal Drafting Chamber
        </p>

        <p className="mt-6 text-[11px] text-slate-500">
          {vaultReady ? 'Click anywhere to enter' : 'Opening Local Chamber Vault...'}
        </p>
      </div>
    </div>
  );
};
