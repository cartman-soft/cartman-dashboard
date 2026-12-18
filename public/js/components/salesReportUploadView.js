/**
 * Uploads Management View Component (Cartman Reconciliation)
 * Matches the reference design with:
 * 1. Page Title "Uploads Management" and Capsule Pill Tabs ("Upload New", "Upload History")
 * 2. Step 1: Marketplace & Account Selector with floating dropdown
 * 3. Step 2: 6 Upload-Type Cards (Payments, Orders, Ads, Returns, B2B/B2C, Cost Sheet)
 * 4. Step 3: Dashed File Upload Dropzone with multi-file support, size limit, removal, and real parser execution
 * 5. Upload History table powered by real imported file checksums & audit logs
 */

const SalesReportUploadView = {
  activeTab: 'upload_new', // 'upload_new' | 'upload_history'
  accounts: [],
  selectedAccountId: 'amz_cartman',
  selectedMarketplace: 'amazon',
  selectedUploadType: 'payments', // default selected matching screenshot
  selectedFiles: [],
  previewData: null,
  isUploading: false,
  uploadResult: null,

  marketplaceReportTypes: {
    amazon: [
      {
        id: 'payments',
        title: 'Payments',
        sub: 'Settlements',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv', '.txt', '.tsv'],
        maxSizeMb: 30,
        supported: true,
        guidance: 'Upload Amazon Date Range Settlements (.csv, .tsv, .txt, .xlsx, .xls) containing "CustomUnifiedTransaction" in filename. Extracts disbursed payouts, Amazon referral fees, FBA fulfillment fees, closing fees, and bank reference IDs.'
      },
      {
        id: 'orders',
        title: 'Orders',
        sub: 'Order data',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`,
        cornerBadge: true,
        extensions: ['.txt', '.csv', '.tsv', '.xlsx', '.xls'],
        maxSizeMb: 25,
        supported: true,
        guidance: 'Upload Amazon All Orders Report (.txt, .csv, .tsv, .xlsx, .xls) starting with "ALL ORDER". Extracts gross/net sales, order statuses, and SKU units with automated deduplication.'
      },
      {
        id: 'ads',
        title: 'Ads',
        sub: 'Brand/Display/Product',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline><polyline points="17 6 23 6 23 12"></polyline></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.csv', '.xls'],
        maxSizeMb: 25,
        supported: false,
        guidance: 'Upload Amazon Sponsored Products ("Sponsored_Products_Advertised_product_report*"), Sponsored Brands ("Sponsored_Brands_Campaign_report*"), or Sponsored Display ("Sponsored_Display_Advertised_product_report*") advertising reports (.xlsx, .csv, .xls).',
        limitationMsg: 'Amazon Sponsored Ads performance report parser is scheduled for Stage 2. Currently, ad spend figures are synchronized via connected marketplace APIs or configured cost sheets.'
      },
      {
        id: 'returns',
        title: 'Returns',
        sub: 'FBA/Flex/SmartHub',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15-6.7L21 8"></path><path d="M21 3v5h-5"></path><path d="M21 12a9 9 0 0 1-15 6.7L3 16"></path><path d="M3 21v-5h5"></path></svg>`,
        cornerBadge: true,
        extensions: ['.csv', '.tsv'],
        maxSizeMb: 25,
        supported: false,
        guidance: 'Upload Amazon Customer Returns or Courier Return reports (.csv, .tsv) starting with "ALL RETURN".',
        limitationMsg: 'Dedicated Courier Inward barcode scanning is located under "Scan Returns". Customer return deductions are extracted automatically from Orders & Settlement reports.'
      },
      {
        id: 'b2b',
        title: 'B2B/B2C',
        sub: 'Tax invoices',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="9" y1="15" x2="9" y2="17"></line><line x1="12" y1="13" x2="12" y2="17"></line><line x1="15" y1="11" x2="15" y2="17"></line></svg>`,
        cornerBadge: true,
        extensions: ['.zip', '.csv', '.xlsx', '.xls', '.txt', '.tsv', '.pdf'],
        maxSizeMb: 25,
        supported: true,
        guidance: 'Upload Amazon Merchant Tax Report (MTR) ZIP archive starting with "GST_MTR_B2B_CUSTOM" (.zip). Extracts B2B vs B2C gross tax invoices and customer GSTINs.'
      },
      {
        id: 'cost_sheet',
        title: 'Cost Sheet',
        sub: 'Cost sheet data',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><line x1="10" y1="9" x2="8" y2="9"></line></svg>`,
        cornerBadge: false,
        extensions: ['.csv', '.xlsx', '.xls'],
        maxSizeMb: 15,
        supported: true,
        guidance: 'Upload SKU landed cost catalog (.csv, .xlsx). Note: Filename pattern validation rule is pending a sample filename.'
      }
    ],
    flipkart: [
      {
        id: 'payments',
        title: 'Payments',
        sub: 'Settlements',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv', '.txt', '.tsv'],
        maxSizeMb: 30,
        supported: true,
        guidance: 'Upload Flipkart Settlement / NEFT Payout Reports (.xlsx, .csv). Extracts bank payout amounts, marketplace commission, fixed fees, pick and pack fees, and reverse shipping fees.'
      },
      {
        id: 'orders',
        title: 'Orders',
        sub: 'Order data',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`,
        cornerBadge: true,
        extensions: ['.csv', '.tsv', '.xlsx', '.xls'],
        maxSizeMb: 25,
        supported: true,
        guidance: 'Upload Flipkart Sales Report / Orders Manifest (.xlsx, .csv). Extracts Flipkart Order IDs (OD numbers), FSN identifiers, quantities, and gross invoice amounts.'
      },
      {
        id: 'ads',
        title: 'Ads',
        sub: 'PLA/PCA Campaign',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 6 13.5 15.5 8.5 10.5 1 18"></polyline><polyline points="17 6 23 6 23 12"></polyline></svg>`,
        cornerBadge: true,
        extensions: ['.csv', '.xlsx', '.xls'],
        maxSizeMb: 25,
        supported: false,
        guidance: 'Upload Flipkart Product Listing Ads (PLA) or Product Contextual Ads (PCA) spend reports.',
        limitationMsg: 'Flipkart Ads report parser is scheduled for Stage 2. Currently, ad spend figures can be synchronized via connected marketplace APIs or configured cost sheets.'
      }
    ],
    meesho: [
      {
        id: 'payments',
        title: 'Payments',
        sub: 'Settlements',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv'],
        maxSizeMb: 30,
        supported: true,
        guidance: 'Upload Meesho Payment Settlement Reports (.xlsx, .csv). Extracts Sub-Order payouts, shipping charges, return deductions, and bank reference numbers.'
      },
      {
        id: 'sales',
        title: 'Sales',
        sub: 'Order data',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M6 2L3 6v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V6l-3-4z"></path><line x1="3" y1="6" x2="21" y2="6"></line><path d="M16 10a4 4 0 0 1-8 0"></path></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv'],
        maxSizeMb: 25,
        supported: true,
        guidance: 'Upload Meesho Sales Report / Orders Report (.xlsx, .csv). Extracts Meesho Sub-Order IDs, product quantities, customer state, and net invoice values.'
      },
      {
        id: 'claims',
        title: 'Claims',
        sub: 'Compensation/Claims',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"></path><polyline points="9 12 11 14 15 10"></polyline></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv'],
        maxSizeMb: 25,
        supported: false,
        guidance: 'Upload Meesho Claims & Compensation Reports (.xlsx, .csv) for damaged or missing customer return reimbursements.',
        limitationMsg: 'Meesho Claims & Compensation report parser is scheduled for Stage 2. Approved compensation payouts are currently tracked via Meesho Payment settlement reports.'
      },
      {
        id: 'returns',
        title: 'Returns',
        sub: 'RTO/Customer Return',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 0 1 15-6.7L21 8"></path><path d="M21 3v5h-5"></path><path d="M21 12a9 9 0 0 1-15 6.7L3 16"></path><path d="M3 21v-5h5"></path></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv'],
        maxSizeMb: 25,
        supported: false,
        guidance: 'Upload Meesho Customer Returns or Courier Return (RTO) manifests (.xlsx, .csv).',
        limitationMsg: 'Dedicated Meesho return barcode scanning is available under "Scan Returns". Customer return and RTO financial deductions are extracted automatically from Meesho Payment & Sales reports.'
      }
    ],
    blinkit: [
      {
        id: 'payments',
        title: 'Payments',
        sub: 'Settlements',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="12" y1="1" x2="12" y2="23"></line><path d="M17 5H9.5a3.5 3.5 0 0 0 0 7h5a3.5 3.5 0 0 1 0 7H6"></path></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv'],
        maxSizeMb: 30,
        supported: true,
        guidance: 'Upload Blinkit Settlement Reports (.xlsx, .csv). Extracts vendor payments, store commissions, and payout transaction references.'
      },
      {
        id: 'orders',
        title: 'Orders',
        sub: 'Order data',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z"></path><polyline points="3.27 6.96 12 12.01 20.73 6.96"></polyline><line x1="12" y1="22.08" x2="12" y2="12"></line></svg>`,
        cornerBadge: true,
        extensions: ['.xlsx', '.xls', '.csv'],
        maxSizeMb: 25,
        supported: true,
        guidance: 'Upload Blinkit Dark-store Inward Manifest or Daily Sales Reports (.xlsx, .csv). Extracts PO numbers, quantities, and vendor net sales.'
      },
      {
        id: 'cost_sheet',
        title: 'Cost Sheet',
        sub: 'Cost sheet data',
        icon: `<svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path><polyline points="14 2 14 8 20 8"></polyline><line x1="16" y1="13" x2="8" y2="13"></line><line x1="16" y1="17" x2="8" y2="17"></line><line x1="10" y1="9" x2="8" y2="9"></line></svg>`,
        cornerBadge: false,
        extensions: ['.csv', '.xlsx', '.xls'],
        maxSizeMb: 15,
        supported: true,
        guidance: 'Upload SKU landed cost catalog (.csv, .xlsx). Format: SKU Code, Product Name, Purchase Cost, Packaging Cost, Other Logistics Cost.'
      }
    ]
  },

  getReportTypes(marketplace = this.selectedMarketplace) {
    const key = (marketplace || 'amazon').toLowerCase();
    return this.marketplaceReportTypes[key] || this.marketplaceReportTypes.amazon;
  },

  get uploadTypes() {
    return this.getReportTypes(this.selectedMarketplace);
  },

  getActiveUploadType() {
    const list = this.getReportTypes();
    let found = list.find(t => t.id === this.selectedUploadType);
    if (!found) {
      found = list[0];
      this.selectedUploadType = found.id;
    }
    return found;
  },

  setMarketplace(mkt, container) {
    if (!mkt) return;
    const cleanMkt = mkt.toLowerCase().trim();
    this.selectedMarketplace = cleanMkt;

    // Sync account to first active account of this marketplace if current does not match
    const matchingAccounts = this.accounts.filter(a => (a.marketplace || '').toLowerCase() === cleanMkt);
    const currentAcc = this.accounts.find(a => a.id === this.selectedAccountId);
    if (!currentAcc || (currentAcc.marketplace || '').toLowerCase() !== cleanMkt) {
      if (matchingAccounts.length > 0) {
        this.selectedAccountId = matchingAccounts[0].id;
      }
    }

    // Ensure selected upload type belongs to the new marketplace
    const validTypes = this.getReportTypes(cleanMkt);
    if (!validTypes.some(t => t.id === this.selectedUploadType)) {
      this.selectedUploadType = validTypes[0].id;
      this.selectedFiles = [];
    }

    if (container) {
      this.renderContent(container);
    }
  },

  getMarketplaceLogoChar(marketplace = '') {
    const m = (marketplace || '').toLowerCase();
    if (m === 'amazon') return 'a';
    if (m === 'flipkart') return 'f';
    if (m === 'meesho') return 'm';
    if (m === 'blinkit') return 'b';
    return '🏪';
  },

  formatBytes(bytes) {
    if (!bytes || bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  },

  async render(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 48px; color: #64748b;">
        <div style="font-size: 32px; animation: spin 1s infinite linear; margin-bottom: 12px;">🔄</div>
        <div style="font-weight: 600; font-size: 14px;">Loading Uploads Management...</div>
      </div>
    `;

    try {
      if (!this.accounts || this.accounts.length === 0) {
        const accountsRes = await API.salesReport.getAccounts().catch(() => ({ accounts: [] }));
        this.accounts = accountsRes.accounts || [];
      }

      // Default to amz_cartman if available, or first registered account
      if (!this.selectedAccountId && this.accounts.length > 0) {
        const preferred = this.accounts.find(a => a.id === 'amz_cartman') || this.accounts[0];
        this.selectedAccountId = preferred.id;
        this.selectedMarketplace = preferred.marketplace;
      }

      this.renderContent(container);
    } catch (err) {
      container.innerHTML = `
        <div class="uploads-page-container">
          <div class="callout-box warning" style="padding: 24px;">
            <div style="font-weight: 700;">Failed to load Uploads Management</div>
            <div style="font-size: 13px; margin-top: 4px;">${err.message}</div>
            <button class="btn-primary" style="margin-top: 14px;" onclick="window.CartmanInstance.refreshView()">Retry</button>
          </div>
        </div>
      `;
    }
  },

  renderContent(container) {
    container.innerHTML = `
      <div class="uploads-page-container">
        <!-- 1. Page Header with Title & Pill Tabs -->
        <div class="uploads-page-header">
          <h1 class="uploads-page-title">Uploads Management</h1>

          <div class="uploads-pill-tabs" role="tablist" aria-label="Uploads Views">
            <button type="button" class="uploads-pill-tab ${this.activeTab === 'upload_new' ? 'active' : ''}" data-tab="upload_new" role="tab">
              Upload New
            </button>
            <button type="button" class="uploads-pill-tab ${this.activeTab === 'upload_history' ? 'active' : ''}" data-tab="upload_history" role="tab">
              Upload History
            </button>
          </div>
        </div>

        ${window.isDemoMode ? `
          <div style="background: #fffbeb; border: 1.5px solid #fde68a; border-radius: 8px; padding: 14px 18px; margin-bottom: 22px; display: flex; align-items: center; gap: 12px; color: #92400e;">
            <span style="font-size: 24px;">🔒</span>
            <div>
              <div style="font-weight: 700; font-size: 13.5px;">Read-Only Public Demo Mode Active</div>
              <div style="font-size: 12px; margin-top: 2px;">File uploads and report parsing are locked in public demo mode. Pre-seeded verified marketplace data is loaded across all analytics.</div>
            </div>
          </div>
        ` : ''}

        <!-- 2. Active Tab Content -->
        ${this.activeTab === 'upload_new' ? this.renderUploadNewHtml() : this.renderUploadHistoryPlaceholder()}
      </div>
    `;

    this.bindEvents(container);

    if (this.activeTab === 'upload_history') {
      this.loadUploadHistory(container);
    }
  },

  renderUploadNewHtml() {
    const currentReportTypes = this.getReportTypes(this.selectedMarketplace);
    const activeType = this.getActiveUploadType();
    const currentAccount = this.accounts.find(a => a.id === this.selectedAccountId) || this.accounts[0];
    const accountCode = currentAccount ? currentAccount.id.toUpperCase() : 'AMZ_CARTMAN';
    const accountMkt = (this.selectedMarketplace || (currentAccount ? currentAccount.marketplace : 'amazon')).toLowerCase();
    const logoChar = this.getMarketplaceLogoChar(accountMkt);

    return `
      <!-- White Main Upload Card with Subtle Border and Rounded Corners -->
      <div class="uploads-main-card">
        <div class="uploads-card-tag">NEW UPLOAD</div>

        <!-- ================================================================
             STEP 1: Select Marketplace & Account
             ================================================================ -->
        <div class="upload-step-row">
          <div class="upload-step-header">
            <span class="upload-step-badge">1</span>
            <span class="upload-step-title">
              Select Marketplace & Account <span class="upload-step-required">*</span>
            </span>
          </div>

          <!-- Marketplace Selector Pills -->
          <div class="upload-mkt-selector-container" style="margin-bottom: 14px;">
            <label class="upload-sub-label">Select Marketplace</label>
            <div class="upload-mkt-pill-group" id="uploadMarketplacePills" role="radiogroup" aria-label="Select Marketplace">
              <button type="button" class="upload-mkt-pill ${accountMkt === 'amazon' ? 'active' : ''}" data-marketplace="amazon" role="radio" aria-checked="${accountMkt === 'amazon'}">
                <span class="mkt-logo-dot amazon">a</span>
                <span>Amazon</span>
              </button>
              <button type="button" class="upload-mkt-pill ${accountMkt === 'flipkart' ? 'active' : ''}" data-marketplace="flipkart" role="radio" aria-checked="${accountMkt === 'flipkart'}">
                <span class="mkt-logo-dot flipkart">f</span>
                <span>Flipkart</span>
              </button>
              <button type="button" class="upload-mkt-pill ${accountMkt === 'meesho' ? 'active' : ''}" data-marketplace="meesho" role="radio" aria-checked="${accountMkt === 'meesho'}">
                <span class="mkt-logo-dot meesho">m</span>
                <span>Meesho</span>
              </button>
              <button type="button" class="upload-mkt-pill ${accountMkt === 'blinkit' ? 'active' : ''}" data-marketplace="blinkit" role="radio" aria-checked="${accountMkt === 'blinkit'}">
                <span class="mkt-logo-dot blinkit">b</span>
                <span>Blinkit</span>
              </button>
            </div>
          </div>

          <!-- Account Dropdown Trigger & Selected Account Pill -->
          <div class="upload-account-selector-container">
            <label class="upload-sub-label">Select Seller Account</label>
            <div class="mkt-account-controls-row">
              <!-- Anchor for Floating Dropdown -->
              <div class="mkt-dropdown-anchor" id="uploadDropdownAnchor">
                <button type="button" class="btn-select-account-trigger" id="btnUploadSelectAccountTrigger" aria-expanded="false" aria-haspopup="dialog">
                  <span>Select Account</span>
                  <svg class="chevron-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                    <polyline points="7 15 12 20 17 15"></polyline>
                    <polyline points="7 9 12 4 17 9"></polyline>
                  </svg>
                </button>

                <!-- Floating Dropdown Panel -->
                <div class="mkt-dropdown-panel" id="uploadDropdownPanel" style="display: none;" role="dialog" aria-modal="true" aria-label="Select Accounts">
                  <div class="mkt-dropdown-header">
                    <span class="mkt-dropdown-header-title">SELECT ACCOUNTS</span>
                    <button type="button" class="mkt-dropdown-close-btn" id="uploadDropdownCloseBtn" aria-label="Close dialog">✕</button>
                  </div>

                  <div class="mkt-dropdown-body">
                    <div class="mkt-dropdown-section-title">MARKETPLACES</div>
                    <div class="mkt-filter-grid" id="uploadMktFilterGrid">
                      <button type="button" class="mkt-filter-btn ${accountMkt === 'all' ? 'active' : ''}" data-mkt="all">
                        <span class="mkt-btn-icon">🏪</span>
                        <span>All</span>
                      </button>
                      <button type="button" class="mkt-filter-btn ${accountMkt === 'amazon' ? 'active' : ''}" data-mkt="amazon">
                        <span class="mkt-logo-dot amazon">a</span>
                        <span>Amazon</span>
                      </button>
                      <button type="button" class="mkt-filter-btn ${accountMkt === 'flipkart' ? 'active' : ''}" data-mkt="flipkart">
                        <span class="mkt-logo-dot flipkart">f</span>
                        <span>Flipkart</span>
                      </button>
                      <button type="button" class="mkt-filter-btn ${accountMkt === 'meesho' ? 'active' : ''}" data-mkt="meesho">
                        <span class="mkt-logo-dot meesho">m</span>
                        <span>Meesho</span>
                      </button>
                      <button type="button" class="mkt-filter-btn ${accountMkt === 'blinkit' ? 'active' : ''}" data-mkt="blinkit">
                        <span class="mkt-logo-dot blinkit">b</span>
                        <span>Blinkit</span>
                      </button>
                    </div>

                    <div class="mkt-search-wrapper">
                      <svg class="mkt-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                        <circle cx="11" cy="11" r="8"></circle>
                        <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                      </svg>
                      <input type="text" class="mkt-search-input" id="uploadAccountSearchInput" placeholder="Search accounts..." autocomplete="off">
                      <button type="button" class="mkt-search-clear-btn" id="uploadSearchClearBtn" style="display: none;" title="Clear search">✕</button>
                    </div>

                    <div class="mkt-all-checkbox-row" id="uploadAllCheckboxRow">
                      <label class="mkt-checkbox-row-label">
                        <input type="checkbox" id="uploadSelectAllCheckbox" class="mkt-custom-checkbox">
                        <span class="mkt-all-text">All Accounts</span>
                      </label>
                      <span class="mkt-count-badge" id="uploadVisibleCountBadge">${this.accounts.length} accounts</span>
                    </div>

                    <div class="mkt-account-list" id="uploadAccountList">
                      <!-- Populated dynamically -->
                    </div>
                  </div>

                  <div class="mkt-dropdown-footer" style="display: flex; gap: 8px;">
                    <button type="button" class="btn-secondary" id="btnUploadAddAccountModal" style="flex: 0 0 auto; display: inline-flex; align-items: center; gap: 5px; font-weight: 600; padding: 10px 14px; border: 1.5px solid #cbd5e1; border-radius: 6px; background: #f8fafc; font-size: 13px; color: #1e293b; cursor: pointer;" title="Add a new marketplace seller account">
                      <span>➕</span>
                      <span>Add Account</span>
                    </button>
                    <button type="button" class="btn-dropdown-confirm" id="btnUploadConfirmAccount" style="flex: 1;">
                      Select Account
                    </button>
                  </div>
                </div>
              </div>

              <!-- Selected Account Display Beside Trigger (Matching reference screenshot) -->
              <div class="selected-account-display" id="uploadSelectedAccountDisplay">
                <span class="mkt-logo-dot ${accountMkt}">${logoChar}</span>
                <span class="selected-acc-text" style="font-weight: 700; color: #0284c7; letter-spacing: 0.3px;">
                  ${accountCode}
                </span>
              </div>
            </div>
          </div>
        </div>

        <!-- ================================================================
             STEP 2: Select Upload Type (Dynamic Cards per Marketplace)
             ================================================================ -->
        <div class="upload-step-row">
          <div class="upload-step-header">
            <span class="upload-step-badge">2</span>
            <span class="upload-step-title">Select Upload Type</span>
          </div>

          <div class="upload-types-grid count-${currentReportTypes.length}" role="radiogroup" aria-label="Upload Types for ${accountMkt.toUpperCase()}">
            ${currentReportTypes.map(t => {
              const isSelected = this.selectedUploadType === t.id;
              return `
                <div class="upload-type-card ${isSelected ? 'selected' : ''}" data-type="${t.id}" role="radio" aria-checked="${isSelected}" tabindex="0">
                  ${t.cornerBadge ? `<span class="upload-card-corner-badge" title="Format guidance available"><svg width="8" height="8" viewBox="0 0 24 24" fill="#ef4444" stroke="#ef4444" stroke-width="1"><polygon points="6 3 20 12 6 21 6 3"></polygon></svg></span>` : ''}
                  <div class="upload-type-icon">${t.icon}</div>
                  <div class="upload-type-title">${t.title}</div>
                  <div class="upload-type-sub">${t.sub}</div>
                </div>
              `;
            }).join('')}
          </div>

          <!-- Upload Type Guidance Banner -->
          <div style="margin-top: 10px; font-size: 12.5px; color: #475569; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 10px 14px; display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px;">
            <div>
              <span><strong>Guidance for ${activeType.title}:</strong> ${activeType.guidance}</span>
            </div>
            ${!activeType.supported ? `
              <span style="display: inline-flex; align-items: center; gap: 4px; background: #fffbeb; color: #b45309; border: 1px solid #fde68a; border-radius: 12px; padding: 2px 8px; font-size: 11px; font-weight: 700;">
                Stage 2 Module
              </span>
            ` : `
              <span style="display: inline-flex; align-items: center; gap: 4px; background: #f0fdf4; color: #166534; border: 1px solid #bbf7d0; border-radius: 12px; padding: 2px 8px; font-size: 11px; font-weight: 700;">
                ✓ Parser Active
              </span>
            `}
          </div>

          ${!activeType.supported ? `
            <div style="margin-top: 12px; background: #fffbeb; border: 1.5px solid #fde68a; border-radius: 8px; padding: 14px 18px; color: #92400e; font-size: 13px;">
              <div style="font-weight: 700; margin-bottom: 2px;">Notice: ${activeType.title} Parser Pipeline</div>
              <div>${activeType.limitationMsg}</div>
            </div>
          ` : ''}
        </div>

        <!-- ================================================================
             STEP 3: Select Files (Dashed Dropzone & Multi-file List)
             ================================================================ -->
        <div class="upload-step-row" style="margin-bottom: 0;">
          <div class="upload-step-header">
            <span class="upload-step-badge">3</span>
            <span class="upload-step-title">
              Select Files <span class="upload-step-subtitle">(Multiple files supported)</span>
            </span>
          </div>

          <!-- Dashed Upload Dropzone Area -->
          <div class="upload-dropzone-box" id="uploadDropzone">
            <input type="file" id="fileUploadInput" multiple accept="${activeType.extensions.join(',')}" style="display: none;">
            <div class="upload-icon-box">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                <polyline points="17 8 12 3 7 8"></polyline>
                <line x1="12" y1="3" x2="12" y2="15"></line>
              </svg>
            </div>
            <div class="upload-dropzone-main-text">Drag & drop or click to browse</div>
            <div class="upload-dropzone-subtext">Multiple files • ${activeType.extensions.join(', ')}</div>
            <div class="upload-dropzone-limit">Max ${activeType.maxSizeMb}MB per file</div>
          </div>

          <!-- File Selection Error Box -->
          <div id="uploadFileError" style="display: none; margin-top: 14px; background: #fef2f2; border: 1px solid #fecaca; color: #b91c1c; padding: 12px 16px; border-radius: 8px; font-size: 13px;"></div>

          <!-- Selected Files List -->
          <div class="selected-files-list" id="selectedFilesContainer" style="${this.selectedFiles.length > 0 ? '' : 'display: none;'}">
            ${this.renderSelectedFilesListHtml()}
          </div>

          <!-- Action Buttons Area -->
          <div id="uploadActionsArea" style="margin-top: 18px; display: ${this.selectedFiles.length > 0 ? 'flex' : 'none'}; align-items: center; justify-content: space-between; gap: 14px; flex-wrap: wrap;">
            <div style="font-size: 13px; color: #64748b;">
              Selected <strong>${this.selectedFiles.length} file${this.selectedFiles.length === 1 ? '' : 's'}</strong> for target account <strong>${accountCode}</strong>.
            </div>

            <div style="display: flex; gap: 10px;">
              <button type="button" class="btn-secondary" id="btnClearSelectedFiles" style="padding: 9px 16px; border: 1px solid #cbd5e1; background: #ffffff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer;">
                Clear Selection
              </button>
              <button type="button" class="btn-primary" id="btnProcessUpload" style="padding: 9px 22px; background: #2563eb; color: #ffffff; border: none; border-radius: 8px; font-size: 13.5px; font-weight: 700; cursor: pointer; display: inline-flex; align-items: center; gap: 8px; box-shadow: 0 1px 3px rgba(37,99,235,0.25);">
                <span>📤 Upload & Process Files</span>
              </button>
            </div>
          </div>

          <!-- Parsing / Inspection Preview Output Container -->
          <div id="uploadPreviewContainer" style="margin-top: 24px;"></div>
        </div>
      </div>
    `;
  },

  renderSelectedFilesListHtml() {
    return this.selectedFiles.map((file, idx) => `
      <div class="selected-file-row">
        <div class="selected-file-info">
          <span style="font-size: 18px;">📄</span>
          <span class="selected-file-name" title="${file.name}">${file.name}</span>
          <span class="selected-file-size">(${this.formatBytes(file.size)})</span>
        </div>
        <button type="button" class="btn-remove-file" data-file-idx="${idx}" title="Remove file" aria-label="Remove ${file.name}">
          ✕
        </button>
      </div>
    `).join('');
  },

  renderUploadHistoryPlaceholder() {
    return `
      <div class="uploads-main-card">
        <div class="uploads-card-tag">UPLOAD AUDIT TRAIL & LOGS</div>
        <div id="uploadHistoryContent">
          <div style="text-align: center; padding: 40px; color: #64748b;">
            <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
            <div>Loading verified upload history...</div>
          </div>
        </div>
      </div>
    `;
  },

  async loadUploadHistory(container) {
    const historyContainer = container.querySelector('#uploadHistoryContent');
    if (!historyContainer) return;

    try {
      const res = await API.salesReport.getHistory().catch(() => ({ history: [] }));
      const historyList = res.history || [];

      if (historyList.length === 0) {
        historyContainer.innerHTML = `
          <div style="text-align: center; padding: 48px 20px; color: #64748b;">
            <div style="font-size: 44px; margin-bottom: 12px;">📁</div>
            <h3 style="font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 6px;">No Upload History Found</h3>
            <p style="font-size: 13px; max-width: 440px; margin: 0 auto 18px auto;">
              No sales reports or settlement files have been imported yet. You can upload and ingest your first report under the <strong>Upload New</strong> tab.
            </p>
            <button type="button" class="btn-primary" id="btnGoToUploadNew" style="padding: 9px 18px; border-radius: 8px; font-size: 13px; font-weight: 600; background: #2563eb; color: #fff; border: none; cursor: pointer;">
              + Upload First Report
            </button>
          </div>
        `;
        const btnGo = historyContainer.querySelector('#btnGoToUploadNew');
        if (btnGo) {
          btnGo.onclick = () => {
            this.activeTab = 'upload_new';
            this.render(container);
          };
        }
        return;
      }

      historyContainer.innerHTML = `
        <div style="margin-bottom: 14px; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 10px;">
          <div style="font-size: 13px; color: #64748b;">
            Showing <strong>${historyList.length}</strong> verified import log${historyList.length === 1 ? '' : 's'}.
          </div>
          <span style="font-size: 11.5px; background: #f0fdf4; color: #166534; border: 1px solid #bbf7d0; padding: 3px 10px; border-radius: 12px; font-weight: 600;">
            ✓ Cryptographic SHA-256 Checksums
          </span>
        </div>

        <div class="upload-history-table-container">
          <table class="upload-history-table">
            <thead>
              <tr>
                <th>Date & Time</th>
                <th>File Name</th>
                <th>Marketplace</th>
                <th>Seller Account</th>
                <th>Report Type</th>
                <th>Imported Rows</th>
                <th>Skipped Dups</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              ${historyList.map(item => `
                <tr>
                  <td style="white-space: nowrap; font-size: 12px; color: #64748b;">
                    ${item.importedAt ? new Date(item.importedAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' }) : '—'}
                  </td>
                  <td style="font-weight: 600; color: #0f172a; max-width: 220px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;" title="${item.filename}">
                    📄 ${item.filename || 'Report File'}
                  </td>
                  <td>
                    <span class="mkt-account-item-tag ${(item.marketplace || '').toLowerCase()}">
                      ${item.marketplace || 'Generic'}
                    </span>
                  </td>
                  <td style="font-weight: 600;">
                    ${item.accountName || item.accountId || '—'}
                  </td>
                  <td style="font-size: 12px; color: #475569;">
                    ${item.reportCategory === 'daily_summary' ? 'Daily Summary' : (item.reportType || 'Orders Report')}
                  </td>
                  <td style="font-weight: 700; color: #166534;">
                    +${item.importedCount || 0}
                  </td>
                  <td style="color: #64748b;">
                    ${item.skippedDuplicatesCount || 0}
                  </td>
                  <td>
                    <span class="upload-history-status-badge">✓ Ingested</span>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } catch (err) {
      historyContainer.innerHTML = `
        <div style="background: #fef2f2; border: 1px solid #fecaca; color: #991b1b; padding: 16px; border-radius: 8px; font-size: 13px;">
          Failed to load upload history: ${err.message}
        </div>
      `;
    }
  },

  renderAccountListHtml(accounts = [], selectedAccId = '', filterMkt = 'all', searchQ = '') {
    let filtered = accounts;

    if (filterMkt && filterMkt !== 'all') {
      filtered = filtered.filter(a => a.marketplace.toLowerCase() === filterMkt.toLowerCase());
    }

    if (searchQ && searchQ.trim()) {
      const q = searchQ.trim().toLowerCase();
      filtered = filtered.filter(a =>
        (a.accountName && a.accountName.toLowerCase().includes(q)) ||
        (a.id && a.id.toLowerCase().includes(q)) ||
        (a.marketplace && a.marketplace.toLowerCase().includes(q))
      );
    }

    if (filtered.length === 0) {
      return `<div class="mkt-no-accounts-msg">No seller accounts match your search.</div>`;
    }

    return filtered.map(acc => {
      const isSelected = selectedAccId === acc.id;
      const mktLower = (acc.marketplace || '').toLowerCase();
      const logoChar = this.getMarketplaceLogoChar(mktLower);

      return `
        <div class="mkt-account-item ${isSelected ? 'selected' : ''}" data-account-id="${acc.id}" data-marketplace="${mktLower}">
          <input type="checkbox" class="mkt-account-checkbox" data-account-id="${acc.id}" ${isSelected ? 'checked' : ''} aria-label="Select ${acc.accountName}">
          <span class="mkt-logo-dot ${mktLower}">${logoChar}</span>
          <div class="mkt-account-item-info">
            <span class="mkt-account-item-name">${acc.accountName} (${acc.id.toUpperCase()})</span>
            <span class="mkt-account-item-tag ${mktLower}">${acc.marketplace}</span>
          </div>
        </div>
      `;
    }).join('');
  },

  bindEvents(container) {
    // 1. Tab switching
    container.querySelectorAll('.uploads-pill-tab').forEach(tabBtn => {
      tabBtn.onclick = () => {
        const tab = tabBtn.getAttribute('data-tab');
        if (tab && tab !== this.activeTab) {
          this.activeTab = tab;
          this.renderContent(container);
        }
      };
    });

    if (this.activeTab !== 'upload_new') return;

    // 1b. Step 1: Marketplace Selector Pill Click
    container.querySelectorAll('#uploadMarketplacePills .upload-mkt-pill').forEach(pill => {
      pill.onclick = (e) => {
        e.stopPropagation();
        const mkt = pill.getAttribute('data-marketplace');
        if (mkt && mkt.toLowerCase() !== this.selectedMarketplace) {
          this.setMarketplace(mkt, container);
        }
      };
    });

    // 2. Step 1: Marketplace & Account Selector Floating Dropdown
    const btnTrigger = container.querySelector('#btnUploadSelectAccountTrigger');
    const panel = container.querySelector('#uploadDropdownPanel');
    const closeBtn = container.querySelector('#uploadDropdownCloseBtn');
    const searchInput = container.querySelector('#uploadAccountSearchInput');
    const clearBtn = container.querySelector('#uploadSearchClearBtn');
    const confirmBtn = container.querySelector('#btnUploadConfirmAccount');
    const listEl = container.querySelector('#uploadAccountList');
    const countBadge = container.querySelector('#uploadVisibleCountBadge');
    const selectAllCb = container.querySelector('#uploadSelectAllCheckbox');

    let stagedSelectedId = this.selectedAccountId;
    let stagedMarketplace = 'all';
    let stagedSearchQ = '';

    const refreshDropdownList = () => {
      if (!listEl) return;
      let visible = this.accounts;
      if (stagedMarketplace !== 'all') {
        visible = visible.filter(a => a.marketplace.toLowerCase() === stagedMarketplace.toLowerCase());
      }
      if (stagedSearchQ.trim()) {
        const q = stagedSearchQ.trim().toLowerCase();
        visible = visible.filter(a =>
          (a.accountName && a.accountName.toLowerCase().includes(q)) ||
          (a.id && a.id.toLowerCase().includes(q)) ||
          (a.marketplace && a.marketplace.toLowerCase().includes(q))
        );
      }

      if (countBadge) {
        countBadge.textContent = `${visible.length} account${visible.length === 1 ? '' : 's'}`;
      }

      if (selectAllCb) {
        selectAllCb.checked = visible.length > 0 && visible.every(a => a.id === stagedSelectedId);
      }

      listEl.innerHTML = this.renderAccountListHtml(this.accounts, stagedSelectedId, stagedMarketplace, stagedSearchQ);

      listEl.querySelectorAll('.mkt-account-item').forEach(item => {
        const accId = item.getAttribute('data-account-id');
        const cb = item.querySelector('.mkt-account-checkbox');

        const selectAcc = () => {
          stagedSelectedId = accId;
          listEl.querySelectorAll('.mkt-account-item').forEach(i => {
            const isMatch = i.getAttribute('data-account-id') === accId;
            i.classList.toggle('selected', isMatch);
            const c = i.querySelector('.mkt-account-checkbox');
            if (c) c.checked = isMatch;
          });
        };

        item.onclick = (e) => {
          if (e.target !== cb) selectAcc();
        };

        if (cb) {
          cb.onchange = (e) => {
            e.stopPropagation();
            selectAcc();
          };
        }
      });
    };

    const openDropdown = () => {
      if (!panel) return;
      stagedSelectedId = this.selectedAccountId;
      stagedMarketplace = this.selectedMarketplace || 'all';
      stagedSearchQ = '';

      container.querySelectorAll('#uploadMktFilterGrid .mkt-filter-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-mkt') === stagedMarketplace);
      });

      if (searchInput) searchInput.value = '';
      if (clearBtn) clearBtn.style.display = 'none';

      panel.style.display = 'block';
      if (btnTrigger) {
        btnTrigger.classList.add('open');
        btnTrigger.setAttribute('aria-expanded', 'true');
      }

      refreshDropdownList();

      // Viewport bounds check
      const rect = panel.getBoundingClientRect();
      if (rect.right > window.innerWidth - 14) {
        panel.style.left = 'auto';
        panel.style.right = '0';
      } else {
        panel.style.left = '0';
        panel.style.right = 'auto';
      }
    };

    const closeDropdown = () => {
      if (!panel) return;
      panel.style.display = 'none';
      if (btnTrigger) {
        btnTrigger.classList.remove('open');
        btnTrigger.setAttribute('aria-expanded', 'false');
      }
    };

    if (btnTrigger) {
      btnTrigger.onclick = (e) => {
        e.stopPropagation();
        if (panel && panel.style.display === 'block') {
          closeDropdown();
        } else {
          openDropdown();
        }
      };
    }

    if (closeBtn) {
      closeBtn.onclick = (e) => {
        e.stopPropagation();
        closeDropdown();
      };
    }

    container.querySelectorAll('#uploadMktFilterGrid .mkt-filter-btn').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        stagedMarketplace = btn.getAttribute('data-mkt') || 'all';
        container.querySelectorAll('#uploadMktFilterGrid .mkt-filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        refreshDropdownList();
      };
    });

    if (searchInput) {
      searchInput.onclick = (e) => e.stopPropagation();
      searchInput.oninput = () => {
        stagedSearchQ = searchInput.value;
        if (clearBtn) clearBtn.style.display = stagedSearchQ.length > 0 ? 'block' : 'none';
        refreshDropdownList();
      };
    }

    if (clearBtn) {
      clearBtn.onclick = (e) => {
        e.stopPropagation();
        if (searchInput) searchInput.value = '';
        stagedSearchQ = '';
        clearBtn.style.display = 'none';
        refreshDropdownList();
      };
    }

    if (confirmBtn) {
      confirmBtn.onclick = (e) => {
        e.stopPropagation();
        this.selectedAccountId = stagedSelectedId;
        const found = this.accounts.find(a => a.id === this.selectedAccountId);
        closeDropdown();
        if (found) {
          const accMkt = (found.marketplace || '').toLowerCase();
          if (accMkt && accMkt !== this.selectedMarketplace) {
            this.setMarketplace(accMkt, container);
            return;
          }
        }
        this.renderContent(container);
      };
    }

    const btnUploadAddAccount = container.querySelector('#btnUploadAddAccountModal');
    if (btnUploadAddAccount) {
      btnUploadAddAccount.onclick = (e) => {
        e.stopPropagation();
        closeDropdown();
        if (typeof window.showAddAccountModal === 'function') {
          window.showAddAccountModal(async (newAccount) => {
            this.accounts = [];
            const accountsRes = await API.salesReport.getAccounts().catch(() => ({ accounts: [] }));
            this.accounts = accountsRes.accounts || [];
            if (newAccount && newAccount.id) {
              this.selectedAccountId = newAccount.id;
              this.selectedMarketplace = (newAccount.marketplace || 'amazon').toLowerCase();
            }
            this.render(container);
          });
        }
      };
    }

    // Dismissal
    if (this._outsideClickHandler) window.removeEventListener('click', this._outsideClickHandler);
    this._outsideClickHandler = (e) => {
      if (panel && panel.style.display === 'block') {
        const anchor = container.querySelector('#uploadDropdownAnchor');
        if (anchor && !anchor.contains(e.target)) closeDropdown();
      }
    };
    window.addEventListener('click', this._outsideClickHandler);

    if (this._escapeKeyHandler) window.removeEventListener('keydown', this._escapeKeyHandler);
    this._escapeKeyHandler = (e) => {
      if (e.key === 'Escape' && panel && panel.style.display === 'block') closeDropdown();
    };
    window.addEventListener('keydown', this._escapeKeyHandler);

    // 3. Step 2: Upload Type Card Click
    container.querySelectorAll('.upload-type-card').forEach(card => {
      card.onclick = () => {
        const typeId = card.getAttribute('data-type');
        if (typeId && typeId !== this.selectedUploadType) {
          this.selectedUploadType = typeId;
          this.selectedFiles = [];
          this.renderContent(container);
        }
      };
    });

    // 4. Step 3: Dashed File Upload Dropzone
    const dropzone = container.querySelector('#uploadDropzone');
    const fileInput = container.querySelector('#fileUploadInput');
    const errorDiv = container.querySelector('#uploadFileError');

    const showFileError = (msg) => {
      if (errorDiv) {
        errorDiv.textContent = msg;
        errorDiv.style.display = 'block';
      }
    };

    const clearFileError = () => {
      if (errorDiv) {
        errorDiv.textContent = '';
        errorDiv.style.display = 'none';
      }
    };

    if (dropzone && fileInput) {
      dropzone.onclick = () => {
        if (window.isDemoMode) {
          API.toast('Disabled in Public Demo: File uploads, imports, account edits, and data-changing actions are locked in demo mode.', 'error');
          return;
        }
        fileInput.click();
      };

      ['dragenter', 'dragover'].forEach(name => {
        dropzone.addEventListener(name, (e) => {
          e.preventDefault();
          if (!window.isDemoMode) dropzone.classList.add('dragover');
        });
      });

      ['dragleave', 'drop'].forEach(name => {
        dropzone.addEventListener(name, (e) => {
          e.preventDefault();
          dropzone.classList.remove('dragover');
        });
      });

      dropzone.addEventListener('drop', (e) => {
        if (window.isDemoMode) {
          API.toast('Disabled in Public Demo: File uploads, imports, account edits, and data-changing actions are locked in demo mode.', 'error');
          return;
        }
        const files = Array.from(e.dataTransfer.files || []);
        this.handleFilesAdded(files, container);
      });

      fileInput.onchange = () => {
        const files = Array.from(fileInput.files || []);
        this.handleFilesAdded(files, container);
        fileInput.value = ''; // Reset so the same file can be re-selected if removed
      };
    }

    // 5. File Removal Click
    container.querySelectorAll('.btn-remove-file').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const idx = parseInt(btn.getAttribute('data-file-idx'), 10);
        if (!isNaN(idx) && idx >= 0 && idx < this.selectedFiles.length) {
          this.selectedFiles.splice(idx, 1);
          this.updateFilesUi(container);
        }
      };
    });

    // 6. Clear all selected files
    const btnClear = container.querySelector('#btnClearSelectedFiles');
    if (btnClear) {
      btnClear.onclick = () => {
        this.selectedFiles = [];
        this.updateFilesUi(container);
      };
    }

    // 7. Upload & Process Action Button
    const btnProcess = container.querySelector('#btnProcessUpload');
    if (btnProcess) {
      btnProcess.onclick = () => this.runUploadProcess(container);
    }
  },

  handleFilesAdded(newFiles, container) {
    const errorDiv = container.querySelector('#uploadFileError');
    if (errorDiv) {
      errorDiv.textContent = '';
      errorDiv.style.display = 'none';
    }

    if (!newFiles || newFiles.length === 0) return;

    const activeType = this.uploadTypes.find(t => t.id === this.selectedUploadType) || this.uploadTypes[0];
    const allowedExts = activeType.extensions.map(e => e.replace('.', '').toLowerCase());
    const maxSizeBytes = activeType.maxSizeMb * 1024 * 1024;

    const validated = [];
    const errors = [];

    for (const f of newFiles) {
      const ext = (f.name.split('.').pop() || '').toLowerCase();
      if (!allowedExts.includes(ext)) {
        errors.push(`'${f.name}': Unsupported format '.${ext}'. Allowed for ${activeType.title}: ${activeType.extensions.join(', ')}`);
        continue;
      }
      if (f.size > maxSizeBytes) {
        errors.push(`'${f.name}': File size (${(f.size / (1024 * 1024)).toFixed(1)} MB) exceeds the ${activeType.maxSizeMb}MB limit.`);
        continue;
      }
      if (f.size === 0) {
        errors.push(`'${f.name}' is an empty file (0 bytes).`);
        continue;
      }
      validated.push(f);
    }

    if (errors.length > 0 && errorDiv) {
      errorDiv.innerHTML = errors.map(e => `<div>⚠️ ${e}</div>`).join('');
      errorDiv.style.display = 'block';
    }

    if (validated.length > 0) {
      // Append unique files
      for (const vf of validated) {
        const exists = this.selectedFiles.some(existing => existing.name === vf.name && existing.size === vf.size);
        if (!exists) {
          this.selectedFiles.push(vf);
        }
      }
      this.updateFilesUi(container);
    }
  },

  updateFilesUi(container) {
    const filesContainer = container.querySelector('#selectedFilesContainer');
    const actionsArea = container.querySelector('#uploadActionsArea');
    const previewContainer = container.querySelector('#uploadPreviewContainer');

    if (filesContainer) {
      filesContainer.innerHTML = this.renderSelectedFilesListHtml();
      filesContainer.style.display = this.selectedFiles.length > 0 ? 'flex' : 'none';

      // Re-bind removal buttons
      filesContainer.querySelectorAll('.btn-remove-file').forEach(btn => {
        btn.onclick = (e) => {
          e.stopPropagation();
          const idx = parseInt(btn.getAttribute('data-file-idx'), 10);
          if (!isNaN(idx) && idx >= 0 && idx < this.selectedFiles.length) {
            this.selectedFiles.splice(idx, 1);
            this.updateFilesUi(container);
          }
        };
      });
    }

    if (actionsArea) {
      actionsArea.style.display = this.selectedFiles.length > 0 ? 'flex' : 'none';
      const summaryText = actionsArea.querySelector('div');
      if (summaryText) {
        const curAcc = this.accounts.find(a => a.id === this.selectedAccountId) || this.accounts[0];
        const accCode = curAcc ? curAcc.id.toUpperCase() : 'AMZ_CARTMAN';
        summaryText.innerHTML = `Selected <strong>${this.selectedFiles.length} file${this.selectedFiles.length === 1 ? '' : 's'}</strong> for target account <strong>${accCode}</strong>.`;
      }
    }

    if (previewContainer && this.selectedFiles.length === 0) {
      previewContainer.innerHTML = '';
    }
  },

  getMarketplaceName(mkt) {
    const map = { amazon: 'Amazon', flipkart: 'Flipkart', meesho: 'Meesho', blinkit: 'Blinkit' };
    return map[(mkt || '').toLowerCase()] || 'Amazon';
  },

  async runUploadProcess(container) {
    if (this.selectedFiles.length === 0) {
      if (typeof API !== 'undefined' && API.toast) {
        API.toast('Please select at least one file to upload.', 'error');
      }
      return;
    }

    const file = this.selectedFiles[0];
    return this.showConfirmationPopup(file, container);
  },

  /**
   * Smart Report Detection & Validation Confirmation Popup
   * Displays all 6 required verification attributes and enforces strict 6-rule validation.
   */
  async showConfirmationPopup(file, container) {
    if (!file) {
      if (this.selectedFiles && this.selectedFiles.length > 0) {
        file = this.selectedFiles[0];
      } else {
        if (typeof API !== 'undefined' && API.toast) API.toast('Please select a file to inspect.', 'error');
        return;
      }
    }

    if (typeof document === 'undefined') {
      return; // Safe for non-browser / VM test contexts
    }

    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) {
      console.warn('Modal containers (#appModal, #modalCard) not found in DOM.');
      return;
    }

    // 1. Resolve target seller account, marketplace, and upload type
    const targetAccount = (this.accounts || []).find(a => a.id === this.selectedAccountId) || (this.accounts && this.accounts[0]) || null;
    const accountCode = targetAccount ? targetAccount.id.toUpperCase() : (this.selectedAccountId ? String(this.selectedAccountId).toUpperCase() : 'AMZ_CARTMAN');
    const accountDisplayName = targetAccount ? targetAccount.accountName : accountCode;

    const selectedMkt = (this.selectedMarketplace || (targetAccount ? targetAccount.marketplace : 'amazon')).toLowerCase();
    const selectedMktName = this.getMarketplaceName(selectedMkt);

    const availableTypes = this.getReportTypes ? this.getReportTypes(selectedMkt) : (this.uploadTypes || []);
    const activeType = availableTypes.find(t => t.id === this.selectedUploadType) || availableTypes[0] || { id: this.selectedUploadType || 'payments', title: `${selectedMktName} Payments` };
    const selectedUploadTitle = activeType.title ? `${selectedMktName} ${activeType.title}` : `${selectedMktName} Report`;

    const formattedSize = this.formatBytes(file.size || 0);

    // 2. Render initial modal structure with all 6 required fields
    card.innerHTML = `
      <div class="modal-header">
        <div style="display: flex; align-items: center; gap: 10px;">
          <span style="font-size: 22px;">🛡️</span>
          <div>
            <div class="modal-title" style="font-size: 17px; font-weight: 800; color: #0f172a;">Upload Confirmation & Verification</div>
            <div style="font-size: 12.5px; color: #64748b; margin-top: 2px;">Smart content inspection, marketplace matching, and schema validation</div>
          </div>
        </div>
        <button class="btn-close-modal" id="btnCloseUploadModal" aria-label="Close modal">✕</button>
      </div>

      <div class="modal-body" style="padding: 20px;">
        <!-- Details Grid: 6 Required Verification Attributes -->
        <div class="upload-confirm-grid" id="uploadConfirmGrid">
          <!-- 1. Uploading to Account -->
          <div class="upload-confirm-item">
            <div class="upload-confirm-label">Uploading to Account</div>
            <div class="upload-confirm-value" id="valUploadingToAccount">
              <span class="mkt-account-code" id="valAccountCode" style="font-weight: 800; color: #0f172a;">${accountCode}</span>
              <span style="font-size: 12px; color: #64748b; font-weight: 500;" id="valAccountSub">(${accountDisplayName})</span>
            </div>
          </div>

          <!-- 2. Marketplace -->
          <div class="upload-confirm-item">
            <div class="upload-confirm-label">Marketplace</div>
            <div class="upload-confirm-value" id="valMarketplace">
              <span id="valMarketplaceText">${selectedMktName}</span>
            </div>
          </div>

          <!-- 3. Selected Upload Type -->
          <div class="upload-confirm-item">
            <div class="upload-confirm-label">Selected Upload Type</div>
            <div class="upload-confirm-value" id="valSelectedUploadType">
              <span id="valSelectedUploadTypeText">${selectedUploadTitle}</span>
            </div>
          </div>

          <!-- 4. Detected Report Type -->
          <div class="upload-confirm-item">
            <div class="upload-confirm-label">Detected Report Type</div>
            <div class="upload-confirm-value" id="valDetectedReportType">
              <span id="valDetectedReportTypeText" style="color: #64748b; font-weight: 600;">⏳ Inspecting file content...</span>
            </div>
          </div>

          <!-- 5. File Name & Size -->
          <div class="upload-confirm-item">
            <div class="upload-confirm-label">File Name & Size</div>
            <div class="upload-confirm-value" id="valFileName">
              📄 <span id="valFileNameText" style="margin-left: 2px;">${file.name}</span>
              <span style="font-size: 12px; color: #64748b; font-weight: 500;" id="valFileSizeText">(${formattedSize})</span>
            </div>
          </div>

          <!-- 6. Validation Status -->
          <div class="upload-confirm-item">
            <div class="upload-confirm-label">Validation Status</div>
            <div class="upload-confirm-value" id="valValidationStatus">
              <span class="upload-validation-status-pill checking" id="valValidationStatusPill">
                ⏳ Validating...
              </span>
            </div>
          </div>
        </div>

        <!-- Structure & Heading Analysis Area -->
        <div id="confirmInspectionDetailsArea" style="display: none; margin-top: 14px; border: 1px solid #e2e8f0; border-radius: 8px; background: #f8fafc; padding: 12px 14px;"></div>

        <!-- Status / Error Banner -->
        <div id="confirmValidationBanner" class="upload-confirm-banner warning" style="margin-top: 16px;">
          <span style="font-size: 18px;" id="confirmBannerIcon">⏳</span>
          <div id="confirmBannerContent" style="font-size: 13px; font-weight: 500; line-height: 1.45;">
            Inspecting file contents, verifying signatures, and validating columns against ${selectedMktName} parser specifications...
          </div>
        </div>

        <!-- Optional Extracted Metrics Area -->
        <div id="confirmPreviewMetricsArea" style="display: none; margin-top: 14px;"></div>
      </div>

      <div class="modal-footer" style="display: flex; justify-content: flex-end; align-items: center; gap: 10px; padding: 14px 20px; border-top: 1px solid #f1f5f9; background: #fafafa; border-radius: 0 0 12px 12px;">
        <button type="button" class="btn-secondary" id="btnCancelUpload" style="padding: 9px 18px; border: 1.5px solid #cbd5e1; background: #ffffff; border-radius: 8px; font-size: 13px; font-weight: 600; cursor: pointer; color: #475569; display: inline-flex; align-items: center; gap: 6px;">
          <span>✕ Cancel Upload</span>
        </button>
        <button type="button" class="btn-primary" id="btnConfirmUpload" disabled style="padding: 9px 22px; background: #94a3b8; color: #ffffff; border: none; border-radius: 8px; font-size: 13px; font-weight: 700; cursor: not-allowed; display: inline-flex; align-items: center; gap: 6px;">
          <span>Confirm Upload</span>
        </button>
      </div>
    `;

    modal.classList.add('active');

    let abortController = (typeof AbortController !== 'undefined') ? new AbortController() : null;
    let isUploading = false;

    // Cancellation logic: Closes popup safely and cancels pending import without touching existing data
    const handleCancel = () => {
      if (isUploading && abortController) {
        abortController.abort();
      }
      modal.classList.remove('active');
      card.innerHTML = '';
      if (typeof API !== 'undefined' && API.toast) {
        API.toast('Upload cancelled.', 'info');
      }
    };

    const btnCancel = card.querySelector('#btnCancelUpload');
    const btnClose = card.querySelector('#btnCloseUploadModal');
    if (btnCancel) btnCancel.onclick = handleCancel;
    if (btnClose) btnClose.onclick = handleCancel;

    // Elements to update after validation
    const detectedReportEl = card.querySelector('#valDetectedReportTypeText');
    const statusPillEl = card.querySelector('#valValidationStatusPill');
    const bannerEl = card.querySelector('#confirmValidationBanner');
    const bannerIcon = card.querySelector('#confirmBannerIcon');
    const bannerContent = card.querySelector('#confirmBannerContent');
    const inspectArea = card.querySelector('#confirmInspectionDetailsArea');
    const metricsArea = card.querySelector('#confirmPreviewMetricsArea');
    const btnConfirm = card.querySelector('#btnConfirmUpload');

    // 3. Call Validation Endpoint
    let valResult = null;

    try {
      const formData = new FormData();
      formData.append('reportFile', file);
      if (targetAccount) {
        formData.append('accountId', targetAccount.id);
      } else if (this.selectedAccountId) {
        formData.append('accountId', this.selectedAccountId);
      }
      formData.append('marketplace', selectedMkt);
      formData.append('uploadType', activeType.id);

      valResult = await API.salesReport.validate(formData);
    } catch (err) {
      valResult = {
        canConfirm: false,
        validationStatus: 'error',
        error: err.message || 'Validation request failed.',
        detectedReportTitle: 'Unable to identify report type'
      };
    }

    // 4. Update Popup with Inspection & Validation Results
    if (!valResult) {
      valResult = {
        canConfirm: false,
        validationStatus: 'error',
        error: 'Unable to identify report type. Please select the correct report and upload a supported file.',
        detectedReportTitle: 'Unable to identify report type'
      };
    }

    // Update account display if resolved
    if (valResult.selectedAccountId) {
      const accCodeEl = card.querySelector('#valAccountCode');
      if (accCodeEl) accCodeEl.textContent = valResult.selectedAccountId;
    }

    // Update Detected Report Type
    const detectedTitle = valResult.detectedReportTitle || (valResult.detectedReportType ? `${selectedMktName} ${valResult.detectedReportType}` : 'Unable to identify report type');
    if (detectedReportEl) {
      detectedReportEl.textContent = detectedTitle;
      detectedReportEl.style.color = valResult.canConfirm ? '#0f172a' : (valResult.detectedReportType ? '#b45309' : '#dc2626');
      detectedReportEl.style.fontWeight = '700';
    }

    // Render Structure & Heading Analysis Section
    if (inspectArea && (valResult.headerRowIndex || valResult.columnsCount || (valResult.matchedHeadings && valResult.matchedHeadings.length > 0))) {
      inspectArea.style.display = 'block';
      const hRow = valResult.headerRowIndex ? `Row ${valResult.headerRowIndex}` : 'Row 1';
      const colsCount = valResult.columnsCount || (valResult.headers ? valResult.headers.length : 0);
      const rowsCount = valResult.dataRowsCount !== undefined ? valResult.dataRowsCount : 0;
      const matched = valResult.matchedHeadings || [];
      const missing = valResult.missingColumns || [];
      const warnList = valResult.warnings || [];

      inspectArea.innerHTML = `
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
          <span style="font-size: 11px; font-weight: 800; color: #475569; text-transform: uppercase; letter-spacing: 0.5px;">Structure & Heading Analysis</span>
          <span style="font-size: 11.5px; font-weight: 700; color: #64748b;">Header Row: <strong style="color: #0f172a;">${hRow}</strong></span>
        </div>
        <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 8px; margin-bottom: 8px;">
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 10px;">
            <div style="font-size: 10.5px; color: #64748b; font-weight: 600;">Data Rows</div>
            <div style="font-size: 14px; font-weight: 800; color: #0f172a;">${rowsCount}</div>
          </div>
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 10px;">
            <div style="font-size: 10.5px; color: #64748b; font-weight: 600;">Columns</div>
            <div style="font-size: 14px; font-weight: 800; color: #0f172a;">${colsCount}</div>
          </div>
          <div style="background: #ffffff; border: 1px solid #e2e8f0; border-radius: 6px; padding: 6px 10px;">
            <div style="font-size: 10.5px; color: #64748b; font-weight: 600;">Matched Headings</div>
            <div style="font-size: 14px; font-weight: 800; color: ${matched.length >= 4 ? '#166534' : '#b45309'};">${matched.length}</div>
          </div>
        </div>
        ${matched.length > 0 ? `
          <div style="font-size: 11px; color: #475569; margin-top: 6px; line-height: 1.4;">
            <span style="font-weight: 700;">Matched Headings: </span>${matched.slice(0, 10).join(', ')}${matched.length > 10 ? ` +${matched.length - 10} more` : ''}
          </div>
        ` : ''}
        ${missing.length > 0 ? `
          <div style="margin-top: 8px; font-size: 11.5px; color: #991b1b; background: #fef2f2; border: 1px solid #fecaca; border-radius: 6px; padding: 6px 10px;">
            <strong>Missing Required Headings:</strong> ${missing.join(', ')}
          </div>
        ` : ''}
        ${warnList.length > 0 ? `
          <div style="margin-top: 8px; font-size: 11.5px; color: #92400e; background: #fffbeb; border: 1px solid #fde68a; border-radius: 6px; padding: 6px 10px;">
            <div style="font-weight: 700; margin-bottom: 2px;">⚠️ Inspection Notes / Warnings:</div>
            <ul style="margin: 0; padding-left: 16px;">
              ${warnList.map(w => `<li>${w}</li>`).join('')}
            </ul>
          </div>
        ` : ''}
      `;
    }

    // Check validation result
    if (valResult.canConfirm) {
      // SUCCESS: All 6 validations passed
      if (statusPillEl) {
        statusPillEl.className = 'upload-validation-status-pill passed';
        statusPillEl.innerHTML = '✓ Matched & Verified';
      }

      if (bannerEl) {
        bannerEl.className = 'upload-confirm-banner success';
        if (bannerIcon) bannerIcon.textContent = '✅';
        if (bannerContent) {
          bannerContent.innerHTML = `
            <div>
              <div style="font-weight: 700; color: #166534; margin-bottom: 2px;">All Validations Passed</div>
              <div>This file is verified as <strong>${detectedTitle}</strong> matching your selected account <strong>${valResult.selectedAccountId || accountCode}</strong>. Ready for ingestion.</div>
            </div>
          `;
        }
      }

      // Show preview metrics if returned by backend
      if (valResult.extractionPreview && metricsArea) {
        const ep = valResult.extractionPreview;
        const fInr = (v) => (typeof API !== 'undefined' && API.formatInr) ? API.formatInr(v) : `₹${v}`;
        metricsArea.style.display = 'block';
        metricsArea.innerHTML = `
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 12px; display: grid; grid-template-columns: repeat(auto-fit, minmax(130px, 1fr)); gap: 10px;">
            <div>
              <div style="font-size: 11px; color: #64748b; font-weight: 700; text-transform: uppercase;">Valid Records</div>
              <div style="font-size: 18px; font-weight: 800; color: #0f172a;">${ep.validRowsCount || 0}</div>
            </div>
            ${ep.totalGrossSales !== null ? `
              <div>
                <div style="font-size: 11px; color: #64748b; font-weight: 700; text-transform: uppercase;">Gross Sales</div>
                <div style="font-size: 18px; font-weight: 800; color: #166534;">${fInr(ep.totalGrossSales)}</div>
              </div>
            ` : ''}
            ${ep.dateRange && ep.dateRange.startDate ? `
              <div>
                <div style="font-size: 11px; color: #64748b; font-weight: 700; text-transform: uppercase;">Date Range</div>
                <div style="font-size: 12px; font-weight: 700; color: #0f172a; margin-top: 3px;">${ep.dateRange.startDate} to ${ep.dateRange.endDate || ep.dateRange.startDate}</div>
              </div>
            ` : ''}
          </div>
          ${valResult.isDuplicateFile ? `
            <div style="margin-top: 8px; font-size: 12px; color: #b45309; background: #fffbeb; border: 1px solid #fde68a; padding: 6px 12px; border-radius: 6px;">
              ⚠️ Note: An identical file checksum was previously imported. Existing duplicate rows will be skipped automatically during ingestion.
            </div>
          ` : ''}
        `;
      }

      // Enable Confirm Upload Button
      if (btnConfirm) {
        btnConfirm.disabled = false;
        btnConfirm.style.background = '#16a34a';
        btnConfirm.style.cursor = 'pointer';
        btnConfirm.innerHTML = '<span>✓ Confirm Upload</span>';
      }
    } else {
      // FAILED: Display specific error message
      const errStatus = valResult.validationStatus || 'error';
      let pillText = '❌ Validation Failed';
      let pillClass = 'mismatch';

      if (errStatus === 'report_type_mismatch') {
        pillText = '❌ Report Type Mismatch';
        pillClass = 'mismatch';
      } else if (errStatus === 'marketplace_mismatch') {
        pillText = '❌ Marketplace Mismatch';
        pillClass = 'mismatch';
      } else if (errStatus === 'unidentified') {
        pillText = '❌ Unable to Identify';
        pillClass = 'error';
      } else if (errStatus === 'inactive_account') {
        pillText = '❌ Account Inactive';
        pillClass = 'error';
      } else if (errStatus === 'missing_columns') {
        pillText = '❌ Missing Columns';
        pillClass = 'error';
      } else if (errStatus === 'unsupported_format') {
        pillText = '⚠️ Unsupported Parser';
        pillClass = 'error';
      } else if (errStatus === 'invalid_filename') {
        pillText = '❌ Invalid Filename';
        pillClass = 'mismatch';
      } else if (errStatus === 'sample_filename_required') {
        pillText = '⚠️ Sample Filename Required';
        pillClass = 'warning';
      }

      if (statusPillEl) {
        statusPillEl.className = `upload-validation-status-pill ${pillClass}`;
        statusPillEl.innerHTML = pillText;
      }

      if (bannerEl) {
        bannerEl.className = 'upload-confirm-banner error';
        if (bannerIcon) bannerIcon.textContent = '❌';
        if (bannerContent) {
          bannerContent.innerHTML = `
            <div>
              <div style="font-weight: 700; color: #991b1b; margin-bottom: 3px;">Validation Error</div>
              <div style="color: #7f1d1d;">${valResult.error || 'The report does not match the required format or account.'}</div>
            </div>
          `;
        }
      }

      // Keep Confirm Upload Button Strictly Disabled
      if (btnConfirm) {
        btnConfirm.disabled = true;
        btnConfirm.style.background = '#94a3b8';
        btnConfirm.style.cursor = 'not-allowed';
        btnConfirm.innerHTML = '<span>Confirm Upload (Disabled)</span>';
      }
    }

    // 5. Wire up Confirm Upload Action
    if (btnConfirm) {
      btnConfirm.onclick = async () => {
        if (btnConfirm.disabled || !valResult || !valResult.canConfirm || isUploading) return;

        isUploading = true;
        btnConfirm.disabled = true;
        btnConfirm.innerHTML = '<span>⏳ Ingesting Records...</span>';
        if (btnCancel) btnCancel.disabled = true;
        if (btnClose) btnClose.disabled = true;

        // Cost sheet upload handling
        if (activeType.id === 'cost_sheet') {
          try {
            const text = await file.text();
            const lines = text.split(/\r?\n/).filter(l => l.trim().length > 0);
            if (lines.length < 2) throw new Error('Cost sheet must include a header and at least one data row.');

            const skuCosts = {};
            let count = 0;
            for (let i = 1; i < lines.length; i++) {
              const parts = lines[i].split(',').map(p => p.trim().replace(/^["']|["']$/g, ''));
              if (parts.length >= 2 && parts[0]) {
                const sku = parts[0];
                const name = parts[1] || sku;
                const cost = parseFloat(parts[2]) || 0;
                const packaging = parseFloat(parts[3]) || 0;
                const other = parseFloat(parts[4]) || 0;
                skuCosts[sku] = { name, cost, packaging, other };
                count++;
              }
            }

            if (count === 0) throw new Error('No valid SKU rows parsed.');

            if (typeof localStorage !== 'undefined') {
              localStorage.setItem('cartman_sku_costs', JSON.stringify(skuCosts));
            }

            // Render success state inside modal
            card.innerHTML = `
              <div class="modal-body" style="padding: 36px 24px; text-align: center;">
                <div style="font-size: 48px; margin-bottom: 12px;">🎉</div>
                <h3 style="font-size: 19px; font-weight: 800; color: #065f46; margin: 0 0 8px 0;">
                  SKU Cost Catalog Applied Successfully!
                </h3>
                <p style="font-size: 13.5px; color: #334155; max-width: 480px; margin: 0 auto 18px auto; line-height: 1.5;">
                  Configured landed unit costs for <strong>${count} SKUs</strong>. All net profit calculations across dashboard tabs reflect these costs.
                </p>
                <div style="display: flex; justify-content: center; gap: 12px; margin-top: 24px;">
                  <button type="button" class="btn-secondary" id="btnCostSheetDone" style="padding: 10px 20px; border: 1.5px solid #cbd5e1; background: #fff; border-radius: 8px; font-size: 13.5px; font-weight: 600; cursor: pointer;">
                    Close
                  </button>
                  <button type="button" class="btn-primary" id="btnCostSheetDashboard" style="padding: 10px 22px; background: #059669; color: #fff; border: none; border-radius: 8px; font-size: 13.5px; font-weight: 700; cursor: pointer;">
                    📊 View Dashboard Metrics
                  </button>
                </div>
              </div>
            `;

            if (typeof API !== 'undefined' && API.toast) API.toast(`Saved costs for ${count} SKUs!`, 'success');

            const btnDone = card.querySelector('#btnCostSheetDone');
            const btnDash = card.querySelector('#btnCostSheetDashboard');
            if (btnDone) btnDone.onclick = () => { modal.classList.remove('active'); modalCard.innerHTML = ''; };
            if (btnDash) btnDash.onclick = () => {
              modal.classList.remove('active');
              modalCard.innerHTML = '';
              if (window.AppState && window.AppState.setActiveView) window.AppState.setActiveView('dashboard');
            };
            return;
          } catch (costErr) {
            isUploading = false;
            btnConfirm.disabled = false;
            btnConfirm.innerHTML = '<span>✓ Confirm Upload</span>';
            if (btnCancel) btnCancel.disabled = false;
            if (btnClose) btnClose.disabled = false;
            if (bannerEl) {
              bannerEl.className = 'upload-confirm-banner error';
              if (bannerContent) bannerContent.innerHTML = `<div><strong>Cost Sheet Error:</strong> ${costErr.message}</div>`;
            }
            if (typeof API !== 'undefined' && API.toast) API.toast(costErr.message, 'error');
            return;
          }
        }

        // Standard Report Ingestion
        try {
          const importFormData = new FormData();
          importFormData.append('reportFile', file);
          if (targetAccount) {
            importFormData.append('accountId', targetAccount.id);
          } else if (this.selectedAccountId) {
            importFormData.append('accountId', this.selectedAccountId);
          }
          importFormData.append('marketplace', selectedMkt);
          importFormData.append('uploadType', activeType.id);

          const importRes = await API.salesReport.import(importFormData, {
            signal: abortController ? abortController.signal : undefined
          });

          // Render Success Screen inside Modal Card
          card.innerHTML = `
            <div class="modal-body" style="padding: 36px 24px; text-align: center;">
              <div style="font-size: 52px; margin-bottom: 12px;">🎉</div>
              <h3 style="font-size: 20px; font-weight: 800; color: #166534; margin: 0 0 8px 0;">
                Report Ingested Successfully!
              </h3>
              <p style="font-size: 14px; color: #334155; max-width: 520px; margin: 0 auto 18px auto; line-height: 1.5;">
                ${importRes.message || 'Records successfully imported into database.'}
              </p>

              <div style="display: inline-flex; align-items: center; gap: 16px; background: #f0fdf4; border: 1.5px solid #bbf7d0; padding: 10px 22px; border-radius: 24px; font-size: 13.5px; font-weight: 700; color: #166534; margin-bottom: 24px;">
                <span>Imported: <strong>+${importRes.importedCount || 0}</strong></span>
                <span>•</span>
                <span>Duplicates Skipped: <strong>${importRes.skippedDuplicatesCount || 0}</strong></span>
              </div>

              <div style="display: flex; justify-content: center; gap: 14px;">
                <button type="button" class="btn-secondary" id="btnUploadModalAnother" style="padding: 10px 20px; border: 1.5px solid #cbd5e1; background: #ffffff; border-radius: 8px; font-size: 13.5px; font-weight: 600; cursor: pointer;">
                  Upload Another File
                </button>
                <button type="button" class="btn-primary" id="btnUploadModalDashboard" style="padding: 10px 24px; background: #2563eb; color: #ffffff; border: none; border-radius: 8px; font-size: 13.5px; font-weight: 700; cursor: pointer;">
                  📊 View in Dashboard
                </button>
              </div>
            </div>
          `;

          if (typeof API !== 'undefined' && API.toast) {
            API.toast('Report successfully imported into database!', 'success');
          }

          const btnAnother = card.querySelector('#btnUploadModalAnother');
          const btnDash = card.querySelector('#btnUploadModalDashboard');

          if (btnAnother) {
            btnAnother.onclick = () => {
              modal.classList.remove('active');
              card.innerHTML = '';
              this.selectedFiles = [];
              if (container) this.render(container);
            };
          }

          if (btnDash) {
            btnDash.onclick = () => {
              modal.classList.remove('active');
              card.innerHTML = '';
              if (window.AppState && window.AppState.setActiveView) {
                window.AppState.setActiveView('dashboard');
              }
            };
          }
        } catch (importErr) {
          isUploading = false;
          btnConfirm.disabled = false;
          btnConfirm.innerHTML = '<span>✓ Confirm Upload</span>';
          if (btnCancel) btnCancel.disabled = false;
          if (btnClose) btnClose.disabled = false;

          if (bannerEl) {
            bannerEl.className = 'upload-confirm-banner error';
            if (bannerContent) {
              bannerContent.innerHTML = `
                <div>
                  <div style="font-weight: 700; color: #991b1b; margin-bottom: 3px;">Ingestion Error</div>
                  <div style="color: #7f1d1d;">${importErr.message || 'Import failed.'}</div>
                </div>
              `;
            }
          }

          if (typeof API !== 'undefined' && API.toast) {
            API.toast(importErr.message || 'Import failed.', 'error');
          }
        }
      };
    }
  }
};

SalesReportUploadView.showUploadConfirmation = function(file, container) {
  return SalesReportUploadView.showConfirmationPopup(file, container);
};

window.SalesReportUploadView = SalesReportUploadView;
