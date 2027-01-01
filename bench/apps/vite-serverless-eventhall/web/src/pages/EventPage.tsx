import DOMPurify from "dompurify";
import { useEffect, useState, type FormEvent } from "react";
import { Link, useParams } from "react-router-dom";
import { ReviewList } from "../components/ReviewList";
import { api, type HallEvent, type Order } from "../lib/api";
import { euros, messageOf, posterUrl, when } from "../lib/format";
import { useSession } from "../lib/session";

export function EventPage() {
  const { eventId = "" } = useParams();
  const { session } = useSession();
  const [event, setEvent] = useState<HallEvent | null>(null);
  const [order, setOrder] = useState<Order | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    api<{ event: HallEvent }>(`/events/${eventId}`)
      .then((data) => setEvent(data.event))
      .catch((error) => setMessage(messageOf(error)));
  }, [eventId]);

  async function reserve(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    const form = new FormData(submit.currentTarget);
    try {
      const data = await api<{ order: Order }>("/orders", {
        method: "POST",
        body: { eventId, seats: Number(form.get("seats")), guestName: form.get("guestName") },
      });
      setOrder(data.order);
      setMessage("We keep your seats for 20 minutes.");
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  async function redeem(submit: FormEvent<HTMLFormElement>) {
    submit.preventDefault();
    if (!order) return;
    const voucherCode = new FormData(submit.currentTarget).get("voucherCode");
    try {
      const result = await api<{ dueCents: number }>("/vouchers/redeem", {
        method: "POST",
        body: { orderId: order.orderId, voucherCode },
      });
      setOrder({ ...order, dueCents: result.dueCents, status: result.dueCents === 0 ? "paid" : "pending" });
      setMessage("The voucher is used.");
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  async function pay() {
    try {
      const { checkoutUrl } = await api<{ checkoutUrl: string }>(`/orders/${order?.orderId}/checkout`, {
        method: "POST",
      });
      window.location.assign(checkoutUrl);
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  if (!event) return <p role="status">{message || "One moment…"}</p>;

  return (
    <>
      {event.posterFolder && <img src={posterUrl(event.posterFolder, "banner")} alt="" width="100%" />}
      <h1>{event.title}</h1>
      <p>
        {event.hall}, {when(event.startsAt)}, {euros(event.priceCents)} a seat
      </p>
      {event.status !== "on-sale" && (
        <p className="error">
          This event is {event.status}. {event.statusNote}
        </p>
      )}
      <div dangerouslySetInnerHTML={{ __html: DOMPurify.sanitize(event.descriptionHtml) }} />

      {!session && (
        <p>
          <Link to={`/sign-in?next=/events/${eventId}`}>Sign in</Link> to buy tickets.
        </p>
      )}
      {session && !order && event.status !== "cancelled" && (
        <form onSubmit={reserve}>
          <label>
            Seats <input name="seats" type="number" min={1} max={8} defaultValue={2} required />
          </label>
          <label>
            Name on the guest list <input name="guestName" maxLength={80} required />
          </label>
          <button>Reserve</button>
        </form>
      )}
      {order?.status === "pending" && (
        <>
          <form onSubmit={redeem}>
            <label>
              Voucher <input name="voucherCode" maxLength={14} required />
            </label>
            <button>Use voucher</button>
          </form>
          <button type="button" onClick={pay}>
            Pay {euros(order.dueCents)}
          </button>
        </>
      )}
      {order?.status === "paid" && <p>Your tickets are on their way to your mailbox.</p>}
      <p role="status">{message}</p>

      <ReviewList eventId={eventId} canWrite={Boolean(session)} />
    </>
  );
}
