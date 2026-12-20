const mongoose = require('mongoose');
const { logEvent } = require('../utils/logger');

// Connect to MongoDB, rethrowing so server.js can fail fast on startup.
const connectDB = async ({ checkMoneyStorage = false } = {}) => {
  try {
    await mongoose.connect(process.env.MONGO_CONN);
    if (checkMoneyStorage) {
      const { minorOnlyEnabled, removalRecorded } = require('../utils/moneyStorage');
      const recorded = await removalRecorded(mongoose.connection.db);
      if (recorded !== minorOnlyEnabled()) {
        throw new Error('Money storage configuration disagrees with the migration ledger.');
      }
      if (recorded) {
        const { verifyRemoval } = require('../scripts/verifyMoneyMinorFields');
        await verifyRemoval(mongoose.connection.db);
      }
    }
    logEvent({ level: 'info', scope: 'mongo', event: 'db_connected' });
  } catch (err) {
    // Redaction-safe error metadata: a Mongo connection error message can echo the host and user from MONGO_CONN, so message is excluded.
    logEvent({
      level: 'error',
      scope: 'mongo',
      event: 'db_connection_failed',
      errorName: err && err.name,
      errorCode: err && err.code,
      errorSyscall: err && err.syscall,
    });
    throw err;
  }
};

module.exports = connectDB;