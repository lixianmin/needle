/**
 * model class → pi-schema JSON Schema 生成器。
 *
 * 用法：bun scripts/gen-models.ts <model 文件...>
 *
 * 手写的 class 是唯一真值；生成物（`*.generated.ts`）提交进仓库，pre-commit 重建。
 * 生成物里带一条漂移断言：class 改了没重新生成，`tsc` 会直接报错。
 *
 * 支持的字段类型：标量、`T[]` / `Array<T>`、同文件与跨文件 class 嵌套、`?` 可选。
 * 其余（方法 / getter / 装饰器 / 泛型 / 任意联合 / 递归）一律报错，不静默降级——
 * 悄悄生成一个 `unknown()` 比生成失败危险得多。
 *
 * 解析器用 `typescript-6`（npm 别名 typescript@6）：项目编译器是 7.0（native）,
 * 它不提供 `createSourceFile` 这类 AST API。
 */
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import ts from "typescript-6";

const SCALARS: Partial<Record<ts.SyntaxKind, string>> = {
  [ts.SyntaxKind.NumberKeyword]: "num()",
  [ts.SyntaxKind.StringKeyword]: "str()",
  [ts.SyntaxKind.BooleanKeyword]: "bool()",
};

/** 生成物里已经占用的标识符：model 类不能同名，否则产物里重复声明。 */
const RESERVED_NAMES = new Set([
  "arr",
  "bool",
  "num",
  "obj",
  "opt",
  "str",
  "Static",
  "Equals",
  "Assert",
  "registerModel",
]);

interface Model {
  name: string;
  file: string;
  source: ts.SourceFile;
  decl: ts.ClassDeclaration;
  deps: string[];
}

function die(message: string): never {
  throw new GenError(message);
}

class GenError extends Error {}

function isEmpty(value: string | undefined): boolean {
  return value === undefined || value === "";
}

/** 数组 / 可选 / 联合先剥掉，剩下的如果是 model 引用就把名字报出来。 */
function classOfField(node: ts.TypeNode, models: Map<string, Model>, where: string): string | undefined {
  if (ts.isArrayTypeNode(node)) {
    return classOfField(node.elementType, models, where);
  }

  if (ts.isUnionTypeNode(node)) {
    const rest = node.types.filter((type) => type.kind !== ts.SyntaxKind.UndefinedKeyword);
    if (rest.length !== 1) {
      die(`${where}：不支持的联合类型 ${node.getText()}`);
    }

    return classOfField(rest[0] as ts.TypeNode, models, where);
  }

  if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText();
    if (name === "Array") {
      const arg = node.typeArguments?.[0];
      if (arg === undefined) {
        die(`${where}：Array<T> 缺少类型参数`);
      }

      return classOfField(arg, models, where);
    }

    if (name === "Date") {
      die(`${where}：不支持 Date——JSON 里它是字符串，模型请写 string`);
    }

    if (!models.has(name)) {
      die(`${where}：引用了未知类型 ${name}（只认已声明的 model class）`);
    }

    return name;
  }

  return undefined;
}

function typeExpr(node: ts.TypeNode, models: Map<string, Model>, where: string): string {
  const scalar = SCALARS[node.kind];
  if (scalar !== undefined) {
    return scalar;
  }

  if (ts.isArrayTypeNode(node)) {
    return `arr(${typeExpr(node.elementType, models, where)})`;
  }

  if (ts.isUnionTypeNode(node)) {
    const rest = node.types.filter((type) => type.kind !== ts.SyntaxKind.UndefinedKeyword);
    if (rest.length !== 1) {
      die(`${where}：不支持的联合类型 ${node.getText()}`);
    }

    return typeExpr(rest[0] as ts.TypeNode, models, where);
  }

  if (ts.isTypeReferenceNode(node)) {
    const name = node.typeName.getText();
    if (name === "Array") {
      const arg = node.typeArguments?.[0];
      if (arg === undefined) {
        die(`${where}：Array<T> 缺少类型参数`);
      }

      return `arr(${typeExpr(arg, models, where)})`;
    }

    if (name === "Date") {
      return die(`${where}：不支持 Date——JSON 里它是字符串，模型请写 string`);
    }

    return `${name}Schema`;
  }

  return die(`${where}：不支持的类型 ${node.getText()}`);
}

