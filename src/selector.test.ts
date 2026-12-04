// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { escapeIdentFallback, generateSelector } from './selector.ts';

describe('generateSelector', () => {
  it('returns #id when the id is unique', () => {
    document.body.innerHTML = '<div><p id="target">hello</p><p>other</p></div>';
    const element = document.getElementById('target')!;
    expect(generateSelector(element)).toBe('#target');
  });

  it('does not use a duplicated id as-is', () => {
    document.body.innerHTML =
      '<div><span id="dup">a</span></div><div><span id="dup">b</span></div>';
    const element = document.querySelectorAll('#dup')[1];
    const selector = generateSelector(element);
    expect(selector).not.toBe('#dup');
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(element);
  });

  it('builds a unique path from tag and classes', () => {
    document.body.innerHTML =
      '<ul class="list"><li class="item">1</li><li class="item active">2</li></ul>';
    const element = document.querySelector('.active')!;
    const selector = generateSelector(element);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(element);
  });

  it('uses :nth-of-type() to tell identical siblings apart', () => {
    document.body.innerHTML =
      '<div><p>one</p><p>two</p><p>three</p></div>';
    const element = document.querySelectorAll('p')[1];
    const selector = generateSelector(element);
    expect(selector).toContain(':nth-of-type(2)');
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(element);
  });

  it('escapes ids and classes that need escaping', () => {
    // Leading digit in the id and a ':' in the class both require
    // escaping (via CSS.escape, or the built-in fallback when the
    // environment lacks CSS.escape, as jsdom does).
    document.body.innerHTML =
      '<div><p id="1st">x</p><span class="a:b">y</span><span>z</span></div>';
    const byId = document.getElementById('1st')!;
    const idSelector = generateSelector(byId);
    expect(document.querySelectorAll(idSelector)).toHaveLength(1);
    expect(document.querySelector(idSelector)).toBe(byId);

    const byClass = document.querySelector('.a\\:b')!;
    const classSelector = generateSelector(byClass);
    expect(document.querySelectorAll(classSelector)).toHaveLength(1);
    expect(document.querySelector(classSelector)).toBe(byClass);
  });

  it('returns a full path for deeply nested elements', () => {
    document.body.innerHTML =
      '<section><div><span><a href="#">x</a></span></div></section>' +
      '<section><div><span><a href="#">y</a></span></div></section>';
    const element = document.querySelectorAll('a')[1];
    const selector = generateSelector(element);
    expect(selector).toContain(' > ');
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(element);
  });

  it('handles <html> and <body> as targets', () => {
    document.body.innerHTML = '<p>x</p>';
    expect(generateSelector(document.documentElement)).toBe('html');
    expect(generateSelector(document.body)).toBe('body');
  });

  it('generates selectors for SVG elements', () => {
    document.body.innerHTML =
      '<svg><circle r="4"></circle><circle r="2"></circle></svg>';
    const element = document.querySelectorAll('circle')[1];
    const selector = generateSelector(element);
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(element);
  });

  it('keeps the case of case-sensitive XML tag names', () => {
    const xmlDoc = new DOMParser().parseFromString(
      '<root><FooBar>a</FooBar><FooBar>b</FooBar></root>',
      'text/xml',
    );
    const element = xmlDoc.querySelectorAll('FooBar')[1];
    const selector = generateSelector(element, xmlDoc);
    expect(selector).toContain('FooBar');
    expect(selector).not.toContain('foobar');
    expect(xmlDoc.querySelectorAll(selector)).toHaveLength(1);
    expect(xmlDoc.querySelector(selector)).toBe(element);
  });

  it('escapes a class containing "@" so it round-trips', () => {
    document.body.innerHTML =
      '<div class="@container">x</div><div>y</div>';
    const element = document.querySelector('div')!;
    const selector = generateSelector(element);
    expect(selector).toContain('\\@container');
    expect(document.querySelectorAll(selector)).toHaveLength(1);
    expect(document.querySelector(selector)).toBe(element);
  });

  it('falls back to the full path when no unique selector exists', () => {
    // A detached element can never be matched by a document query, so
    // no candidate is unique and the full ancestor path is returned.
    const parent = document.createElement('main');
    const child = document.createElement('article');
    parent.appendChild(child);
    expect(generateSelector(child)).toBe('main > article');
  });
});

describe('escapeIdentFallback', () => {
  it('escapes a lone "-"', () => {
    expect(escapeIdentFallback('-')).toBe('\\-');
  });

  it('escapes a digit after a leading "-" as a code point', () => {
    expect(escapeIdentFallback('-1')).toBe('-\\31 ');
    expect(escapeIdentFallback('-a')).toBe('-a');
  });

  it('escapes a leading digit as a code point', () => {
    expect(escapeIdentFallback('1st')).toBe('\\31 st');
  });

  it('escapes control characters as code points', () => {
    expect(escapeIdentFallback('a\x01b')).toBe('a\\1 b');
    expect(escapeIdentFallback('a\x7fb')).toBe('a\\7f b');
  });

  it('escapes "@" with a plain backslash', () => {
    expect(escapeIdentFallback('@container')).toBe('\\@container');
  });

  it('leaves identifier-safe characters untouched', () => {
    expect(escapeIdentFallback('a-b_c9Z')).toBe('a-b_c9Z');
  });
});
