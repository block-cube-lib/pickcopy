import { parseSelectorsInput, Setting } from './setting.ts';
import {
  GetTextRequest,
  GetUrlRequest,
  MessageRequest,
  MessageResponse,
  StartPickRequest,
} from './message.ts';
import {
  loadPendingPickedEntries,
  loadPendingPick,
  loadStorageData,
  removePendingPick,
  removePendingPickedEntries,
  savePendingPick,
  saveStorageData,
} from './storage.ts';
import type { PendingPick } from './storage.ts';

const DefaultSetting = new Setting(
  'defaultSetting',
  'Default (Title and URL on separate lines)',
  '*',
  [],
  '{Title}\n{URL}',
);
const TitleAndURLSetting = new Setting(
  'titleAndURLSetting',
  'Title and URL',
  '*',
  [],
  '{Title} {URL}',
);
const MarkdownSetting = new Setting(
  'markdownSetting',
  'Markdown',
  '*',
  [],
  '[{Title}]({URL})',
);
const TitleOnlySetting = new Setting(
  'titleOnlySetting',
  'Title only',
  '*',
  [],
  '{Title}',
);

const PresetSettings = [
  DefaultSetting,
  TitleAndURLSetting,
  MarkdownSetting,
  TitleOnlySetting,
];

const isDebug = false;
const debugLog = (_message: string) => {
  // Intentionally silent: setting contents must not be written to the
  // console. Kept as a no-op so call sites do not need to change.
  if (isDebug) {
    // no-op
  }
};

const isPresetSetting = (id: string): boolean =>
  PresetSettings.some((setting) => setting.id === id);

// Which setting the popup opens with. Priority: the setting last
// used on this domain (when it still exists), then the first custom
// setting whose URL pattern matches the current URL, then Default.
// A remembered ID whose setting has been deleted falls through to
// the pattern match instead of landing on whatever custom setting
// happens to be first in the list.
function chooseInitialSettingId(
  settings: Setting[],
  url: string,
  lastSelectedId: string | null,
): string {
  if (
    lastSelectedId !== null &&
    settings.some((setting) => setting.id === lastSelectedId)
  ) {
    return lastSelectedId;
  }
  if (url !== '') {
    const patternMatch = settings.find((setting) =>
      !isPresetSetting(setting.id) && setting.isUrlMatched(url)
    );
    if (patternMatch) {
      return patternMatch.id;
    }
  }
  return DefaultSetting.id;
}

class View {
  readonly customSettingView: HTMLElement;
  readonly preview: HTMLTextAreaElement;
  readonly updatePreviewButton: HTMLButtonElement;
  readonly settingSelector: HTMLSelectElement;
  readonly addSettingButton: HTMLButtonElement;
  readonly copyButton: HTMLButtonElement;
  readonly pickElementButton: HTMLButtonElement;
  readonly editInWindowButton: HTMLButtonElement;
  readonly urlPatterFilterEnabledCheckBox: HTMLInputElement;
  readonly settingNameInput: HTMLInputElement;
  readonly saveSettingButton: HTMLButtonElement;
  readonly selectorsInput: HTMLTextAreaElement;
  readonly urlPatternInput: HTMLInputElement;
  readonly formatInput: HTMLTextAreaElement;
  readonly savedMessage: HTMLElement;
  readonly copiedMessage: HTMLElement;
  readonly errorMessage: HTMLElement;

