import { useState, type FormEvent } from "react";
import { api, type Order } from "../lib/api";
import { messageOf, when } from "../lib/format";

type FoundOrder = Pick<Order, "orderId" | "eventTitle" | "startsAt" | "guestName" | "seats">;

export function LookupPage() {
  const [lookupId, setLookupId] = useState("");
  const [orders, setOrders] = useState<FoundOrder[] | null>(null);
  const [message, setMessage] = useState("");

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setMessage("");
    try {
      if (!lookupId) {
        const data = await api<{ lookupId: string }>("/lookup/start", {
          method: "POST",
          body: { email: form.get("email") },
        });
        setLookupId(data.lookupId);
      } else {
        const data = await api<{ orders: FoundOrder[] }>("/lookup/finish", {
          method: "POST",
          body: { lookupId, code: form.get("code") },
        });
        setOrders(data.orders);
      }
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  if (orders) {
    return (
      <>
        <h1>Your tickets</h1>
        {orders.length === 0 && <p>There are no tickets for this address.</p>}
        <ul>
          {orders.map((order) => (
            <li key={order.orderId}>
              {order.seats} seats for {order.eventTitle}, {when(order.startsAt)}, on the name of {order.guestName}
            </li>
          ))}
        </ul>
      </>
    );
  }

  return (
    <>
      <h1>Find my tickets</h1>
      <form onSubmit={submit}>
        {lookupId ? (
          <label key="code">
            The six numbers from our mail <input name="code" inputMode="numeric" pattern="\d{6}" required />
          </label>
        ) : (
          <label key="email">
            E-mail <input name="email" type="email" required />
          </label>
        )}
        <button>{lookupId ? "Show my tickets" : "Send me a code"}</button>
        {message && <p className="error">{message}</p>}
      </form>
    </>
  );
}
