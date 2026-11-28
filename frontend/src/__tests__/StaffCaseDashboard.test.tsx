/**
 * Tests for the Staff Dashboard Cases tab:
 *   - "Review case" button is present for every listed case.
 *   - Each link targets the correct /staff/cases/:caseId route.
 *   - Original submission date is displayed when submitted_at is set.
 *   - "Not recorded" is shown when submitted_at is null.
 *   - Existing status badges are preserved.
 *
 * Strategy: Mock `../api/client` to return controlled fixture data.
 * Provide a fake location so the locationId state is set, which unblocks
 * the cases tab fetch (StaffPage guards it with `if (!locationId) return`).
 */

import React from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { useAuthStore } from "../features/auth/authStore";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function setStaffAuth() {
  useAuthStore.getState().setAuth("tok-staff", "user-staff", "staff", "Staff User");
}
function clearAuth() {
  useAuthStore.getState().logout();
}

function makeCase(overrides: {
  id?: string;
  status?: string;
  submitted_at?: string | null;
} = {}) {
  return {
    id:           overrides.id          ?? "aaaaaaaa-0000-0000-0000-000000000001",
    user_id:      "user-1",
    status:       overrides.status      ?? "submitted",
    scenario:     "private_party_purchase",
    vin:          null,
    created_at:   "2024-01-01T10:00:00Z",
    updated_at:   "2024-01-01T10:00:00Z",
    staff_notes:  null,
    submitted_at: overrides.submitted_at !== undefined
                    ? overrides.submitted_at
                    : "2024-01-15T14:30:00Z",
  };
}

const FAKE_LOCATION = { id: "loc-1", name: "Test Office", city: "Rock Hill", is_demo: true };

// ---------------------------------------------------------------------------
// Module mock — must be top-level for Vitest hoisting.
// Use a module-level variable that tests update before render.
// ---------------------------------------------------------------------------

let _pendingCases: ReturnType<typeof makeCase>[] = [];

vi.mock("../api/client", () => ({
  api: {
    get: vi.fn((url: string) => {
      if (url.includes("/api/cases/pending")) {
        return Promise.resolve({ data: _pendingCases });
      }
      if (url.includes("/api/queue/locations")) {
        return Promise.resolve({ data: [FAKE_LOCATION] });
      }
      return Promise.resolve({ data: [] });
    }),
    post: vi.fn(() => Promise.resolve({ data: {} })),
    patch: vi.fn(() => Promise.resolve({ data: {} })),
  },
}));

vi.mock("../api/dmv", () => ({
  listLocations: () => Promise.resolve([FAKE_LOCATION]),
  updateCaseStatus: vi.fn(),
}));

// Import after mocks so the mocked modules are used
import StaffPage from "../pages/StaffDashboardPage";

// ---------------------------------------------------------------------------
// Render helper
// ---------------------------------------------------------------------------