  constructor() {
    this.customSettingView = document.getElementById(
      'customSettingView',
    )!;
    this.preview = document.getElementById(
      'preview',
    ) as HTMLTextAreaElement;
    this.updatePreviewButton = document.getElementById(
      'updatePreviewButton',
    ) as HTMLButtonElement;
    this.settingSelector = document.getElementById(
      'settingSelector',
    ) as HTMLSelectElement;
    this.addSettingButton = document.getElementById(
      'addSettingButton',
    ) as HTMLButtonElement;
    this.pickElementButton = document.getElementById(
      'pickElementButton',
    ) as HTMLButtonElement;
    this.editInWindowButton = document.getElementById(
      'editInWindowButton',
    ) as HTMLButtonElement;
    this.urlPatterFilterEnabledCheckBox = document.getElementById(
      'urlPatterFilterEnabledCheckBox',
    ) as HTMLInputElement;
    this.copyButton = document.getElementById(
      'copyButton',
    ) as HTMLButtonElement;
    this.settingNameInput = document.getElementById(
      'settingName',
    ) as HTMLInputElement;
    this.saveSettingButton = document.getElementById(
      'saveSettingButton',
    ) as HTMLButtonElement;
    this.selectorsInput = document.getElementById(
      'selectors',
    ) as HTMLTextAreaElement;
    this.selectorsInput.style.whiteSpace = 'nowrap';
    this.selectorsInput.style.overflowX = 'auto';
    this.urlPatternInput = document.getElementById(
      'urlPattern',
    ) as HTMLInputElement;
    this.formatInput = document.getElementById(
      'format',
    ) as HTMLTextAreaElement;
    this.savedMessage = document.getElementById('savedMessage')!;
    this.copiedMessage = document.getElementById('copiedMessage')!;
    this.errorMessage = document.getElementById('errorMessage')!;
  }

  showCopiedMessage() {
    this.showElement(this.copiedMessage);
  }

  showSavedMessage() {
    this.showElement(this.savedMessage);
  }

  // Errors are shown inline instead of via alert(): an alert dialog
  // can make the popup lose focus and close, leaving the message
  // unread. Errors stay up longer than the success confirmations so
  // they can actually be read.
  showErrorMessage(text: string) {
    this.errorMessage.textContent = text;
    this.showElement(this.errorMessage, 4000);
  }

  private showElement(element: HTMLElement, durationMs = 1500) {
    element.style.display = 'block';
    setTimeout(() => {
      element.style.display = 'none';
    }, durationMs);
  }

  updateSettingValue(setting: Setting) {
    this.settingNameInput.value = setting.name;
    this.urlPatternInput.value = setting.urlPattern;
    this.selectorsInput.value = setting.selectors.join('\n');
    this.formatInput.value = setting.format;

    const isPreset = isPresetSetting(setting.id);

    this.customSettingView.style.display = isPreset ? 'none' : 'block';
    // The footer (with Save) is always visible; presets cannot be saved,
    // so disable the button for them instead of hiding the footer.
    this.saveSettingButton.disabled = isPreset;

    this.setOptionText(setting.id, setting.name);
  }

  // Updates the label of the <option> for a setting. Options carry no
  // id attribute (setting IDs come from user/imported data and must
  // never be used as DOM ids), so the option is found by value within
  // this view's own <select>.
  setOptionText(id: string, name: string) {
    for (const option of Array.from(this.settingSelector.options)) {
      if (option.value === id) {
        option.textContent = name;
        return;
      }
    }
  }
}

type Dictionary<KT extends string, VT> = Record<KT, VT>;

// The hostname of an http(s) URL, or null when the URL is empty, not
// http(s), or malformed. `new URL()` throws on malformed input, and
// an uncaught throw here would abort popup initialization or a
// setting switch, so parsing always goes through this helper.
function hostnameOf(url: string): string | null {
  if (!url || !url.startsWith('http')) {
    return null;
  }
  try {
    return new URL(url).hostname;
  } catch {
    return null;
  }
}

class StorageCache {
  settings: Setting[];
  lastSelectedSettingIdDict: Dictionary<string, string>;

  constructor(
    settings: Setting[],
    lastSelectedSettingIdDict: Dictionary<string, string>,
  ) {
    this.settings = settings;
    this.lastSelectedSettingIdDict = lastSelectedSettingIdDict;
  }
}

class Model {
  settings: Setting[];
  currentSetting: Setting;
  currentUrl: string;
  storageCache: StorageCache;

  constructor() {
    this.settings = [];
    this.currentSetting = DefaultSetting;
    this.currentUrl = '';
    this.storageCache = new StorageCache([], {});
  }

