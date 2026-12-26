import type { Database } from "bun:sqlite";
/** 库比代码新：那是旧代码在打开新库，清表会毁掉较新版本的数据，只抛错。 */
export declare function openSchema(db: Database, path: string): void;
//# sourceMappingURL=store-schema.d.ts.map