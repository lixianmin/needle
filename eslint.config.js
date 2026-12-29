import js from "@eslint/js";
import simpleImportSort from "eslint-plugin-simple-import-sort";
import sonarjs from "eslint-plugin-sonarjs";
import tseslint from "typescript-eslint";

const EFFECT_HOOK_PATTERN = "/^(useEffect|useLayoutEffect|useInsertionEffect)$/";

/** 类成员相关的 selector：字段、方法、访问器、构造器参数属性。 */
const CLASS_MEMBER_SELECTORS = [
  "classProperty",
  "classMethod",
  "classicAccessor",
  "autoAccessor",
  "parameterProperty",
];

const useEffectRestrictions = [
  {
    selector: `ImportSpecifier[imported.name=${EFFECT_HOOK_PATTERN}]`,
    message: "业务代码禁止使用 useEffect 系列 hook。",
  },
  {
    selector: `CallExpression[callee.name=${EFFECT_HOOK_PATTERN}]`,
    message: "业务代码禁止使用 useEffect 系列 hook。",
  },
  {
    selector: `MemberExpression[property.name=${EFFECT_HOOK_PATTERN}]`,
    message: "业务代码禁止使用 useEffect 系列 hook。",
  },
];

const behaviorClassBody =
  "ClassBody:matches(:has(MethodDefinition:not([kind='constructor'])), :has(TSAbstractMethodDefinition), :has(PropertyDefinition > ArrowFunctionExpression), :has(PropertyDefinition > FunctionExpression)) ";

