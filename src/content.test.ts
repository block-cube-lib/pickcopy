// @vitest-environment jsdom
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Setting } from './setting.ts';
import { MessageType } from './message_type.ts';

type ContentModule = typeof import('./content.ts');
let extractValue: ContentModule['extractValue'];
let getText: ContentModule['getText'];
type MessageListener = (
  message: {
    messageType: MessageType;
    settingId?: string;
    setting?: unknown;
  },
  sender: unknown,
  sendResponse: (response: unknown) => void,
) => void;
let messageListener: MessageListener;

async function flush(times = 8) {
  for (let i = 0; i < times; i++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// Replaces the no-op storage stub with an in-memory one and
// returns the backing object, so picker tests can see what the
// content script stored.
function captureStorage(): { [key: string]: unknown } {
  const data: { [key: string]: unknown } = {};
  const local = chrome.storage.local as unknown as {
    get: ReturnType<typeof vi.fn>;
    set: ReturnType<typeof vi.fn>;
    remove: ReturnType<typeof vi.fn>;
  };
  local.get.mockImplementation(
    async (keys: string | string[] | null) => {
      if (keys === null) {
        return { ...data };
      }
      const out: { [key: string]: unknown } = {};
      for (const key of Array.isArray(keys) ? keys : [keys]) {
        if (key in data) {
          out[key] = data[key];
        }
      }
      return out;
    },
  );
  local.set.mockImplementation(
    async (items: { [key: string]: unknown }) => {
      Object.assign(data, items);
    },
  );
  local.remove.mockImplementation(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      delete data[key];
    }
  });
  return data;
}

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

  it('reads the value of a textarea', () => {
    document.body.innerHTML =
      '<textarea id="ta">line one\nline two</textarea>';
    expect(extractValue('#ta')).toBe('line one\nline two');
  });

  it('reads the selected value of a select element', () => {
    document.body.innerHTML =
      '<select id="sel"><option value="a">A</option>' +
      '<option value="b" selected>B</option></select>';
    expect(extractValue('#sel')).toBe('b');
  });

  it('reads the text of an SVG element via textContent', () => {
    document.body.innerHTML =
      '<svg><text id="svgt">svg text</text></svg>';
    expect(extractValue('#svgt')).toBe('svg text');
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

  it('never rewrites placeholders that appear inside an extracted value', () => {
    document.title = 'Real Title';
    document.body.innerHTML = '<p id="v">{Title} and {URL}</p>';
    const setting = new Setting('s', 'S', '*', ['#v'], '[{0}]');
    // Single-pass replacement: the extracted text is inserted
    // as-is, so its literal "{Title}" / "{URL}" survive.
    expect(getText(setting)).toBe('[{Title} and {URL}]');
  });
});

describe('message listener', () => {
  function callListener(message: unknown): {
    isSuccess: boolean;
    content: unknown;
    errorMessage: string;
  } {
    const sendResponse = vi.fn();
    messageListener(message as never, null, sendResponse);
    expect(sendResponse).toHaveBeenCalledTimes(1);
    return sendResponse.mock.calls[0][0] as {
      isSuccess: boolean;
      content: unknown;
      errorMessage: string;
    };
  }

  it('answers GetText with the formatted text', () => {
    document.body.innerHTML = '<h1>Heading</h1>';
    const response = callListener({
      messageType: MessageType.GetText,
      setting: { selectors: ['h1'], format: '{0}!' },
    });
    expect(response.isSuccess).toBe(true);
    expect(response.content).toBe('Heading!');
  });

  it('answers GetUrl with the page URL', () => {
    const response = callListener({ messageType: MessageType.GetUrl });
    expect(response.isSuccess).toBe(true);
    expect(response.content).toBe(window.location.href);
  });

  it('answers an error for an unknown message type', () => {
    const response = callListener({ messageType: 999 });
    expect(response.isSuccess).toBe(false);
    expect(response.errorMessage).toBe('Invalid message');
  });

  it('answers an error when handling the message throws', () => {
    const response = callListener({
      messageType: MessageType.GetText,
      setting: { selectors: [], format: undefined },
    });
    expect(response.isSuccess).toBe(false);
    expect(response.errorMessage).toContain('Error processing message');
  });
});

describe('element picker', () => {
  afterEach(() => {
    // Always leave pick mode so state does not leak between tests.
    pressEscape();
    document.body.innerHTML = '';
    // Toasts are appended to <html>, not <body>, and remove
    // themselves only after a timeout: clear any that are left.
    document
      .querySelectorAll('[data-copy-picker-ui]')
      .forEach((el) => el.remove());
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

  it('swallows keyup and keypress so they never reach the page', () => {
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    const pageHandler = vi.fn();
    document.addEventListener('keyup', pageHandler);
    document.addEventListener('keypress', pageHandler);
    startPick();
    try {
      target.dispatchEvent(
        new KeyboardEvent('keyup', { key: 'a', bubbles: true }),
      );
      target.dispatchEvent(
        new KeyboardEvent('keypress', { key: 'a', bubbles: true }),
      );
      expect(pageHandler).not.toHaveBeenCalled();
    } finally {
      document.removeEventListener('keyup', pageHandler);
      document.removeEventListener('keypress', pageHandler);
    }
  });

  it('confirms a pick on click and stores the generated selector', async () => {
    const data = captureStorage();
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    startPick();

    target.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush();

    // The pick is stored under its own storage key, and the picker
    // reports success via its toast.
    expect(Object.values(data)).toEqual([
      { settingId: 's1', selector: '#target' },
    ]);
    const toast = document.querySelector('[data-copy-picker-ui]');
    expect(toast?.textContent).toBe('Selector saved: #target');
  });

  it('confirms a pick on tap (touchend)', async () => {
    const data = captureStorage();
    document.body.innerHTML = '<p id="target">hi</p>';
    const target = document.getElementById('target')!;
    // jsdom has no layout engine, so elementFromPoint is stubbed
    // to resolve the tap coordinates to the target.
    Object.defineProperty(document, 'elementFromPoint', {
      value: () => target,
      configurable: true,
    });
    startPick();

    const touchEnd = new Event('touchend', {
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(touchEnd, 'changedTouches', {
      value: [{ clientX: 5, clientY: 5 }],
    });
    target.dispatchEvent(touchEnd);
    await flush();

    expect(Object.values(data)).toEqual([
      { settingId: 's1', selector: '#target' },
    ]);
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

// Must run last: it resets the module registry and re-imports
// content.ts against a fresh chrome stub.
describe('double injection guard', () => {
  it('does not register a second listener when injected again', async () => {
    vi.resetModules();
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
    // The guard flag set by the first injection is still on window,
    // so the second injection must not register another listener.
    await import('./content.ts');
    expect(addListener).not.toHaveBeenCalled();
  });
});
