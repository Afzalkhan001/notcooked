import { useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { doc, getDoc } from "firebase/firestore";
import { db } from "../firebase";
import { api } from "../api";

export default function Checkout() {
  const { id } = useParams();
  const [item, setItem] = useState(null);
  const [status, setStatus] = useState("");

  useEffect(() => {
    getDoc(doc(db, "listings", id)).then((snap) => setItem(snap.data()));
  }, [id]);

  async function pay() {
    const order = await api("/payments/order", { listingId: id, amount: item.price });
    const checkout = new window.Razorpay({
      key: import.meta.env.VITE_RAZORPAY_KEY_ID,
      order_id: order.razorpayOrderId,
      handler: async (response) => {
        const result = await api("/payments/verify", response);
        setStatus(result.success ? "Payment received" : "Payment failed");
      },
    });
    checkout.open();
  }

  if (!item) return <p>Loading...</p>;
  return (
    <main>
      <h1>{item.title}</h1>
      <button onClick={pay}>Pay Rs {item.price}</button>
      <p>{status}</p>
    </main>
  );
}
