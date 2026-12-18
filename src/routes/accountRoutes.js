const express = require('express');
const router = express.Router();
const { requireAuth, requireRole, logAudit } = require('../auth/middleware');
const { db, TABLES } = require('../db');
const { AccountRegistry } = require('../registry/accountRegistry');
const MarketplaceAdapters = require('../integrations/marketplaceAdapters');
const { syncScheduler } = require('../integrations/syncScheduler');

// Helper: calculate dependent records count for an account
function getAccountDependencies(account) {
  if (!account) return { orders: 0, settlements: 0, uploads: 0, stockMovements: 0, total: 0 };

  const id = account.id;
  const sellerId = account.sellerId || null;

  // 1. Check Orders
  const orders = db.count(TABLES.ORDERS, o =>
    o.accountId === id || (sellerId && o.accountId === sellerId)
  );

  // 2. Check Settlements
  const settlements = db.count(TABLES.SETTLEMENTS, s =>
    s.accountId === id || (sellerId && s.accountId === sellerId)
  );

  // 3. Check Uploaded Reports
  let uploads = 0;
  const setting = db.findOne(TABLES.SETTINGS, s => s.key === 'imported_sales_reports');
  if (setting && setting.value) {
    try {
      const list = JSON.parse(setting.value);
      uploads = list.filter(e => e.accountId === id || (sellerId && e.accountId === sellerId)).length;
    } catch (e) {}
  }

  // 4. Check Stock Movements (Stock Out / Stock Return allocations)
  const stockMovements = db.count(TABLES.STOCK_MOVEMENTS, m =>
    m.targetAccountId === id ||
    m.accountId === id ||
    (sellerId && (m.targetAccountId === sellerId || m.accountId === sellerId))
  );

  return {
    orders,
    settlements,
    uploads,
    stockMovements,
    total: orders + settlements + uploads + stockMovements
  };
}

