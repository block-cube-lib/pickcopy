// Storage access for settings.
//
// Settings live in chrome.storage.local: chrome.storage.sync's per-item
// quota (8 KB) is easy to exceed once several settings are saved, and
// portability between machines/browsers is covered by the settings
// export/import feature instead. There is deliberately no migration
// from the old sync-based version: the only user of that version was
// the author, so the store release starts fresh on local storage
// (decision 2026-11-11).
//
// Only the keys owned by this module (settings and
// lastSelectedSettingIdDict) are ever read or written here. Reading
// everything with get(null) and writing the whole object back used to
// race with, and could clobber, unrelated keys kept in the same storage
// area (such as the element picker's pending state), so all access is
// scoped to explicit key lists.

// A setting as stored (plain object form of the Setting class).
type StoredSetting = {
  id: string;
  name: string;
  urlPattern: string;
  selectors: string[];
  format: string;
  [key: string]: unknown;
};

// Normalized view of the settings data. The arrays/objects are ALWAYS
// present (never undefined), even on a fresh install, so callers can
// push into `settings` or read from the dict without guards.
type StoredData = {
  settings: StoredSetting[];
  lastSelectedSettingIdDict: { [key: string]: string };
};

// Keys owned by this module, in one place.
const DATA_KEYS = ['settings', 'lastSelectedSettingIdDict'] as const;

const isRecord = (value: unknown): value is { [key: string]: unknown } =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// A stored setting is usable only when every field the UI relies on
// has the right shape. One corrupt entry must not take the whole UI
// down (selectors.join(), format.replace(), ...), so malformed
// entries are dropped at this storage boundary. Extra unknown fields
// are kept: they round-trip through saves and exports untouched.
function sanitizeStoredSetting(value: unknown): StoredSetting | null {
  if (!isRecord(value)) {
    return null;
  }
  const { id, name, urlPattern, selectors, format } = value;
  if (
    typeof id !== 'string' ||
    typeof name !== 'string' ||
    typeof urlPattern !== 'string' ||
    typeof format !== 'string' ||
    !Array.isArray(selectors) ||
    !selectors.every((selector) => typeof selector === 'string')
  ) {
    return null;
  }
  return value as StoredSetting;
}

// Coerce arbitrary stored data into the normalized shape, guaranteeing
// settings: [] and lastSelectedSettingIdDict: {} when data is missing
// or malformed.
function normalizeStoredData(raw: unknown): StoredData {
  const record = isRecord(raw) ? raw : {};
  const settings = Array.isArray(record.settings)
    ? record.settings
      .map(sanitizeStoredSetting)
      .filter((setting): setting is StoredSetting => setting !== null)
    : [];
  const dict: { [key: string]: string } = {};
  if (isRecord(record.lastSelectedSettingIdDict)) {
    for (const [key, value] of Object.entries(
      record.lastSelectedSettingIdDict,
    )) {
      if (typeof value === 'string') {
        dict[key] = value;
      }
    }
  }
  return {
    settings,
    lastSelectedSettingIdDict: dict,
  };
}

async function loadStorageData(): Promise<StoredData> {
  return normalizeStoredData(
    await chrome.storage.local.get([...DATA_KEYS]),
  );
}

// Writes only the data keys that are actually present in `data`; other
// keys (including the picker's pending state) are never written back,
// and keys absent from `data` keep their stored values. Failures
// propagate so callers can notify the user.
async function saveStorageData(data: object): Promise<void> {
  const record = data as { [key: string]: unknown };
  const toWrite: { [key: string]: unknown } = {};
  if ('settings' in record) {
    // A non-array `settings` value is a caller bug; never let it
    // reach storage, where writing [] would silently erase every
    // saved setting. The key is simply left out of the write.
    if (Array.isArray(record.settings)) {
      toWrite.settings = record.settings;
    }
  }
  if ('lastSelectedSettingIdDict' in record) {
    // Same guard as `settings` above: a non-record value is a caller
    // bug, and writing {} would silently erase every remembered
    // per-domain choice. The key is simply left out of the write.
    if (isRecord(record.lastSelectedSettingIdDict)) {
      toWrite.lastSelectedSettingIdDict = record.lastSelectedSettingIdDict;
    }
  }
  if (Object.keys(toWrite).length > 0) {
    await chrome.storage.local.set(toWrite);
  }
}

// === Element-picker hand-off via chrome.storage.local ===
//
// The popup stores `pendingPick` before closing, the content script
// stores each confirmed pick under its own key (see
// PENDING_PICKED_PREFIX below), and the next popup session applies
// the picks and removes the entries it processed. These keys are
// managed only through the helpers below, never via
// load/saveStorageData.

type PendingPick = {
  settingId: string;
};

type PendingPickedSelector = {
  settingId: string;
  selector: string;
};

// One stored pick, together with where it lives: `key` is the
// per-pick storage key, or null for entries still in the legacy
// single-array key (PENDING_KEYS), which are removed by rewriting
// that array instead of by key.
type PendingPickedEntry = {
  key: string | null;
  entry: PendingPickedSelector;
};

const PENDING_KEYS = ['pendingPick', 'pendingPickedSelectors'] as const;

// Each confirmed pick is stored under its own key with this prefix.
// The previous design kept all picks in one array under the single
// `pendingPickedSelectors` key, so every append was a
// read-modify-write of the whole list and clearPendingPickState()
// deleted the whole key: two tabs picking at the same time, or a
// pick racing the popup applying earlier ones, could silently drop
// picks. One key per pick makes appends independent writes that
// cannot clobber each other, and lets the popup remove exactly the
// entries it applied. Entries stored by the previous design in the
// legacy array are still read (and removed) alongside, so an
// upgrade mid-pick-session loses nothing.
const PENDING_PICKED_PREFIX = 'pendingPickedSelector:';