  async initialize() {
    this.storageCache = await this.loadStorageCacheFromChromeStorage();
    if (this.storageCache === undefined) {
      this.storageCache = new StorageCache([], {});
      await saveStorageData(this.storageCache);
    }
    // Convert plain objects loaded from storage into Setting class instances.
    const savedSettings = this.storageCache.settings ?? [];
    this.settings = savedSettings.map((s: Setting) =>
      new Setting(s.id, s.name, s.urlPattern, s.selectors, s.format)
    );

    this.settings.unshift(...PresetSettings);
    this.currentSetting =
      this.settings.find((setting) => !isPresetSetting(setting.id)) ??
        DefaultSetting;
  }

  async loadSettings() {
    this.settings = await this.loadSettingsFromChromeStorage(null);
    this.currentSetting =
      this.settings.find((setting) => !isPresetSetting(setting.id)) ??
        DefaultSetting;
    debugLog(`Loaded settings: ${JSON.stringify(this.settings, null, 2)}`);
  }

  selectSetting(id: string) {
    this.currentSetting = this.getSettingById(id);
  }

  getSettingById(id: string): Setting {
    return this.settings.find((setting) => setting.id === id) ??
      Setting.createNew();
  }

  isCustomSetting(id: string) {
    return !PresetSettings.some((setting) => setting.id === id);
  }

  addSetting(setting: Setting) {
    this.settings.push(setting);
  }

  async loadStorageCacheFromChromeStorage() {
    // loadStorageData() always returns normalized data (settings and
    // the dict are guaranteed to exist, even on a fresh install).
    const data = await loadStorageData();
    const storageCache = new StorageCache(
      data.settings as unknown as Setting[],
      data.lastSelectedSettingIdDict,
    );
    debugLog('load storageCache from chrome storage');
    return storageCache;
  }

  async loadSettingsFromChromeStorage(url: string | null) {
    const storageCache = await this.loadStorageCacheFromChromeStorage();
    if (storageCache === undefined) {
      return [];
    }
    const readSettings = storageCache.settings;
    if (readSettings === undefined) {
      return [];
    }
    const settings = (readSettings as Setting[]).map((s) =>
      new Setting(s.id, s.name, s.urlPattern, s.selectors, s.format)
    );
    if (url !== null) {
      return settings.filter((s) => s.isUrlMatched(url));
    } else {
      return settings;
    }
  }

  async loadLastSelectedSettingIdFromChromeStorage(url: string) {
    // Return null if the URL is empty, not HTTP/HTTPS, or malformed.
    const domain = hostnameOf(url);
    if (domain === null) {
      return null;
    }
    const storageCache = await this.loadStorageCacheFromChromeStorage();
    if (storageCache === undefined) {
      return null;
    }
    const lastSelectedSettingId = storageCache.lastSelectedSettingIdDict
      ?.[domain];
    return lastSelectedSettingId;
  }

  async saveLastSelectedSettingIdToChromeStorage(
    url: string,
    settingId: string,
  ) {
    // Do not save if the URL is empty, not HTTP/HTTPS, or malformed.
    const domain = hostnameOf(url);
    if (domain === null) {
      return;
    }
    const storageCache = await this.loadStorageCacheFromChromeStorage();
    if (storageCache === undefined) {
      return;
    }
    if (!storageCache.lastSelectedSettingIdDict) {
      storageCache.lastSelectedSettingIdDict = {};
    }
    storageCache.lastSelectedSettingIdDict[domain] = settingId;
    try {
      // Write back only the dict, never the whole cache.
      await saveStorageData({
        lastSelectedSettingIdDict: storageCache.lastSelectedSettingIdDict,
      });
    } catch (error) {
      console.error(`Failed to save last selected setting: ${error}`);
    }
  }