async function renderAndOpenCasesTab(cases: ReturnType<typeof makeCase>[]) {
  _pendingCases = cases;

  // Re-configure the mock so it returns the new cases array
  const { api } = await import("../api/client");
  (api.get as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
    if (url.includes("/api/cases/pending")) {
      return Promise.resolve({ data: _pendingCases });
    }
    if (url.includes("/api/queue/locations")) {
      return Promise.resolve({ data: [FAKE_LOCATION] });
    }
    // queue entries, appointments, metrics etc.
    return Promise.resolve({ data: [] });
  });

  await act(async () => {
    render(
      <MemoryRouter initialEntries={["/staff"]}>
        <Routes>
          <Route path="/staff" element={<StaffPage />} />
          <Route
            path="/staff/cases/:caseId"
            element={<div data-testid="review-page" />}
          />
        </Routes>
      </MemoryRouter>,
    );
  });

  // Wait for listLocations to resolve and locationId to be set
  await waitFor(() => {
    expect(screen.queryByText("Loading your cases")).not.toBeInTheDocument();
  });

  // Click the Cases tab
  await act(async () => {
    screen.getByRole("button", { name: /📋 Cases/i }).click();
  });

  // Wait for fetchPendingCases to settle
  await waitFor(
    () => {
      const loading = screen.queryByText(/loading cases…/i);
      expect(loading).not.toBeInTheDocument();
    },
    { timeout: 3000 },
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("Staff Dashboard — Cases tab", () => {
  beforeEach(() => {
    clearAuth();
    setStaffAuth();
  });

  afterEach(() => {
    clearAuth();
    vi.clearAllMocks();
  });

  // ── A. Review case link present for every case ────────────────────────────

  it("renders a 'Review case' link for each listed case", async () => {
    await renderAndOpenCasesTab([
      makeCase({ id: "aaaaaaaa-0000-0000-0000-000000000001" }),
      makeCase({ id: "bbbbbbbb-0000-0000-0000-000000000002", status: "in_review" }),
    ]);

    await waitFor(() => {
      const links = screen.getAllByRole("link", { name: /review case/i });
      expect(links).toHaveLength(2);
    }, { timeout: 3000 });
  });

  // ── B. Link href is correct ───────────────────────────────────────────────

  it("each 'Review case' link contains the correct case ID in its href", async () => {
    const id1 = "aaaaaaaa-0000-0000-0000-000000000001";
    const id2 = "bbbbbbbb-0000-0000-0000-000000000002";
    await renderAndOpenCasesTab([
      makeCase({ id: id1 }),
      makeCase({ id: id2, status: "in_review" }),
    ]);

    await waitFor(() => {
      const link1 = screen.getByRole("link", {
        name: new RegExp(`review case ${id1.slice(0, 8)}`, "i"),
      });
      const link2 = screen.getByRole("link", {
        name: new RegExp(`review case ${id2.slice(0, 8)}`, "i"),
      });
      expect(link1).toHaveAttribute("href", `/staff/cases/${id1}`);
      expect(link2).toHaveAttribute("href", `/staff/cases/${id2}`);
    }, { timeout: 3000 });
  });

  // ── C. submitted_at date displayed ────────────────────────────────────────

  it("displays the submitted_at date when available", async () => {
    const id = "cccccccc-0000-0000-0000-000000000003";
    await renderAndOpenCasesTab([makeCase({ id, submitted_at: "2024-03-10T09:15:00Z" })]);

    await waitFor(() => {
      const el = screen.getByTestId(`submitted-at-${id}`);
      expect(el).toBeInTheDocument();
      expect(el.textContent).not.toBe("");
      expect(el.textContent).not.toMatch(/not recorded/i);
    }, { timeout: 3000 });
  });

  // ── D. "Not recorded" for null submitted_at ───────────────────────────────

  it("shows 'Not recorded' when submitted_at is null", async () => {
    const id = "dddddddd-0000-0000-0000-000000000004";
    await renderAndOpenCasesTab([makeCase({ id, submitted_at: null })]);

    await waitFor(() => {
      const el = screen.getByTestId(`submitted-at-${id}`);
      expect(el.textContent).toMatch(/not recorded/i);
    }, { timeout: 3000 });
  });

  // ── E. Status badges are preserved ────────────────────────────────────────

  it("preserves the status badge for each case", async () => {
    await renderAndOpenCasesTab([
      makeCase({ id: "eeeeeeee-0000-0000-0000-000000000005", status: "submitted" }),
      makeCase({ id: "ffffffff-0000-0000-0000-000000000006", status: "in_review" }),
    ]);

    await waitFor(() => {
      expect(screen.getByText("submitted")).toBeInTheDocument();
      expect(screen.getByText("in review")).toBeInTheDocument();
    }, { timeout: 3000 });
  });

  // ── F. "Original submission:" label present ───────────────────────────────

  it("shows 'Original submission:' label in the case card", async () => {
    await renderAndOpenCasesTab([
      makeCase({ id: "gggggggg-0000-0000-0000-000000000007" }),
    ]);

    await waitFor(() => {
      expect(screen.getByText(/original submission:/i)).toBeInTheDocument();
    }, { timeout: 3000 });
  });
});
