import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useNativeFileDrop, type NativeFileDropHandlers } from '@/lib/use-native-file-drop';
import { ExtensionDropZone } from './ExtensionDropZone';

vi.mock('@/lib/use-native-file-drop', () => ({ useNativeFileDrop: vi.fn() }));

function handlersOf(): NativeFileDropHandlers {
  const calls = vi.mocked(useNativeFileDrop).mock.calls;
  return calls[calls.length - 1]![1];
}

beforeEach(() => vi.clearAllMocks());

describe('ExtensionDropZone', () => {
  it('accepts the first ZIP path and rejects non-ZIP drops', () => {
    const onZip = vi.fn();
    const onReject = vi.fn();
    render(
      <ExtensionDropZone onZip={onZip} onReject={onReject}>
        <span>内容</span>
      </ExtensionDropZone>,
    );
    act(() => handlersOf().onDrop(['/tmp/readme.txt', '/tmp/happyperf.zip']));
    expect(onZip).toHaveBeenCalledWith('/tmp/happyperf.zip');
    expect(onReject).not.toHaveBeenCalled();
    act(() => handlersOf().onDrop(['/tmp/readme.txt']));
    expect(onReject).toHaveBeenCalledWith('只支持 ZIP 安装包');
  });

  it('shows the drop hint only while dragging and clears it on leave', () => {
    render(
      <ExtensionDropZone onZip={vi.fn()} onReject={vi.fn()}>
        <span>内容</span>
      </ExtensionDropZone>,
    );
    expect(screen.queryByText('松开安装扩展')).toBeNull();
    act(() => handlersOf().onEnter());
    expect(screen.getByText('松开安装扩展')).toBeInTheDocument();
    act(() => handlersOf().onLeave());
    expect(screen.queryByText('松开安装扩展')).toBeNull();
  });
});
