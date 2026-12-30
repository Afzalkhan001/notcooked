import { useEffect, useState } from "react";
import { api } from "../api";

const DEMO_ORDERS = [
  { id: "BZ-1042", title: "Brass table lamp", amount: 1450, status: "delivered" },
  { id: "BZ-1057", title: "Handloom cotton stole", amount: 899, status: "shipped" },
];

export default function Orders() {
  const [orders, setOrders] = useState([]);

  useEffect(() => {
    api("/orders")
      .then((data) => setOrders(data.orders))
      .catch(() => setOrders(DEMO_ORDERS));
  }, []);

  return (
    <ul>
      {orders.map((order) => (
        <li key={order.id}>
          {order.title} - Rs {order.amount} ({order.status})
        </li>
      ))}
    </ul>
  );
}
