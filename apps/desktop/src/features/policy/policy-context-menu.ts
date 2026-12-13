/**
 * 策略节点右键菜单的纯逻辑：根据节点/剪贴板/折叠状态算出菜单项。
 *
 * 渲染交给 `PolicyContextMenu.tsx`；这里只决定「有哪些项、哪些置灰、为什么置灰」，
 * 方便单测覆盖结构不允许的分支。
 */
import { canAcceptChild, POLICY_NODE_GROUPS, policyNodeDisplayLabel } from '@/lib/policy/policy-meta';
import { findPolicyNode } from '@/lib/policy/policy-model';
import type { PolicyDoc } from '@/lib/policy/types';

export interface PolicyMenuItem {
  readonly key: string;
  readonly label: string;
  /** 悬停提示：置灰原因 / 类型说明 */
  readonly hint?: string;
  readonly danger?: boolean;
  readonly disabled?: boolean;
  /** 在这一项之前画一条分隔线（按左栏分组列类型用） */
  readonly divider?: boolean;
  readonly submenu?: readonly PolicyMenuItem[];
  readonly onSelect?: () => void;
}

export interface PolicyMenuHandlers {
  readonly addChild: (type: string) => void;
  readonly copy: () => void;
  readonly paste: () => void;
  readonly toggleCollapse: () => void;
  readonly remove: () => void;
}

export interface PolicyMenuContext {
  readonly doc: PolicyDoc;
  readonly nodeId: string;
  readonly clipboardAvailable: boolean;
  readonly collapsed: boolean;
  /** 运行/保存中不弹菜单（画布本身也会拦） */
  readonly locked?: boolean;
}

/** 节点菜单；节点不存在或锁定时返回空菜单（画布据此不渲染）。 */
export function buildPolicyNodeMenu(
  context: PolicyMenuContext,
  handlers: PolicyMenuHandlers,
): PolicyMenuItem[] {
  if (context.locked) {
    return [];
  }
  const node = findPolicyNode(context.doc, context.nodeId);
  if (!node) {
    return [];
  }
  const label = policyNodeDisplayLabel(node);
  const canAdd = canAcceptChild(node.type, node.children.length);
  const items: PolicyMenuItem[] = [];

  if (canAdd) {
    const submenu: PolicyMenuItem[] = POLICY_NODE_GROUPS.flatMap((group, groupIndex) =>
      group.items.map((item, itemIndex) => ({
        key: `add-${item.type}`,
        label: item.label,
        hint: item.hint,
        divider: groupIndex > 0 && itemIndex === 0,
        onSelect: () => handlers.addChild(item.type),
      })),
    );
    items.push({ key: 'add', label: '添加子节点', submenu });
  } else {
    items.push({
      key: 'add',
      label: '添加子节点',
      disabled: true,
      hint: `「${label}」不能再加子节点`,
    });
  }

  items.push({ key: 'copy', label: '复制', onSelect: handlers.copy });

  const pasteReason = !context.clipboardAvailable
    ? '剪贴板为空'
    : canAdd
      ? null
      : `「${label}」不能再加子节点`;
  items.push({
    key: 'paste',
    label: '粘贴',
    disabled: Boolean(pasteReason),
    hint: pasteReason ?? undefined,
    onSelect: handlers.paste,
  });

  if (node.children.length === 0) {
    items.push({ key: 'collapse', label: '折叠子树', disabled: true, hint: '没有子节点' });
  } else {
    items.push({
      key: 'collapse',
      label: context.collapsed ? '展开子树' : '折叠子树',
      onSelect: handlers.toggleCollapse,
    });
  }

  // 根节点是整棵树的入口：只允许换类型/模板，不允许删除
  if (context.doc.root?.id === node.id) {
    items.push({ key: 'delete', label: '删除节点', danger: true, disabled: true, hint: '根节点不能删除' });
  } else {
    items.push({ key: 'delete', label: '删除节点', danger: true, onSelect: handlers.remove });
  }
  return items;
}
