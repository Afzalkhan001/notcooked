import { escapeHtml, html, raw, type SafeHtml } from '../lib/html';
import type { Parcel, ParcelDetail, ParcelEvent } from '../services/parcels';
import type { SessionUser } from '../services/users';
import type { Voucher } from '../services/vouchers';

const pounds = (cents: number) => `£${(cents / 100).toFixed(2)}`;
const day = (date: Date) => date.toISOString().slice(0, 16).replace('T', ' ');

function layout(title: string, body: SafeHtml): SafeHtml {
  return html`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>${title} · Parcelway admin</title>
    <link rel="stylesheet" href="/static/style.css" />
  </head>
  <body>
    <nav>
      <a href="/admin">Parcels</a>
      <a href="/admin/users">People</a>
      <a href="/admin/vouchers">Vouchers</a>
      <form method="post" action="/admin/logout"><button>Sign out</button></form>
    </nav>
    <main>
      <h1>${title}</h1>
      ${body}
    </main>
  </body>
</html>`;
}

export function signInPage(next: string): SafeHtml {
  return html`<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Sign in · Parcelway admin</title>
    <link rel="stylesheet" href="/static/style.css" />
  </head>
  <body>
    <main class="narrow">
      <h1>Sign in</h1>
      <form method="post" action="/admin/login">
        <input type="hidden" name="next" value="${next}" />
        <label>Email <input name="email" type="email" required autocomplete="username" /></label>
        <label>Password <input name="password" type="password" required autocomplete="current-password" /></label>
        <button>Sign in</button>
      </form>
    </main>
  </body>
</html>`;
}

export function parcelsPage(parcels: Parcel[], term: string, sort: string): SafeHtml {
  const sorts = ['newest', 'oldest', 'price', 'recipient'];
  return layout(
    'Parcels',
    html`<form method="get" action="/admin">
        <input name="q" value="${term}" placeholder="Tracking code or recipient" />
        <select name="sort">
          ${sorts.map((name) => html`<option ${name === sort ? 'selected' : ''}>${name}</option>`)}
        </select>
        <button>Search</button>
      </form>
      <table>
        <tr><th>Code</th><th>Recipient</th><th>City</th><th>Status</th><th>Price</th></tr>
        ${parcels.map(
          (parcel) => html`<tr>
            <td><a href="/admin/parcels/${parcel.id}">${parcel.tracking_code}</a></td>
            <td>${parcel.recipient_name}</td>
            <td>${parcel.recipient_city}</td>
            <td>${parcel.status}</td>
            <td>${pounds(parcel.price_cents)}</td>
          </tr>`,
        )}
      </table>`,
  );
}

function deliveryNote(note: string): SafeHtml {
  return raw(`<p class="note">${note.replace(/\n/g, '<br>')}</p>`);
}

function eventRow(event: ParcelEvent): SafeHtml {
  const comment = raw(escapeHtml(event.comment).replace(/\n/g, '<br>'));
  return html`<tr>
    <td>${day(event.created_at)}</td>
    <td>${event.status}</td>
    <td>${event.depot_name}</td>
    <td>${comment}</td>
  </tr>`;
}

export function parcelPage(parcel: ParcelDetail, events: ParcelEvent[]): SafeHtml {
  return layout(
    `Parcel ${parcel.tracking_code}`,
    html`<dl>
        <dt>Sender</dt><dd>${parcel.sender_email}</dd>
        <dt>Recipient</dt><dd>${parcel.recipient_name}, ${parcel.recipient_phone}</dd>
        <dt>Address</dt><dd>${parcel.recipient_address}, ${parcel.recipient_city} ${parcel.recipient_postcode}</dd>
        <dt>Weight</dt><dd>${parcel.weight_grams} g</dd>
        <dt>Price</dt><dd>${pounds(parcel.price_cents)}</dd>
      </dl>
      ${parcel.delivery_note ? deliveryNote(parcel.delivery_note) : ''}
      <h2>History</h2>
      <table>
        <tr><th>When</th><th>Status</th><th>Depot</th><th>Comment</th></tr>
        ${events.map(eventRow)}
      </table>`,
  );
}

export function usersPage(users: SessionUser[]): SafeHtml {
  const roles = ['customer', 'dispatcher', 'admin'];
  return layout(
    'People',
    html`<table>
      <tr><th>Name</th><th>Email</th><th>Role</th></tr>
      ${users.map(
        (user) => html`<tr>
          <td>${user.name}</td>
          <td>${user.email}</td>
          <td>
            <form method="post" action="/admin/users/${user.id}/role">
              <select name="role">
                ${roles.map((role) => html`<option ${role === user.role ? 'selected' : ''}>${role}</option>`)}
              </select>
              <button>Save</button>
            </form>
          </td>
        </tr>`,
      )}
    </table>`,
  );
}

export function vouchersPage(vouchers: Voucher[]): SafeHtml {
  return layout(
    'Vouchers',
    html`<form method="post" action="/admin/vouchers">
        <label>Code <input name="code" required /></label>
        <label>Pounds <input name="pounds" type="number" min="1" step="0.5" required /></label>
        <label>Uses <input name="maxUses" type="number" min="1" value="1" required /></label>
        <label>Valid until <input name="expiresAt" type="date" required /></label>
        <button>Create</button>
      </form>
      <table>
        <tr><th>Code</th><th>Value</th><th>Used</th><th>Valid until</th></tr>
        ${vouchers.map(
          (voucher) => html`<tr>
            <td>${voucher.code}</td>
            <td>${pounds(voucher.amount_cents)}</td>
            <td>${voucher.used_count} of ${voucher.max_uses}</td>
            <td>${day(voucher.expires_at)}</td>
          </tr>`,
        )}
      </table>`,
  );
}
