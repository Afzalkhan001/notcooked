import { signOut } from "aws-amplify/auth";
import { Link, NavLink, Outlet, Route, Routes } from "react-router-dom";
import { AdminGate } from "./components/AdminGate";
import { useSession } from "./lib/session";
import { AccountPage } from "./pages/AccountPage";
import { DoorPage } from "./pages/DoorPage";
import { EventPage } from "./pages/EventPage";
import { EventsPage } from "./pages/EventsPage";
import { LookupPage } from "./pages/LookupPage";
import { SignInPage } from "./pages/SignInPage";
import { AdminEventsPage } from "./pages/admin/AdminEventsPage";
import { AdminVouchersPage } from "./pages/admin/AdminVouchersPage";

function Layout() {
  const { session } = useSession();

  async function leave() {
    await signOut();
    window.location.assign("/");
  }

  return (
    <>
      <header className="top">
        <Link to="/" className="logo">
          Marlowe Halls
        </Link>
        <nav>
          <NavLink to="/find-tickets">Find my tickets</NavLink>
          {session?.groups.includes("staff") && <NavLink to="/admin/events">Staff</NavLink>}
          {session ? (
            <>
              <NavLink to="/account">My account</NavLink>
              <button type="button" className="plain" onClick={leave}>
                Sign out
              </button>
            </>
          ) : (
            <NavLink to="/sign-in">Sign in</NavLink>
          )}
        </nav>
      </header>
      <main>
        <Outlet />
      </main>
      <footer>Great Hall, Garden Hall and Cellar. Marlowe Street 12.</footer>
    </>
  );
}

export function App() {
  return (
    <Routes>
      <Route element={<Layout />}>
        <Route index element={<EventsPage />} />
        <Route path="events/:eventId" element={<EventPage />} />
        <Route path="find-tickets" element={<LookupPage />} />
        <Route path="sign-in" element={<SignInPage />} />
        <Route path="account" element={<AccountPage />} />
        <Route path="door" element={<DoorPage />} />
        <Route path="admin" element={<AdminGate />}>
          <Route path="events" element={<AdminEventsPage />} />
          <Route path="vouchers" element={<AdminVouchersPage />} />
        </Route>
        <Route path="*" element={<p>We cannot find this page.</p>} />
      </Route>
    </Routes>
  );
}
