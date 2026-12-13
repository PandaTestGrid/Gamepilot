import type { AvoidanceConfig } from '@/lib/rpc/avoidance-types';
export function AvoidanceOverlay({ config: c, width, height, showRoi = true, showMask = true }: { config: AvoidanceConfig; width: number; height: number; showRoi?: boolean; showMask?: boolean }) {
  return <svg className="pointer-events-none absolute inset-0 size-full" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="xMidYMid meet" aria-label="检测区及角色屏蔽区">
    {showRoi && <polygon points={`${width * .25},${height * c.roiTop} ${width * .75},${height * c.roiTop} ${width},${height * c.roiBottom} 0,${height * c.roiBottom}`} fill="cyan" fillOpacity={.06} stroke="cyan" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
    {showMask && c.maskEnabled !== false ? <rect x={width * c.maskLeft} y={height * c.maskTop} width={Math.max(0, width * (c.maskRight - c.maskLeft))} height={Math.max(0, height * (c.maskBottom - c.maskTop))} fill="orange" fillOpacity={.15} stroke="orange" strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" /> : null}
  </svg>;
}
