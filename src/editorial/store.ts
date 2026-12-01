// 専用 IndexedDB `fable-tycoon.editorial`（DB版1）。
//
// 例外隔離: ここの Promise は対局側から await されない。失敗は記録側で回収し、
// 対局・セーブ・reportPlayed の進行を止めない。同じ事実は主キーと
// readwrite トランザクションで1回だけ書き、都市の2フラグは同じトランザクションで和を取る。
//
// 保存層の失敗は、生の DOMException（英文）を画面へ出さない。すべて
// normalizeRecordError() で日本語の固定文言に丸める。

import {
  EDITORIAL_DB_NAME,
  EDITORIAL_DB_VERSION,
  STORE_CITIES,
  STORE_CLIPPINGS,
  STORE_EDITIONS,
  type CityRecord,
  type ClippingRecord,
  type CommitOutcome,
  type EditionRecord,
  type EditorialBackup,
  type EditorialSnapshot,
  type ImportReport,
  type ObservedBatch,
  type ObservedCityFact,
} from './types';
import { planEditionFinal } from './records';
import { mergeBackup, mergeCityRecord } from './backup';

export const UNAVAILABLE_MESSAGE = '記録が利用できません。他のタブを閉じるか、ページを更新してください。';
export const QUOTA_MESSAGE = '保存領域がいっぱいです（端末の空き容量を空けてください）。';
export const SAVE_FAILED_MESSAGE = '記録を保存できませんでした。';

function errorName(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'name' in error) return String(error.name);
  return '';
}

function errorText(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === 'string') return error;
  return '';
}

/** 保存層のどんな例外も、画面に出してよい日本語の固定文言にする。 */
export function normalizeRecordError(error: unknown): string {
  const name = errorName(error);
  const message = errorText(error);
  if (message === UNAVAILABLE_MESSAGE || message === QUOTA_MESSAGE || message === SAVE_FAILED_MESSAGE) {
    return message;
  }
  if (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    /quota|storage.*full|disk.*full|容量|空き容量/i.test(message)
  ) {
    return QUOTA_MESSAGE;
  }
  if (name === 'VersionError' || /VersionError|blocked|利用できません/i.test(message)) {
    return UNAVAILABLE_MESSAGE;
  }
  // 書き込みトランザクションの外部 abort は、実運用では容量不足が主な原因。
  if (name === 'AbortError' || /transaction was aborted|transaction.*abort|aborted/i.test(message)) {
    return QUOTA_MESSAGE;
  }
  return SAVE_FAILED_MESSAGE;
}

function recordError(error: unknown): Error {
  return new Error(normalizeRecordError(error));
}

function allFrom<T>(store: IDBObjectStore): Promise<T[]> {
  const request = store.getAll();
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result as T[]);
    request.onerror = () => reject(recordError(request.error));
  });
}

function complete(tx: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(recordError(tx.error));
    tx.onabort = () => reject(recordError(tx.error));
  });
}

export class EditorialStore {
  private dbPromise: Promise<IDBDatabase> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  private failure: string | null = null;

  /** Last storage-level message (null while healthy). */
  get lastFailure(): string | null {
    return this.failure;
  }

