import { useState, type ClipboardEvent } from 'react';

import { clipboardImageFile, MAX_CLIPBOARD_IMAGE_BYTES, readFileAsDataUrl } from '@/lib/ai/clipboard-image';
import { fetchFrameDataUrl } from '@/lib/rpc';
import { useDeviceStore } from '@/stores/device.store';
import { useToastStore } from '@/stores/toast.store';

/** Owns the single image slot shared by device capture and clipboard paste. */
export function useScreenshotAttachment(focusInput: () => void) {
  const [screenshot, setScreenshot] = useState<string | null>(null);
  const [capturingScreenshot, setCapturingScreenshot] = useState(false);
  const report = (message: string): void => { useToastStore.getState().push(message, undefined, 'error'); };

  const attach = async (read: () => Promise<string | null>, failure: string): Promise<void> => {
    setCapturingScreenshot(true);
    try {
      const image = await read();
      if (!image) {
        report('当前没有可用的设备画面');
        return;
      }
      setScreenshot(image);
      focusInput();
    } catch (error) {
      report(`${failure}：${error instanceof Error ? error.message : String(error)}`);
    } finally {
      setCapturingScreenshot(false);
    }
  };

  const captureScreenshot = (): void => {
    if (capturingScreenshot) return;
    const deviceId = useDeviceStore.getState().activeId;
    if (!deviceId) {
      report('当前没有设备画面可截图');
      return;
    }
    void attach(() => fetchFrameDataUrl(deviceId), '截图失败');
  };

  const handlePaste = (event: ClipboardEvent<HTMLTextAreaElement>): void => {
    const file = clipboardImageFile(event.clipboardData);
    if (!file) return;
    event.preventDefault();
    if (capturingScreenshot) return;
    if (file.size > MAX_CLIPBOARD_IMAGE_BYTES) {
      report('粘贴的图片过大（最多 16 MB）');
      return;
    }
    void attach(() => readFileAsDataUrl(file), '读取粘贴截图失败');
  };

  return { screenshot, capturingScreenshot, clearScreenshot: () => setScreenshot(null), captureScreenshot, handlePaste };
}