  async saveCurrentSettingToChromeStorage() {
    const storageCache = await this.loadStorageCacheFromChromeStorage();
    if (storageCache === undefined) {
      return;
    }

    // Find the existing setting.
    const settingIndex = storageCache.settings.findIndex((s) =>
      s.id === this.currentSetting.id
    );

    if (settingIndex > -1) {
      // Update the existing setting.
      storageCache.settings[settingIndex] = this.currentSetting;
      debugLog(
        `overwrite setting: ${JSON.stringify(this.currentSetting, null, 2)}`,
      );
    } else {
      // Add a new setting.
      storageCache.settings.push(this.currentSetting);
      debugLog(
        `save new setting: ${JSON.stringify(this.currentSetting, null, 2)}`,
      );
    }

    // Write back only the settings list.
    await saveStorageData({ settings: storageCache.settings });

    // Keep the model's own cache in sync with what was just read and
    // written: without this, a setting saved here (e.g. one created
    // with the + button) is still missing from this.storageCache, and
    // code consulting the cache (the URL pattern filter's
    // saved-or-preset check) would treat it as unsaved.
    this.storageCache = storageCache;
  }
}

class App {
  private view: View;
  private model: Model;

  constructor() {
    this.view = new View();
    this.model = new Model();
  }

  async initialize() {
    await this.model.initialize();

    // Apply selectors confirmed in the element picker (if any) before
    // choosing which setting to show.
    const pickedSettingId = await this.applyPendingPickedSelectors();

    const urlResponse = await this.sendMessageToTab<string>(
      new GetUrlRequest(),
    );
    this.model.currentUrl = urlResponse?.content ??
      (await this.getActiveTabUrl());
    debugLog(`Current URL: ${this.model.currentUrl}`);

    const lastSelectedId = await this.model
      .loadLastSelectedSettingIdFromChromeStorage(this.model.currentUrl);
    if (pickedSettingId) {
      this.model.selectSetting(pickedSettingId);
    } else {
      this.model.selectSetting(
        chooseInitialSettingId(
          this.model.settings,
          this.model.currentUrl,
          lastSelectedId,
        ),
      );
    }

    this.view.updatePreviewButton.addEventListener(
      'click',
      () => this.updatePreview(),
    );

    this.view.settingSelector.addEventListener(
      'change',
      (event) => {
        const { target } = event;
        if (target instanceof HTMLSelectElement) {
          this.onSelectedSettingChanged(
            target.value,
          );
        }
      },
    );
    this.view.addSettingButton.addEventListener(
      'click',
      async () => {
        const setting = Setting.createNew();
        setting.urlPattern = this.model.currentUrl;
        this.model.addSetting(setting);
        this.model.currentSetting = setting;
        await this.updateSettingSelector();
        this.view.updateSettingValue(setting);
        await this.updatePreview();
      },
    );

    this.view.pickElementButton.addEventListener(
      'click',
      () => this.startElementPick(),
    );

    this.view.editInWindowButton.addEventListener('click', async () => {
      const settingId = this.model.currentSetting.id;
      if (isPresetSetting(settingId)) {
        this.view.showErrorMessage(
          'Preset settings cannot be edited in a new window.',
        );
        return;
      }
      // Persist first (including a brand-new, not yet saved setting):
      // the settings window loads the setting from storage, so without
      // saving it would report "not found".
      this.syncCurrentSettingFromForm();
      try {
        await this.model.saveCurrentSettingToChromeStorage();
      } catch (error) {
        console.error(`Failed to save setting before editing: ${error}`);
        this.view.showErrorMessage('Failed to save the setting.');
        return;
      }
      const url = chrome.runtime.getURL(
        `settings.html?id=${encodeURIComponent(settingId)}`,
      );
      chrome.windows.create({
        url: url,
        type: 'popup',
        width: 640,
        height: 480,
      });
    });

    this.view.urlPatterFilterEnabledCheckBox.addEventListener(
      'change',
      () => {
        this.updateSettingSelector();
      },
    );

    await this.updateSettingSelector();

    this.view.copyButton.addEventListener(
      'click',
      () => this.copyToClipboard(),
    );

    this.view.saveSettingButton.addEventListener(
      'click',
      () => this.saveCurrentSetting(),
    );

    // All form fields are mirrored into the model as they are edited,
    // using the same normalization as saving, so the preview always
    // works on exactly what would be saved.
    this.view.selectorsInput.addEventListener(
      'input',
      (event) => {
        const { target } = event;
        if (target instanceof HTMLTextAreaElement) {
          this.model.currentSetting.selectors = parseSelectorsInput(
            target.value,
          );
        }
      },
    );

    this.view.formatInput.addEventListener(
      'input',
      (event) => {
        const { target } = event;
        if (target instanceof HTMLTextAreaElement) {
          this.model.currentSetting.format = target.value;
        }
      },
    );

    this.view.settingNameInput.addEventListener(
      'input',
      (event) => {
        const { target } = event;
        if (target instanceof HTMLInputElement) {
          this.model.currentSetting.name = target.value;
        }
      },
    );

    this.view.urlPatternInput.addEventListener(
      'input',
      (event) => {
        const { target } = event;
        if (target instanceof HTMLInputElement) {
          this.model.currentSetting.urlPattern = target.value;
        }
      },
    );

    // The initial selection is applied without recording it (see
    // applySelectedSetting): opening the popup must not pin its
    // automatic choice as this domain's last-selected setting.
    this.applySelectedSetting(this.model.currentSetting.id, false);

    debugLog('App initialized');
  }

