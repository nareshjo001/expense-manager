const mongoose = require('mongoose');
const { Schema } = mongoose;
const { minorOnlyEnabled } = require('../utils/moneyStorage');
const { attachMoneyMinorSync } = require('../utils/moneyMinorSync');
const { parseMonthKey } = require('../utils/monthKeyNormalization');

const userSchema = new Schema({
    fullName: {
        type: String,
        required: true
    },
    email: {
        type: String,
        required: true,
        unique: true,
        lowercase: true,
        trim: true,
    },
    password: {
        type: String,
        required: true
    },

    otp: {
        type: String
    },
    otpExpiry: {
        type: Date
    }, 
    lastOtpSent: {
        type: Date
    },

    isVerified: {
       type: Boolean,
       default: false
    },
    isPasswordReset: {
        type: Boolean,
        default: false
    },
    passwordResetExpiry: {
        type: Date
    },

    verificationExpiresAt: {
        type: Date,
        index: { expireAfterSeconds: 0 }
    },

    deletionRequestedAt: {
        type: Date,
        default: null
    },
    deletionScheduledPurgeAt: {
        type: Date,
        default: null
    },
    deletionPurgeStartedAt: {
        type: Date,
        default: null
    }
}, { timestamps: true });

const expenseSchema = new Schema({
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'users',
        required: true
    },
    id: {
        type: String,
        required: true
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
        // CSV credits are signed. Manual entries and recurring charges stay positive.
        validate(value) {
            return Number.isSafeInteger(value) &&
                (value > 0 || (minorOnlyEnabled() && this.id?.startsWith('import:')));
        },
    },
    expenseDate: {
        type: Date,
        required: true
    },
    expenseDescription: {
        type: String,
        default: ""
    },
    isRecurring: {
        type: Boolean,
        default: false
    },
    recurringDefinitionId: {
        type: Schema.Types.ObjectId,
        ref: 'recurringExpenses',
        immutable: true
    },

    // Legacy feedback IDs cannot safely deduplicate replays.
    mlFeedbackExpected: { type: Boolean, immutable: true },

    mlPredictedCategory: {
        type: String,
        default: ""
    },
    mlConfidence: {
        type: Number,
        default: 0
    },
    wasMlCorrected: {
        type: Boolean,
        default: false
    },

    wasMlAbstained: {
        type: Boolean,
        default: false
    }
}, { timestamps: true });

expenseSchema.index({ userId: 1, id: 1 }, { unique: true });

expenseSchema.index({ userId: 1, expenseDate: 1 });

attachMoneyMinorSync(expenseSchema, [
    { legacyField: 'expenseAmount', minorField: 'expenseAmountMinor' },
]);

const budgetSchema = new Schema({
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'users',
        required: true
    },
    month: {
        type: String,
        required: true,
        validate: {
            validator: (value) => parseMonthKey(value) !== null,
            message: (props) => `${props.value} is not a valid "MMM YYYY" budget month key.`,
        },
    },
    budget: {
        type: Number,
        min: 0,
        required: function () { return !Number.isSafeInteger(this.budgetMinor); },
    },
    budgetMinor: {
        type: Number,
        min: 0,
        validate: Number.isSafeInteger,
    },
    spent: {
        type: Number,
        min: 0,
        required: function () { return !Number.isSafeInteger(this.spentMinor); }
    },
    spentMinor: {
        type: Number,
        // Imported credits can make a month's net spending negative.
        validate: value => Number.isSafeInteger(value) && (value >= 0 || minorOnlyEnabled()),
    },
    syncRevision: {
        type: Number,
        default: 0
    }
}, { timestamps: true });

budgetSchema.index({ userId: 1, month: 1 }, { unique: true });

attachMoneyMinorSync(budgetSchema, [
    { legacyField: 'budget', minorField: 'budgetMinor' },
    { legacyField: 'spent', minorField: 'spentMinor' },
]);

const MlFeedbackSchema = new mongoose.Schema({
    expenseId: { type: Schema.Types.ObjectId, ref: 'expenses', immutable: true },

    expenseName: {
        type: String,
        required: true
    },

    predictedCategory: {
        type: String,
        required: true
    },

    actualCategory: {
        type: String,
        required: true
    },

    confidence: {
        type: Number,
        default: 0
    },

    corrected: {
        type: Boolean,
        default: false
    },

    abstained: {
        type: Boolean,
        default: false
    },

    outcome: {
        type: String,
        enum: {
            values: ['accepted', 'corrected', 'viewed', 'abstained'],
            message: '{VALUE} is not a valid feedback outcome'
        },
        default: null
    },

    status: {
        type: String,
        enum: {
            values: ['pending', 'reserved', 'trained', 'needs_review'],
            message: '{VALUE} is not a valid feedback status'
        },
        default: null
    },

    trainingRunId: {
        type: Schema.Types.ObjectId,
        default: null
    },

    attempts: {
        type: Number,
        default: 0,
        min: [0, 'attempts cannot be negative']
    },

    lastError: {
        type: String,
        default: null
    },

    reservedAt: {
        type: Date,
        default: null
    },

    trainedAt: {
        type: Date,
        default: null
    },

    userId: {
        type: Schema.Types.ObjectId,
        ref: "users"
    }

}, {
    timestamps: true
});

const IncomeSchema = new mongoose.Schema({
    userId: {
        type: Schema.Types.ObjectId,
        ref: 'users',
        required: true
    },
    incomeSource: {
        type: String,
        required: true
    },
    incomeAmount: {
        type: Number,
        required: function () { return !Number.isSafeInteger(this.incomeAmountMinor); }
    },
    incomeAmountMinor: {
        type: Number,
        min: 1,
        validate: Number.isSafeInteger,
    },
    incomeDate: {
        type: Date,
        required: true
    },
    idempotencyKey: {
        type: String,
        default: undefined
    }
}, { timestamps: true });



IncomeSchema.index({ userId: 1, incomeDate: 1 });

const INCOME_IDEMPOTENCY_INDEX = {
    key: { userId: 1, idempotencyKey: 1 },
    options: {
        unique: true,
        partialFilterExpression: { idempotencyKey: { $exists: true } },
        name: 'userId_1_idempotencyKey_1',
    },
};

IncomeSchema.index(INCOME_IDEMPOTENCY_INDEX.key, INCOME_IDEMPOTENCY_INDEX.options);

attachMoneyMinorSync(IncomeSchema, [
    { legacyField: 'incomeAmount', minorField: 'incomeAmountMinor' },
]);

const ExpenseModel = mongoose.model('expenses', expenseSchema);
const UserModel = mongoose.model('users', userSchema);
const IncomeModel = mongoose.model('incomes', IncomeSchema);
const BudgetModel = mongoose.model('budget', budgetSchema);
const MlFeedbackModel = mongoose.model('mlFeedback', MlFeedbackSchema);
module.exports = {
    UserModel,
    ExpenseModel,
    IncomeModel,
    BudgetModel,
    MlFeedbackModel,
    INCOME_IDEMPOTENCY_INDEX,
};
