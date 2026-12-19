import { describe, it, expect } from 'vitest';
import { createTextSnippetFile } from '../../src/utils/clipboardHelpers';

describe('Clipboard Snippet Utilities', () => {
  it('creates a .txt File for plain text or links', () => {
    const file = createTextSnippetFile('https://example.com/hello');
    expect(file.name).toMatch(/^clipboard_\d{6}\.txt$/);
    expect(file.type).toBe('text/plain');
    expect(file.size).toBe('https://example.com/hello'.length);
  });

  it('auto-detects valid JSON snippets as .json', () => {
    const file = createTextSnippetFile('{"sharepin": true, "lanes": 4}');
    expect(file.name).toMatch(/^clipboard_\d{6}\.json$/);
    expect(file.type).toBe('application/json');
  });
});
