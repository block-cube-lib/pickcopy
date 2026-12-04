import { parseSelectorsInput, Setting } from './setting.ts';
import { parseImportedSettings } from './setting_import.ts';
import { loadStorageData, saveStorageData } from './storage.ts';

type StorageCache = {
  settings: Setting[];
  lastSelectedSettingIdDict: { [key: string]: string };
};

// Loads the settings data in normalized form: settings and the
// last-selected dict are always present, even on a fresh install.
async function loadCache(): Promise<StorageCache> {
  const data = await loadStorageData();
  return {
    settings: data.settings as unknown as Setting[],
    lastSelectedSettingIdDict: data.lastSelectedSettingIdDict,
  };
}

class SettingsPage {
  private settingId: string | null = null;
  private setting: Setting | null = null;

  // View Containers
  private editSettingView = document.getElementById(
    'editSettingView',
  ) as HTMLElement;
  private allSettingsView = document.getElementById(
    'allSettingsView',
  ) as HTMLElement;

  // Edit View Elements
  private nameInput = document.getElementById(
    'settingName',
  ) as HTMLInputElement;
  private selectorsInput = document.getElementById(
    'selectors',
  ) as HTMLTextAreaElement;
  private formatInput = document.getElementById(
    'format',
  ) as HTMLTextAreaElement;
  private urlPatternInput = document.getElementById(
    'urlPattern',
  ) as HTMLInputElement;
  private saveButton = document.getElementById(
    'saveButton',
  ) as HTMLButtonElement;
  private deleteButton = document.getElementById(
    'deleteButton',
  ) as HTMLButtonElement;
  private savedMessage = document.getElementById('savedMessage') as HTMLElement;

  // All Settings View Elements
  private settingsList = document.getElementById('settingsList') as HTMLElement;
  private exportSettingsButton = document.getElementById(
    'exportSettings',
  ) as HTMLButtonElement;
  private importFileInput = document.getElementById(
    'importFile',
  ) as HTMLInputElement;
  private importFileButton = document.getElementById(
    'importFileButton',
  ) as HTMLButtonElement;
  private importPasteButton = document.getElementById(
    'importPasteButton',
  ) as HTMLButtonElement;
  private importTextArea = document.getElementById(
    'importTextArea',
  ) as HTMLTextAreaElement;

  constructor() {
    const urlParams = new URLSearchParams(window.location.search);
    this.settingId = urlParams.get('id');
    this.initialize();
  }

  private async initialize() {
    if (this.settingId) {
      // Show Edit Setting View
      this.editSettingView.style.display = 'block';
      this.allSettingsView.style.display = 'none';

      await this.loadSetting();
      this.populateForm();
      this.saveButton.addEventListener('click', () => this.saveSetting());
      this.deleteButton.addEventListener('click', () => this.deleteSetting());
    } else {
      // Show All Settings View
      this.editSettingView.style.display = 'none';
      this.allSettingsView.style.display = 'block';

      await this.loadAllSettingsList();
      this.exportSettingsButton.addEventListener(
        'click',
        () => this.exportSettings(),
      );
      this.importFileButton.addEventListener(
        'click',
        () => this.importFileInput.click(),
      );
      this.importFileInput.addEventListener(
        'change',
        (e) => this.handleFileImport(e),
      );
      this.importPasteButton.addEventListener('click', () => {
        this.importTextArea.style.display =
          this.importTextArea.style.display === 'none' ? 'block' : 'none';
      });
      this.importTextArea.addEventListener(
        'change',
        (e) => this.handleTextImport(e),
      );
    }
  }

  // === Edit Setting View Implementation ===

  private async loadSetting() {
    const cache = await loadCache();
    const savedSettings = cache.settings ?? [];
    this.setting = savedSettings.find((s) => s.id === this.settingId) ?? null;
  }

  private populateForm() {
    if (!this.setting) {
      const error = document.createElement('h1');
      error.textContent =
        `Error: Setting with ID "${this.settingId}" not found.`;
      document.body.replaceChildren(error);
      return;
    }
    this.nameInput.value = this.setting.name;
    this.selectorsInput.value = this.setting.selectors.join('\n');
    this.formatInput.value = this.setting.format;
    this.urlPatternInput.value = this.setting.urlPattern;
  }

