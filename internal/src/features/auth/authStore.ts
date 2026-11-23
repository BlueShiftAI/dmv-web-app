import { create } from "zustand";
import { persist } from "zustand/middleware";

// Duplicated from frontend/src/features/auth/authStore.ts
// Keep in sync if the shape changes.
// If the codebase grows, extract to a shared package.

interface AuthState {
  token: string | null;
  userId: string | null;
  role: string | null;
  fullName: string | null;
  setAuth: (token: string, userId: string, role: string, fullName: string) => void;
  logout: () => void;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      token: null,
      userId: null,
      role: null,
      fullName: null,
      setAuth: (token, userId, role, fullName) =>
        set({ token, userId, role, fullName }),
      logout: () => set({ token: null, userId: null, role: null, fullName: null }),
    }),
    // Intentionally a different localStorage key from the customer portal
    // so a customer token stored in the browser cannot bleed into the
    // internal portal session automatically.
    { name: "dmv-internal-auth" }
  )
);
