/** Stockage local des brouillons d'intervention (IndexedDB) : survit au rechargement et au mode hors ligne. */
import type { InterventionDraft } from "@/lib/domain/biomedical";

export interface LocalPhoto { id: string; blob: Blob; name: string; caption: string }
export interface LocalDraft {
  client_uuid: string;
  user_id: string;
  payload: InterventionDraft;
  photos: LocalPhoto[];
  updated_at: string;
  state: "draft" | "conflict" | "error";
  message?: string;
  server_id?: string;
}

const DB = "kbio-field", STORE = "drafts";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => { r.result.createObjectStore(STORE, { keyPath: "client_uuid" }); };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE, mode);
    const req = fn(tx.objectStore(STORE));
    tx.oncomplete = () => { db.close(); resolve(req.result); };
    tx.onerror = () => { db.close(); reject(tx.error); };
  });
}

export const listDrafts = async (userId: string) =>
  ((await run<LocalDraft[]>("readonly", (s) => s.getAll() as IDBRequest<LocalDraft[]>)) ?? []).filter((d) => d.user_id === userId)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at));
export const putDraft = (d: LocalDraft) => run("readwrite", (s) => s.put(d));
export const deleteDraft = (id: string) => run("readwrite", (s) => s.delete(id));
