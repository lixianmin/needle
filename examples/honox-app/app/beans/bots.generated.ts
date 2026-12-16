// 由 scripts/gen-models.ts 生成，勿手改。
import { arr, bool, num, obj, opt, str, type Static } from "@earendil-works/pi-schema";
import { registerModel } from "@needle/honox";
import type { BotsBody, BotNameBody } from "./bots.js";

export const BotsBodySchema = obj({
  id: opt(num()),
});

export const BotNameBodySchema = obj({
  id: num(),
});

// 漂移断言：class 改了没重新生成，tsc 会在这里报错。
type Equals<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;
export type _BotsBodyInSync = Assert<Equals<Static<typeof BotsBodySchema>, BotsBody>>;
export type _BotNameBodyInSync = Assert<Equals<Static<typeof BotNameBodySchema>, BotNameBody>>;

// 按类名注册，路由那边 modelSchema(Model) 查得到。
registerModel("BotsBody", BotsBodySchema);
registerModel("BotNameBody", BotNameBodySchema);
