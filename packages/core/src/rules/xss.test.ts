// Text that a template library is told to print as it is: raw(), unsafeHTML(), SafeString, Markup, { __html }.
import { afterAll, describe, it } from 'vitest';
import { checkMarked, cleanupProjects } from '../test-helpers.js';

afterAll(cleanupProjects);

describe('xss through raw output helpers', () => {
  it('knows the helpers of Hono, lit, Handlebars and Nunjucks', () =>
    checkMarked('xss', {
      'src/posts.ts': `
import { Hono } from 'hono';
import { html, raw } from 'hono/html';
import sanitizeHtml from 'sanitize-html';
import { ICONS } from './icons';
const app = new Hono();
app.get('/posts/:id', async (c) => {
  const post = await db.post.findFirst({ where: { slug: c.req.param('id') } });
  const intro = post.intro.trim();
  return c.html(html\`<article>
    \${raw(post.body)} \${/* // BUG */ ''}
    \${raw(intro.replace(/\\n/g, '<br>'))} \${/* // BUG */ ''}
    \${post.title}
    \${raw(sanitizeHtml(post.body))}
    \${raw(ICONS.star)}
    \${raw('<hr>')}
  </article>\`);
});
`,
      'src/comment-card.ts': `
import { html, LitElement } from 'lit';
export const fill = (box: HTMLElement, note: { text: string }) => {
  box.innerHTML = note.text.replace(/\\n/g, '<br>'); // BUG
  box.innerHTML = '<hr>'.replace('hr', 'br');
};
import { unsafeHTML as asHtml } from 'lit/directives/unsafe-html.js';
import DOMPurify from 'dompurify';
export class CommentCard extends LitElement {
  render() {
    return html\`<p>\${asHtml(this.comment.text)}</p>\`; // BUG
  }
  preview() {
    return html\`<p>\${asHtml(DOMPurify.sanitize(this.comment.text))}</p><p>\${this.comment.text}</p>\`;
  }
}
`,
      'src/views.js': `
const Handlebars = require('handlebars');
Handlebars.registerHelper('lines', function (text) {
  return new Handlebars.SafeString(text.replace(/\\n/g, '<br>')); // BUG
});
Handlebars.registerHelper('safeLines', function (text) {
  return new Handlebars.SafeString(Handlebars.escapeExpression(text).replace(/\\n/g, '<br>'));
});
`,
    }));

  it('sees through a helper that the project wrote itself', () =>
    checkMarked('xss', {
      'src/markup.js': `
export class Markup { constructor(text) { this.text = text; } }
export const escape = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;');
export const unsafe = (text) => new Markup(text);
export function view(parts, ...values) {
  return new Markup(parts.reduce((all, part, i) => all + (values[i - 1] instanceof Markup ? values[i - 1].text : escape(values[i - 1])) + part));
}
`,
      'src/orders.js': `
import { escape, unsafe, view } from './markup.js';
const bold = (text) => unsafe(\`<b>\${text}</b>\`); // BUG
const strong = (text) => unsafe(\`<strong>\${escape(text)}</strong>\`);
const badge = (count) => unsafe(\`<i>\${count}</i>\`);
export const orderPage = (order) => view\`<h1>\${bold(order.customerName)}</h1>\${strong(order.comment)}\${badge(3)}\`;
`,
      // The same word for something that has nothing to do with pages.
      'src/prices.js': `
const raw = (cents) => cents / 100;
export const total = (order) => raw(order.total);
`,
    }));

  it('finds { __html } wherever it is put together', () =>
    checkMarked('xss', {
      'src/Bio.tsx': `
import DOMPurify from 'dompurify';
type Markup = { __html: string };
function createMarkup(profile: { bio: string }): Markup {
  return { __html: profile.bio }; // BUG
}
const cleanMarkup = (profile: { bio: string }): { __html: string } => ({ __html: DOMPurify.sanitize(profile.bio) });
export const Bio = ({ profile }) => <div dangerouslySetInnerHTML={createMarkup(profile)} />;
export const Card = ({ profile }) => <div dangerouslySetInnerHTML={cleanMarkup(profile)} />;
`,
    }));

  it('knows the helpers of Python libraries', () =>
    checkMarked('xss', {
      'pages.py': `
import nh3
from django.utils.html import format_html
from django.utils.safestring import SafeString
from dominate.util import raw
from fasthtml.common import Article, NotStr
from markupsafe import Markup

def show(post):
    return Article(NotStr(post.body))  # BUG

def show_clean(post):
    return Article(NotStr(nh3.clean(post.body)))

def footer(shop):
    raw(shop.footer_text)  # BUG
    raw("<hr>")

def name(profile):
    return format_html(f"<b>{profile.display_name}</b>")  # BUG

def name_ok(profile):
    return format_html("<b>{}</b>", profile.display_name)

def label(ticket):
    return SafeString(ticket.subject)  # BUG

def label_ok(ticket):
    return Markup("<b>%s</b>") % ticket.subject

def lines(entry):
    return Markup(entry.message.replace("\\n", "<br>"))  # BUG

def lines_ok(entry):
    return Markup(str(escape(entry.message)).replace("\\n", "<br>"))
`,
    }));
});

describe('a page script that the server keeps in a string', () => {
  const page = (row: string) => ({
    'src/page.js': `
const PAGE = (title) => \`<!doctype html><title>\${title}</title>
<script>
function esc(s){return String(s).replace(/</g,'&lt;');}
function render(j){var h='<h1>'+esc(j.name)+'</h1>';
 h+='<p class="\${title ? 'a' : 'b'}">'+${row}+'</p>';
 document.body.innerHTML=h;${row.startsWith('esc') ? '' : ' // BUG'}
}
</script>\`;
module.exports = { PAGE };
`,
  });
  it('is quiet when every value is escaped', () => checkMarked('xss', page('esc(j.note)')));
  it('reports a value that is not', () => checkMarked('xss', page('j.note')));
});
