export type Failure = { readonly ok: false; readonly reason: string };
export const fail = (reason: string): Failure => ({ ok: false, reason });
