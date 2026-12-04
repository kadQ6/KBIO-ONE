import "server-only";
import { getSql } from "./client";
import { runAsSystem, runAsUser, type DbContext, type Tx } from "./context";

export type { DbContext, Tx };

export function withUser<T>(ctx: DbContext, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return runAsUser(getSql(), ctx, fn);
}

export function withSystem<T>(fn: (tx: Tx) => Promise<T>, source?: string): Promise<T> {
  return runAsSystem(getSql(), fn, source);
}
