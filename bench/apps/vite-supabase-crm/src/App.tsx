import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes } from 'react-router-dom';
import { Layout, RequireAuth } from './components';
import ContactDetail from './pages/ContactDetail';
import Contacts from './pages/Contacts';
import Login from './pages/Login';

const Deals = lazy(() => import('./pages/Deals'));
const Team = lazy(() => import('./pages/Team'));

export default function App() {
  return (
    <Suspense fallback={<p>Loading…</p>}>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          element={
            <RequireAuth>
              <Layout />
            </RequireAuth>
          }
        >
          <Route path="/contacts" element={<Contacts />} />
          <Route path="/contacts/:id" element={<ContactDetail />} />
          <Route path="/deals" element={<Deals />} />
          <Route path="/team" element={<Team />} />
        </Route>
        <Route path="*" element={<Navigate to="/contacts" replace />} />
      </Routes>
    </Suspense>
  );
}
