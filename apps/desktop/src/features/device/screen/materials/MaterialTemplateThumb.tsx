import { ScanText } from 'lucide-react';
import type { ReactNode } from 'react';

import { TemplateThumb } from '@/layout/shell/TemplateThumb';
import type { RecognizerView } from '@/types';

export function MaterialTemplateThumb({ item }: { readonly item: RecognizerView }): ReactNode {
  const thumbnail = <TemplateThumb label={item.label} />;
  return item.type === 'ocr' ? (
    <span className="relative inline-flex shrink-0" title={`OCR 识别器：读「${item.text ?? ''}」`}>
      {thumbnail}
      <ScanText className="absolute -right-0.5 -bottom-0.5 size-3 rounded-[2px] bg-panel p-[1px] text-brand" />
    </span>
  ) : thumbnail;
}
