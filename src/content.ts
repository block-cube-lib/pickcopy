import { Setting } from './setting.ts';
import { MessageResponse } from './message.ts';
import { MessageType } from './message_type.ts';
import { generateSelector } from './selector.ts';
import {
  addPendingPickedSelector,
  removePendingPick,
} from './storage.ts';

// This script is injected on demand (chrome.scripting, driven by the
// activeTab grant) rather than via the manifest, so it can be
// delivered more than once into the same page. The guard keeps the
// message listener single: a second registration would make every
// request handled (and answered) twice.
const contentScriptWindow = window as unknown as {
  __pickCopyContentScript?: boolean;
};

if (!contentScriptWindow.__pickCopyContentScript) {
  contentScriptWindow.__pickCopyContentScript = true;

  // Every branch responds synchronously, so the listener does not
  // need to return true (which would only be required to keep the
  // message channel open for an asynchronous sendResponse call).
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    try {
      const messageType = message.messageType;
      switch (messageType) {
        case MessageType.GetText: {
          const text = getText(message.setting);
          const response = MessageResponse.createSuccess(text);
          sendResponse(response);
          break;
        }
        case MessageType.GetUrl: {
          const response = MessageResponse.createSuccess(
            window.location.href,
          );
          sendResponse(response);
          break;
        }
        case MessageType.StartPick: {
          startPickMode(message.settingId as string);
          const response = MessageResponse.createSuccess(null);
          sendResponse(response);
          break;
        }
        default: {
          const response = MessageResponse.createError('Invalid message');
          sendResponse(response);
        }
      }
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      const errorMessage = `Error processing message: ${detail}`;
      console.error(errorMessage);
      const response = MessageResponse.createError(errorMessage);
      sendResponse(response);
    }
  });
}

// A trailing "@name" means "read this attribute" (e.g. 'a@href').
// Trailing whitespace after the name is allowed ('a@href ' still reads
// the attribute). The '@' only counts as the separator when it is not
// itself escaped: generateSelector escapes '@' characters that are
// part of the selector (a class generated from a CSS '@container'
// rule becomes '.\@container'), and those must not be mistaken for
// the separator — the value selector would lose its escape and match
// nothing.
const ATTRIBUTE_SUFFIX = /@([a-zA-Z_][\w:-]*)\s*$/;

// Split 'selector@attribute' into its two parts, or return null when
// the selector has no (unescaped) attribute suffix.
function splitAttributeSuffix(
  selector: string,
): { valueSelector: string; attribute: string } | null {
  const match = selector.match(ATTRIBUTE_SUFFIX);
  if (!match || match.index === undefined) {
    return null;
  }
  // An odd run of backslashes directly before the '@' means the '@'
  // is escaped; an even run leaves it a real separator.
  let backslashes = 0;
  for (
    let i = match.index - 1;
    i >= 0 && selector[i] === '\\';
    i--
  ) {
    backslashes++;
  }
  if (backslashes % 2 === 1) {
    return null;
  }
  const valueSelector = selector.slice(0, match.index).trimEnd();
  if (valueSelector === '') {
    return null;
  }
  return { valueSelector, attribute: match[1] };
}

function extractValue(selector: string): string {
  // One bad selector must not break the whole copy: treat it as empty.
  try {
    if (selector.trim() === '') {
      return '';
    }

    const attributeSuffix = splitAttributeSuffix(selector);
    if (attributeSuffix) {
      const { valueSelector, attribute } = attributeSuffix;
      const element = document.querySelector(valueSelector);
      if (element === null || element === undefined) {
        return '';
      }
      // No attribute -> empty string (no innerText fallback).
      if (!element.hasAttribute(attribute)) {
        return '';
      }
      return element.getAttribute(attribute) ?? '';
    }

    const element = document.querySelector(selector);
    if (element === null) {
      return '';
    }
    if (
      element instanceof HTMLTextAreaElement ||
      element instanceof HTMLInputElement ||
      element instanceof HTMLSelectElement
    ) {
      return element.value;
    }
    // HTMLElement has innerText; SVG and other elements may not, so
    // fall back to textContent for them.
    const innerText = (element as HTMLElement).innerText;
    return innerText ?? element.textContent ?? '';
  } catch (error) {
    console.warn(`Failed to extract value for selector "${selector}":`, error);
    return '';
  }
}

function getText(setting: Setting) {
  const selectors: string[] = setting.selectors ? setting.selectors : [];
  const values: string[] = selectors.map(extractValue);

  const specialValues: { [key: string]: string } = {
    Title: document.title,
    URL: window.location.href,
  };

  // Single-pass replacement: extracted values are inserted as-is, so a
  // literal "{Title}" / "{URL}" inside an extracted value is never
  // rewritten by a later replacement pass.
  const formattedString = setting.format.replace(
    /\{(\d+|Title|URL)\}/g,
    (match, key: string) => {
      if (key === 'Title' || key === 'URL') {
        return specialValues[key];
      }
      return values[Number(key)] ?? match;
    },
  );

  return formattedString;
}

