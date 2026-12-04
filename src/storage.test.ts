import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  addPendingPickedSelector,
  clearPendingPickState,
  loadPendingPickedSelectors,
  loadPendingPick,
  loadStorageData,
  removePendingPick,
  savePendingPick,
  saveStorageData,
} from './storage.ts';

// Minimal in-memory mock of the chrome.storage areas used by
// storage.ts.
function makeArea(store: { [key: string]: unknown }) {
  return {
    get: vi.fn(async (keys: string | string[] | null) => {
      if (keys === null) {
        return { ...store };
      }
      const list = Array.isArray(keys) ? keys : [keys];
      const out: { [key: string]: unknown } = {};
      for (const key of list) {
        if (key in store) {
          out[key] = store[key];
        }
      }
      return out;
    }),
    set: vi.fn(async (items: { [key: string]: unknown }) => {
      Object.assign(store, items);
    }),
    remove: vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete store[key];
      }
    }),
  };
}

let localStore: { [key: string]: unknown };
let localArea: ReturnType<typeof makeArea>;

const aSetting = {
  id: 'abc',
  name: 'A',
  urlPattern: '*',
  selectors: [],
  format: '{Title}',
};

beforeEach(() => {
  localStore = {};
  localArea = makeArea(localStore);
  // No `sync` area is stubbed on purpose: the release build must never
  // touch chrome.storage.sync (there is no migration), so any access
  // would throw here.
  vi.stubGlobal('chrome', {
    storage: { local: localArea },
  });
});

describe('loadStorageData normalization', () => {
  it('guarantees settings=[] and dict={} on a fresh install', async () => {
    const data = await loadStorageData();
    expect(data.settings).toEqual([]);
    expect(data.lastSelectedSettingIdDict).toEqual({});
    // And the array is usable as-is (the first save pushes into it).
    data.settings.push(aSetting as never);
    expect(data.settings).toHaveLength(1);
  });

  it('returns local data as stored', async () => {
    localStore.settings = [aSetting];
    localStore.lastSelectedSettingIdDict = { 'example.com': 'abc' };

    const data = await loadStorageData();
    expect(data.settings).toEqual([aSetting]);
    expect(data.lastSelectedSettingIdDict).toEqual({
      'example.com': 'abc',
    });
    // Loading must not write anything back.
    expect(localArea.set).not.toHaveBeenCalled();
  });

  it('coerces malformed stored values to the empty shapes', async () => {
    localStore.settings = 'not-an-array';
    localStore.lastSelectedSettingIdDict = { ok: 'abc', bad: 42 };

    const data = await loadStorageData();
    expect(data.settings).toEqual([]);
    expect(data.lastSelectedSettingIdDict).toEqual({ ok: 'abc' });
  });

  it('drops settings entries that are not records', async () => {
    localStore.settings = [null, 42, 'a-string', ['an-array'], aSetting];

    const data = await loadStorageData();
    expect(data.settings).toEqual([aSetting]);
  });

  it('drops settings entries with missing or mistyped fields', async () => {
    const missingFormat = {
      id: 'x',
      name: 'X',
      urlPattern: '*',
      selectors: [],
    };
    const numericId = { ...aSetting, id: 42 };
    const selectorsNotArray = { ...aSetting, id: 'y', selectors: '#a' };
    const selectorNotString = {
      ...aSetting,
      id: 'z',
      selectors: ['#a', 42],
    };
    localStore.settings = [
      missingFormat,
      numericId,
      selectorsNotArray,
      selectorNotString,
      aSetting,
    ];

    const data = await loadStorageData();
    expect(data.settings).toEqual([aSetting]);
  });

  it('keeps valid entries with their extra fields intact', async () => {
    const withExtra = { ...aSetting, futureField: { nested: true } };
    localStore.settings = [withExtra];

    const data = await loadStorageData();
    expect(data.settings).toEqual([withExtra]);
  });
});

