// SPDX-License-Identifier: Apache-2.0

import {Box} from '@mui/material';
import {useTheme} from '@mui/material/styles';
import {useEffect, useRef, useState} from 'react';
import {
  normalizeHeading,
  signedHeadingDelta,
} from '../../../components/maps/heading';

interface CompassDialProps {
  /** Current bearing in degrees (0 = North, clockwise), or null while waiting. */
  bearingDeg: number | null;
  /** Diameter in pixels. Defaults to 148 for live capture. */
  size?: number;
  /** Animate rotation smoothly (true for live capture, false for static status). */
  animated?: boolean;
}

const TICK_ANGLES = Array.from({length: 24}, (_, i) => i * 15);

/**
 * Simple SVG compass rose with a rotating bearing needle.
 * Tracks cumulative rotation so crossing 359° -> 1° animates along the shortest arc.
 */
export const CompassDial = ({
  bearingDeg,
  size = 148,
  animated = true,
}: CompassDialProps) => {
  const theme = useTheme();
  const prevBearingRef = useRef<number | null>(bearingDeg);
  const [continuousAngle, setContinuousAngle] = useState<number>(
    bearingDeg ?? 0
  );

  useEffect(() => {
    if (bearingDeg === null) {
      return;
    }
    if (prevBearingRef.current === null) {
      prevBearingRef.current = bearingDeg;
      setContinuousAngle(bearingDeg);
      return;
    }
    const delta = signedHeadingDelta(prevBearingRef.current, bearingDeg);
    prevBearingRef.current = bearingDeg;
    setContinuousAngle(prev => prev + delta);
  }, [bearingDeg]);

  const isCompact = size < 80;
  const displayAngle = animated ? continuousAngle : (bearingDeg ?? 0);

  return (
    <Box
      role="img"
      aria-label={
        bearingDeg === null
          ? 'Compass waiting for bearing'
          : `Compass pointing to ${Math.round(bearingDeg)} degrees`
      }
      sx={{
        width: size,
        height: size,
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 120 120"
        style={{display: 'block'}}
      >
        {/* Outer bezel */}
        <circle
          cx="60"
          cy="60"
          r="55"
          fill={theme.palette.background.paper}
          stroke={theme.palette.divider}
          strokeWidth={isCompact ? 3 : 2}
        />

        {/* Degree tick marks */}
        {!isCompact &&
          TICK_ANGLES.map(angle => {
            const isMajor = angle % 90 === 0;
            const isMinorMajor = angle % 45 === 0;
            const outerR = 52;
            const innerR = isMajor ? 43 : isMinorMajor ? 46 : 49;
            return (
              <line
                key={angle}
                x1="60"
                y1={60 - outerR}
                x2="60"
                y2={60 - innerR}
                stroke={
                  isMajor
                    ? theme.palette.text.primary
                    : theme.palette.text.disabled
                }
                strokeWidth={isMajor ? 2 : 1}
                transform={`rotate(${angle} 60 60)`}
              />
            );
          })}

        {/* Cardinal labels */}
        {!isCompact && (
          <>
            <text
              x="60"
              y="26"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="11"
              fontWeight="700"
              fill={theme.palette.error.main}
            >
              N
            </text>
            <text
              x="95"
              y="60"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="10"
              fontWeight="600"
              fill={theme.palette.text.secondary}
            >
              E
            </text>
            <text
              x="60"
              y="95"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="10"
              fontWeight="600"
              fill={theme.palette.text.secondary}
            >
              S
            </text>
            <text
              x="25"
              y="60"
              textAnchor="middle"
              dominantBaseline="central"
              fontSize="10"
              fontWeight="600"
              fill={theme.palette.text.secondary}
            >
              W
            </text>
          </>
        )}

        {/* Rotating needle */}
        <g
          style={{
            transform: `rotate(${displayAngle}deg)`,
            transformOrigin: '60px 60px',
            transition: animated ? 'transform 120ms ease-out' : undefined,
            opacity: bearingDeg === null ? 0.35 : 1,
          }}
        >
          {/* North pointer */}
          <polygon points="60,18 66,60 54,60" fill={theme.palette.error.main} />
          {/* South tail */}
          <polygon points="60,102 66,60 54,60" fill={theme.palette.grey[400]} />
          {/* Center pivot */}
          <circle
            cx="60"
            cy="60"
            r="5"
            fill={theme.palette.background.paper}
            stroke={theme.palette.text.primary}
            strokeWidth="2"
          />
        </g>
      </svg>
    </Box>
  );
};

interface BearingDirectionArrowProps {
  /** Bearing in degrees clockwise from screen-up (0° = North / up). */
  bearingDeg: number;
  /** Icon diameter in pixels. Defaults to 20. */
  size?: number;
}

/**
 * Simple inline directional arrow where screen-up represents North (0°).
 */
export const BearingDirectionArrow = ({
  bearingDeg,
  size = 20,
}: BearingDirectionArrowProps) => {
  const theme = useTheme();
  const angle = normalizeHeading(bearingDeg);

  return (
    <Box
      component="span"
      aria-hidden="true"
      data-testid="bearing-direction-arrow"
      data-bearing={angle}
      sx={{
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        width: size,
        height: size,
        flexShrink: 0,
      }}
    >
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        style={{
          display: 'block',
          transform: `rotate(${angle}deg)`,
        }}
      >
        <path
          d="M12 2L19 20L12 16L5 20L12 2Z"
          fill={theme.palette.primary.main}
        />
      </svg>
    </Box>
  );
};
