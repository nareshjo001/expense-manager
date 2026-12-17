const MINOR_UNITS_PER_RUPEE = 100;

const isFiniteNumber = (value) => typeof value === "number" && Number.isFinite(value);

export const formatMinor = (minorUnits) => {
  if (!isFiniteNumber(minorUnits)) return null;
  return new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(minorUnits / MINOR_UNITS_PER_RUPEE);
};

export const rupeesToMinor = (rupees) => {
  // Shift decimal digits before rounding to avoid floating-point drift.
  const [digits, exponent = "0"] = Math.abs(rupees).toString().split("e");
  const magnitude = Math.round(Number(`${digits}e${Number(exponent) + 2}`));
  return rupees < 0 ? -magnitude : magnitude;
};

export const normalizeExpenseAmount = (raw) => {
  const minor = rupeesToMinor(Number(raw));
  if (!Number.isSafeInteger(minor) || minor <= 0) return null;
  const amount = minor / MINOR_UNITS_PER_RUPEE;
  return rupeesToMinor(amount) === minor ? amount : null;
};

export const moneyInput = (record, field) => {
  const minor = record?.[field + "Minor"];
  return record?.[field] ?? (Number.isSafeInteger(minor) ? minor / MINOR_UNITS_PER_RUPEE : "");
};

export const expenseRupees = (row) => Number.isSafeInteger(row?.expenseAmountMinor)
  ? row.expenseAmountMinor / MINOR_UNITS_PER_RUPEE
  : Number(row?.expenseAmount || 0);

export const expenseTotalMinor = (expenses) =>
  expenses.reduce((total, { expenseAmount, expenseAmountMinor }) => {
    const minor = isFiniteNumber(expenseAmountMinor)
      ? expenseAmountMinor : rupeesToMinor(Number(expenseAmount));
    return total + minor;
  }, 0);

// Prefer minor units and fall back to legacy rupees.
export const formatMoney = (rupees, minor, { fallback = "—" } = {}) => {
  if (isFiniteNumber(minor)) {
    return formatMinor(minor);
  }
  if (isFiniteNumber(rupees)) {
    return formatMinor(rupeesToMinor(rupees));
  }
  return fallback;
};

export const formatAmount = (rupees, minor, { fallback = "—" } = {}) => {
  const formatted = formatMoney(rupees, minor, { fallback: null });
  if (formatted === null) return fallback;
  return formatted.replace(/^₹\s?/, "");
};

export const formatMoneyApprox = (rupees, minor) => {
  const paise = isFiniteNumber(minor)
    ? minor
    : isFiniteNumber(rupees)
      ? rupeesToMinor(rupees)
      : null;
  if (paise === null) return "₹0";
  return `₹${Math.round(paise / MINOR_UNITS_PER_RUPEE).toLocaleString("en-IN")}`;
};

export default formatMoney;
