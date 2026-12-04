// Pure logic for generating a CSS selector that identifies one element.
//
// Used by the element picker in the content script. Scope notes:
// - Only the main document is supported: elements inside iframes or
//   shadow DOM are out of scope.
// - The returned selector is verified with
//   `document.querySelectorAll(selector).length === 1` whenever possible;
//   if no unique selector can be built, the full ancestor path is
//   returned as a best effort.

// Fallback identifier escaping, used only when CSS.escape is not
// available. The standard CSS.escape is preferred; this fallback exists
// because some environments do not provide it (notably jsdom, which the
// unit tests run in, has no CSS.escape). It follows the CSSOM
// "serialize an identifier" algorithm: control characters and digits
// in leading positions are escaped as code points ("\31 " style), a
// lone "-" is escaped as "\-", and any other character that is not
// identifier-safe gets a plain backslash escape.
function escapeIdentFallback(value: string): string {
  let result = '';
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    const ch = value[i];
    if (code === 0x00) {
      // NULL is serialized as the replacement character.
      result += '�';
    } else if (
      (code >= 0x01 && code <= 0x1f) || code === 0x7f ||
      // A digit as the first character, or as the second character
      // after a leading "-", would be read as part of an escape or a
      // dimension, so it is escaped as a code point.
      (i === 0 && code >= 0x30 && code <= 0x39) ||
      (i === 1 && code >= 0x30 && code <= 0x39 && value[0] === '-')
    ) {
      result += `\\${code.toString(16)} `;
    } else if (i === 0 && ch === '-' && value.length === 1) {
      result += '\\-';
    } else if (
      code >= 0x80 || ch === '-' || ch === '_' ||
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a)
    ) {
      result += ch;
    } else {
      result += `\\${ch}`;
    }
  }
  return result;
}

// Escape a value for use as a CSS identifier (id or class name).
function escapeIdent(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return escapeIdentFallback(value);
}

function classNamesOf(element: Element): string[] {
  const classAttr = element.getAttribute('class');
  if (!classAttr) {
    return [];
  }
  return classAttr.split(/\s+/).filter((name) => name !== '');
}

// One path segment for an element: tag name, its classes, and
// :nth-of-type() when siblings share the same tag name.
function segmentOf(element: Element): string {
  // HTML elements report tagName in uppercase and selectors match
  // them case-insensitively, so lowercase for a canonical form. In
  // XML and SVG documents tag names are case-sensitive (e.g. an SVG
  // <foreignObject> or an XML <FooBar>), and lowercasing there would
  // produce a selector that matches nothing, so keep the original
  // case outside the HTML namespace.
  const tag = element.namespaceURI === 'http://www.w3.org/1999/xhtml'
    ? element.tagName.toLowerCase()
    : element.tagName;
  let segment = tag;
  const classes = classNamesOf(element);
  if (classes.length > 0) {
    segment += `.${classes.map(escapeIdent).join('.')}`;
  }

  const parent = element.parentElement;
  if (parent) {
    const sameTagSiblings = Array.from(parent.children).filter(
      (child) => child.tagName === element.tagName,
    );
    if (sameTagSiblings.length > 1) {
      segment += `:nth-of-type(${sameTagSiblings.indexOf(element) + 1})`;
    }
  }
  return segment;
}

function isUnique(selector: string, element: Element, doc: Document): boolean {
  try {
    const matches = doc.querySelectorAll(selector);
    return matches.length === 1 && matches[0] === element;
  } catch {
    return false;
  }
}

function generateSelector(element: Element, doc: Document = document): string {
  // Prefer the id when it identifies the element on its own.
  if (element.id) {
    const idSelector = `#${escapeIdent(element.id)}`;
    if (isUnique(idSelector, element, doc)) {
      return idSelector;
    }
  }

  // Build the full ancestor path, then return the shortest trailing
  // portion of it that is still unique.
  const segments: string[] = [];
  let current: Element | null = element;
  while (current && current.tagName.toLowerCase() !== 'html') {
    segments.unshift(segmentOf(current));
    current = current.parentElement;
  }
  // Include <html> itself when the target is <html> or <body>.
  if (current && segments.length === 0) {
    segments.unshift(segmentOf(current));
  }

  for (let length = 1; length <= segments.length; length++) {
    const candidate = segments.slice(segments.length - length).join(' > ');
    if (isUnique(candidate, element, doc)) {
      return candidate;
    }
  }

  // No unique selector found: fall back to the full path.
  return segments.join(' > ');
}

export { escapeIdentFallback, generateSelector };