  async updateSettingSelector() {
    this.view.settingSelector.innerHTML = '';

    const isFilterEnabled = this.view.urlPatterFilterEnabledCheckBox.checked;
    let filteredSettings = this.model.settings;

    if (isFilterEnabled) {
      filteredSettings = this.model.settings.filter(
        (s) => isPresetSetting(s.id) || s.isUrlMatched(this.model.currentUrl),
      );
    }

    for (const setting of filteredSettings) {
      const option = this.addSettingSelector(setting.id, setting.name);
      option.selected = setting.id === this.model.currentSetting.id;
    }

    // When the filter excludes the current setting, the <select>
    // would show nothing selected while the form and preview still
    // display the excluded setting. Fall back to Default (or the
    // first visible setting) and sync the form and preview with it,
    // so what is selected is always what is shown. Unsaved settings
    // (just created with the + button) are exempt: they are not in
    // the list because of the filter, not because the selection is
    // stale, and the add flow syncs the form itself.
    const currentIsSavedOrPreset = isPresetSetting(
        this.model.currentSetting.id,
      ) ||
      this.model.storageCache.settings.some((s) =>
        s.id === this.model.currentSetting.id
      );
    if (
      currentIsSavedOrPreset &&
      filteredSettings.length > 0 &&
      !filteredSettings.some((s) => s.id === this.model.currentSetting.id)
    ) {
      const fallback = filteredSettings.find((s) =>
        s.id === DefaultSetting.id
      ) ?? filteredSettings[0];
      this.model.selectSetting(fallback.id);
      this.view.updateSettingValue(this.model.currentSetting);
      void this.updatePreview();
    }

    this.view.settingSelector.value = this.model.currentSetting.id;
  }

  addSettingSelector(id: string, name: string): HTMLOptionElement {
    debugLog(`addSettingSelector: id = ${id}, name = ${name}`);
    if (!(this.view.settingSelector instanceof HTMLSelectElement)) {
      throw new Error(
        'settingSelector is not HTMLSelectElement',
      );
    }
    const option = document.createElement('option');
    option.value = id;
    option.innerText = name;
    this.view.settingSelector.appendChild(option);
    return option;
  }

  async onSelectedSettingChanged(id: string) {
    await this.applySelectedSetting(id, true);
  }