// === Element picker ===
//
// Started by a StartPick message from the popup. While active, the
// hovered element is outlined and its generated selector is shown in a
// small overlay. A click confirms the pick (and is not delivered to the
// page), Esc cancels. Only the main document is supported: elements in
// iframes or shadow DOM are out of scope.

const PICKER_Z_INDEX = '2147483647';
// Marker attribute on the picker's own UI (overlay/toast), so its
// elements can be excluded from hover/click handling.
const PICKER_UI_ATTRIBUTE = 'data-copy-picker-ui';

type PickerState = {
  settingId: string;
  highlighted: Element | null;
  previousOutline: string;
  previousOutlinePriority: string;
  previousOutlineOffset: string;
  previousOutlineOffsetPriority: string;
  overlay: HTMLDivElement;
  listeners: {
    type: string;
    handler: (event: Event) => void;
    options: AddEventListenerOptions;
  }[];
};

let pickerState: PickerState | null = null;

function makePickerDiv(): HTMLDivElement {
  const div = document.createElement('div');
  div.setAttribute(PICKER_UI_ATTRIBUTE, 'true');
  div.style.cssText =
    `position: fixed; z-index: ${PICKER_Z_INDEX}; pointer-events: none;` +
    'font-family: monospace; font-size: 12px; line-height: 1.4;' +
    'color: #fff; background: rgba(33, 33, 33, 0.92);' +
    'padding: 6px 10px; border-radius: 4px; max-width: 80vw;' +
    'word-break: break-all; box-shadow: 0 2px 8px rgba(0,0,0,0.35);';
  return div;
}

// True when the event target is (or is inside) the picker's own UI.
function isPickerUiTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) {
    return false;
  }
  return target.closest(`[${PICKER_UI_ATTRIBUTE}]`) !== null;
}

// The element's inline style, or null when it has none. HTML and SVG
// elements expose `style`; other elements (e.g. some XML elements)
// may not, and touching `.style` on those must not throw.
function styleOf(element: Element): CSSStyleDeclaration | null {
  const style = (element as HTMLElement).style;
  return style !== undefined && style !== null ? style : null;
}

function clearHighlight(state: PickerState) {
  if (state.highlighted) {
    const style = styleOf(state.highlighted);
    if (style) {
      // Restore the exact previous declarations, including any
      // !important priority: assigning '' to a property whose page
      // value was !important (or vice versa) would corrupt it.
      if (state.previousOutline === '') {
        style.removeProperty('outline');
      } else {
        style.setProperty(
          'outline',
          state.previousOutline,
          state.previousOutlinePriority,
        );
      }
      if (state.previousOutlineOffset === '') {
        style.removeProperty('outline-offset');
      } else {
        style.setProperty(
          'outline-offset',
          state.previousOutlineOffset,
          state.previousOutlineOffsetPriority,
        );
      }
    }
    state.highlighted = null;
  }
}

function stopPickMode() {
  if (!pickerState) {
    return;
  }
  for (const { type, handler, options } of pickerState.listeners) {
    window.removeEventListener(type, handler, options);
  }
  clearHighlight(pickerState);
  pickerState.overlay.remove();
  pickerState = null;
}

function showPickToast(text: string) {
  const toast = makePickerDiv();
  toast.style.left = '50%';
  toast.style.bottom = '24px';
  toast.style.transform = 'translateX(-50%)';
  toast.textContent = text;
  document.documentElement.appendChild(toast);
  setTimeout(() => toast.remove(), 2500);
}

// Swallow an event completely so the page never sees it.
function swallowEvent(event: Event) {
  event.preventDefault();
  event.stopImmediatePropagation();
}

function confirmPick(state: PickerState, target: Element) {
  const confirmedSettingId = state.settingId;
  // Clean up first: even if generating or saving the selector throws,
  // the picker must not stay behind on the page.
  stopPickMode();
  void (async () => {
    try {
      const selector = generateSelector(target);
      await addPendingPickedSelector({
        settingId: confirmedSettingId,
        selector,
      });
      await removePendingPick();
      showPickToast(`Selector saved: ${selector}`);
    } catch (error) {
      console.error(`Failed to save the picked selector: ${error}`);
      showPickToast('Failed to save the selector.');
    }
  })();
}