  private async saveSetting() {
    if (!this.setting || !this.settingId) return;

    // Reload immediately before writing, and write back only the
    // settings list: saving the whole cache would also write the
    // last-selected dict as loaded here, erasing choices the popup
    // recorded in the meantime.
    const cache = await loadCache();
    const settings = cache.settings ?? [];
    const settingIndex = settings.findIndex((s) => s.id === this.settingId);

    if (settingIndex === -1) {
      // The setting was deleted (e.g. from the list view) after this
      // window opened. Say so instead of silently doing nothing.
      alert(
        'This setting no longer exists. It may have been deleted in another window.',
      );
      return;
    }

    const updatedSetting = new Setting(
      this.settingId,
      this.nameInput.value,
      this.urlPatternInput.value,
      parseSelectorsInput(this.selectorsInput.value),
      this.formatInput.value,
    );
    settings[settingIndex] = updatedSetting;
    try {
      await saveStorageData({ settings });
    } catch (e) {
      alert(`Failed to save the setting: ${e}`);
      return;
    }
    // Keep the in-memory copy current, so e.g. the Delete
    // confirmation below refers to the setting by its new name.
    this.setting = updatedSetting;
    this.showSavedMessage();
  }

  private async deleteSetting() {
    if (
      !confirm(
        `Are you sure you want to delete the setting "${this.setting?.name}"?`,
      )
    ) {
      return;
    }
    const cache = await loadCache();
    cache.settings = (cache.settings ?? []).filter((s) =>
      s.id !== this.settingId
    );

    // also clean up last selected setting if it was this one
    if (cache.lastSelectedSettingIdDict && this.settingId) {
      for (const domain of Object.keys(cache.lastSelectedSettingIdDict)) {
        if (cache.lastSelectedSettingIdDict[domain] === this.settingId) {
          delete cache.lastSelectedSettingIdDict[domain];
        }
      }
    }

    try {
      await saveStorageData(cache);
    } catch (e) {
      alert(`Failed to delete the setting: ${e}`);
      return;
    }
    window.close();
  }

  private showSavedMessage() {
    this.savedMessage.style.display = 'block';
    setTimeout(() => {
      this.savedMessage.style.display = 'none';
    }, 2000);
  }

  // === All Settings View Implementation ===

  private async loadAllSettingsList() {
    const cache = await loadCache();
    const settings = cache.settings ?? [];
    this.settingsList.innerHTML = '';

    if (settings.length === 0) {
      const empty = document.createElement('div');
      empty.style.cssText =
        'color: #666; font-style: italic; margin-bottom: 15px;';
      empty.textContent = 'No custom settings found.';
      this.settingsList.appendChild(empty);
      return;
    }

    for (const setting of settings) {
      const div = document.createElement('div');
      div.className = 'setting-item';

      const title = document.createElement('div');
      title.className = 'setting-item-title';
      title.innerText = setting.name || '(Unnamed)';

      const makeDetail = (label: string, value: string) => {
        const div = document.createElement('div');
        div.className = 'setting-item-detail';
        const strong = document.createElement('strong');
        strong.textContent = `${label}:`;
        div.appendChild(strong);
        div.appendChild(document.createTextNode(` ${value}`));
        return div;
      };

      const pattern = makeDetail('Pattern', setting.urlPattern || '*');
      const selectors = makeDetail(
        'Selectors',
        setting.selectors.join(', ') || '(None)',
      );
      const format = makeDetail('Format', setting.format);

      const deleteBtn = document.createElement('button');
      deleteBtn.className = 'delete-btn';
      deleteBtn.innerText = 'Delete';
      deleteBtn.addEventListener('click', async () => {
        if (confirm(`Are you sure you want to delete "${setting.name}"?`)) {
          // Reload fresh data instead of writing back the snapshot
          // captured when the list was rendered.
          const freshCache = await loadCache();
          freshCache.settings = freshCache.settings.filter((s) =>
            s.id !== setting.id
          );

          // also clean up last selected setting if it was this one
          for (
            const domain of Object.keys(freshCache.lastSelectedSettingIdDict)
          ) {
            if (freshCache.lastSelectedSettingIdDict[domain] === setting.id) {
              delete freshCache.lastSelectedSettingIdDict[domain];
            }
          }

          try {
            await saveStorageData(freshCache);
          } catch (e) {
            alert(`Failed to delete the setting: ${e}`);
            return;
          }
          this.loadAllSettingsList();
        }
      });

      div.appendChild(title);
      div.appendChild(pattern);
      div.appendChild(selectors);
      div.appendChild(format);
      div.appendChild(deleteBtn);
      this.settingsList.appendChild(div);
    }
  }

