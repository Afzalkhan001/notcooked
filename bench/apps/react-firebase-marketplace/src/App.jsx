import { useEffect, useState } from "react";
import { Link, Route, Routes } from "react-router-dom";
import { onAuthStateChanged } from "firebase/auth";
import { auth, signIn } from "./firebase";
import Home from "./pages/Home.jsx";
import Sell from "./pages/Sell.jsx";
import Checkout from "./pages/Checkout.jsx";
import Orders from "./pages/Orders.jsx";

export default function App() {
  const [user, setUser] = useState(null);
  useEffect(() => onAuthStateChanged(auth, setUser), []);

  return (
    <>
      <nav>
        <Link to="/">Browse</Link> <Link to="/sell">Sell</Link> <Link to="/orders">Orders</Link>
        {!user && <button onClick={signIn}>Sign in</button>}
      </nav>
      <Routes>
        <Route path="/" element={<Home />} />
        <Route path="/sell" element={user ? <Sell user={user} /> : <p>Please sign in.</p>} />
        <Route path="/buy/:id" element={user ? <Checkout /> : <p>Please sign in.</p>} />
        <Route path="/orders" element={user ? <Orders /> : <p>Please sign in.</p>} />
      </Routes>
    </>
  );
}