function startPickMode(settingId: string) {
  // A second StartPick replaces the running session instead of being
  // ignored, so a stale session never lingers.
  if (pickerState) {
    stopPickMode();
  }

  const overlay = makePickerDiv();
  overlay.style.right = '12px';
  overlay.style.bottom = '12px';
  overlay.textContent = 'Click an element to copy its selector (Esc to cancel)';
  document.documentElement.appendChild(overlay);

  const state: PickerState = {
    settingId,
    highlighted: null,
    previousOutline: '',
    previousOutlinePriority: '',
    previousOutlineOffset: '',
    previousOutlineOffsetPriority: '',
    overlay,
    listeners: [],
  };

  const onMouseMove = (event: Event) => {
    const mouseEvent = event as MouseEvent;
    if (!(mouseEvent.target instanceof Element)) {
      return;
    }
    if (isPickerUiTarget(mouseEvent.target)) {
      return;
    }
    const target = mouseEvent.target;
    if (state.highlighted === target) {
      // Same element as the last move: the highlight and the selector
      // are already in place. Regenerating the selector here would
      // run querySelectorAll on every pixel of movement and make
      // large pages stutter, so only a target change does work.
      return;
    }
    clearHighlight(state);
    const style = styleOf(target);
    if (style) {
      state.previousOutline = style.getPropertyValue('outline');
      state.previousOutlinePriority = style.getPropertyPriority('outline');
      state.previousOutlineOffset = style.getPropertyValue('outline-offset');
      state.previousOutlineOffsetPriority = style.getPropertyPriority(
        'outline-offset',
      );
      style.setProperty('outline', '2px solid #2196f3');
      style.setProperty('outline-offset', '1px');
    }
    state.highlighted = target;
    try {
      overlay.textContent = generateSelector(target);
    } catch {
      overlay.textContent = '';
    }
  };

  // mousedown/mouseup and their pointer equivalents are swallowed too,
  // so picking does not focus fields, start text selection or trigger
  // drag behaviour on the page.
  const onPress = (event: Event) => {
    swallowEvent(event);
  };

  const onClick = (event: Event) => {
    swallowEvent(event);
    if (!(event.target instanceof Element)) {
      return;
    }
    if (isPickerUiTarget(event.target)) {
      return;
    }
    confirmPick(state, event.target);
  };

  // A tap is the touch equivalent of a click: swallowing touchstart
  // suppresses the compatibility mouse events, so the pick is
  // confirmed here, at the touch point.
  const onTouchEnd = (event: Event) => {
    swallowEvent(event);
    const touch = (event as TouchEvent).changedTouches[0];
    if (!touch) {
      return;
    }
    const target = document.elementFromPoint(touch.clientX, touch.clientY);
    if (!target || isPickerUiTarget(target)) {
      return;
    }
    confirmPick(state, target);
  };

  const onKeyDown = (event: Event) => {
    // While picking, no key input should reach the page (it could
    // submit forms, close dialogs, ...). Escape additionally ends
    // the pick session.
    swallowEvent(event);
    const keyEvent = event as KeyboardEvent;
    if (keyEvent.key === 'Escape') {
      stopPickMode();
      void removePendingPick();
    }
  };

  const capture: AddEventListenerOptions = { capture: true };
  // Touch listeners must not be passive: Chrome treats window-level
  // touchstart/touchmove listeners as passive by default, which would
  // silently ignore the preventDefault() that swallowing relies on.
  const captureNoPassive: AddEventListenerOptions = {
    capture: true,
    passive: false,
  };
  state.listeners = [
    { type: 'mousemove', handler: onMouseMove, options: capture },
    { type: 'mousedown', handler: onPress, options: capture },
    { type: 'mouseup', handler: onPress, options: capture },
    { type: 'pointerdown', handler: onPress, options: capture },
    { type: 'pointerup', handler: onPress, options: capture },
    { type: 'click', handler: onClick, options: capture },
    { type: 'contextmenu', handler: onPress, options: capture },
    { type: 'auxclick', handler: onPress, options: capture },
    { type: 'dblclick', handler: onPress, options: capture },
    { type: 'touchstart', handler: onPress, options: captureNoPassive },
    { type: 'touchmove', handler: onPress, options: captureNoPassive },
    { type: 'touchend', handler: onTouchEnd, options: captureNoPassive },
    { type: 'touchcancel', handler: onPress, options: captureNoPassive },
    { type: 'keydown', handler: onKeyDown, options: capture },
    // keyup/keypress are swallowed too: a key released (or repeated)
    // while picking must not reach the page either — e.g. the keyup
    // of a key pressed just before Escape cancels would otherwise
    // leak to page handlers.
    { type: 'keyup', handler: onPress, options: capture },
    { type: 'keypress', handler: onPress, options: capture },
  ];

  pickerState = state;
  // Registered on window (not document) in the capture phase, so the
  // swallowing runs before the event descends to document-level and
  // bubble-phase page handlers. It cannot pre-empt capture listeners
  // the page itself registered on window earlier: this script is
  // injected on demand, so listeners the page registered at load
  // time came first, and same-target capture listeners run in
  // registration order.
  for (const { type, handler, options } of state.listeners) {
    window.addEventListener(type, handler, options);
  }
}

// Exported for tests; the content script itself only uses these via
// the message listener above.
export { extractValue, getText };
