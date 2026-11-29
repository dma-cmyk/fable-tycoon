/** Remembered local-setup choices (currently the start-time character randomizer). */

/** 開始時に誰のキャラクターを引き直すか。 */
export type StartRandomMode = 'none' | 'cpu' | 'all';

export interface SetupPrefs {
  /** 'none' = そのまま / 'cpu' = CPU だけ / 'all' = 人間も含めて全員. */
  startRandom: StartRandomMode;
}

const SETUP_PREFS_KEY = 'fable.setup.prefs';

const DEFAULT_PREFS: SetupPrefs = {
  startRandom: 'none',
};

const MODES: Record<StartRandomMode, true> = { none: true, cpu: true, all: true };

function isStartRandomMode(value: unknown): value is StartRandomMode {
  return typeof value === 'string' && Object.hasOwn(MODES, value);
}

export function readSetupPrefs(): SetupPrefs {
  try {
    const raw = localStorage.getItem(SETUP_PREFS_KEY);
    if (!raw) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return { ...DEFAULT_PREFS };
    const record = parsed as Record<string, unknown>;
    if (isStartRandomMode(record.startRandom)) return { startRandom: record.startRandom };
    // 旧形式（boolean）からの移行: true = CPU だけ / false = しない。
    return { startRandom: record.randomCpusOnStart === true ? 'cpu' : 'none' };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveSetupPrefs(patch: Partial<SetupPrefs>): SetupPrefs {
  const next = { ...readSetupPrefs(), ...patch };
  try {
    localStorage.setItem(SETUP_PREFS_KEY, JSON.stringify(next));
  } catch {
    /* storage full / disabled */
  }
  return next;
}