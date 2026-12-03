let counter = 0;
export function uid(prefix: string): string {
  counter = (counter + 1) % 1e6;
  const r = Math.random().toString(36).slice(2, 7);
  return `${prefix}-${Date.now().toString(36).slice(-4)}${r}${counter.toString(36)}`;
}
export const nowIso = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

import { current, isDraft } from "immer";
/** Deep clone that also works on immer drafts (structuredClone cannot clone Proxies). */
export const plainClone = <T,>(x: T): T => structuredClone(isDraft(x) ? (current(x as any) as T) : x);
