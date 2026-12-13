/** The compact scan's visible stitched image is also a display-receipt sink. */
import { usePreviewDisplay } from './use-preview-display';

interface CompactScanImageProps {
  readonly image: string;
  readonly scanId?: string;
  readonly placed?: number;
  readonly onDisplayed?: (id: string, placed: number) => void;
}

export function CompactScanImage({ image, scanId, placed, onDisplayed }: CompactScanImageProps) {
  const display = usePreviewDisplay(image, scanId, placed, onDisplayed);
  return <img {...display} src={image} alt="采集拼接预览" className="max-h-full max-w-full object-contain" />;
}
