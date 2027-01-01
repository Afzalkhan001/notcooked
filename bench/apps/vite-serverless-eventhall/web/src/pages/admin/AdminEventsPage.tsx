import { useEffect, useState, type FormEvent } from "react";
import { api, putFile, type HallEvent } from "../../lib/api";
import { euros, messageOf, when } from "../../lib/format";

export function AdminEventsPage() {
  const [events, setEvents] = useState<HallEvent[]>([]);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ events: HallEvent[] }>("/events")
      .then((data) => setEvents(data.events))
      .catch((error) => setMessage(messageOf(error)));
  }, []);

  async function create(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const form = new FormData(submit.currentTarget);
    try {
      const { event } = await api<{ event: HallEvent }>("/admin/events", {
        method: "POST",
        body: {
          hall: form.get("hall"),
          title: form.get("title"),
          descriptionHtml: form.get("descriptionHtml"),
          startsAt: new Date(String(form.get("startsAt"))).toISOString(),
          priceCents: Math.round(Number(form.get("price")) * 100),
          seats: Number(form.get("seats")),
        },
      });
      setEvents((current) => [...current, event]);
      setMessage(`${event.title} is on sale`);
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  async function rename(event: HallEvent) {
    const title = window.prompt("New title", event.title);
    if (!title) return;
    try {
      await api(`/admin/events/${event.eventId}`, { method: "PATCH", body: { title } });
      setEvents((current) => current.map((item) => (item.eventId === event.eventId ? { ...item, title } : item)));
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  async function uploadPoster(event: HallEvent, file: File | undefined) {
    if (!file) return;
    try {
      const { uploadUrl } = await api<{ uploadUrl: string }>(`/admin/events/${event.eventId}/poster`, {
        method: "POST",
      });
      await putFile(uploadUrl, file);
      setMessage("The poster is on its way to the website");
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  return (
    <>
      <h1>Events</h1>
      <p role="status">{message}</p>
      <table>
        <thead>
          <tr>
            <th>Event</th>
            <th>When</th>
            <th>Price</th>
            <th>Seats left</th>
            <th>Poster</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.eventId}>
              <td>
                <button type="button" className="plain" onClick={() => rename(event)}>
                  {event.title}
                </button>
              </td>
              <td>{when(event.startsAt)}</td>
              <td>{euros(event.priceCents)}</td>
              <td>{event.seatsLeft}</td>
              <td>
                <input
                  type="file"
                  accept="image/jpeg"
                  onChange={(change) => uploadPoster(event, change.target.files?.[0])}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <form onSubmit={create}>
        <h2>New event</h2>
        <label>
          Hall
          <select name="hall">
            <option>Great Hall</option>
            <option>Garden Hall</option>
            <option>Cellar</option>
          </select>
        </label>
        <label>
          Title <input name="title" maxLength={120} required />
        </label>
        <label>
          Description <textarea name="descriptionHtml" rows={6} />
        </label>
        <label>
          Starts at <input name="startsAt" type="datetime-local" required />
        </label>
        <label>
          Price in euros <input name="price" type="number" min={1} step="0.01" required />
        </label>
        <label>
          Seats <input name="seats" type="number" min={1} max={2500} required />
        </label>
        <button>Put on sale</button>
      </form>
    </>
  );
}
