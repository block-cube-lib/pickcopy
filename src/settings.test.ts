// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The settings page markup: the ids SettingsPage's field
// initializers look up. Edit view and list view live in one page;
// which one is shown depends on the ?id= query parameter.
const SETTINGS_DOM = `
  <div id="editSettingView">
    <input id="settingName">
    <textarea id="selectors"></textarea>
    <textarea id="format"></textarea>
    <input id="urlPattern">
    <button id="saveButton"></button>
    <button id="deleteButton"></button>
    <div id="savedMessage"></div>
  </div>
  <div id="allSettingsView">
    <div id="settingsList"></div>
    <button id="exportSettings"></button>
    <input type="file" id="importFile">
    <button id="importFileButton"></button>
    <button id="importPasteButton"></button>
    <textarea id="importTextArea"></textarea>
  </div>
`;

const settingS1 = {
  id: 's1',
  name: 'First',
  urlPattern: '*example.com*',
  selectors: ['h1'],
  format: '{0}',
};
const settingS2 = {
  id: 's2',
  name: 'Second',
  urlPattern: '*other.example*',
  selectors: [],
  format: '{Title}',
};

let store: { [key: string]: unknown };
let alertSpy: ReturnType<typeof vi.fn>;
let confirmSpy: ReturnType<typeof vi.fn>;
let promptSpy: ReturnType<typeof vi.fn>;

async function flush(times = 6) {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// Loads a fresh copy of the settings page (the module constructs
// the page on import) with the given query string.
async function loadPage(search: string) {
  vi.resetModules();
  window.history.replaceState(null, '', search === '' ? '/' : `/${search}`);
  document.body.innerHTML = SETTINGS_DOM;
  await import('./settings.ts');
  await flush();
}

function storedSettings(): { id: string; name: string }[] {
  return store.settings as { id: string; name: string }[];
}

beforeEach(() => {
  store = {
    settings: [structuredClone(settingS1), structuredClone(settingS2)],
    lastSelectedSettingIdDict: { 'example.com': 's1', 'other.example': 's2' },
  };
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
          Object.assign(store, items);
        }),
        remove: vi.fn(async (keys: string | string[]) => {
          for (const key of Array.isArray(keys) ? keys : [keys]) {
            delete store[key];
          }
        }),
      },
    },
  });
  alertSpy = vi.fn();
  confirmSpy = vi.fn(() => true);
  promptSpy = vi.fn(() => 'overwrite');
  vi.stubGlobal('alert', alertSpy);
  vi.stubGlobal('confirm', confirmSpy);
  vi.stubGlobal('prompt', promptSpy);
  vi.spyOn(window, 'close').mockImplementation(() => {});
});

describe('edit view', () => {
  it('populates the form with the requested setting', async () => {
    await loadPage('?id=s1');

    expect(
      (document.getElementById('settingName') as HTMLInputElement).value,
    ).toBe('First');
    expect(
      (document.getElementById('selectors') as HTMLTextAreaElement).value,
    ).toBe('h1');
    expect(
      (document.getElementById('format') as HTMLTextAreaElement).value,
    ).toBe('{0}');
    expect(
      (document.getElementById('urlPattern') as HTMLInputElement).value,
    ).toBe('*example.com*');
    expect(
      (document.getElementById('editSettingView') as HTMLElement).style
        .display,
    ).toBe('block');
  });

  it('saves edits and writes back only the settings list', async () => {
    await loadPage('?id=s1');
    // The popup records a new per-domain choice after this page
    // loaded: saving here must not overwrite it with the snapshot
    // this page holds.
    store.lastSelectedSettingIdDict = { 'new.example': 's2' };

    const nameInput = document.getElementById(
      'settingName',
    ) as HTMLInputElement;
    nameInput.value = 'Renamed';
    document.getElementById('saveButton')!.click();
    await flush();

    expect(storedSettings().find((s) => s.id === 's1')?.name).toBe(
      'Renamed',
    );
    expect(store.lastSelectedSettingIdDict).toEqual({
      'new.example': 's2',
    });
    expect(
      (document.getElementById('savedMessage') as HTMLElement).style
        .display,
    ).toBe('block');
  });

  it('says so instead of silently doing nothing when the setting was deleted meanwhile', async () => {
    await loadPage('?id=s1');
    store.settings = [structuredClone(settingS2)];

    document.getElementById('saveButton')!.click();
    await flush();

    expect(alertSpy).toHaveBeenCalledWith(
      expect.stringContaining('no longer exists'),
    );
    expect(storedSettings().map((s) => s.id)).toEqual(['s2']);
  });

  it('delete removes the setting and cleans dict entries pointing at it', async () => {
    await loadPage('?id=s1');

    document.getElementById('deleteButton')!.click();
    await flush();

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('"First"'),
    );
    expect(storedSettings().map((s) => s.id)).toEqual(['s2']);
    expect(store.lastSelectedSettingIdDict).toEqual({
      'other.example': 's2',
    });
  });

  it('the delete confirmation uses the name as last saved', async () => {
    await loadPage('?id=s1');
    const nameInput = document.getElementById(
      'settingName',
    ) as HTMLInputElement;
    nameInput.value = 'New Name';
    document.getElementById('saveButton')!.click();
    await flush();

    document.getElementById('deleteButton')!.click();
    await flush();

    expect(confirmSpy).toHaveBeenCalledWith(
      expect.stringContaining('"New Name"'),
    );
  });
});

