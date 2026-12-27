import type { ExtensionUiNode } from '@/lib/rpc/extensions';

function* nodes(node: ExtensionUiNode): Iterable<ExtensionUiNode> {
  yield node;
  if ('children' in node) for (const child of node.children) yield* nodes(child);
}

/** Inspect host-declared controls, never run selectors or script in an extension. */
export function panelButtons(ui: ExtensionUiNode) {
  return [...nodes(ui)].filter((node) => node.type === 'button');
}

export function checkPanel(ui: ExtensionUiNode, expectedText: string, expectImage: boolean) {
  const visible = [...nodes(ui)];
  const text = !expectedText ? undefined : visible.some((node) => {
    if (node.type === 'text') return node.text.includes(expectedText);
    if (node.type === 'section') return node.title.includes(expectedText);
    if (node.type === 'list') return node.items.some((item) =>
      item.text.includes(expectedText) || item.detail?.includes(expectedText));
    return false;
  });
  const imageNode = !expectImage ? undefined : visible.some((node) => node.type === 'image' && Boolean(node.src.trim()));
  if (text === undefined && imageNode === undefined) return undefined;
  return { passed: text !== false && imageNode !== false, text, imageNode };
}

function appearance(node: ExtensionUiNode): unknown {
  switch (node.type) {
    case 'stack':
    case 'row':
      return [node.type, node.children.map(appearance)];
    case 'section':
      return [node.type, node.title, node.children.map(appearance)];
    case 'button':
      return [node.type, node.label, node.disabled === true, node.variant ?? 'secondary'];
    case 'list':
      return [node.type, node.items.map(({ text, detail, action }) => [text, detail ?? '', Boolean(action)])];
    case 'form':
      return [node.type, node.submitLabel, node.fields];
    default:
      return node;
  }
}

export function panelLooksChanged(before: ExtensionUiNode, after: ExtensionUiNode): boolean {
  return JSON.stringify(appearance(before)) !== JSON.stringify(appearance(after));
}