const businessRestrictions = [
  {
    // static readonly 常量与无行为方法的 POD 数据类豁免；有方法（含箭头函数字段/抽象方法）的类实例字段必须 private。
    selector: `${behaviorClassBody}> PropertyDefinition:not([accessibility='private']):not([static=true][readonly=true])`,
    message: "实例字段必须为 private，以 _ 前缀命名并通过 getter 对外访问。",
  },
  {
    selector: "AccessorProperty:not([accessibility='private']):not([static=true][readonly=true])",
    message: "实例字段必须为 private，以 _ 前缀命名并通过 getter 对外访问。",
  },
  {
    selector: "TSParameterProperty:not([accessibility='private'])",
    message: "实例字段必须为 private，以 _ 前缀命名并通过 getter 对外访问。",
  },
  {
    selector: "TSAbstractPropertyDefinition:not([accessibility='private'])",
    message: "实例字段必须为 private，以 _ 前缀命名并通过 getter 对外访问。",
  },
  {
    selector: "TSAbstractAccessorProperty:not([accessibility='private'])",
    message: "实例字段必须为 private，以 _ 前缀命名并通过 getter 对外访问。",
  },
  {
    // 同时含方法签名与数据字段的 interface 是业务契约，按 AGENTS.md §11.2 一律用 class。
    selector:
      "TSInterfaceDeclaration:has(TSInterfaceBody > TSMethodSignature):has(TSInterfaceBody > TSPropertySignature)",
    message: "带数据成员的混合业务契约禁止用 interface，请改用 class；纯方法能力接口与 DTO 不受限。",
  },
  {
    // extends 继承来的字段算数据成员：子接口一旦声明方法，就是混合契约。
    selector: "TSInterfaceDeclaration:has(TSInterfaceHeritage):has(TSInterfaceBody > TSMethodSignature)",
    message: "通过 extends 继承字段且声明方法的业务契约禁止用 interface，请改用 class；能力型纯方法接口与 DTO 不受限。",
  },
  {
    // 用 type 字面量别名替代 interface 也是同一种绕过。
    selector:
      "TSTypeAliasDeclaration:has(TSTypeLiteral > TSMethodSignature):has(TSTypeLiteral > TSPropertySignature)",
    message: "带数据成员的混合业务契约禁止用 type 字面量别名，请改用 class；纯方法能力接口与 DTO 不受限。",
  },
];

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/coverage/**",
      "**/logs/**",
      "**/reports/**",
      "**/.worktree/**",
      "**/.stryker/**",
      "**/.stryker-tmp/**",
      "**/.tmp-gen/**",
      "**/*.generated.ts",
      // teacher 评测脚手架归档副本：import 指向 teacher 的 app/core，不参与本仓 lint。
      "**/docs/archive/teacher-eval/**",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  sonarjs.configs.recommended,
  {
    files: ["**/*.mjs"],
    languageOptions: {
      globals: {
        Bun: "readonly",
        URL: "readonly",
        console: "readonly",
        fetch: "readonly",
        process: "readonly",
      },
    },
  },
  {
    files: ["**/*.ts", "**/*.mjs"],
    plugins: { "simple-import-sort": simpleImportSort },
    rules: {
      "simple-import-sort/imports": "warn",
      "simple-import-sort/exports": "warn",
      curly: ["error", "all"],
      eqeqeq: ["error", "always"],
      "brace-style": ["error", "1tbs", { allowSingleLine: false }],
      "padding-line-between-statements": [
        "error",
        { blankLine: "always", prev: "block-like", next: "*" },
      ],
      "sonarjs/cognitive-complexity": ["error", 35],
      "sonarjs/prefer-specific-assertions": "off",
      "sonarjs/no-os-command-from-path": "off",
      "sonarjs/publicly-writable-directories": "off",
      "sonarjs/pseudo-random": "off",
      "sonarjs/no-nested-conditional": "off",
      "sonarjs/no-nested-template-literals": "off",
      "sonarjs/parameterized-tests": "off",
      "sonarjs/slow-regex": "warn",
      "sonarjs/super-linear-regex": "warn",
      "sonarjs/regex-complexity": "warn",
    },
  },
  {
    files: ["**/*.ts"],
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      // AGENTS.md §11：成员必须显式标注 public / private / protected。
      "@typescript-eslint/explicit-member-accessibility": [
        "error",
        {
          accessibility: "explicit",
          overrides: {
            constructors: "explicit",
            methods: "explicit",
            accessors: "explicit",
            properties: "explicit",
            parameterProperties: "explicit",
          },
        },
      ],
      // AGENTS.md §11：private 成员必须 `_` 前缀，public 成员不加。
      // selector 收窄到类成员：`memberLike` 会把对象字面量 / 类型里的名字也算进来
      // （DB 列名 `book_id`、HTTP 头 `content-type`、环境变量键这类外来名字改不得）。
      "@typescript-eslint/naming-convention": [
        "error",
        // AGENTS.md §11 的 static 常量豁免：`MAX_RETRIES` / `_CACHE` 这类常量大写，不按 camelCase 判。
        // 规则按 modifier 位权降序排 config（不是按数组顺序），所以常量要两条：
        // private 的位权 32 压过 static|readonly 的 6，不带 private 的那条到不了 `private static readonly`。
        {
          selector: CLASS_MEMBER_SELECTORS,
          modifiers: ["private", "static", "readonly"],
          format: null,
          leadingUnderscore: "allow",
        },
        {
          selector: CLASS_MEMBER_SELECTORS,
          modifiers: ["static", "readonly"],
          format: null,
          leadingUnderscore: "allow",
        },
        {
          selector: CLASS_MEMBER_SELECTORS,
          format: ["camelCase"],
          leadingUnderscore: "forbid",
        },
        {
          selector: CLASS_MEMBER_SELECTORS,
          modifiers: ["private"],
          format: ["camelCase"],
          leadingUnderscore: "require",
        },
      ],
      "no-restricted-syntax": [
        "error",
        ...businessRestrictions,
        ...useEffectRestrictions,
      ],
    },
  },
  {
    // 测试与 examples 豁免命名与字段可见性规则；测试替身常用 public 字段。
    files: [
      "**/test/**/*.ts",
      "test/**/*.ts",
      "**/*.test.ts",
      "examples/**/*.ts",
    ],
    rules: {
      "@typescript-eslint/naming-convention": "off",
      "no-restricted-syntax": ["error", ...useEffectRestrictions],
    },
  },
);