  // Applies a selection to the model, the form and the preview.
  // Only an explicit user change (recordSelection = true, i.e. the
  // <select> 'change' event, or saving the setting) records the
  // choice in the per-domain last-selected dict. The initial
  // selection at popup startup must NOT be recorded: it is an
  // automatic choice (a URL pattern match or Default), and pinning
  // it would make chooseInitialSettingId prefer that remembered ID
  // on every later visit, so pattern-based auto-selection would
  // never get a chance again on any domain the popup was opened on
  // once — even after the user creates a more specific rule.
  private async applySelectedSetting(id: string, recordSelection: boolean) {
    this.model.selectSetting(id);
    debugLog(
      `Selected setting: ${id} -> ${
        JSON.stringify(this.model.currentSetting, null, 2)
      }`,
    );
    this.view.updateSettingValue(this.model.currentSetting);
    await this.updatePreview();
    if (recordSelection) {
      await this.model.saveLastSelectedSettingIdToChromeStorage(
        this.model.currentUrl,
        id,
      );
    }
  }

  // Apply selectors the element picker confirmed while the popup was
  // closed. Returns the setting ID to select, or null when there was
  // nothing applicable. Pending state is cleared once the picks have
  // been applied and saved (picks whose target setting no longer
  // exists are discarded). When saving fails, the pending state is
  // kept so the next popup session retries instead of losing the
  // picked selectors permanently.
  async applyPendingPickedSelectors(): Promise<string | null> {
    const entries = await loadPendingPickedEntries();
    if (entries.length === 0) {
      if ((await loadPendingPick()) !== null) {
        // A pick was started but never confirmed (e.g. browser closed).
        await removePendingPick();
      }
      return null;
    }

    let appliedSettingId: string | null = null;
    for (const { entry } of entries) {
      const setting = this.model.settings.find((s) =>
        s.id === entry.settingId && !isPresetSetting(s.id)
      );
      if (!setting) {
        continue; // Target setting was deleted: discard this pick.
      }
      if (!setting.selectors.includes(entry.selector)) {
        setting.selectors.push(entry.selector);
      }
      appliedSettingId = entry.settingId;
    }

    if (appliedSettingId !== null) {
      try {
        // Persist against a fresh read, not the cache loaded at
        // initialization: the settings window may have edited,
        // deleted or imported settings in the meantime, and writing
        // the stale cache back would silently undo that. The picks
        // are merged into the fresh settings; picks whose target was
        // deleted meanwhile are discarded with it.
        const fresh = await loadStorageData();
        for (const { entry } of entries) {
          const stored = fresh.settings.find((s) => s.id === entry.settingId);
          if (stored && !stored.selectors.includes(entry.selector)) {
            stored.selectors.push(entry.selector);
          }
        }
        await saveStorageData({ settings: fresh.settings });
        this.model.storageCache.settings =
          fresh.settings as unknown as Setting[];
      } catch (error) {
        console.error(`Failed to save picked selector: ${error}`);
        // Do not clear the pending state: the picks were never
        // persisted, so clearing would discard them permanently.
        return appliedSettingId;
      }
    }
    // Remove exactly the entries processed above (applied or
    // discarded): picks confirmed in another tab after they were
    // loaded live under their own keys and survive for the next
    // popup session.
    await removePendingPickedEntries(entries);
    await removePendingPick();
    return appliedSettingId;
  }

