import { Routes, Route, Navigate } from "react-router-dom";
import InternalLayout from "./components/InternalLayout";
import LoginPage from "./pages/LoginPage";
import StaffCasesPage from "./pages/StaffCasesPage";
import CaseReviewPage from "./pages/CaseReviewPage";
import AdminPage from "./pages/AdminPage";
import NotFoundPage from "./pages/NotFoundPage";
import { useAuthStore } from "./features/auth/authStore";

// ---------------------------------------------------------------------------
// Route guards
// ---------------------------------------------------------------------------

/** Requires a valid internal session (any privileged role). */
function StaffRoute({ children }: { children: React.ReactNode }) {
  const { token, role } = useAuthStore((s) => ({ token: s.token, role: s.role }));
  if (!token) return <Navigate to="/login" replace />;
  if (role !== "staff" && role !== "admin") {
    // A customer token was used — sign out and redirect.
    useAuthStore.getState().logout();
    return <Navigate to="/login" replace />;
  }
  return <>{children}</>;
}

/** Requires admin role specifically. */
function AdminRoute({ children }: { children: React.ReactNode }) {
  const { token, role } = useAuthStore((s) => ({ token: s.token, role: s.role }));
  if (!token) return <Navigate to="/login" replace />;
  if (role !== "admin") return <Navigate to="/cases" replace />;
  return <>{children}</>;
}

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

export default function App() {
  return (
    <InternalLayout>
      <Routes>
        <Route path="/login" element={<LoginPage />} />

        <Route
          path="/cases"
          element={<StaffRoute><StaffCasesPage /></StaffRoute>}
        />

        <Route
          path="/cases/:caseId"
          element={<StaffRoute><CaseReviewPage /></StaffRoute>}
        />

        <Route
          path="/admin"
          element={<AdminRoute><AdminPage /></AdminRoute>}
        />

        {/* Default: authenticated staff → cases; unauthenticated → login */}
        <Route path="/" element={<Navigate to="/cases" replace />} />

        <Route path="*" element={<NotFoundPage />} />
      </Routes>
    </InternalLayout>
  );
}