function collect(files: readonly string[]): Map<string, Model> {
  const models = new Map<string, Model>();
  for (const file of files) {
    // 通配会把生成物自己也扫进来（`beans/*.ts`），跳过它。
    if (file.endsWith(".generated.ts")) {
      continue;
    }

    let text: string;
    try {
      text = readFileSync(file, "utf8");
    } catch (error) {
      die(`读不到 ${file}：${error instanceof Error ? error.message : String(error)}`);
    }

    const source = ts.createSourceFile(file, text, ts.ScriptTarget.ES2022, true);
    for (const statement of source.statements) {
      if (!ts.isClassDeclaration(statement) || statement.name === undefined) {
        continue;
      }

      const name = statement.name.getText();
      const modifiers = ts.getModifiers(statement) ?? [];
      if (!modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        die(
          `${basename(file)}：model class ${name} 必须 export（生成物要按名字 import；不想被生成就挪出 beans 目录）`,
        );
      }

      if (statement.typeParameters !== undefined) {
        die(`${basename(file)}：model class ${name} 不支持泛型`);
      }

      if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.DefaultKeyword)) {
        die(`${basename(file)}：model class ${name} 用 export class，不要 export default（生成物按名字 import）`);
      }

      if (RESERVED_NAMES.has(name)) {
        die(`${basename(file)}：model class 不能叫 ${name}（与生成物里的标识符冲突）`);
      }

      if (name.endsWith("Schema")) {
        die(`${basename(file)}：model class ${name} 不能以 Schema 结尾（生成物要拼 ${name}Schema，会和别的 model 撞名）`);
      }

      if (models.has(name)) {
        die(`模型重名：${name}（${models.get(name)?.file} 与 ${file}）`);
      }

      models.set(name, { name, file, source, decl: statement, deps: [] });
    }
  }

  if (models.size === 0) {
    die("没有找到任何 model class");
  }

  return models;
}

function validate(models: Map<string, Model>): void {
  for (const model of models.values()) {
    for (const member of model.decl.members) {
      if (!ts.isPropertyDeclaration(member)) {
        die(`${model.name}：只支持字段声明，${member.getText()} 不支持`);
      }

      if (
        member.name.kind === ts.SyntaxKind.PrivateIdentifier ||
        ts.isComputedPropertyName(member.name)
      ) {
        die(`${model.name}.${member.name.getText()}：不支持 #private / 计算属性名`);
      }

      const modifiers = ts.getModifiers(member) ?? [];
      if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.StaticKeyword)) {
        die(`${model.name}.${member.name.getText()}：不支持 static 字段`);
      }

      if (
        modifiers.some(
          (modifier) =>
            modifier.kind === ts.SyntaxKind.PrivateKeyword ||
            modifier.kind === ts.SyntaxKind.ProtectedKeyword,
        )
      ) {
        die(`${model.name}.${member.name.getText()}：不支持 private / protected 字段`);
      }

      // readonly 会让漂移断言永远为 false（`Static<>` 出来的是可变属性，
      // `Equals` 对修饰符敏感），所以宁可在这里报错，也不生成一个编不过的文件。
      if (modifiers.some((modifier) => modifier.kind === ts.SyntaxKind.ReadonlyKeyword)) {
        die(`${model.name}.${member.name.getText()}：不支持 readonly 字段`);
      }

      if (ts.canHaveDecorators(member) && (ts.getDecorators(member) ?? []).length > 0) {
        die(`${model.name}.${member.name.getText()}：不支持装饰器`);
      }

      if (member.type === undefined) {
        die(`${model.name}.${member.name.getText()}：字段必须有类型标注（写成 ids = [] 读不到类型）`);
      }

      const line = model.source.getLineAndCharacterOfPosition(member.getStart()).line + 1;
      const where = `${basename(model.file)}:${line} ${model.name}.${member.name.getText()}`;
      // `T | undefined` 与 `T?` 在漂移断言里不等价（一个是必填、一个是可选），
      // 所以只接受 `?`，别生成一个编不过的产物。
      if (
        member.questionToken === undefined &&
        ts.isUnionTypeNode(member.type) &&
        member.type.types.some((type) => type.kind === ts.SyntaxKind.UndefinedKeyword)
      ) {
        die(`${where}：写 ${member.name.getText()}?: T，不要 T | undefined（两者在漂移断言里不等价）`);
      }

      typeExpr(member.type, models, where);
      const dep = classOfField(member.type, models, where);
      if (dep !== undefined) {
        model.deps.push(dep);
      }
    }
  }
}

/** 递归结构要手写 schema（`recursive()`），这里只认无环图。 */
function assertAcyclic(models: Map<string, Model>): void {
  const done = new Set<string>();
  const visit = (name: string, stack: string[]): void => {
    if (stack.includes(name)) {
      die(`循环引用：${[...stack, name].join(" → ")}（递归结构要手写 schema）`);
    }

    if (done.has(name)) {
      return;
    }

    for (const dep of models.get(name)?.deps ?? []) {
      visit(dep, [...stack, name]);
    }

    done.add(name);
  };

  for (const name of models.keys()) {
    visit(name, []);
  }
}

