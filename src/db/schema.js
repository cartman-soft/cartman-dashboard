/**
 * Cartman Database Schema Definitions
 * Provides relational integrity constraints, required fields, and index definitions.
 */

const TABLES = {
  USERS: 'users',
  MARKETPLACE_ACCOUNTS: 'marketplace_accounts',
  ORDERS: 'orders',
  SETTLEMENTS: 'settlements',
  BANK_STATEMENTS: 'bank_statements',
  BANK_TRANSACTIONS: 'bank_transactions',
  SYNC_LOGS: 'sync_logs',
  AUDIT_LOGS: 'audit_logs',
  SETTINGS: 'settings',
  PRODUCTS: 'products',
  STOCK_MOVEMENTS: 'stock_movements',
  STOCK_EXCEPTIONS: 'stock_exceptions'
};

const SCHEMAS = {
  [TABLES.USERS]: {
    required: ['email', 'passwordHash', 'role', 'fullName'],
    unique: ['email'],
    defaults: {
      role: 'Staff',
      status: 'active',
      otpEnabled: true,
      otpSecret: null,
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.MARKETPLACE_ACCOUNTS]: {
    required: ['marketplace', 'accountName'],
    unique: ['marketplace', 'accountName'],
    defaults: {
      sellerId: null,
      isVerified: false,
      connectionStatus: 'connected', // connected, disconnected, auth_error, rate_limited
      credentialsJson: '{}',
      lastSyncAt: null,
      lastError: null,
      isDemo: false,
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.ORDERS]: {
    required: ['marketplace', 'accountId', 'orderId', 'orderDate', 'status', 'grossAmount'],
    unique: ['marketplace', 'accountId', 'orderId'],
    defaults: {
      rawStatus: '',
      netAmount: 0,
      cancelledAmount: 0,
      refundedAmount: 0,
      taxAmount: 0,
      itemCount: 1,
      currency: 'INR',
      customerCity: '',
      isDemo: true,
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.SETTLEMENTS]: {
    required: ['marketplace', 'accountId', 'settlementId', 'settlementDate', 'netPayout'],
    unique: ['marketplace', 'settlementId'],
    defaults: {
      periodStart: null,
      periodEnd: null,
      grossSales: 0,
      commissionFee: 0,
      fixedFee: 0,
      shippingFee: 0,
      refunds: 0,
      taxes: 0,
      status: 'disbursed', // disbursed, pending, on_hold, failed
      bankRefId: '', // UTR / Reference ID from marketplace payout
      isDemo: true,
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.BANK_STATEMENTS]: {
    required: ['originalFilename', 'bankName'],
    unique: [],
    defaults: {
      statementPeriod: '',
      totalRecords: 0,
      totalCredits: 0,
      totalDebits: 0,
      status: 'processed',
      uploadedBy: 'system',
      fileChecksum: '',
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.BANK_TRANSACTIONS]: {
    required: ['statementId', 'transactionDate', 'creditAmount'],
    unique: [],
    defaults: {
      valueDate: null,
      description: '',
      referenceNo: '',
      utrNo: '',
      debitAmount: 0,
      creditAmount: 0,
      balance: 0,
      reconciliationStatus: 'unmatched', // matched, unmatched, partial, duplicate
      matchedSettlementId: null,
      matchType: null, // exact_utr, exact_amount_date, partial_amount, manual
      matchScore: 0,
      notes: '',
      isDemo: true,
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.SYNC_LOGS]: {
    required: ['marketplace', 'accountId', 'syncType', 'status'],
    unique: [],
    defaults: {
      recordsProcessed: 0,
      errorMessage: null,
      startedAt: () => new Date().toISOString(),
      completedAt: null
    }
  },

  [TABLES.AUDIT_LOGS]: {
    required: ['userId', 'action', 'entityType'],
    unique: [],
    defaults: {
      entityId: null,
      detailsJson: '{}',
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.SETTINGS]: {
    required: ['key', 'value'],
    unique: ['key'],
    defaults: {
      updatedAt: () => new Date().toISOString()
    }
  },

  [TABLES.PRODUCTS]: {
    required: ['name', 'sku'],
    unique: ['sku'],
    defaults: {
      asin: '',
      imageUrl: '',
      openingStock: 0,
      currentStock: 0,
      reservedStock: 0,
      damagedStock: 0,
      minStockLevel: 10,
      costPerUnit: 0,
      packagingCost: 0,
      otherCost: 0,
      category: 'Electronics',
      status: 'active',
      isDemo: false,
      createdAt: () => new Date().toISOString(),
      updatedAt: () => new Date().toISOString()
    }
  },

  [TABLES.STOCK_MOVEMENTS]: {
    required: ['productId', 'sku', 'type', 'quantity'],
    unique: ['movementKey'],
    defaults: {
      productName: '',
      quantityIn: 0,
      quantityOut: 0,
      previousStock: 0,
      newStock: 0,
      previousDamaged: 0,
      newDamaged: 0,
      source: 'manual', // 'manual' | 'Amazon Order' | 'Amazon Return' | 'Adjustment'
      referenceId: '',
      supplier: '',
      unitCost: 0,
      reason: '',
      notes: '',
      targetMarketplace: '',
      targetAccountId: '',
      targetAccountName: '',
      marketplace: '',
      accountId: '',
      accountName: '',
      movementKey: () => `SM_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      isAuthorizedAdjustment: false,
      createdAt: () => new Date().toISOString()
    }
  },

  [TABLES.STOCK_EXCEPTIONS]: {
    required: ['source', 'referenceId', 'rawSku'],
    unique: ['exceptionKey'],
    defaults: {
      source: 'amazon_order', // 'amazon_order' | 'amazon_return'
      rawAsin: '',
      rawTitle: '',
      quantity: 1,
      reason: 'unmatched_sku', // 'unmatched_sku' | 'unclear_disposition' | 'missing_sku'
      disposition: '',
      status: 'pending', // 'pending' | 'resolved' | 'ignored'
      resolvedProductId: null,
      notes: '',
      exceptionKey: () => `EX_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`,
      createdAt: () => new Date().toISOString(),
      resolvedAt: null
    }
  }
};

module.exports = {
  TABLES,
  SCHEMAS
};
