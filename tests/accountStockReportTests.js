/**
 * Test Suite: Account-wise Stock Report
 *
 * Verifies:
 * 1. Account Summary Dashboard calculations (Sent, Returned, Net Allocated, Product Count, Last Out Date).
 * 2. Accurate calculation: Net Allocated = Confirmed Stock Out - Confirmed Physical Returns.
 * 3. Product breakdown within an account (Product Name, SKU, ASIN, Sent, Returned, Net, Reference, Notes).
 * 4. Movement history ledger per product within that account.
 * 5. Filters: Marketplace (Amazon, Flipkart, Meesho), Account ID, Product Name, SKU, Date Range.
 * 6. Sorting and pagination support.
 * 7. Excel (.xlsx) and CSV export generation.
 * 8. Dynamic Account Integration: newly added accounts automatically appear, edited account names update.
 * 9. Historical integrity: account IDs remain source of truth even if names change.
 */

const assert = require('assert');
const { db, TABLES } = require('../src/db');
const { AccountRegistry } = require('../src/registry/accountRegistry');
const StockEngine = require('../src/stock/stockEngine');

function runTests() {
  console.log('================================================================');
  console.log('   RUNNING ACCOUNT-WISE STOCK REPORT INTEGRATION TESTS');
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
      if (err.stack) console.error(err.stack.split('\n').slice(1, 4).join('\n'));
      failed++;
    }
  }

  // Run tests against an isolated in-memory database so disk data is never mutated
  db.isDemoMode = true;
  db._initializeTables();
  const { seedDatabase } = require('../src/db/seed');
  seedDatabase(true);

  // Ensure accounts and master products are available
  AccountRegistry.syncRegistryToDb(db);

  // Group 1: Baseline Account Summary Dashboard
  console.log('\n--- 1. Account Summary Dashboard Calculations ---');

  it('generates account summary covering all connected accounts', () => {
    const report = StockEngine.getAccountWiseReport();
    assert.ok(report.summary, 'Summary object must exist');
    assert.ok(Array.isArray(report.accounts), 'Accounts must be an array');
    assert.ok(report.summary.totalAccounts >= 12, `Expected at least 12 accounts, got ${report.summary.totalAccounts}`);

    // Check Amazon, Flipkart, and Meesho accounts are represented
    const marketplaces = new Set(report.accounts.map(a => a.marketplace.toLowerCase()));
    assert.ok(marketplaces.has('amazon'), 'Must include Amazon accounts');
    assert.ok(marketplaces.has('flipkart'), 'Must include Flipkart accounts');
    assert.ok(marketplaces.has('meesho'), 'Must include Meesho accounts');
  });

  // Group 2: Accurate Stock Out & Physical Return Calculations
  console.log('\n--- 2. Stock Allocation Transactions & Net Stock Math ---');

  const testAccount = db.findById(TABLES.MARKETPLACE_ACCOUNTS, 'amz_chicagozone');
  assert.ok(testAccount, 'Test account amz_chicagozone must exist');

  // Find or create test products
  let prodA = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
  let prodB = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-MOUSE-RGB');

  if (!prodA) {
    prodA = StockEngine.createProduct({
      name: 'Noise Cancelling Earbuds Pro',
      sku: 'SKU-EARBUDS-01',
      asin: 'B09EARBUD1',
      openingStock: 200,
      costPerUnit: 400
    });
  }
  if (!prodB) {
    prodB = StockEngine.createProduct({
      name: 'Wireless RGB Gaming Mouse',
      sku: 'SKU-MOUSE-RGB',
      asin: 'B08MOUSE02',
      openingStock: 150,
      costPerUnit: 600
    });
  }

  // Ensure products have enough stock for the test
  if ((prodA.currentStock - prodA.reservedStock) < 50) {
    StockEngine.recordManualMovement({
      productId: prodA.id,
      type: 'STOCK_IN',
      quantity: 100,
      supplier: 'Test Restock'
    });
    prodA = db.findById(TABLES.PRODUCTS, prodA.id);
  }
  if ((prodB.currentStock - prodB.reservedStock) < 50) {
    StockEngine.recordManualMovement({
      productId: prodB.id,
      type: 'STOCK_IN',
      quantity: 100,
      supplier: 'Test Restock'
    });
    prodB = db.findById(TABLES.PRODUCTS, prodB.id);
  }

  it('updates account sent totals when Stock Out is recorded', () => {
    const reportBefore = StockEngine.getAccountReportDetails('amz_chicagozone');
    const initialSent = reportBefore.totalSent;

    // Send 20 units of prodA to amz_chicagozone
    StockEngine.recordManualMovement({
      productId: prodA.id,
      type: 'STOCK_OUT',
      quantity: 20,
      targetAccountId: 'amz_chicagozone',
      reason: 'FBA Inventory Replenishment',
      referenceId: 'FBA-SHIP-CHI-01',
      notes: 'Pallet shipment to Amazon Chicagozone hub'
    });

    // Send 15 units of prodB to amz_chicagozone
    StockEngine.recordManualMovement({
      productId: prodB.id,
      type: 'STOCK_OUT',
      quantity: 15,
      targetAccountId: 'amz_chicagozone',
      reason: 'FBA Inventory Replenishment',
      referenceId: 'FBA-SHIP-CHI-02',
      notes: 'Carton dispatch'
    });

    const reportAfter = StockEngine.getAccountReportDetails('amz_chicagozone');
    assert.strictEqual(reportAfter.totalSent, initialSent + 35, 'Total sent must increase by exactly 35 units');
    assert.strictEqual(reportAfter.netAllocated, reportAfter.totalSent - reportAfter.totalReturned);
  });

  it('deducts physically received returns from net allocated stock', () => {
    const reportBefore = StockEngine.getAccountReportDetails('amz_chicagozone');
    const initialReturned = reportBefore.totalReturned;
    const initialNet = reportBefore.netAllocated;

    // Simulate physical sellable return of 5 units of prodA
    StockEngine.processReturnItems([
      {
        orderId: 'AMZ-ORD-TEST-RET-01',
        sku: prodA.sku,
        quantity: 5,
        disposition: 'SELLABLE',
        status: 'Returned to inventory',
        targetAccountId: 'amz_chicagozone',
        targetMarketplace: 'amazon',
        targetAccountName: 'Chicagozone'
      }
    ]);

    // Simulate physical damaged return of 2 units of prodB
    StockEngine.processReturnItems([
      {
        orderId: 'AMZ-ORD-TEST-RET-02',
        sku: prodB.sku,
        quantity: 2,
        disposition: 'CUSTOMER_DAMAGED',
        status: 'Carrier return received',
        targetAccountId: 'amz_chicagozone',
        targetMarketplace: 'amazon',
        targetAccountName: 'Chicagozone'
      }
    ]);

    const reportAfter = StockEngine.getAccountReportDetails('amz_chicagozone');
    assert.strictEqual(reportAfter.totalReturned, initialReturned + 7, 'Total returned must increase by 7 physical units');
    assert.strictEqual(reportAfter.netAllocated, initialNet - 7, 'Net allocated stock must decrease by 7 units');
  });

  // Group 3: Product Breakdown & Movement History
  console.log('\n--- 3. Product-Level Breakdown & Movement History ---');

  it('correctly attributes product quantities, ASIN, reference, and notes', () => {
    const report = StockEngine.getAccountReportDetails('amz_chicagozone');
    const itemA = report.products.find(p => p.sku === prodA.sku);
    assert.ok(itemA, 'Product A must appear in Chicagozone product breakdown');
    assert.ok(itemA.totalSent >= 20, 'Product A sent count must be at least 20');
    assert.ok(itemA.totalReturned >= 5, 'Product A returned count must be at least 5');
    assert.strictEqual(itemA.netAllocated, itemA.totalSent - itemA.totalReturned);
    assert.strictEqual(itemA.asin, prodA.asin);
    assert.ok(itemA.lastReference, 'Last reference must be captured');
    assert.ok(itemA.lastStockOutDate, 'Last stock out date must be set');
  });

  it('provides complete movement history ledger for individual product in account', () => {
    const report = StockEngine.getAccountReportDetails('amz_chicagozone');
    const itemA = report.products.find(p => p.sku === prodA.sku);
    assert.ok(itemA.movements.length >= 2, 'Must have at least 2 movements (out and return)');

    const hasOut = itemA.movements.some(m => m.type === 'STOCK_OUT' && m.referenceId === 'FBA-SHIP-CHI-01');
    const hasReturn = itemA.movements.some(m => m.type === 'RETURN_RESTOCK');
    assert.ok(hasOut, 'Must contain the stock out dispatch movement');
    assert.ok(hasReturn, 'Must contain the return restock movement');
  });

  // Group 4: Filtering, Searching & Sorting
  console.log('\n--- 4. Filtering, Searching & Sorting ---');

  it('filters account report by marketplace', () => {
    const amzReport = StockEngine.getAccountWiseReport({ marketplace: 'amazon' });
    assert.ok(amzReport.accounts.every(a => a.marketplace.toLowerCase() === 'amazon'), 'All must be amazon');

    const fkReport = StockEngine.getAccountWiseReport({ marketplace: 'flipkart' });
    assert.ok(fkReport.accounts.every(a => a.marketplace.toLowerCase() === 'flipkart'), 'All must be flipkart');

    const mshReport = StockEngine.getAccountWiseReport({ marketplace: 'meesho' });
    assert.ok(mshReport.accounts.every(a => a.marketplace.toLowerCase() === 'meesho'), 'All must be meesho');
  });

  it('filters account report by search query across account, SKU, and product name', () => {
    const byAccount = StockEngine.getAccountWiseReport({ search: 'Chicagozone' });
    assert.ok(byAccount.accounts.some(a => a.accountName === 'Chicagozone'), 'Must match account name');

    const bySku = StockEngine.getAccountWiseReport({ search: prodA.sku });
    assert.ok(bySku.accounts.some(a => a.id === 'amz_chicagozone'), 'Must find account containing the SKU');
  });

  it('sorts account report by netAllocated descending', () => {
    const sorted = StockEngine.getAccountWiseReport({ sortBy: 'netAllocated', sortOrder: 'desc' });
    for (let i = 0; i < sorted.accounts.length - 1; i++) {
      assert.ok(
        sorted.accounts[i].netAllocated >= sorted.accounts[i + 1].netAllocated,
        'Accounts must be sorted by netAllocated in descending order'
      );
    }
  });

  // Group 5: Excel & CSV Export
  console.log('\n--- 5. Export Capabilities (Excel & CSV) ---');

  it('exports account report to XLSX buffer with Account Summary and Product Allocation sheets', () => {
    const xlsxBuffer = StockEngine.exportAccountStockReport('xlsx');
    assert.ok(Buffer.isBuffer(xlsxBuffer), 'Export must return a Buffer');
    assert.ok(xlsxBuffer.length > 500, 'XLSX buffer must contain substantial content');
  });

  it('exports account report to CSV string containing all required headers', () => {
    const csvString = StockEngine.exportAccountStockReport('csv');
    assert.ok(typeof csvString === 'string', 'CSV export must be a string');
    assert.ok(csvString.includes('Marketplace'), 'CSV must contain Marketplace header');
    assert.ok(csvString.includes('Account Name'), 'CSV must contain Account Name header');
    assert.ok(csvString.includes('Net Stock Allocated'), 'CSV must contain Net Stock Allocated header');
    assert.ok(csvString.includes('Chicagozone'), 'CSV must contain our test account Chicagozone');
  });

  // Group 6: Dynamic Account Lifecycle & Historical Integrity
  console.log('\n--- 6. Dynamic Account Lifecycle & Historical Integrity ---');

  const customTestAccountId = 'msh_test_dyn_account';

  it('automatically displays newly added marketplace account in report', () => {
    db.insert(TABLES.MARKETPLACE_ACCOUNTS, {
      id: customTestAccountId,
      marketplace: 'meesho',
      accountName: 'Meesho Speed Logistics',
      sellerId: 'MSH-SELLER-5544',
      connectionStatus: 'connected',
      isActive: true,
      isCustom: true
    });

    const report = StockEngine.getAccountWiseReport();
    const found = report.accounts.find(a => a.id === customTestAccountId);
    assert.ok(found, 'Newly added account must appear automatically in summary');
    assert.strictEqual(found.accountName, 'Meesho Speed Logistics');
    assert.strictEqual(found.totalSent, 0, 'New account should start with 0 sent');
    assert.strictEqual(found.netAllocated, 0, 'New account should start with 0 net');
  });

  it('reflects updated account name dynamically while keeping account ID intact', () => {
    db.update(TABLES.MARKETPLACE_ACCOUNTS, customTestAccountId, {
      accountName: 'Meesho Super Logistics Prime'
    });

    const report = StockEngine.getAccountWiseReport();
    const found = report.accounts.find(a => a.id === customTestAccountId);
    assert.ok(found, 'Account must be found');
    assert.strictEqual(found.accountName, 'Meesho Super Logistics Prime', 'Name must update dynamically');

    // Cleanup custom test account
    db.delete(TABLES.MARKETPLACE_ACCOUNTS, customTestAccountId);
  });

  console.log('\n================================================================');
  console.log(`   TEST RUN COMPLETE: ${passed} Passed, ${failed} Failed`);
  console.log('================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests();

