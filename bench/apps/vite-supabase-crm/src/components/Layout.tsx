import { NavLink, Outlet } from 'react-router-dom';
import { supabase } from '@/lib/supabase';

export function Layout() {
  return (
    <>
      <nav>
        <NavLink to="/contacts">Contacts</NavLink>
        <NavLink to="/deals">Deals</NavLink>
        <NavLink to="/team">Team</NavLink>
        <button onClick={() => supabase.auth.signOut()}>Sign out</button>
      </nav>
      <main>
        <Outlet />
      </main>
    </>
  );
}
