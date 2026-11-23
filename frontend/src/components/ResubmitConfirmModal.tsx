/**
 * ResubmitConfirmModal
 *
 * Shown when a customer clicks "Update and resubmit application" on a
 * previously rejected case. Forces explicit confirmation before the case
 * is resubmitted to staff, and makes the simulated nature unambiguous.
 */

interface Props {
  caseId: string;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function ResubmitConfirmModal({ caseId, onConfirm, onCancel }: Props) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resubmit-modal-title"
      onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }}
    >
      <div className="w-full max-w-md rounded-xl bg-white shadow-2xl border border-gray-200 overflow-hidden">
        {/* Header */}
        <div className="bg-amber-600 px-6 py-4">
          <h2 id="resubmit-modal-title" className="text-white text-base font-semibold">
            Resubmit Application for Review
          </h2>
          <p className="text-amber-100 text-xs mt-0.5 font-mono">
            Case {caseId.slice(0, 8)}&hellip;
          </p>
        </div>

        {/* Body */}
        <div className="px-6 py-5 space-y-4">
          <div className="rounded-md bg-yellow-50 border border-yellow-300 px-4 py-3 text-sm text-yellow-800">
            <p className="font-semibold">⚠️ Important — Read before continuing</p>
            <ul className="mt-2 space-y-1 list-disc list-inside text-xs leading-relaxed">
              <li>
                This is a <strong>simulated resubmission</strong> for the IBM SkillsBuild
                demo only.
              </li>
              <li>
                Your case will be sent back to demo staff for review using the{" "}
                <strong>same case reference</strong>. No new application is created.
              </li>
              <li>
                Staff will see your prior rejection reason alongside your updated materials.
              </li>
              <li>
                No information is sent to the South Carolina DMV or any government system.
              </li>
            </ul>
          </div>

          <p className="text-sm text-gray-700">
            Confirm that you have addressed the staff feedback and are ready to
            resubmit.
          </p>
        </div>

        {/* Footer */}
        <div className="px-6 pb-5 flex gap-3 justify-end">
          <button
            type="button"
            onClick={onCancel}
            className="btn-secondary"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onConfirm}
            className="btn-primary"
          >
            Confirm Resubmission
          </button>
        </div>
      </div>
    </div>
  );
}
