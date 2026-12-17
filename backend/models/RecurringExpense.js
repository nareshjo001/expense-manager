const mongoose = require('mongoose');
const { Schema } = mongoose;
const { attachMoneyMinorSync } = require('../utils/moneyMinorSync');

const RecurringExpenseSchema = new Schema({
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'users',
        required: true
    },
    expenseId: {
        type: Schema.Types.ObjectId,
        ref: 'expenses',
        required: true,
    },
    expenseName: {
        type: String,
        required: true
    },
    expenseCategory: {
        type: String,
        required: true
    },
    expenseAmount: {
        type: Number,
        required: function () { return !Number.isSafeInteger(this.expenseAmountMinor); }
    },
    expenseAmountMinor: {
        type: Number,
        min: 1,
        validate: Number.isSafeInteger,
    },
    lastLoggedDate: {
        type: Date,
        required: true
    },
    nextDueDate: {
        type: Date,
        required: true
    },
    status: {
        type: String,
        enum: ['active', 'paused', 'ended'],
        default: 'active',
        required: true
    },
    recurrenceFrequency: {
        type: String,
        enum: ['monthly'],
        default: 'monthly',
        required: true
    },
    pausedAt: {
        type: Date,
        default: null
    },
    resumedAt: {
        type: Date,
        default: null
    },
    endedAt: {
        type: Date,
        default: null
    },
    endDate: {
        type: Date,
        default: null
    },
    // Older schedules can lack the posting flag.
    posting: { type: Boolean, default: false },
    // Lifecycle changes use this version for conditional writes.
    scheduleVersion: {
        type: Number,
        default: 0,
        required: true
    },
    skippedDates: {
        type: [String],
        default: []
    }
}, { timestamps: true });

RecurringExpenseSchema.index(
   { userId: 1, expenseId: 1 },
   { unique: true }
);

RecurringExpenseSchema.index({ nextDueDate: 1 });

attachMoneyMinorSync(RecurringExpenseSchema, [
    { legacyField: 'expenseAmount', minorField: 'expenseAmountMinor' },
]);

const RecurringExpenseModel = mongoose.model(
    'recurringExpenses',
    RecurringExpenseSchema
);

module.exports = { RecurringExpenseModel };