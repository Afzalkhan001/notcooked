import { describe, expect, it } from 'vitest';
import { html } from './html';

describe('html', () => {
  it('escapes values', () => {
    const name = '<b>Ada & "Co"</b>';
    expect(html`<td>${name}</td>`.toString()).toBe('<td>&lt;b&gt;Ada &amp; &quot;Co&quot;&lt;/b&gt;</td>');
  });

  it('keeps nested templates and lists', () => {
    const rows = ['one', 'two'].map((label) => html`<li>${label}</li>`);
    expect(html`<ul>${rows}</ul>`.toString()).toBe('<ul><li>one</li><li>two</li></ul>');
  });

  it('prints nothing for missing values', () => {
    expect(html`<p>${undefined}${null}</p>`.toString()).toBe('<p></p>');
  });
});
