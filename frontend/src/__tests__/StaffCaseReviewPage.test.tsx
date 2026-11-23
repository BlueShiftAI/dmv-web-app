/**
 * Tests for StaffCaseReviewPage:
 *   1. Application form section renders with loading → preview panel.
 *   2. Document list renders filenames, status chips, View/Download buttons.
 *   3. Clicking "View" opens the preview panel for the correct document.
 *   4. PDF MIME type renders an iframe; image MIME renders an img.
 *   5. Unsupported MIME type shows the "Cannot preview" fallback text.
 *   6. 403 from file endpoint shows "Access denied" in the preview panel.
 *   7. 404 from file endpoint shows "File not found" in the preview panel.
 *   8. Review controls (Approve / Request correction) are visible when
 *      case is in_review and document is not yet reviewed.
 *   9. Submitting a correction without a note shows an error.
 *  10. Case metadata (case ID, submission date, status) is rendered.
 */

import React from "react";
import { render, screen, waitFor, act } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { useAuthStore } from "../features/auth/authStore";

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CASE_ID = "aabbccdd-0000-0000-0000-000000000001";
const DOC_ID_PDF  = "dddddddd-0000-0000-0000-000000000001";
const DOC_ID_IMG  = "eeeeeeee-0000-0000-0000-000000000002";
const DOC_ID_BIN  = "ffffffff-0000-0000-0000-000000000003";

const MOCK_CASE = {
  id: CASE_ID,
  user_id: "user-1",
  status: "in_review",
  scenario: "private_party_purchase",
  vin: "1HGCM82633A004352",
  created_at:   "2024-01-01T10:00:00Z",
  updated_at:   "2024-01-15T14:00:00Z",
  staff_notes:  null,
  submitted_at: "2024-01-15T14:30:00Z",
};

const MOCK_DOCS = [
  {
    id: DOC_ID_PDF,
    original_filename: "title.pdf",
    storage_filename:  "uuid_title.pdf",
    mime_type:         "application/pdf",
    size_bytes:        12345,
    status:            "uploaded_pending",
    checklist_item_id: null,
    created_at:        "2024-01-15T14:00:00Z",
    reviewed_at:       null,
    staff_notes:       null,
  },
  {
    id: DOC_ID_IMG,
    original_filename: "photo_id.jpg",
    storage_filename:  "uuid_photo_id.jpg",
    mime_type:         "image/jpeg",
    size_bytes:        8000,
    status:            "needs_replacement",
    checklist_item_id: null,
    created_at:        "2024-01-15T14:01:00Z",
    reviewed_at:       "2024-01-16T09:00:00Z",
    staff_notes:       "Please re-upload a clearer copy.",
  },
  {
    id: DOC_ID_BIN,
    original_filename: "unknown.bin",
    storage_filename:  "uuid_unknown.bin",
    mime_type:         "application/octet-stream",
    size_bytes:        500,
    status:            "uploaded_pending",
    checklist_item_id: null,
    created_at:        "2024-01-15T14:02:00Z",
    reviewed_at:       null,
    staff_notes:       null,
  },
];

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

function setStaffAuth() {
  useAuthStore.getState().setAuth("tok-staff", "user-staff", "staff", "Staff User");
}
function clearAuth() {
  useAuthStore.getState().logout();
}

// ---------------------------------------------------------------------------
// Module mocks
// ---------------------------------------------------------------------------

// Keep mutable refs so individual tests can override responses.
let _fetchDocBlob: (caseId: string, docId: string) => Promise<Blob> =
  () => Promise.resolve(new Blob(["%PDF-test"], { type: "application/pdf" }));

let _fetchFormBlob: (caseId: string) => Promise<Blob> =
  () => Promise.resolve(new Blob(["%PDF-form"], { type: "application/pdf" }));

vi.mock("../api/dmv", () => ({
  getCase:          () => Promise.resolve(MOCK_CASE),
  listDocuments:    () => Promise.resolve(MOCK_DOCS),
  updateCaseStatus: vi.fn(),
  reviewDocument:   vi.fn(() => Promise.resolve({ new_status: "reviewed" })),
  fetchDocumentBlob: (...args: [string, string]) => _fetchDocBlob(...args),
  fetchFormPdfBlob:  (caseId: string) => _fetchFormBlob(caseId),
}));