  async startElementPick() {
    const previousSetting = this.model.currentSetting;
    let createdSetting: Setting | null = null;
    // Presets have no editable selectors: create a new custom setting
    // for the current URL first (same behaviour as the + button).
    if (isPresetSetting(previousSetting.id)) {
      const setting = Setting.createNew();
      setting.urlPattern = this.model.currentUrl;
      this.model.addSetting(setting);
      this.model.currentSetting = setting;
      createdSetting = setting;
    } else {
      // Take over any unsaved edits shown in the form.
      this.syncCurrentSettingFromForm();
    }

    // The target setting must exist in storage when the popup reopens,
    // otherwise the confirmed pick would have nowhere to go.
    try {
      await this.model.saveCurrentSettingToChromeStorage();
    } catch (error) {
      console.error(`Failed to save setting before picking: ${error}`);
      await this.rollbackPickCreation(createdSetting, previousSetting);
      this.view.showErrorMessage('Failed to save the setting.');
      return;
    }

    const pendingPick: PendingPick = {
      settingId: this.model.currentSetting.id,
    };
    try {
      await savePendingPick(pendingPick);
    } catch (error) {
      // Same rollback as a failed send below: without the pending
      // pick stored, a confirmed pick would have nowhere to go, and
      // the empty setting created for a preset must not be left
      // behind either.
      console.error(`Failed to save the pending pick: ${error}`);
      await this.rollbackPickCreation(createdSetting, previousSetting);
      this.view.showErrorMessage('Failed to save the setting.');
      return;
    }

    const response = await this.sendMessageToTab<null>(
      new StartPickRequest(this.model.currentSetting.id),
    );
    if (!response || !response.isSuccess) {
      // The content script is not available on this page.
      await removePendingPick();
      await this.rollbackPickCreation(createdSetting, previousSetting);
      this.view.showErrorMessage(
        'Could not start the element picker on this page.',
      );
      return;
    }

    window.close();
  }

  // Undoes the empty setting startElementPick created for a preset
  // when picking could not start: without this, every failed attempt
  // would leave another empty setting behind, and the selector list
  // would no longer match the popup's internal state. The setting is
  // removed from the model and (if it was already saved) from
  // storage, the previous selection is restored, and the UI is
  // re-rendered from the model.
  private async rollbackPickCreation(
    createdSetting: Setting | null,
    previousSetting: Setting,
  ) {
    if (createdSetting === null) {
      // Nothing was created; just re-render the form from the model.
      this.view.updateSettingValue(this.model.currentSetting);
      return;
    }
    this.model.settings = this.model.settings.filter((s) =>
      s.id !== createdSetting.id
    );
    this.model.currentSetting = previousSetting;
    try {
      const cache = await this.model.loadStorageCacheFromChromeStorage();
      cache.settings = cache.settings.filter((s) =>
        s.id !== createdSetting.id
      );
      await saveStorageData({ settings: cache.settings });
      this.model.storageCache = cache;
    } catch (error) {
      console.error(`Failed to roll back the pick setting: ${error}`);
    }
    await this.updateSettingSelector();
    this.view.updateSettingValue(previousSetting);
  }

  async copyToClipboard() {
    const text = await this.getText();
    if (text === null) {
      // No response from the content script (e.g. chrome:// pages,
      // the Web Store or PDF viewer): do not copy an empty string.
      this.view.showErrorMessage(
        'Could not read this page. Copying is not available on this page.',
      );
      return;
    }
    // Also reflect in the preview.
    this.view.preview.value = text;
    try {
      await navigator.clipboard.writeText(text);
      this.view.showCopiedMessage();
    } catch (error) {
      console.error(`Failed to write to clipboard: ${error}`);
      this.view.showErrorMessage('Failed to copy to the clipboard.');
    }
  }

  // Copies the form's current values into the model, applying the
  // shared selector parsing. Used by every path that persists the
  // setting (Save button, Edit in Window, element picker).
  syncCurrentSettingFromForm() {
    this.model.currentSetting.name = this.view.settingNameInput.value;
    this.model.currentSetting.urlPattern = this.view.urlPatternInput.value;
    this.model.currentSetting.selectors = parseSelectorsInput(
      this.view.selectorsInput.value,
    );
    this.model.currentSetting.format = this.view.formatInput.value;
  }

  async saveCurrentSetting() {
    this.syncCurrentSettingFromForm();
    try {
      await this.model.saveCurrentSettingToChromeStorage();
    } catch (error) {
      console.error(`Failed to save setting: ${error}`);
      this.view.showErrorMessage('Failed to save the setting.');
      return;
    }
    // Remember the saved setting as this domain's last selection, so
    // a newly created setting is what the popup opens with next time
    // on this site instead of falling back to Default.
    await this.model.saveLastSelectedSettingIdToChromeStorage(
      this.model.currentUrl,
      this.model.currentSetting.id,
    );
    this.view.setOptionText(
      this.model.currentSetting.id,
      this.model.currentSetting.name,
    );

    this.view.showSavedMessage();
  }

