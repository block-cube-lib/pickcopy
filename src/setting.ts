class Setting {
  id: string;
  name: string;
  urlPattern: string;
  selectors: string[];
  format: string;

  constructor(
    id: string,
    name: string,
    urlPattern: string,
    selectors: string[],
    format: string,
  ) {
    this.id = id;
    this.name = name;
    this.urlPattern = urlPattern;
    this.selectors = selectors;
    this.format = format;
  }

  static createNew() {
    const id = crypto.randomUUID();
    return new Setting(id, '', '', [], '');
  }

  isUrlMatched(url: string) {
    if (!this.urlPattern) {
      return false;
    }

    // Glob match where '*' is the only wildcard and the pattern must
    // cover the whole URL. Implemented as a sequential scan (prefix,
    // then each middle literal in order via indexOf, then suffix)
    // instead of a RegExp: converting '*' to '.*' lets a pattern with
    // many '*'s backtrack exponentially on long non-matching URLs
    // (ReDoS) and freeze the popup, while the scan below is linear in
    // the number of pattern segments. Every other character —
    // including RegExp metacharacters — is matched literally.
    const parts = this.urlPattern.split('*');
    if (parts.length === 1) {
      return url === this.urlPattern;
    }

    if (!url.startsWith(parts[0])) {
      return false;
    }
    let position = parts[0].length;
    for (let i = 1; i < parts.length - 1; i++) {
      const index = url.indexOf(parts[i], position);
      if (index === -1) {
        return false;
      }
      position = index + parts[i].length;
    }
    const last = parts[parts.length - 1];
    if (last === '') {
      return true;
    }
    return url.length - last.length >= position && url.endsWith(last);
  }
}

// Shared parsing for the multi-line selectors textarea: one selector
// per line, each line trimmed (so pasted Windows-style "\r\n" input
// does not leave a stray "\r" on the selector), and blank lines are
// dropped. The popup's live input handler, the popup's save path and
// the settings page all use this, so the selectors the preview works
// with while editing are exactly the ones that end up saved (and {n}
// placeholders in the format never shift between preview and a saved
// setting).
function parseSelectorsInput(text: string): string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '');
}

export { parseSelectorsInput, Setting };