  private async exportSettings() {
    const cache = await loadCache();
    // Export only the settings data itself: internal keys (such as
    // the picker's pending state) are not part of a settings backup.
    const exportData = {
      settings: cache.settings,
      lastSelectedSettingIdDict: cache.lastSelectedSettingIdDict,
    };
    // Go through a Blob: a data: URL has a length limit that a large
    // settings backup can exceed, silently truncating the export.
    const blob = new Blob([JSON.stringify(exportData, null, 2)], {
      type: 'application/json',
    });
    const url = URL.createObjectURL(blob);
    const downloadAnchorNode = document.createElement('a');
    downloadAnchorNode.setAttribute('href', url);
    downloadAnchorNode.setAttribute('download', 'pickcopy_settings.json');
    document.body.appendChild(downloadAnchorNode);
    downloadAnchorNode.click();
    downloadAnchorNode.remove();
    URL.revokeObjectURL(url);
  }

  private handleFileImport(event: Event) {
    const target = event.target as HTMLInputElement;
    const file = target.files?.[0];
    // Reset the input so choosing the same file again fires 'change'
    // (and re-imports) instead of being silently ignored.
    target.value = '';
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      const json = e.target?.result as string;
      const modeInput = prompt(
        "Enter import mode: 'overwrite', 'newId', or 'ignore'",
        'overwrite',
      );
      const mode = modeInput?.trim() as 'overwrite' | 'newId' | 'ignore' | null;
      if (mode && ['overwrite', 'newId', 'ignore'].includes(mode)) {
        this.importSettings(json, mode);
      } else if (modeInput !== null) {
        alert('Invalid mode. Import cancelled.');
      }
    };
    reader.onerror = () => {
      alert('Failed to read the selected file.');
    };
    reader.readAsText(file);
  }

  private async handleTextImport(event: Event) {
    const target = event.target as HTMLTextAreaElement;
    const json = target.value;
    if (!json.trim()) return;

    const modeInput = prompt(
      "Enter import mode: 'overwrite', 'newId', or 'ignore'",
      'overwrite',
    );
    const mode = modeInput?.trim() as 'overwrite' | 'newId' | 'ignore' | null;
    if (mode && ['overwrite', 'newId', 'ignore'].includes(mode)) {
      // Clear the pasted text only once the import actually
      // succeeded, so a failed import can be fixed and retried
      // instead of re-pasted.
      const succeeded = await this.importSettings(json, mode);
      if (succeeded) {
        this.importTextArea.value = '';
        this.importTextArea.style.display = 'none';
      }
    } else if (modeInput !== null) {
      alert('Invalid mode. Import cancelled.');
    }
  }

  private async importSettings(
    json: string,
    mode: 'overwrite' | 'newId' | 'ignore',
  ): Promise<boolean> {
    try {
      const importedData: unknown = JSON.parse(json);
      // All entries are validated and normalized (invalid entries are
      // dropped, preset-ID collisions are re-assigned new UUIDs).
      const importedSettings = parseImportedSettings(importedData);

      if (importedSettings.length === 0) {
        alert('No settings found in the imported data.');
        return false;
      }

      // Reload immediately before writing, and write back only the
      // settings list (see saveSetting): the dict in this snapshot
      // must not overwrite choices the popup recorded meanwhile.
      const cache = await loadCache();
      const currentSettings = cache.settings ?? [];
      const currentSettingsMap = new Map(currentSettings.map((s) => [s.id, s]));

      for (const imported of importedSettings) {
        const existing = currentSettingsMap.get(imported.id);
        if (existing) {
          if (mode === 'overwrite') {
            currentSettingsMap.set(imported.id, imported);
          } else if (mode === 'newId') {
            const newId = crypto.randomUUID();
            currentSettingsMap.set(newId, {
              ...imported,
              id: newId,
            } as Setting);
          }
          // if 'ignore', do nothing
        } else {
          currentSettingsMap.set(imported.id, imported);
        }
      }

      await saveStorageData({
        settings: Array.from(currentSettingsMap.values()),
      });
      alert('Settings imported successfully!');
      this.loadAllSettingsList();
      return true;
    } catch (e) {
      alert(`Failed to import settings: ${e}`);
      return false;
    }
  }
}

new SettingsPage();
