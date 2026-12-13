import { type Box, canvasRectToPixels } from '@/lib/flow/canvas';
import { useNavigationStore } from '@/stores/navigation.store';

/** Display-only capture bounds; follows the actual contained device image. */
export function CaptureRoiOverlay({ deviceId, imageBox }: { deviceId: string; imageBox: Box | null }) {
  const overlay = useNavigationStore((state) => state.captureOverlay);
  const picking = useNavigationStore((state) => state.roiPickActive);
  if (!overlay || overlay.deviceId !== deviceId || !imageBox || picking) return null;
  const rect = canvasRectToPixels(imageBox, overlay.roi);
  if (!rect) return null;
  return <div aria-label="采集选区" className="pointer-events-none absolute z-20 border border-white" style={rect} />;
}
