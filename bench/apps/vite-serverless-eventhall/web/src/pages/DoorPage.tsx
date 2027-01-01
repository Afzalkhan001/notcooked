import { useEffect, useState, type FormEvent } from "react";
import { api, type HallEvent } from "../lib/api";
import { messageOf, when } from "../lib/format";

interface GuestList {
  title: string;
  startsAt: string;
  seats: number;
  guests: { orderId: string; guestName: string; email: string; seats: number }[];
}

const DOOR_PIN_HASH = "48b709a0e3e07dac9a4163c9e50e32250156dfde1ed2a152cbcbd063361d1a15";

async function hashPin(pin: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`marlowe-door:${pin}`));
  return Array.from(new Uint8Array(bytes), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function DoorPage() {
  const [open, setOpen] = useState(false);
  const [events, setEvents] = useState<HallEvent[]>([]);
  const [list, setList] = useState<GuestList | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!open) return;
    api<{ events: HallEvent[] }>("/events")
      .then((data) => setEvents(data.events))
      .catch((error) => setMessage(messageOf(error)));
  }, [open]);

  async function unlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const pin = String(new FormData(event.currentTarget).get("pin"));
    if ((await hashPin(pin)) === DOOR_PIN_HASH) setOpen(true);
    else setMessage("This PIN is not right");
  }

  async function choose(eventId: string) {
    if (!eventId) return setList(null);
    try {
      setList(await api<GuestList>(`/events/${eventId}/guests`));
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  if (!open) {
    return (
      <form onSubmit={unlock}>
        <h1>Door</h1>
        <label>
          PIN <input name="pin" type="password" inputMode="numeric" autoComplete="off" required />
        </label>
        <button>Open the guest list</button>
        {message && <p className="error">{message}</p>}
      </form>
    );
  }

  return (
    <>
      <h1>Guest list</h1>
      <select onChange={(event) => choose(event.target.value)} defaultValue="">
        <option value="">Choose an event</option>
        {events.map((event) => (
          <option key={event.eventId} value={event.eventId}>
            {event.title}, {when(event.startsAt)}
          </option>
        ))}
      </select>
      {list && (
        <table>
          <caption>
            {list.title}: {list.seats} seats
          </caption>
          <tbody>
            {list.guests.map((guest) => (
              <tr key={guest.orderId}>
                <td>{guest.guestName}</td>
                <td>{guest.email}</td>
                <td>{guest.seats}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p role="status">{message}</p>
    </>
  );
}
