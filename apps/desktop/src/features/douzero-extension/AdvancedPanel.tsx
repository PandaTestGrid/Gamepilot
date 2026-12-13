/** 「更多设置」：识别模型 / 阈值。平时折叠，不占地方。 */
import type { ReactNode } from 'react';

import { RecognizerSettingsSection } from './RecognizerSettings';
import { recognizerOf } from './recognizer-settings';
import type { ExtensionSdk } from './sdk';
import type { useAssistant } from './use-assistant';

export function AdvancedPanel({
  sdk,
  assistant,
}: {
  sdk: ExtensionSdk;
  assistant: ReturnType<typeof useAssistant>;
}): ReactNode {
  return (
    <details className="douzero-advanced">
      <summary>更多设置</summary>
      <div className="douzero-advanced-body">
        <RecognizerSettingsSection
          sdk={sdk}
          value={recognizerOf(assistant.settings)}
          onChange={assistant.setRecognizer}
        />
      </div>
    </details>
  );
}
