// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App, chooseInitialSettingId, PresetSettings } from './app.ts';
import { GetUrlRequest } from './message.ts';
import { MessageType } from './message_type.ts';
import { Setting } from './setting.ts';
import { loadPendingPickedSelectors } from './storage.ts';

async function flush(times = 8) {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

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

type RichAppInternals = {
  model: {
    settings: Setting[];
    currentSetting: Setting;
    currentUrl: string;
    storageCache: {
      settings: { id: string; selectors: string[] }[];
      lastSelectedSettingIdDict: { [key: string]: string };
    };
    saveCurrentSettingToChromeStorage: () => Promise<void>;
  };
  getText: () => Promise<string | null>;
};

describe('App popup behaviours', () => {
  const PAGE_URL = 'https://example.com/articles/1';
  let store: { [key: string]: unknown };
  let sendMessage: ReturnType<typeof vi.fn>;
  let executeScript: ReturnType<typeof vi.fn>;
  let storageSet: ReturnType<typeof vi.fn>;
  let failPendingPickSave: boolean;

  const ruleSetting = {
    id: 'rule1',
    name: 'Rule One',
    urlPattern: '*example.com*',
    selectors: [] as string[],
    format: '{Title}',
  };

  beforeEach(() => {
    document.body.innerHTML = POPUP_DOM;
    failPendingPickSave = false;
    store = { settings: [structuredClone(ruleSetting)] };
    sendMessage = vi.fn(
      async (_tabId: number, request: { messageType: MessageType }) => {
        if (request.messageType === MessageType.GetUrl) {
          return { isSuccess: true, content: PAGE_URL, errorMessage: '' };
        }
        return { isSuccess: true, content: 'preview text', errorMessage: '' };
      },
    );
    executeScript = vi.fn(async () => []);
    storageSet = vi.fn(async (items: { [key: string]: unknown }) => {
      if (failPendingPickSave && 'pendingPick' in items) {
        throw new Error('QUOTA_BYTES quota exceeded');
      }
      Object.assign(store, items);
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
          set: storageSet,
          remove: vi.fn(async (keys: string | string[]) => {
            for (const key of Array.isArray(keys) ? keys : [keys]) {
              delete store[key];
            }
          }),
        },
      },
      runtime: { getURL: (path: string) => path },
      tabs: {
        query: vi.fn(async () => [{ id: 7, url: PAGE_URL }]),
        sendMessage,
      },
      windows: { create: vi.fn(async () => {}) },
      scripting: { executeScript },
    });
  });

  function internalsOf(app: App): RichAppInternals {
    return app as unknown as RichAppInternals;
  }

  it('initialize does not record the automatic initial selection in the dict', async () => {
    const app = new App();
    await app.initialize();
    await flush();

    // The pattern-matched rule was selected automatically...
    expect(internalsOf(app).model.currentSetting.id).toBe('rule1');
    // ...but merely opening the popup must not pin it as the
    // domain's last-selected setting: the dict was never written.
    expect(store.lastSelectedSettingIdDict).toBeUndefined();

    // An explicit user change IS recorded.
    const selector = document.getElementById(
      'settingSelector',
    ) as HTMLSelectElement;
    selector.value = 'defaultSetting';
    selector.dispatchEvent(new Event('change'));
    await flush();
    expect(store.lastSelectedSettingIdDict).toEqual({
      'example.com': 'defaultSetting',
    });
  });

  it('saveCurrentSettingToChromeStorage syncs the model cache', async () => {
    const app = new App();
    const internals = internalsOf(app);
    internals.model.currentSetting = new Setting(
      'new1',
      'New',
      '*',
      [],
      '{Title}',
    );
    internals.model.storageCache = {
      settings: [],
      lastSelectedSettingIdDict: {},
    };
    store.settings = [];

    await internals.model.saveCurrentSettingToChromeStorage();

    expect(
      (store.settings as { id: string }[]).map((s) => s.id),
    ).toEqual(['new1']);
    // The model's cache sees the saved setting too (it is not
    // treated as unsaved afterwards).
    expect(internals.model.storageCache.settings.map((s) => s.id))
      .toEqual(['new1']);
  });

  it('sendMessageToTab injects the content script on demand and retries once', async () => {
    sendMessage
      .mockRejectedValueOnce(
        new Error('Could not establish connection. Receiving end does not exist.'),
      )
      .mockResolvedValue({
        isSuccess: true,
        content: PAGE_URL,
        errorMessage: '',
      });
    const app = new App();

    const response = await app.sendMessageToTab<string>(
      new GetUrlRequest(),
    );

    expect(response?.content).toBe(PAGE_URL);
    expect(executeScript).toHaveBeenCalledWith({
      target: { tabId: 7 },
      files: ['content.js'],
    });
    expect(sendMessage).toHaveBeenCalledTimes(2);
  });

  it('sendMessageToTab returns null when injection is not allowed', async () => {
    sendMessage.mockRejectedValue(
      new Error('Could not establish connection.'),
    );
    executeScript.mockRejectedValue(
      new Error('Cannot access a chrome:// URL'),
    );
    const app = new App();

    const response = await app.sendMessageToTab<string>(
      new GetUrlRequest(),
    );

    expect(response).toBeNull();
  });

  function makePresetApp(): { app: App; internals: RichAppInternals } {
    const app = new App();
    const internals = internalsOf(app);
    internals.model.settings = [...PresetSettings];
    internals.model.currentSetting = PresetSettings[2]; // Markdown
    internals.model.currentUrl = PAGE_URL;
    internals.model.storageCache = {
      settings: [],
      lastSelectedSettingIdDict: {},
    };
    store.settings = [];
    return { app, internals };
  }

  it('startElementPick rolls back the created setting when the picker cannot start', async () => {
    sendMessage.mockRejectedValue(
      new Error('Could not establish connection.'),
    );
    const { app, internals } = makePresetApp();

    await app.startElementPick();
    await flush();

    // The empty setting created for the preset is gone from both
    // the model and storage, and the previous selection is back.
    expect(internals.model.settings.map((s) => s.id)).toEqual(
      PresetSettings.map((s) => s.id),
    );
    expect(store.settings).toEqual([]);
    expect(internals.model.currentSetting.id).toBe('markdownSetting');
    expect(
      document.getElementById('errorMessage')!.textContent,
    ).toContain('Could not start the element picker');
  });

  it('startElementPick rolls back when saving the pending pick fails', async () => {
    failPendingPickSave = true;
    const { app, internals } = makePresetApp();

    await app.startElementPick();
    await flush();

    expect(internals.model.settings.map((s) => s.id)).toEqual(
      PresetSettings.map((s) => s.id),
    );
    expect(store.settings).toEqual([]);
    expect(internals.model.currentSetting.id).toBe('markdownSetting');
    expect(
      document.getElementById('errorMessage')!.textContent,
    ).toContain('Failed to save the setting.');
    // The picker was never started.
    expect(sendMessage).not.toHaveBeenCalledWith(
      7,
      expect.objectContaining({ messageType: MessageType.StartPick }),
    );
  });

  it('copyToClipboard reports when the page cannot be read', async () => {
    sendMessage.mockRejectedValue(
      new Error('Could not establish connection.'),
    );
    executeScript.mockRejectedValue(new Error('Cannot access'));
    const writeText = vi.fn(async () => {});
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const app = new App();

    await app.copyToClipboard();

    expect(writeText).not.toHaveBeenCalled();
    expect(
      document.getElementById('errorMessage')!.textContent,
    ).toContain('Could not read this page.');
  });

  it('copyToClipboard reports a clipboard failure', async () => {
    const writeText = vi.fn(async () => {
      throw new Error('Document is not focused.');
    });
    Object.defineProperty(window.navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const app = new App();
    internalsOf(app).model.currentSetting = new Setting(
      'rule1',
      'Rule One',
      '*example.com*',
      [],
      '{Title}',
    );

    await app.copyToClipboard();

    expect(writeText).toHaveBeenCalledWith('preview text');
    expect(
      document.getElementById('errorMessage')!.textContent,
    ).toContain('Failed to copy to the clipboard.');
  });

  it('URL pattern filter limits the selector options to matching settings', async () => {
    const app = new App();
    const internals = internalsOf(app);
    const match = new Setting('match', 'Match', '*example.com*', [], '{0}');
    const noMatch = new Setting(
      'nomatch',
      'NoMatch',
      '*other.example*',
      [],
      '{0}',
    );
    internals.model.settings = [...PresetSettings, match, noMatch];
    internals.model.currentSetting = PresetSettings[0];
    internals.model.currentUrl = PAGE_URL;
    internals.model.storageCache = {
      settings: [match, noMatch] as unknown as {
        id: string;
        selectors: string[];
      }[],
      lastSelectedSettingIdDict: {},
    };
    const checkbox = document.getElementById(
      'urlPatterFilterEnabledCheckBox',
    ) as HTMLInputElement;
    const selector = document.getElementById(
      'settingSelector',
    ) as HTMLSelectElement;
    const optionValues = () =>
      Array.from(selector.options).map((o) => o.value);

    checkbox.checked = true;
    await app.updateSettingSelector();
    expect(optionValues()).toContain('match');
    expect(optionValues()).not.toContain('nomatch');

    checkbox.checked = false;
    await app.updateSettingSelector();
    expect(optionValues()).toContain('nomatch');
  });

  it('updatePreview ignores a stale answer that arrives after a newer one', async () => {
    const app = new App();
    const internals = internalsOf(app);
    const resolvers: ((value: string | null) => void)[] = [];
    internals.getText = () =>
      new Promise<string | null>((resolve) => {
        resolvers.push(resolve);
      });

    const first = app.updatePreview();
    const second = app.updatePreview();
    // The newer request answers first.
    resolvers[1]('new text');
    await second;
    expect(
      (document.getElementById('preview') as HTMLTextAreaElement).value,
    ).toBe('new text');
    // The stale answer must not overwrite it.
    resolvers[0]('old text');
    await first;
    expect(
      (document.getElementById('preview') as HTMLTextAreaElement).value,
    ).toBe('new text');
  });
});