/** 依赖在前：同文件的 `const` 有 TDZ，顺序错了模块初始化就炸。 */
function orderedFor(models: readonly Model[], file: string): Model[] {
  const ordered: Model[] = [];
  const done = new Set<string>();
  const emit = (model: Model): void => {
    if (done.has(model.name)) {
      return;
    }

    for (const dep of model.deps) {
      const depModel = models.find((candidate) => candidate.name === dep);
      if (depModel !== undefined && depModel.file === file) {
        emit(depModel);
      }
    }

    done.add(model.name);
    ordered.push(model);
  };

  for (const model of models) {
    if (model.file === file) {
      emit(model);
    }
  }

  return ordered;
}

function render(file: string, ordered: readonly Model[], all: readonly Model[]): string {
  const foreign = new Map<string, string>();
  for (const model of ordered) {
    for (const dep of model.deps) {
      const depModel = all.find((candidate) => candidate.name === dep);
      if (depModel !== undefined && depModel.file !== file) {
        const target = resolve(dirname(depModel.file), `${basename(depModel.file, ".ts")}.generated.js`);
        // Windows 的 relative() 用反斜杠，而 import 说明符必须用正斜杠。
        const specifier = relative(dirname(file), target).split(sep).join("/");
        foreign.set(dep, specifier.startsWith(".") ? specifier : `./${specifier}`);
      }
    }
  }

  const fields = ordered.map((model) => {
    const lines = model.decl.members.filter(ts.isPropertyDeclaration).map((member) => {
      const optional = member.questionToken !== undefined;
      const expr = typeExpr(member.type as ts.TypeNode, new Map(all.map((m) => [m.name, m])), model.name);
      const name = member.name.getText();
      return `  ${name}: ${optional ? `opt(${expr})` : expr},`;
    });
    return `export const ${model.name}Schema = obj({\n${lines.join("\n")}\n});`;
  });

  const imports = [...foreign.entries()]
    .map(([name, target]) => `import { ${name}Schema } from "${target}";`)
    .join("\n");

  const registrations = ordered
    .map((model) => `registerModel("${model.name}", ${model.name}Schema);`)
    .join("\n");

  return `// 由 scripts/gen-models.ts 生成，勿手改。
import { arr, bool, num, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { registerModel } from "@needle/honox";
import type { ${ordered.map((model) => model.name).join(", ")} } from "./${basename(file).replace(/\.ts$/, ".js")}";
${isEmpty(imports) ? "" : `${imports}\n`}
${fields.join("\n\n")}

// 漂移断言：class 改了没重新生成，tsc 会在这里报错。
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;
${ordered.map((model) => `export type _${model.name}InSync = Assert<Equals<Static<typeof ${model.name}Schema>, ${model.name}>>;`).join("\n")}

// 按类名注册，路由那边 modelSchema(Model) 查得到。
${registrations}
`;
}

/**
 * 删掉「源文件已经没了」的生成物。
 *
 * 生成器只按本次输入写文件，从不删旧的：把 `bots.ts` 改名成 `robot.ts` 之后，
 * `bots.generated.ts` 会一直留在目录里，内容还 import 已删除的 `./bots.js`，
 * 而 pre-commit 的 `git add <dir>` 只增不减，坏文件就这样进了 commit。
 *
 * 只删**源文件不存在**的生成物：源文件还在、只是这次没传进来时不动它。
 */
function removeOrphans(files: readonly string[]): string[] {
  const dirs = new Set(files.map((file) => dirname(resolve(file))));
  const removed: string[] = [];
  for (const dir of dirs) {
    for (const entry of readdirSync(dir)) {
      if (!entry.endsWith(".generated.ts")) {
        continue;
      }

      const source = join(dir, `${entry.slice(0, -".generated.ts".length)}.ts`);
      if (existsSync(source)) {
        continue;
      }

      rmSync(join(dir, entry));
      removed.push(entry);
    }
  }

  return removed;
}

function main(files: readonly string[]): void {
  const models = collect(files);
  validate(models);
  assertAcyclic(models);
  const all = [...models.values()];
  for (const file of new Set(all.map((model) => model.file))) {
    const ordered = orderedFor(all, file);
    writeFileSync(resolve(dirname(file), `${basename(file, ".ts")}.generated.ts`), render(file, ordered, all));
  }

  for (const orphan of removeOrphans(files)) {
    console.log(`删除孤儿生成物：${orphan}`);
  }
}

try {
  const files = process.argv.slice(2);
  if (files.length === 0) {
    die("用法：bun scripts/gen-models.ts <model 文件...>");
  }

  main(files);
} catch (error) {
  if (error instanceof GenError) {
    console.error(`gen-models: ${error.message}`);
    process.exitCode = 1;
  } else {
    throw error;
  }
}