// Get all marketplace accounts
router.get('/', requireAuth, (req, res) => {
  try {
    let accounts = db.find(TABLES.MARKETPLACE_ACCOUNTS);

    // Filter by inactive status if explicitly requested
    if (req.query.includeInactive === 'false') {
      accounts = accounts.filter(a => a.connectionStatus !== 'disabled' && a.isActive !== false);
    }

    // Hide secret credentials before sending to client
    const safeAccounts = accounts.map(a => {
      let credentialsObj = {};
      try {
        credentialsObj = JSON.parse(a.credentialsJson || '{}');
      } catch (e) {}

      // Mask sensitive fields
      const maskedCreds = {};
      for (const [k, v] of Object.entries(credentialsObj)) {
        if (k.toLowerCase().includes('secret') || k.toLowerCase().includes('token') || k.toLowerCase().includes('key')) {
          maskedCreds[k] = v ? '••••••••••••••••' : '';
        } else {
          maskedCreds[k] = v;
        }
      }

      return {
        ...a,
        isActive: a.connectionStatus !== 'disabled' && a.isActive !== false,
        connectionStatus: a.connectionStatus || (a.isActive === false ? 'disabled' : 'connected'),
        deactivatedAt: a.deactivatedAt || null,
        credentials: maskedCreds,
        credentialsJson: undefined // remove raw JSON
      };
    });

    res.json({ success: true, count: safeAccounts.length, data: safeAccounts });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Create new marketplace account (Admin / Accounts)
router.post('/', requireAuth, requireRole(['Admin', 'Accounts']), async (req, res) => {
  try {
    const { marketplace, accountName, sellerId } = req.body || {};

    if (!marketplace || typeof marketplace !== 'string' || !marketplace.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Marketplace is required (Amazon, Flipkart, Meesho, or Blinkit).'
      });
    }

    if (!accountName || typeof accountName !== 'string' || !accountName.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Account Name is required.'
      });
    }

    if (!sellerId || typeof sellerId !== 'string' || !sellerId.trim()) {
      return res.status(400).json({
        success: false,
        error: 'Seller ID is required.'
      });
    }

    const mkt = marketplace.trim().toLowerCase();
    const validMarketplaces = ['amazon', 'flipkart', 'meesho', 'blinkit'];
    if (!validMarketplaces.includes(mkt)) {
      return res.status(400).json({
        success: false,
        error: `Unsupported marketplace '${marketplace}'. Supported: Amazon, Flipkart, Meesho, Blinkit.`
      });
    }

    const cleanAccountName = accountName.trim();
    const cleanSellerId = sellerId.trim();

    // Prevent duplicate accounts:
    // 1. Same account name for the same marketplace (case-insensitive)
    const existingName = db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a =>
      (a.marketplace || '').toLowerCase() === mkt &&
      (a.accountName || '').toLowerCase() === cleanAccountName.toLowerCase()
    );
    if (existingName) {
      return res.status(400).json({
        success: false,
        error: `An account named "${cleanAccountName}" already exists for ${mkt.charAt(0).toUpperCase() + mkt.slice(1)}.`
      });
    }

    // 2. Same seller ID for the same marketplace (case-insensitive)
    const existingSeller = db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a =>
      (a.marketplace || '').toLowerCase() === mkt &&
      (a.sellerId || '').toLowerCase() === cleanSellerId.toLowerCase()
    );
    if (existingSeller) {
      return res.status(400).json({
        success: false,
        error: `An account with Seller ID "${cleanSellerId}" already exists for ${mkt.charAt(0).toUpperCase() + mkt.slice(1)} (${existingSeller.accountName}).`
      });
    }

    // Generate readable unique account ID (e.g. amz_cartman_direct_2)
    const slug = cleanAccountName.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
    let accountId = `${mkt}_${slug}`;
    if (!slug || db.findById(TABLES.MARKETPLACE_ACCOUNTS, accountId)) {
      accountId = `${mkt}_${slug || 'acc'}_${Date.now().toString(36)}`;
    }

    const newAccount = db.insert(TABLES.MARKETPLACE_ACCOUNTS, {
      id: accountId,
      marketplace: mkt,
      accountName: cleanAccountName,
      sellerId: cleanSellerId,
      connectionStatus: 'connected',
      lastError: null,
      credentialsJson: '{}',
      lastSyncAt: null,
      isVerified: true,
      isCustom: true,
      isDemo: false
    });

    AccountRegistry.unmarkRemoved(db, mkt, cleanAccountName);

    logAudit(req.user.id, 'ACCOUNT_CREATED', 'MARKETPLACE_ACCOUNT', newAccount.id, {
      marketplace: mkt,
      accountName: cleanAccountName,
      sellerId: cleanSellerId
    });

    res.json({
      success: true,
      message: `Account '${cleanAccountName}' added successfully for ${mkt.charAt(0).toUpperCase() + mkt.slice(1)}.`,
      data: newAccount
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Inspect account dependencies before removal or deactivation
router.get('/:id/dependencies', requireAuth, (req, res) => {
  try {
    const { id } = req.params;
    const account = db.findById(TABLES.MARKETPLACE_ACCOUNTS, id) ||
                    db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.sellerId === id);

    if (!account) {
      return res.status(404).json({ success: false, error: 'Account not found.' });
    }

    const deps = getAccountDependencies(account);

    res.json({
      success: true,
      account: {
        id: account.id,
        accountName: account.accountName,
        marketplace: account.marketplace,
        sellerId: account.sellerId,
        isActive: account.connectionStatus !== 'disabled' && account.isActive !== false,
        connectionStatus: account.connectionStatus
      },
      hasHistory: deps.total > 0,
      dependencies: deps
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// Update / Edit marketplace account (Admin / Accounts)
router.put('/:id', requireAuth, requireRole(['Admin', 'Accounts']), async (req, res) => {
  try {
    const { id } = req.params;
    const account = db.findById(TABLES.MARKETPLACE_ACCOUNTS, id);
    if (!account) {
      return res.status(404).json({ success: false, error: 'Account not found.' });
    }

    const { accountName, sellerId, connectionStatus, isActive } = req.body;
    const updates = {};
    const mkt = (account.marketplace || '').toLowerCase();

    if (accountName !== undefined) {
      const cleanName = (accountName || '').trim();
      if (!cleanName) {
        return res.status(400).json({ success: false, error: 'Account Name cannot be empty.' });
      }
      // Check for duplicate accountName in the same marketplace (excluding this account)
      const duplicateName = db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a =>
        a.id !== account.id &&
        (a.marketplace || '').toLowerCase() === mkt &&
        (a.accountName || '').toLowerCase() === cleanName.toLowerCase()
      );
      if (duplicateName) {
        return res.status(400).json({
          success: false,
          error: `An account named "${cleanName}" already exists for ${account.marketplace}.`
        });
      }
      updates.accountName = cleanName;
    }

    if (sellerId !== undefined) {
      const cleanSeller = (sellerId || '').trim();
      if (!cleanSeller) {
        return res.status(400).json({ success: false, error: 'Seller ID cannot be empty.' });
      }
      // Check for duplicate sellerId in the same marketplace (excluding this account)
      const duplicateSeller = db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a =>
        a.id !== account.id &&
        (a.marketplace || '').toLowerCase() === mkt &&
        (a.sellerId || '').toLowerCase() === cleanSeller.toLowerCase()
      );
      if (duplicateSeller) {
        return res.status(400).json({
          success: false,
          error: `An account with Seller ID "${cleanSeller}" already exists for ${account.marketplace}.`
        });
      }
      updates.sellerId = cleanSeller;
    }

    if (connectionStatus !== undefined) {
      updates.connectionStatus = connectionStatus;
    }
    if (isActive !== undefined) {
      updates.isActive = Boolean(isActive);
      if (!updates.isActive && !updates.connectionStatus) {
        updates.connectionStatus = 'disabled';
        updates.deactivatedAt = new Date().toISOString();
      } else if (updates.isActive && !updates.connectionStatus) {
        updates.connectionStatus = 'connected';
        updates.deactivatedAt = null;
      }
    }

    const updated = db.update(TABLES.MARKETPLACE_ACCOUNTS, account.id, updates);

    logAudit(req.user.id, 'ACCOUNT_UPDATED', 'MARKETPLACE_ACCOUNT', account.id, updates);

    res.json({
      success: true,
      message: `Account '${updated.accountName}' updated successfully.`,
      data: updated
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Deactivate marketplace account (Admin / Accounts)
router.post('/:id/deactivate', requireAuth, requireRole(['Admin', 'Accounts']), async (req, res) => {
  try {
    const { id } = req.params;
    const account = db.findById(TABLES.MARKETPLACE_ACCOUNTS, id);
    if (!account) {
      return res.status(404).json({ success: false, error: 'Account not found.' });
    }

    const updated = db.update(TABLES.MARKETPLACE_ACCOUNTS, account.id, {
      connectionStatus: 'disabled',
      isActive: false,
      deactivatedAt: new Date().toISOString()
    });

    logAudit(req.user.id, 'ACCOUNT_DEACTIVATED', 'MARKETPLACE_ACCOUNT', account.id, {
      accountName: account.accountName,
      marketplace: account.marketplace
    });

    res.json({
      success: true,
      message: `Account '${account.accountName}' has been deactivated. Historical records remain fully preserved.`,
      data: updated
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Reactivate marketplace account (Admin / Accounts)
router.post('/:id/activate', requireAuth, requireRole(['Admin', 'Accounts']), async (req, res) => {
  try {
    const { id } = req.params;
    const account = db.findById(TABLES.MARKETPLACE_ACCOUNTS, id);
    if (!account) {
      return res.status(404).json({ success: false, error: 'Account not found.' });
    }

    const updated = db.update(TABLES.MARKETPLACE_ACCOUNTS, account.id, {
      connectionStatus: 'connected',
      isActive: true,
      deactivatedAt: null
    });

    logAudit(req.user.id, 'ACCOUNT_ACTIVATED', 'MARKETPLACE_ACCOUNT', account.id, {
      accountName: account.accountName,
      marketplace: account.marketplace
    });

    res.json({
      success: true,
      message: `Account '${account.accountName}' has been reactivated.`,
      data: updated
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Safe Remove marketplace account (Admin / Accounts)
router.delete('/:id', requireAuth, requireRole(['Admin', 'Accounts']), async (req, res) => {
  try {
    const { id } = req.params;
    const account = db.findById(TABLES.MARKETPLACE_ACCOUNTS, id) ||
                    db.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.sellerId === id);
    if (!account) {
      return res.status(404).json({ success: false, error: 'Account not found.' });
    }

    const deps = getAccountDependencies(account);

    if (deps.total > 0) {
      return res.status(400).json({
        success: false,
        error: `Cannot permanently delete account '${account.accountName}' because it has historical records (${deps.orders} orders, ${deps.settlements} settlements, ${deps.uploads} report uploads, ${deps.stockMovements} stock movements). Please deactivate the account instead to preserve financial and stock history.`,
        hasHistoricalData: true,
        canDeactivate: true,
        dependencies: deps
      });
    }

    // Safe to delete because no dependent records exist
    db.delete(TABLES.MARKETPLACE_ACCOUNTS, account.id);
    AccountRegistry.markRemoved(db, account.id);

    logAudit(req.user.id, 'ACCOUNT_DELETED', 'MARKETPLACE_ACCOUNT', account.id, {
      accountName: account.accountName,
      marketplace: account.marketplace,
      sellerId: account.sellerId
    });

    res.json({
      success: true,
      message: `Account '${account.accountName}' has been permanently removed.`
    });
  } catch (err) {
    res.status(400).json({ success: false, error: err.message });
  }
});

// Trigger on-demand sync for an account (Admin, Accounts)
router.post('/:id/sync', requireAuth, requireRole(['Admin', 'Accounts']), async (req, res) => {
  try {
    const { id } = req.params;
    const result = await syncScheduler.syncAccount(id, 'manual');

    logAudit(req.user.id, 'ACCOUNT_SYNC_TRIGGERED', 'MARKETPLACE_ACCOUNT', id, result);

    res.json(result);
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

module.exports = router;
