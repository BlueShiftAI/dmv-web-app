import { Link, useNavigate } from "react-router-dom";
import { useAuthStore } from "../features/auth/authStore";

interface Props { children: React.ReactNode; }

export default function InternalLayout({ children }: Props) {
  const { token, fullName, role, logout } = useAuthStore();
  const navigate = useNavigate();

  const handleLogout = () => {
    logout();
    navigate("/login");
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      {/* Distinct indigo header — immediately distinguishable from customer app */}
      <header className="bg-internal-900 text-white">
        <nav
          className="max-w-7xl mx-auto px-4 py-3 flex items-center justify-between"
          aria-label="Internal portal navigation"
        >
          <div className="flex items-center gap-3">
            <span className="text-xs bg-internal-700 text-internal-200 rounded px-2 py-0.5 font-mono">
              INTERNAL
            </span>
            <Link to="/" className="font-bold text-base tracking-tight text-white hover:text-internal-200">
              DMV Staff Portal
            </Link>
          </div>

          <div className="flex items-center gap-5 text-sm">
            {token ? (
              <>
                <span className="text-internal-300 hidden sm:inline text-xs">
                  {fullName}
                  {role && (
                    <span className="ml-1.5 bg-internal-700 text-internal-200 rounded px-1.5 py-0.5 font-mono text-xs">
                      {role}
                    </span>
                  )}
                </span>
                <Link to="/cases" className="hover:text-internal-200 transition">
                  Cases
                </Link>
                {role === "admin" && (
                  <Link to="/admin" className="hover:text-internal-200 transition">
                    Admin
                  </Link>
                )}
                <button
                  onClick={handleLogout}
                  className="hover:text-internal-200 transition"
                >
                  Sign out
                </button>
              </>
            ) : (
              <Link to="/login" className="hover:text-internal-200 transition font-semibold">
                Sign in
              </Link>
            )}
          </div>
        </nav>
      </header>

      <main className="flex-1 max-w-7xl mx-auto px-4 py-8 w-full">
        {children}
      </main>

      <footer className="bg-slate-100 border-t border-slate-200 text-center py-3 text-xs text-slate-500">
        DMV Internal Portal · Educational prototype · Not affiliated with the SCDMV ·
        Restricted to authorized staff and administrators
      </footer>
    </div>
  );
}