describe('saveStorageData key scoping', () => {
  it('writes only the data keys present, dropping anything else', async () => {
    await saveStorageData({
      settings: [aSetting],
      pendingPick: { settingId: 'abc' },
      somethingElse: 42,
    });
    expect(localArea.set).toHaveBeenCalledTimes(1);
    const payload = localArea.set.mock.calls[0][0];
    expect(Object.keys(payload)).toEqual(['settings']);
    expect(localStore.pendingPick).toBeUndefined();
  });

  it('writing the dict alone does not touch settings', async () => {
    localStore.settings = [aSetting];
    await saveStorageData({
      lastSelectedSettingIdDict: { 'example.com': 'abc' },
    });
    const payload = localArea.set.mock.calls[0][0];
    expect(Object.keys(payload)).toEqual(['lastSelectedSettingIdDict']);
    expect(localStore.settings).toEqual([aSetting]);
  });

  it('never lets a non-array settings value erase the stored settings', async () => {
    localStore.settings = [aSetting];
    // A caller bug ({ settings: undefined }) must not turn into a
    // write of [] that wipes every saved setting.
    await saveStorageData({ settings: undefined });
    expect(localArea.set).not.toHaveBeenCalled();
    expect(localStore.settings).toEqual([aSetting]);

    await saveStorageData({ settings: 'not-an-array' });
    expect(localArea.set).not.toHaveBeenCalled();
    expect(localStore.settings).toEqual([aSetting]);
  });

  it('propagates storage write failures to the caller', async () => {
    localArea.set.mockRejectedValueOnce(
      new Error('QUOTA_BYTES quota exceeded'),
    );
    await expect(saveStorageData({ settings: [aSetting] })).rejects
      .toThrow('QUOTA_BYTES');
  });
});

describe('pending pick helpers', () => {
  it('round-trips pending pick state independently of settings saves', async () => {
    await savePendingPick({ settingId: 'abc' });
    expect(await loadPendingPick()).toEqual({ settingId: 'abc' });

    await addPendingPickedSelector({ settingId: 'abc', selector: '#a' });
    await addPendingPickedSelector({ settingId: 'abc', selector: '#b' });
    expect(await loadPendingPickedSelectors()).toEqual([
      { settingId: 'abc', selector: '#a' },
      { settingId: 'abc', selector: '#b' },
    ]);

    // A normal settings save must not clear the pending state.
    await saveStorageData({ settings: [aSetting] });
    expect(await loadPendingPickedSelectors()).toHaveLength(2);

    await clearPendingPickState();
    expect(await loadPendingPick()).toBeNull();
    expect(await loadPendingPickedSelectors()).toEqual([]);
  });

  it('filters invalid entries out of the picked selectors', async () => {
    localStore.pendingPickedSelectors = [
      { settingId: 'abc', selector: '#a' },
      null,
      'junk',
      { settingId: 42, selector: '#b' },
      { settingId: 'abc' },
      { selector: '#c' },
      { settingId: 'def', selector: '#d', extra: true },
    ];
    expect(await loadPendingPickedSelectors()).toEqual([
      { settingId: 'abc', selector: '#a' },
      { settingId: 'def', selector: '#d', extra: true },
    ]);
  });

  it('removePendingPick removes only the pending pick, not the picks', async () => {
    await savePendingPick({ settingId: 'abc' });
    await addPendingPickedSelector({ settingId: 'abc', selector: '#a' });

    await removePendingPick();

    expect(await loadPendingPick()).toBeNull();
    expect(await loadPendingPickedSelectors()).toEqual([
      { settingId: 'abc', selector: '#a' },
    ]);
  });

  it('addPendingPickedSelector merges into the stored list and de-duplicates', async () => {
    // Entries another context stored after this module was loaded
    // are kept, and picking the same element twice stores it once.
    localStore.pendingPickedSelectors = [
      { settingId: 'other', selector: '#theirs' },
    ];
    await addPendingPickedSelector({ settingId: 'abc', selector: '#a' });
    await addPendingPickedSelector({ settingId: 'abc', selector: '#a' });
    await addPendingPickedSelector({ settingId: 'abc', selector: '#b' });

    expect(await loadPendingPickedSelectors()).toEqual([
      { settingId: 'other', selector: '#theirs' },
      { settingId: 'abc', selector: '#a' },
      { settingId: 'abc', selector: '#b' },
    ]);
  });
});