  showMessage(message: HTMLElement) {
    message.style.display = 'block';
    setTimeout(() => {
      message.style.display = 'none';
    }, 1500);
  }

  // Monotonic sequence for preview requests: getText() answers
  // asynchronously, and a slow answer for an earlier selection must
  // not overwrite the preview of a newer one.
  private previewRequestSequence = 0;

  async updatePreview() {
    const requestId = ++this.previewRequestSequence;
    const text = await this.getText() ?? '';
    if (requestId !== this.previewRequestSequence) {
      return; // A newer preview was requested in the meantime.
    }
    this.view.preview.value = text;
    debugLog(`Preview updated: ${text}`);
  }

  async getText(): Promise<string | null> {
    const request = new GetTextRequest(this.model.currentSetting);
    const response = await this.sendMessageToTab<string>(request);
    if (!response || !response.isSuccess) {
      // No response, or the content script reported an error.
      return null;
    }
    debugLog('GetText succeeded');
    return response.content ?? '';
  }

  // Fallback for the current URL, used when the content script does
  // not answer (e.g. a page where on-demand injection is not
  // allowed). The activeTab permission makes the active tab's URL
  // available here.
  async getActiveTabUrl(): Promise<string> {
    try {
      const tabs = await chrome.tabs.query({
        active: true,
        currentWindow: true,
      });
      return tabs[0]?.url ?? '';
    } catch (error) {
      console.error(`Failed to query the active tab: ${error}`);
      return '';
    }
  }

  async sendMessageToTab<T>(
    request: MessageRequest,
  ): Promise<MessageResponse<T> | null> {
    debugLog(`sendMessageToTab: request = ${JSON.stringify(request, null, 2)}`);
    const tabs = await chrome.tabs.query({
      active: true,
      currentWindow: true,
    });
    if (tabs.length === 0) {
      return null;
    }
    const tabId = tabs[0].id;
    if (tabId === undefined) {
      return null;
    }

    const response = await this.trySendMessageToTab<T>(tabId, request, true);
    if (response !== null) {
      return response;
    }
    // The content script is injected on demand (chrome.scripting,
    // backed by the activeTab grant), not via the manifest, so it is
    // normally not running yet: inject it and retry once. On pages
    // where injection is not allowed (chrome:// pages, the Web
    // Store, ...) this fails too, and the caller keeps the existing
    // "not available on this page" handling.
    if (await this.ensureContentScript(tabId)) {
      return this.trySendMessageToTab<T>(tabId, request);
    }
    return null;
  }

  private async trySendMessageToTab<T>(
    tabId: number,
    request: MessageRequest,
    quietProbe = false,
  ): Promise<MessageResponse<T> | null> {
    try {
      const response: MessageResponse<T> = await chrome.tabs.sendMessage(
        tabId,
        request,
      );
      if (response.errorMessage) {
        console.error(`Error: ${response.errorMessage}`);
      }
      debugLog(`response = ${JSON.stringify(response, null, 2)}`);
      return response;
    } catch (error) {
      // The first attempt doubles as a probe: with on-demand
      // injection the content script is normally not running yet, so
      // its failure is expected on every first use and must not be
      // logged as an error — it would fill the extension's error log
      // during perfectly normal use. A failure of the retry after
      // injection is a real problem and stays an error.
      if (!quietProbe) {
        console.error(`Error sending message: ${error}`);
      }
      return null;
    }
  }

  // Injects the bundled content script into the tab. The script
  // itself guards against registering its listener twice, so calling
  // this when it is already running is harmless.
  private async ensureContentScript(tabId: number): Promise<boolean> {
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });
      return true;
    } catch (error) {
      console.error(`Failed to inject the content script: ${error}`);
      return false;
    }
  }
}

export { App, chooseInitialSettingId, PresetSettings };
