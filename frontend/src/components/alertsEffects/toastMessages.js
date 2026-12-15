import { toast } from 'react-toastify';

const loginSuccessToast = (data = {}) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Welcome {data.firstname}
        </div>,
        {
            position: "bottom-left",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
                boxShadow: "0 4px 15px rgba(0,0,0,0.15)",
                maxWidth: "250px",
                padding: "12px 20px",
                border: "1px solid rgba(6, 95, 70, 0.3)",
            },
            containerId: "below-header",
        }
    );
};

const logInErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message} !
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const signUpSuccessToast = (data = {}) => {
    toast.dismiss();
    toast.success(
        <div>
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {data.message}
        </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const signUpErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const expenseAddSuccessToast = (data = {}) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {data.message}!
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const expenseAddErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const deleteSuccessToast = (isPending = false, receiptUnlinkPending = false) => {
    const message = isPending
        ? "Expense deleted. Budget and insights are still refreshing."
        : "Deleted Successfully!";
    toast.dismiss();
    toast.success(
        <div>
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {receiptUnlinkPending
                    ? `${message} We couldn't confirm the receipt was unlinked. Open Receipts to check the link.`
                    : message}
        </div>
        </div>,
        {
            position: "top-right",
            autoClose: receiptUnlinkPending ? 9000 : 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptNeedsReviewToast = () => {
    toast.dismiss();
    toast.warning(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            We couldn't confidently read every field on this receipt. Please double-check before saving.
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fef3c7",
                color: "#92400e",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const merchantRuleSaveSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Rule saved! Future expenses from this merchant will use this category.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const merchantRuleSaveErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't save the rule."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const merchantRuleDeleteSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Rule deleted.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const merchantRuleDeleteErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't delete the rule."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const deleteErrorToast = () => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                Deletion Failed!
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const recurringActionSuccessToast = (message) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {message}
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const recurringActionErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't update this recurring expense."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};


const notificationPreferencesSaveSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Notification preferences saved
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const notificationPreferencesSaveErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't save your notification preferences."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const siaPreferenceSaveSuccessToast = (enabled) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {enabled ? "SIA is turned on" : "SIA is turned off"}
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const siaPreferenceSaveErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't save your SIA preference."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const siaHistoryDeleteSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Your SIA conversation history was deleted
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const siaHistoryDeleteErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't delete your SIA history."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};


const EXPORT_ERROR_MESSAGES = {
    INVALID_DOMAIN: "That data type isn't available to export.",
    INVALID_FORMAT: "That export format isn't supported.",
    INVALID_COMBINATION: "That combination isn't supported -- exporting all data only works as JSON.",
    TOO_MANY_ROWS: "That export has too many rows to generate right now. Try narrowing the date range.",
    MISSING_FIELDS: "Please choose a data type and format before exporting.",
    MISSING_DATES: "Please select both a start date and an end date.",
    INVALID_DATE: "Please select valid dates.",
    INVALID_DATE_RANGE: "Start date cannot be after end date.",
};

const exportQueuedToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Export queued -- it'll show up below once it's ready to download.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const exportDownloadReadyToast = (filename) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {filename ? `${filename} downloaded.` : "Your export downloaded."}
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const exportCreateErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {EXPORT_ERROR_MESSAGES[data.errorCode] || data.message || "Couldn't create this export."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const exportDeleteSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Export deleted.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const exportDeleteErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data?.message || "Couldn't delete this export."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const RECEIPT_LINK_ERROR_MESSAGES = {
    EXPENSE_NOT_FOUND: "That expense couldn't be found.",
    ALREADY_LINKED_TO_ANOTHER_EXPENSE: "This receipt is already linked to a different expense.",
};

const receiptLinkSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Receipt linked to the expense.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptLinkErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {RECEIPT_LINK_ERROR_MESSAGES[data.errorCode] || data.message || "Couldn't link this receipt."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptUnlinkSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Receipt unlinked.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptUnlinkErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't unlink this receipt."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptReviewSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Receipt marked as reviewed.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptReviewErrorToast = (data = {}) => {
    toast.dismiss();
    const message = data.errorCode === "INVALID_CORRECTION"
        ? "One of the corrected values isn't valid. Please check and try again."
        : (data.message || "Couldn't save this receipt's review.");

    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {message}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptDeleteSuccessToast = () => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            Receipt deleted.
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptDeleteErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't delete this receipt."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const RECEIPT_DUPLICATE_DECISION_MESSAGES = {
    confirmed_new: "Kept as a new receipt.",
    linked_existing: "Linked to the existing receipt.",
};

const receiptDuplicateDecisionSuccessToast = (decision) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {RECEIPT_DUPLICATE_DECISION_MESSAGES[decision] || "Duplicate decision saved."}
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const receiptDuplicateDecisionErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {data.message || "Couldn't save this decision."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const IMPORT_ERROR_MESSAGES = {
    IMPORT_EMPTY_FILE: "That file is empty.",
    IMPORT_TOO_MANY_ROWS: "This file has too many rows -- the limit is 5,000.",
    IMPORT_MALFORMED_ROW: "This file has a row that couldn't be read. Please check its formatting.",
    FILE_TOO_LARGE: "This file is too large to upload.",
    INVALID_MAPPING: "Please map date, amount, and merchant to columns in your file.",
};

const importSessionCreatedToast = (rowCount) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {typeof rowCount === 'number'
                ? `File mapped -- ${rowCount} row${rowCount === 1 ? '' : 's'} ready to review.`
                : "File mapped -- review the rows below."}
        </div>,
        {
            position: "top-right",
            autoClose: 3000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const importSessionCreateErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {IMPORT_ERROR_MESSAGES[data.errorCode] || data.message || "Couldn't read this file. Please try again."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const importCommitSuccessToast = (committedCount) => {
    toast.dismiss();
    toast.success(
        <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
            {`Import complete -- ${committedCount} expense${committedCount === 1 ? '' : 's'} added.`}
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                background: "linear-gradient(145deg, #d1fae5, #a7f3d0)",
                color: "#065f46",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

const IMPORT_COMMIT_ERROR_MESSAGES = {
    ALREADY_COMMITTING: "This import is already being committed.",
    SESSION_EXPIRED: "This import session has expired. Please start a new import.",
};

const importCommitErrorToast = (data = {}) => {
    toast.dismiss();
    toast.error(
        <div>
            <div style={{ fontSize: '0.9em', marginTop: '4px' }}>
                {IMPORT_COMMIT_ERROR_MESSAGES[data.errorCode] || data.message || "Couldn't commit this import."}
            </div>
        </div>,
        {
            position: "top-right",
            autoClose: 4000,
            closeOnClick: true,
            pauseOnHover: true,
            draggable: true,
            style: {
                backgroundColor: "#fee2e2",
                color: "#991b1b",
                borderRadius: "12px",
                fontSize: "1rem",
                fontWeight: "500",
            },
            containerId: "below-header",
        }
    );
};

export {
    loginSuccessToast,
    logInErrorToast,
    signUpSuccessToast,
    signUpErrorToast,
    expenseAddSuccessToast,
    expenseAddErrorToast,
    deleteSuccessToast,
    deleteErrorToast,
    merchantRuleSaveSuccessToast,
    merchantRuleSaveErrorToast,
    merchantRuleDeleteSuccessToast,
    merchantRuleDeleteErrorToast,
    receiptNeedsReviewToast,
    recurringActionSuccessToast,
    recurringActionErrorToast,
    notificationPreferencesSaveSuccessToast,
    notificationPreferencesSaveErrorToast,
    siaPreferenceSaveSuccessToast,
    siaPreferenceSaveErrorToast,
    siaHistoryDeleteSuccessToast,
    siaHistoryDeleteErrorToast,
    exportQueuedToast,
    exportDownloadReadyToast,
    exportCreateErrorToast,
    exportDeleteSuccessToast,
    exportDeleteErrorToast,
    receiptLinkSuccessToast,
    receiptLinkErrorToast,
    receiptUnlinkSuccessToast,
    receiptUnlinkErrorToast,
    receiptReviewSuccessToast,
    receiptReviewErrorToast,
    receiptDeleteSuccessToast,
    receiptDeleteErrorToast,
    receiptDuplicateDecisionSuccessToast,
    receiptDuplicateDecisionErrorToast,
    importSessionCreatedToast,
    importSessionCreateErrorToast,
    importCommitSuccessToast,
    importCommitErrorToast
};
