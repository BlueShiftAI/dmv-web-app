/**
 * CaseReviewPage — Staff-only detailed view of a single registration case.
 *
 * Displays:
 *  - Case header (reference, submission timestamp, status, scenario, VIN)
 *  - Customer application form data (read-only, from the current draft)
 *  - Submitted documents with per-document approve/request-correction controls
 *  - Case-level approve/reject decision controls
 *
 * All review outcomes are simulated — this is an educational prototype.
 * Manual review does not verify document authenticity, identity, ownership,
 * or legal validity.
 */
import { useEffect, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import {
  getCase,
  getCaseDraft,
  getChecklist,
  listCaseDocuments,
  reviewDocument,
  updateCaseStatus,
  fetchDocumentBlob,
  type CaseResponse,
  type DraftResponse,
  type ChecklistItemResponse,
  type DocumentRecord,
} from "../api/internal";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const STATUS_CHIP: Record<string, string> = {
  submitted:  "bg-blue-100 text-blue-700",
  in_review:  "bg-yellow-100 text-yellow-800",
  approved:   "bg-green-100 text-green-700",
  rejected:   "bg-red-100 text-red-700",
  draft:      "bg-slate-100 text-slate-600",
  completed:  "bg-purple-100 text-purple-700",
};

const DOC_STATUS_CHIP: Record<string, { label: string; cls: string }> = {
  uploaded_pending:  { label: "⏳ Pending review",       cls: "bg-slate-100 text-slate-600" },
  reviewed:          { label: "✓ Approved",              cls: "bg-green-100 text-green-700" },
  needs_replacement: { label: "⚠ Correction requested", cls: "bg-amber-100 text-amber-700" },
};

function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return "Not recorded";
  return new Date(iso).toLocaleString("en-US", {
    year: "numeric", month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + " B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + " KB";
  return (bytes / (1024 * 1024)).toFixed(1) + " MB";
}

/** Render a draft data section as a readable definition list. */
function DraftSection({ title, data }: { title: string; data: Record<string, unknown> | null | undefined }) {
  if (!data || Object.keys(data).length === 0) {
    return (
      <div>
        <h3 className="text-xs uppercase tracking-wide text-slate-400 mb-1 mt-3">{title}</h3>
        <p className="text-slate-400 italic text-sm">Not filled in.</p>
      </div>
    );
  }
  return (
    <div>
      <h3 className="text-xs uppercase tracking-wide text-slate-400 mb-1 mt-3">{title}</h3>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm">
        {Object.entries(data)
          .filter(([, v]) => v !== null && v !== undefined && v !== "")
          .map(([k, v]) => (
            <div key={k}>
              <dt className="text-slate-500 capitalize">{k.replace(/_/g, " ")}</dt>
              <dd className="font-medium text-slate-800">{String(v)}</dd>
            </div>
          ))}
      </dl>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default function CaseReviewPage() {
  const { caseId } = useParams<{ caseId: string }>();

  const [caseData, setCaseData]   = useState<CaseResponse | null>(null);
  const [draft, setDraft]         = useState<DraftResponse | null>(null);
  const [checklist, setChecklist] = useState<ChecklistItemResponse[]>([]);
  const [docs, setDocs]           = useState<DocumentRecord[]>([]);

  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading]     = useState(true);

  // Per-document blob URLs (fetched on demand via authenticated axios)
  type BlobEntry = { url: string; mimeType: string };
  const [blobUrls, setBlobUrls]       = useState<Record<string, BlobEntry>>({});
  const [blobLoading, setBlobLoading] = useState<Record<string, boolean>>({});
  const [blobError, setBlobError]     = useState<Record<string, string>>({});
  // Keep a ref for cleanup so the revoke runs even if state is stale at unmount
  const blobUrlsRef = useRef<Record<string, BlobEntry>>({});

  // Revoke all blob URLs on unmount
  useEffect(() => {
    return () => {
      Object.values(blobUrlsRef.current).forEach(({ url }) => URL.revokeObjectURL(url));
    };
  }, []);

  const loadBlobUrl = async (docId: string) => {
    if (!caseId || blobUrls[docId] || blobLoading[docId]) return;
    setBlobLoading((p) => ({ ...p, [docId]: true }));
    setBlobError((p) => { const n = { ...p }; delete n[docId]; return n; });
    try {
      const entry = await fetchDocumentBlob(caseId, docId);
      blobUrlsRef.current[docId] = entry;
      setBlobUrls((p) => ({ ...p, [docId]: entry }));
    } catch {
      setBlobError((p) => ({ ...p, [docId]: "Failed to load file." }));
    } finally {
      setBlobLoading((p) => { const n = { ...p }; delete n[docId]; return n; });
    }
  };

  // Per-document review state
  const [correctionNote, setCorrectionNote] = useState<Record<string, string>>({});
  const [docActionLoading, setDocActionLoading] = useState<string | null>(null);
  const [docActionError, setDocActionError]     = useState<string | null>(null);
  const [docActionMsg, setDocActionMsg]         = useState<string | null>(null);

  // Case-level decision state
  const [caseLoading, setCaseLoading] = useState(false);
  const [caseActionError, setCaseActionError] = useState<string | null>(null);
  const [caseActionMsg, setCaseActionMsg]     = useState<string | null>(null);
  const [rejectionNotes, setRejectionNotes]   = useState("");

  // ── Load all case data ────────────────────────────────────────────────────
  useEffect(() => {
    if (!caseId) return;
    setLoading(true);
    setLoadError(null);

    Promise.all([
      getCase(caseId),
      getCaseDraft(caseId),
      getChecklist(caseId),
      listCaseDocuments(caseId),
    ])
      .then(([c, d, cl, dl]) => {
        setCaseData(c);
        setDraft(d);
        setChecklist(cl);
        setDocs(dl);
      })
      .catch((e: any) => {
        const status = e.response?.status;
        if (status === 403) setLoadError("Access denied. You do not have permission to view this case.");
        else if (status === 404) setLoadError("Case not found.");
        else setLoadError(e.response?.data?.detail ?? "Failed to load case data.");
      })
      .finally(() => setLoading(false));
  }, [caseId]);

  const refreshDocs = async () => {
    if (!caseId) return;
    try {
      const dl = await listCaseDocuments(caseId);
      setDocs(dl);
    } catch { /* silent — user will see stale data */ }
  };

  // ── Document review actions ───────────────────────────────────────────────
  const handleDocReview = async (
    docId: string,
    status: "reviewed" | "needs_replacement",
  ) => {
    if (!caseId) return;
    const note = correctionNote[docId]?.trim();
    if (status === "needs_replacement" && !note) {
      setDocActionError("A correction note is required when requesting a correction.");
      return;
    }
    setDocActionLoading(docId);
    setDocActionError(null);
    setDocActionMsg(null);
    try {
      await reviewDocument(caseId, docId, status, note);
      await refreshDocs();
      setCorrectionNote((prev) => { const n = { ...prev }; delete n[docId]; return n; });
      setDocActionMsg(status === "reviewed" ? "Document approved." : "Correction requested.");
      setTimeout(() => setDocActionMsg(null), 4000);
    } catch (e: any) {
      setDocActionError(e.response?.data?.detail ?? "Document review failed.");
    } finally {
      setDocActionLoading(null);
    }
  };

  // ── Case-level decision ───────────────────────────────────────────────────
  const handleCaseAction = async (newStatus: string) => {
    if (!caseId) return;
    if (newStatus === "rejected" && !rejectionNotes.trim()) {
      setCaseActionError("A rejection reason is required.");
      return;
    }
    setCaseLoading(true);
    setCaseActionError(null);
    setCaseActionMsg(null);
    try {
      const updated = await updateCaseStatus(caseId, newStatus, rejectionNotes.trim() || undefined);
      setCaseData(updated);
      setRejectionNotes("");
      setCaseActionMsg(`Case ${newStatus.replace("_", " ")}.`);
      setTimeout(() => setCaseActionMsg(null), 4000);
    } catch (e: any) {
      const detail = e.response?.data?.detail;
      if (detail && typeof detail === "object" && detail.message) {
        const items: Array<{ label: string }> = detail.blocking_documents ?? [];
        const list = items.map((i) => i.label).join(", ");
        setCaseActionError(`${detail.message}${list ? ` Blocking: ${list}` : ""}`);
      } else {
        setCaseActionError(typeof detail === "string" ? detail : "Case action failed.");
      }
    } finally {
      setCaseLoading(false);
    }
  };

  // ── Checklist lookup by id ────────────────────────────────────────────────
  const checklistById = Object.fromEntries(checklist.map((i) => [i.id, i]));

  // ── Render: loading / error ───────────────────────────────────────────────
  if (loading) {
    return (
      <div className="space-y-4">
        <Link to="/cases" className="text-sm text-internal-600 hover:underline">← Back to case list</Link>
        <p className="text-slate-400 animate-pulse">Loading case…</p>
      </div>
    );
  }

  if (loadError || !caseData) {
    return (
      <div className="space-y-4">
        <Link to="/cases" className="text-sm text-internal-600 hover:underline">← Back to case list</Link>
        <div className="card bg-red-50 border-red-200 text-red-700 text-sm" role="alert">
          {loadError ?? "Case could not be loaded."}
        </div>
      </div>
    );
  }

  const draftData = (draft?.data ?? {}) as Record<string, unknown>;
  const approvedCount = docs.filter((d) => d.status === "reviewed").length;

  return (
    <div className="space-y-8 max-w-4xl">

      {/* ── Return link ────────────────────────────────────────────────────── */}
      <Link to="/cases" className="text-sm text-internal-600 hover:underline inline-block">
        ← Back to case list
      </Link>

      {/* ── Case header ────────────────────────────────────────────────────── */}
      <div className="card space-y-3">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <h1 className="text-lg font-semibold text-slate-800 font-mono">
              Case {caseData.id.slice(0, 8)}&hellip;
            </h1>
            <p className="text-xs text-slate-400 mt-0.5 font-mono break-all">{caseData.id}</p>
          </div>
          <span className={
            "text-sm rounded-full px-3 py-1 font-medium " +
            (STATUS_CHIP[caseData.status] ?? "bg-slate-100 text-slate-600")
          }>
            {caseData.status.replace("_", " ")}
          </span>
        </div>

        <dl className="grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-2 text-sm">
          <div>
            <dt className="text-slate-500 text-xs uppercase tracking-wide">Transaction</dt>
            <dd className="font-medium capitalize">{caseData.scenario.replace(/_/g, " ")}</dd>
          </div>
          {caseData.vin && (
            <div>
              <dt className="text-slate-500 text-xs uppercase tracking-wide">VIN</dt>
              <dd className="font-mono font-medium">{caseData.vin}</dd>
            </div>
          )}
          <div>
            <dt className="text-slate-500 text-xs uppercase tracking-wide">Submitted</dt>
            <dd className="font-medium">{fmtDateTime(caseData.submitted_at)}</dd>
          </div>
          <div>
            <dt className="text-slate-500 text-xs uppercase tracking-wide">Case opened</dt>
            <dd className="font-medium">{fmtDateTime(caseData.created_at)}</dd>
          </div>
          <div>
            <dt className="text-slate-500 text-xs uppercase tracking-wide">Last updated</dt>
            <dd className="font-medium">{fmtDateTime(caseData.updated_at)}</dd>
          </div>
          {caseData.staff_notes && (
            <div className="sm:col-span-2">
              <dt className="text-slate-500 text-xs uppercase tracking-wide">Prior rejection notes</dt>
              <dd className="font-medium text-amber-700 bg-amber-50 border border-amber-200 rounded px-3 py-1.5 mt-0.5">
                {caseData.staff_notes}
              </dd>
            </div>
          )}
        </dl>

        <p className="text-xs text-slate-400 italic">
          "Approved" here means accepted for this demonstration workflow only —
          not a verification of authenticity, identity, ownership, or legal validity.
        </p>
      </div>

      {/* ── Application form data ───────────────────────────────────────────── */}
      <section aria-labelledby="form-section-heading">
        <div className="flex items-center justify-between flex-wrap gap-2 mb-3">
          <h2 id="form-section-heading" className="text-base font-semibold text-slate-700">
            Application Form
          </h2>
          <div className="flex gap-2 text-xs">
            <span className="text-slate-400 italic">
              {draft
                ? `Draft v${draft.version} · last saved ${fmtDateTime(draft.updated_at)}`
                : "No draft on file"}
            </span>
            {caseId && (
              <a
                href={`/api/cases/${caseId}/draft/pdf`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-internal-600 underline hover:text-internal-800"
              >
                Download PDF ↗
              </a>
            )}
          </div>
        </div>

        <div className="card bg-amber-50 border-amber-200 text-xs text-amber-800 mb-4">
          <strong>Demonstration draft only.</strong>{" "}
          {draft?.metadata?.disclaimer ??
            "This is a preparation summary, not an officially submitted SCDMV form."}
          {" "}The displayed data reflects the customer's current draft and may have been
          edited after submission. This app does not preserve a submission snapshot.
        </div>

        <div className="card space-y-1">
          {Object.keys(draftData).length === 0 ? (
            <p className="text-slate-400 italic text-sm">No form data saved.</p>
          ) : (
            <>
              <DraftSection title="Vehicle Information"  data={draftData.vehicle as Record<string, unknown>} />
              <DraftSection title="Buyer / Applicant"   data={draftData.buyer   as Record<string, unknown>} />
              <DraftSection title="Seller"              data={draftData.seller  as Record<string, unknown>} />
              <DraftSection title="Purchase Details"    data={draftData.purchase as Record<string, unknown>} />
              {(draftData.signatures as any)?.buyer && (
                <div>
                  <h3 className="text-xs uppercase tracking-wide text-slate-400 mb-1 mt-3">Buyer Signature (simulated)</h3>
                  <p className="text-sm font-medium italic text-slate-700">
                    {(draftData.signatures as any).buyer.typed_name}
                    <span className="ml-2 text-xs text-slate-400 not-italic">
                      {fmtDateTime((draftData.signatures as any).buyer.signed_at)}
                    </span>
                  </p>
                </div>
              )}
              {draftData.additional_notes && (
                <DraftSection title="Additional Notes" data={{ notes: draftData.additional_notes }} />
              )}
            </>
          )}
        </div>
      </section>

      {/* ── Submitted documents ─────────────────────────────────────────────── */}
      <section aria-labelledby="docs-section-heading">
        <div className="flex items-center gap-3 mb-3 flex-wrap">
          <h2 id="docs-section-heading" className="text-base font-semibold text-slate-700">
            Submitted Documents
          </h2>
          <span className="text-xs text-slate-500">
            {approvedCount}/{docs.length} approved
          </span>
        </div>

        {docActionMsg && (
          <p className="text-green-700 text-sm mb-2" role="status">{docActionMsg}</p>
        )}
        {docActionError && (
          <p className="text-red-600 text-sm mb-2" role="alert">{docActionError}</p>
        )}

        {docs.length === 0 ? (
          <div className="card text-slate-400 text-sm">No documents uploaded for this case.</div>
        ) : (
          <ul className="space-y-3">
            {docs.map((doc) => {
              const item = doc.checklist_item_id ? checklistById[doc.checklist_item_id] : null;
              const statusConf = DOC_STATUS_CHIP[doc.status] ?? DOC_STATUS_CHIP.uploaded_pending;
              const isImage   = doc.mime_type.startsWith("image/");
              const blob      = blobUrls[doc.id];
              const isBlobLoading = !!blobLoading[doc.id];
              const blobErr   = blobError[doc.id];

              return (
                <li key={doc.id} className="card space-y-2 text-sm">
                  {/* Doc header row */}
                  <div className="flex items-start gap-3 flex-wrap">
                    <div className="flex-1 min-w-0">
                      {item && (
                        <p className="text-xs text-slate-500 uppercase tracking-wide mb-0.5">
                          {item.label}
                        </p>
                      )}
                      <p className="font-medium truncate">{doc.original_filename}</p>
                      <p className="text-xs text-slate-400">
                        {formatBytes(doc.size_bytes)}
                        {" · "}Uploaded {fmtDateTime(doc.created_at)}
                        {doc.reviewed_at && (
                          <> · Reviewed {fmtDateTime(doc.reviewed_at)}</>
                        )}
                      </p>
                    </div>
                    <span className={`rounded-full px-2 py-0.5 text-xs font-medium flex-shrink-0 ${statusConf.cls}`}>
                      {statusConf.label}
                    </span>
                  </div>

                  {/* Staff note */}
                  {doc.staff_notes && (
                    <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded px-2 py-1">
                      <span className="font-semibold">Correction note: </span>{doc.staff_notes}
                    </p>
                  )}

                  {/* View / Download — fetched via authenticated axios then served as blob URL */}
                  <div className="flex flex-wrap gap-3 text-xs items-center">
                    {!blob && !isBlobLoading && (
                      <button
                        type="button"
                        className="text-internal-600 underline hover:text-internal-800"
                        onClick={() => loadBlobUrl(doc.id)}
                      >
                        Load file
                      </button>
                    )}
                    {isBlobLoading && (
                      <span className="text-slate-400 animate-pulse">Loading…</span>
                    )}
                    {blobErr && (
                      <span className="text-red-600">{blobErr}</span>
                    )}
                    {blob && (
                      <>
                        {isImage ? (
                          <a
                            href={blob.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="text-internal-600 underline hover:text-internal-800"
                          >
                            View ↗
                          </a>
                        ) : (
                          <span className="text-slate-400 italic">Preview not available for this type</span>
                        )}
                        <a
                          href={blob.url}
                          className="text-internal-600 underline hover:text-internal-800"
                          download={doc.original_filename}
                        >
                          Download
                        </a>
                      </>
                    )}
                  </div>

                  {/* Review controls */}
                  <div className="flex gap-2 items-end flex-wrap border-t border-slate-100 pt-2">
                    {doc.status !== "reviewed" && (
                      <button
                        type="button"
                        disabled={docActionLoading === doc.id}
                        className="btn-primary text-xs py-0.5"
                        onClick={() => handleDocReview(doc.id, "reviewed")}
                      >
                        {docActionLoading === doc.id ? "…" : "✓ Approve"}
                      </button>
                    )}
                    {doc.status !== "needs_replacement" && (
                      <div className="flex gap-1 items-center flex-1 min-w-0">
                        <input
                          type="text"
                          className="input text-xs py-0.5 flex-1 min-w-0"
                          placeholder="Correction note (required)"
                          value={correctionNote[doc.id] ?? ""}
                          onChange={(e) =>
                            setCorrectionNote((prev) => ({ ...prev, [doc.id]: e.target.value }))
                          }
                          aria-label={`Correction note for ${doc.original_filename}`}
                        />
                        <button
                          type="button"
                          disabled={docActionLoading === doc.id}
                          className="btn-secondary text-xs py-0.5 flex-shrink-0"
                          onClick={() => handleDocReview(doc.id, "needs_replacement")}
                        >
                          {docActionLoading === doc.id ? "…" : "⚠ Request correction"}
                        </button>
                      </div>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>

      {/* ── Case-level decisions ────────────────────────────────────────────── */}
      <section aria-labelledby="decision-section-heading">
        <h2 id="decision-section-heading" className="text-base font-semibold text-slate-700 mb-3">
          Case Decision
        </h2>

        {caseActionMsg && (
          <p className="text-green-700 text-sm mb-2" role="status">{caseActionMsg}</p>
        )}
        {caseActionError && (
          <p className="text-red-600 text-sm mb-2" role="alert">{caseActionError}</p>
        )}

        <div className="card space-y-3">
          <div>
            <label htmlFor="rejection-notes" className="label text-xs">
              Staff notes / rejection reason
            </label>
            <input
              id="rejection-notes"
              className="input text-sm mt-1"
              placeholder="Required if returning to customer"
              value={rejectionNotes}
              onChange={(e) => setRejectionNotes(e.target.value)}
            />
          </div>

          <div className="flex gap-2 flex-wrap">
            {caseData.status === "submitted" && (
              <button
                type="button"
                onClick={() => handleCaseAction("in_review")}
                disabled={caseLoading}
                className="btn-secondary text-sm"
              >
                {caseLoading ? "…" : "🔍 Start Review"}
              </button>
            )}
            {caseData.status === "in_review" && (
              <>
                <button
                  type="button"
                  onClick={() => handleCaseAction("approved")}
                  disabled={caseLoading}
                  className="btn-primary text-sm"
                  title="All documents must be individually approved or waived before case approval"
                >
                  {caseLoading ? "…" : "✓ Approve Case"}
                </button>
                <button
                  type="button"
                  onClick={() => handleCaseAction("rejected")}
                  disabled={caseLoading}
                  className="btn-secondary text-sm"
                >
                  {caseLoading ? "…" : "✗ Return to Customer"}
                </button>
              </>
            )}
            {(caseData.status === "approved" || caseData.status === "rejected" || caseData.status === "completed") && (
              <p className="text-slate-400 text-sm italic">
                No further case-level actions available for status "{caseData.status.replace("_", " ")}".
              </p>
            )}
          </div>

          <p className="text-xs text-slate-400 italic">
            Simulated review flow — not an official SCDMV process. Document approvals and case
            outcomes do not establish legal validity.
          </p>
        </div>
      </section>

    </div>
  );
}
