import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { collection, getDocs, limit, query } from "firebase/firestore";
import { db } from "../firebase";

const CACHE_KEY = "bazaarly:listings";

export default function Home() {
  const [listings, setListings] = useState([]);
  const [notice, setNotice] = useState("");

  useEffect(() => {
    getDocs(query(collection(db, "listings"), limit(30)))
      .then((snap) => {
        const rows = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        setListings(rows);
        localStorage.setItem(CACHE_KEY, JSON.stringify(rows));
      })
      .catch(() => {
        const cached = JSON.parse(localStorage.getItem(CACHE_KEY) || "[]");
        setListings(cached);
        setNotice("You appear to be offline. Showing listings saved from your last visit.");
      });
  }, []);

  return (
    <main>
      {notice && <p role="status">{notice}</p>}
      {listings.map((item) => (
        <article key={item.id}>
          <img src={item.imageUrl} alt={item.title} />
          <h2>{item.title}</h2>
          <p>Rs {item.price}</p>
          <Link to={`/buy/${item.id}`}>Buy</Link>
        </article>
      ))}
    </main>
  );
}
