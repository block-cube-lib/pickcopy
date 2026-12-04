import { describe, expect, it } from 'vitest';
import { parseSelectorsInput, Setting } from './setting.ts';

describe('parseSelectorsInput', () => {
  it('splits one selector per line', () => {
    expect(parseSelectorsInput('h1\na@href')).toEqual(['h1', 'a@href']);
  });

  it('drops blank and whitespace-only lines', () => {
    expect(parseSelectorsInput('h1\n\n   \n\t\np\n')).toEqual(['h1', 'p']);
  });

  it('returns [] for empty input', () => {
    expect(parseSelectorsInput('')).toEqual([]);
  });

  it('trims each line and tolerates CRLF input', () => {
    expect(parseSelectorsInput('  h1  \r\n\r\n\tp.x \n')).toEqual([
      'h1',
      'p.x',
    ]);
    expect(parseSelectorsInput('a@href\r\nspan')).toEqual([
      'a@href',
      'span',
    ]);
  });
});

describe('Setting.createNew', () => {
  it('generates an ID and empty fields', () => {
    const setting = Setting.createNew();
    expect(setting.id).toBeTruthy();
    expect(setting.name).toBe('');
    expect(setting.urlPattern).toBe('');
    expect(setting.selectors).toEqual([]);
    expect(setting.format).toBe('');
  });
});

describe('Setting.isUrlMatched', () => {
  it('matches exact patterns', () => {
    const setting = new Setting('1', 'Test', 'https://example.com/page', [], '');
    expect(setting.isUrlMatched('https://example.com/page')).toBe(true);
    expect(setting.isUrlMatched('https://example.com/other')).toBe(false);
  });

  it('does not match as a substring (anchored)', () => {
    const setting = new Setting('1', 'Test', 'https://example.com/page', [], '');
    expect(setting.isUrlMatched('https://example.com/page2')).toBe(false);
    expect(setting.isUrlMatched('https://example.com/page/extra')).toBe(false);
    expect(
      setting.isUrlMatched('https://evil.example/?https://example.com/page'),
    ).toBe(false);
  });

  it('matches wildcard patterns', () => {
    const setting = new Setting('1', 'Test', 'https://example.com/*', [], '');
    expect(setting.isUrlMatched('https://example.com/page')).toBe(true);
    expect(setting.isUrlMatched('https://example.com/some/long/path')).toBe(true);
    expect(setting.isUrlMatched('https://otherdomain.com/')).toBe(false);
  });

  it("matches '*' against everything", () => {
    const setting = new Setting('1', 'Test', '*', [], '');
    expect(setting.isUrlMatched('https://example.com/anything')).toBe(true);
    expect(setting.isUrlMatched('chrome://extensions')).toBe(true);
  });

  it('matches subdomain wildcard patterns', () => {
    const setting = new Setting('1', 'Test', 'https://*.example.com', [], '');
    expect(setting.isUrlMatched('https://sub.example.com')).toBe(true);
    expect(setting.isUrlMatched('https://another.sub.example.com')).toBe(true);
    // Since it matches "*.example.com" literal wildcard
    expect(setting.isUrlMatched('https://example.com')).toBe(false);
    expect(setting.isUrlMatched('https://sub.example.com.evil.com')).toBe(false);
  });

  it('returns false when urlPattern is empty', () => {
    const setting = new Setting('1', 'Test', '', [], '');
    expect(setting.isUrlMatched('https://example.com')).toBe(false);
  });

  it('treats RegExp metacharacters in the pattern literally', () => {
    const dotted = new Setting('1', 'Test', 'https://example.com', [], '');
    expect(dotted.isUrlMatched('https://example.com')).toBe(true);
    expect(dotted.isUrlMatched('https://exampleXcom')).toBe(false);

    const metachars = new Setting(
      '1',
      'Test',
      'https://example.com/a+b?x=(1)|[2]$^\\',
      [],
      '',
    );
    expect(
      metachars.isUrlMatched('https://example.com/a+b?x=(1)|[2]$^\\'),
    ).toBe(true);
    // As a RegExp this pattern would also match e.g. "ab?x=1..." —
    // literally it must not.
    expect(metachars.isUrlMatched('https://example.com/ab?x=1')).toBe(
      false,
    );
  });

  it('does not backtrack exponentially on patterns with many wildcards', () => {
    // The shape that made the old RegExp implementation hang: many
    // '*' segments against a long URL that cannot match.
    const stars = new Setting(
      '1',
      'Test',
      `${'*'.repeat(30)}a${'*'.repeat(30)}`,
      [],
      '',
    );
    expect(stars.isUrlMatched(`https://zzz.zzz/${'b'.repeat(500)}`))
      .toBe(false);
    expect(stars.isUrlMatched('https://example.com/a')).toBe(true);

    const interleaved = new Setting(
      '1',
      'Test',
      `a${'*a'.repeat(25)}b`,
      [],
      '',
    );
    expect(interleaved.isUrlMatched('a'.repeat(200))).toBe(false);
    expect(interleaved.isUrlMatched(`${'a'.repeat(26)}b`)).toBe(true);
  });
});
