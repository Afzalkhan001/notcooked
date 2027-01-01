import { useEffect, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import { api, type HallEvent } from "../lib/api";
import { euros, messageOf, posterUrl, when } from "../lib/format";

function Newsletter() {
  const [message, setMessage] = useState("");

  async function join(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const email = new FormData(event.currentTarget).get("email");
    const response = await fetch(__SITE__.newsletterUrl, {
      method: "POST",
      headers: {
        authorization: `Bearer ${__SITE__.newsletterKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({ email, status: "pending" }),
    }).catch(() => undefined);
    setMessage(response?.ok ? "Please open the link that we sent you." : "That did not work, please try again.");
  }

  return (
    <form onSubmit={join}>
      <h2>News from the halls</h2>
      <label>
        E-mail <input name="email" type="email" required />
      </label>
      <button>Send me the newsletter</button>
      <p role="status">{message}</p>
    </form>
  );
}

export function EventsPage() {
  const [events, setEvents] = useState<HallEvent[]>([]);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ events: HallEvent[] }>("/events")
      .then((data) => setEvents(data.events))
      .catch((reason) => setError(messageOf(reason)));
  }, []);

  return (
    <>
      <h1>On stage soon</h1>
      {error && <p className="error">{error}</p>}
      <ul className="grid">
        {events.map((event) => (
          <li key={event.eventId} className="card">
            {event.posterFolder && <img src={posterUrl(event.posterFolder, "card")} alt="" loading="lazy" />}
            <div>
              <h2>
                <Link to={`/events/${event.eventId}`}>{event.title}</Link>
              </h2>
              <p>
                {event.hall}, {when(event.startsAt)}
              </p>
              <p>{event.seatsLeft > 0 ? euros(event.priceCents) : "Sold out"}</p>
            </div>
          </li>
        ))}
      </ul>
      <Newsletter />
    </>
  );
}