describe('list view', () => {
  it('renders every stored setting', async () => {
    await loadPage('');

    const items = document.querySelectorAll('.setting-item');
    expect(items).toHaveLength(2);
    // Titles are set via innerText, which jsdom does not reflect
    // into textContent, so read the title elements directly.
    const titles = Array.from(
      document.querySelectorAll('.setting-item-title'),
    ).map((el) => (el as HTMLElement).innerText);
    expect(titles).toEqual(['First', 'Second']);
  });

  it('shows an empty message when there are no settings', async () => {
    store.settings = [];
    await loadPage('');

    expect(document.body.textContent).toContain(
      'No custom settings found.',
    );
  });

  it('export contains only the settings data, not internal storage keys', async () => {
    store.pendingPick = { settingId: 's1' };
    store['pendingPickedSelector:0000000000001:000000:x'] = {
      settingId: 's1',
      selector: '#a',
    };
    const createObjectURL = vi.fn((_blob: Blob) => 'blob:mock');
    const revokeObjectURL = vi.fn();
    Object.assign(URL, { createObjectURL, revokeObjectURL });
    await loadPage('');

    document.getElementById('exportSettings')!.click();
    await flush();

    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = createObjectURL.mock.calls[0][0] as Blob;
    const text = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as string);
      reader.onerror = () => reject(reader.error);
      reader.readAsText(blob);
    });
    const exported = JSON.parse(text) as { [key: string]: unknown };
    expect(Object.keys(exported).sort()).toEqual([
      'lastSelectedSettingIdDict',
      'settings',
    ]);
    expect(
      (exported.settings as { id: string }[]).map((s) => s.id),
    ).toEqual(['s1', 's2']);
  });

  async function importViaTextArea(json: string, mode: string) {
    promptSpy.mockReturnValue(mode);
    const textArea = document.getElementById(
      'importTextArea',
    ) as HTMLTextAreaElement;
    textArea.value = json;
    textArea.dispatchEvent(new Event('change'));
    await flush();
    return textArea;
  }

  it('import mode overwrite replaces a setting with the same ID', async () => {
    await loadPage('');
    const json = JSON.stringify({
      settings: [
        { ...settingS1, name: 'Overwritten' },
        {
          id: 's3',
          name: 'Third',
          urlPattern: '*',
          selectors: [],
          format: '{URL}',
        },
      ],
    });

    await importViaTextArea(json, 'overwrite');

    expect(alertSpy).toHaveBeenCalledWith(
      'Settings imported successfully!',
    );
    expect(storedSettings().map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(storedSettings().find((s) => s.id === 's1')?.name).toBe(
      'Overwritten',
    );
  });

  it('import mode newId keeps the existing setting and adds a copy under a fresh ID', async () => {
    await loadPage('');
    const json = JSON.stringify({
      settings: [{ ...settingS1, name: 'Copy' }],
    });

    await importViaTextArea(json, 'newId');

    const settings = storedSettings();
    expect(settings).toHaveLength(3);
    expect(settings.find((s) => s.id === 's1')?.name).toBe('First');
    const copy = settings.find((s) => s.name === 'Copy');
    expect(copy).toBeDefined();
    expect(copy!.id).not.toBe('s1');
    expect(copy!.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
  });

  it('import mode ignore skips settings whose ID already exists', async () => {
    await loadPage('');
    const json = JSON.stringify({
      settings: [
        { ...settingS1, name: 'Ignored' },
        {
          id: 's3',
          name: 'Third',
          urlPattern: '*',
          selectors: [],
          format: '{URL}',
        },
      ],
    });

    await importViaTextArea(json, 'ignore');

    expect(storedSettings().map((s) => s.id)).toEqual(['s1', 's2', 's3']);
    expect(storedSettings().find((s) => s.id === 's1')?.name).toBe(
      'First',
    );
  });

  it('importing invalid JSON reports the failure and keeps the pasted text', async () => {
    await loadPage('');

    const textArea = await importViaTextArea('{not json', 'overwrite');

    expect(alertSpy).toHaveBeenCalledWith(
      expect.stringContaining('Failed to import settings'),
    );
    expect(textArea.value).toBe('{not json');
    expect(storedSettings().map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('importing data without settings reports that none were found', async () => {
    await loadPage('');

    await importViaTextArea('{"settings": []}', 'overwrite');

    expect(alertSpy).toHaveBeenCalledWith(
      'No settings found in the imported data.',
    );
    expect(storedSettings().map((s) => s.id)).toEqual(['s1', 's2']);
  });

  it('deleting from the list also cleans dict entries pointing at it', async () => {
    await loadPage('');

    const deleteButtons = document.querySelectorAll('.delete-btn');
    expect(deleteButtons).toHaveLength(2);
    (deleteButtons[0] as HTMLButtonElement).click();
    await flush();

    expect(storedSettings().map((s) => s.id)).toEqual(['s2']);
    expect(store.lastSelectedSettingIdDict).toEqual({
      'other.example': 's2',
    });
    // The list re-renders without the deleted setting.
    expect(document.querySelectorAll('.setting-item')).toHaveLength(1);
  });
});
