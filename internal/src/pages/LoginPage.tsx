import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { useNavigate } from "react-router-dom";
import { api } from "../api/client";
import { useAuthStore } from "../features/auth/authStore";

const schema = z.object({
  email: z.string().email("Enter a valid email"),
  password: z.string().min(1, "Password is required"),
});
type FormData = z.infer<typeof schema>;

export default function LoginPage() {
  const {
    register,
    handleSubmit,
    formState: { errors, isSubmitting },
    setError,
  } = useForm<FormData>({ resolver: zodResolver(schema) });

  const setAuth = useAuthStore((s) => s.setAuth);
  const navigate = useNavigate();

  const onSubmit = async (data: FormData) => {
    try {
      // OAuth2 form-encoded login
      const params = new URLSearchParams();
      params.set("username", data.email);
      params.set("password", data.password);

      const resp = await api.post("/api/auth/login", params, {
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
      });
      const { access_token, user_id, role, full_name } = resp.data;

      if (role !== "staff" && role !== "admin") {
        setError("root", {
          message:
            "This portal is for staff and administrators only. " +
            "Please use the customer portal instead.",
        });
        return;
      }

      setAuth(access_token, user_id, role, full_name);
      navigate("/cases");
    } catch (err: any) {
      const msg = err.response?.data?.detail ?? "Sign-in failed. Check your credentials.";
      setError("root", { message: msg });
    }
  };

  return (
    <div className="max-w-sm mx-auto mt-16">
      <div className="text-center mb-8">
        <div className="inline-block bg-internal-900 text-white text-xs font-mono px-3 py-1 rounded mb-4">
          INTERNAL PORTAL
        </div>
        <h1 className="text-2xl font-bold text-slate-900">Staff Sign In</h1>
        <p className="text-sm text-slate-500 mt-1">
          Authorized personnel only. Access is logged.
        </p>
      </div>

      <form
        onSubmit={handleSubmit(onSubmit)}
        className="card space-y-5"
        noValidate
      >
        <div>
          <label htmlFor="email" className="label">Email address</label>
          <input
            id="email"
            type="email"
            className="input"
            autoComplete="email"
            {...register("email")}
          />
          {errors.email && (
            <p className="text-red-600 text-xs mt-1" role="alert">
              {errors.email.message}
            </p>
          )}
        </div>

        <div>
          <label htmlFor="password" className="label">Password</label>
          <input
            id="password"
            type="password"
            className="input"
            autoComplete="current-password"
            {...register("password")}
          />
          {errors.password && (
            <p className="text-red-600 text-xs mt-1" role="alert">
              {errors.password.message}
            </p>
          )}
        </div>

        {errors.root && (
          <p className="text-red-600 text-sm bg-red-50 border border-red-200 rounded p-3" role="alert">
            {errors.root.message}
          </p>
        )}

        <button
          type="submit"
          className="btn-primary w-full"
          disabled={isSubmitting}
        >
          {isSubmitting ? "Signing in…" : "Sign in"}
        </button>
      </form>

      <p className="text-center text-xs text-slate-400 mt-6">
        Not a staff member?{" "}
        <a
          href="http://localhost:5173"
          className="text-internal-600 hover:underline"
        >
          Go to customer portal →
        </a>
      </p>
    </div>
  );
}