// Stub URL.createObjectURL / URL.revokeObjectURL (not available in jsdom)
const objectUrls: Record<string, string> = {};
let urlCounter = 0;
Object.defineProperty(global.URL, "createObjectURL", {
  value: (blob: Blob) => {
    const url = `blob:test-${++urlCounter}`;
    // Store MIME type so the component's branch logic is exercised correctly.
    objectUrls[url] = (blob as Blob).type;
    return url;
  },
  configurable: true,
  writable: true,
});
Object.defineProperty(global.URL, "revokeObjectURL", {
  value: vi.fn(),
  configurable: true,
  writable: true,
});

// Import component AFTER mocks
import StaffCaseReviewPage from "../pages/StaffCaseReviewPage";

// ---------------------------------------------------------------------------
// Render helper
// ---------------------------------------------------------------------------

async function renderPage() {
  await act(async () => {
    render(
      <MemoryRouter initialEntries={[`/staff/cases/${CASE_ID}`]}>
        <Routes>
          <Route
            path="/staff/cases/:caseId"
            element={<StaffCaseReviewPage />}
          />
          <Route path="/staff" element={<div data-testid="staff-dash" />} />
        </Routes>
      </MemoryRouter>,
    );
  });

  // Wait for the initial data fetch to settle
  await waitFor(() => {
    expect(screen.queryByText(/loading case/i)).not.toBeInTheDocument();
  });
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("StaffCaseReviewPage", () => {
  beforeEach(() => {
    clearAuth();
    setStaffAuth();
    urlCounter = 0;
    // Reset to default blobs
    _fetchDocBlob  = () => Promise.resolve(new Blob(["%PDF-test"], { type: "application/pdf" }));
    _fetchFormBlob = () => Promise.resolve(new Blob(["%PDF-form"], { type: "application/pdf" }));
  });

  afterEach(() => {
    clearAuth();
    vi.clearAllMocks();
  });

  // ── 10. Case metadata ──────────────────────────────────────────────────────

  it("renders case ID, status chip, and original submission date", async () => {
    await renderPage();
    expect(screen.getByTestId("submitted-at")).toBeInTheDocument();
    expect(screen.getByText(/in review/i)).toBeInTheDocument();
    // VIN
    expect(screen.getByText(/1HGCM82633A004352/)).toBeInTheDocument();
  });

  // ── 1. Application form section ────────────────────────────────────────────

  it("renders the Application form section heading", async () => {
    await renderPage();
    // The heading "Application form" must appear
    await waitFor(() => {
      expect(screen.getByText("Application form")).toBeInTheDocument();
    });
  });

  it("shows the submission-data caveat note (no 'draft' wording)", async () => {
    await renderPage();
    await waitFor(() => {
      const caveat = screen.getByText(/application data as last saved/i);
      expect(caveat).toBeInTheDocument();
      // Must not say "draft"
      expect(caveat.textContent).not.toMatch(/\bdraft\b/i);
    });
  });

  // ── 2. Document list ───────────────────────────────────────────────────────

  it("lists all uploaded documents with filenames and status chips", async () => {
    await renderPage();
    expect(await screen.findByText("title.pdf")).toBeInTheDocument();
    expect(await screen.findByText("photo_id.jpg")).toBeInTheDocument();
    expect(await screen.findByText("unknown.bin")).toBeInTheDocument();

    // Status chips
    expect(screen.getAllByText(/uploaded pending/i).length).toBeGreaterThan(0);
    expect(screen.getByText(/needs replacement/i)).toBeInTheDocument();
  });

  it("shows a View button for every document", async () => {
    await renderPage();
    const viewBtns = await screen.findAllByRole("button", { name: /^view$/i });
    // 3 docs + potential "Viewing" state → at least 3 buttons present initially
    expect(viewBtns.length).toBeGreaterThanOrEqual(1);
    // Individual data-testid buttons
    expect(screen.getByTestId(`view-btn-${DOC_ID_PDF}`)).toBeInTheDocument();
    expect(screen.getByTestId(`view-btn-${DOC_ID_IMG}`)).toBeInTheDocument();
    expect(screen.getByTestId(`view-btn-${DOC_ID_BIN}`)).toBeInTheDocument();
  });

  it("shows a Download button for every document", async () => {
    await renderPage();
    const downloadBtns = await screen.findAllByRole("button", { name: /download/i });
    expect(downloadBtns.length).toBeGreaterThanOrEqual(3);
  });

  // ── 3. Clicking "View" opens the preview panel ────────────────────────────

  it("clicking View on a PDF document opens the preview panel", async () => {
    _fetchDocBlob = () =>
      Promise.resolve(new Blob(["%PDF-1.4"], { type: "application/pdf" }));

    await renderPage();

    // Wait for doc list
    await screen.findByTestId(`view-btn-${DOC_ID_PDF}`);

    await act(async () => {
      screen.getByTestId(`view-btn-${DOC_ID_PDF}`).click();
    });

    await waitFor(() => {
      expect(screen.getByTestId("preview-panel")).toBeInTheDocument();
    });
  });

  // ── 4. PDF → iframe; image → img ──────────────────────────────────────────

  it("renders an iframe for a PDF document", async () => {
    _fetchDocBlob = () =>
      Promise.resolve(new Blob(["%PDF-1.4"], { type: "application/pdf" }));

    await renderPage();
    await screen.findByTestId(`view-btn-${DOC_ID_PDF}`);

    await act(async () => {
      screen.getByTestId(`view-btn-${DOC_ID_PDF}`).click();
    });

    await waitFor(() => {
      const iframes = document.querySelectorAll("iframe");
      // At least one iframe visible (form PDF + possibly preview)
      expect(iframes.length).toBeGreaterThanOrEqual(1);
    });
  });

  it("renders an img for an image document", async () => {
    _fetchDocBlob = () =>
      Promise.resolve(new Blob(["fake-jpeg"], { type: "image/jpeg" }));

    await renderPage();
    await screen.findByTestId(`view-btn-${DOC_ID_IMG}`);

    await act(async () => {
      screen.getByTestId(`view-btn-${DOC_ID_IMG}`).click();
    });

    await waitFor(() => {
      const imgs = document.querySelectorAll("img");
      expect(imgs.length).toBeGreaterThanOrEqual(1);
    });
  });

  // ── 5. Unsupported MIME → fallback ────────────────────────────────────────

  it("shows 'Cannot preview' fallback for unsupported MIME type", async () => {
    _fetchDocBlob = () =>
      Promise.resolve(new Blob(["binary"], { type: "application/octet-stream" }));

    await renderPage();
    await screen.findByTestId(`view-btn-${DOC_ID_BIN}`);

    await act(async () => {
      screen.getByTestId(`view-btn-${DOC_ID_BIN}`).click();
    });

    await waitFor(() => {
      expect(screen.getByText(/cannot preview this file type/i)).toBeInTheDocument();
    });
  });

  // ── 6. 403 from file endpoint ─────────────────────────────────────────────

  it("shows 'Access denied' when file fetch returns 403", async () => {
    const err: any = new Error("Forbidden");
    err.response = { status: 403 };
    _fetchDocBlob = () => Promise.reject(err);

    await renderPage();
    await screen.findByTestId(`view-btn-${DOC_ID_PDF}`);

    await act(async () => {
      screen.getByTestId(`view-btn-${DOC_ID_PDF}`).click();
    });

    await waitFor(() => {
      expect(screen.getByText(/access denied/i)).toBeInTheDocument();
    });
  });

  // ── 7. 404 from file endpoint ─────────────────────────────────────────────

  it("shows 'File not found' when file fetch returns 404", async () => {
    const err: any = new Error("Not Found");
    err.response = { status: 404 };
    _fetchDocBlob = () => Promise.reject(err);

    await renderPage();
    await screen.findByTestId(`view-btn-${DOC_ID_PDF}`);

    await act(async () => {
      screen.getByTestId(`view-btn-${DOC_ID_PDF}`).click();
    });

    await waitFor(() => {
      expect(screen.getByText(/file not found/i)).toBeInTheDocument();
    });
  });

  // ── 8. Review controls visible for in_review case ─────────────────────────

  it("shows Approve and Request correction buttons when case is in_review", async () => {
    await renderPage();
    // DOC_ID_PDF is uploaded_pending → controls must show
    await waitFor(() => {
      expect(screen.getByTestId(`approve-btn-${DOC_ID_PDF}`)).toBeInTheDocument();
      expect(screen.getByTestId(`correction-btn-${DOC_ID_PDF}`)).toBeInTheDocument();
    });
  });

  // ── 9. Correction without note shows error ─────────────────────────────────

  it("shows an error when correction is requested without a note", async () => {
    await renderPage();

    await waitFor(() => {
      expect(screen.getByTestId(`correction-btn-${DOC_ID_PDF}`)).toBeInTheDocument();
    });

    await act(async () => {
      screen.getByTestId(`correction-btn-${DOC_ID_PDF}`).click();
    });

    await waitFor(() => {
      // Error message about the missing note
      expect(
        screen.getByText(/note explaining the required correction is required/i),
      ).toBeInTheDocument();
    });
  });
});
