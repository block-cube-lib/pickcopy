// @vitest-environment jsdom
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Setting } from './setting.ts';

type ContentModule = typeof import('./content.ts');
let extractValue: ContentModule['extractValue'];
let getText: ContentModule['getText'];

// content.ts registers a chrome.runtime.onMessage listener at import
// time, so the chrome global must be stubbed before importing it.
beforeAll(async () => {
  vi.stubGlobal('chrome', {
    runtime: { onMessage: { addListener: vi.fn() } },
    storage: {
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
    },
  });
  ({ extractValue, getText } = await import('./content.ts'));
});

describe('extractValue', () => {
  it('reads the text of the matched element', () => {
    document.body.innerHTML = '<h1 id="t">Hello</h1>';
    expect(extractValue('#t')).toBe('Hello');
  });

  it('reads the value of form elements', () => {
    document.body.innerHTML = '<input id="q" value="typed text">';
    expect(extractValue('#q')).toBe('typed text');
  });

  it('reads an attribute via the @name suffix', () => {
    document.body.innerHTML =
      '<a href="https://example.com/page">link</a>';
    expect(extractValue('a@href')).toBe('https://example.com/page');
  });

  it('reads an attribute when the suffix has trailing whitespace', () => {
    document.body.innerHTML =
      '<a href="https://example.com/page">link</a>';
    expect(extractValue('a@href ')).toBe('https://example.com/page');
  });

  it('returns empty when the attribute is absent', () => {
    document.body.innerHTML = '<a>link</a>';
    expect(extractValue('a@href')).toBe('');
  });

  it('does not treat an escaped \\@ in a class as the attribute separator', () => {
    // generateSelector escapes '@' in class names (e.g. a class from
    // a CSS @container rule). Reading it back must return the
    // element's text, not an attribute lookup on a broken selector.
    document.body.innerHTML =
      '<div class="@container">container text</div>';
    expect(extractValue('div.\\@container')).toBe('container text');
  });

  it('does not split on @ inside an attribute value', () => {
    document.body.innerHTML =
      '<span data-user="@me">span text</span>';
    expect(extractValue('[data-user="@me"]')).toBe('span text');
  });

  it('returns empty for a missing element or an invalid selector', () => {
    document.body.innerHTML = '<p>only</p>';
    expect(extractValue('#nope')).toBe('');
    expect(extractValue('!!!')).toBe('');
    expect(extractValue('')).toBe('');
  });
});

describe('getText', () => {
  it('substitutes selectors, {Title} and {URL} in a single pass', () => {
    document.title = 'Page Title';
    document.body.innerHTML = '<h1>Heading</h1>';
    const setting = new Setting(
      's',
      'S',
      '*',
      ['h1'],
      '{Title}: {0} ({URL})',
    );
    expect(getText(setting)).toBe(
      `Page Title: Heading (${window.location.href})`,
    );
  });
});