const isPendingPickedSelector = (
  value: unknown,
): value is PendingPickedSelector =>
  isRecord(value) &&
  typeof value.settingId === 'string' &&
  typeof value.selector === 'string';

async function loadPendingPick(): Promise<PendingPick | null> {
  const data = await chrome.storage.local.get('pendingPick');
  const pending = data.pendingPick as PendingPick | undefined;
  return pending && typeof pending.settingId === 'string' ? pending : null;
}

async function savePendingPick(pending: PendingPick): Promise<void> {
  await chrome.storage.local.set({ pendingPick: pending });
}

async function removePendingPick(): Promise<void> {
  await chrome.storage.local.remove('pendingPick');
}

// All stored picks — legacy-array entries first (they predate the
// per-key ones), then per-key entries in key order — so the merged
// list stays in the order the picks were made.
async function loadPendingPickedEntries(): Promise<PendingPickedEntry[]> {
  const all = await chrome.storage.local.get(null);
  const entries: PendingPickedEntry[] = [];
  const legacy = all.pendingPickedSelectors;
  if (Array.isArray(legacy)) {
    for (const entry of legacy) {
      if (isPendingPickedSelector(entry)) {
        entries.push({ key: null, entry });
      }
    }
  }
  const keys = Object.keys(all)
    .filter((key) => key.startsWith(PENDING_PICKED_PREFIX))
    .sort();
  for (const key of keys) {
    const entry = all[key];
    if (isPendingPickedSelector(entry)) {
      entries.push({ key, entry });
    }
  }
  return entries;
}

async function loadPendingPickedSelectors(): Promise<
  PendingPickedSelector[]
> {
  const entries = await loadPendingPickedEntries();
  return entries.map(({ entry }) => entry);
}

async function addPendingPickedSelector(
  entry: PendingPickedSelector,
): Promise<void> {
  // Best-effort de-duplication: picking the same element twice for
  // the same setting stores it once. The check reads first, so a
  // race could still store a duplicate — harmless, because applying
  // the picks de-duplicates against the setting's selector list and
  // removes every entry it processed. The write itself is a single
  // new key, so it can never overwrite another context's pick.
  const existing = await loadPendingPickedEntries();
  if (
    existing.some(
      (e) =>
        e.entry.settingId === entry.settingId &&
        e.entry.selector === entry.selector,
    )
  ) {
    return;
  }
  const key = `${PENDING_PICKED_PREFIX}${nextPendingPickedKeySuffix()}`;
  await chrome.storage.local.set({
    [key]: { settingId: entry.settingId, selector: entry.selector },
  });
}

// Suffix for a per-pick key: a timestamp, a process-local sequence
// number and a UUID. Sorting keys ascending therefore yields the
// picks in the order they were made (the sequence number orders
// picks made within the same millisecond by one context; the UUID
// only has to break cross-context same-millisecond ties, where the
// relative order of two simultaneous picks does not matter).
let pendingPickedCounter = 0;
function nextPendingPickedKeySuffix(): string {
  const timestamp = String(Date.now()).padStart(13, '0');
  const sequence = String(pendingPickedCounter++).padStart(6, '0');
  return `${timestamp}:${sequence}:${crypto.randomUUID()}`;
}

// Removes exactly the given entries (the ones the popup applied or
// discarded). Entries stored after they were loaded — e.g. a pick
// confirmed in another tab meanwhile — are left untouched.
async function removePendingPickedEntries(
  entries: PendingPickedEntry[],
): Promise<void> {
  const keys = entries
    .map((e) => e.key)
    .filter((key): key is string => key !== null);
  if (keys.length > 0) {
    await chrome.storage.local.remove(keys);
  }
  const legacyRemoved = entries.filter((e) => e.key === null);
  if (legacyRemoved.length > 0) {
    // Legacy entries live in the single array: rewrite it without
    // the removed ones (one occurrence per removed entry). Nothing
    // writes the legacy array anymore, so this cannot race appends.
    const data = await chrome.storage.local.get('pendingPickedSelectors');
    const legacy = data.pendingPickedSelectors;
    if (Array.isArray(legacy)) {
      const remaining = [...legacy];
      for (const removed of legacyRemoved) {
        const index = remaining.findIndex(
          (entry) =>
            isPendingPickedSelector(entry) &&
            entry.settingId === removed.entry.settingId &&
            entry.selector === removed.entry.selector,
        );
        if (index !== -1) {
          remaining.splice(index, 1);
        }
      }
      if (remaining.length === 0) {
        await chrome.storage.local.remove('pendingPickedSelectors');
      } else {
        await chrome.storage.local.set({
          pendingPickedSelectors: remaining,
        });
      }
    }
  }
}

// Removes all pending state: the pending pick, the legacy picks
// array and every per-pick key.
async function clearPendingPickState(): Promise<void> {
  const all = await chrome.storage.local.get(null);
  const pickedKeys = Object.keys(all).filter((key) =>
    key.startsWith(PENDING_PICKED_PREFIX)
  );
  await chrome.storage.local.remove([...PENDING_KEYS, ...pickedKeys]);
}

export {
  addPendingPickedSelector,
  clearPendingPickState,
  loadPendingPickedEntries,
  loadPendingPick,
  loadPendingPickedSelectors,
  loadStorageData,
  normalizeStoredData,
  removePendingPick,
  removePendingPickedEntries,
  savePendingPick,
  saveStorageData,
};
export type {
  PendingPick,
  PendingPickedEntry,
  PendingPickedSelector,
  StoredData,
  StoredSetting,
};
