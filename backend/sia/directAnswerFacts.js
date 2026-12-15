"use strict";

const { toMinorUnits, toRupees } = require("../utils/money");

const currency = new Intl.NumberFormat("en-IN", {
  style: "currency", currency: "INR", minimumFractionDigits: 0, maximumFractionDigits: 0,
});
const fractionalCurrency = new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR" });

function format(paise) {
  return (paise % 100 ? fractionalCurrency : currency).format(toRupees(paise));
}

function minor(value) {
  if (!Number.isFinite(value)) return null;
  const paise = toMinorUnits(value);
  return Number.isSafeInteger(paise) ? paise : null;
}

// Only exact single-period lookups qualify.
function requestedTotal(question) {
  if (typeof question !== "string") return null;
  const text = question.toLowerCase().replace(/[’‘]/g, "'").replace(/-/g, " ")
    .replace(/\s+/g, " ").trim().replace(/[?.!]+$/, "").trim();
  const period = /\b(?:(?:so far )?this month|(?:the )?current month|month to date)(?:'s)?\b/;
  if (!period.test(text)) return null;
  const subject = text.replace(period, " ").replace(/\s+/g, " ").trim()
    .replace(/^(?:what(?:'s| is| are| was)|how much(?: did i| have i| i have| i've| is)?|tell me|show me|give me) /, "")
    .replace(/^(?:my |the )/, "").replace(/ (?:so far|for|in|during)$/, "").trim();

  if (/^(?:total (?:amount )?)?(?:i've |i have |i )?(?:spent|spend|spending|expenses|expenditure)(?: total)?$/.test(subject)) return "spending";
  if (/^(?:total )?(?:income|earnings|earn|earned)(?: total)?$/.test(subject)) return "income";
  if (/^net cash ?flow$/.test(subject)) return "net";
  if (/^(?:income (?:vs\.?|versus|and) (?:expenses|spending)|(?:expenses|spending) (?:vs\.?|versus|and) income)$/.test(subject)) return "comparison";
  if (/^(?:total )?budget(?: amount)?$/.test(subject)) return "budget";
  if (/^(?:remaining budget|budget (?:left|remaining)|left in my budget)$/.test(subject)) return "remaining";
  return null;
}

function monthlyFacts(snapshot) {
  if (snapshot?.period?.label !== "this month") return {};
  const { summary, spending, budgets } = snapshot.analytics || {};
  const income = minor(snapshot.income?.currentMonthTotal);
  const reported = minor(summary?.totalSpent);
  const detail = minor(spending?.totalSpent);
  const conflicting = reported !== null && detail !== null && reported !== detail;
  const spent = spending?.hasData === false || conflicting ? null : reported ?? detail;
  const net = income !== null && spent !== null ? income - spent : null;
  return {
    spending: spent,
    income,
    net: Number.isSafeInteger(net) ? net : null,
    budget: budgets?.hasBudget ? minor(budgets.budget) : null,
    remaining: budgets?.hasBudget ? minor(budgets.remainingBudget) : null,
  };
}

const labels = {
  spending: "spending total", income: "income", net: "net cash flow",
  budget: "budget", remaining: "remaining budget",
};

function renderTotal(metric, facts) {
  if (metric === "comparison") {
    return "This month, " + ["income", "spending"].map(key =>
      labels[key] + " is " + (facts[key] == null ? "unavailable" : format(facts[key]))
    ).join(" and ") + ".";
  }
  const value = facts[metric];
  if (value == null) return "Your " + labels[metric] + " is unavailable for this month.";
  if (metric === "spending") return "You spent " + format(value) + " this month.";
  return "Your " + labels[metric] + " is " + format(value) + " this month.";
}

function answerTotal(question, snapshot) {
  const category = /^how much (?:did i spend|have i spent) on (.+?) this month[?.!]*$/i.exec(question?.trim());
  if (category && snapshot?.period?.label === "this month") {
    const distribution = snapshot.analytics?.categories?.monthly?.categoryDistribution;
    const entry = Array.isArray(distribution) && distribution.find(item =>
      typeof item?.category === "string" && item.category.toLowerCase() === category[1].toLowerCase()
    );
    const amount = minor(entry?.amount);
    return amount === null ? "That category total is unavailable for this month."
      : "You spent " + format(amount) + " in that category this month.";
  }
  const metric = requestedTotal(question);
  return metric ? renderTotal(metric, monthlyFacts(snapshot)) : null;
}

// Match the amount to its label to avoid crediting unrelated figures.
function canonicalClaim(text) {
  return text.trim().toLowerCase().replace(/\.$/, "")
    .replace(/(?:₹|\binr\b|\brs\.?)\s*/g, "₹")
    // Accept Indian and international digit grouping.
    .replace(/₹(\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?(?![\d,.])/g,
      (_, units, fraction = "") => "₹" + units.replace(/,/g, "") + "." + fraction.padEnd(2, "0"))
    .replace(/\s+/g, " ");
}

const FIGURE = /[\p{N}\p{Sc}]|\b(?:inr|rs|rupees?|paise|lakhs?|crores?|hundred|thousand|million|billion)\b/iu;
const WRITTEN_AMOUNT = /\b(?:spent|earned|paid|received|cost|is|was|of|to)\s+(?:about\s+|over\s+|under\s+)?(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|[a-z]+teen|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\b/i;
const DURATION = /\b\d+ (?:days?|weeks?|months?|years?)\b/gi;

function hasSupportedFigures(answer, question, snapshot) {
  const durations = new Set(question?.toLowerCase().match(DURATION) || []);
  const sentences = answer.split(/(?<!\brs)[.!?]\s+/i);
  const claims = sentences.filter(sentence => {
    const prose = sentence.replace(DURATION, span => durations.has(span.toLowerCase()) ? "" : span);
    return FIGURE.test(prose) || WRITTEN_AMOUNT.test(prose);
  });
  if (!claims.length) return true;

  const topic = question?.replace(/^explain\s+/i, "");
  const metrics = question === undefined ? Object.keys(labels) : [requestedTotal(topic)];
  const facts = monthlyFacts(snapshot);
  const allowed = new Set();
  for (const metric of metrics) {
    if (!metric || (metric !== "comparison" && facts[metric] == null)) continue;
    const expected = canonicalClaim(renderTotal(metric, facts));
    allowed.add(expected);
    if (question === undefined || requestedTotal(question)) allowed.add(expected.replace(/ this month$/, ""));
  }
  return claims.every(sentence => allowed.has(canonicalClaim(sentence)));
}

module.exports = { answerTotal, hasSupportedFigures };
