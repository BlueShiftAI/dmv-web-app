import { Link } from "react-router-dom";

export default function NotFoundPage() {
  return (
    <div className="text-center py-24 space-y-4">
      <p className="text-5xl font-bold text-slate-200">404</p>
      <h1 className="text-xl font-semibold text-slate-700">Page not found</h1>
      <p className="text-sm text-slate-500">
        This page does not exist in the internal portal.
      </p>
      <Link to="/" className="btn-secondary text-sm inline-block mt-4">
        ← Back to dashboard
      </Link>
    </div>
  );
}
