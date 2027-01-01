import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Navigate } from "react-router-dom";
import { api, putFile, type Order } from "../lib/api";
import { euros, messageOf, when } from "../lib/format";
import { useSession } from "../lib/session";

interface HireDocument {
  key: string;
  size: number;
  uploadedAt: string;
}

function Documents() {
  const [documents, setDocuments] = useState<HireDocument[]>([]);
  const [message, setMessage] = useState("");

  const load = useCallback(async () => {
    const data = await api<{ documents: HireDocument[] }>("/me/documents");
    setDocuments(data.documents);
  }, []);

  useEffect(() => {
    load().catch((error) => setMessage(messageOf(error)));
  }, [load]);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const file = form.get("file") as File;
    try {
      const { uploadUrl } = await api<{ uploadUrl: string }>("/me/documents", {
        method: "POST",
        body: { title: form.get("title"), contentType: file.type },
      });
      await putFile(uploadUrl, file);
      setMessage("We have your document.");
      await load();
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  async function act(run: () => Promise<void>) {
    try {
      await run();
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  const open = (key: string) =>
    act(async () => {
      const { url } = await api<{ url: string }>(`/me/documents/link?key=${encodeURIComponent(key)}`);
      window.open(url, "_blank", "noopener");
    });

  const remove = (key: string) =>
    act(async () => {
      await api(`/me/documents?key=${encodeURIComponent(key)}`, { method: "DELETE" });
      setDocuments((current) => current.filter((document) => document.key !== key));
    });

  return (
    <section>
      <h2>Documents for hall hire</h2>
      <p>Send us the insurance paper and the floor plan for your party here.</p>
      <ul>
        {documents.map((document) => (
          <li key={document.key}>
            {document.key.split("/").at(-1)}{" "}
            <button type="button" className="plain" onClick={() => open(document.key)}>
              Open
            </button>{" "}
            <button type="button" className="plain" onClick={() => remove(document.key)}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      <form onSubmit={upload}>
        <label>
          Title <input name="title" maxLength={60} required />
        </label>
        <label>
          File <input name="file" type="file" accept="application/pdf,image/jpeg,image/png" required />
        </label>
        <button>Upload</button>
      </form>
      <p role="status">{message}</p>
    </section>
  );
}

function GiftVoucher() {
  const [message, setMessage] = useState("");

  async function buy(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    try {
      const { checkoutUrl } = await api<{ checkoutUrl: string }>("/vouchers", {
        method: "POST",
        body: {
          amountCents: Number(form.get("amount")) * 100,
          recipientName: form.get("recipientName"),
          recipientEmail: form.get("recipientEmail"),
          greeting: form.get("greeting"),
          imageUrl: form.get("imageUrl") || undefined,
        },
      });
      window.location.assign(checkoutUrl);
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  return (
    <form onSubmit={buy}>
      <h2>Give a voucher</h2>
      <label>
        Amount in euros <input name="amount" type="number" min={10} max={500} step={5} defaultValue={50} required />
      </label>
      <label>
        For <input name="recipientName" maxLength={80} required />
      </label>
      <label>
        Their e-mail <input name="recipientEmail" type="email" required />
      </label>
      <label>
        Greeting <textarea name="greeting" rows={3} maxLength={500} />
      </label>
      <label>
        Address of a picture for the card <input name="imageUrl" type="url" />
      </label>
      <button>Buy</button>
      {message && <p className="error">{message}</p>}
    </form>
  );
}

export function AccountPage() {
  const { session, loading } = useSession();
  const [orders, setOrders] = useState<Order[]>([]);
  const [points, setPoints] = useState(0);
  const [message, setMessage] = useState("");

  useEffect(() => {
    if (!session) return;
    const headers = { "x-customer-id": session.id };
    Promise.all([api<{ orders: Order[] }>("/me/orders"), api<{ points: number }>("/loyalty", { headers })])
      .then(([mine, loyalty]) => {
        setOrders(mine.orders);
        setPoints(loyalty.points);
      })
      .catch((error) => setMessage(messageOf(error)));
  }, [session]);

  async function claimDrink() {
    try {
      const data = await api<{ points: number; drink: { ticket: string } }>("/loyalty/drinks", {
        method: "POST",
        headers: { "x-customer-id": session?.id ?? "" },
      });
      setPoints(data.points);
      setMessage(`Show ${data.drink.ticket} at the bar for your drink.`);
    } catch (error) {
      setMessage(messageOf(error));
    }
  }

  if (loading) return <p>One moment…</p>;
  if (!session) return <Navigate to="/sign-in?next=/account" replace />;

  return (
    <>
      <h1>My account</h1>
      <p role="status">{message}</p>
      <h2>Orders</h2>
      <ul>
        {orders.map((order) => (
          <li key={order.orderId}>
            {order.seats} seats for {order.eventTitle}, {when(order.startsAt)}, {order.status}
            {order.status === "pending" && ` (${euros(order.dueCents)} to pay)`}
          </li>
        ))}
      </ul>
      <p>
        You have {points} points.{" "}
        <button type="button" onClick={claimDrink} disabled={points < 150}>
          Get a free drink
        </button>
      </p>
      <GiftVoucher />
      <Documents />
    </>
  );
}
