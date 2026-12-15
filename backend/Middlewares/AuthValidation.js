const Joi = require('joi');
const { parseDateRange } = require('../utils/calendarDateRange');
const { authSchemas, validateAuthRequest } = require('../Services/AuthServices/validation.service');
const { MAX_PERIOD_SPAN_DAYS } = require('../utils/dateRangeLimits');

const signupValidation = validateAuthRequest(authSchemas.signup);

const loginValidation = validateAuthRequest(authSchemas.login);
const emailOnlyValidation = validateAuthRequest(authSchemas.emailOnly);
const verifyOtpValidation = validateAuthRequest(authSchemas.verifyOtp);
const resetPasswordValidation = validateAuthRequest(authSchemas.resetPassword);

const expenseValidation = (req, res, next) => {
    
    const schema = Joi.object({
        id: Joi.string().required(),
        expenseName: Joi.string().required(),
        expenseCategory: Joi.string().required(),
        expenseAmount: Joi.number().positive().required(),
        expenseDate: Joi.date().required(),
        expenseDescription: Joi.string().allow('').optional(),
    }).unknown(true);

    const { error } = schema.validate(req.body, { abortEarly: true });
     
    if(error)  {
        const rawMessage = error.details[0].message.replace(/"/g, '');
        const message = rawMessage.charAt(0).toUpperCase() + rawMessage.slice(1);
        
        return res.status(400).json({ 
            success: false,
            message
        });
    }

    next();
}

const addIncomeValidation = (req, res, next) => {

    const schema = Joi.object({
        id: Joi.string().required(),
        incomeSource: Joi.string().trim().min(1).required(),
        incomeAmount: Joi.number().positive().required(),
        incomeDate: Joi.date().required(),
    }).unknown(true);

    const { error } = schema.validate(req.body, { abortEarly: true });

    if (error) {
        const rawMessage = error.details[0].message.replace(/"/g, '');
        const message = rawMessage.charAt(0).toUpperCase() + rawMessage.slice(1);

        return res.status(400).json({
            success: false,
            message
        });
    }

    next();
};

const editIncomeValidation = (req, res, next) => {

    const schema = Joi.object({
        incomeId: Joi.string().required(),
        newAmount: Joi.number().positive().required(),
    }).unknown(true);

    const { error, value } = schema.validate(req.body, { abortEarly: true });

    if (error) {
        const rawMessage = error.details[0].message.replace(/"/g, '');
        const message = rawMessage.charAt(0).toUpperCase() + rawMessage.slice(1);

        return res.status(400).json({
            success: false,
            message
        });
    }

    // Convert amounts before the paise hook runs.
    req.body.newAmount = value.newAmount;
    next();
};


const requestDeletionValidation = (req, res, next) => {
    const schema = Joi.object({
        password: Joi.string().min(1).required(),
    }).unknown(true);

    const { error } = schema.validate(req.body, { abortEarly: true });

    if (error) {
        const rawMessage = error.details[0].message.replace(/"/g, '');
        const message = rawMessage.charAt(0).toUpperCase() + rawMessage.slice(1);

        return res.status(400).json({
            success: false,
            message
        });
    }

    next();
};


const expenseSearchValidation = (req, res, next) => {
    const schema = Joi.object({
        startDate: Joi.date().required(),
        endDate: Joi.date().required(),
        nameContains: Joi.string().trim().min(1).max(200).optional(),
        category: Joi.string().trim().min(1).max(100).optional(),
        minAmount: Joi.number().min(0).optional(),
        maxAmount: Joi.number().min(0).optional(),
        isRecurring: Joi.boolean().optional(),
    })
        .unknown(true)
        .custom((value, helpers) => {
            if (value.endDate < value.startDate) {
                return helpers.error('dateRange.order');
            }
            const spanDays = (value.endDate.getTime() - value.startDate.getTime()) / (24 * 60 * 60 * 1000);
            if (spanDays > MAX_PERIOD_SPAN_DAYS) {
                return helpers.error('dateRange.span');
            }
            if (value.minAmount !== undefined && value.maxAmount !== undefined && value.maxAmount < value.minAmount) {
                return helpers.error('amountRange.order');
            }
            return value;
        })
        .messages({
            'dateRange.order': 'endDate must not be before startDate',
            'dateRange.span': `startDate and endDate must not span more than ${MAX_PERIOD_SPAN_DAYS} days`,
            'amountRange.order': 'maxAmount must not be less than minAmount',
        });

    // Capture calendar dates before Joi turns them into timestamps.
    const { dateFrom, dateTo } = parseDateRange(req.query.startDate, req.query.endDate);
    const { error, value } = schema.validate(
        { ...req.query, startDate: dateFrom, endDate: dateTo },
        { abortEarly: true, convert: true }
    );

    if (error) {
        const rawMessage = error.details[0].message.replace(/"/g, '');
        const message = rawMessage.charAt(0).toUpperCase() + rawMessage.slice(1);

        return res.status(400).json({
            success: false,
            message
        });
    }

    req.query = { ...req.query, ...value };
    next();
};

module.exports = {
    signupValidation,
    loginValidation,
    emailOnlyValidation,
    verifyOtpValidation,
    resetPasswordValidation,
    expenseValidation,
    addIncomeValidation,
    editIncomeValidation,
    requestDeletionValidation,
    expenseSearchValidation
};
