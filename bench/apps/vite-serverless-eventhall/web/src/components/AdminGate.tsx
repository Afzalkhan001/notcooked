import { Navigate, NavLink, Outlet } from "react-router-dom";
import { useSession } from "../lib/session";

export function AdminGate() {
  const { session, loading } = useSession();

  if (loading) return <p>One moment…</p>;
  if (!session?.groups.includes("staff")) return <Navigate to="/sign-in?next=/admin/events" replace />;

  return (
    <>
      <nav className="tabs">
        <NavLink to="/admin/events">Events</NavLink> <NavLink to="/admin/vouchers">Vouchers</NavLink>
      </nav>
      <Outlet />
    </>
  );
}
