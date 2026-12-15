import React from 'react';
import { formatSpeed } from '../utils/formatBytes';

interface SpeedGraphProps {
  speedHistory: number[]; // Array of speeds in bytes per second
  currentSpeed: number;
  averageSpeed?: number;
}

export const SpeedGraph: React.FC<SpeedGraphProps> = ({
  speedHistory,
  currentSpeed,
  averageSpeed,
}) => {
  const width = 320;
  const height = 56;

  const data = speedHistory.length < 2 ? [0, currentSpeed] : speedHistory;
  const rawPeak = Math.max(...data, currentSpeed);
  const scaleMax = Math.max(rawPeak, 1024 * 1024); // at least 1 MB/s scale

  const points = data.map((val, idx) => {
    const x = (idx / (data.length - 1)) * width;
    const y = height - (val / scaleMax) * (height - 8) - 4;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });

  const pointsString = points.join(' ');
  const areaPointsString = `0,${height} ${pointsString} ${width},${height}`;

  return (
    <div className="w-full bg-slate-50/90 dark:bg-slate-800/60 border border-slate-200/70 dark:border-slate-700/60 rounded-2xl p-3 my-3">
      <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 mb-2 font-medium">
        <span>Live Throughput</span>
        <div className="flex items-center space-x-3 font-mono">
          {averageSpeed !== undefined && averageSpeed > 0 && (
            <span>
              Avg: <strong className="text-slate-700 dark:text-slate-200">{formatSpeed(averageSpeed)}</strong>
            </span>
          )}
          <span>
            Peak: <strong className="text-brand-600 dark:text-brand-400">{formatSpeed(rawPeak)}</strong>
          </span>
        </div>
      </div>

      <div className="relative h-14 w-full overflow-hidden">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          className="w-full h-full overflow-visible"
          preserveAspectRatio="none"
        >
          <defs>
            <linearGradient id="speedGradient" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0c90e7" stopOpacity="0.35" />
              <stop offset="100%" stopColor="#0c90e7" stopOpacity="0.0" />
            </linearGradient>
          </defs>

          <polygon points={areaPointsString} fill="url(#speedGradient)" />

          <polyline
            fill="none"
            stroke="#0c90e7"
            strokeWidth="2.2"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={pointsString}
          />

          {data.length > 0 && (
            <circle
              cx={width}
              cy={height - (currentSpeed / scaleMax) * (height - 8) - 4}
              r="3.5"
              fill="#0c90e7"
              className="animate-pulse"
            />
          )}
        </svg>
      </div>
    </div>
  );
};
