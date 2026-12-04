// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, chooseInitialSettingId, PresetSettings } from './app.ts';
import { Setting } from './setting.ts';
import { loadPendingPickedSelectors } from './storage.ts';

describe('chooseInitialSettingId', () => {
  const custom = (id: string, urlPattern: string) =>
    new Setting(id, id, urlPattern, [], '{0}');
  const url = 'https://example.com/articles/1';

  it('prefers the last-selected setting for the domain', () => {
    const settings = [
      ...PresetSettings,
      custom('match', '*example.com*'),
      custom('remembered', '*other.example*'),
    ];
    expect(chooseInitialSettingId(settings, url, 'remembered')).toBe(
      'remembered',
    );
  });

  it('falls back to the first URL-pattern match when the remembered setting was deleted', () => {
    const settings = [
      ...PresetSettings,
      custom('first-no-match', '*other.example*'),
      custom('second-match', '*example.com*'),
    ];
    expect(chooseInitialSettingId(settings, url, 'deleted-id')).toBe(
      'second-match',
    );
  });

  it('returns the first matching setting when several patterns match', () => {
    const settings = [
      ...PresetSettings,
      custom('first-match', '*example.com*'),
      custom('second-match', '*'),
    ];
    expect(chooseInitialSettingId(settings, url, null)).toBe(
      'first-match',
    );
  });

  it('returns Default when nothing matches', () => {
    const settings = [
      ...PresetSettings,
      custom('no-match', '*other.example*'),
    ];
    expect(chooseInitialSettingId(settings, url, null)).toBe(
      'defaultSetting',
    );
    expect(chooseInitialSettingId(settings, url, 'deleted-id')).toBe(
      'defaultSetting',
    );
  });

  it('never pattern-matches a preset setting', () => {
    // All presets carry the '*' pattern; with no custom settings the
    // result must still be Default, not e.g. the Markdown preset.
    expect(chooseInitialSettingId([...PresetSettings], url, null)).toBe(
      'defaultSetting',
    );
  });

  it('returns Default for an empty URL', () => {
    const settings = [...PresetSettings, custom('any', '*')];
    expect(chooseInitialSettingId(settings, '', null)).toBe(
      'defaultSetting',
    );
  });
});

// Minimal popup DOM: the ids View's constructor looks up.
const POPUP_DOM = `
  <div id="customSettingView"></div>
  <textarea id="preview"></textarea>
  <button id="updatePreviewButton"></button>
  <select id="settingSelector"></select>
  <button id="addSettingButton"></button>
  <button id="copyButton"></button>
  <button id="pickElementButton"></button>
  <button id="editInWindowButton"></button>
  <input type="checkbox" id="urlPatterFilterEnabledCheckBox">
  <input id="settingName">
  <button id="saveSettingButton"></button>
  <textarea id="selectors"></textarea>
  <input id="urlPattern">
  <textarea id="format"></textarea>
  <div id="savedMessage"></div>
  <div id="copiedMessage"></div>
  <div id="errorMessage"></div>
`;

type AppInternals = {
  model: {
    settings: Setting[];
    storageCache: {
      settings: { id: string; selectors: string[] }[];
      lastSelectedSettingIdDict: { [key: string]: string };
    };
  };
};

describe('applyPendingPickedSelectors', () => {
  let store: { [key: string]: unknown };
  let failSettingsSave: boolean;
  let removeSpy: ReturnType<typeof vi.fn>;

  const storedSetting = {
    id: 's1',
    name: 'S1',
    urlPattern: '*',
    selectors: [] as string[],
    format: '{0}',
  };

  beforeEach(() => {
    document.body.innerHTML = POPUP_DOM;
    failSettingsSave = false;
    store = {
      settings: [structuredClone(storedSetting)],
      pendingPick: { settingId: 's1' },
      pendingPickedSelectors: [{ settingId: 's1', selector: '#a' }],
    };
    removeSpy = vi.fn(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        delete store[key];
      }
    });
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: vi.fn(async (keys: string | string[] | null) => {
            if (keys === null) {
              return { ...store };
            }
            const out: { [key: string]: unknown } = {};
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              if (key in store) {
                out[key] = store[key];
              }
            }
            return out;
          }),
          set: vi.fn(async (items: { [key: string]: unknown }) => {
            if (failSettingsSave && 'settings' in items) {
              throw new Error('QUOTA_BYTES quota exceeded');
            }
            Object.assign(store, items);
          }),
          remove: removeSpy,
        },
      },
      runtime: { getURL: (path: string) => path },
      tabs: { query: vi.fn(async () => []) },
      windows: { create: vi.fn(async () => {}) },
      scripting: { executeScript: vi.fn(async () => []) },
    });
  });

  function makeApp(): { app: App; internals: AppInternals } {
    const app = new App();
    const internals = app as unknown as AppInternals;
    internals.model.settings = [
      new Setting('s1', 'S1', '*', [], '{0}'),
    ];
    internals.model.storageCache = {
      settings: store.settings as { id: string; selectors: string[] }[],
      lastSelectedSettingIdDict: {},
    };
    return { app, internals };
  }

  it('applies the picks and clears the pending state on success', async () => {
    const { app, internals } = makeApp();

    const applied = await app.applyPendingPickedSelectors();

    expect(applied).toBe('s1');
    expect(internals.model.settings[0].selectors).toEqual(['#a']);
    expect(
      (store.settings as { selectors: string[] }[])[0].selectors,
    ).toEqual(['#a']);
    expect(await loadPendingPickedSelectors()).toEqual([]);
    expect(store.pendingPick).toBeUndefined();
  });

  it('keeps the pending state when saving fails, so the picks are not lost', async () => {
    failSettingsSave = true;
    const { app } = makeApp();

    const applied = await app.applyPendingPickedSelectors();

    expect(applied).toBe('s1');
    // The pending state must survive: the next popup session retries.
    expect(removeSpy).not.toHaveBeenCalled();
    expect(await loadPendingPickedSelectors()).toEqual([
      { settingId: 's1', selector: '#a' },
    ]);
    expect(store.pendingPick).toEqual({ settingId: 's1' });
  });

  it('merges into the latest stored settings instead of writing back its stale cache', async () => {
    // The settings window added another setting after this popup's
    // model/cache was loaded: it exists in storage but not in the
    // popup's in-memory list.
    store.settings = [
      structuredClone(storedSetting),
      {
        id: 's2',
        name: 'Added meanwhile',
        urlPattern: '*',
        selectors: ['#keep'],
        format: '{0}',
      },
    ];
    const { app } = makeApp();

    const applied = await app.applyPendingPickedSelectors();

    expect(applied).toBe('s1');
    const settings = store.settings as {
      id: string;
      selectors: string[];
    }[];
    // The concurrently added setting survives untouched, and the
    // pick landed on the fresh copy of s1.
    expect(settings.find((s) => s.id === 's2')?.selectors).toEqual([
      '#keep',
    ]);
    expect(settings.find((s) => s.id === 's1')?.selectors).toEqual(['#a']);
  });
});
