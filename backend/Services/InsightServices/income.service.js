const { readMinor, toRupees, toMinorUnits } = require('../../utils/money');
const { dayLabel } = require('../../utils/appCalendar');

// Estimate how long the remaining balance lasts at the current spending pace.
const getFinancialRunwayData = (
  totalIncome,
  totalExpenses,
  trackedDays,
  now = new Date()
) => {
  // Runway is undefined without a tracking window or any spending to project.
  if (
    !trackedDays ||
    trackedDays <= 0 ||
    totalExpenses <= 0
  ) {
    return null;
  }

  // Derive the daily burn rate the projection is based on.
  const currentBalance = toRupees(toMinorUnits(totalIncome) - toMinorUnits(totalExpenses));
  const averageDailyExpense = totalExpenses / trackedDays;

  // Handle negative or zero balance
  if (currentBalance <= 0) {
    return {
      runwayDays: 0,
      currentBalance,
      averageDailyExpense: Math.round(averageDailyExpense),
      estimatedExhaustionDate: null,
      subMessage:
        "Your expenses have exceeded your income during this period.",
    };
  }

  // Project the exhaustion date from the remaining balance and burn rate.
  const runwayDays = Math.floor(
    currentBalance / averageDailyExpense
  );

  // Use UTC only for arithmetic on the app's date label, independent of host time.
  const estimatedExhaustionDate = new Date(dayLabel(now));
  estimatedExhaustionDate.setUTCDate(estimatedExhaustionDate.getUTCDate() + runwayDays);

  const formattedDate = estimatedExhaustionDate.toLocaleDateString(
    "en-IN",
    {
      timeZone: "UTC",
      day: "numeric",
      month: "short",
      year: "numeric",
    }
  );

  return {
    runwayDays,
    currentBalance,
    averageDailyExpense: Math.round(averageDailyExpense),
    estimatedExhaustionDate: formattedDate,
    subMessage: `At your current spending pace, remaining balance could last until ${formattedDate}.`,
  };
};

// Calculate the savings rate and its status band.
const getSavingsRateData = (
  totalIncome,
  totalExpenses
) => {
  // Savings rate is meaningless without income to divide by.
  if (!totalIncome || totalIncome <= 0) {
    return null;
  }

  const netBalance = toRupees(toMinorUnits(totalIncome) - toMinorUnits(totalExpenses));

  const savingsRate = Number(
    ((netBalance / totalIncome) * 100).toFixed(1)
  );

  let status = "";
  let subMessage = "";

  // Band the rate into a status, strongest signal first.
  if (savingsRate < 0) {
    status = "Deficit";

    subMessage =
      "Your expenses exceed your income during this period.";
  } else if (savingsRate >= 50) {
    status = "Excellent";

    subMessage =
      "You are retaining more than half of your income. Strong financial discipline.";
  } else if (savingsRate >= 30) {
    status = "Good";

    subMessage =
      "You are saving a healthy portion of your income while managing expenses effectively.";
  } else if (savingsRate >= 10) {
    status = "Moderate";

    subMessage =
      "Your savings are positive, but reducing discretionary spending could improve your financial position.";
  } else {
    status = "Needs Attention";

    subMessage =
      "Most of your income is being spent. Consider reviewing your spending habits.";
  }

  return {
    savingsRate,
    netBalance,
    status,
    subMessage,
  };
};

// Measure how concentrated income is in its single largest source.
const getIncomeDependencyData = (
  incomeRecords = []
) => {
  if (!Array.isArray(incomeRecords) || !incomeRecords.length) {
    return null;
  }

  const totalIncome = incomeRecords.reduce(
    (sum, income) =>
      sum + (readMinor(income, 'incomeAmount') ?? 0),
    0
  );

  if (totalIncome <= 0) {
    return null;
  }

  // Total each income source, falling back to "Unknown" when unlabelled.
  const sourceMap = Object.create(null);

  incomeRecords.forEach((income) => {
    const source = income.incomeSource?.trim() || "Unknown";

    sourceMap[source] =
      (sourceMap[source] ?? 0) +
      (readMinor(income, 'incomeAmount') ?? 0);
  });

  // Rank sources by contribution so the largest drives the dependency risk.
  const sortedSources = Object.entries(sourceMap).sort(
    (a, b) => b[1] - a[1]
  );

  const sourceCount = sortedSources.length;

  const [topSource, topAmount] = sortedSources[0];

  const secondSource =
    sortedSources.length > 1
      ? {
          name: sortedSources[1][0],
          amount: toRupees(sortedSources[1][1]),
        }
      : null;

  const dependencyPercent = Number(
    ((topAmount / totalIncome) * 100).toFixed(1)
  );

  let riskLevel = "";
  let subMessage = "";

  // Band the concentration into a risk level; a lone source always wins.
  if (sourceCount === 1) {
    riskLevel = "Single Income Source";

    subMessage =
      "All income currently comes from one source. Building additional income streams could improve financial resilience.";
  } else if (dependencyPercent >= 80) {
    riskLevel = "High Dependency";

    subMessage =
      `You rely heavily on ${topSource}, which contributes ${dependencyPercent}% of your total income. Diversifying income sources could improve financial stability.`;
  } else if (dependencyPercent >= 50) {
    riskLevel = "Moderate Dependency";

    subMessage =
      `${topSource} contributes ${dependencyPercent}% of your income. Consider developing additional income streams to reduce reliance on a single source.`;
  } else {
    riskLevel = "Diversified";

    subMessage =
      "Your income is reasonably distributed across multiple sources, reducing dependency risk.";
  }

  return {
    topSource,
    topAmount: Math.round(toRupees(topAmount)),
    totalIncome: Math.round(toRupees(totalIncome)),
    dependencyPercent,
    sourceCount,
    secondSource,
    riskLevel,
    subMessage,
  };
};

module.exports = {
  getFinancialRunwayData, 
  getSavingsRateData,
  getIncomeDependencyData
}