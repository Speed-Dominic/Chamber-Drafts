import React from 'react';

interface AdvocateBandIconProps {
  className?: string;
  animated?: boolean;
  showFrame?: boolean;
}

/**
 * Crisp black-and-white Indian Advocate's Band emblem:
 * A formal black judicial collar background framing the two-tongued white advocate's band.
 */
export const AdvocateBandIcon: React.FC<AdvocateBandIconProps> = ({
  className = 'w-9 h-9',
  animated = false,
  showFrame = true,
}) => {
  return (
    <svg
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className={className}
      role="img"
      aria-label="Advocate's Band Emblem"
    >
      {showFrame && (
        <>
          {/* Pure black judicial robe/badge field */}
          <rect x="2" y="2" width="60" height="60" rx="14" fill="#090A0D" />
          {/* Subtle crisp monochrome outer hairline so it stays sharp on AMOLED black */}
          <rect
            x="2.75"
            y="2.75"
            width="58.5"
            height="58.5"
            rx="13.25"
            stroke="#FFFFFF"
            strokeOpacity="0.22"
            strokeWidth="1.5"
          />
          {/* Subtle robe lapel V-framing in charcoal */}
          <path
            d="M11 10 L32 34 L53 10"
            stroke="#222733"
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        </>
      )}

      {/* White collar neckband yoke */}
      <g className={animated ? 'chamber-intro-collar' : undefined}>
        <path
          d="M17 14 C22 11.5, 42 11.5, 47 14 L45 20.5 C40 19, 24 19, 19 20.5 Z"
          fill="#FFFFFF"
        />
        {/* Subtle collar seam */}
        <path
          d="M19.5 19.5 C24.5 18.2, 39.5 18.2, 44.5 19.5"
          stroke="#CBD5E1"
          strokeWidth="1"
          strokeLinecap="round"
        />
      </g>

      {/* Left white advocate band strip */}
      <g className={animated ? 'chamber-intro-band-left' : undefined}>
        <path
          d="M20.5 20 L30.2 20 L30.2 51.5 L20.5 48.2 Z"
          fill="#FFFFFF"
        />
        {/* Crisp vertical center pleat */}
        <line
          x1="25.3"
          y1="21.5"
          x2="25.3"
          y2="46.5"
          stroke="#CBD5E1"
          strokeWidth="0.9"
          strokeLinecap="round"
        />
      </g>

      {/* Right white advocate band strip */}
      <g className={animated ? 'chamber-intro-band-right' : undefined}>
        <path
          d="M33.8 20 L43.5 20 L43.5 48.2 L33.8 51.5 Z"
          fill="#FFFFFF"
        />
        {/* Crisp vertical center pleat */}
        <line
          x1="38.7"
          y1="21.5"
          x2="38.7"
          y2="46.5"
          stroke="#CBD5E1"
          strokeWidth="0.9"
          strokeLinecap="round"
        />
      </g>

      {/* Collar knot / center tie bridge */}
      <rect
        x="28.5"
        y="17.2"
        width="7"
        height="4.4"
        rx="1.2"
        fill="#FFFFFF"
        stroke="#090A0D"
        strokeWidth="0.9"
        className={animated ? 'chamber-intro-collar' : undefined}
      />
    </svg>
  );
};
