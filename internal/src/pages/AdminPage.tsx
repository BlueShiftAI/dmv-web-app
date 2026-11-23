import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import {
  listStaffAccounts,
  createStaffAccount,
  setStaffAccountActive,
  type AdminUser,
} from "../api/internal";

// ---------------------------------------------------------------------------
// Create staff form schema
// ---------------------------------------------------------------------------

const createSchema = z.object({
  full_name: z.string().min(2, "Required"),
  email: z.string().email("Enter a valid email"),
  password: z
    .string()
    .min(8, "At least 8 characters")
    .regex(/[A-Z]/, "Must include an uppercase letter")
    .regex(/[0-9]/, "Must include a number"),
});
type CreateFormData = z.infer<typeof createSchema>;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function fmt(iso: string | null) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-US", {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

// ---------------------------------------------------------------------------
// Component
// ---------------------------------------------------------------------------

export default function AdminPage() {
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionMsg, setActionMsg] = useState<string | null>(null);
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [showCreate, setShowCreate] = useState(false);

  const {
    register,
    handleSubmit,
    reset,
    formState: { errors, isSubmitting },
    setError: setFormError,
  } = useForm<CreateFormData>({ resolver: zodResolver(createSchema) });

  const fetchUsers = () => {
    setLoading(true);
    listStaffAccounts()
      .then(setUsers)
      .catch((e) => setError(e.response?.data?.detail ?? "Failed to load accounts."))
      .finally(() => setLoading(false));
  };

  useEffect(() => { fetchUsers(); }, []);

  const handleToggle = async (user: AdminUser) => {
    setTogglingId(user.id);
    setError(null);
    try {
      const updated = await setStaffAccountActive(user.id, !user.is_active);
      setUsers((prev) => prev.map((u) => (u.id === updated.id ? updated : u)));
      setActionMsg(
        `${updated.full_name} has been ${updated.is_active ? "activated" : "deactivated"}.`
      );
      setTimeout(() => setActionMsg(null), 4000);
    } catch (e: any) {
      setError(e.response?.data?.detail ?? "Action failed.");
    } finally {
      setTogglingId(null);
    }
  };

  const onCreateSubmit = async (data: CreateFormData) => {
    try {
      const created = await createStaffAccount(data);
      setUsers((prev) => [...prev, created]);
      reset();
      setShowCreate(false);
      setActionMsg(`Staff account created for ${created.full_name} (${created.email}).`);
      setTimeout(() => setActionMsg(null), 5000);
    } catch (e: any) {
      setFormError("root", {
        message: e.response?.data?.detail ?? "Failed to create account.",
      });
    }
  };

  return (
    <div className="max-w-4xl space-y-8">
      {/* Page header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1>Staff Account Management</h1>
          <p className="text-sm text-slate-500 mt-1">
            Create, activate, and deactivate staff accounts. Only administrators
            can perform these actions. All changes are logged.
          </p>
        </div>
        <button
          onClick={() => setShowCreate((v) => !v)}
          className="btn-primary text-sm"
        >
          {showCreate ? "Cancel" : "+ Create Staff Account"}
        </button>
      </div>

      {/* Feedback */}
      {error && (
        <div role="alert" className="card bg-red-50 border-red-200 text-red-700 text-sm">
          {error}
        </div>
      )}
      {actionMsg && (
        <div role="status" className="card bg-green-50 border-green-200 text-green-700 text-sm">
          {actionMsg}
        </div>
      )}

      {/* Create form */}
      {showCreate && (
        <div className="card border-internal-200 bg-internal-50 space-y-5">
          <h2 className="text-base">New Staff Account</h2>
          <p className="text-xs text-slate-500">
            The new staff member can sign in immediately after creation.
            They will be assigned the <strong>staff</strong> role and cannot
            create or manage accounts.
          </p>
          <form onSubmit={handleSubmit(onCreateSubmit)} className="space-y-4" noValidate>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="label" htmlFor="new-name">Full name</label>
                <input
                  id="new-name"
                  className="input"
                  {...register("full_name")}
                />
                {errors.full_name && (
                  <p className="text-red-600 text-xs mt-1" role="alert">
                    {errors.full_name.message}
                  </p>
                )}
              </div>
              <div>
                <label className="label" htmlFor="new-email">Email address</label>
                <input
                  id="new-email"
                  type="email"
                  className="input"
                  {...register("email")}
                />
                {errors.email && (
                  <p className="text-red-600 text-xs mt-1" role="alert">
                    {errors.email.message}
                  </p>
                )}
              </div>
              <div className="sm:col-span-2">
                <label className="label" htmlFor="new-password">
                  Temporary password
                </label>
                <input
                  id="new-password"
                  type="password"
                  className="input"
                  autoComplete="new-password"
                  {...register("password")}
                />
                {errors.password && (
                  <p className="text-red-600 text-xs mt-1" role="alert">
                    {errors.password.message}
                  </p>
                )}
                <p className="text-xs text-slate-400 mt-1">
                  Minimum 8 characters, one uppercase letter, one number.
                  Communicate this securely — do not send over email.
                </p>
              </div>
            </div>

            {errors.root && (
              <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded p-2" role="alert">
                {errors.root.message}
              </p>
            )}

            <div className="flex gap-3">
              <button type="submit" disabled={isSubmitting} className="btn-primary text-sm">
                {isSubmitting ? "Creating…" : "Create Account"}
              </button>
              <button
                type="button"
                onClick={() => { setShowCreate(false); reset(); }}
                className="btn-secondary text-sm"
              >
                Cancel
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Staff account list */}
      <section aria-labelledby="accounts-heading">
        <h2 id="accounts-heading" className="mb-4">Staff &amp; Admin Accounts</h2>

        {loading ? (
          <p className="text-slate-400 text-sm animate-pulse">Loading accounts…</p>
        ) : users.length === 0 ? (
          <div className="card text-center py-10 text-slate-400">
            No staff or admin accounts found.
          </div>
        ) : (
          <div className="card overflow-x-auto p-0">
            <table className="w-full text-sm" aria-label="Staff accounts">
              <thead>
                <tr className="text-left border-b border-slate-200 text-xs text-slate-500 bg-slate-50">
                  <th className="px-4 py-3 font-medium">Name</th>
                  <th className="px-4 py-3 font-medium">Email</th>
                  <th className="px-4 py-3 font-medium">Role</th>
                  <th className="px-4 py-3 font-medium">Status</th>
                  <th className="px-4 py-3 font-medium">Created</th>
                  <th className="px-4 py-3 font-medium">Actions</th>
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr
                    key={u.id}
                    className={
                      "border-b border-slate-100 last:border-0 " +
                      (!u.is_active ? "opacity-60 bg-slate-50" : "")
                    }
                  >
                    <td className="px-4 py-3 font-medium">{u.full_name}</td>
                    <td className="px-4 py-3 text-slate-600">{u.email}</td>
                    <td className="px-4 py-3">
                      <span className={u.role === "admin" ? "badge-admin" : "badge-staff"}>
                        {u.role}
                      </span>
                    </td>
                    <td className="px-4 py-3">
                      <span className={u.is_active ? "badge-active" : "badge-inactive"}>
                        {u.is_active ? "Active" : "Inactive"}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-slate-500 text-xs">{fmt(u.created_at)}</td>
                    <td className="px-4 py-3">
                      {/* Admins cannot deactivate themselves — backend also enforces this */}
                      <button
                        onClick={() => handleToggle(u)}
                        disabled={togglingId === u.id}
                        className={
                          u.is_active
                            ? "btn-danger text-xs"
                            : "btn-secondary text-xs"
                        }
                      >
                        {togglingId === u.id
                          ? "…"
                          : u.is_active
                          ? "Deactivate"
                          : "Reactivate"}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="text-xs text-slate-400 mt-3 italic">
          All account changes are recorded in the audit log. Deactivation takes
          effect immediately on the next protected request.
        </p>
      </section>
    </div>
  );
}
