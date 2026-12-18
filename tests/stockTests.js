/**
 * Comprehensive Automated Test Suite for Cartman Stock Management Module
 * Validates all 12 operational scenarios required by the specification.
 */

const assert = require('assert');
const { db, TABLES } = require('../src/db');
const { seedDatabase } = require('../src/db/seed');
const StockEngine = require('../src/stock/stockEngine');

let passedCount = 0;
let failedCount = 0;

function it(description, fn) {
  try {
    fn();
    console.log(`  ✓ ${description}`);
    passedCount++;
  } catch (err) {
    console.error(`  ✗ ${description}`);
    console.error(`    Error: ${err.message}`);
    failedCount++;
  }
}

async function runStockTests() {
  console.log('\n=======================================================');
  console.log('   RUNNING CARTMAN STOCK MANAGEMENT TEST SUITE');
  console.log('=======================================================\n');

  // Run tests against an isolated in-memory database so disk data is never mutated
  db.isDemoMode = true;
  db._initializeTables();
  seedDatabase(true);

  // Test Group 1: Master Schema & Initial State
  console.log('--- 1. Stock Master Schema & Initial Seed State ---');

  it('initializes stock master products and initial movements', () => {
    const products = db.find(TABLES.PRODUCTS);
    assert.ok(products.length >= 5, 'Should have at least 5 seeded products');

    const earbuds = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
    assert.ok(earbuds, 'Earbuds product must exist');
    assert.strictEqual(earbuds.name, 'Cartman Pro Wireless Earbuds');
    assert.strictEqual(earbuds.costPerUnit, 420);

    const movements = db.find(TABLES.STOCK_MOVEMENTS);
    assert.ok(movements.length > 0, 'Initial movements ledger must be populated');
  });

  // Test Group 2: Manual Stock In
  console.log('\n--- 2. Manually Adding Stock (STOCK_IN) ---');

  it('increases current and available stock when manually adding stock', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
    const initialCurrent = pBefore.currentStock;
    const initialAvailable = pBefore.currentStock - pBefore.reservedStock;

    const res = StockEngine.recordManualMovement({
      productId: pBefore.id,
      type: 'STOCK_IN',
      quantity: 50,
      unitCost: 420,
      supplier: 'National Electronics Corp',
      referenceId: 'PO-TEST-001',
      notes: 'Testing manual stock in'
    });

    assert.strictEqual(res.success, true);
    assert.strictEqual(res.product.currentStock, initialCurrent + 50);
    assert.strictEqual(res.product.availableStock, initialAvailable + 50);

    // Verify ledger record
    const movement = db.findById(TABLES.STOCK_MOVEMENTS, res.movement.id);
    assert.ok(movement, 'Movement ledger record must exist');
    assert.strictEqual(movement.type, 'STOCK_IN');
    assert.strictEqual(movement.quantityIn, 50);
    assert.strictEqual(movement.quantityOut, 0);
    assert.strictEqual(movement.previousStock, initialCurrent);
    assert.strictEqual(movement.newStock, initialCurrent + 50);
  });

  // Test Group 3: Manual Stock Out & Negative Stock Prevention
  console.log('\n--- 3. Manually Removing Stock (STOCK_OUT) & Negative Protection ---');

  it('reduces stock on valid manual stock out', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
    const prevCurrent = pBefore.currentStock;

    const res = StockEngine.recordManualMovement({
      productId: pBefore.id,
      type: 'STOCK_OUT',
      quantity: 10,
      reason: 'Direct B2B Sale',
      referenceId: 'DISP-TEST-001'
    });

    assert.strictEqual(res.product.currentStock, prevCurrent - 10);
    assert.strictEqual(res.movement.quantityOut, 10);
    assert.strictEqual(res.movement.newStock, prevCurrent - 10);
  });

  it('strictly prevents negative available stock unless authorized', () => {
    const p = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
    const available = p.currentStock - p.reservedStock;
    const excessiveQty = available + 100;

    // Must throw error without authorization
    assert.throws(() => {
      StockEngine.recordManualMovement({
        productId: p.id,
        type: 'STOCK_OUT',
        quantity: excessiveQty,
        reason: 'Unauthorized Over-deduction',
        isAuthorizedAdjustment: false
      });
    }, /Cannot deduct|Negative available stock is strictly prevented/);

    // Allows with explicit authorized adjustment
    const authorizedRes = StockEngine.recordManualMovement({
      productId: p.id,
      type: 'STOCK_OUT',
      quantity: excessiveQty,
      reason: 'Authorized Over-deduction Audit',
      isAuthorizedAdjustment: true
    });
    assert.strictEqual(authorizedRes.success, true);
    assert.strictEqual(authorizedRes.movement.isAuthorizedAdjustment, true);
  });

  // Test Group 4: Automatic Stock Updates from Amazon Orders
  console.log('\n--- 4. Amazon Order Stock Deductions ---');

  it('deducts stock when a new valid Amazon order is processed', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-MOUSE-RGB');
    const prevStock = pBefore.currentStock;

    const orderItems = [
      {
        orderId: '402-9988776-1122334',
        orderItemId: 'ITEM-001',
        sku: 'SKU-MOUSE-RGB',
        quantity: 3,
        status: 'Delivered'
      }
    ];

    const result = StockEngine.processOrderItems(orderItems);
    assert.strictEqual(result.processed, 1);
    assert.strictEqual(result.skipped, 0);

    const pAfter = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-MOUSE-RGB');
    assert.strictEqual(pAfter.currentStock, prevStock - 3);

    // Verify movement entry
    const movement = db.findOne(TABLES.STOCK_MOVEMENTS, m => m.movementKey === 'AMZ_ORD_402-9988776-1122334_ITEM-001');
    assert.ok(movement);
    assert.strictEqual(movement.type, 'AMAZON_ORDER');
    assert.strictEqual(movement.quantityOut, 3);
  });

  it('re-importing the same order is idempotent and does not deduct stock twice', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-MOUSE-RGB');
    const prevStock = pBefore.currentStock;

    const orderItems = [
      {
        orderId: '402-9988776-1122334',
        orderItemId: 'ITEM-001',
        sku: 'SKU-MOUSE-RGB',
        quantity: 3,
        status: 'Delivered'
      }
    ];

    const result = StockEngine.processOrderItems(orderItems);
    assert.strictEqual(result.processed, 0);
    assert.strictEqual(result.skipped, 1, 'Should skip duplicate order item');

    const pAfter = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-MOUSE-RGB');
    assert.strictEqual(pAfter.currentStock, prevStock, 'Stock must NOT change on re-import');
  });

  // Test Group 5: Multiple Order Items in One Order
  console.log('\n--- 5. Multiple Order Items Handled Separately ---');

  it('handles multiple items in a single Amazon order independently', () => {
    const p1Before = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
    const p2Before = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');

    const multiItemOrder = [
      {
        orderId: '405-1234567-7654321',
        orderItemId: 'ITEM-EARBUDS-A',
        sku: 'SKU-EARBUDS-01',
        quantity: 2,
        status: 'Shipped'
      },
      {
        orderId: '405-1234567-7654321',
        orderItemId: 'ITEM-HUB-B',
        sku: 'SKU-USBC-HUB7',
        quantity: 4,
        status: 'Shipped'
      }
    ];

    const result = StockEngine.processOrderItems(multiItemOrder);
    assert.strictEqual(result.processed, 2, 'Both items in the order must be processed');

    const p1After = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-EARBUDS-01');
    const p2After = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');

    assert.strictEqual(p1After.currentStock, p1Before.currentStock - 2);
    assert.strictEqual(p2After.currentStock, p2Before.currentStock - 4);
  });

  // Test Group 6: Cancelled Orders Restore Stock
  console.log('\n--- 6. Cancelled Orders Restore Stock Correctly ---');

  it('restores stock when a previously deducted order is cancelled', () => {
    // 1. Process active order
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-KEYBOARD-M');
    const stockStart = pBefore.currentStock;

    const activeOrder = [
      {
        orderId: '402-5555555-6666666',
        orderItemId: 'KB-ITEM-1',
        sku: 'SKU-KEYBOARD-M',
        quantity: 2,
        status: 'Processing'
      }
    ];
    StockEngine.processOrderItems(activeOrder);

    const stockDeducted = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-KEYBOARD-M').currentStock;
    assert.strictEqual(stockDeducted, stockStart - 2);

    // 2. Order is now cancelled before shipment
    const cancelledOrder = [
      {
        orderId: '402-5555555-6666666',
        orderItemId: 'KB-ITEM-1',
        sku: 'SKU-KEYBOARD-M',
        quantity: 2,
        status: 'Cancelled'
      }
    ];
    const cancelRes = StockEngine.processOrderItems(cancelledOrder);
    assert.strictEqual(cancelRes.restored, 1, 'Cancelled order should trigger stock restoration');

    const stockRestored = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-KEYBOARD-M').currentStock;
    assert.strictEqual(stockRestored, stockStart, 'Stock must be restored to original level');

    // 3. Re-importing cancelled order does not duplicate restoration
    const reCancelRes = StockEngine.processOrderItems(cancelledOrder);
    assert.strictEqual(reCancelRes.restored, 0);
    assert.strictEqual(reCancelRes.skipped, 1);
  });

  // Test Group 7: Amazon Returns Handling
  console.log('\n--- 7. Amazon Returns Stock Inwarding ---');

  it('does NOT increase sellable stock on return request alone', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    const prevStock = pBefore.currentStock;

    const returnRequest = [
      {
        orderId: '402-7777777-8888888',
        sku: 'SKU-USBC-HUB7',
        quantity: 1,
        status: 'return_requested',
        disposition: ''
      }
    ];

    const result = StockEngine.processReturnItems(returnRequest);
    assert.strictEqual(result.processedRestock, 0);
    assert.strictEqual(result.skipped, 1);

    const pAfter = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    assert.strictEqual(pAfter.currentStock, prevStock, 'Return request alone must not add stock');
  });

  it('adds stock to sellable inventory for SELLABLE physical returns', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    const prevStock = pBefore.currentStock;

    const sellableReturn = [
      {
        orderId: '402-7777777-8888888',
        returnId: 'LPN-GOOD-001',
        sku: 'SKU-USBC-HUB7',
        quantity: 2,
        disposition: 'SELLABLE',
        status: 'Unit returned to inventory',
        reason: 'Customer remorse'
      }
    ];

    const result = StockEngine.processReturnItems(sellableReturn);
    assert.strictEqual(result.processedRestock, 1);

    const pAfter = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    assert.strictEqual(pAfter.currentStock, prevStock + 2, 'Sellable return must increase current stock');

    const movement = db.findOne(TABLES.STOCK_MOVEMENTS, m => m.movementKey === 'AMZ_RET_LPN-GOOD-001');
    assert.ok(movement);
    assert.strictEqual(movement.type, 'RETURN_RESTOCK');
    assert.strictEqual(movement.quantityIn, 2);
  });

  it('records damaged returns into damagedStock without increasing sellable stock', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    const prevSellable = pBefore.currentStock;
    const prevDamaged = pBefore.damagedStock;

    const damagedReturn = [
      {
        orderId: '402-8888888-9999999',
        returnId: 'LPN-DMG-002',
        sku: 'SKU-USBC-HUB7',
        quantity: 3,
        disposition: 'CUSTOMER_DAMAGED',
        status: 'Unit returned to FC',
        reason: 'Item defective claim'
      }
    ];

    const result = StockEngine.processReturnItems(damagedReturn);
    assert.strictEqual(result.processedDamaged, 1);
    assert.strictEqual(result.processedRestock, 0);

    const pAfter = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    assert.strictEqual(pAfter.currentStock, prevSellable, 'Sellable stock must NOT increase for damaged return');
    assert.strictEqual(pAfter.damagedStock, prevDamaged + 3, 'Damaged stock must increase by return quantity');

    const movement = db.findOne(TABLES.STOCK_MOVEMENTS, m => m.movementKey === 'AMZ_RET_LPN-DMG-002');
    assert.ok(movement);
    assert.strictEqual(movement.type, 'RETURN_DAMAGED');
  });

  it('avoids duplicate return processing (idempotency)', () => {
    const pBefore = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    const prevSellable = pBefore.currentStock;
    const prevDamaged = pBefore.damagedStock;

    const duplicateReturn = [
      {
        orderId: '402-8888888-9999999',
        returnId: 'LPN-DMG-002',
        sku: 'SKU-USBC-HUB7',
        quantity: 3,
        disposition: 'CUSTOMER_DAMAGED'
      }
    ];

    const result = StockEngine.processReturnItems(duplicateReturn);
    assert.strictEqual(result.skipped, 1);
    assert.strictEqual(result.processedDamaged, 0);

    const pAfter = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-USBC-HUB7');
    assert.strictEqual(pAfter.currentStock, prevSellable);
    assert.strictEqual(pAfter.damagedStock, prevDamaged);
  });

  // Test Group 8: Unmatched SKUs and Exceptions
  console.log('\n--- 8. Unmatched SKUs Flagged as Exceptions ---');

  it('flags unmatched order SKUs as exceptions without altering other products', () => {
    const totalStockBefore = StockEngine.getOverview().summary.totalStockQuantity;

    const unmatchedOrder = [
      {
        orderId: '402-9999999-0000001',
        orderItemId: 'ITEM-GHOST-1',
        sku: 'SKU-GHOST-NONEXISTENT',
        quantity: 5,
        status: 'Delivered'
      }
    ];

    const result = StockEngine.processOrderItems(unmatchedOrder);
    assert.strictEqual(result.exceptions, 1);
    assert.strictEqual(result.processed, 0);

    const totalStockAfter = StockEngine.getOverview().summary.totalStockQuantity;
    assert.strictEqual(totalStockAfter, totalStockBefore, 'Total stock must not change for unmatched SKU');

    const exception = db.findOne(TABLES.STOCK_EXCEPTIONS, e => e.rawSku === 'SKU-GHOST-NONEXISTENT');
    assert.ok(exception);
    assert.strictEqual(exception.status, 'pending');
    assert.strictEqual(exception.reason, 'unmatched_sku');

    // Test resolving exception by creating new product
    const resolved = StockEngine.resolveException(exception.id, {
      action: 'create',
      newProductData: {
        name: 'Ghost Gadget',
        sku: 'SKU-GHOST-NONEXISTENT',
        costPerUnit: 150,
        openingStock: 20
      }
    });

    assert.strictEqual(resolved.status, 'resolved');
    const newProd = db.findOne(TABLES.PRODUCTS, p => p.sku === 'SKU-GHOST-NONEXISTENT');
    assert.ok(newProd);
    // Opening 20 minus the 5 from the order = 15
    assert.strictEqual(newProd.currentStock, 15);
  });

  // Test Group 9: Low Stock Alerts
  console.log('\n--- 9. Low Stock Alerts & Suggested Reorder ---');

  it('identifies low stock and out of stock products with suggested reorder quantities', () => {
    const res = StockEngine.getLowStockAlerts();
    assert.ok(Array.isArray(res.alerts));
    assert.ok(res.alerts.length > 0, 'Should have low stock alert items');

    const outOfStockAlert = res.alerts.find(a => a.alertType === 'out_of_stock');
    assert.ok(outOfStockAlert, 'Should detect out of stock product (65W GaN Charger)');
    assert.ok(outOfStockAlert.suggestedReorder > 0);
    assert.strictEqual(outOfStockAlert.availableStock <= 0, true);

    const lowStockAlert = res.alerts.find(a => a.alertType === 'low_stock');
    assert.ok(lowStockAlert, 'Should detect low stock product');
    assert.ok(lowStockAlert.shortfall > 0);
  });

  // Test Group 10: Export Support
  console.log('\n--- 10. Data Export Support ---');

  it('exports inventory to Excel buffer and CSV text', () => {
    const xlsxBuf = StockEngine.exportData('products', 'xlsx');
    assert.ok(Buffer.isBuffer(xlsxBuf), 'Excel export must return Buffer');
    assert.ok(xlsxBuf.length > 500, 'Excel file must have content');

    const csvText = StockEngine.exportData('movements', 'csv');
    assert.ok(typeof csvText === 'string', 'CSV export must return string');
    assert.ok(csvText.includes('Product Name') || csvText.includes('SKU'), 'CSV must contain headers');
  });

  console.log('\n=======================================================');
  console.log(`   TEST RESULTS: ${passedCount} PASSED, ${failedCount} FAILED`);
  console.log('=======================================================\n');

  if (failedCount > 0) {
    process.exit(1);
  }
}

runStockTests().catch(err => {
  console.error('[TEST ERROR]', err);
  process.exit(1);
});