  private open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;
    if (typeof indexedDB === 'undefined') {
      this.failure = UNAVAILABLE_MESSAGE;
      return Promise.reject(new Error(UNAVAILABLE_MESSAGE));
    }
    const promise = new Promise<IDBDatabase>((resolve, reject) => {
      let request: IDBOpenDBRequest;
      try {
        request = indexedDB.open(EDITORIAL_DB_NAME, EDITORIAL_DB_VERSION);
      } catch {
        reject(new Error(UNAVAILABLE_MESSAGE));
        return;
      }
      let settled = false;
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE_EDITIONS)) db.createObjectStore(STORE_EDITIONS, { keyPath: 'gameId' });
        if (!db.objectStoreNames.contains(STORE_CLIPPINGS)) {
          db.createObjectStore(STORE_CLIPPINGS, { keyPath: 'eventId' });
        }
        if (!db.objectStoreNames.contains(STORE_CITIES)) db.createObjectStore(STORE_CITIES, { keyPath: 'cityId' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
          this.failure = UNAVAILABLE_MESSAGE;
        };
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        resolve(db);
      };
      request.onerror = () => {
        if (settled) return;
        settled = true;
        this.failure = normalizeRecordError(request.error);
        reject(new Error(this.failure));
      };
      request.onblocked = () => {
        if (settled) return;
        settled = true;
        this.failure = UNAVAILABLE_MESSAGE;
        reject(new Error(UNAVAILABLE_MESSAGE));
      };
    });
    this.dbPromise = promise.catch((error: unknown) => {
      this.dbPromise = null;
      this.failure = normalizeRecordError(error);
      throw new Error(this.failure);
    });
    return this.dbPromise;
  }

  /** Serializes every write so a start registration queues before its final. */
  private enqueue<T>(operation: (db: IDBDatabase) => Promise<T>): Promise<T> {
    const run = this.queue.then(() => this.open()).then(operation);
    this.queue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  /** Resolves when every queued write has settled (success or failure). */
  idle(): Promise<void> {
    return this.queue.then(() => undefined);
  }

  loadAll(): Promise<EditorialSnapshot> {
    return this.enqueue(async (db) => {
      const tx = db.transaction([STORE_EDITIONS, STORE_CLIPPINGS, STORE_CITIES], 'readonly');
      const done = complete(tx);
      const editions = allFrom<EditionRecord>(tx.objectStore(STORE_EDITIONS));
      const clippings = allFrom<ClippingRecord>(tx.objectStore(STORE_CLIPPINGS));
      const cities = allFrom<CityRecord>(tx.objectStore(STORE_CITIES));
      const [editionRows, clippingRows, cityRows] = await Promise.all([editions, clippings, cities]);
      await done;
      return { editions: editionRows, clippings: clippingRows, cities: cityRows };
    });
  }

  registerEdition(record: EditionRecord): Promise<void> {
    return this.enqueue(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction(STORE_EDITIONS, 'readwrite');
          tx.oncomplete = () => resolve();
          tx.onerror = () => reject(recordError(tx.error));
          tx.onabort = () => reject(recordError(tx.error));
          const store = tx.objectStore(STORE_EDITIONS);
          const existing = store.get(record.gameId);
          existing.onerror = () => reject(recordError(existing.error));
          existing.onsuccess = () => {
            try {
              if (existing.result !== undefined) return;
              const put = store.put(record);
              put.onerror = () => reject(recordError(put.error));
            } catch (error) {
              try {
                tx.abort();
              } catch {
                /* already aborting */
              }
              reject(recordError(error));
            }
          };
        }),
    );
  }

  /** One transaction over all three stores: articles, city flags, and the final edition. */
  commit(batch: ObservedBatch): Promise<CommitOutcome> {
    return this.enqueue(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction([STORE_EDITIONS, STORE_CLIPPINGS, STORE_CITIES], 'readwrite');
          const editionsStore = tx.objectStore(STORE_EDITIONS);
          const clippingsStore = tx.objectStore(STORE_CLIPPINGS);
          const citiesStore = tx.objectStore(STORE_CITIES);
          const outcome: CommitOutcome = { ok: true, newClippings: [], newCityFacts: [], final: null };
          let failure: Error | null = null;
          const fail = (error: unknown): void => {
            failure = recordError(error);
            try {
              tx.abort();
            } catch {
              /* already aborting */
            }
          };
          tx.oncomplete = () => {
            if (failure) reject(failure);
            else resolve(outcome);
          };
          tx.onerror = () => {
            failure ??= recordError(tx.error);
          };
          tx.onabort = () => reject(failure ?? recordError(tx.error));

          // Same-city facts within one batch are merged before the read, so a goal and a
          // buyout in the same update cannot overwrite each other's first flags.
          const cityFacts = new Map<string, ObservedCityFact>();
          for (const fact of batch.cityFacts) {
            const current = cityFacts.get(fact.cityId);
            cityFacts.set(
              fact.cityId,
              current
                ? {
                    cityId: fact.cityId,
                    year: fact.year,
                    month: fact.month,
                    visit: current.visit || fact.visit,
                    monopoly: current.monopoly || fact.monopoly,
                  }
                : { ...fact },
            );
          }

          const editionsRequest = editionsStore.getAll();
          editionsRequest.onerror = () => fail(editionsRequest.error);
          editionsRequest.onsuccess = () => {
            try {
              const editions = editionsRequest.result as EditionRecord[];
              if (batch.final && batch.gameId) {
                const existing = editions.find((edition) => edition.gameId === batch.gameId);
                const plan = planEditionFinal(existing, editions, batch.final, Date.now());
                if (plan.action === 'write') {
                  const put = editionsStore.put(plan.record);
                  put.onerror = () => fail(put.error);
                  outcome.final = {
                    gameId: batch.gameId,
                    saved: true,
                    reason: 'saved',
                    best: plan.best,
                    edition: plan.record,
                  };
                } else if (plan.action === 'already-finished') {
                  outcome.final = {
                    gameId: batch.gameId,
                    saved: false,
                    reason: 'already-finished',
                    best: null,
                    edition: plan.edition,
                  };
                } else {
                  outcome.final = {
                    gameId: batch.gameId,
                    saved: false,
                    reason: 'unregistered',
                    best: null,
                    edition: null,
                  };
                }
              }

              for (const article of batch.articles) {
                const request = clippingsStore.get(article.eventId);
                request.onerror = () => fail(request.error);
                request.onsuccess = () => {
                  try {
                    if (request.result !== undefined) return;
                    const record: ClippingRecord = {
                      eventId: article.eventId,
                      firstYear: article.year,
                      firstMonth: article.month,
                    };
                    const put = clippingsStore.put(record);
                    put.onerror = () => fail(put.error);
                    outcome.newClippings.push(record);
                  } catch (error) {
                    fail(error);
                  }
                };
              }

              for (const fact of cityFacts.values()) {
                const request = citiesStore.get(fact.cityId);
                request.onerror = () => fail(request.error);
                request.onsuccess = () => {
                  try {
                    const current = request.result as CityRecord | undefined;
                    const visitNew = fact.visit && !current?.firstVisit;
                    const monopolyNew = fact.monopoly && !current?.firstMonopoly;
                    if (!visitNew && !monopolyNew) return;
                    const next = mergeCityRecord(current, {
                      cityId: fact.cityId,
                      ...(fact.visit ? { firstVisit: { year: fact.year, month: fact.month } } : {}),
                      ...(fact.monopoly ? { firstMonopoly: { year: fact.year, month: fact.month } } : {}),
                    });
                    const put = citiesStore.put(next);
                    put.onerror = () => fail(put.error);
                    outcome.newCityFacts.push({ cityId: fact.cityId, visit: visitNew, monopoly: monopolyNew });
                  } catch (error) {
                    fail(error);
                  }
                };
              }
            } catch (error) {
              fail(error);
            }
          };
        }),
    );
  }

  /** Validated import: one readwrite transaction, atomic, existing finals win. */
  importBackup(incoming: EditorialBackup): Promise<ImportReport> {
    return this.enqueue(
      (db) =>
        new Promise((resolve, reject) => {
          const tx = db.transaction([STORE_EDITIONS, STORE_CLIPPINGS, STORE_CITIES], 'readwrite');
          const editionsStore = tx.objectStore(STORE_EDITIONS);
          const clippingsStore = tx.objectStore(STORE_CLIPPINGS);
          const citiesStore = tx.objectStore(STORE_CITIES);
          let failure: Error | null = null;
          let report: ImportReport | null = null;
          const fail = (error: unknown): void => {
            failure = recordError(error);
            try {
              tx.abort();
            } catch {
              /* already aborting */
            }
          };
          tx.oncomplete = () => {
            if (failure) reject(failure);
            else if (report) resolve(report);
            else reject(new Error(SAVE_FAILED_MESSAGE));
          };
          tx.onerror = () => {
            failure ??= recordError(tx.error);
          };
          tx.onabort = () => reject(failure ?? recordError(tx.error));

          let editionRows: EditionRecord[] | null = null;
          let clippingRows: ClippingRecord[] | null = null;
          let cityRows: CityRecord[] | null = null;
          const applyWhenReady = (): void => {
            if (!editionRows || !clippingRows || !cityRows) return;
            try {
              const merge = mergeBackup(
                { editions: editionRows, clippings: clippingRows, cities: cityRows },
                incoming,
              );
              for (const edition of merge.merged.editions) {
                const put = editionsStore.put(edition);
                put.onerror = () => fail(put.error);
              }
              for (const clipping of merge.merged.clippings) {
                const put = clippingsStore.put(clipping);
                put.onerror = () => fail(put.error);
              }
              for (const city of merge.merged.cities) {
                const put = citiesStore.put(city);
                put.onerror = () => fail(put.error);
              }
              report = merge.report;
            } catch (error) {
              fail(error);
            }
          };
          const readEditions = editionsStore.getAll();
          readEditions.onerror = () => fail(readEditions.error);
          readEditions.onsuccess = () => {
            editionRows = readEditions.result as EditionRecord[];
            applyWhenReady();
          };
          const readClippings = clippingsStore.getAll();
          readClippings.onerror = () => fail(readClippings.error);
          readClippings.onsuccess = () => {
            clippingRows = readClippings.result as ClippingRecord[];
            applyWhenReady();
          };
          const readCities = citiesStore.getAll();
          readCities.onerror = () => fail(readCities.error);
          readCities.onsuccess = () => {
            cityRows = readCities.result as CityRecord[];
            applyWhenReady();
          };
        }),
    );
  }

  close(): void {
    const db = this.dbPromise;
    this.dbPromise = null;
    if (db) void db.then((handle) => handle.close()).catch(() => undefined);
  }
}