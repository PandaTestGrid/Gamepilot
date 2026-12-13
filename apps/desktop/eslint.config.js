import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import reactHooks from 'eslint-plugin-react-hooks';
import reactRefresh from 'eslint-plugin-react-refresh';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// CONVENTIONS §1 R6：features 之间**不得**直接 import 对方内部文件。
// 每个 feature 只放行自己（同 feature 的 `@/features/<自己>/...` 合法），跨 feature 一律报错。
// 跨 feature 共享：纯逻辑放 `src/lib/`，复合 UI 放 `src/components/`（无业务编排的共享件）
// 或 `src/layout/`（壳 / 布局 / 组合型 UI）。
// 2026-10 存量 29 处清零；2026-11 补齐 jev / policy（此前漏列，新 feature 的跨 feature import
// 会静默通过），并把训练 UI 抽到 components/training、AI 工作台移到 layout/ai-workspace。
// 规则按 feature 逐一 overrides —— ESLint 的 pattern 只能全局匹配，做不到「排除自己」。
const FEATURES = ['debug', 'device', 'events', 'graph', 'jev', 'library', 'policy', 'updater'];

const crossFeatureRules = FEATURES.map((feature) => ({
  files: [`src/features/${feature}/**/*.{ts,tsx}`],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['@/features/*', '@/features/*/**', `!@/features/${feature}`, `!@/features/${feature}/**`],
            message:
              'features 之间不要直接 import 内部文件（CONVENTIONS §1 R6）：纯逻辑提到 src/lib/，复合 UI 放 src/components/ 或 src/layout/。',
          },
        ],
      },
    ],
  },
}));

// components/ 是跨 feature 的共享 UI 层：只能向下依赖 lib/stores，不能反向依赖 features/layout，
// 否则会形成 features → components → features 的循环。
const componentRules = {
  files: ['src/components/**/*.{ts,tsx}'],
  rules: {
    'no-restricted-imports': [
      'error',
      {
        patterns: [
          {
            group: ['@/features/*', '@/features/*/**', '@/layout/*', '@/layout/*/**'],
            message:
              'components/ 是共享 UI 层，不能 import features/ 或 layout/（CONVENTIONS §1 R6）：数据/状态走 stores、纯逻辑走 lib。',
          },
        ],
      },
    ],
  },
};

const nativeDialogNames = new Set(['alert', 'confirm', 'prompt']);
const tauriDialogNames = new Set(['message', 'ask', 'confirm']);
const browserGlobals = new Set(['window', 'globalThis', 'self']);
const dialogModule = '@tauri-apps/plugin-dialog';

// 只检查调用，不检查成员读取/赋值，避免误伤 spyOn / mock；测试文件还会单独排除。
const noNativeDialogs = {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      browser: '不要调用原生 {{name}} 弹窗，请使用应用内对话框或 toast。',
      tauri: '不要使用 plugin-dialog 的 {{name}} 弹窗；open/save 文件选择器不受限制。',
    },
  },
  create(context) {
    const sourceCode = context.sourceCode;
    function binding(name, node) {
      let scope = sourceCode.getScope(node);
      while (scope) {
        const variable = scope.set.get(name);
        if (variable) return variable;
        scope = scope.upper;
      }
      return undefined;
    }
    function isGlobal(node) {
      return node.type === 'Identifier' && !binding(node.name, node)?.defs.length;
    }
    function unwrap(node) {
      while (
        ['ChainExpression', 'TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression'].includes(node.type)
      ) {
        node = node.expression;
      }
      return node;
    }
    function propertyName(node) {
      if (!node.computed) return node.property.name;
      if (node.property.type === 'Literal') return node.property.value;
      if (node.property.type === 'TemplateLiteral' && node.property.expressions.length === 0) {
        return node.property.quasis[0].value.cooked;
      }
      return undefined;
    }
    return {
      ImportDeclaration(node) {
        if (node.source.value !== dialogModule) return;
        for (const specifier of node.specifiers) {
          if (specifier.type !== 'ImportSpecifier' || specifier.importKind === 'type') continue;
          const name = specifier.imported.name ?? specifier.imported.value;
          if (node.importKind !== 'type' && tauriDialogNames.has(name)) {
            context.report({ node: specifier, messageId: 'tauri', data: { name } });
          }
        }
      },
      CallExpression(node) {
        const callee = unwrap(node.callee);
        if (isGlobal(callee) && nativeDialogNames.has(callee.name)) {
          context.report({ node, messageId: 'browser', data: { name: callee.name } });
          return;
        }
        if (callee.type !== 'MemberExpression') return;
        const object = unwrap(callee.object);
        const name = propertyName(callee);
        if (isGlobal(object) && browserGlobals.has(object.name) && nativeDialogNames.has(name)) {
          context.report({ node, messageId: 'browser', data: { name } });
        }
        // namespace import 仍允许 dialog.open/save，但不能绕过上述命名导入限制。
        if (object.type !== 'Identifier' || !tauriDialogNames.has(name)) return;
        const defs = binding(object.name, node)?.defs ?? [];
        if (
          defs.some(
            (def) =>
              def.type === 'ImportBinding' &&
              def.node.type === 'ImportNamespaceSpecifier' &&
              def.parent.source.value === dialogModule,
          )
        ) {
          context.report({ node, messageId: 'tauri', data: { name } });
        }
      },
    };
  },
};

const nativeDialogRules = {
  files: ['src/**/*.{js,jsx,mjs,cjs,ts,tsx,mts,cts}'],
  ignores: [
    '**/*.{test,spec}.{js,jsx,mjs,cjs,ts,tsx,mts,cts}',
    '**/{__tests__,__mocks__,test,tests}/**',
    'src/test-setup.*',
  ],
  plugins: { gamepilot: { rules: { 'no-native-dialogs': noNativeDialogs } } },
  rules: { 'gamepilot/no-native-dialogs': 'error' },
};

export default tseslint.config(
  { ignores: ['dist', 'coverage', 'src-tauri/target', 'src-tauri/gen'] },
  {
    files: ['**/*.{ts,tsx}'],
    extends: [js.configs.recommended, ...tseslint.configs.recommendedTypeChecked],
    languageOptions: {
      ecmaVersion: 2022,
      globals: { ...globals.browser },
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    plugins: {
      'react-hooks': reactHooks,
      'react-refresh': reactRefresh,
    },
    rules: {
      ...reactHooks.configs.recommended.rules,
      'react-refresh/only-export-components': ['warn', { allowConstantExport: true }],
      // 项目规范：不允许 any，必须用 unknown + 收窄（docs/CONVENTIONS.md §3）
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/consistent-type-imports': ['warn', { prefer: 'type-imports' }],
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_' }],
    },
  },
  ...crossFeatureRules,
  componentRules,
  nativeDialogRules,
  prettier,
);
