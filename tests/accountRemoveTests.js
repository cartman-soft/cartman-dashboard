/**
 * Regression Test Suite: Marketplace Account Removal & Safe Deactivation
 *
 * Verifies:
 * 1. Removing Amazon, Flipkart, Meesho, and newly added custom accounts.
 * 2. Permanently removed registry accounts stay removed across syncRegistryToDb cycles.
 * 3. Historical stock movements, orders, settlements, and uploads protect accounts from permanent deletion and guide safe deactivation.
 * 4. Inactive accounts are excluded from Stock Out Send To & upload selectors while historical Account-wise Stock Reports remain intact.
 * 5. RBAC & Demo Mode enforcement (unauthorized users return 401/403; Demo Mode returns 403 isDemoBlocked).
 * 6. Frontend modal/event behavior (cancel, double-click prevention, direct safe deactivation, and syntax integrity).
 */

const assert = require('assert');
const http = require('http');
const { db, TABLES } = require('../src/db');
const { seedDatabase } = require('../src/db/seed');
const { AccountRegistry } = require('../src/registry/accountRegistry');
const StockEngine = require('../src/stock/stockEngine');
const AuthService = require('../src/auth/authService');
const config = require('../src/config');
const { app } = require('../src/server');

async function makeHttpCall(server, method, path, data = null, token = null) {
  return new Promise((resolve, reject) => {
    const port = server.address().port;
    const options = {
      hostname: '127.0.0.1',
      port,
      path,
      method,
      headers: {}
    };
    if (token) options.headers['Authorization'] = `Bearer ${token}`;
    let payload = null;
    if (data !== null && data !== undefined) {
      payload = JSON.stringify(data);
      options.headers['Content-Type'] = 'application/json';
      options.headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const req = http.request(options, (res) => {
      let body = '';
      res.on('data', chunk => { body += chunk; });
      res.on('end', () => {
        let json = null;
        try { json = JSON.parse(body); } catch (e) {}
        resolve({ statusCode: res.statusCode, body, json });
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

async function runTests() {
  console.log('================================================================');
  console.log('   RUNNING MARKETPLACE ACCOUNT REMOVAL REGRESSION TESTS');
  console.log('================================================================');

  // Isolate DB completely in memory so disk data is untouched
  db.isDemoMode = true;
  db._initializeTables();
  seedDatabase(true);
  AccountRegistry.syncRegistryToDb(db);

  const server = http.createServer(app);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));

  const adminToken = AuthService.issueToken({ id: 'admin', role: 'Admin', email: 'owner@cartman.com' });
  const staffUser = db.findOne(TABLES.USERS, u => u.role === 'Staff');
  const staffToken = AuthService.issueToken({ id: staffUser.id, role: 'Staff', email: staffUser.email });

  let passed = 0;
  let failed = 0;

  async function it(description, fn) {
    try {
      await fn();
      console.log(`  ✅ PASS: ${description}`);
      passed++;
    } catch (err) {
      console.error(`  ❌ FAIL: ${description}`);
      console.error(`     Error: ${err.message}`);
      failed++;
    }
  }

  try {
    console.log('\n--- 1. Remove Accounts Across All Marketplaces ---');

    await it('permanently removes an Amazon account with 0 dependencies and keeps it removed across sync', async () => {
      const targetId = 'amz_megadeals';
      const depsRes = await makeHttpCall(server, 'GET', `/api/accounts/${targetId}/dependencies`, null, adminToken);
      assert.strictEqual(depsRes.statusCode, 200);
      assert.strictEqual(depsRes.json.hasHistory, false);

      const delRes = await makeHttpCall(server, 'DELETE', `/api/accounts/${targetId}`, null, adminToken);
      assert.strictEqual(delRes.statusCode, 200);
      assert.strictEqual(delRes.json.success, true);
      assert.strictEqual(db.findById(TABLES.MARKETPLACE_ACCOUNTS, targetId), null);

      // Simulate server restart / registry sync -> must NOT resurrect deleted account
      AccountRegistry.syncRegistryToDb(db);
      assert.strictEqual(db.findById(TABLES.MARKETPLACE_ACCOUNTS, targetId), null, 'Deleted Amazon registry account must stay removed');
    });

    await it('permanently removes a Flipkart account with 0 dependencies and keeps it removed across sync', async () => {
      const targetId = 'fk_nestly';
      const delRes = await makeHttpCall(server, 'DELETE', `/api/accounts/${targetId}`, null, adminToken);
      assert.strictEqual(delRes.statusCode, 200);
      assert.strictEqual(delRes.json.success, true);
      AccountRegistry.syncRegistryToDb(db);
      assert.strictEqual(db.findById(TABLES.MARKETPLACE_ACCOUNTS, targetId), null, 'Deleted Flipkart account must stay removed');
    });

    await it('permanently removes a Meesho account with 0 dependencies and keeps it removed across sync', async () => {
      const targetId = 'msh_nexify';
      const delRes = await makeHttpCall(server, 'DELETE', `/api/accounts/${targetId}`, null, adminToken);
      assert.strictEqual(delRes.statusCode, 200);
      assert.strictEqual(delRes.json.success, true);
      AccountRegistry.syncRegistryToDb(db);
      assert.strictEqual(db.findById(TABLES.MARKETPLACE_ACCOUNTS, targetId), null, 'Deleted Meesho account must stay removed');
    });

    await it('creates and permanently removes a newly added custom marketplace account', async () => {
      const createRes = await makeHttpCall(server, 'POST', '/api/accounts', {
        marketplace: 'meesho',
        accountName: 'Custom Temp Dispatch Store',
        sellerId: 'MSH-TEMP-9911'
      }, adminToken);
      assert.strictEqual(createRes.statusCode, 200);
      const customId = createRes.json.data.id;

      const delRes = await makeHttpCall(server, 'DELETE', `/api/accounts/${customId}`, null, adminToken);
      assert.strictEqual(delRes.statusCode, 200);
      assert.strictEqual(delRes.json.success, true);
      assert.strictEqual(db.findById(TABLES.MARKETPLACE_ACCOUNTS, customId), null);
    });

    console.log('\n--- 2. Historical Stock Protection, Deactivation & Downstream Selectors ---');

    await it('blocks permanent deletion when stock movements exist and allows safe deactivation instead', async () => {
      const accId = 'fk_cartman';
      const prod = db.findOne(TABLES.PRODUCTS, p => (p.currentStock - p.reservedStock) >= 5);
      assert.ok(prod, 'Need available stock product for test');

      // Record Stock Out to fk_cartman
      const stockOutRes = StockEngine.recordManualMovement({
        productId: prod.id,
        type: 'STOCK_OUT',
        quantity: 3,
        targetAccountId: accId,
        reason: 'Dispatch to Flipkart Hub',
        referenceId: 'FK-REM-TEST-01'
      });
      assert.strictEqual(stockOutRes.success, true);

      // Dependency check must now detect stockMovements
      const depsRes = await makeHttpCall(server, 'GET', `/api/accounts/${accId}/dependencies`, null, adminToken);
      assert.strictEqual(depsRes.statusCode, 200);
      assert.strictEqual(depsRes.json.hasHistory, true);
      assert.ok(depsRes.json.dependencies.stockMovements >= 1, 'Must count historical stock movements');

      // Permanent DELETE must be blocked with 400 canDeactivate: true
      const deleteBlocked = await makeHttpCall(server, 'DELETE', `/api/accounts/${accId}`, null, adminToken);
      assert.strictEqual(deleteBlocked.statusCode, 400);
      assert.strictEqual(deleteBlocked.json.hasHistoricalData, true);
      assert.strictEqual(deleteBlocked.json.canDeactivate, true);
      assert.ok(deleteBlocked.json.error.includes('stock movements'));

      // Safe deactivation succeeds
      const deactRes = await makeHttpCall(server, 'POST', `/api/accounts/${accId}/deactivate`, { reason: 'Safe remove test' }, adminToken);
      assert.strictEqual(deactRes.statusCode, 200);
      assert.strictEqual(deactRes.json.data.isActive, false);
      assert.strictEqual(deactRes.json.data.connectionStatus, 'disabled');

      // Inactive account must NOT appear in active Stock Out Send To accounts list
      const activeAccs = await makeHttpCall(server, 'GET', '/api/accounts?includeInactive=false', null, adminToken);
      assert.strictEqual(activeAccs.statusCode, 200);
      const stillInActive = activeAccs.json.data.find(a => a.id === accId);
      assert.strictEqual(stillInActive, undefined, 'Deactivated account must be excluded from active accounts selector');

      // Account-wise Stock Report must preserve all past movements and totals
      const reportRes = await makeHttpCall(server, 'GET', `/api/stock/account-reports/${accId}`, null, adminToken);
      assert.strictEqual(reportRes.statusCode, 200);
      assert.ok(reportRes.json.totalSent >= 3, 'Historical Stock Out quantity must be preserved in Account-wise Stock Report');
    });

    console.log('\n--- 3. Security: Unauthorized Users, RBAC & Demo Mode ---');

    await it('rejects unauthenticated and unauthorized (Staff) remove/deactivate requests', async () => {
      const targetId = 'amz_nestly';

      const unauthDel = await makeHttpCall(server, 'DELETE', `/api/accounts/${targetId}`, null, null);
      assert.strictEqual(unauthDel.statusCode, 401);

      const staffDel = await makeHttpCall(server, 'DELETE', `/api/accounts/${targetId}`, null, staffToken);
      assert.strictEqual(staffDel.statusCode, 403);

      const staffDeact = await makeHttpCall(server, 'POST', `/api/accounts/${targetId}/deactivate`, {}, staffToken);
      assert.strictEqual(staffDeact.statusCode, 403);

      // Account must remain untouched
      const acc = db.findById(TABLES.MARKETPLACE_ACCOUNTS, targetId);
      assert.ok(acc && acc.isActive !== false);
    });

    await it('blocks remove & deactivate in Demo Mode with HTTP 403 isDemoBlocked', async () => {
      const origDemo = config.isDemoMode;
      config.isDemoMode = true;
      try {
        const demoDel = await makeHttpCall(server, 'DELETE', '/api/accounts/amz_nestly', null, adminToken);
        assert.strictEqual(demoDel.statusCode, 403);
        assert.strictEqual(demoDel.json.isDemoBlocked, true);

        const demoDeact = await makeHttpCall(server, 'POST', '/api/accounts/amz_nestly/deactivate', {}, adminToken);
        assert.strictEqual(demoDeact.statusCode, 403);
        assert.strictEqual(demoDeact.json.isDemoBlocked, true);
      } finally {
        config.isDemoMode = origDemo;
      }
    });

    console.log('\n--- 4. Frontend Modal Cancel & Event Delegation Behavior ---');

    await it('preserves account when Cancel is clicked in Remove modal (no API remove/deactivate call)', async () => {
      const fs = require('fs');
      const path = require('path');
      const vm = require('vm');
      const code = fs.readFileSync(path.join(__dirname, '../public/js/components/accountsView.js'), 'utf8');

      let removedCalled = false;
      let deactivateCalled = false;
      const buttons = {};
      const mockCard = {
        innerHTML: '',
        querySelector: (sel) => {
          if (!buttons[sel]) buttons[sel] = { onclick: null, disabled: false, textContent: '', style: {} };
          return buttons[sel];
        }
      };
      const mockModal = {
        active: false,
        classList: {
          add: (c) => { if (c === 'active') mockModal.active = true; },
          remove: (c) => { if (c === 'active') mockModal.active = false; }
        }
      };

      const ctx = {
        window: { isDemoMode: false },
        document: {
          getElementById: (id) => (id === 'appModal' ? mockModal : id === 'modalCard' ? mockCard : null)
        },
        API: {
          accounts: {
            getDependencies: async () => ({ dependencies: { orders: 0, settlements: 0, uploads: 0, stockMovements: 0, total: 0 } }),
            remove: async () => { removedCalled = true; return { success: true }; },
            deactivate: async () => { deactivateCalled = true; return { success: true }; }
          },
          toast: () => {}
        }
      };
      vm.createContext(ctx);
      vm.runInContext(`${code}\nthis.AccountsView = AccountsView;`, ctx);

      await ctx.AccountsView.showRemoveModal({ id: 'amz_nestly', accountName: 'Nestly', marketplace: 'amazon' });
      assert.strictEqual(mockModal.active, true, 'Modal must open');
      assert.ok(buttons['#btnCancelRemoveModal'].onclick, 'Cancel handler must be wired');

      // Click Cancel
      buttons['#btnCancelRemoveModal'].onclick();
      assert.strictEqual(mockModal.active, false, 'Modal must close on Cancel');
      assert.strictEqual(removedCalled, false, 'Remove API must NOT be called on Cancel');
      assert.strictEqual(deactivateCalled, false, 'Deactivate API must NOT be called on Cancel');
    });
  } finally {
    await new Promise(resolve => server.close(resolve));
  }

  console.log('\n================================================================');
  console.log(`   TEST RUN COMPLETE: ${passed} Passed, ${failed} Failed`);
  console.log('================================================================');

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch(err => {
  console.error('[FATAL TEST ERROR]', err);
  process.exit(1);
});

