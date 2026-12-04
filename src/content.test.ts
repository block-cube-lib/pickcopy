// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Setting } from './setting.ts';
import { MessageType } from './message_type.ts';

type ContentModule = typeof import('./content.ts');
let extractValue: ContentModule['extractValue'];
let getText: ContentModule['getText'];
type MessageListener = (
  message: { messageType: MessageType; settingId?: string },
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => void;
let messageListener: MessageListener;

// content.ts registers a chrome.runtime.onMessage listener at import
// time, so the chrome global must be stubbed before importing it.
beforeAll(async () => {
  const addListener = vi.fn();
  vi.stubGlobal('chrome', {
    runtime: { onMessage: { addListener } },
    storage: {
      local: {
        get: vi.fn(async () => ({})),
        set: vi.fn(async () => {}),
        remove: vi.fn(async () => {}),
      },
    },
  });
  ({ extractValue, getText } = await import('./content.ts'));
  messageListener = addListener.mock.calls[0][0] as MessageListener;
});

function startPick() {
  messageListener(
    { messageType: MessageType.StartPick, settingId: 's1' },
    null,
    vi.fn(),
  );
}

function pressEscape() {
  window.dispatchEvent(
    new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
  );
}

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

describe('element picker', () => {
  afterEach(() => {
    // Always leave pick mode so state does not leak between tests.
    pressEscape();
    document.body.innerHTML = '';
  });

  it('highlights the hovered element and shows its selector', () => {
    document.body.innerHTML = '<p id="target">hi</p><p>other</p>';
    const target = document.getElementById('target')!;
    startPick();
    expect(
      document.querySelector('[data-copy-picker-ui]'),
    ).not.toBeNull();

    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(target.style.getPropertyValue('outline')).toBe(
      '2px solid rgb(33, 150, 243)',
    );
    const overlay = document.querySelector('[data-copy-picker-ui]')!;
    expect(overlay.textContent).toBe('#target');
  });

  it('does not regenerate the selector while moving within one element', () => {
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    startPick();
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    const spy = vi.spyOn(document, 'querySelectorAll');
    try {
      target.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true }),
      );
      target.dispatchEvent(
        new MouseEvent('mousemove', { bubbles: true }),
      );
      // generateSelector verifies uniqueness via querySelectorAll;
      // on an unchanged target it must not run at all.
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('restores the previous outline exactly when the highlight moves on', () => {
    document.body.innerHTML =
      '<p id="a">A</p><p id="b">B</p>';
    const a = document.getElementById('a')!;
    const b = document.getElementById('b')!;
    a.style.setProperty('outline', '1px dashed red');
    startPick();

    a.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(a.style.getPropertyValue('outline')).toBe('2px solid rgb(33, 150, 243)');

    b.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(a.style.getPropertyValue('outline')).toBe('1px dashed red');
    expect(b.style.getPropertyValue('outline')).toBe('2px solid rgb(33, 150, 243)');
  });

  it('swallows key input so it never reaches the page', () => {
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    const pageHandler = vi.fn();
    document.addEventListener('keydown', pageHandler);
    startPick();
    try {
      target.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'a', bubbles: true }),
      );
      expect(pageHandler).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keydown', pageHandler);
    }
  });

  it('swallows context menu and middle-click while picking', () => {
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    const pageHandler = vi.fn();
    document.addEventListener('contextmenu', pageHandler);
    document.addEventListener('auxclick', pageHandler);
    startPick();
    try {
      target.dispatchEvent(
        new MouseEvent('contextmenu', { bubbles: true }),
      );
      target.dispatchEvent(
        new MouseEvent('auxclick', { bubbles: true }),
      );
      expect(pageHandler).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('contextmenu', pageHandler);
      document.removeEventListener('auxclick', pageHandler);
    }
  });

  it('ends pick mode on Escape and removes the overlay', () => {
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    startPick();
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(target.style.getPropertyValue('outline')).toBe(
      '2px solid rgb(33, 150, 243)',
    );

    pressEscape();

    expect(document.querySelector('[data-copy-picker-ui]')).toBeNull();
    expect(target.style.getPropertyValue('outline')).toBe('');
    // Further mouse movement no longer highlights anything.
    target.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));
    expect(target.style.getPropertyValue('outline')).toBe('');
  });
});
