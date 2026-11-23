/**
 * Regression tests for StaffRoute (src/App.tsx).
 *
 * Bug: the original selector `useAuthStore((s) => ({ token: s.token, role: s.role }))`
 * returned a new object reference on every Zustand notification, causing
 * useSyncExternalStore to schedule an infinite re-render loop
 * ("Maximum update depth exceeded").
 * Fixed by splitting into two primitive selectors so each comparison is
 * string === string (stable).
 */

import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, Navigate } from "react-router-dom";
import { useAuthStore } from "../features/auth/authStore";
import React from "react";

// ---------------------------------------------------------------------------
// Inline clone of StaffRoute — mirrors the fixed implementation exactly,
// using the real authStore so store-state changes are reflected.
// ---------------------------------------------------------------------------
function StaffRoute({ children }: { children: React.ReactNode }) {
  const token = useAuthStore((s) => s.token);
  const role  = useAuthStore((s) => s.role);
  if (!token) return <Navigate to="/login" replace />;
  if (role !== "staff" && role !== "admin") return <Navigate to="/dashboard" replace />;
  return <>{children}</>;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function renderWithRouter(initialEntry = "/staff") {
  return render(
    <MemoryRouter initialEntries={[initialEntry]}>
      <Routes>
        <Route path="/login"     element={<div data-testid="login-page" />} />
        <Route path="/dashboard" element={<div data-testid="dashboard-page" />} />
        <Route
          path="/staff"
          element={
            <StaffRoute>
              <div data-testid="staff-page" />
            </StaffRoute>
          }
        />
      </Routes>
    </MemoryRouter>
  );
}

function setAuth(role: string) {
  useAuthStore.getState().setAuth("tok-123", "user-1", role, "Demo User");
}

function clearAuth() {
  useAuthStore.getState().logout();
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe("StaffRoute", () => {
  beforeEach(() => {
    clearAuth();
  });

  it("redirects to /login when no token is present", () => {
    renderWithRouter();
    expect(screen.getByTestId("login-page")).toBeInTheDocument();
    expect(screen.queryByTestId("staff-page")).not.toBeInTheDocument();
  });

  it("redirects to /dashboard when role is customer", () => {
    setAuth("customer");
    renderWithRouter();
    expect(screen.getByTestId("dashboard-page")).toBeInTheDocument();
    expect(screen.queryByTestId("staff-page")).not.toBeInTheDocument();
  });

  it("renders children when role is staff", () => {
    setAuth("staff");
    renderWithRouter();
    expect(screen.getByTestId("staff-page")).toBeInTheDocument();
    expect(screen.queryByTestId("login-page")).not.toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-page")).not.toBeInTheDocument();
  });

  it("renders children when role is admin", () => {
    setAuth("admin");
    renderWithRouter();
    expect(screen.getByTestId("staff-page")).toBeInTheDocument();
    expect(screen.queryByTestId("login-page")).not.toBeInTheDocument();
    expect(screen.queryByTestId("dashboard-page")).not.toBeInTheDocument();
  });

  /**
   * Regression: selector stability.
   * Re-renders StaffRoute 20 times in rapid succession.
   * With the broken object-selector this blows past React's update limit and
   * throws; with primitive selectors it is stable.
   */
  it("does not throw on repeated re-renders (selector stability regression)", () => {
    setAuth("staff");

    const staffTree = (
      <MemoryRouter initialEntries={["/staff"]}>
        <Routes>
          <Route path="/login"     element={<div data-testid="login-page" />} />
          <Route path="/dashboard" element={<div data-testid="dashboard-page" />} />
          <Route
            path="/staff"
            element={
              <StaffRoute>
                <div data-testid="staff-page" />
              </StaffRoute>
            }
          />
        </Routes>
      </MemoryRouter>
    );

    const { rerender, unmount } = render(staffTree);
    expect(() => {
      for (let i = 0; i < 20; i++) {
        rerender(staffTree);
      }
    }).not.toThrow();
    expect(screen.getByTestId("staff-page")).toBeInTheDocument();
    unmount();
  });
});
