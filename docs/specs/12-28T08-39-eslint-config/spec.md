<!-- change-id: 12-28T08-39-eslint-config created: 2026-12-28T08:39:31.943+08:00 -->

# 12-28T08-39-eslint-config

## 需求
本仓没有 eslint 配置。参考 `/Users/xmli/me/code/my.clock/eslint.config.js` 与 `/Users/xmli/me/code/teacher/eslint.config.js`，提取公共可用的规则与配置，给本仓加 eslint 配置，并接入门禁。

## 背景与发现
- `AGENTS.md` §11 描述的 eslint 规则（`explicit-member-accessibility`、`naming-convention`、禁止业务 interface 等）在本仓实际未落地：没有 `eslint.config.js`，也没有 eslint 相关依赖与 `lint` 脚本。
- 本项目 `typescript` 是 7.0.2（native 版），没有 JS 编译器 API。`typescript-eslint@8.77.0` 在加载时检查到 `typescript` 版本 ≥ 7 直接抛错 `typescript-eslint does not support TS 7.0`（见 typescript-eslint issue 10940，TS ≥7.1 才可能有原生支持）。这是 typescript-eslint 的版本闸，不是 ESLint 本身排斥 TS。
- 官方方案（TypeScript 7.0 发布博客「Running Side-by-Side with TypeScript 6.0」）：把 `typescript` 用 npm alias 指向 `@typescript/typescript6`（提供 `tsc6` 可执行与 6.0 JS API，给 typescript-eslint 解 peer 依赖）；TypeScript 7 用另一个 alias（建议名 `@typescript/native`）提供 `tsc` 可执行，`bunx tsc` 仍然跑 TS7。
- 2026-12-28 调研「能不能统一升到高版本」：不行。npm 上 `typescript` 已到 7.1.2（7.1 提供新的 JS API），但 `typescript-eslint` 最新正式版 8.77.0 与 canary 8.77.1-alpha.25 都在加载时无条件拒绝 `versionMajor >= 7`（实测 7.1.2 同样报错）。issue 10940 虽已关，仍挂着 57 个阻塞子任务。所以 lint 侧的 6.0 API 依赖暂时无法去掉。
- 两个版本并存的原因：TS 7 (native) 是项目编译器（`tsc`），无 `createSourceFile` 等 6.0 风格 API；`scripts/gen-models.ts` 生成器与 typescript-eslint 都需要 6.0 JS API，所以要各留一份。

## 范围
- `package.json` devDependencies 增加：`eslint`、`@eslint/js`、`typescript-eslint`、`eslint-plugin-sonarjs`、`eslint-plugin-simple-import-sort`。
- `package.json` devDependencies 的 typescript 别名按官方方案切换：`"typescript": "npm:@typescript/typescript6@^6.0.2"`、`"@typescript/native": "npm:typescript@7.1.2"`（顺手把项目编译器从 7.0.2 升到 7.1.2，人类 2026-12-28 指示）。现有 `typescript-6` 别名（`scripts/gen-models.ts` 使用）保持可用。
- 新增根 `eslint.config.js`。
- 规则：两份配置的共同部分 + teacher 的 `sonarjs`、`simple-import-sort`、`no-unused-vars`。
  - 共同部分：`curly`、`brace-style`、`padding-line-between-statements`、`explicit-member-accessibility`、`naming-convention`（类成员，private 必须 `_` 前缀，private static readonly 豁免）、`no-restricted-syntax`（业务类实例字段必须 private、禁止带数据属性的 interface、禁止 useEffect 系列）、`js.configs.recommended`、`tseslint.configs.recommended`、`eqeqeq`。
  - 不取各仓专属规则：teacher 的通用 hooks 导入限制（React 相关）、my.clock 的 android/web 路径。
  - 测试与 examples 路径按 my.clock 做法豁免 `naming-convention` 与字段可见性（`no-restricted-syntax` 只留 useEffect 禁令）。
  - ignores：`node_modules`、`dist`、`coverage`、`logs`、`reports`、`.worktree`、`.stryker`、`.stryker-tmp`、`**/*.generated.ts`。
- 修复全仓存量违规（初始试跑约 136 error / 144 warning，多数可 --fix）。
- `package.json` scripts 增加 `"lint": "eslint ."`；`gates` 与 `gates:fast` 各接入 `bun run lint`。

## 验收
1. `bun install` 之后 `node_modules/.bin/tsc --version` 为 7.1.2，`bunx tsc --noEmit` 通过（项目编译器仍是 TS7，version 升到 7.1.2）。
2. `bun run lint` 通过，0 error 0 warning。
3. `bun run gates` 通过（包含新接的 lint 步）。

## 不做
- 不改 `examples/honox-app` 自己的配置与依赖安装方式。
- 不引入 prettier / 格式化工具（`format:check` 不在本次范围）。
- 不改 `AGENTS.md`。
