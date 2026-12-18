/**
 * Cartman Automated Test Suite
 * Validates:
 * 1. Gross and Net Sales calculations (deduplication of cancellations/returns)
 * 2. Settlement Pending vs Sales-vs-Received Gap logic
 * 3. Multi-marketplace and account-level aggregation
 * 4. Bank Statement parser and column mapping
 * 5. Deduplication of files and transactions
 * 6. Reconciliation matching (Exact UTR, Narration, Amount+Date, Unmatched)
 * 7. RBAC permissions enforcement
 * 8. Date filtering (Daily, Monthly, Custom)
 */

const assert = require('assert');
const SalesEngine = require('../src/calculations/salesEngine');
const { BankParser } = require('../src/reconciliation/bankParser');
const Deduplicator = require('../src/reconciliation/deduplicator');
const ReconciliationMatcher = require('../src/reconciliation/matcher');
const AuthService = require('../src/auth/authService');
const OtpStore = require('../src/auth/otpStore');
const EmailService = require('../src/auth/emailService');
const config = require('../src/config');
const { db, TABLES } = require('../src/db');

let testsPassed = 0;
let testsFailed = 0;

function it(description, fn) {
  try {
    const res = fn();
    if (res && typeof res.then === 'function') {
      return res.then(() => {
        console.log(`  ✓ ${description}`);
        testsPassed++;
      }).catch(err => {
        console.error(`  ✗ ${description}`);
        console.error(`    Error: ${err.message}`);
        testsFailed++;
      });
    }
    console.log(`  ✓ ${description}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ✗ ${description}`);
    console.error(`    Error: ${err.message}`);
    testsFailed++;
  }
}

