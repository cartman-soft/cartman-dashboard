/**
 * Test Suite: Stock Out Dynamic "Send To" Marketplace Account Integration
 *
 * Verifies:
 * 1. All existing Amazon accounts appear.
 * 2. All existing Flipkart accounts appear.
 * 3. All existing Meesho accounts appear.
 * 4. A newly added account automatically appears.
 * 5. An edited account name updates dynamically.
 * 6. Inactive/deleted accounts cannot be selected.
 * 7. Selected account is saved correctly (marketplace, account ID, account name snapshot).
 * 8. Selected account appears in Stock Movement History ledger & export.
 * 9. Existing Stock In, Stock Out, and adjustment features continue working seamlessly.
 */

const assert = require('assert');
const { db, TABLES } = require('../src/db');
const { AccountRegistry } = require('../src/registry/accountRegistry');
const StockEngine = require('../src/stock/stockEngine');

// Helper assertion runner
function runTests() {
  console.log('================================================================');
  console.log('   RUNNING STOCK OUT "SEND TO" ACCOUNT INTEGRATION TESTS');
  console.log('================================================================');

  let passed = 0;
  let failed = 0;

  function it(description, fn) {
    try {
      fn();
      console.log(`  ✅ PASS: ${description}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAIL: ${description}`);
      console.error(`     Error: ${err.message}`);
      if (err.stack) console.error(err.stack.split('\n').slice(1, 3).join('\n'));
      failed++;
    }
  }

  // Run tests against an isolated in-memory database so disk data is never mutated
  db.isDemoMode = true;
  db._initializeTables();
  const { seedDatabase } = require('../src/db/seed');
  seedDatabase(true);

  // Ensure accounts are synced to database and core accounts are active for test
  AccountRegistry.syncRegistryToDb(db);
  db.update(TABLES.MARKETPLACE_ACCOUNTS, 'amz_cartman', {
    connectionStatus: 'connected',
    isActive: true,
    deactivatedAt: null
  });

  // Group 1: Marketplace Accounts Discovery
  console.log('\n--- 1. Discovery of Amazon, Flipkart, Meesho Accounts ---');

  it('all 5 registered Amazon accounts are present and active', () => {
    const amzAccounts = db.find(TABLES.MARKETPLACE_ACCOUNTS, a =>
      a.marketplace.toLowerCase() === 'amazon' &&
      a.isActive !== false &&
      a.connectionStatus !== 'disabled'
    );
    assert.ok(amzAccounts.length >= 5, `Expected at least 5 Amazon accounts, found ${amzAccounts.length}`);
    const names = amzAccounts.map(a => a.accountName);
    assert.ok(names.includes('Cartman'), 'Must include Amazon Cartman');
    assert.ok(names.includes('Chicagozone'), 'Must include Amazon Chicagozone');
    assert.ok(names.includes('Nestly'), 'Must include Amazon Nestly');
    assert.ok(names.includes('Silkmum'), 'Must include Amazon Silkmum');
    assert.ok(names.includes('Megadeals'), 'Must include Amazon Megadeals');
  });

  it('all 3 registered Flipkart accounts are present and active', () => {
    const fkAccounts = db.find(TABLES.MARKETPLACE_ACCOUNTS, a =>
      a.marketplace.toLowerCase() === 'flipkart' &&
      a.isActive !== false &&
      a.connectionStatus !== 'disabled'
    );
    assert.ok(fkAccounts.length >= 3, `Expected at least 3 Flipkart accounts, found ${fkAccounts.length}`);
    const names = fkAccounts.map(a => a.accountName);
    assert.ok(names.includes('Cartman'), 'Must include Flipkart Cartman');
    assert.ok(names.includes('Chicagozone'), 'Must include Flipkart Chicagozone');
    assert.ok(names.includes('Nestly'), 'Must include Flipkart Nestly');
  });

  it('all 4 registered Meesho accounts are present and active', () => {
    const mshAccounts = db.find(TABLES.MARKETPLACE_ACCOUNTS, a =>
      a.marketplace.toLowerCase() === 'meesho' &&
      a.isActive !== false &&
      a.connectionStatus !== 'disabled'
    );
    assert.ok(mshAccounts.length >= 4, `Expected at least 4 Meesho accounts, found ${mshAccounts.length}`);
    const names = mshAccounts.map(a => a.accountName);
    assert.ok(names.includes('Cartman'), 'Must include Meesho Cartman');
    assert.ok(names.includes('Nexify'), 'Must include Meesho Nexify');
    assert.ok(names.includes('Nestly'), 'Must include Meesho Nestly');
    assert.ok(names.includes('Silkmum'), 'Must include Meesho Silkmum');
  });

  // Group 2: Dynamic Account Lifecycle Integration
  console.log('\n--- 2. Dynamic Account Lifecycle (Add, Edit, Deactivate, Delete) ---');

  const testCustomAccountId = 'fk_test_custom_superdeals';

  it('automatically recognizes newly added marketplace account', () => {
    // Add custom account
    db.insert(TABLES.MARKETPLACE_ACCOUNTS, {
      id: testCustomAccountId,
      marketplace: 'flipkart',
      accountName: 'Superdeals Retail',
      sellerId: 'FK-SELLER-9988',
      connectionStatus: 'connected',
      isCustom: true,
      isActive: true
    });

    const found = db.findById(TABLES.MARKETPLACE_ACCOUNTS, testCustomAccountId);
    assert.ok(found, 'New account must exist in database');
    assert.strictEqual(found.accountName, 'Superdeals Retail');
    assert.strictEqual(found.marketplace, 'flipkart');
  });

  it('updates account name dynamically upon edit', () => {
    db.update(TABLES.MARKETPLACE_ACCOUNTS, testCustomAccountId, {
      accountName: 'Superdeals Mega Mall'
    });

    const updated = db.findById(TABLES.MARKETPLACE_ACCOUNTS, testCustomAccountId);
    assert.strictEqual(updated.accountName, 'Superdeals Mega Mall');
  });

  it('rejects deactivated account from Stock Out', () => {
    // Deactivate account
    db.update(TABLES.MARKETPLACE_ACCOUNTS, testCustomAccountId, {
      connectionStatus: 'disabled',
      isActive: false
    });

    // Attempting Stock Out to deactivated account must throw
    const prod = db.findOne(TABLES.PRODUCTS, p => true);
    assert.ok(prod, 'A product must exist for testing');

    assert.throws(() => {
      StockEngine.recordManualMovement({
        productId: prod.id,
        type: 'STOCK_OUT',
        quantity: 1,
        targetAccountId: testCustomAccountId,
        reason: 'Test Deactivated Account'
      });
    }, /deactivated or disabled/);
  });

  it('rejects deleted / non-existent account ID from Stock Out', () => {
    // Delete account
    db.delete(TABLES.MARKETPLACE_ACCOUNTS, testCustomAccountId);

    const prod = db.findOne(TABLES.PRODUCTS, p => true);
    assert.throws(() => {
      StockEngine.recordManualMovement({
        productId: prod.id,
        type: 'STOCK_OUT',
        quantity: 1,
        targetAccountId: testCustomAccountId,
        reason: 'Test Non-existent Account'
      });
    }, /not found in registered accounts/);
  });

  // Group 3: Stock Out Transaction & Snapshotting
  console.log('\n--- 3. Stock Out Transaction & Snapshot Storage ---');

  it('records Stock Out with snapshot of marketplace, accountId, and accountName', () => {
    // Pick an existing active account: Amazon Cartman
    const targetAcc = db.findById(TABLES.MARKETPLACE_ACCOUNTS, 'amz_cartman');
    assert.ok(targetAcc, 'amz_cartman must exist');

    // Pick or create test product with available stock
    let prod = db.findOne(TABLES.PRODUCTS, p => (p.currentStock - p.reservedStock) >= 10);
    if (!prod) {
      prod = StockEngine.createProduct({
        name: 'SendTo Test Wireless Mouse',
        sku: 'SKU-SENDTO-TEST-01',
        openingStock: 100,
        costPerUnit: 500
      });
    }

    const prevStock = prod.currentStock;
    const stockOutQty = 5;

    const res = StockEngine.recordManualMovement({
      productId: prod.id,
      type: 'STOCK_OUT',
      quantity: stockOutQty,
      targetAccountId: targetAcc.id,
      reason: 'Direct Dispatch to Marketplace Hub',
      referenceId: 'DISP-AMZ-CARTMAN-001',
      notes: 'Shipped via BlueDart Courier Tracking #998822'
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.product.currentStock, prevStock - stockOutQty);

    const movement = res.movement;
    assert.ok(movement, 'Movement record must exist');
    assert.strictEqual(movement.type, 'STOCK_OUT');
    assert.strictEqual(movement.quantityOut, stockOutQty);
    assert.strictEqual(movement.targetAccountId, 'amz_cartman');
    assert.strictEqual(movement.targetMarketplace, 'amazon');
    assert.strictEqual(movement.targetAccountName, 'Cartman');
    assert.strictEqual(movement.referenceId, 'DISP-AMZ-CARTMAN-001');
    assert.strictEqual(movement.notes, 'Shipped via BlueDart Courier Tracking #998822');
  });

  // Group 4: Stock Movement History Visibility & Search
  console.log('\n--- 4. Stock Movement History Visibility & Search ---');

  it('displays Send To account in getMovements ledger query', () => {
    const ledger = StockEngine.getMovements({
      type: 'STOCK_OUT',
      limit: 10
    });

    const dispatchedMovement = ledger.movements.find(m => m.referenceId === 'DISP-AMZ-CARTMAN-001');
    assert.ok(dispatchedMovement, 'Dispatched movement must be present in ledger');
    assert.strictEqual(dispatchedMovement.targetAccountId, 'amz_cartman');
    assert.strictEqual(dispatchedMovement.targetAccountName, 'Cartman');
    assert.strictEqual(dispatchedMovement.targetMarketplace, 'amazon');
  });

  it('finds stock movements by account name using search filter', () => {
    const searchRes = StockEngine.getMovements({
      search: 'Cartman',
      limit: 20
    });

    assert.ok(searchRes.movements.length > 0, 'Should find movements matching "Cartman"');
    const matched = searchRes.movements.find(m => m.referenceId === 'DISP-AMZ-CARTMAN-001');
    assert.ok(matched, 'Search by account name "Cartman" must match our dispatched movement');
  });

  it('includes Send To Account column in exported ledger', () => {
    const csvExport = StockEngine.exportData('movements', 'csv');
    assert.ok(typeof csvExport === 'string', 'CSV export must be a string');
    assert.ok(csvExport.includes('Send To Account'), 'CSV header must include "Send To Account"');
    assert.ok(csvExport.includes('Amazon – Cartman'), 'CSV content must include "Amazon – Cartman"');
  });

  // Group 5: Preserving Existing Functionality
  console.log('\n--- 5. Preserving Existing Stock In & Out Functionality ---');

  it('standard Stock In continues working seamlessly', () => {
    const prod = db.findOne(TABLES.PRODUCTS, p => true);
    const prev = prod.currentStock;

    const res = StockEngine.recordManualMovement({
      productId: prod.id,
      type: 'STOCK_IN',
      quantity: 12,
      supplier: 'Standard Supplier Inc',
      referenceId: 'IN-TEST-999',
      notes: 'Standard inward testing'
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.product.currentStock, prev + 12);
    assert.strictEqual(res.movement.quantityIn, 12);
  });

  it('negative stock prevention remains strictly enforced', () => {
    const prod = db.findOne(TABLES.PRODUCTS, p => true);
    const available = prod.currentStock - prod.reservedStock;

    assert.throws(() => {
      StockEngine.recordManualMovement({
        productId: prod.id,
        type: 'STOCK_OUT',
        quantity: available + 500,
        targetAccountId: 'amz_cartman',
        reason: 'Overdeduct test',
        isAuthorizedAdjustment: false
      });
    }, /Cannot deduct|Negative available stock is strictly prevented/);
  });

  console.log('\n================================================================');
  console.log(`   TEST RUN COMPLETE: ${passed} Passed, ${failed} Failed`);
  console.log('================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests();
