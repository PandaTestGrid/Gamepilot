export async function pickDirectoryResult(
  _title?: string,
): Promise<{ kind: 'unavailable'; reason: string }> {
  return { kind: 'unavailable', reason: 'WebView 视图不支持目录选择' };
}