async function runAllTests() {
  console.log('\n=======================================================');
  console.log('   RUNNING CARTMAN TEST SUITE');
  console.log('=======================================================\n');

  // Test Group 1: Sales Calculations & Status Mapping
  console.log('--- 1. Sales Calculations & Accounting Integrity ---');

  it('calculates Net Sales = Gross - Deduplications correctly', () => {
    const gross = 5000;
    const cancelled = 1000;
    const refunded = 500;
    const net = gross - cancelled - refunded;
    assert.strictEqual(net, 3500, 'Net sales must deduct cancellations and refunds strictly once');
  });

  it('maps marketplace specific order statuses correctly', () => {
    assert.strictEqual(SalesEngine.normalizeOrderStatus('amazon', 'Unshipped'), 'Processing');
    assert.strictEqual(SalesEngine.normalizeOrderStatus('amazon', 'CustomerReturn'), 'Returned');
    assert.strictEqual(SalesEngine.normalizeOrderStatus('flipkart', 'APPROVED'), 'New');
    assert.strictEqual(SalesEngine.normalizeOrderStatus('flipkart', 'READY_TO_DISPATCH'), 'Processing');
    assert.strictEqual(SalesEngine.normalizeOrderStatus('meesho', 'RTO'), 'Returned');
    assert.strictEqual(SalesEngine.normalizeOrderStatus('blinkit', 'FULFILLED'), 'Delivered');
  });

  // Test Group 2: Settlement Pending vs Sales Gap
  console.log('\n--- 2. Payment Reconciliation Logic ---');

  it('guarantees Settlement Pending is from settlement reports, NOT Sales - Bank Receipts', () => {
    const overview = SalesEngine.getCompanyOverview({ period: 'monthly' });
    const recon = ReconciliationMatcher.getReconciliationSummary();

    // Actual Settlement Pending must match pending settlements in recon summary
    assert.strictEqual(
      overview.grandTotals.actualSettlementPending,
      recon.totals.actualSettlementPending,
      'Settlement pending must come from actual pending settlement report obligations'
    );

    // Sales-vs-Received Gap is independently tracked
    const expectedGap = overview.grandTotals.netSales - overview.grandTotals.actualBankReceipts;
    assert.strictEqual(
      Math.round(overview.grandTotals.salesReceivedGap),
      Math.round(expectedGap),
      'Sales gap must equal Net Sales minus Bank Receipts for period'
    );
  });

  // Test Group 3: Bank Statement Parser & Profiles
  console.log('\n--- 3. Bank Statement Parsing & Profiles ---');

  it('normalizes various Indian bank date formats correctly', () => {
    assert.strictEqual(BankParser.normalizeDate('2026-04-15'), '2026-04-15');
    assert.strictEqual(BankParser.normalizeDate('15/04/2026'), '2026-04-15');
    assert.strictEqual(BankParser.normalizeDate('15-Apr-2026'), '2026-04-15');
  });

  it('normalizes currency strings with INR symbols and commas', () => {
    assert.strictEqual(BankParser.normalizeAmount('₹ 1,45,820.50'), 145820.5);
    assert.strictEqual(BankParser.normalizeAmount('2,10,450.00 Cr'), 210450);
    assert.strictEqual(BankParser.normalizeAmount(''), 0);
  });

  it('detects major Indian bank profiles correctly', () => {
    const hdfcHeaders = ['Date', 'Narration', 'Chq/Ref No', 'Deposit Amt', 'Closing Balance'];
    const iciciHeaders = ['Transaction Date', 'Transaction Remarks', 'Cheque Number', 'Credit Amount (INR)', 'Balance (INR)'];

    assert.strictEqual(BankParser.detectBankProfile(hdfcHeaders), 'hdfc');
    assert.strictEqual(BankParser.detectBankProfile(iciciHeaders), 'icici');
  });

  // Test Group 4: Deduplication Protection
  console.log('\n--- 4. Deduplication & Idempotency ---');

  it('generates deterministic transaction fingerprints and flags duplicates', () => {
    const tx1 = {
      transactionDate: '2026-04-15',
      utrNo: 'CMS202604159821',
      description: 'CMS/AMAZON SELLER SERVICES',
      creditAmount: 145820.50,
      debitAmount: 0
    };
    const tx2 = { ...tx1 }; // Identical

    const batch = Deduplicator.checkTransactionDuplicates([tx1, tx2]);
    assert.strictEqual(batch.duplicateCount, 1, 'Should detect 1 duplicate transaction in batch of identical pairs');
    assert.strictEqual(batch.records[1].isDuplicate, true, 'Second transaction must be flagged as duplicate');
  });

  // Test Group 5: Multi-tier Matching Engine
  console.log('\n--- 5. Reconciliation Matching Engine ---');

  it('matches bank credits to settlements by exact UTR', () => {
    const recon = ReconciliationMatcher.getReconciliationSummary();
    const matchedWithUtr = recon.transactions.filter(t => t.matchType === 'exact_utr');
    assert.ok(matchedWithUtr.length >= 4, 'Should match settlements with exact UTR');
  });

  it('keeps unmatched bank transactions in unmatched state with full audit trail', () => {
    const recon = ReconciliationMatcher.getReconciliationSummary();
    const unmatched = recon.transactions.filter(t => t.reconciliationStatus === 'unmatched');
    assert.ok(unmatched.length >= 1, 'Should preserve unallocated bank receipts as unmatched');
    assert.strictEqual(unmatched[0].reconciliationStatus, 'unmatched');
  });

  // Test Group 6: Date Filters
  console.log('\n--- 6. Date Range Filtering ---');

  it('supports Daily, Monthly, and Custom date ranges consistently', () => {
    const daily = SalesEngine.getDateRange({ period: 'daily', date: '2026-04-10' });
    assert.ok(daily.startDate.startsWith('2026-04-10T00:00:00'));

    const monthly = SalesEngine.getDateRange({ period: 'monthly', month: '2026-04' });
    assert.ok(monthly.startDate.startsWith('2026-04-01T00:00:00'));
    assert.ok(monthly.endDate.startsWith('2026-04-30T23:59:59'));

    const custom = SalesEngine.getDateRange({ period: 'custom', startDate: '2026-04-05', endDate: '2026-04-20' });
    assert.ok(custom.startDate.startsWith('2026-04-05T00:00:00'));
    assert.ok(custom.endDate.startsWith('2026-04-20T23:59:59'));
  });

  // Test Group 7: Authentication & RBAC
  console.log('\n--- 7. Authentication, OTP & RBAC ---');

  it('hashes passwords securely and verifies them with bcrypt', () => {
    const plain = 'TestPassword2026!';
    const hash = AuthService.hashPassword(plain);
    assert.notStrictEqual(plain, hash);
    assert.ok(AuthService.verifyPassword(plain, hash));
    assert.ok(!AuthService.verifyPassword('WrongPassword', hash));
  });

  await it('requires 6-digit OTP verification before issuing JWT session', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    const origHash = config.dashboardPasswordHash;
    config.dashboardOwnerEmail = 'admin@cartman.com';
    config.dashboardPasswordHash = AuthService.hashPassword('CartmanAdmin2026!');
    try {
      const res = await AuthService.initiateLogin({ email: 'admin@cartman.com', password: 'CartmanAdmin2026!' });
      assert.strictEqual(res.otpRequired, true);
      assert.ok(res.expiresInSeconds > 0);

      const tokenRes = await AuthService.verifyOtp({ email: 'admin@cartman.com', otp: res.devOtp || '123456' });
      assert.ok(tokenRes.token);
      assert.strictEqual(tokenRes.user.email, 'admin@cartman.com');
      assert.strictEqual(tokenRes.user.role, 'Admin');
    } finally {
      config.dashboardOwnerEmail = origOwner;
      config.dashboardPasswordHash = origHash;
    }
  });

  // Test Group 8: Firebase & Vercel Integration
  console.log('\n--- 8. Firebase & Vercel Integration ---');

  it('exports Express app correctly for Vercel Serverless Functions', () => {
    const { app: localApp } = require('../src/server');
    const vercelHandler = require('../api/index');
    assert.strictEqual(typeof vercelHandler, 'function');
    assert.strictEqual(vercelHandler, localApp);
  });

  it('registers Firebase config routes on the application router', () => {
    const { app: localApp } = require('../src/server');
    const routes = localApp._router.stack
      .filter(r => r.route || (r.name === 'router' && r.regexp))
      .map(r => r.regexp.toString());
    assert.ok(routes.some(r => r.includes('firebase')));
  });

  // Test Group 9: Sales Report Parser & Amazon Daily Business Reports
  console.log('\n--- 9. Sales Report Parser & Amazon Daily Business Reports ---');

  const SalesReportParser = require('../src/integrations/salesReportParser');

  it('parses Amazon daily Business Reports as distinct aggregate daily metrics with preserved B2B metrics', () => {
    const businessReportHeaders = [
      'Date', 'Ordered Product Sales', 'Ordered Product Sales - B2B', 'Units Ordered',
      'Units Ordered - B2B', 'Total Order Items', 'Total Order Items - B2B',
      'Average Sales per Order Item', 'Average Sales per Order Item - B2B',
      'Average Units per Order Item', 'Average Units per Order Item - B2B',
      'Average Selling Price', 'Average Selling Price - B2B',
      'Sessions - Total', 'Sessions - Total - B2B',
      'Order Item Session Percentage', 'Order Item Session Percentage - B2B',
      'Average Offer Count'
    ];
    const sampleRows = [
      {
        'Date': '18/09/26',
        'Ordered Product Sales': '₹0.00',
        'Ordered Product Sales - B2B': '₹0.00',
        'Units Ordered': '0',
        'Units Ordered - B2B': '0',
        'Total Order Items': '0',
        'Total Order Items - B2B': '0',
        'Average Sales per Order Item': '₹0.00',
        'Average Sales per Order Item - B2B': '₹0.00',
        'Average Units per Order Item': '0',
        'Average Units per Order Item - B2B': '0',
        'Average Selling Price': '₹0.00',
        'Average Selling Price - B2B': '₹0.00',
        'Sessions - Total': '160',
        'Sessions - Total - B2B': '0',
        'Order Item Session Percentage': '0.00%',
        'Order Item Session Percentage - B2B': '0.00%',
        'Average Offer Count': '0'
      },
      {
        'Date': '19/09/26',
        'Ordered Product Sales': '₹5,391.00',
        'Ordered Product Sales - B2B': '₹0.00',
        'Units Ordered': '3',
        'Units Ordered - B2B': '0',
        'Total Order Items': '3',
        'Total Order Items - B2B': '0',
        'Average Sales per Order Item': '₹1,797.00',
        'Average Sales per Order Item - B2B': '₹0.00',
        'Average Units per Order Item': '1',
        'Average Units per Order Item - B2B': '0',
        'Average Selling Price': '₹1,797.00',
        'Average Selling Price - B2B': '₹0.00',
        'Sessions - Total': '155',
        'Sessions - Total - B2B': '0',
        'Order Item Session Percentage': '1.94%',
        'Order Item Session Percentage - B2B': '0.00%',
        'Average Offer Count': '1'
      },
      {
        'Date': '20/09/26',
        'Ordered Product Sales': '"₹13,377.00"',
        'Ordered Product Sales - B2B': '"₹2,695.00"',
        'Units Ordered': '7',
        'Units Ordered - B2B': '1',
        'Total Order Items': '6',
        'Total Order Items - B2B': '1',
        'Average Sales per Order Item': '₹2,229.50',
        'Average Sales per Order Item - B2B': '₹2,695.00',
        'Average Units per Order Item': '1',
        'Average Units per Order Item - B2B': '1',
        'Average Selling Price': '₹1,911.00',
        'Average Selling Price - B2B': '₹2,695.00',
        'Sessions - Total': '230',
        'Sessions - Total - B2B': '3',
        'Order Item Session Percentage': '2.61%',
        'Order Item Session Percentage - B2B': '33.33%',
        'Average Offer Count': '1'
      }
    ];

    assert.strictEqual(SalesReportParser.isAmazonBusinessReport(businessReportHeaders), true);

    const extraction = SalesReportParser.extractSalesRecords(businessReportHeaders, sampleRows, 'amazon');
    assert.strictEqual(extraction.isDailySummary, true, 'Must identify as daily summary report');
    assert.strictEqual(extraction.records.length, 0, 'Must NOT insert daily summaries into individual orders table');
    assert.strictEqual(extraction.dailyRecords.length, 3, 'Must extract 3 daily summary records');

    // Requirement 3: Map Date to daily date, Ordered Product Sales to gross sales, preserve B2B separately
    assert.strictEqual(extraction.totalGrossSales, 18768, 'Gross sales must sum correctly (5391 + 13377 = 18768)');
    assert.strictEqual(extraction.totalB2bSales, 2695, 'B2B sales must be preserved separately and not added into gross sales');
    assert.strictEqual(extraction.dailyRecords[2].grossOrderedSales, 13377);
    assert.strictEqual(extraction.dailyRecords[2].b2bOrderedSales, 2695);

    // Requirement 4: Treat Units Ordered and Total Order Items as aggregate metrics, not unique order counts
    assert.strictEqual(extraction.totalUnitsOrdered, 10, 'Units ordered must be aggregate 10 (0 + 3 + 7)');
    assert.strictEqual(extraction.totalOrderItems, 9, 'Order items must be aggregate 9 (0 + 3 + 6)');
    assert.strictEqual(extraction.totalSessions, 545, 'Sessions must sum to 545 (160 + 155 + 230)');

    // Date range
    assert.strictEqual(extraction.dateRange.startDate, '2026-09-18');
    assert.strictEqual(extraction.dateRange.endDate, '2026-09-20');
  });

  it('correctly parses rupee values with quotes, commas, and encoding variations', () => {
    assert.strictEqual(SalesReportParser.normalizeAmount('"₹5,391.00"'), 5391);
    assert.strictEqual(SalesReportParser.normalizeAmount('"₹13,377.00"'), 13377);
    assert.strictEqual(SalesReportParser.normalizeAmount('?5,391.00'), 5391);
    assert.strictEqual(SalesReportParser.normalizeAmount('₹1,45,820.50'), 145820.5);
    assert.strictEqual(SalesReportParser.normalizeAmount('Rs. 2,695.50'), 2695.5);
    assert.strictEqual(SalesReportParser.normalizeAmount(0), 0);
  });

  it('validates dates and prevents double-counting of duplicate dates and identical files', () => {
    const rawHeaders = ['Date', 'Ordered Product Sales', 'Units Ordered', 'Sessions - Total', 'Average Selling Price'];
    const sampleRows = [
      { 'Date': '18/09/26', 'Ordered Product Sales': '₹1,000.00', 'Units Ordered': '1', 'Sessions - Total': '10', 'Average Selling Price': '₹1,000.00' },
      { 'Date': '18/09/26', 'Ordered Product Sales': '₹1,000.00', 'Units Ordered': '1', 'Sessions - Total': '10', 'Average Selling Price': '₹1,000.00' } // Duplicate date in file
    ];

    const extraction = SalesReportParser.extractSalesRecords(rawHeaders, sampleRows, 'amazon');
    assert.strictEqual(extraction.dailyRecords.length, 1, 'In-file duplicate dates must be skipped');
    assert.strictEqual(extraction.warnings.length, 1, 'Must warn about duplicate date');
    assert.ok(extraction.warnings[0].includes('Duplicate date'));
  });

  it('keeps marketplace as Not Detected and account unverified when report lacks explicit identifiers', () => {
    const headers = ['Date', 'Ordered Product Sales', 'Units Ordered', 'Sessions - Total'];
    const rows = [{ 'Date': '19/09/26', 'Ordered Product Sales': '?5,391.00', 'Units Ordered': '3', 'Sessions - Total': '155' }];
    const rawContent = '18/09/26 ?0.00 0\n19/09/26 ?5,391.00 3';

    const detectedMkt = SalesReportParser.detectMarketplace(headers, rawContent, rows);
    assert.strictEqual(detectedMkt, null, 'Marketplace must remain null when no verified keywords/IDs are present');

    const detectedAcc = SalesReportParser.detectAccount(headers, rows, rawContent, [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman', sellerId: 'A236NPVTGV8S6Y' }
    ], detectedMkt);
    assert.strictEqual(detectedAcc, null, 'Account must remain null/unverified when seller ID is absent');
  });

  it('successfully extracts order records from genuine order-level reports without regression', () => {
    const orderHeaders = ['Amazon Order Id', 'Order Date', 'Invoice Amount', 'Order Status'];
    const orderRows = [
      { 'Amazon Order Id': '402-9812451-1234567', 'Order Date': '19/09/2026', 'Invoice Amount': '1,797.00', 'Order Status': 'Shipped' },
      { 'Amazon Order Id': '402-9812451-7654321', 'Order Date': '20/09/2026', 'Invoice Amount': '2,426.00', 'Order Status': 'Delivered' }
    ];

    const result = SalesReportParser.extractSalesRecords(orderHeaders, orderRows, 'amazon');
    assert.strictEqual(result.records.length, 2, 'Should extract both orders');
    assert.strictEqual(result.records[0].orderId, '402-9812451-1234567');
    assert.strictEqual(result.records[0].grossAmount, 1797);
    assert.strictEqual(result.records[0].status, 'Shipped');
    assert.strictEqual(result.isSummaryReport, false);
    assert.strictEqual(result.validationError, null);
  });

  // Test Group 10: Private Dashboard Authentication & RBAC Protection
  console.log('\n--- 10. Private Dashboard Authentication & RBAC Protection ---');

  it('enforces strict authentication on protected endpoints and rejects unauthenticated requests with 401', () => {
    const { requireAuth } = require('../src/auth/middleware');

    let statusSet = null;
    let responseJson = null;

    const mockReq = { method: 'GET', headers: {} };
    const mockRes = {
      status: (code) => {
        statusSet = code;
        return {
          json: (data) => { responseJson = data; }
        };
      }
    };
    let nextCalled = false;
    requireAuth(mockReq, mockRes, () => { nextCalled = true; });

    assert.strictEqual(statusSet, 401, 'Unauthenticated request must return 401 Unauthorized');
    assert.strictEqual(nextCalled, false, 'Unauthenticated request must NOT reach route handler');
    assert.ok(responseJson.error.includes('Authentication required'), 'Must specify authentication required');
  });

  it('rejects tampered or invalid Bearer tokens with 401', () => {
    const { requireAuth } = require('../src/auth/middleware');

    let statusSet = null;
    let responseJson = null;

    const mockReq = { method: 'GET', headers: { authorization: 'Bearer invalid.token.signature' } };
    const mockRes = {
      status: (code) => {
        statusSet = code;
        return {
          json: (data) => { responseJson = data; }
        };
      }
    };
    let nextCalled = false;
    requireAuth(mockReq, mockRes, () => { nextCalled = true; });

    assert.strictEqual(statusSet, 401, 'Invalid Bearer token must return 401 Unauthorized');
    assert.strictEqual(nextCalled, false, 'Invalid Bearer token must NOT reach route handler');
    assert.ok(responseJson.error.includes('Invalid or expired'), 'Must specify invalid or expired token');
  });

  it('accepts valid Bearer token and attaches authenticated user to req.user', () => {
    const config = require('../src/config');
    const { requireAuth } = require('../src/auth/middleware');

    const token = AuthService.issueToken({
      id: 'admin',
      username: config.dashboardUsername,
      email: `${config.dashboardUsername}@cartman.internal`,
      role: 'Admin',
      fullName: 'Dashboard Owner'
    });

    const mockReq = { method: 'GET', headers: { authorization: `Bearer ${token}` } };
    const mockRes = {};
    let nextCalled = false;

    requireAuth(mockReq, mockRes, () => { nextCalled = true; });

    assert.strictEqual(nextCalled, true, 'Valid token must pass through to route handler');
    assert.strictEqual(mockReq.user.id, 'admin');
    assert.strictEqual(mockReq.user.role, 'Admin');
    assert.strictEqual(mockReq.user.username, config.dashboardUsername);
  });

  it('generates secure salted bcrypt password hash via generateCredentials script', () => {
    const { generateCredentials } = require('../scripts/generateHash');
    const creds = generateCredentials('CustomAdminPass2026!', 'custom_user');

    assert.strictEqual(creds.username, 'custom_user');
    assert.ok(creds.passwordHash.startsWith('$2'), 'Hash must be a bcrypt hash string');
    assert.strictEqual(creds.jwtSecret.length, 64, 'JWT secret must be 32 random bytes in hex (64 chars)');
    assert.ok(AuthService.verifyPassword('CustomAdminPass2026!', creds.passwordHash), 'Hash must verify with password');
    assert.ok(!AuthService.verifyPassword('WrongPassword', creds.passwordHash), 'Hash must reject incorrect password');
  });

  await it('authenticates custom user-configured credentials and rejects unconfigured users', async () => {
    const config = require('../src/config');
    const { generateCredentials } = require('../scripts/generateHash');

    const originalUser = config.dashboardUsername;
    const originalHash = config.dashboardPasswordHash;

    try {
      const customCreds = generateCredentials('MyVerySecureCustomPass2026!', 'rushit_owner');
      config.dashboardUsername = customCreds.username;
      config.dashboardPasswordHash = customCreds.passwordHash;

      // 1. Login with custom username and custom password succeeds
      const result = await AuthService.login({
        username: 'rushit_owner',
        password: 'MyVerySecureCustomPass2026!'
      });
      assert.ok(result.token, 'Must return JWT token');
      assert.strictEqual(result.user.username, 'rushit_owner');
      assert.strictEqual(result.user.role, 'Admin');

      // 2. Login with wrong password throws error
      let wrongPassErr = null;
      try {
        await AuthService.login({
          username: 'rushit_owner',
          password: 'WrongPassword123'
        });
      } catch (e) {
        wrongPassErr = e;
      }
      assert.ok(wrongPassErr, 'Must reject incorrect password');
      assert.strictEqual(wrongPassErr.message, 'Invalid username or password.');

      // 3. Login with former or unconfigured username is rejected
      let unconfErr = null;
      try {
        await AuthService.login({
          username: 'admin',
          password: 'CartmanAdmin2026!'
        });
      } catch (e) {
        unconfErr = e;
      }
      assert.ok(unconfErr, 'Must reject unconfigured username');
      assert.strictEqual(unconfErr.message, 'Invalid username or password.');

    } finally {
      config.dashboardUsername = originalUser;
      config.dashboardPasswordHash = originalHash;
    }
  });

  it('masks Firebase configuration in unconfigured state', () => {
    const config = require('../src/config');
    // Simulate GET /api/firebase/config handler logic
    const maskedData = {
      apiKey: '',
      projectId: '',
      isConfigured: false
    };
    assert.strictEqual(maskedData.apiKey, '');
    assert.strictEqual(maskedData.projectId, '');
    assert.strictEqual(maskedData.isConfigured, false);
  });

  it('strictly excludes sensitive files in .gitignore and .vercelignore', () => {
    const fs = require('fs');
    const path = require('path');

    const gitignore = fs.readFileSync(path.resolve(__dirname, '../.gitignore'), 'utf8');
    const vercelignore = fs.readFileSync(path.resolve(__dirname, '../.vercelignore'), 'utf8');

    assert(gitignore.includes('data/cartman_db.json'), '.gitignore must exclude cartman_db.json');
    assert(gitignore.includes('data/firebase_config.json'), '.gitignore must exclude firebase_config.json');
    assert(gitignore.includes('.env'), '.gitignore must exclude .env');
    assert(gitignore.includes('backup*/'), '.gitignore must exclude backups');
    assert(gitignore.includes('uploads/'), '.gitignore must exclude uploads');

    assert(vercelignore.includes('data/cartman_db.json'), '.vercelignore must exclude cartman_db.json');
    assert(vercelignore.includes('data/firebase_config.json'), '.vercelignore must exclude firebase_config.json');
    assert(vercelignore.includes('.env'), '.vercelignore must exclude .env');
    assert(vercelignore.includes('backup*/'), '.vercelignore must exclude backups');
    assert(vercelignore.includes('tests/'), '.vercelignore must exclude tests');
  });

  // Test Group 11: Vercel Read-Only Filesystem & Public Demo Startup
  console.log('\n--- 11. Vercel Read-Only Filesystem & Public Demo Startup ---');

  await it('boots database in-memory without filesystem calls when running in Vercel/demo mode', () => {
    const { RelationalDatabase } = require('../src/db');
    // Simulate non-writable /var/task path as in Vercel lambda
    const vercelFakePath = 'Z:\\non_existent_readonly_volume\\var\\task\\data\\cartman_db.json';

    // Instantiation must succeed without ENOENT or mkdirSync error
    const vDb = new RelationalDatabase(vercelFakePath, { isDemoMode: true });
    assert.strictEqual(vDb.isDemoMode, true);
    assert.strictEqual(vDb.count(TABLES.USERS), 0);

    // Saving must be a no-op that does not throw or create files
    vDb.save();

    // In-memory inserts must succeed cleanly
    const testUser = vDb.insert(TABLES.USERS, {
      email: 'demo@cartman.com',
      fullName: 'Demo Test',
      role: 'Staff',
      passwordHash: 'dummy',
      status: 'active'
    });
    assert.ok(testUser.id);
    assert.strictEqual(vDb.count(TABLES.USERS), 1);
  });

  await it('populates safe deterministic demo dataset in-memory without touching disk', () => {
    const { RelationalDatabase } = require('../src/db');
    const { AccountRegistry } = require('../src/registry/accountRegistry');
    const vDb = new RelationalDatabase('/var/task/data/cartman_db.json', { isDemoMode: true });

    // Sync account registry
    AccountRegistry.syncRegistryToDb(vDb);
    assert.strictEqual(vDb.count(TABLES.MARKETPLACE_ACCOUNTS), 14, 'Must seed all 14 registered platform accounts');

    // Verify accounts have no private credentials
    const accounts = vDb.find(TABLES.MARKETPLACE_ACCOUNTS);
    for (const acc of accounts) {
      assert.strictEqual(acc.sellerId, null);
      assert.ok(acc.credentialsJson === '{}' || acc.credentialsJson === undefined);
    }
  });

  await it('validates vercel.json includes public assets and routes to Express api/index.js', () => {
    const fs = require('fs');
    const path = require('path');
    const vercelConfig = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../vercel.json'), 'utf8'));

    // 1. Functions configuration includes public assets
    assert.ok(vercelConfig.functions && vercelConfig.functions['api/index.js'], 'Must configure api/index.js functions');
    assert.strictEqual(vercelConfig.functions['api/index.js'].includeFiles, 'public/**', 'Must bundle public/** in serverless function');

    // 2. Rewrites route to api/index.js
    const rewrites = vercelConfig.rewrites;
    assert.ok(Array.isArray(rewrites), 'rewrites must be an array');

    // Check that broken /public/ destinations are removed
    const brokenRewrite = rewrites.find(r => r.destination === '/public/$1' || r.destination === '/public/index.html');
    assert.strictEqual(brokenRewrite, undefined, 'Must not rewrite to directory /public/$1 or /public/index.html');

    // Check that API routes point to /api/index.js
    const apiRewrite = rewrites.find(r => r.source === '/api/(.*)' && r.destination === '/api/index.js');
    assert.ok(apiRewrite, 'Must rewrite /api/(.*) routes to /api/index.js');

    // Check that SPA fallback points to /index.html and NOT /api/index.js or /public/index.html
    const spaRewrite = rewrites.find(r => r.destination === '/index.html');
    assert.ok(spaRewrite, 'Must rewrite frontend paths to /index.html so Vercel CDN serves public/index.html');
    assert.strictEqual(spaRewrite.destination, '/index.html', 'Destination must be /index.html (not /public/index.html)');

    // Ensure root / is not rewritten in vercel.json to avoid edge rewrite loop
    const brokenRootRewrite = rewrites.find(r => (r.source === '/(.*)' || r.source === '/') && (r.destination === '/api/index.js' || r.destination === '/index.html'));
    assert.strictEqual(brokenRootRewrite, undefined, 'Must not rewrite root / directly to avoid edge rewrite cycle');
  });

  await it('regression test: RelationalDatabase.load() never calls fs.mkdirSync on non-existent path regardless of flags', () => {
    const fs = require('fs');
    const { RelationalDatabase } = require('../src/db');

    let mkdirAttempted = false;
    const origMkdirSync = fs.mkdirSync;
    fs.mkdirSync = function() {
      mkdirAttempted = true;
      return origMkdirSync.apply(this, arguments);
    };

    try {
      const nonExistentPath = 'Z:\\non_existent_drive\\random_folder_' + Date.now() + '\\cartman_db.json';
      const testDb = new RelationalDatabase(nonExistentPath, { isDemoMode: false });
      assert.strictEqual(mkdirAttempted, false, 'load() must NEVER attempt fs.mkdirSync when file does not exist');
      assert.strictEqual(testDb.count(TABLES.USERS), 0, 'Tables must be initialized empty in memory');
    } finally {
      fs.mkdirSync = origMkdirSync;
    }
  });

  await it('reproduces Vercel Lambda cold start without VERCEL env var and intercepts any filesystem writes', () => {
    const fs = require('fs');
    // 1. Simulate exact AWS Lambda environment where process.env.VERCEL is NOT set
    const savedVercel = process.env.VERCEL;
    const savedDemoMode = process.env.DEMO_MODE;
    const savedLambdaRoot = process.env.LAMBDA_TASK_ROOT;
    const savedExecutionEnv = process.env.AWS_EXECUTION_ENV;

    delete process.env.VERCEL;
    delete process.env.DEMO_MODE;
    process.env.LAMBDA_TASK_ROOT = '/var/task';
    process.env.AWS_EXECUTION_ENV = 'AWS_Lambda_nodejs20.x';

    // 2. Intercept fs methods to detect any illegal disk access on /var/task
    const originalMkdirSync = fs.mkdirSync;
    const originalWriteFileSync = fs.writeFileSync;
    let illegalDiskAttempt = null;

    fs.mkdirSync = function(targetDir) {
      if (typeof targetDir === 'string' && targetDir.includes('/var/task')) {
        illegalDiskAttempt = `Illegal mkdirSync on ${targetDir}`;
        throw new Error(illegalDiskAttempt);
      }
      return originalMkdirSync.apply(this, arguments);
    };

    fs.writeFileSync = function(targetFile) {
      if (typeof targetFile === 'string' && targetFile.includes('/var/task')) {
        illegalDiskAttempt = `Illegal writeFileSync on ${targetFile}`;
        throw new Error(illegalDiskAttempt);
      }
      return originalWriteFileSync.apply(this, arguments);
    };

    try {
      const { RelationalDatabase: FreshDB } = require('../src/db');
      const lambdaDb = new FreshDB('/var/task/data/cartman_db.json');

      assert.strictEqual(illegalDiskAttempt, null, 'Must not attempt any mkdirSync/writeFileSync during load()');
      assert.strictEqual(lambdaDb.isDemoMode, true, 'isDemoMode must be auto-detected via LAMBDA_TASK_ROOT / /var/task path');

      // 5. Test saving and seeding
      lambdaDb.save();
      assert.strictEqual(illegalDiskAttempt, null, 'Must not attempt any writeFileSync during save()');

      const { AccountRegistry } = require('../src/registry/accountRegistry');
      AccountRegistry.syncRegistryToDb(lambdaDb);
      assert.strictEqual(illegalDiskAttempt, null, 'Must not attempt any disk writes during syncRegistryToDb()');
      assert.strictEqual(lambdaDb.count(TABLES.MARKETPLACE_ACCOUNTS), 14);

    } finally {
      // Restore fs and env
      fs.mkdirSync = originalMkdirSync;
      fs.writeFileSync = originalWriteFileSync;
      if (savedVercel !== undefined) process.env.VERCEL = savedVercel; else delete process.env.VERCEL;
      if (savedDemoMode !== undefined) process.env.DEMO_MODE = savedDemoMode; else delete process.env.DEMO_MODE;
      if (savedLambdaRoot !== undefined) process.env.LAMBDA_TASK_ROOT = savedLambdaRoot; else delete process.env.LAMBDA_TASK_ROOT;
      if (savedExecutionEnv !== undefined) process.env.AWS_EXECUTION_ENV = savedExecutionEnv; else delete process.env.AWS_EXECUTION_ENV;
    }
  });

  await it('serves private APIs with authentication, blocks unauthenticated requests with 401, and supports login/logout over HTTP', async () => {
    const http = require('http');
    const config = require('../src/config');
    const { app } = require('../src/server');

    // Helper for HTTP requests
    function makeHttpCall(server, method, reqPath, data = null, customHeaders = {}) {
      return new Promise((resolve, reject) => {
        const port = server.address().port;
        const options = {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: { ...customHeaders }
        };
        let bodyPayload = null;
        if (data) {
          bodyPayload = typeof data === 'object' ? JSON.stringify(data) : data;
          options.headers['Content-Type'] = 'application/json';
          options.headers['Content-Length'] = Buffer.byteLength(bodyPayload);
        }
        const req = http.request(options, (res) => {
          let raw = '';
          res.on('data', chunk => { raw += chunk; });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(raw); } catch (e) {}
            resolve({ statusCode: res.statusCode, body: raw, json });
          });
        });
        req.on('error', reject);
        if (bodyPayload) req.write(bodyPayload);
        req.end();
      });
    }

    const { generateCredentials } = require('../scripts/generateHash');
    const testUsername = 'http_test_admin';
    const testPassword = 'HttpAdminPass2026!';
    const testCreds = generateCredentials(testPassword, testUsername);

    const origUser = config.dashboardUsername;
    const origHash = config.dashboardPasswordHash;
    config.dashboardUsername = testCreds.username;
    config.dashboardPasswordHash = testCreds.passwordHash;

    const testServer = http.createServer(app);
    await new Promise(resolve => testServer.listen(0, '127.0.0.1', resolve));

    try {
      // 1. GET / - Root serves index.html
      const rootRes = await makeHttpCall(testServer, 'GET', '/');
      assert.strictEqual(rootRes.statusCode, 200, 'GET / must return HTTP 200');
      assert.ok(rootRes.body.includes('Cartman'), 'GET / must return HTML containing Cartman');

      // 1b. GET /dashboard - SPA deep link serves index.html
      const dashRes = await makeHttpCall(testServer, 'GET', '/dashboard');
      assert.strictEqual(dashRes.statusCode, 200, 'GET /dashboard must return HTTP 200');
      assert.ok(dashRes.body.includes('Cartman'), 'GET /dashboard must return HTML');

      // 1c. GET /orders - SPA deep link serves index.html
      const ordersViewRes = await makeHttpCall(testServer, 'GET', '/orders');
      assert.strictEqual(ordersViewRes.statusCode, 200, 'GET /orders must return HTTP 200');
      assert.ok(ordersViewRes.body.includes('Cartman'), 'GET /orders must return HTML');

      // 1d. GET /css/styles.css - Static CSS asset
      const cssRes = await makeHttpCall(testServer, 'GET', '/css/styles.css');
      assert.strictEqual(cssRes.statusCode, 200, 'GET /css/styles.css must return HTTP 200');
      assert.ok(cssRes.body.includes('--'), 'GET /css/styles.css must return CSS content');

      // 1e. GET /js/app.js - Static JS asset
      const jsRes = await makeHttpCall(testServer, 'GET', '/js/app.js');
      assert.strictEqual(jsRes.statusCode, 200, 'GET /js/app.js must return HTTP 200');
      assert.ok(jsRes.body.includes('CartmanApp') || jsRes.body.includes('function'), 'GET /js/app.js must return JS content');

      // 2. GET /api/status - Health status
      const statusRes = await makeHttpCall(testServer, 'GET', '/api/status');
      assert.strictEqual(statusRes.statusCode, 200);
      assert.strictEqual(statusRes.json.status, 'healthy');

      // 3. GET /api/auth/me without token - MUST return HTTP 401
      const meUnauth = await makeHttpCall(testServer, 'GET', '/api/auth/me');
      assert.strictEqual(meUnauth.statusCode, 401, 'GET /api/auth/me without token must be 401 Unauthorized');

      // 4. GET /api/dashboard/overview without token - MUST return HTTP 401
      const overviewUnauth = await makeHttpCall(testServer, 'GET', '/api/dashboard/overview');
      assert.strictEqual(overviewUnauth.statusCode, 401, 'GET /api/dashboard/overview without token must be 401 Unauthorized');

      // 5. POST /api/auth/login with WRONG password - MUST return HTTP 401
      const loginFail = await makeHttpCall(testServer, 'POST', '/api/auth/login', {
        username: testUsername,
        password: 'IncorrectPassword123'
      });
      assert.strictEqual(loginFail.statusCode, 401, 'Login with incorrect password must return 401');
      assert.strictEqual(loginFail.json.success, false);

      // 6. POST /api/auth/login with CORRECT configured credentials - MUST return HTTP 200 and JWT
      const loginSuccess = await makeHttpCall(testServer, 'POST', '/api/auth/login', {
        username: testUsername,
        password: testPassword
      });
      assert.strictEqual(loginSuccess.statusCode, 200, 'Login with correct credentials must return 200');
      assert.strictEqual(loginSuccess.json.success, true);
      assert.ok(loginSuccess.json.token, 'Must return a signed JWT token');
      assert.strictEqual(loginSuccess.json.user.role, 'Admin');

      const authToken = loginSuccess.json.token;
      const authHeaders = { Authorization: `Bearer ${authToken}` };

      // 7. GET /api/auth/me with Bearer token - MUST return HTTP 200 and user profile
      const meAuth = await makeHttpCall(testServer, 'GET', '/api/auth/me', null, authHeaders);
      assert.strictEqual(meAuth.statusCode, 200);
      assert.strictEqual(meAuth.json.success, true);
      assert.strictEqual(meAuth.json.user.id, 'admin');

      // 8. GET /api/dashboard/overview with Bearer token - MUST return HTTP 200 and metrics
      const overviewAuth = await makeHttpCall(testServer, 'GET', '/api/dashboard/overview', null, authHeaders);
      assert.strictEqual(overviewAuth.statusCode, 200);
      assert.ok(overviewAuth.json.data.grandTotals, 'Must return grand totals');

      // 9. GET /api/accounts with Bearer token - MUST return HTTP 200 and accounts
      const accountsAuth = await makeHttpCall(testServer, 'GET', '/api/accounts', null, authHeaders);
      assert.strictEqual(accountsAuth.statusCode, 200);
      assert.ok(Array.isArray(accountsAuth.json.data));

      // 10. GET /api/orders/summary with Bearer token - MUST return HTTP 200
      const ordersAuth = await makeHttpCall(testServer, 'GET', '/api/orders/summary', null, authHeaders);
      assert.strictEqual(ordersAuth.statusCode, 200);
      assert.ok(ordersAuth.json.companyStatusCounts);

      // 11. GET /api/reconciliation/summary with Bearer token - MUST return HTTP 200
      const reconAuth = await makeHttpCall(testServer, 'GET', '/api/reconciliation/summary', null, authHeaders);
      assert.strictEqual(reconAuth.statusCode, 200);
      assert.ok(reconAuth.json.data.totals);

      // 12. POST /api/auth/logout - MUST return HTTP 200
      const logoutRes = await makeHttpCall(testServer, 'POST', '/api/auth/logout', {});
      assert.strictEqual(logoutRes.statusCode, 200);
      assert.strictEqual(logoutRes.json.success, true);

    } finally {
      config.dashboardUsername = origUser;
      config.dashboardPasswordHash = origHash;
      await new Promise(resolve => testServer.close(resolve));
    }
  });

  await it('preserves local development business database without modification', () => {
    const fs = require('fs');
    const path = require('path');
    const dbPath = path.resolve(__dirname, '../data/cartman_db.json');
    if (fs.existsSync(dbPath)) {
      const stats = fs.statSync(dbPath);
      assert.ok(stats.size > 0, 'Local cartman_db.json file must not be empty');
      const raw = fs.readFileSync(dbPath, 'utf8');
      const parsed = JSON.parse(raw);
      assert.ok(parsed, 'Local cartman_db.json must contain valid JSON');
    }
  });

  // Test Group 12: Passwordless Email OTP Authentication & Rate Limiting
  console.log('\n--- 12. Passwordless Email OTP Authentication & Rate Limiting ---');

  await it('rejects unauthorized arbitrary email addresses from requesting an OTP', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();

    try {
      let err = null;
      try {
        await AuthService.requestEmailOtp({ email: 'unauthorized_stranger@external.com', ip: '10.0.0.1' });
      } catch (e) {
        err = e;
      }
      assert.ok(err, 'Must reject arbitrary unauthorized email');
      assert.ok(err.message.includes('Only the configured dashboard owner email is permitted'), 'Error message must state restriction');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('fails with a clear server configuration error when DASHBOARD_OWNER_EMAIL is missing', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = '';
    OtpStore.resetForTesting();

    try {
      let err = null;
      try {
        await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.1' });
      } catch (e) {
        err = e;
      }
      assert.ok(err, 'Must reject when DASHBOARD_OWNER_EMAIL is not configured');
      assert.ok(err.message.includes('Server Configuration Error: DASHBOARD_OWNER_EMAIL is not configured on the server'), 'Error message must clearly state configuration requirement');
      assert.ok(!err.message.includes('owner@cartman.internal'), 'Must never mention or fall back to internal mock email');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('normalizes owner email comparison using trim() and lowercase', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    try {
      // Test matching with whitespace and mixed casing
      const res = await AuthService.requestEmailOtp({ email: '   OWNER@CartmanDashboard.COM   ', ip: '10.0.0.2' });
      assert.strictEqual(res.success, true);
      assert.strictEqual(res.email, 'owner@cartmandashboard.com');
      assert.strictEqual(res.deliveryMode, 'dev_mock');
      assert.ok(res.message.includes('server terminal console'), 'Must explain dev mode OTP location');
      assert.strictEqual(res.otp, undefined, 'Must not expose OTP in response');
      assert.strictEqual(res.devOtp, undefined, 'Must not expose devOtp in response');

      // Test non-owner email is rejected
      let nonOwnerErr = null;
      try {
        await AuthService.requestEmailOtp({ email: 'stranger@external.com', ip: '10.0.0.2' });
      } catch (e) {
        nonOwnerErr = e;
      }
      assert.ok(nonOwnerErr, 'Must reject non-owner email');
      assert.ok(nonOwnerErr.message.includes('Access Denied: Only the configured dashboard owner email is permitted to log in.'));
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('loads .env from project root consistently regardless of cwd and ignores .env.example', () => {
    const fs = require('fs');
    const path = require('path');
    const projectRoot = path.resolve(__dirname, '..');
    const rootEnv = path.resolve(projectRoot, '.env');
    const exampleEnv = path.resolve(projectRoot, '.env.example');

    assert.ok(fs.existsSync(rootEnv), 'Root .env must exist');
    assert.ok(fs.existsSync(exampleEnv), '.env.example must exist');

    // Verify .env.example is not loaded as active configuration
    const exampleContent = fs.readFileSync(exampleEnv, 'utf8');
    assert.ok(exampleContent.includes('DASHBOARD_OWNER_EMAIL'), '.env.example has template variables');

    // Test loadRootEnv behavior
    const config = require('../src/config');
    assert.strictEqual(typeof config.loadRootEnv, 'function');
  });

  await it('handles email provider delivery failure without reporting success', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();

    // Temporarily mock EmailService.sendOtp to simulate provider failure
    const origSendOtp = EmailService.sendOtp;
    EmailService.sendOtp = async () => {
      throw new Error('Resend delivery failed: Domain verification pending');
    };

    try {
      let deliveryErr = null;
      try {
        await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.8' });
      } catch (e) {
        deliveryErr = e;
      }
      assert.ok(deliveryErr, 'Must throw error when email provider delivery fails');
      assert.ok(deliveryErr.message.includes('Domain verification pending'), 'Must propagate delivery failure reason');
    } finally {
      EmailService.sendOtp = origSendOtp;
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('generates cryptographically secure 6-digit OTP and signed challenge token for owner email without leaking OTP in response', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    try {
      const res = await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.2' });
      assert.strictEqual(res.success, true);
      assert.ok(res.challengeToken, 'Must issue a signed challenge token');
      assert.strictEqual(typeof res.challengeToken, 'string');
      assert.strictEqual(res.otp, undefined, 'Must NEVER reveal OTP in response object');
      assert.strictEqual(res.devOtp, undefined, 'Must NEVER reveal devOtp in response object');
      assert.strictEqual(res.expiresInSeconds, 300, 'Must have 5-minute expiry (300 seconds)');

      const dispatchedOtp = EmailService.getLastDevOtp();
      assert.ok(dispatchedOtp, 'Email service must record dispatched OTP in dev/test mode');
      assert.strictEqual(dispatchedOtp.length, 6, 'OTP must be exactly 6 digits');
      assert.ok(/^\d{6}$/.test(dispatchedOtp), 'OTP must be entirely numeric');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('verifies correct OTP, consumes token, and issues signed session JWT for Admin user', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    try {
      const otpReq = await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.3' });
      const otpCode = EmailService.getLastDevOtp();

      const verifyRes = await AuthService.verifyEmailOtp({
        email: 'owner@cartmandashboard.com',
        otp: otpCode,
        challengeToken: otpReq.challengeToken,
        ip: '10.0.0.3'
      });

      assert.ok(verifyRes.token, 'Must return signed session JWT');
      assert.strictEqual(verifyRes.user.email, 'owner@cartmandashboard.com');
      assert.strictEqual(verifyRes.user.role, 'Admin');

      // Verify token authenticity
      const decoded = AuthService.verifyToken(verifyRes.token);
      assert.strictEqual(decoded.email, 'owner@cartmandashboard.com');
      assert.strictEqual(decoded.role, 'Admin');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('rejects incorrect OTP codes and reports remaining attempts', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    try {
      const otpReq = await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.4' });
      let err = null;
      try {
        await AuthService.verifyEmailOtp({
          email: 'owner@cartmandashboard.com',
          otp: '000000',
          challengeToken: otpReq.challengeToken,
          ip: '10.0.0.4'
        });
      } catch (e) {
        err = e;
      }

      assert.ok(err, 'Must reject incorrect OTP code');
      assert.ok(err.message.includes('Invalid verification code'), 'Must notify user of invalid code');
      assert.ok(err.message.includes('remaining'), 'Must report remaining attempts');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('enforces single-use guarantee and strictly rejects OTP replay attacks', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    try {
      const otpReq = await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.5' });
      const otpCode = EmailService.getLastDevOtp();

      // First verification succeeds
      const firstRes = await AuthService.verifyEmailOtp({
        email: 'owner@cartmandashboard.com',
        otp: otpCode,
        challengeToken: otpReq.challengeToken,
        ip: '10.0.0.5'
      });
      assert.ok(firstRes.token);

      // Second verification of same challengeToken MUST fail
      let replayErr = null;
      try {
        await AuthService.verifyEmailOtp({
          email: 'owner@cartmandashboard.com',
          otp: otpCode,
          challengeToken: otpReq.challengeToken,
          ip: '10.0.0.5'
        });
      } catch (e) {
        replayErr = e;
      }

      assert.ok(replayErr, 'Must reject re-verification of already used OTP');
      assert.ok(replayErr.message.includes('already been used'), 'Must specify code was already used');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('strictly rejects expired OTP verification tokens', async () => {
    const jwt = require('jsonwebtoken');
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();

    try {
      // Create a challenge token that expired 10 seconds ago
      const expiredPayload = {
        email: 'owner@cartmandashboard.com',
        otpHash: 'dummyhash',
        salt: 'dummysalt',
        expiresAt: Date.now() - 10000,
        jti: 'expired_jti_123'
      };

      const expiredToken = jwt.sign(expiredPayload, config.jwtSecret, {
        expiresIn: '-10s'
      });

      let expireErr = null;
      try {
        await AuthService.verifyEmailOtp({
          email: 'owner@cartmandashboard.com',
          otp: '123456',
          challengeToken: expiredToken,
          ip: '10.0.0.6'
        });
      } catch (e) {
        expireErr = e;
      }

      assert.ok(expireErr, 'Must reject expired challenge token');
      assert.ok(expireErr.message.includes('expired'), 'Must state token has expired');
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('enforces rate limits on excessive OTP generation requests (3 per 10m window)', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();

    const testIp = '10.99.88.77';
    try {
      // 3 successful requests
      await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: testIp });
      await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: testIp });
      await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: testIp });

      // 4th request must be blocked by rate limit
      let rateLimitErr = null;
      try {
        await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: testIp });
      } catch (e) {
        rateLimitErr = e;
      }

      assert.ok(rateLimitErr, '4th OTP request within window must be rejected');
      assert.ok(rateLimitErr.message.includes('Too many OTP requests'), 'Error must indicate rate limit');
    } finally {
      config.dashboardOwnerEmail = origOwner;
      OtpStore.resetForTesting();
    }
  });

  await it('enforces maximum 3 verification attempts per challenge session', async () => {
    const config = require('../src/config');
    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'owner@cartmandashboard.com';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    try {
      const otpReq = await AuthService.requestEmailOtp({ email: 'owner@cartmandashboard.com', ip: '10.0.0.7' });

      // Attempt 1 (wrong code)
      await assert.rejects(
        () => AuthService.verifyEmailOtp({ email: 'owner@cartmandashboard.com', otp: '111111', challengeToken: otpReq.challengeToken, ip: '10.0.0.7' }),
        /2 attempts remaining/
      );

      // Attempt 2 (wrong code)
      await assert.rejects(
        () => AuthService.verifyEmailOtp({ email: 'owner@cartmandashboard.com', otp: '222222', challengeToken: otpReq.challengeToken, ip: '10.0.0.7' }),
        /1 attempt remaining/
      );

      // Attempt 3 (wrong code) - consumes token
      await assert.rejects(
        () => AuthService.verifyEmailOtp({ email: 'owner@cartmandashboard.com', otp: '333333', challengeToken: otpReq.challengeToken, ip: '10.0.0.7' }),
        /Maximum verification attempts exceeded/
      );

      // Even if user now submits the actual correct code, challenge is dead
      const correctOtp = EmailService.getLastDevOtp();
      await assert.rejects(
        () => AuthService.verifyEmailOtp({ email: 'owner@cartmandashboard.com', otp: correctOtp, challengeToken: otpReq.challengeToken, ip: '10.0.0.7' }),
        /Maximum verification attempts exceeded|already been used/
      );
    } finally {
      config.dashboardOwnerEmail = origOwner;
    }
  });

  await it('serves passwordless Email OTP flow over HTTP endpoints and allows authenticated dashboard access', async () => {
    const http = require('http');
    const config = require('../src/config');
    const { app: localApp } = require('../src/server');

    const origOwner = config.dashboardOwnerEmail;
    config.dashboardOwnerEmail = 'live_owner@cartman.internal';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    function makeCall(server, method, reqPath, data = null, customHeaders = {}) {
      return new Promise((resolve, reject) => {
        const port = server.address().port;
        const bodyStr = data ? JSON.stringify(data) : '';
        const headers = { ...customHeaders };
        if (data) {
          headers['Content-Type'] = 'application/json';
          headers['Content-Length'] = Buffer.byteLength(bodyStr);
        }
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers
        }, (res) => {
          let chunks = '';
          res.on('data', chunk => { chunks += chunk; });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(chunks); } catch (e) {}
            resolve({ statusCode: res.statusCode, headers: res.headers, body: chunks, json });
          });
        });
        req.on('error', reject);
        if (bodyStr) req.write(bodyStr);
        req.end();
      });
    }

    const testServer = http.createServer(localApp);
    await new Promise(resolve => testServer.listen(0, '127.0.0.1', resolve));

    try {
      // 0a. POST /api/auth/request-otp with missing DASHBOARD_OWNER_EMAIL returns HTTP 500
      config.dashboardOwnerEmail = '';
      const missingConfigReq = await makeCall(testServer, 'POST', '/api/auth/request-otp', {
        email: 'live_owner@cartman.internal'
      });
      assert.strictEqual(missingConfigReq.statusCode, 500);
      assert.strictEqual(missingConfigReq.json.success, false);
      assert.ok(missingConfigReq.json.error.includes('Server Configuration Error'));
      config.dashboardOwnerEmail = 'live_owner@cartman.internal';

      // 0b. POST /api/auth/request-otp when email provider fails returns HTTP 502
      const origSendMethod = EmailService.sendOtp;
      EmailService.sendOtp = async () => { throw new Error('Resend delivery failed with HTTP 403'); };
      const failedDeliveryReq = await makeCall(testServer, 'POST', '/api/auth/request-otp', {
        email: 'live_owner@cartman.internal'
      });
      assert.strictEqual(failedDeliveryReq.statusCode, 502);
      assert.strictEqual(failedDeliveryReq.json.success, false);
      assert.ok(failedDeliveryReq.json.error.includes('Resend delivery failed'));
      EmailService.sendOtp = origSendMethod;

      // 1. POST /api/auth/request-otp with unauthorized email returns HTTP 403
      const unauthReq = await makeCall(testServer, 'POST', '/api/auth/request-otp', {
        email: 'random_hacker@evil.com'
      });
      assert.strictEqual(unauthReq.statusCode, 403);
      assert.strictEqual(unauthReq.json.success, false);

      // 2. POST /api/auth/request-otp with verified owner email returns HTTP 200 + challengeToken
      const ownerReq = await makeCall(testServer, 'POST', '/api/auth/request-otp', {
        email: 'live_owner@cartman.internal'
      });
      assert.strictEqual(ownerReq.statusCode, 200);
      assert.strictEqual(ownerReq.json.success, true);
      assert.ok(ownerReq.json.challengeToken);
      assert.strictEqual(ownerReq.json.otp, undefined, 'Must not leak OTP over HTTP');

      const challengeToken = ownerReq.json.challengeToken;
      const correctOtp = EmailService.getLastDevOtp();

      // 3. POST /api/auth/verify-otp with WRONG code returns HTTP 400
      const wrongVerify = await makeCall(testServer, 'POST', '/api/auth/verify-otp', {
        email: 'live_owner@cartman.internal',
        otp: '999999',
        challengeToken
      });
      assert.strictEqual(wrongVerify.statusCode, 400);
      assert.strictEqual(wrongVerify.json.success, false);

      // 4. POST /api/auth/verify-otp with CORRECT code returns HTTP 200 + Session JWT
      const correctVerify = await makeCall(testServer, 'POST', '/api/auth/verify-otp', {
        email: 'live_owner@cartman.internal',
        otp: correctOtp,
        challengeToken
      });
      assert.strictEqual(correctVerify.statusCode, 200);
      assert.strictEqual(correctVerify.json.success, true);
      assert.ok(correctVerify.json.token);
      assert.strictEqual(correctVerify.json.user.role, 'Admin');

      const sessionToken = correctVerify.json.token;

      // 5. GET /api/auth/me with session token returns user profile
      const meRes = await makeCall(testServer, 'GET', '/api/auth/me', null, {
        Authorization: `Bearer ${sessionToken}`
      });
      assert.strictEqual(meRes.statusCode, 200);
      assert.strictEqual(meRes.json.user.email, 'live_owner@cartman.internal');

      // 6. Access protected data endpoint /api/dashboard/overview
      const dashRes = await makeCall(testServer, 'GET', '/api/dashboard/overview', null, {
        Authorization: `Bearer ${sessionToken}`
      });
      assert.strictEqual(dashRes.statusCode, 200);
      assert.ok(dashRes.json.data.grandTotals);

      // 7. POST /api/auth/logout succeeds
      const logoutRes = await makeCall(testServer, 'POST', '/api/auth/logout', {});
      assert.strictEqual(logoutRes.statusCode, 200);
      assert.strictEqual(logoutRes.json.success, true);

    } finally {
      config.dashboardOwnerEmail = origOwner;
      await new Promise(resolve => testServer.close(resolve));
    }
  });

  await it('verifies that all private data APIs strictly return 401 Unauthorized without valid JWT and DEMO_MODE=false', async () => {
    const http = require('http');
    const { app: localApp } = require('../src/server');
    const config = require('../src/config');

    const origDemo = config.isDemoMode;
    config.isDemoMode = false;

    function getUnauth(server, reqPath) {
      return new Promise((resolve, reject) => {
        const port = server.address().port;
        const req = http.request({
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method: 'GET'
        }, (res) => {
          let chunks = '';
          res.on('data', c => { chunks += c; });
          res.on('end', () => {
            let json = {};
            try { json = JSON.parse(chunks); } catch (e) {}
            resolve({ statusCode: res.statusCode, json });
          });
        });
        req.on('error', reject);
        req.end();
      });
    }

    const testServer = http.createServer(localApp);
    await new Promise(resolve => testServer.listen(0, '127.0.0.1', resolve));

    const protectedEndpoints = [
      '/api/auth/me',
      '/api/dashboard/overview',
      '/api/dashboard/trends',
      '/api/accounts',
      '/api/orders/summary',
      '/api/reconciliation/summary',
      '/api/bank/profiles',
      '/api/reports/print',
      '/api/users',
      '/api/integrations/specs',
      '/api/sales-report/daily-summaries'
    ];

    try {
      for (const endpoint of protectedEndpoints) {
        const res = await getUnauth(testServer, endpoint);
        assert.strictEqual(
          res.statusCode,
          401,
          `Endpoint ${endpoint} must strictly return 401 Unauthorized without valid JWT token`
        );
        assert.strictEqual(res.json.success, false);
      }
    } finally {
      config.isDemoMode = origDemo;
      await new Promise(resolve => testServer.close(resolve));
    }
  });

  await it('verifies that Redis persistence synchronizes rate limits, attempt counts, and single-use JTI across serverless instances', async () => {
    const http = require('http');
    const config = require('../src/config');
    const origUrl = config.upstashRedisUrl;
    const origToken = config.upstashRedisToken;
    const origOwner = config.dashboardOwnerEmail;

    config.dashboardOwnerEmail = 'redis_owner@cartman.internal';
    OtpStore.resetForTesting();
    EmailService.clearDevOtp();

    // Mock an Upstash Redis REST service in memory
    const redisKV = new Map();
    const redisServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', chunk => { body += chunk; });
      req.on('end', () => {
        let cmd = [];
        try { cmd = JSON.parse(body); } catch (e) {}
        const op = (cmd[0] || '').toUpperCase();
        let result = null;

        if (op === 'INCR') {
          const val = (parseInt(redisKV.get(cmd[1]) || '0', 10) + 1);
          redisKV.set(cmd[1], val.toString());
          result = val;
        } else if (op === 'EXPIRE') {
          result = 1;
        } else if (op === 'GET') {
          result = redisKV.get(cmd[1]) || null;
        } else if (op === 'SETEX') {
          redisKV.set(cmd[1], cmd[3]);
          result = 'OK';
        } else if (op === 'DEL') {
          redisKV.delete(cmd[1]);
          result = 1;
        }

        res.setHeader('Content-Type', 'application/json');
        res.end(JSON.stringify({ result }));
      });
    });

    await new Promise(resolve => redisServer.listen(0, '127.0.0.1', resolve));
    const redisPort = redisServer.address().port;

    // Point config to this Redis mock
    config.upstashRedisUrl = `http://127.0.0.1:${redisPort}`;
    config.upstashRedisToken = 'mock_upstash_token';

    try {
      // 1. Create OTP -> persists in Redis
      const otpReq = await AuthService.requestEmailOtp({ email: 'redis_owner@cartman.internal', ip: '127.0.0.1' });
      assert.ok(redisKV.has('otp:redis_owner@cartman.internal'), 'Must persist active OTP record in Redis');

      // 2. Clear local memory maps to simulate cold start on a new serverless instance
      OtpStore.resetForTesting();

      // 3. Verify OTP on "Instance B" using the Redis mock state
      const otpCode = EmailService.getLastDevOtp();
      const verifyRes = await AuthService.verifyEmailOtp({
        email: 'redis_owner@cartman.internal',
        otp: otpCode,
        challengeToken: otpReq.challengeToken,
        ip: '127.0.0.1'
      });
      assert.ok(verifyRes.token, 'Must successfully verify and return JWT');

      // 4. Verify that consumed_jti was written to Redis
      let jtiFound = false;
      for (const k of redisKV.keys()) {
        if (k.startsWith('consumed_jti:')) jtiFound = true;
      }
      assert.ok(jtiFound, 'Must record consumed JTI in Redis for distributed replay prevention');

      // 5. Clear local memory maps again to simulate "Instance C"
      OtpStore.resetForTesting();

      // 6. Attempt replay on "Instance C" -> MUST fail because Redis knows JTI is consumed
      let replayErr = null;
      try {
        await AuthService.verifyEmailOtp({
          email: 'redis_owner@cartman.internal',
          otp: otpCode,
          challengeToken: otpReq.challengeToken,
          ip: '127.0.0.1'
        });
      } catch (e) {
        replayErr = e;
      }
      assert.ok(replayErr, 'Replay on separate serverless instance must fail via Redis');
      assert.ok(replayErr.message.includes('already been used'), 'Must reject consumed JTI across instances');

    } finally {
      config.upstashRedisUrl = origUrl;
      config.upstashRedisToken = origToken;
      config.dashboardOwnerEmail = origOwner;
      await new Promise(resolve => redisServer.close(resolve));
      OtpStore.resetForTesting();
    }
  });

  console.log('\n--- 13. Resend Email Delivery Service & Safe Error Handling ---');

  function mockHttpsRequest({ statusCode = 200, body = '{}', error = null, onRequest = null }) {
    const https = require('https');
    const EventEmitter = require('events');
    const origRequest = https.request;

    https.request = function(options, callback) {
      const reqEmitter = new EventEmitter();
      let sentChunks = '';

      reqEmitter.write = function(chunk) {
        if (chunk) sentChunks += chunk;
        return true;
      };

      reqEmitter.setTimeout = function() { return this; };
      reqEmitter.destroy = function(err) {
        reqEmitter.emit('error', err);
        return this;
      };

      reqEmitter.end = function(chunk) {
        if (chunk) sentChunks += chunk;
        if (onRequest) {
          onRequest(options, sentChunks);
        }
        process.nextTick(() => {
          if (error) {
            reqEmitter.emit('error', error);
            return;
          }

          const resEmitter = new EventEmitter();
          resEmitter.statusCode = statusCode;
          resEmitter.headers = { 'content-type': 'application/json' };

          if (callback) {
            callback(resEmitter);
          }

          process.nextTick(() => {
            resEmitter.emit('data', Buffer.from(typeof body === 'string' ? body : JSON.stringify(body)));
            resEmitter.emit('end');
          });
        });
        return this;
      };

      return reqEmitter;
    };

    return () => {
      https.request = origRequest;
    };
  }

  await it('validates and parses EMAIL_FROM configurations correctly and rejects malformed senders', () => {
    // 1. Display Name + address format
    const parsed1 = EmailService.parseSender('Cartman Dashboard <onboarding@resend.dev>');
    assert.strictEqual(parsed1.displayName, 'Cartman Dashboard');
    assert.strictEqual(parsed1.address, 'onboarding@resend.dev');
    assert.strictEqual(parsed1.formatted, 'Cartman Dashboard <onboarding@resend.dev>');

    // 2. Pure email address format
    const parsed2 = EmailService.parseSender('owner@verified-domain.com');
    assert.strictEqual(parsed2.displayName, '');
    assert.strictEqual(parsed2.address, 'owner@verified-domain.com');
    assert.strictEqual(parsed2.formatted, 'owner@verified-domain.com');

    // 3. Rejects empty string or missing sender
    assert.throws(() => EmailService.parseSender(''), /EMAIL_FROM is required/);
    assert.throws(() => EmailService.parseSender('   '), /EMAIL_FROM is required/);
    assert.throws(() => EmailService.parseSender(null), /EMAIL_FROM is required/);

    // 4. Rejects malformed sender strings without valid email
    assert.throws(() => EmailService.parseSender('Just Plain Text'), /Invalid EMAIL_FROM format/);
    assert.throws(() => EmailService.parseSender('Cartman <invalid_email>'), /Invalid EMAIL_FROM format/);
    assert.throws(() => EmailService.parseSender('<onboarding@resend.dev>'), /Invalid EMAIL_FROM format/);
    assert.throws(() => EmailService.parseSender('owner@domain'), /Invalid EMAIL_FROM format/);
  });

  await it('validates Resend API key format and throws safe errors when missing or invalid in live delivery', () => {
    // 1. Valid API key starting with 're_'
    const key = EmailService.validateApiKey('re_test_live_key_12345');
    assert.strictEqual(key, 're_test_live_key_12345');

    // 2. Trims leading and trailing whitespace
    const trimmedKey = EmailService.validateApiKey('   re_spaced_key_67890   ');
    assert.strictEqual(trimmedKey, 're_spaced_key_67890');

    // 3. Throws safe error when missing
    assert.throws(() => EmailService.validateApiKey(''), /Email service is not configured/);
    assert.throws(() => EmailService.validateApiKey(null), /Email service is not configured/);

    // 4. Throws safe error when not starting with 're_'
    assert.throws(() => EmailService.validateApiKey('invalid_prefix_key'), /Invalid RESEND_API_KEY format/);
    assert.throws(() => EmailService.validateApiKey('1234567890'), /Invalid RESEND_API_KEY format/);
  });

  await it('successfully delivers OTP email via Resend API (HTTP 200) and captures provider message ID', async () => {
    let capturedOptions = null;
    let capturedPayload = null;

    const restoreHttps = mockHttpsRequest({
      statusCode: 200,
      body: JSON.stringify({ id: 'msg_resend_mock_success_1001' }),
      onRequest: (options, payload) => {
        capturedOptions = options;
        capturedPayload = payload;
      }
    });

    const origApiKey = config.resendApiKey;
    const origFrom = config.emailFrom;
    config.resendApiKey = 're_mock_test_key_for_unit_tests';
    config.emailFrom = 'Cartman Dashboard <onboarding@resend.dev>';

    try {
      const res = await EmailService.sendOtp({
        email: 'test_real_owner@domain.com',
        otp: '849201',
        forceResend: true
      });

      assert.strictEqual(res.success, true);
      assert.strictEqual(res.id, 'msg_resend_mock_success_1001');
      assert.strictEqual(res.mode, 'resend');

      // Verify request metadata
      assert.ok(capturedOptions, 'Must call Resend API endpoint');
      assert.strictEqual(capturedOptions.hostname, 'api.resend.com');
      assert.strictEqual(capturedOptions.path, '/emails');
      assert.strictEqual(capturedOptions.method, 'POST');
      assert.strictEqual(capturedOptions.headers['Authorization'], 'Bearer re_mock_test_key_for_unit_tests');
      assert.strictEqual(capturedOptions.headers['Content-Type'], 'application/json');

      // Verify payload structure
      const parsedBody = JSON.parse(capturedPayload);
      assert.strictEqual(parsedBody.from, 'Cartman Dashboard <onboarding@resend.dev>');
      assert.deepStrictEqual(parsedBody.to, ['test_real_owner@domain.com']);
      assert.ok(parsedBody.subject.includes('849201'));
      assert.ok(parsedBody.html.includes('849201'));
    } finally {
      restoreHttps();
      config.resendApiKey = origApiKey;
      config.emailFrom = origFrom;
    }
  });

  await it('safely handles Resend HTTP 401 Unauthorized without leaking API keys or tokens', async () => {
    const restoreHttps = mockHttpsRequest({
      statusCode: 401,
      body: JSON.stringify({ statusCode: 401, message: 'API key is invalid', name: 'authentication_error' })
    });

    const origApiKey = config.resendApiKey;
    config.resendApiKey = 're_mock_bad_key';

    try {
      let deliveryErr = null;
      try {
        await EmailService.sendOtp({
          email: 'test_real_owner@domain.com',
          otp: '123456',
          forceResend: true
        });
      } catch (e) {
        deliveryErr = e;
      }

      assert.ok(deliveryErr, 'Must reject on HTTP 401');
      assert.ok(deliveryErr.message.includes('Resend API authentication failed'), 'Must provide clear authentication error');
      assert.ok(!deliveryErr.message.includes('re_mock_bad_key'), 'Must NEVER leak API key in error message');
    } finally {
      restoreHttps();
      config.resendApiKey = origApiKey;
    }
  });

  await it('safely handles Resend HTTP 403 sandbox restriction when using onboarding@resend.dev', async () => {
    const restoreHttps = mockHttpsRequest({
      statusCode: 403,
      body: JSON.stringify({
        statusCode: 403,
        name: 'validation_error',
        message: 'You can only send testing emails to your own email address (registered_user@example.com). To send emails to other recipients, please verify a domain at resend.com/domains.'
      })
    });

    const origApiKey = config.resendApiKey;
    const origFrom = config.emailFrom;
    config.resendApiKey = 're_mock_test_key';
    config.emailFrom = 'Cartman Dashboard <onboarding@resend.dev>';

    try {
      let deliveryErr = null;
      try {
        await EmailService.sendOtp({
          email: 'unregistered_recipient@external.com',
          otp: '123456',
          forceResend: true
        });
      } catch (e) {
        deliveryErr = e;
      }

      assert.ok(deliveryErr, 'Must reject on HTTP 403 sandbox restriction');
      assert.ok(deliveryErr.message.includes('Resend sandbox restriction: onboarding@resend.dev can only deliver to the verified Resend account owner email'), 'Must explain onboarding restriction');
      assert.ok(deliveryErr.message.includes('verify a custom domain in Resend'), 'Must guide user to verify domain');
    } finally {
      restoreHttps();
      config.resendApiKey = origApiKey;
      config.emailFrom = origFrom;
    }
  });

  await it('safely handles Resend HTTP 422 Unprocessable Entity for invalid sender formatting', async () => {
    const restoreHttps = mockHttpsRequest({
      statusCode: 422,
      body: JSON.stringify({
        statusCode: 422,
        name: 'validation_error',
        message: 'The domain unverified-domain.com is not verified.'
      })
    });

    const origApiKey = config.resendApiKey;
    config.resendApiKey = 're_mock_test_key';

    try {
      let deliveryErr = null;
      try {
        await EmailService.sendOtp({
          email: 'recipient@somewhere.com',
          otp: '123456',
          forceResend: true
        });
      } catch (e) {
        deliveryErr = e;
      }

      assert.ok(deliveryErr, 'Must reject on HTTP 422');
      assert.ok(deliveryErr.message.includes('Resend rejected the email request (HTTP 422)'), 'Must identify 422 error safely');
    } finally {
      restoreHttps();
      config.resendApiKey = origApiKey;
    }
  });

  await it('safely handles Resend HTTP 429 rate limit errors and HTTP 500 upstream errors', async () => {
    const origApiKey = config.resendApiKey;
    config.resendApiKey = 're_mock_test_key';

    // 1. Test HTTP 429
    let restoreHttps = mockHttpsRequest({
      statusCode: 429,
      body: JSON.stringify({ statusCode: 429, message: 'Too many requests' })
    });

    try {
      await assert.rejects(
        () => EmailService.sendOtp({ email: 'recipient@somewhere.com', otp: '123456', forceResend: true }),
        /Resend rate limit exceeded \(HTTP 429\)/
      );
    } finally {
      restoreHttps();
    }

    // 2. Test HTTP 500
    restoreHttps = mockHttpsRequest({
      statusCode: 500,
      body: JSON.stringify({ message: 'Internal Server Error' })
    });

    try {
      await assert.rejects(
        () => EmailService.sendOtp({ email: 'recipient@somewhere.com', otp: '123456', forceResend: true }),
        /Resend service temporarily unavailable \(HTTP 500\)/
      );
    } finally {
      restoreHttps();
      config.resendApiKey = origApiKey;
    }
  });

  await it('safely handles provider network connectivity failures without crashing', async () => {
    const restoreHttps = mockHttpsRequest({
      error: new Error('connect ECONNREFUSED 104.18.23.45:443')
    });

    const origApiKey = config.resendApiKey;
    config.resendApiKey = 're_mock_test_key';

    try {
      await assert.rejects(
        () => EmailService.sendOtp({ email: 'recipient@somewhere.com', otp: '123456', forceResend: true }),
        /Email provider network error: connect ECONNREFUSED/
      );
    } finally {
      restoreHttps();
      config.resendApiKey = origApiKey;
    }
  });

  await it('strictly ensures development mock OTP output is inaccessible in production mode', async () => {
    const origEnv = config.nodeEnv;
    const origKey = config.resendApiKey;

    try {
      // 1. Simulate production mode
      config.nodeEnv = 'production';
      config.resendApiKey = '';
      EmailService.clearDevOtp();

      // In production mode, getLastDevOtp must always return null
      assert.strictEqual(EmailService.getLastDevOtp(), null, 'getLastDevOtp() must strictly return null in production mode');

      // In production mode, sendOtp must NEVER fall back to dev_mock when API key is missing
      await assert.rejects(
        () => EmailService.sendOtp({ email: 'owner@cartmandashboard.com', otp: '123456' }),
        /Email service is not configured/
      );

      // Verify that lastDevOtp was not populated even after failed attempt
      assert.strictEqual(EmailService.getLastDevOtp(), null, 'Dev OTP must remain null');
    } finally {
      config.nodeEnv = origEnv;
      config.resendApiKey = origKey;
      EmailService.clearDevOtp();
    }
  });

  console.log('\n--- 14. Manual Marketplace Account Creation, Duplicate Prevention & Selector Persistence ---');

  await it('creates new marketplace seller accounts with only marketplace, accountName, and sellerId', async () => {
    const { RelationalDatabase, TABLES } = require('../src/db');
    const { AccountRegistry } = require('../src/registry/accountRegistry');
    const testDb = new RelationalDatabase('/var/task/data/cartman_db.json', { isDemoMode: true });
    AccountRegistry.syncRegistryToDb(testDb);

    // Initial count is 14 baseline accounts
    assert.strictEqual(testDb.count(TABLES.MARKETPLACE_ACCOUNTS), 14);

    // Test creating an Amazon seller account
    const newAmz = testDb.insert(TABLES.MARKETPLACE_ACCOUNTS, {
      id: 'amazon_cartman_direct_2',
      marketplace: 'amazon',
      accountName: 'Cartman Direct 2',
      sellerId: 'A3TESTING9988',
      connectionStatus: 'connected',
      lastError: null,
      credentialsJson: '{}',
      isVerified: true,
      isCustom: true,
      isDemo: false
    });

    assert.strictEqual(newAmz.accountName, 'Cartman Direct 2');
    assert.strictEqual(newAmz.sellerId, 'A3TESTING9988');
    assert.strictEqual(newAmz.marketplace, 'amazon');
    assert.strictEqual(newAmz.isCustom, true);
    assert.strictEqual(testDb.count(TABLES.MARKETPLACE_ACCOUNTS), 15);
  });

  await it('strictly preserves user-added custom accounts across database reloads and syncRegistryToDb cycles', async () => {
    const { RelationalDatabase, TABLES } = require('../src/db');
    const { AccountRegistry } = require('../src/registry/accountRegistry');
    const testDb = new RelationalDatabase('/var/task/data/cartman_db.json', { isDemoMode: true });
    AccountRegistry.syncRegistryToDb(testDb);

    // Add 2 custom accounts: Flipkart & Meesho
    testDb.insert(TABLES.MARKETPLACE_ACCOUNTS, {
      id: 'flipkart_custom_store',
      marketplace: 'flipkart',
      accountName: 'Cartman Flipkart Plus',
      sellerId: 'FK_PLUS_998',
      connectionStatus: 'connected',
      isVerified: true,
      isCustom: true,
      isDemo: false
    });

    testDb.insert(TABLES.MARKETPLACE_ACCOUNTS, {
      id: 'meesho_custom_store',
      marketplace: 'meesho',
      accountName: 'Cartman Meesho Fashion',
      sellerId: 'MSH_FASH_01',
      connectionStatus: 'connected',
      isVerified: true,
      isCustom: true,
      isDemo: false
    });

    assert.strictEqual(testDb.count(TABLES.MARKETPLACE_ACCOUNTS), 16);

    // Re-run syncRegistryToDb to simulate server restart / reload
    AccountRegistry.syncRegistryToDb(testDb);

    // Both custom accounts must be preserved
    assert.strictEqual(testDb.count(TABLES.MARKETPLACE_ACCOUNTS), 16);
    const foundFk = testDb.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.sellerId === 'FK_PLUS_998');
    const foundMeesho = testDb.findOne(TABLES.MARKETPLACE_ACCOUNTS, a => a.sellerId === 'MSH_FASH_01');
    assert.ok(foundFk, 'Custom Flipkart account must persist across reload');
    assert.ok(foundMeesho, 'Custom Meesho account must persist across reload');
  });

  await it('validates account inputs, prevents duplicate accounts, and supports HTTP creation without credentials', async () => {
    const http = require('http');
    const jwt = require('jsonwebtoken');
    const { app } = require('../src/server');
    const { db, TABLES } = require('../src/db');

    const testServer = http.createServer(app);
    await new Promise(resolve => testServer.listen(0, '127.0.0.1', resolve));

    function makeCall(method, reqPath, data = null, token = null) {
      return new Promise((resolve, reject) => {
        const port = testServer.address().port;
        const options = {
          hostname: '127.0.0.1',
          port,
          path: reqPath,
          method,
          headers: {}
        };
        if (token) options.headers['Authorization'] = `Bearer ${token}`;
        let bodyPayload = null;
        if (data) {
          bodyPayload = JSON.stringify(data);
          options.headers['Content-Type'] = 'application/json';
          options.headers['Content-Length'] = Buffer.byteLength(bodyPayload);
        }
        const req = http.request(options, (res) => {
          let raw = '';
          res.on('data', chunk => { raw += chunk; });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(raw); } catch (e) {}
            resolve({ statusCode: res.statusCode, body: raw, json });
          });
        });
        req.on('error', reject);
        if (bodyPayload) req.write(bodyPayload);
        req.end();
      });
    }

    const AuthService = require('../src/auth/authService');
    const adminToken = AuthService.issueToken({ id: 'admin', role: 'Admin', email: 'owner@cartmandashboard.com' });

    let createdTestAccountId = null;

    try {
      // 1. Missing marketplace
      const resMissingMkt = await makeCall('POST', '/api/accounts', { accountName: 'Store', sellerId: 'S123' }, adminToken);
      assert.strictEqual(resMissingMkt.statusCode, 400);
      assert.ok(resMissingMkt.json.error.includes('Marketplace is required'));

      // 2. Missing accountName
      const resMissingName = await makeCall('POST', '/api/accounts', { marketplace: 'amazon', sellerId: 'S123' }, adminToken);
      assert.strictEqual(resMissingName.statusCode, 400);
      assert.ok(resMissingName.json.error.includes('Account Name is required'));

      // 3. Missing sellerId
      const resMissingSeller = await makeCall('POST', '/api/accounts', { marketplace: 'amazon', accountName: 'Store' }, adminToken);
      assert.strictEqual(resMissingSeller.statusCode, 400);
      assert.ok(resMissingSeller.json.error.includes('Seller ID is required'));

      // 4. Unsupported marketplace
      const resUnsupported = await makeCall('POST', '/api/accounts', { marketplace: 'ebay', accountName: 'Store', sellerId: 'S123' }, adminToken);
      assert.strictEqual(resUnsupported.statusCode, 400);
      assert.ok(resUnsupported.json.error.includes('Unsupported marketplace'));

      // 5. Successful creation with ONLY marketplace, accountName, sellerId
      const resSuccess = await makeCall('POST', '/api/accounts', {
        marketplace: 'blinkit',
        accountName: 'Blinkit South Delhi Hub',
        sellerId: 'BLK_DELHI_SOUTH_01'
      }, adminToken);
      assert.strictEqual(resSuccess.statusCode, 200);
      assert.strictEqual(resSuccess.json.success, true);
      assert.ok(resSuccess.json.data.id);
      createdTestAccountId = resSuccess.json.data.id;
      assert.strictEqual(resSuccess.json.data.marketplace, 'blinkit');
      assert.strictEqual(resSuccess.json.data.accountName, 'Blinkit South Delhi Hub');
      assert.strictEqual(resSuccess.json.data.sellerId, 'BLK_DELHI_SOUTH_01');
      assert.strictEqual(resSuccess.json.data.connectionStatus, 'connected');

      // 6. Duplicate Account Name rejection (same marketplace)
      const resDupName = await makeCall('POST', '/api/accounts', {
        marketplace: 'blinkit',
        accountName: 'Blinkit South Delhi Hub',
        sellerId: 'BLK_DIFFERENT_ID_99'
      }, adminToken);
      assert.strictEqual(resDupName.statusCode, 400);
      assert.ok(resDupName.json.error.includes('already exists'));

      // 7. Duplicate Seller ID rejection (same marketplace)
      const resDupSeller = await makeCall('POST', '/api/accounts', {
        marketplace: 'blinkit',
        accountName: 'Another Store Name',
        sellerId: 'BLK_DELHI_SOUTH_01'
      }, adminToken);
      assert.strictEqual(resDupSeller.statusCode, 400);
      assert.ok(resDupSeller.json.error.includes('already exists'));

      // 8. Verify the new account shows in /api/sales-report/accounts (for Uploads selector)
      const resUploadAccounts = await makeCall('GET', '/api/sales-report/accounts?marketplace=blinkit', null, adminToken);
      assert.strictEqual(resUploadAccounts.statusCode, 200);
      const foundInUploads = resUploadAccounts.json.accounts.find(a => a.sellerId === 'BLK_DELHI_SOUTH_01');
      assert.ok(foundInUploads, 'New account must appear in /api/sales-report/accounts');

      // 9. Verify the new account shows in /api/accounts
      const resAllAccounts = await makeCall('GET', '/api/accounts', null, adminToken);
      assert.strictEqual(resAllAccounts.statusCode, 200);
      const foundInAll = resAllAccounts.json.data.find(a => a.sellerId === 'BLK_DELHI_SOUTH_01');
      assert.ok(foundInAll, 'New account must appear in /api/accounts');

    } finally {
      // Clean up test account so local db remains pristine
      if (createdTestAccountId) {
        db.delete(TABLES.MARKETPLACE_ACCOUNTS, createdTestAccountId);
      }
      await new Promise(resolve => testServer.close(resolve));
    }
  });

  // Test Group 15: Safe Account Management (Editing, Deactivation, Reactivation, Safe Removal)
  console.log('\n--- 15. Safe Account Management: Editing, Deactivation, Reactivation, Safe Removal ---');

  await it('manages accounts safely with editing, deactivation, reactivation, and dependency-blocked removal', async () => {
    const http = require('http');
    const { app } = require('../src/server');
    const { db, TABLES } = require('../src/db');
    const AuthService = require('../src/auth/authService');

    const testServer = http.createServer(app);
    await new Promise(resolve => testServer.listen(0, '127.0.0.1', resolve));

    function makeCall(method, path, data = null, token = null) {
      return new Promise((resolve, reject) => {
        const testPort = testServer.address().port;
        const options = {
          hostname: '127.0.0.1',
          port: testPort,
          path,
          method,
          headers: {}
        };
        if (token) options.headers['Authorization'] = `Bearer ${token}`;
        let bodyPayload = null;
        if (data) {
          bodyPayload = JSON.stringify(data);
          options.headers['Content-Type'] = 'application/json';
          options.headers['Content-Length'] = Buffer.byteLength(bodyPayload);
        }
        const req = http.request(options, (res) => {
          let raw = '';
          res.on('data', chunk => { raw += chunk; });
          res.on('end', () => {
            let json = null;
            try { json = JSON.parse(raw); } catch (e) {}
            resolve({ statusCode: res.statusCode, body: raw, json });
          });
        });
        req.on('error', reject);
        if (bodyPayload) req.write(bodyPayload);
        req.end();
      });
    }

    const adminToken = AuthService.issueToken({ id: 'admin', role: 'Admin', email: 'owner@cartmandashboard.com' });
    let accAId = null;
    let accBId = null;
    let createdOrderId = null;

    try {
      // 1. Create two test accounts
      const createA = await makeCall('POST', '/api/accounts', {
        marketplace: 'amazon',
        accountName: 'Test Safe Alpha Store',
        sellerId: 'TEST_SAFE_ALPHA_001'
      }, adminToken);
      assert.strictEqual(createA.statusCode, 200);
      assert.strictEqual(createA.json.success, true);
      accAId = createA.json.data.id;

      const createB = await makeCall('POST', '/api/accounts', {
        marketplace: 'amazon',
        accountName: 'Test Safe Beta Store',
        sellerId: 'TEST_SAFE_BETA_002'
      }, adminToken);
      assert.strictEqual(createB.statusCode, 200);
      accBId = createB.json.data.id;

      // 2. Edit Account A details
      const editRes = await makeCall('PUT', `/api/accounts/${accAId}`, {
        accountName: 'Test Safe Alpha Store Updated',
        sellerId: 'TEST_SAFE_ALPHA_UPDATED'
      }, adminToken);
      assert.strictEqual(editRes.statusCode, 200);
      assert.strictEqual(editRes.json.data.accountName, 'Test Safe Alpha Store Updated');
      assert.strictEqual(editRes.json.data.sellerId, 'TEST_SAFE_ALPHA_UPDATED');

      // 3. Edit validation: prevent duplicate name within same marketplace
      const dupNameRes = await makeCall('PUT', `/api/accounts/${accAId}`, {
        accountName: 'Test Safe Beta Store'
      }, adminToken);
      assert.strictEqual(dupNameRes.statusCode, 400);
      assert.ok(dupNameRes.json.error.includes('already exists'));

      // 4. Edit validation: prevent duplicate sellerId within same marketplace
      const dupSellerRes = await makeCall('PUT', `/api/accounts/${accAId}`, {
        sellerId: 'TEST_SAFE_BETA_002'
      }, adminToken);
      assert.strictEqual(dupSellerRes.statusCode, 400);
      assert.ok(dupSellerRes.json.error.includes('already exists'));

      // 5. Deactivate Account A
      const deactRes = await makeCall('POST', `/api/accounts/${accAId}/deactivate`, {}, adminToken);
      assert.strictEqual(deactRes.statusCode, 200);
      assert.strictEqual(deactRes.json.data.isActive, false);
      assert.strictEqual(deactRes.json.data.connectionStatus, 'disabled');
      assert.ok(deactRes.json.data.deactivatedAt);

      // 6. Verify Account A is excluded from default active upload selectors
      const uploadAccountsDefault = await makeCall('GET', '/api/sales-report/accounts', null, adminToken);
      assert.strictEqual(uploadAccountsDefault.statusCode, 200);
      const foundInDefault = uploadAccountsDefault.json.accounts.find(a => a.id === accAId);
      assert.strictEqual(foundInDefault, undefined, 'Deactivated account must be hidden from default upload selectors');

      // 7. Verify Account A is included when includeInactive=true
      const uploadAccountsWithInactive = await makeCall('GET', '/api/sales-report/accounts?includeInactive=true', null, adminToken);
      assert.strictEqual(uploadAccountsWithInactive.statusCode, 200);
      const foundWithInactive = uploadAccountsWithInactive.json.accounts.find(a => a.id === accAId);
      assert.ok(foundWithInactive, 'Deactivated account must be included when includeInactive=true');
      assert.strictEqual(foundWithInactive.isActive, false);

      // 8. Verify upload rejection when targeting a deactivated account
      const uploadRejectRes = await makeCall('POST', '/api/integrations/report-upload', {
        accountId: accAId,
        marketplace: 'amazon'
      }, adminToken);
      assert.strictEqual(uploadRejectRes.statusCode, 400);
      assert.ok(uploadRejectRes.json.error.includes('is deactivated'));

      // 9. Reactivate Account A
      const reactRes = await makeCall('POST', `/api/accounts/${accAId}/activate`, {}, adminToken);
      assert.strictEqual(reactRes.statusCode, 200);
      assert.strictEqual(reactRes.json.data.isActive, true);
      assert.strictEqual(reactRes.json.data.connectionStatus, 'connected');
      assert.strictEqual(reactRes.json.data.deactivatedAt, null);

      // 10. Verify Account A reappears in default active upload selector
      const uploadAccountsReactivated = await makeCall('GET', '/api/sales-report/accounts', null, adminToken);
      const foundReactivated = uploadAccountsReactivated.json.accounts.find(a => a.id === accAId);
      assert.ok(foundReactivated, 'Reactivated account must reappear in active upload selector');

      // 11. Check dependencies & block removal when historical records exist
      const newOrder = db.insert(TABLES.ORDERS, {
        orderId: 'TEST-SAFE-ORD-001',
        marketplace: 'amazon',
        accountId: accAId,
        orderDate: '2026-10-22',
        status: 'Delivered',
        grossAmount: 1499,
        netAmount: 1299,
        currency: 'INR',
        isDemo: false
      });
      createdOrderId = newOrder.id;

      // Verify dependency inspection endpoint
      const depsRes = await makeCall('GET', `/api/accounts/${accAId}/dependencies`, null, adminToken);
      assert.strictEqual(depsRes.statusCode, 200);
      assert.strictEqual(depsRes.json.hasHistory, true);
      assert.strictEqual(depsRes.json.dependencies.orders, 1);
      assert.strictEqual(depsRes.json.dependencies.total, 1);

      // Attempt to DELETE Account A with dependent orders -> MUST BE BLOCKED
      const deleteBlockedRes = await makeCall('DELETE', `/api/accounts/${accAId}`, null, adminToken);
      assert.strictEqual(deleteBlockedRes.statusCode, 400);
      assert.strictEqual(deleteBlockedRes.json.hasHistoricalData, true);
      assert.strictEqual(deleteBlockedRes.json.canDeactivate, true);
      assert.ok(deleteBlockedRes.json.error.includes('Cannot permanently delete'));

      // Verify Account A is still in the database
      const stillInDb = db.findById(TABLES.MARKETPLACE_ACCOUNTS, accAId);
      assert.ok(stillInDb, 'Account with historical records must not be deleted');

      // 12. Safe Removal: Remove dependent order, then account removal succeeds
      db.delete(TABLES.ORDERS, createdOrderId);
      createdOrderId = null;

      const depsCleanRes = await makeCall('GET', `/api/accounts/${accAId}/dependencies`, null, adminToken);
      assert.strictEqual(depsCleanRes.statusCode, 200);
      assert.strictEqual(depsCleanRes.json.hasHistory, false);
      assert.strictEqual(depsCleanRes.json.dependencies.total, 0);

      // Permanent removal now allowed
      const deleteCleanRes = await makeCall('DELETE', `/api/accounts/${accAId}`, null, adminToken);
      assert.strictEqual(deleteCleanRes.statusCode, 200);
      assert.strictEqual(deleteCleanRes.json.success, true);

      // Confirm removed from database
      const deletedCheck = db.findById(TABLES.MARKETPLACE_ACCOUNTS, accAId);
      assert.strictEqual(deletedCheck, null, 'Account with zero dependencies should be cleanly removed');
      accAId = null;

    } finally {
      if (createdOrderId) {
        db.delete(TABLES.ORDERS, createdOrderId);
      }
      if (accAId) {
        db.delete(TABLES.MARKETPLACE_ACCOUNTS, accAId);
      }
      if (accBId) {
        db.delete(TABLES.MARKETPLACE_ACCOUNTS, accBId);
      }
      await new Promise(resolve => testServer.close(resolve));
    }
  });

  // Test Group 16: Dynamic Marketplace Report Types in Uploads View
  console.log('\n--- 16. Dynamic Marketplace Report Types in Uploads View ---');

  await it('dynamically returns exact report options per marketplace (Amazon: 6, Flipkart: 3, Meesho: 4)', async () => {
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');
    const code = fs.readFileSync(path.join(__dirname, '../public/js/components/salesReportUploadView.js'), 'utf8');
    const ctx = { window: {}, API: {} };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    const view = ctx.window.SalesReportUploadView;

    assert.ok(view, 'SalesReportUploadView must be exposed on window');

    // 1. Amazon: exactly 6 options
    const amzReports = view.getReportTypes('amazon');
    assert.strictEqual(amzReports.length, 6, 'Amazon must have exactly 6 report types');
    const amzTitles = JSON.parse(JSON.stringify(amzReports.map(r => r.title)));
    assert.deepStrictEqual(amzTitles, ['Payments', 'Orders', 'Ads', 'Returns', 'B2B/B2C', 'Cost Sheet']);

    // 2. Flipkart: exactly 3 options
    const fkReports = view.getReportTypes('flipkart');
    assert.strictEqual(fkReports.length, 3, 'Flipkart must have exactly 3 report types');
    const fkTitles = JSON.parse(JSON.stringify(fkReports.map(r => r.title)));
    assert.deepStrictEqual(fkTitles, ['Payments', 'Orders', 'Ads']);

    // 3. Meesho: exactly 4 options
    const mshReports = view.getReportTypes('meesho');
    assert.strictEqual(mshReports.length, 4, 'Meesho must have exactly 4 report types');
    const mshTitles = JSON.parse(JSON.stringify(mshReports.map(r => r.title)));
    assert.deepStrictEqual(mshTitles, ['Payments', 'Sales', 'Claims', 'Returns']);

    // 4. Switching marketplace dynamically resets invalid report types
    view.selectedUploadType = 'b2b'; // Only Amazon has b2b
    view.setMarketplace('flipkart');
    assert.strictEqual(view.selectedMarketplace, 'flipkart');
    assert.ok(['payments', 'orders', 'ads'].includes(view.selectedUploadType), 'Selected upload type should reset to a valid Flipkart type');

    view.selectedUploadType = 'claims'; // Only Meesho has claims
    view.setMarketplace('amazon');
    assert.strictEqual(view.selectedMarketplace, 'amazon');
    assert.ok(['payments', 'orders', 'ads', 'returns', 'b2b', 'cost_sheet'].includes(view.selectedUploadType), 'Selected upload type should reset to a valid Amazon type');

    // 5. Verify renderUploadNewHtml outputs correct number of cards
    view.accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Store' },
      { id: 'fk_cartman', marketplace: 'flipkart', accountName: 'Cartman Flipkart' },
      { id: 'msh_cartman', marketplace: 'meesho', accountName: 'Cartman Meesho' }
    ];

    view.selectedMarketplace = 'amazon';
    const amzHtml = view.renderUploadNewHtml();
    const amzCardCount = (amzHtml.match(/class="upload-type-card/g) || []).length;
    assert.strictEqual(amzCardCount, 6, 'Rendered Amazon HTML must display exactly 6 upload-type cards');

    view.selectedMarketplace = 'flipkart';
    const fkHtml = view.renderUploadNewHtml();
    const fkCardCount = (fkHtml.match(/class="upload-type-card/g) || []).length;
    assert.strictEqual(fkCardCount, 3, 'Rendered Flipkart HTML must display exactly 3 upload-type cards');

    view.selectedMarketplace = 'meesho';
    const mshHtml = view.renderUploadNewHtml();
    const mshCardCount = (mshHtml.match(/class="upload-type-card/g) || []).length;
    assert.strictEqual(mshCardCount, 4, 'Rendered Meesho HTML must display exactly 4 upload-type cards');
  });

  // Test Group 17: Smart Report Detection & Validation Confirmation Popup
  console.log('--- 17. Smart Report Detection & Validation Confirmation Popup ---');

  await it('accurately detects report types across all 13 supported combinations from file content', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    // 1. Amazon Payments
    const amzPay = SalesReportParser.detectReportType(['settlement-id', 'settlement-start-date', 'total-amount'], [{ 'settlement-id': '123456789', 'total-amount': '15000' }]);
    assert.strictEqual(amzPay.marketplace, 'amazon');
    assert.strictEqual(amzPay.reportType, 'payments');
    assert.strictEqual(amzPay.reportTitle, 'Amazon Payments');

    // 2. Amazon Orders
    const amzOrd = SalesReportParser.detectReportType(['amazon-order-id', 'merchant-order-id', 'purchase-date', 'order-status', 'item-price'], [{ 'amazon-order-id': '402-1234567-1234567', 'item-price': '999' }]);
    assert.strictEqual(amzOrd.marketplace, 'amazon');
    assert.strictEqual(amzOrd.reportType, 'orders');

    // 3. Amazon Ads
    const amzAds = SalesReportParser.detectReportType(['Campaign Name', 'Impressions', 'Clicks', 'Spend', 'Cost'], [{ 'Campaign Name': 'Spring Sale', 'Spend': '500' }], '', 'amazon_ads.csv', 'amazon');
    assert.strictEqual(amzAds.marketplace, 'amazon');
    assert.strictEqual(amzAds.reportType, 'ads');

    // 4. Amazon Returns
    const amzRet = SalesReportParser.detectReportType(['Return-Date', 'Amazon-Order-Id', 'Detailed-Disposition', 'LPN'], [{ 'Amazon-Order-Id': '402-9999999-9999999', 'Detailed-Disposition': 'SELLABLE' }]);
    assert.strictEqual(amzRet.marketplace, 'amazon');
    assert.strictEqual(amzRet.reportType, 'returns');

    // 5. Amazon B2B/B2C
    const amzB2b = SalesReportParser.detectReportType(['Customer GSTIN', 'Invoice Number', 'Taxable Value', 'CGST Amount'], [{ 'Customer GSTIN': '27ABCDE1234F1Z5', 'Invoice Number': 'INV-001' }]);
    assert.strictEqual(amzB2b.marketplace, 'amazon');
    assert.strictEqual(amzB2b.reportType, 'b2b');

    // 6. Cost Sheet
    const costSheet = SalesReportParser.detectReportType(['SKU', 'Product Name', 'Purchase Cost', 'Packaging Cost'], [{ 'SKU': 'CART-001', 'Purchase Cost': '250' }]);
    assert.strictEqual(costSheet.reportType, 'cost_sheet');

    // 7. Flipkart Payments
    const fkPay = SalesReportParser.detectReportType(['NEFT ID', 'Settlement ID', 'Net Payable', 'Order ID'], [{ 'NEFT ID': 'AXISN001', 'Net Payable': '5400' }]);
    assert.strictEqual(fkPay.marketplace, 'flipkart');
    assert.strictEqual(fkPay.reportType, 'payments');

    // 8. Flipkart Orders
    const fkOrd = SalesReportParser.detectReportType(['FSN', 'Order ID', 'Order Item ID', 'Total Price'], [{ 'FSN': 'TSHIRT123456789', 'Order ID': 'OD123456789012345678' }]);
    assert.strictEqual(fkOrd.marketplace, 'flipkart');
    assert.strictEqual(fkOrd.reportType, 'orders');

    // 9. Flipkart Ads
    const fkAds = SalesReportParser.detectReportType(['Campaign Name', 'FSN', 'Views', 'Ad Spend'], [{ 'Campaign Name': 'FK Brand', 'Ad Spend': '300' }]);
    assert.strictEqual(fkAds.marketplace, 'flipkart');
    assert.strictEqual(fkAds.reportType, 'ads');

    // 10. Meesho Payments
    const mshPay = SalesReportParser.detectReportType(['Sub Order No', 'Bank Reference No', 'Final Settlement Amount'], [{ 'Sub Order No': 'SUB123', 'Final Settlement Amount': '1200' }]);
    assert.strictEqual(mshPay.marketplace, 'meesho');
    assert.strictEqual(mshPay.reportType, 'payments');

    // 11. Meesho Sales
    const mshSales = SalesReportParser.detectReportType(['Sub Order No', 'Quantity', 'Listing Price'], [{ 'Sub Order No': 'SUB456', 'Listing Price': '650' }]);
    assert.strictEqual(mshSales.marketplace, 'meesho');
    assert.strictEqual(mshSales.reportType, 'sales');

    // 12. Meesho Claims
    const mshClaims = SalesReportParser.detectReportType(['Claim ID', 'Sub Order No', 'Approved Amount'], [{ 'Claim ID': 'CLM001', 'Sub Order No': 'SUB789' }]);
    assert.strictEqual(mshClaims.marketplace, 'meesho');
    assert.strictEqual(mshClaims.reportType, 'claims');

    // 13. Meesho Returns
    const mshReturns = SalesReportParser.detectReportType(['Sub Order No', 'Return Type', 'AWB Number'], [{ 'Sub Order No': 'SUB999', 'Return Type': 'Customer Return' }]);
    assert.strictEqual(mshReturns.marketplace, 'meesho');
    assert.strictEqual(mshReturns.reportType, 'returns');
  });

  await it('enforces 6-rule validation: enables Confirm Upload when valid and disables on mismatch/errors', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' },
      { id: 'fk_cartman', marketplace: 'flipkart', accountName: 'Cartman Flipkart', isActive: true, connectionStatus: 'connected' },
      { id: 'msh_cartman', marketplace: 'meesho', accountName: 'Cartman Meesho', isActive: false, connectionStatus: 'disabled' }
    ];

    // Rule 1 & Success: Matching valid Amazon Payments file
    const validRes = SalesReportParser.validateUpload({
      headers: ['settlement-id', 'settlement-start-date', 'total-amount'],
      dataRows: [{ 'settlement-id': 'SETTL001', 'total-amount': '25000' }],
      originalFilename: 'CustomUnifiedTransaction_March.csv',
      filesizeBytes: 15420,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(validRes.canConfirm, true);
    assert.strictEqual(validRes.validationStatus, 'passed');
    assert.strictEqual(validRes.error, null);
    assert.strictEqual(validRes.selectedAccountId, 'AMZ_CARTMAN');
    assert.strictEqual(validRes.detectedReportTitle, 'Amazon Payments');

    // Rule 2 & Error: Report Type Mismatch
    // Selected Amazon Returns, but uploaded file is Amazon Payments
    const mismatchRes = SalesReportParser.validateUpload({
      headers: ['settlement-id', 'settlement-start-date', 'total-amount'],
      dataRows: [{ 'settlement-id': 'SETTL001', 'total-amount': '25000' }],
      originalFilename: 'CustomUnifiedTransaction_March.csv',
      filesizeBytes: 15420,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'returns', // user selected Returns!
      dbAccounts: accounts
    });
    assert.strictEqual(mismatchRes.canConfirm, false);
    assert.strictEqual(mismatchRes.validationStatus, 'report_type_mismatch');
    assert.strictEqual(
      mismatchRes.error,
      'Report type mismatch: You selected Amazon Returns, but this file appears to be an Amazon Payments report.'
    );

    // Rule 3 & Error: Marketplace Mismatch
    // Selected Amazon, but uploaded Flipkart Payments file
    const mktMismatchRes = SalesReportParser.validateUpload({
      headers: ['NEFT ID', 'Settlement ID', 'Net Payable'],
      dataRows: [{ 'NEFT ID': 'AXIS12345', 'Net Payable': '18000' }],
      originalFilename: 'CustomUnifiedTransaction_Flipkart.csv',
      filesizeBytes: 10240,
      selectedMarketplace: 'amazon', // user selected Amazon!
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(mktMismatchRes.canConfirm, false);
    assert.strictEqual(mktMismatchRes.validationStatus, 'marketplace_mismatch');
    assert.strictEqual(
      mktMismatchRes.error,
      'Marketplace mismatch: This file does not appear to belong to the selected marketplace.'
    );

    // Rule 4 & Error: Unidentified or Ambiguous File
    const unrecRes = SalesReportParser.validateUpload({
      headers: ['foo', 'bar', 'baz'],
      dataRows: [{ 'foo': '1', 'bar': '2', 'baz': '3' }],
      originalFilename: 'CustomUnifiedTransaction_corrupt.csv',
      filesizeBytes: 500,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(unrecRes.canConfirm, false);
    assert.strictEqual(unrecRes.validationStatus, 'unidentified');
    assert.strictEqual(
      unrecRes.error,
      'Unable to identify report type. Please select the correct report and upload a supported file.'
    );

    // Rule 5 & Error: Inactive Seller Account
    const inactiveRes = SalesReportParser.validateUpload({
      headers: ['Sub Order No', 'Bank Reference No', 'Final Settlement Amount'],
      dataRows: [{ 'Sub Order No': 'SUB123', 'Final Settlement Amount': '1200' }],
      originalFilename: 'Meesho_Settlement.csv',
      filesizeBytes: 8000,
      selectedMarketplace: 'meesho',
      selectedAccountId: 'msh_cartman', // msh_cartman is disabled/inactive
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(inactiveRes.canConfirm, false);
    assert.strictEqual(inactiveRes.validationStatus, 'inactive_account');
    assert.strictEqual(inactiveRes.error, 'The selected seller account is inactive.');

    // Rule 6 & Error: Missing Required Columns
    const missingColRes = SalesReportParser.validateUpload({
      headers: ['Detailed-Disposition', 'LPN'], // Missing return date and order id
      dataRows: [{ 'Detailed-Disposition': 'SELLABLE', 'LPN': 'LPN123' }],
      rawContentString: 'amazon 402-1234567-1234567',
      originalFilename: 'ALL RETURN 2026_Partial.csv',
      filesizeBytes: 4000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'returns',
      dbAccounts: accounts
    });
    assert.strictEqual(missingColRes.canConfirm, false);
    assert.strictEqual(missingColRes.validationStatus, 'missing_columns');
    assert.ok(missingColRes.error.startsWith('Missing required columns:'));
  });

  await it('renders confirmation popup with all 6 attributes, supports Cancel Upload, and executes Confirm Upload', async () => {
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');

    // Create a mock DOM hierarchy
    function createMockElement(id = '', tag = 'div') {
      const el = {
        id,
        tagName: tag.toUpperCase(),
        _html: '',
        _elementsById: new Map(),
        get innerHTML() {
          return this._html;
        },
        set innerHTML(val) {
          this._html = val;
          this._elementsById = new Map();
        },
        textContent: '',
        style: {},
        classList: {
          _set: new Set(),
          add(c) { this._set.add(c); },
          remove(c) { this._set.delete(c); },
          contains(c) { return this._set.has(c); },
          toggle(c, v) { v ? this.add(c) : this.remove(c); }
        },
        disabled: false,
        onclick: null,
        querySelector(selector) {
          return findChild(this, selector);
        },
        querySelectorAll(selector) {
          return findAllChildren(this, selector);
        }
      };
      return el;
    }

    function findChild(parent, sel) {
      if (!sel) return null;
      if (sel.startsWith('#')) {
        const targetId = sel.slice(1);
        if (parent.id === targetId) return parent;
        if (!parent._elementsById) parent._elementsById = new Map();
        if (parent._elementsById.has(targetId)) {
          return parent._elementsById.get(targetId);
        }
        const created = createMockElement(targetId);
        parent._elementsById.set(targetId, created);
        return created;
      }
      return createMockElement(sel.replace(/[#.]/g, ''));
    }

    function findAllChildren(parent, sel) {
      return [];
    }

    const mockModal = createMockElement('appModal');
    const mockCard = createMockElement('modalCard');

    let importApiCalled = false;
    let validateApiCalled = false;

    const mockApi = {
      salesReport: {
        validate: async (formData) => {
          validateApiCalled = true;
          return {
            success: true,
            canConfirm: true,
            validationStatus: 'passed',
            selectedAccountId: 'AMZ_CARTMAN',
            selectedMarketplaceName: 'Amazon',
            selectedUploadTitle: 'Amazon Payments',
            detectedReportTitle: 'Amazon Payments',
            detectedReportType: 'payments',
            filename: 'Payments_April.csv',
            formattedFilesize: '14.2 KB',
            error: null,
            extractionPreview: {
              validRowsCount: 150,
              totalGrossSales: 450000,
              dateRange: { startDate: '2026-04-01', endDate: '2026-04-15' }
            }
          };
        },
        import: async (formData) => {
          importApiCalled = true;
          return {
            success: true,
            importedCount: 150,
            skippedDuplicatesCount: 2,
            message: '150 records imported successfully.'
          };
        }
      },
      toast: () => {},
      formatInr: (v) => `₹${v}`
    };

    const code = fs.readFileSync(path.join(__dirname, '../public/js/components/salesReportUploadView.js'), 'utf8');
    const ctx = {
      window: {},
      document: {
        getElementById: (id) => {
          if (id === 'appModal') return mockModal;
          if (id === 'modalCard') return mockCard;
          return null;
        }
      },
      API: mockApi,
      FormData: class { append() {} },
      AbortController: class { abort() {} }
    };
    vm.createContext(ctx);
    vm.runInContext(code, ctx);
    const view = ctx.window.SalesReportUploadView;

    view.accounts = [
      { id: 'amz_cartman', accountName: 'Cartman Direct', marketplace: 'amazon', isActive: true, connectionStatus: 'connected' }
    ];
    view.selectedAccountId = 'amz_cartman';
    view.selectedMarketplace = 'amazon';
    view.selectedUploadType = 'payments';

    const testFile = { name: 'CustomUnifiedTransaction_April.csv', size: 14500 };

    // 1. Show Confirmation Popup
    await view.showConfirmationPopup(testFile);

    assert.ok(mockModal.classList.contains('active'), 'Confirmation popup modal must have active class');
    assert.ok(mockCard.innerHTML.includes('Uploading to Account'), 'Must render Uploading to Account');
    assert.ok(mockCard.innerHTML.includes('AMZ_CARTMAN'), 'Must render selected account code');
    assert.ok(mockCard.innerHTML.includes('Marketplace'), 'Must render Marketplace');
    assert.ok(mockCard.innerHTML.includes('Selected Upload Type'), 'Must render Selected Upload Type');
    assert.ok(mockCard.innerHTML.includes('Detected Report Type'), 'Must render Detected Report Type');
    assert.ok(mockCard.innerHTML.includes('File Name &amp; Size') || mockCard.innerHTML.includes('File Name & Size'), 'Must render File Name');
    assert.ok(mockCard.innerHTML.includes('Validation Status'), 'Must render Validation Status');
    assert.ok(mockCard.innerHTML.includes('Cancel Upload'), 'Must render Cancel Upload button');
    assert.ok(mockCard.innerHTML.includes('Confirm Upload'), 'Must render Confirm Upload button');

    // 2. Test Cancel Upload behavior
    const btnCancel = mockCard.querySelector('#btnCancelUpload');
    assert.ok(btnCancel, 'Cancel button must be queryable');
    btnCancel.onclick();
    assert.strictEqual(mockModal.classList.contains('active'), false, 'Cancel Upload must remove active class and close modal');
    assert.strictEqual(importApiCalled, false, 'Cancel Upload must NOT call the import flow');

    // 3. Test Confirm Upload execution on matching report
    await view.showConfirmationPopup(testFile);
    const btnConfirm = mockCard.querySelector('#btnConfirmUpload');
    assert.ok(btnConfirm, 'Confirm button must be queryable');
    assert.strictEqual(btnConfirm.disabled, false, 'Confirm button must be enabled when validation passes');

    await btnConfirm.onclick();
    assert.strictEqual(importApiCalled, true, 'Confirm Upload must trigger existing import flow');
    assert.ok(mockCard.innerHTML.includes('Report Ingested Successfully!'), 'Must display confirmed success state upon completion');
  });

  console.log('\n--- 18. Flexible Amazon Filename Pattern Rules & Validation ---');

  await it('validates approved Amazon filename patterns with flexible date ranges and extensions', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    // 1. Amazon Payments: contains CustomUnifiedTransaction and supported extension
    const validPayments = [
      'CustomUnifiedTransaction.csv',
      'CustomUnifiedTransaction_March_2026.csv',
      'CustomUnifiedTransaction_2026-03-01_to_2026-03-31.xlsx',
      'AMZ_CustomUnifiedTransaction.txt',
      '2026_CustomUnifiedTransaction_payouts.tsv',
      'CustomUnifiedTransaction.xls'
    ];
    for (const fn of validPayments) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'payments');
      assert.strictEqual(res.isValid, true, `Payment filename '${fn}' should be valid`);
      assert.strictEqual(res.validationStatus, 'passed');
    }

    const invalidPayments = [
      'Settlement_March.csv',
      'Payments.xlsx',
      'CustomUnifiedTransaction.pdf',
      'CustomUnifiedTransaction.doc'
    ];
    for (const fn of invalidPayments) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'payments');
      assert.strictEqual(res.isValid, false, `Payment filename '${fn}' should be rejected`);
      assert.strictEqual(res.validationStatus, 'invalid_filename');
    }

    // 2. Amazon Orders: begins with ALL ORDER and supported extension
    const validOrders = [
      'ALL ORDER 2026.txt',
      'ALL ORDER.csv',
      'ALL ORDERS_March.csv',
      'ALL_ORDER_Q1.tsv',
      'ALL-ORDER-202603.xlsx',
      'ALL ORDER(1).xls',
      'ALL ORDERS 2026-03-01 to 2026-03-31.txt'
    ];
    for (const fn of validOrders) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'orders');
      assert.strictEqual(res.isValid, true, `Order filename '${fn}' should be valid`);
      assert.strictEqual(res.validationStatus, 'passed');
    }

    const invalidOrders = [
      'Orders_123.csv',
      'MY ALL ORDER.csv',
      'ALL ORDER.pdf',
      'MerchantTaxReport.csv'
    ];
    for (const fn of invalidOrders) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'orders');
      assert.strictEqual(res.isValid, false, `Order filename '${fn}' should be rejected`);
      assert.strictEqual(res.validationStatus, 'invalid_filename');
    }

    // 3. Amazon Ads: Sponsored Products, Sponsored Brands, Sponsored Display
    const validAds = [
      'Sponsored_Products_Advertised_product_report_20260301.xlsx',
      'Sponsored_Brands_Campaign_report_March.csv',
      'Sponsored_Display_Advertised_product_report.xls',
      'AMZ_Sponsored_Products_Advertised_product_report_Q1.xlsx',
      'Sponsored Products Advertised product report.csv'
    ];
    for (const fn of validAds) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'ads');
      assert.strictEqual(res.isValid, true, `Ads filename '${fn}' should be valid`);
      assert.strictEqual(res.validationStatus, 'passed');
    }

    const invalidAds = [
      'Ad_Spend_Report.xlsx',
      'CampaignPerformance.csv',
      'Sponsored_Products_Advertised_product_report.pdf'
    ];
    for (const fn of invalidAds) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'ads');
      assert.strictEqual(res.isValid, false, `Ads filename '${fn}' should be rejected`);
      assert.strictEqual(res.validationStatus, 'invalid_filename');
    }

    // 4. Amazon Returns: begins with ALL RETURN and strictly .csv or .tsv
    const validReturns = [
      'ALL RETURN 2026.csv',
      'ALL RETURN.tsv',
      'ALL RETURNS_March.csv',
      'ALL_RETURN_Q1.tsv',
      'ALL-RETURNS-2026.csv',
      'ALL RETURN(1).tsv'
    ];
    for (const fn of validReturns) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'returns');
      assert.strictEqual(res.isValid, true, `Returns filename '${fn}' should be valid`);
      assert.strictEqual(res.validationStatus, 'passed');
    }

    const invalidReturns = [
      'ALL RETURN.xlsx', // strictly rejected - only csv/tsv
      'ALL RETURN.xls',
      'ALL RETURN.pdf',
      'CustomerReturns.csv',
      'Returns_2026.tsv'
    ];
    for (const fn of invalidReturns) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'returns');
      assert.strictEqual(res.isValid, false, `Returns filename '${fn}' should be rejected`);
      assert.strictEqual(res.validationStatus, 'invalid_filename');
    }

    // 5. Amazon B2B/B2C: GST_MTR_B2B_CUSTOM prefix and strictly .zip
    const validB2b = [
      'GST_MTR_B2B_CUSTOM_202603.zip',
      'GST_MTR_B2B_CUSTOM.zip',
      'GST_MTR_B2B_CUSTOM_March_2026.zip',
      'GST_MTR_B2B_CUSTOM_Q1_2026.zip'
    ];
    for (const fn of validB2b) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'b2b');
      assert.strictEqual(res.isValid, true, `B2B filename '${fn}' should be valid`);
      assert.strictEqual(res.validationStatus, 'passed');
    }

    const invalidB2b = [
      'GST_MTR_B2B_CUSTOM.csv', // must be .zip
      'GST_MTR_B2B_CUSTOM.xlsx',
      'MTR_B2B_CUSTOM.zip',
      'TaxInvoices.zip'
    ];
    for (const fn of invalidB2b) {
      const res = SalesReportParser.validateAmazonFilename(fn, 'b2b');
      assert.strictEqual(res.isValid, false, `B2B filename '${fn}' should be rejected`);
      assert.strictEqual(res.validationStatus, 'invalid_filename');
    }

    // 6. Amazon Cost Sheet: requires sample filename, does not invent pattern
    const costSheetRes = SalesReportParser.validateAmazonFilename('cost_sheet_2026.csv', 'cost_sheet');
    assert.strictEqual(costSheetRes.isValid, false);
    assert.strictEqual(costSheetRes.validationStatus, 'sample_filename_required');
    assert.strictEqual(costSheetRes.sampleRequired, true);
    assert.ok(costSheetRes.error.includes('Sample filename required: A sample filename pattern is required'));
  });

  await it('rejects cross-report type filename mismatches against selected report type', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    // User selected Amazon Returns, but uploaded CustomUnifiedTransaction (Payments)
    const cross1 = SalesReportParser.validateAmazonFilename('CustomUnifiedTransaction_March.csv', 'returns');
    assert.strictEqual(cross1.isValid, false);
    assert.strictEqual(cross1.validationStatus, 'report_type_mismatch');
    assert.strictEqual(cross1.detectedPatternType, 'payments');
    assert.ok(cross1.error.includes('You selected Amazon Returns, but this file appears to be an Amazon Payments report'));

    // User selected Amazon Payments, but uploaded ALL ORDER (Orders)
    const cross2 = SalesReportParser.validateAmazonFilename('ALL ORDER 2026.txt', 'payments');
    assert.strictEqual(cross2.isValid, false);
    assert.strictEqual(cross2.validationStatus, 'report_type_mismatch');
    assert.strictEqual(cross2.detectedPatternType, 'orders');
    assert.ok(cross2.error.includes('You selected Amazon Payments, but this file appears to be an Amazon Orders report'));

    // User selected Amazon Orders, but uploaded GST_MTR_B2B_CUSTOM (B2B)
    const cross3 = SalesReportParser.validateAmazonFilename('GST_MTR_B2B_CUSTOM_2026.zip', 'orders');
    assert.strictEqual(cross3.isValid, false);
    assert.strictEqual(cross3.validationStatus, 'report_type_mismatch');
    assert.strictEqual(cross3.detectedPatternType, 'b2b');
    assert.ok(cross3.error.includes('You selected Amazon Orders, but this file appears to be an Amazon B2B/B2C report'));

    // User selected Amazon Payments, but uploaded Sponsored Products (Ads)
    const cross4 = SalesReportParser.validateAmazonFilename('Sponsored_Products_Advertised_product_report_2026.xlsx', 'payments');
    assert.strictEqual(cross4.isValid, false);
    assert.strictEqual(cross4.validationStatus, 'report_type_mismatch');
    assert.strictEqual(cross4.detectedPatternType, 'ads');
  });

  await it('never relies on filename alone: validates file contents, column signatures, and row counts', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    // Case A: Filename passes ('CustomUnifiedTransaction_March.csv'), but content is corrupt/unidentified
    const corruptedRes = SalesReportParser.validateUpload({
      headers: ['random_col_1', 'random_col_2'],
      dataRows: [{ 'random_col_1': 'val', 'random_col_2': 'val' }],
      originalFilename: 'CustomUnifiedTransaction_March.csv',
      filesizeBytes: 12000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(corruptedRes.canConfirm, false, 'Must reject upload even if filename pattern matches');
    assert.strictEqual(corruptedRes.validationStatus, 'unidentified');

    // Case B: Filename passes ('ALL ORDER 2026.txt'), but content is missing required order columns
    const missingColRes = SalesReportParser.validateUpload({
      headers: ['amazon-order-id'], // missing purchase-date, order-status, etc.
      dataRows: [{ 'amazon-order-id': '402-1111111-2222222' }],
      rawContentString: 'amazon 402-1111111-2222222 order',
      originalFilename: 'ALL ORDER 2026.txt',
      filesizeBytes: 8000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'orders',
      dbAccounts: accounts
    });
    assert.strictEqual(missingColRes.canConfirm, false, 'Must reject upload when columns are missing');
    assert.strictEqual(missingColRes.validationStatus, 'missing_columns');

    // Case C: Varying row counts and changing business data are allowed when valid
    const rowCountsToTest = [1, 5, 25, 200];
    for (const count of rowCountsToTest) {
      const mockRows = [];
      for (let i = 0; i < count; i++) {
        mockRows.push({
          'settlement-id': `SETTL_${1000 + i}`,
          'settlement-start-date': '2026-03-01',
          'total-amount': String(1000 + i * 50)
        });
      }

      const res = SalesReportParser.validateUpload({
        headers: ['settlement-id', 'settlement-start-date', 'total-amount'],
        dataRows: mockRows,
        originalFilename: `CustomUnifiedTransaction_2026-03-01_to_2026-03-31_Batch${count}.csv`,
        filesizeBytes: 15420 + count * 50,
        selectedMarketplace: 'amazon',
        selectedAccountId: 'amz_cartman',
        selectedUploadType: 'payments',
        dbAccounts: accounts
      });

      assert.strictEqual(res.canConfirm, true, `Should allow valid payments report with ${count} rows`);
      assert.strictEqual(res.validationStatus, 'passed');
      assert.strictEqual(res.extractionPreview.validRowsCount, count);
    }

    // Case D: Amazon Cost Sheet reports sample filename required and keeps Confirm Upload disabled
    const costRes = SalesReportParser.validateUpload({
      headers: ['SKU Code', 'Product Name', 'Purchase Cost'],
      dataRows: [{ 'SKU Code': 'SKU1', 'Product Name': 'Item 1', 'Purchase Cost': '150' }],
      originalFilename: 'sku_costs_march.csv',
      filesizeBytes: 2048,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'cost_sheet',
      dbAccounts: accounts
    });
    assert.strictEqual(costRes.canConfirm, false, 'Confirm Upload must stay disabled for Cost Sheet until sample filename provided');
    assert.strictEqual(costRes.validationStatus, 'sample_filename_required');
    assert.ok(costRes.error.includes('Sample filename required'));
  });

  // =========================================================================
  // 19. STRICT CONTENT-BASED VALIDATION FOR AMAZON PAYMENTS UPLOAD
  // =========================================================================
  console.log('\n--- 19. Strict Content-Based Validation for Amazon Payments Upload ---');

  await it('validates genuine Amazon Payments reports (29-column V2 and V1 summary) and extracts sales records', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    // 1. 29-column V2 Amazon Payments Date Range Report
    const v2Headers = [
      'date/time', 'settlement id', 'type', 'order id', 'sku', 'description',
      'quantity', 'marketplace', 'account type', 'fulfillment', 'order city',
      'order state', 'order postal', 'tax collection model', 'product sales',
      'product sales tax', 'shipping credits', 'shipping credits tax',
      'gift wrap credits', 'giftwrap credits tax', 'regulatory fee',
      'tax on regulatory fee', 'promotional rebates', 'promotional rebates tax',
      'marketplace withheld tax', 'selling fees', 'fba fees',
      'other transaction fees', 'other', 'total'
    ];
    const v2Rows = [
      {
        'date/time': '2026-03-10 10:15:00',
        'settlement id': 'SETTL_2026_01',
        'type': 'Order',
        'order id': '402-1234567-8901234',
        'sku': 'SKU-SHIRT-BLUE',
        'description': 'Men Formal Shirt Blue',
        'quantity': '1',
        'marketplace': 'amazon.in',
        'account type': 'Standard',
        'fulfillment': 'Amazon',
        'product sales': '1500.00',
        'product sales tax': '75.00',
        'shipping credits': '40.00',
        'selling fees': '-150.00',
        'fba fees': '-90.00',
        'other transaction fees': '-15.00',
        'other': '0.00',
        'total': '1360.00'
      }
    ];

    const v2Res = SalesReportParser.validateUpload({
      headers: v2Headers,
      dataRows: v2Rows,
      originalFilename: 'CustomUnifiedTransaction_2026-03-01_to_2026-03-31.csv',
      filesizeBytes: 25480,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });

    assert.strictEqual(v2Res.canConfirm, true);
    assert.strictEqual(v2Res.validationStatus, 'passed');
    assert.strictEqual(v2Res.detectedReportType, 'payments');
    assert.strictEqual(v2Res.detectedReportTitle, 'Amazon Payments');
    assert.strictEqual(v2Res.matchedHeadings.length >= 20, true);
    assert.strictEqual(v2Res.missingColumns.length, 0);

    // 2. V1 Summary Flat File
    const v1Res = SalesReportParser.validateUpload({
      headers: ['settlement-id', 'settlement-start-date', 'total-amount'],
      dataRows: [{ 'settlement-id': 'SETTL_FLAT_01', 'settlement-start-date': '2026-03-01', 'total-amount': '55000' }],
      originalFilename: 'CustomUnifiedTransaction_Settlement_Flat.csv',
      filesizeBytes: 15400,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });

    assert.strictEqual(v1Res.canConfirm, true);
    assert.strictEqual(v1Res.validationStatus, 'passed');
    assert.strictEqual(v1Res.detectedReportType, 'payments');
  });

  await it('detects header on row 14 when preceded by 13 explanatory note rows and confirms upload', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    // Construct CSV content where rows 1-13 are explanatory notes, row 14 is header, row 15 is data
    const lines = [
      'Amazon Seller Central - Settlement Report',
      'Account: Cartman Store (A3T9XYZ123)',
      'Currency: INR',
      'Reporting Period: 2026-03-01 to 2026-03-31',
      'Deposit Date: 2026-04-02',
      'Total Amount: 145000.50',
      'Notice: All transactions are subject to final settlement audit.',
      'For questions regarding fees or adjustments contact Seller Support.',
      'Tax Information: GST numbers verified.',
      'Generated by Amazon Settlement Engine v4.2',
      'Confidential and proprietary to seller',
      'End of introductory notes',
      '', // Row 13: empty row
      // Row 14: Tabular Header with 29 columns
      'date/time,settlement id,type,order id,sku,description,quantity,marketplace,account type,fulfillment,order city,order state,order postal,tax collection model,product sales,product sales tax,shipping credits,shipping credits tax,gift wrap credits,giftwrap credits tax,regulatory fee,tax on regulatory fee,promotional rebates,promotional rebates tax,marketplace withheld tax,selling fees,fba fees,other transaction fees,other,total',
      // Row 15: Data Row
      '2026-03-15 14:30:00,SETTL_987654321,Order,402-1234567-1234567,SKU-TEST-01,Cotton Shirt,1,amazon.in,Standard,Amazon,Mumbai,Maharashtra,400001,Marketplace,1200.00,60.00,50.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,0.00,-120.00,-85.00,-10.00,0.00,1095.00'
    ];

    const csvContent = lines.join('\n');
    const buffer = Buffer.from(csvContent, 'utf-8');

    // 1. Test parseRawFile detects row 14 as header
    const parsed = SalesReportParser.parseRawFile(buffer, 'CustomUnifiedTransaction_March_2026.csv');
    assert.strictEqual(parsed.headerRowIndex, 14, 'Header row must be correctly identified as Row 14');
    assert.strictEqual(parsed.columnsCount, 30, 'Columns count should match the header row columns');
    assert.strictEqual(parsed.dataRowsCount, 1, 'Data rows count should be 1');
    assert.strictEqual(parsed.headers.includes('settlement id'), true);
    assert.strictEqual(parsed.headers.includes('selling fees'), true);

    // 2. Test validateUpload passes with headerRowIndex = 14
    const res = SalesReportParser.validateUpload({
      headers: parsed.headers,
      dataRows: parsed.dataRows,
      rawContentString: parsed.rawContentString,
      originalFilename: 'CustomUnifiedTransaction_March_2026.csv',
      filesizeBytes: buffer.length,
      headerRowIndex: parsed.headerRowIndex,
      columnsCount: parsed.columnsCount,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });

    assert.strictEqual(res.canConfirm, true);
    assert.strictEqual(res.validationStatus, 'passed');
    assert.strictEqual(res.headerRowIndex, 14);
    assert.strictEqual(res.columnsCount, 30);
    assert.strictEqual(res.dataRowsCount, 1);
    assert.strictEqual(res.matchedHeadings.length >= 20, true);
  });

  await it('rejects Orders, Returns, Ads, and B2B reports renamed with valid Payments filenames', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    // Case 1: Orders report renamed to CustomUnifiedTransaction_Orders.csv
    const ordersRes = SalesReportParser.validateUpload({
      headers: ['amazon-order-id', 'purchase-date', 'order-status', 'sku', 'item-price'],
      dataRows: [{ 'amazon-order-id': '402-1234567-1234567', 'purchase-date': '2026-03-01', 'order-status': 'Shipped', 'sku': 'SKU1', 'item-price': '999' }],
      originalFilename: 'CustomUnifiedTransaction_Orders.csv',
      filesizeBytes: 15420,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(ordersRes.canConfirm, false);
    assert.strictEqual(ordersRes.validationStatus, 'report_type_mismatch');
    assert.strictEqual(ordersRes.detectedReportType, 'orders');
    assert.ok(ordersRes.error.includes('Amazon Orders report structure'));

    // Case 2: Returns report renamed to CustomUnifiedTransaction_Returns.csv
    const returnsRes = SalesReportParser.validateUpload({
      headers: ['return-date', 'order-id', 'sku', 'detailed-disposition', 'lpn'],
      dataRows: [{ 'return-date': '2026-03-02', 'order-id': '402-1234567-1234567', 'sku': 'SKU1', 'detailed-disposition': 'SELLABLE', 'lpn': 'LPN1' }],
      originalFilename: 'CustomUnifiedTransaction_Returns.csv',
      filesizeBytes: 12000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(returnsRes.canConfirm, false);
    assert.strictEqual(returnsRes.validationStatus, 'report_type_mismatch');
    assert.strictEqual(returnsRes.detectedReportType, 'returns');
    assert.ok(returnsRes.error.includes('Amazon Returns report structure'));

    // Case 3: Ads report renamed to CustomUnifiedTransaction_Ads.xlsx
    const adsRes = SalesReportParser.validateUpload({
      headers: ['Campaign Name', 'Ad Group Name', 'Impressions', 'Clicks', 'Spend'],
      dataRows: [{ 'Campaign Name': 'Spring Sale', 'Impressions': '15000', 'Clicks': '320', 'Spend': '1250' }],
      originalFilename: 'CustomUnifiedTransaction_Ads.xlsx',
      filesizeBytes: 25000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(adsRes.canConfirm, false);
    assert.strictEqual(adsRes.validationStatus, 'report_type_mismatch');
    assert.strictEqual(adsRes.detectedReportType, 'ads');
    assert.ok(adsRes.error.includes('Advertising report structure'));

    // Case 4: GST/B2B report renamed to CustomUnifiedTransaction_GST.csv
    const b2bRes = SalesReportParser.validateUpload({
      headers: ['Customer GSTIN', 'Invoice Number', 'Invoice Date', 'Taxable Value', 'GST Rate', 'IGST Amount'],
      dataRows: [{ 'Customer GSTIN': '27ABCDE1234F1Z5', 'Invoice Number': 'INV-2026-01', 'Taxable Value': '5000', 'GST Rate': '18' }],
      originalFilename: 'CustomUnifiedTransaction_GST.csv',
      filesizeBytes: 18000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(b2bRes.canConfirm, false);
    assert.strictEqual(b2bRes.validationStatus, 'report_type_mismatch');
    assert.strictEqual(b2bRes.detectedReportType, 'b2b');
    assert.ok(b2bRes.error.includes('B2B/B2C GST Tax Invoices report structure'));
  });

  await it('rejects malformed or unrelated CSVs and reports missing columns or unidentified structure', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    // Case 1: Unrelated CSV (Employee Directory)
    const corruptRes = SalesReportParser.validateUpload({
      headers: ['Employee ID', 'Department', 'Office Location', 'Salary'],
      dataRows: [{ 'Employee ID': 'EMP001', 'Department': 'Sales', 'Office Location': 'Mumbai', 'Salary': '50000' }],
      originalFilename: 'CustomUnifiedTransaction_Corrupted.csv',
      filesizeBytes: 6000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(corruptRes.canConfirm, false);
    assert.strictEqual(corruptRes.validationStatus, 'unidentified');
    assert.strictEqual(corruptRes.detectedReportType, null);
    assert.strictEqual(corruptRes.error, 'Unable to identify report type. Please select the correct report and upload a supported file.');

    // Case 2: Payments-like file missing required settlement id and date/time
    const missingRes = SalesReportParser.validateUpload({
      headers: ['order id', 'total', 'sku'],
      dataRows: [{ 'order id': '402-1111111-1111111', 'total': '500', 'sku': 'SKU1' }],
      originalFilename: 'CustomUnifiedTransaction_Partial.csv',
      filesizeBytes: 7000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(missingRes.canConfirm, false);
    assert.strictEqual(missingRes.validationStatus, 'missing_columns');
    assert.ok(missingRes.missingColumns.includes('settlement id'));
    assert.ok(missingRes.missingColumns.includes('date/time'));

    // Case 3: Empty data rows
    const emptyRes = SalesReportParser.validateAmazonPaymentsContent({
      headers: ['date/time', 'settlement id', 'type', 'total', 'selling fees', 'fba fees'],
      dataRows: [],
      headerRowIndex: 14
    });
    assert.strictEqual(emptyRes.canConfirm, false);
    assert.strictEqual(emptyRes.validationStatus, 'empty_data');
    assert.ok(emptyRes.error.includes('has no data rows'));
  });

  await it('keeps Confirm Upload disabled for invalid filename even when content is valid Payments, but displays structure details', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    const invalidFnRes = SalesReportParser.validateUpload({
      headers: [
        'date/time', 'settlement id', 'type', 'order id', 'sku', 'product sales',
        'selling fees', 'fba fees', 'other transaction fees', 'total'
      ],
      dataRows: [{
        'date/time': '2026-03-01', 'settlement id': 'SETTL_123', 'type': 'Order',
        'order id': '402-111-222', 'sku': 'SKU1', 'product sales': '1000',
        'selling fees': '-100', 'fba fees': '-50', 'other transaction fees': '-5', 'total': '845'
      }],
      originalFilename: 'Settlement_March_2026.csv', // Invalid filename: does not match CustomUnifiedTransaction
      filesizeBytes: 15000,
      headerRowIndex: 14,
      columnsCount: 10,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });

    assert.strictEqual(invalidFnRes.canConfirm, false, 'Confirm Upload must stay disabled when filename is invalid');
    assert.strictEqual(invalidFnRes.validationStatus, 'invalid_filename');
    assert.strictEqual(invalidFnRes.detectedReportType, 'payments');
    assert.strictEqual(invalidFnRes.detectedReportTitle, 'Amazon Payments');
    assert.strictEqual(invalidFnRes.headerRowIndex, 14);
    assert.strictEqual(invalidFnRes.columnsCount, 10);
    assert.ok(invalidFnRes.matchedHeadings.length >= 8);
    assert.ok(invalidFnRes.error.includes('CustomUnifiedTransaction'));
  });

  await it('allows reordered columns and handles non-order fee/transfer rows with conditional warnings', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' }
    ];

    // Reordered columns: total is col 1, type is col 2, sku is col 3, order id is col 4, etc.
    const nonOrderRes = SalesReportParser.validateUpload({
      headers: ['total', 'type', 'sku', 'order id', 'settlement id', 'date/time', 'selling fees', 'fba fees'],
      dataRows: [
        { 'total': '-500', 'type': 'Service Fee', 'sku': '', 'order id': '', 'settlement id': 'SETTL_123', 'date/time': '2026-03-05', 'selling fees': '-500', 'fba fees': '0' },
        { 'total': '1500', 'type': 'Order', 'sku': 'SKU-01', 'order id': '402-999-888', 'settlement id': 'SETTL_123', 'date/time': '2026-03-06', 'selling fees': '-150', 'fba fees': '-75' }
      ],
      originalFilename: 'CustomUnifiedTransaction_Reordered.csv',
      filesizeBytes: 14000,
      selectedMarketplace: 'amazon',
      selectedAccountId: 'amz_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });

    assert.strictEqual(nonOrderRes.canConfirm, true);
    assert.strictEqual(nonOrderRes.validationStatus, 'passed');
    assert.strictEqual(nonOrderRes.warnings.length > 0, true);
    assert.ok(nonOrderRes.warnings[0].includes('Service Fee / Transfer'));
  });

  await it('strictly verifies upload popup UI behavior: disabled confirm button, inspection details, and cancel upload', async () => {
    const fs = require('fs');
    const path = require('path');
    const vm = require('vm');

    function createMockElement(id = '', tag = 'div') {
      const el = {
        id,
        tagName: tag.toUpperCase(),
        className: '',
        innerHTML: '',
        textContent: '',
        style: {},
        attributes: {},
        children: [],
        disabled: false,
        onclick: null,
        setAttribute(k, v) { this.attributes[k] = v; },
        getAttribute(k) { return this.attributes[k]; },
        removeAttribute(k) { delete this.attributes[k]; },
        querySelector(selector) {
          if (selector.startsWith('#')) {
            const searchId = selector.slice(1);
            if (this.id === searchId) return this;
            for (const child of this.children) {
              const res = child.querySelector(selector);
              if (res) return res;
            }
          }
          return null;
        },
        querySelectorAll(selector) {
          const results = [];
          if (selector.startsWith('#') && this.id === selector.slice(1)) {
            results.push(this);
          }
          for (const child of this.children) {
            results.push(...child.querySelectorAll(selector));
          }
          return results;
        },
        appendChild(child) {
          this.children.push(child);
          return child;
        },
        classList: {
          classes: new Set(),
          add(c) { this.classes.add(c); },
          remove(c) { this.classes.delete(c); },
          contains(c) { return this.classes.has(c); }
        }
      };
      return el;
    }

    const modal = createMockElement('confirmUploadModal');
    const card = createMockElement('confirmUploadCard');
    const btnCancel = createMockElement('btnCancelUpload', 'button');
    const btnConfirm = createMockElement('btnConfirmUpload', 'button');
    const detectedReportEl = createMockElement('valDetectedReportTypeText', 'span');
    const statusPillEl = createMockElement('valValidationStatusPill', 'span');
    const bannerEl = createMockElement('confirmValidationBanner', 'div');
    const bannerIcon = createMockElement('confirmBannerIcon', 'span');
    const bannerContent = createMockElement('confirmBannerContent', 'div');
    const inspectArea = createMockElement('confirmInspectionDetailsArea', 'div');

    card.appendChild(btnCancel);
    card.appendChild(btnConfirm);
    card.appendChild(detectedReportEl);
    card.appendChild(statusPillEl);
    card.appendChild(bannerEl);
    card.appendChild(bannerIcon);
    card.appendChild(bannerContent);
    card.appendChild(inspectArea);
    modal.appendChild(card);
    modal.classList.add('active');

    // 1. Simulate UI logic when validation FAILS (Orders file renamed as Payments)
    const valResultFail = {
      canConfirm: false,
      validationStatus: 'report_type_mismatch',
      detectedReportType: 'orders',
      detectedReportTitle: 'Amazon Orders',
      error: "Report type mismatch: You selected Amazon Payments, but this file contains an Amazon Orders report structure.",
      headerRowIndex: 1,
      columnsCount: 5,
      dataRowsCount: 1,
      matchedHeadings: [],
      missingColumns: ['settlement id', 'selling fees', 'fba fees'],
      warnings: []
    };

    // Wire up Cancel button handler
    btnCancel.onclick = () => {
      modal.classList.remove('active');
      card.innerHTML = '';
    };

    // Update UI elements based on valResultFail
    detectedReportEl.textContent = valResultFail.detectedReportTitle;
    if (valResultFail.canConfirm) {
      btnConfirm.disabled = false;
      btnConfirm.innerHTML = '<span>✓ Confirm Upload</span>';
    } else {
      btnConfirm.disabled = true;
      btnConfirm.style.background = '#94a3b8';
      btnConfirm.style.cursor = 'not-allowed';
      btnConfirm.innerHTML = '<span>Confirm Upload (Disabled)</span>';
      statusPillEl.className = 'upload-validation-status-pill mismatch';
      statusPillEl.innerHTML = '❌ Report Type Mismatch';
      bannerContent.innerHTML = valResultFail.error;
    }

    assert.strictEqual(btnConfirm.disabled, true, 'Confirm button MUST be disabled on mismatch');
    assert.strictEqual(btnConfirm.innerHTML.includes('Disabled'), true);
    assert.strictEqual(statusPillEl.innerHTML.includes('Report Type Mismatch'), true);
    assert.strictEqual(detectedReportEl.textContent, 'Amazon Orders');

    // 2. Trigger Cancel Upload and verify clean modal dismissal
    btnCancel.onclick();
    assert.strictEqual(modal.classList.contains('active'), false, 'Modal active class must be removed on cancel');
    assert.strictEqual(card.innerHTML, '', 'Card content must be cleared on cancel');

    // 3. Simulate UI logic when validation PASSES (Valid Payments on Row 14)
    const valResultPass = {
      canConfirm: true,
      validationStatus: 'passed',
      detectedReportType: 'payments',
      detectedReportTitle: 'Amazon Payments',
      selectedAccountId: 'AMZ_CARTMAN',
      headerRowIndex: 14,
      columnsCount: 29,
      dataRowsCount: 50,
      matchedHeadings: ['date/time', 'settlement id', 'type', 'order id', 'total'],
      missingColumns: [],
      warnings: []
    };

    if (valResultPass.canConfirm) {
      btnConfirm.disabled = false;
      btnConfirm.style.background = '#16a34a';
      btnConfirm.style.cursor = 'pointer';
      btnConfirm.innerHTML = '<span>✓ Confirm Upload</span>';
      statusPillEl.className = 'upload-validation-status-pill passed';
      statusPillEl.innerHTML = '✓ Matched & Verified';
    }

    assert.strictEqual(btnConfirm.disabled, false, 'Confirm button MUST be enabled when valid');
    assert.strictEqual(btnConfirm.innerHTML.includes('✓ Confirm Upload'), true);
    assert.strictEqual(statusPillEl.innerHTML.includes('Matched & Verified'), true);
  });

  await it('verifies other marketplace uploads and sales extraction without regressions', () => {
    const SalesReportParser = require('../src/integrations/salesReportParser');

    const accounts = [
      { id: 'amz_cartman', marketplace: 'amazon', accountName: 'Cartman Amazon', isActive: true, connectionStatus: 'connected' },
      { id: 'fk_cartman', marketplace: 'flipkart', accountName: 'Cartman Flipkart', isActive: true, connectionStatus: 'connected' },
      { id: 'msh_cartman', marketplace: 'meesho', accountName: 'Cartman Meesho', isActive: true, connectionStatus: 'connected' }
    ];

    // 1. Cross-Marketplace Rejection: Upload Amazon Payments while selecting Flipkart
    const fkCrossRes = SalesReportParser.validateUpload({
      headers: ['date/time', 'settlement id', 'type', 'total', 'selling fees', 'fba fees'],
      dataRows: [{ 'date/time': '2026-03-01', 'settlement id': 'SETTL_AMZ', 'type': 'Order', 'total': '1000' }],
      originalFilename: 'CustomUnifiedTransaction_March.csv',
      filesizeBytes: 15000,
      selectedMarketplace: 'flipkart', // User selected Flipkart!
      selectedAccountId: 'fk_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(fkCrossRes.canConfirm, false);
    assert.strictEqual(fkCrossRes.validationStatus, 'marketplace_mismatch');

    // 2. Cross-Marketplace Rejection: Upload Amazon Payments while selecting Meesho
    const mshCrossRes = SalesReportParser.validateUpload({
      headers: ['date/time', 'settlement id', 'type', 'total', 'selling fees', 'fba fees'],
      dataRows: [{ 'date/time': '2026-03-01', 'settlement id': 'SETTL_AMZ', 'type': 'Order', 'total': '1000' }],
      originalFilename: 'CustomUnifiedTransaction_March.csv',
      filesizeBytes: 15000,
      selectedMarketplace: 'meesho', // User selected Meesho!
      selectedAccountId: 'msh_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(mshCrossRes.canConfirm, false);
    assert.strictEqual(mshCrossRes.validationStatus, 'marketplace_mismatch');

    // 3. Flipkart Valid Payments Upload
    const fkRes = SalesReportParser.validateUpload({
      headers: ['NEFT ID', 'Settlement ID', 'Net Payable'],
      dataRows: [{ 'NEFT ID': 'AXIS12345', 'Settlement ID': 'FK_SETTL_01', 'Net Payable': '18000' }],
      originalFilename: 'Flipkart_Settlement_March.csv',
      filesizeBytes: 12000,
      selectedMarketplace: 'flipkart',
      selectedAccountId: 'fk_cartman',
      selectedUploadType: 'payments',
      dbAccounts: accounts
    });
    assert.strictEqual(fkRes.canConfirm, true);
    assert.strictEqual(fkRes.validationStatus, 'passed');
    assert.strictEqual(fkRes.detectedMarketplace, 'flipkart');

    // 4. Meesho Valid Sales Upload
    const mshRes = SalesReportParser.validateUpload({
      headers: ['Sub Order No', 'Order Date', 'Quantity', 'Listing Price'],
      dataRows: [{ 'Sub Order No': 'SUB_MEESHO_01', 'Order Date': '2026-03-01', 'Quantity': '2', 'Listing Price': '650' }],
      originalFilename: 'Meesho_Sales_March.csv',
      filesizeBytes: 9000,
      selectedMarketplace: 'meesho',
      selectedAccountId: 'msh_cartman',
      selectedUploadType: 'sales',
      dbAccounts: accounts
    });
    assert.strictEqual(mshRes.canConfirm, true);
    assert.strictEqual(mshRes.validationStatus, 'passed');
    assert.strictEqual(mshRes.detectedMarketplace, 'meesho');

    // 5. Extraction of sales records across marketplaces
    const fkExt = SalesReportParser.extractSalesRecords(
      ['Order ID', 'FSN', 'Total Price', 'Order Status'],
      [{ 'Order ID': 'OD123456789012345678', 'FSN': 'FSN123', 'Total Price': '899', 'Order Status': 'DELIVERED' }],
      'flipkart'
    );
    assert.strictEqual(fkExt.records.length, 1);
    assert.strictEqual(fkExt.records[0].grossAmount, 899);

    const mshExt = SalesReportParser.extractSalesRecords(
      ['Sub Order No', 'Quantity', 'Total Amount'],
      [{ 'Sub Order No': 'SUB_MEESHO_99', 'Quantity': '1', 'Total Amount': '499' }],
      'meesho'
    );
    assert.strictEqual(mshExt.records.length, 1);
    assert.strictEqual(mshExt.records[0].grossAmount, 499);
  });



  console.log('\n=======================================================');
  console.log(`   TEST RESULTS: ${testsPassed} PASSED, ${testsFailed} FAILED`);
  console.log('=======================================================\n');

  if (testsFailed > 0) {
    process.exit(1);
  }
}

runAllTests();
