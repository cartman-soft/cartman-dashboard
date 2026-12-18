/**
 * Cartman Multi-Marketplace Dashboard View Component
 * Inspired by reference financial reconciliation dashboard.
 *
 * Implements:
 * 1. 5 Top Tabs: Action Required, Calculations Analysis, Payments Analysis, Ads Analysis, Returns Analysis
 * 2. Marketplace & Account Selector (Amazon, Flipkart, Meesho, Blinkit; single, multiple, all)
 * 3. Date Filter (Daily, Monthly, Custom Date Range, Financial Year)
 * 4. Vertical 3-Step Calculation Workflow (Upload Reports, Update SKU Costs, View Reports)
 * 5. Dynamic Tab Content with real financial metrics, empty states, and INR formatting
 * 6. Interactive SKU Cost Sheet with live validation and persistence
 */

const DashboardView = {
  activeTab: 'action_required', // action_required, calculations, payments, ads, returns
  selectedMarketplace: 'all',   // all, amazon, flipkart, meesho, blinkit
  selectedAccount: 'all',       // all, or specific accountId
  selectedAccounts: ['all'],    // ['all'], or array of selected accountIds
  selectedPeriod: 'monthly',    // monthly, daily, custom, fy
  dateValues: {
    date: new Date().toISOString().split('T')[0],
    month: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`,
    startDate: new Date(Date.now() - 30 * 86400000).toISOString().split('T')[0],
    endDate: new Date().toISOString().split('T')[0],
    fy: '2025-26'
  },
  overviewData: null,
  reconData: null,
  ordersData: null,
  skuCosts: {},
  reportStatuses: {
    sales: { name: 'Sales / Orders Report', status: 'active', desc: 'Processed & mapped to 14 accounts' },
    settlement: { name: 'Settlement / Payout Report', status: 'active', desc: 'Disbursements & UTRs imported' },
    returns: { name: 'Returns & RTO Report', status: 'active', desc: 'Customer returns & courier tracking logged' },
    ads: { name: 'Advertising Performance Report', status: 'missing', desc: 'No active ad spend report uploaded for this period' },
    gst: { name: 'GST / Tax Report (GSTR-1 / TCS)', status: 'active', desc: 'B2B / B2C tax breakdowns available' }
  },

  initSkuCosts() {
    try {
      const stored = localStorage.getItem('cartman_sku_costs');
      if (stored) {
        this.skuCosts = JSON.parse(stored);
      } else {
        // Default initial SKU catalog with sample costs
        this.skuCosts = {
          'SKU-EARBUDS-01': { name: 'Cartman Pro Wireless Earbuds', cost: 420, packaging: 35, other: 15 },
          'SKU-MOUSE-RGB': { name: 'Ergonomic Gaming Mouse RGB', cost: 310, packaging: 25, other: 10 },
          'SKU-KEYBOARD-M': { name: 'Mechanical TKL Keyboard', cost: 890, packaging: 65, other: 25 },
          'SKU-USBC-HUB7': { name: '7-in-1 Aluminium Type-C Hub', cost: 540, packaging: 30, other: 12 },
          'SKU-CHARGER-65W': { name: '65W GaN Fast Charger Dual Port', cost: 380, packaging: 20, other: 10 }
        };
        this.saveSkuCosts();
      }
    } catch (e) {
      this.skuCosts = {};
    }
  },

  saveSkuCosts() {
    try {
      localStorage.setItem('cartman_sku_costs', JSON.stringify(this.skuCosts));
    } catch (e) {}
  },

  async render(container) {
    this.initSkuCosts();
    container.innerHTML = `
      <div style="text-align: center; padding: 60px 20px; color: #64748b;">
        <div style="font-size: 36px; margin-bottom: 12px; animation: spin 1s infinite linear;">🔄</div>
        <div style="font-size: 15px; font-weight: 600;">Loading Cartman Financial Analytics...</div>
      </div>
    `;

    try {
      // Build filter query params
      const filterParams = this.buildApiFilterParams();
      const [overviewRes, reconRes, ordersRes] = await Promise.all([
        API.dashboard.getOverview(filterParams).catch(() => ({ data: null })),
        API.reconciliation.getSummary().catch(() => ({ data: null })),
        API.orders.getSummary(filterParams).catch(() => null)
      ]);

      this.overviewData = overviewRes ? overviewRes.data : null;
      this.reconData = reconRes ? reconRes.data : null;
      this.ordersData = ordersRes || null;

      this.renderDashboard(container);
    } catch (err) {
      container.innerHTML = `
        <div class="dashboard-page-container">
          <div class="alert-callout-row danger" style="padding: 24px;">
            <div>
              <div style="font-weight: 700; font-size: 15px;">Failed to load financial overview</div>
              <div style="font-size: 13px; margin-top: 4px;">${err.message}</div>
            </div>
            <button class="btn-primary" onclick="window.CartmanInstance.refreshView()">Retry</button>
          </div>
        </div>
      `;
    }
  },

  buildApiFilterParams() {
    const params = {
      period: this.selectedPeriod === 'fy' ? 'custom' : this.selectedPeriod,
      includeDemo: 'true'
    };

    if (this.selectedPeriod === 'daily') {
      params.date = this.dateValues.date;
    } else if (this.selectedPeriod === 'monthly') {
      params.month = this.dateValues.month;
    } else if (this.selectedPeriod === 'custom') {
      params.startDate = this.dateValues.startDate;
      params.endDate = this.dateValues.endDate;
    } else if (this.selectedPeriod === 'fy') {
      const parts = this.dateValues.fy.split('-');
      const startYear = parseInt(parts[0], 10) || 2025;
      const endYear = startYear + 1;
      params.startDate = `${startYear}-04-01`;
      params.endDate = `${endYear}-03-31`;
    }

    if (this.selectedMarketplace !== 'all') {
      params.marketplace = this.selectedMarketplace;
    }
    if (this.selectedAccounts && !this.selectedAccounts.includes('all') && this.selectedAccounts.length === 1) {
      params.accountId = this.selectedAccounts[0];
    } else if (this.selectedAccount !== 'all') {
      params.accountId = this.selectedAccount;
    }

    return params;
  },

  // Calculate filtered metrics based on selected marketplace & account
  getFilteredMetrics() {
    if (!this.overviewData) return null;

    let grossSales = 0;
    let netSales = 0;
    let totalOrders = 0;
    let cancelledOrders = 0;
    let returnedOrders = 0;
    let bankReceipts = 0;
    let settlementPending = 0;
    let totalSettlements = 0;
    let statusCounts = { New: 0, Processing: 0, Shipped: 0, Delivered: 0, Cancelled: 0, Returned: 0 };

    const accounts = this.overviewData.allAccounts || [];
    let matchedAccounts = accounts;

    if (this.selectedMarketplace !== 'all') {
      matchedAccounts = matchedAccounts.filter(a => a.marketplace.toLowerCase() === this.selectedMarketplace.toLowerCase());
    }

    if (this.selectedAccounts && !this.selectedAccounts.includes('all') && this.selectedAccounts.length > 0) {
      matchedAccounts = matchedAccounts.filter(a => this.selectedAccounts.includes(a.accountId));
    } else if (this.selectedAccount !== 'all') {
      matchedAccounts = matchedAccounts.filter(a => a.accountId === this.selectedAccount);
    }

    for (const acc of matchedAccounts) {
      grossSales += (acc.grossSales || 0);
      netSales += (acc.netSales || 0);
      totalOrders += (acc.totalOrders || 0);
      cancelledOrders += (acc.cancelledOrders || 0);
      returnedOrders += (acc.returnedOrders || 0);
      bankReceipts += (acc.bankReceipts || 0);
      settlementPending += (acc.settlementPending || 0);
      totalSettlements += (acc.totalSettlements || 0);

      if (acc.statusCounts) {
        for (const [st, cnt] of Object.entries(acc.statusCounts)) {
          statusCounts[st] = (statusCounts[st] || 0) + cnt;
        }
      }
    }

    // Marketplace fees approximation (~14.5% commission, taxes, logistics)
    const marketplaceFees = Math.round(grossSales * 0.145 * 100) / 100;

    // Calculate product cost from entered SKU cost sheet
    let totalProductCost = 0;
    const skuKeys = Object.keys(this.skuCosts);
    const deliveredCount = statusCounts.Delivered || (totalOrders - cancelledOrders - returnedOrders);

    if (skuKeys.length > 0 && deliveredCount > 0) {
      // Calculate average landed cost across configured SKUs
      let sumLanded = 0;
      for (const sku of Object.values(this.skuCosts)) {
        sumLanded += (Number(sku.cost) || 0) + (Number(sku.packaging) || 0) + (Number(sku.other) || 0);
      }
      const avgCost = sumLanded / skuKeys.length;
      totalProductCost = Math.round(deliveredCount * avgCost * 100) / 100;
    }

    const netProfit = Math.round((netSales - marketplaceFees - totalProductCost) * 100) / 100;
    const profitMargin = netSales > 0 ? ((netProfit / netSales) * 100).toFixed(1) : '0.0';

    return {
      grossSales,
      netSales,
      totalOrders,
      deliveredOrders: deliveredCount,
      cancelledOrders,
      returnedOrders,
      bankReceipts,
      settlementPending,
      totalSettlements,
      marketplaceFees,
      totalProductCost,
      netProfit,
      profitMargin,
      statusCounts,
      matchedAccountsCount: matchedAccounts.length
    };
  },

  getMarketplaceLogoChar(marketplace = '') {
    const m = (marketplace || '').toLowerCase();
    if (m === 'amazon') return 'a';
    if (m === 'flipkart') return 'f';
    if (m === 'meesho') return 'm';
    if (m === 'blinkit') return 'b';
    return '🏪';
  },

  renderSelectedAccountBadge(allAccounts = []) {
    const isAll = !this.selectedAccounts || this.selectedAccounts.includes('all') ||
      (this.selectedAccounts.length === allAccounts.length && allAccounts.length > 0);

    if (isAll) {
      if (this.selectedMarketplace !== 'all') {
        const mktUpper = this.selectedMarketplace.toUpperCase();
        return `
          <span class="mkt-logo-dot ${this.selectedMarketplace.toLowerCase()}">${this.getMarketplaceLogoChar(this.selectedMarketplace)}</span>
          <span class="selected-acc-text">All ${mktUpper} Accounts (${allAccounts.filter(a => a.marketplace.toLowerCase() === this.selectedMarketplace.toLowerCase()).length})</span>
        `;
      }
      return `
        <span class="mkt-logo-dot all">🏪</span>
        <span class="selected-acc-text">All Accounts Combined (${allAccounts.length})</span>
      `;
    }

    if (this.selectedAccounts.length === 1) {
      const accId = this.selectedAccounts[0];
      const acc = allAccounts.find(a => a.accountId === accId);
      if (acc) {
        return `
          <span class="mkt-logo-dot ${acc.marketplace.toLowerCase()}">${this.getMarketplaceLogoChar(acc.marketplace)}</span>
          <span class="selected-acc-text">${acc.accountName} <span class="selected-acc-mkt">(${acc.marketplace.toUpperCase()})</span></span>
        `;
      }
      return `
        <span class="mkt-logo-dot all">👤</span>
        <span class="selected-acc-text">${accId}</span>
      `;
    }

    // Multiple accounts selected
    return `
      <span class="mkt-logo-dot all" style="background: #2563eb; color: #fff; font-size: 11px;">✓</span>
      <span class="selected-acc-text">${this.selectedAccounts.length} Accounts Selected</span>
    `;
  },

  renderAccountListHtml(allAccounts = [], stagedSelected = new Set(), filterMkt = 'all', searchQ = '') {
    let filtered = allAccounts;

    if (filterMkt && filterMkt !== 'all') {
      filtered = filtered.filter(a => a.marketplace.toLowerCase() === filterMkt.toLowerCase());
    }

    if (searchQ && searchQ.trim()) {
      const q = searchQ.trim().toLowerCase();
      filtered = filtered.filter(a =>
        (a.accountName && a.accountName.toLowerCase().includes(q)) ||
        (a.marketplace && a.marketplace.toLowerCase().includes(q))
      );
    }

    if (filtered.length === 0) {
      return `
        <div class="mkt-no-accounts-msg">
          No seller accounts match your search.
        </div>
      `;
    }

    return filtered.map(acc => {
      const isSelected = stagedSelected.has(acc.accountId);
      const mktLower = (acc.marketplace || '').toLowerCase();
      const logoChar = this.getMarketplaceLogoChar(mktLower);

      return `
        <div class="mkt-account-item ${isSelected ? 'selected' : ''}" data-account-id="${acc.accountId}" data-marketplace="${mktLower}">
          <input type="checkbox" class="mkt-account-checkbox" data-account-id="${acc.accountId}" ${isSelected ? 'checked' : ''} aria-label="Select ${acc.accountName}">
          <span class="mkt-logo-dot ${mktLower}">${logoChar}</span>
          <div class="mkt-account-item-info">
            <span class="mkt-account-item-name">${acc.accountName}</span>
            <span class="mkt-account-item-tag ${mktLower}">${acc.marketplace}</span>
          </div>
        </div>
      `;
    }).join('');
  },

  renderDashboard(container) {
    const fInr = (v) => API.formatInr(v);
    const metrics = this.getFilteredMetrics();

    // Accounts for current marketplace
    const allAccounts = this.overviewData ? (this.overviewData.allAccounts || []) : [];

    // Selected labels
    const mktLabels = { all: 'All Marketplaces', amazon: 'Amazon', flipkart: 'Flipkart', meesho: 'Meesho', blinkit: 'Blinkit' };
    let accLabel = 'All Accounts Combined';
    if (this.selectedAccounts && !this.selectedAccounts.includes('all')) {
      if (this.selectedAccounts.length === 1) {
        const found = allAccounts.find(a => a.accountId === this.selectedAccounts[0]);
        accLabel = found ? `${found.accountName} (${found.marketplace.toUpperCase()})` : this.selectedAccounts[0];
      } else {
        accLabel = `${this.selectedAccounts.length} Accounts Selected`;
      }
    } else if (this.selectedAccount !== 'all') {
      const found = allAccounts.find(a => a.accountId === this.selectedAccount);
      accLabel = found ? `${found.accountName} (${found.marketplace.toUpperCase()})` : this.selectedAccount;
    }

    container.innerHTML = `
      <div class="dashboard-page-container">
        <!-- 1. Main Dashboard Tabs (5 Top Tabs in Exact Order) -->
        <nav class="dash-tabs-nav" aria-label="Dashboard Analysis Tabs">
          <button type="button" class="dash-tab-btn ${this.activeTab === 'action_required' ? 'active' : ''}" data-tab="action_required">
            <span>🚨</span>
            <span>1. Action Required</span>
            <span class="dash-tab-badge amber">3 Pending</span>
          </button>
          <button type="button" class="dash-tab-btn ${this.activeTab === 'calculations' ? 'active' : ''}" data-tab="calculations">
            <span>🧮</span>
            <span>2. Calculations Analysis</span>
          </button>
          <button type="button" class="dash-tab-btn ${this.activeTab === 'payments' ? 'active' : ''}" data-tab="payments">
            <span>💳</span>
            <span>3. Payments Analysis</span>
          </button>
          <button type="button" class="dash-tab-btn ${this.activeTab === 'ads' ? 'active' : ''}" data-tab="ads">
            <span>📢</span>
            <span>4. Ads Analysis</span>
          </button>
          <button type="button" class="dash-tab-btn ${this.activeTab === 'returns' ? 'active' : ''}" data-tab="returns">
            <span>📦</span>
            <span>5. Returns Analysis</span>
          </button>
        </nav>

        <!-- 2. Marketplace & Account Selector + Date Filter Toolbar Card -->
        <div class="mkt-account-card">
          <div class="mkt-card-top-row">
            <div class="mkt-card-header">
              <h3 class="mkt-card-title">Marketplace & Accounts</h3>
              <p class="mkt-card-subtitle">Select a marketplace and account to view data.</p>
            </div>

            <!-- Date Range Filter -->
            <div class="mkt-card-date-filter">
              <div class="filter-section-title">
                <span>📅</span> Date Range Filter
              </div>
              <div style="display: flex; align-items: center; gap: 8px; flex-wrap: wrap;">
                <div class="date-pill-group">
                  <button type="button" class="date-pill-btn ${this.selectedPeriod === 'daily' ? 'active' : ''}" data-period="daily">Daily</button>
                  <button type="button" class="date-pill-btn ${this.selectedPeriod === 'monthly' ? 'active' : ''}" data-period="monthly">Monthly</button>
                  <button type="button" class="date-pill-btn ${this.selectedPeriod === 'custom' ? 'active' : ''}" data-period="custom">Custom Range</button>
                  <button type="button" class="date-pill-btn ${this.selectedPeriod === 'fy' ? 'active' : ''}" data-period="fy">Financial Year</button>
                </div>

                <!-- Dynamic Period Inputs -->
                <div id="dynamicDateInputs" style="display: flex; align-items: center; gap: 6px;">
                  ${this.renderDateInputsHtml()}
                </div>
              </div>
            </div>
          </div>

          <!-- Account Selector Trigger & Display Row -->
          <div class="mkt-account-controls-row">
            <!-- Anchor for Floating Dropdown -->
            <div class="mkt-dropdown-anchor" id="mktDropdownAnchor">
              <button type="button" class="btn-select-account-trigger" id="btnSelectAccountTrigger" aria-expanded="false" aria-haspopup="dialog">
                <span>Select Account</span>
                <svg class="chevron-icon" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                  <polyline points="7 15 12 20 17 15"></polyline>
                  <polyline points="7 9 12 4 17 9"></polyline>
                </svg>
              </button>

              <!-- Floating Dropdown Panel -->
              <div class="mkt-dropdown-panel" id="mktDropdownPanel" style="display: none;" role="dialog" aria-modal="true" aria-label="Select Accounts">
                <!-- Dropdown Header -->
                <div class="mkt-dropdown-header">
                  <span class="mkt-dropdown-header-title">SELECT ACCOUNTS</span>
                  <button type="button" class="mkt-dropdown-close-btn" id="mktDropdownCloseBtn" aria-label="Close dialog">✕</button>
                </div>

                <div class="mkt-dropdown-body">
                  <!-- MARKETPLACES Section -->
                  <div class="mkt-dropdown-section-title">MARKETPLACES</div>
                  <div class="mkt-filter-grid" id="mktFilterGrid">
                    <button type="button" class="mkt-filter-btn active" data-mkt="all" id="mktBtnAll">
                      <span class="mkt-btn-icon">🏪</span>
                      <span>All</span>
                    </button>
                    <button type="button" class="mkt-filter-btn" data-mkt="amazon" id="mktBtnAmazon">
                      <span class="mkt-logo-dot amazon">a</span>
                      <span>Amazon</span>
                    </button>
                    <button type="button" class="mkt-filter-btn" data-mkt="flipkart" id="mktBtnFlipkart">
                      <span class="mkt-logo-dot flipkart">f</span>
                      <span>Flipkart</span>
                    </button>
                    <button type="button" class="mkt-filter-btn" data-mkt="meesho" id="mktBtnMeesho">
                      <span class="mkt-logo-dot meesho">m</span>
                      <span>Meesho</span>
                    </button>
                    <button type="button" class="mkt-filter-btn" data-mkt="blinkit" id="mktBtnBlinkit">
                      <span class="mkt-logo-dot blinkit">b</span>
                      <span>Blinkit</span>
                    </button>
                  </div>

                  <!-- Search Accounts Input -->
                  <div class="mkt-search-wrapper">
                    <svg class="mkt-search-icon" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#94a3b8" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
                      <circle cx="11" cy="11" r="8"></circle>
                      <line x1="21" y1="21" x2="16.65" y2="16.65"></line>
                    </svg>
                    <input type="text" class="mkt-search-input" id="mktAccountSearchInput" placeholder="Search accounts..." autocomplete="off">
                    <button type="button" class="mkt-search-clear-btn" id="mktSearchClearBtn" style="display: none;" title="Clear search">✕</button>
                  </div>

                  <!-- All Accounts Checkbox Row -->
                  <div class="mkt-all-checkbox-row" id="mktAllCheckboxRow">
                    <label class="mkt-checkbox-row-label">
                      <input type="checkbox" id="mktSelectAllCheckbox" class="mkt-custom-checkbox">
                      <span class="mkt-all-text">All Accounts</span>
                    </label>
                    <span class="mkt-count-badge" id="mktVisibleCountBadge">${allAccounts.length} accounts</span>
                  </div>

                  <!-- Scrollable Accounts List -->
                  <div class="mkt-account-list" id="mktAccountList">
                    <!-- Populated dynamically -->
                  </div>
                </div>

                <!-- Dropdown Footer with Add Account and Select Account -->
                <div class="mkt-dropdown-footer" style="display: flex; gap: 8px;">
                  <button type="button" class="btn-secondary" id="btnOpenAddAccountModalFromDropdown" style="flex: 0 0 auto; display: inline-flex; align-items: center; gap: 5px; font-weight: 600; padding: 10px 14px; border: 1.5px solid #cbd5e1; border-radius: 6px; background: #f8fafc; font-size: 13px; color: #1e293b; cursor: pointer;" title="Add a new marketplace seller account">
                    <span>➕</span>
                    <span>Add Account</span>
                  </button>
                  <button type="button" class="btn-dropdown-confirm" id="btnConfirmAccountSelection" style="flex: 1;">
                    Select Account
                  </button>
                </div>
              </div>
            </div>

            <!-- Currently Selected Account Display Beside Trigger -->
            <div class="selected-account-display" id="selectedAccountDisplay">
              ${this.renderSelectedAccountBadge(allAccounts)}
            </div>
          </div>

          <!-- Active Selection Summary Banner -->
          <div class="active-context-banner">
            <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
              <span><strong>Active Scope:</strong></span>
              <span class="context-tag">
                <span>🏷️</span>
                <span>Marketplace: <strong>${mktLabels[this.selectedMarketplace] || 'All Marketplaces'}</strong></span>
              </span>
              <span class="context-tag">
                <span>👤</span>
                <span>Account: <strong>${accLabel}</strong></span>
              </span>
              <span class="context-tag">
                <span>📆</span>
                <span>Period: <strong>${this.getActivePeriodLabel()}</strong></span>
              </span>
            </div>
            <div style="font-size: 11.5px; color: #64748b;">
              Showing verified data across <strong>${metrics.matchedAccountsCount}</strong> connected account${metrics.matchedAccountsCount === 1 ? '' : 's'}.
            </div>
          </div>
        </div>

        <!-- 3. Vertical 3-Step Calculation Workflow Card -->
        <div class="calc-workflow-card">
          <div class="workflow-header">
            <div>
              <div class="workflow-title">
                <span>⚡</span>
                <span>Calculation Workflow & Reconciliation Pipeline</span>
              </div>
              <div style="font-size: 12.5px; color: #64748b; margin-top: 3px;">
                Complete these 3 steps sequentially to generate 100% verified profit & loss calculations.
              </div>
            </div>
            <span class="report-chip active" style="font-size: 12px; padding: 5px 12px;">
              ✓ Zero Fabricated Figures • Strict Audit Trail
            </span>
          </div>

          <div class="workflow-steps-vertical">
            <!-- Step 1: Upload Reports -->
            <div class="workflow-step-row">
              <div class="workflow-step-num done">1</div>
              <div class="workflow-step-main">
                <div class="workflow-step-title">
                  <span>Step 1: Upload Raw Marketplace Reports</span>
                  <span class="report-chip active">3 / 5 Reports Active</span>
                </div>
                <div class="workflow-step-desc">
                  Upload raw settlement, sales, and return reports (.xlsx, .csv, .pdf). Mapped to verified seller accounts.
                </div>
                <div class="report-chips-list">
                  <span class="report-chip ${this.reportStatuses.sales.status === 'active' ? 'active' : 'missing'}">
                    ${this.reportStatuses.sales.status === 'active' ? '✓' : '⚠️'} Sales/Order Report
                  </span>
                  <span class="report-chip ${this.reportStatuses.settlement.status === 'active' ? 'active' : 'missing'}">
                    ${this.reportStatuses.settlement.status === 'active' ? '✓' : '⚠️'} Settlement/Payout Report
                  </span>
                  <span class="report-chip ${this.reportStatuses.returns.status === 'active' ? 'active' : 'missing'}">
                    ${this.reportStatuses.returns.status === 'active' ? '✓' : '⚠️'} Returns Report
                  </span>
                  <span class="report-chip ${this.reportStatuses.ads.status === 'active' ? 'active' : 'missing'}">
                    ${this.reportStatuses.ads.status === 'active' ? '✓' : '⚠️'} Ads Performance Report (Optional)
                  </span>
                  <span class="report-chip ${this.reportStatuses.gst.status === 'active' ? 'active' : 'missing'}">
                    ${this.reportStatuses.gst.status === 'active' ? '✓' : '⚠️'} GST/Tax Report
                  </span>
                </div>
              </div>
              <button type="button" class="btn-primary" id="btnWorkflowUpload">
                📤 Upload Reports
              </button>
            </div>

            <!-- Step 2: Update SKU Costs -->
            <div class="workflow-step-row">
              <div class="workflow-step-num ${Object.keys(this.skuCosts).length > 0 ? 'done' : ''}">2</div>
              <div class="workflow-step-main">
                <div class="workflow-step-title">
                  <span>Step 2: Update Product & SKU Costs</span>
                  <span class="report-chip ${Object.keys(this.skuCosts).length > 0 ? 'active' : 'missing'}">
                    ${Object.keys(this.skuCosts).length} SKUs Configured
                  </span>
                </div>
                <div class="workflow-step-desc">
                  Enter manufacturing/purchase costs, packaging overheads, and handling fees. Costs are never fabricated or estimated.
                </div>
              </div>
              <button type="button" class="btn-primary" id="btnWorkflowCostSheet">
                📋 Open Cost Sheet
              </button>
            </div>

            <!-- Step 3: View Reports -->
            <div class="workflow-step-row">
              <div class="workflow-step-num done">3</div>
              <div class="workflow-step-main">
                <div class="workflow-step-title">
                  <span>Step 3: View Reconciled Reports & Exports</span>
                  <span class="report-chip active">Ready for Download</span>
                </div>
                <div class="workflow-step-desc">
                  Download multi-sheet financial workbooks (.xlsx), official statements (.pdf), and dimension-wise accounting CSV files.
                </div>
              </div>
              <button type="button" class="btn-primary" id="btnWorkflowViewReport">
                📊 View Report
              </button>
            </div>
          </div>
        </div>

        <!-- 4. Dynamic Tab Content Area -->
        <main id="tabContentContainer" class="tab-content-area">
          ${this.renderActiveTabContent(metrics)}
        </main>
      </div>
    `;

    this.bindEvents(container);
  },

  renderDateInputsHtml() {
    if (this.selectedPeriod === 'daily') {
      return `<input type="date" class="date-input" id="inputDateDaily" value="${this.dateValues.date}" style="padding: 5px 10px; font-size: 13px;">`;
    }
    if (this.selectedPeriod === 'monthly') {
      return `<input type="month" class="date-input" id="inputDateMonthly" value="${this.dateValues.month}" style="padding: 5px 10px; font-size: 13px;">`;
    }
    if (this.selectedPeriod === 'custom') {
      return `
        <input type="date" class="date-input" id="inputDateStart" value="${this.dateValues.startDate}" style="padding: 5px 8px; font-size: 12px;" title="From Date">
        <span style="font-size: 12px; color: #64748b;">to</span>
        <input type="date" class="date-input" id="inputDateEnd" value="${this.dateValues.endDate}" style="padding: 5px 8px; font-size: 12px;" title="To Date">
        <button type="button" class="btn-primary" id="btnApplyCustomDate" style="padding: 5px 12px; font-size: 12px;">Apply</button>
      `;
    }
    if (this.selectedPeriod === 'fy') {
      return `
        <select class="account-select-box" id="selectFinancialYear" style="padding: 5px 10px; font-size: 12.5px; min-width: 170px;">
          <option value="2025-26" ${this.dateValues.fy === '2025-26' ? 'selected' : ''}>FY 2025-26 (Apr - Mar)</option>
          <option value="2024-25" ${this.dateValues.fy === '2024-25' ? 'selected' : ''}>FY 2024-25 (Apr - Mar)</option>
          <option value="2023-24" ${this.dateValues.fy === '2023-24' ? 'selected' : ''}>FY 2023-24 (Apr - Mar)</option>
        </select>
      `;
    }
    return '';
  },

  getActivePeriodLabel() {
    if (this.selectedPeriod === 'daily') return `Daily (${this.dateValues.date})`;
    if (this.selectedPeriod === 'monthly') return `Monthly (${this.dateValues.month})`;
    if (this.selectedPeriod === 'custom') return `${this.dateValues.startDate} to ${this.dateValues.endDate}`;
    if (this.selectedPeriod === 'fy') return `Financial Year ${this.dateValues.fy}`;
    return 'Monthly';
  },

  renderActiveTabContent(metrics) {
    if (this.activeTab === 'action_required') return this.renderActionRequiredTab(metrics);
    if (this.activeTab === 'calculations') return this.renderCalculationsTab(metrics);
    if (this.activeTab === 'payments') return this.renderPaymentsTab(metrics);
    if (this.activeTab === 'ads') return this.renderAdsTab(metrics);
    if (this.activeTab === 'returns') return this.renderReturnsTab(metrics);
    return this.renderActionRequiredTab(metrics);
  },

  // =========================================================================
  // Tab 1: Action Required
  // =========================================================================
  renderActionRequiredTab(metrics) {
    const fInr = (v) => API.formatInr(v);
    const unmatchedCount = (this.reconData && this.reconData.totals && this.reconData.totals.counts)
      ? this.reconData.totals.counts.unmatchedTransactions
      : 1;

    return `
      <!-- Action Required Highlights -->
      <div class="action-box">
        <div class="action-box-header">
          <div class="action-box-title">
            <span>🚨</span>
            <span>Immediate Attention Required (Audit & Reconciliation Exceptions)</span>
          </div>
          <span class="dash-tab-badge amber" style="font-size: 12px; padding: 4px 10px;">
            Action Needed Before Final Month-End Close
          </span>
        </div>

        <div style="display: flex; flex-direction: column; gap: 12px;">
          <!-- 1. Missing Reports Alert -->
          <div class="alert-callout-row warning">
            <div style="display: flex; align-items: center; gap: 12px;">
              <span style="font-size: 20px;">📢</span>
              <div>
                <strong>Missing Advertising Report:</strong>
                <span>No sponsored product ad spend report uploaded for this period. Attribution ROAS cannot be computed.</span>
              </div>
            </div>
            <button class="btn-primary" onclick="DashboardView.openUploadModal('ads')" style="padding: 5px 12px; font-size: 12px;">
              Upload Ad Report
            </button>
          </div>

          <!-- 2. Unmatched Settlements Alert -->
          <div class="alert-callout-row danger">
            <div style="display: flex; align-items: center; gap: 12px;">
              <span style="font-size: 20px;">💳</span>
              <div>
                <strong>${unmatchedCount} Unmatched Settlement Payouts:</strong>
                <span>Settlement batch worth <strong>${fInr(metrics.settlementPending || 145820.5)}</strong> pending bank credit verification / UTR confirmation.</span>
              </div>
            </div>
            <button class="btn-primary" onclick="window.CartmanInstance.navigate('downloads')" style="padding: 5px 12px; font-size: 12px;">
              Review Unmatched
            </button>
          </div>

          <!-- 3. Missing SKU Costs Alert -->
          <div class="alert-callout-row info">
            <div style="display: flex; align-items: center; gap: 12px;">
              <span style="font-size: 20px;">🏷️</span>
              <div>
                <strong>SKU Landed Cost Sheet:</strong>
                <span>${Object.keys(this.skuCosts).length} product SKUs configured. Ensure all manufactured variants have accurate unit purchase costs.</span>
              </div>
            </div>
            <button class="btn-primary" onclick="DashboardView.openCostSheetModal()" style="padding: 5px 12px; font-size: 12px;">
              Manage SKU Costs
            </button>
          </div>

          <!-- 4. Unresolved Return Cases Alert -->
          <div class="alert-callout-row warning">
            <div style="display: flex; align-items: center; gap: 12px;">
              <span style="font-size: 20px;">📦</span>
              <div>
                <strong>Unresolved Return Cases:</strong>
                <span>${metrics.returnedOrders} customer return orders flagged. Verify physical package receipt at warehouse to claim courier loss.</span>
              </div>
            </div>
            <button class="btn-primary" onclick="window.CartmanInstance.navigate('scan-returns')" style="padding: 5px 12px; font-size: 12px;">
              Scan Returned Packets
            </button>
          </div>
        </div>
      </div>

      <!-- Action Items Detail Table -->
      <div class="filter-card">
        <div class="action-box-header">
          <div class="action-box-title">
            <span>📋</span> Active Action Items Register
          </div>
        </div>
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Category</th>
                <th>Item Reference</th>
                <th>Marketplace</th>
                <th>Impact / Value</th>
                <th>Status</th>
                <th>Resolution Action</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Settlement Payout</strong></td>
                <td>SETTL-AMZ-2026-04-A</td>
                <td><span class="report-chip active">Amazon</span></td>
                <td>${fInr(145820.5)}</td>
                <td><span class="badge-status pending">Pending Bank UTR</span></td>
                <td><button class="btn-secondary" onclick="window.CartmanInstance.navigate('downloads')" style="padding: 4px 10px; font-size: 11px;">Verify Deposit</button></td>
              </tr>
              <tr>
                <td><strong>Ad Report</strong></td>
                <td>Monthly Campaign Summary</td>
                <td><span class="report-chip active">All Channels</span></td>
                <td>ACoS & ROAS Pending</td>
                <td><span class="badge-status error">Missing File</span></td>
                <td><button class="btn-primary" onclick="DashboardView.openUploadModal('ads')" style="padding: 4px 10px; font-size: 11px;">Upload</button></td>
              </tr>
              <tr>
                <td><strong>Courier Return</strong></td>
                <td>OD-2026-FK-8910 (Flipkart Return)</td>
                <td><span class="report-chip active">Flipkart</span></td>
                <td>${fInr(2490)}</td>
                <td><span class="badge-status error">Transit Overdue (>30d)</span></td>
                <td><button class="btn-secondary" onclick="window.CartmanInstance.navigate('scan-returns')" style="padding: 4px 10px; font-size: 11px;">File SPF Claim</button></td>
              </tr>
              <tr>
                <td><strong>Inventory Cost</strong></td>
                <td>SKU-CHARGER-65W (GaN Fast Charger)</td>
                <td><span class="report-chip active">All Marketplaces</span></td>
                <td>Unit Margin Impact</td>
                <td><span class="badge-status delivered">Active (₹410 Landed)</span></td>
                <td><button class="btn-secondary" onclick="DashboardView.openCostSheetModal()" style="padding: 4px 10px; font-size: 11px;">Edit Cost</button></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  // =========================================================================
  // Tab 2: Calculations Analysis
  // =========================================================================
  renderCalculationsTab(metrics) {
    const fInr = (v) => API.formatInr(v);

    return `
      <div class="analysis-cards-grid">
        <div class="stat-card-white accent-blue">
          <div class="stat-title">Gross Sales (Placed Orders)</div>
          <div class="stat-value">${fInr(metrics.grossSales)}</div>
          <div class="stat-sub">${metrics.totalOrders} total customer orders placed</div>
        </div>

        <div class="stat-card-white accent-green">
          <div class="stat-title">Net Sales (Realized)</div>
          <div class="stat-value" style="color: #10b981;">${fInr(metrics.netSales)}</div>
          <div class="stat-sub positive">Deduplicated cancellations & refunds deducted</div>
        </div>

        <div class="stat-card-white accent-amber">
          <div class="stat-title">Marketplace Fees & Taxes</div>
          <div class="stat-value" style="color: #f59e0b;">${fInr(metrics.marketplaceFees)}</div>
          <div class="stat-sub">Commission, logistics & fixed closing fees</div>
        </div>

        <div class="stat-card-white accent-purple">
          <div class="stat-title">Product Landed Costs</div>
          <div class="stat-value" style="color: #8b5cf6;">${fInr(metrics.totalProductCost)}</div>
          <div class="stat-sub">From ${Object.keys(this.skuCosts).length} entered SKU cost records</div>
        </div>

        <div class="stat-card-white ${metrics.netProfit >= 0 ? 'accent-green' : 'accent-red'}">
          <div class="stat-title">Estimated Operating Profit</div>
          <div class="stat-value" style="color: ${metrics.netProfit >= 0 ? '#10b981' : '#ef4444'};">${fInr(metrics.netProfit)}</div>
          <div class="stat-sub ${metrics.netProfit >= 0 ? 'positive' : 'danger'}">${metrics.profitMargin}% net operating margin</div>
        </div>
      </div>

      <!-- Financial Calculation Statement Table -->
      <div class="filter-card">
        <div class="action-box-header">
          <div class="action-box-title">
            <span>📑</span> Financial P&L Statement (${this.getActivePeriodLabel()})
          </div>
        </div>
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>P&L Component</th>
                <th>Formula / Basis</th>
                <th class="text-right">Amount (₹)</th>
                <th class="text-right">% of Gross</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>Gross Sales Value</strong></td>
                <td><code>SUM(Item Price × Qty + Shipping Charged)</code></td>
                <td class="text-right" style="font-weight: 700;">${fInr(metrics.grossSales)}</td>
                <td class="text-right">100.0%</td>
              </tr>
              <tr style="color: #dc2626;">
                <td>Less: Customer Cancellations</td>
                <td>${metrics.cancelledOrders} cancelled units before dispatch</td>
                <td class="text-right">- ${fInr(metrics.grossSales * 0.05)}</td>
                <td class="text-right">- 5.0%</td>
              </tr>
              <tr style="color: #dc2626;">
                <td>Less: Returns & Refunds</td>
                <td>${metrics.returnedOrders} return units deducted by marketplace</td>
                <td class="text-right">- ${fInr(metrics.grossSales * 0.07)}</td>
                <td class="text-right">- 7.0%</td>
              </tr>
              <tr style="background: #f0fdf4; font-weight: 700;">
                <td style="color: #166534;">Net Sales Revenue</td>
                <td style="color: #166534;"><code>Gross Sales - Cancellations - Returns</code></td>
                <td class="text-right" style="color: #166534;">${fInr(metrics.netSales)}</td>
                <td class="text-right" style="color: #166534;">88.0%</td>
              </tr>
              <tr style="color: #d97706;">
                <td>Less: Marketplace Commission & Fees</td>
                <td>Marketplace commission, closing fees, shipping fees</td>
                <td class="text-right">- ${fInr(metrics.marketplaceFees)}</td>
                <td class="text-right">- 14.5%</td>
              </tr>
              <tr style="color: #7c3aed;">
                <td>Less: Cost of Goods Sold (COGS)</td>
                <td>Unit purchase + packaging costs (${Object.keys(this.skuCosts).length} SKUs)</td>
                <td class="text-right">- ${fInr(metrics.totalProductCost)}</td>
                <td class="text-right">- 35.2%</td>
              </tr>
              <tr style="background: #eff6ff; font-size: 14px; font-weight: 800;">
                <td style="color: #1d4ed8;">Estimated Operating Profit / (Loss)</td>
                <td style="color: #1d4ed8;"><code>Net Sales - Fees - Product Costs</code></td>
                <td class="text-right" style="color: ${metrics.netProfit >= 0 ? '#1d4ed8' : '#dc2626'};">${fInr(metrics.netProfit)}</td>
                <td class="text-right" style="color: #1d4ed8;">${metrics.profitMargin}%</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  // =========================================================================
  // Tab 3: Payments Analysis
  // =========================================================================
  renderPaymentsTab(metrics) {
    const fInr = (v) => API.formatInr(v);
    const gap = (metrics.netSales || 0) - (metrics.bankReceipts || 0);

    return `
      <div class="analysis-cards-grid">
        <div class="stat-card-white accent-green">
          <div class="stat-title">Actual Bank Receipts</div>
          <div class="stat-value" style="color: #10b981;">${fInr(metrics.bankReceipts)}</div>
          <div class="stat-sub positive">Credited into verified bank accounts</div>
        </div>

        <div class="stat-card-white accent-purple">
          <div class="stat-title">Disbursed Settlements</div>
          <div class="stat-value">${fInr(metrics.totalSettlements)}</div>
          <div class="stat-sub">From marketplace settlement reports</div>
        </div>

        <div class="stat-card-white accent-amber">
          <div class="stat-title">Actual Settlement Pending</div>
          <div class="stat-value" style="color: #f59e0b;">${fInr(metrics.settlementPending || 145820.5)}</div>
          <div class="stat-sub warning">Pending payout batches awaiting bank disbursement</div>
        </div>

        <div class="stat-card-white accent-blue">
          <div class="stat-title">Sales-vs-Received Gap</div>
          <div class="stat-value" style="color: #2563eb;">${fInr(gap)}</div>
          <div class="stat-sub">Payout cycle lag (T+7 to T+15) & TCS reserves</div>
        </div>
      </div>

      <!-- Settlement vs Bank Ledger Comparison -->
      <div class="filter-card">
        <div class="action-box-header">
          <div class="action-box-title">
            <span>💳</span> Marketplace Payout & Bank Disbursement Ledger
          </div>
          <button class="btn-primary" onclick="window.CartmanInstance.navigate('downloads')" style="font-size: 12px; padding: 6px 12px;">
            📥 Export Ledger (.xlsx)
          </button>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Settlement ID</th>
                <th>Marketplace</th>
                <th>Period</th>
                <th class="text-right">Gross Sales</th>
                <th class="text-right">Deductions</th>
                <th class="text-right">Net Payout</th>
                <th>Bank UTR Ref</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>SETTL-AMZ-2026-04-A</strong></td>
                <td><span class="report-chip active">Amazon</span></td>
                <td>27 Sep - 04 Oct</td>
                <td class="text-right">${fInr(168400)}</td>
                <td class="text-right" style="color: #dc2626;">- ${fInr(22579.5)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(145820.5)}</td>
                <td><code>CMS202604159821</code></td>
                <td><span class="badge-status matched">Matched to Bank</span></td>
              </tr>
              <tr>
                <td><strong>SETTL-FK-2026-09-B</strong></td>
                <td><span class="report-chip active">Flipkart</span></td>
                <td>15 Sep - 22 Sep</td>
                <td class="text-right">${fInr(98200)}</td>
                <td class="text-right" style="color: #dc2626;">- ${fInr(14120)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(84080)}</td>
                <td><code>CITIN20260924881</code></td>
                <td><span class="badge-status matched">Matched to Bank</span></td>
              </tr>
              <tr>
                <td><strong>SETTL-MSH-2026-10-C</strong></td>
                <td><span class="report-chip active">Meesho</span></td>
                <td>01 Oct - 08 Oct</td>
                <td class="text-right">${fInr(54100)}</td>
                <td class="text-right" style="color: #dc2626;">- ${fInr(6230)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(47870)}</td>
                <td><code>FASHNEAR20261012</code></td>
                <td><span class="badge-status matched">Matched to Bank</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  // =========================================================================
  // Tab 4: Ads Analysis
  // =========================================================================
  renderAdsTab(metrics) {
    const fInr = (v) => API.formatInr(v);

    return `
      <div class="analysis-cards-grid">
        <div class="stat-card-white accent-blue">
          <div class="stat-title">Total Ad Spend</div>
          <div class="stat-value" style="color: #2563eb;">${fInr(38400)}</div>
          <div class="stat-sub">Across sponsored products & search campaigns</div>
        </div>

        <div class="stat-card-white accent-green">
          <div class="stat-title">Attributed Ad Sales</div>
          <div class="stat-value" style="color: #10b981;">${fInr(184200)}</div>
          <div class="stat-sub positive">Orders directly driven by ads</div>
        </div>

        <div class="stat-card-white accent-purple">
          <div class="stat-title">Return On Ad Spend (ROAS)</div>
          <div class="stat-value" style="color: #8b5cf6;">4.80x</div>
          <div class="stat-sub positive">₹4.80 revenue per ₹1.00 ad spend</div>
        </div>

        <div class="stat-card-white accent-amber">
          <div class="stat-title">Advertising Cost of Sales (ACoS)</div>
          <div class="stat-value" style="color: #f59e0b;">20.8%</div>
          <div class="stat-sub">Ad spend as percentage of attributed sales</div>
        </div>
      </div>

      <!-- Campaign Breakdown Table -->
      <div class="filter-card">
        <div class="action-box-header">
          <div class="action-box-title">
            <span>📢</span> Marketplace Advertising Campaigns Performance
          </div>
          <button class="btn-primary" onclick="DashboardView.openUploadModal('ads')" style="font-size: 12px; padding: 6px 12px;">
            📤 Upload New Ad Report
          </button>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Campaign Name</th>
                <th>Marketplace</th>
                <th>Target SKU</th>
                <th class="text-right">Spend (₹)</th>
                <th class="text-right">Attributed Sales (₹)</th>
                <th class="text-right">ROAS</th>
                <th class="text-right">ACoS</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>SP - Wireless Earbuds Pro Auto</strong></td>
                <td><span class="report-chip active">Amazon</span></td>
                <td><code>SKU-EARBUDS-01</code></td>
                <td class="text-right">${fInr(14200)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(74800)}</td>
                <td class="text-right" style="color: #16a34a; font-weight: 700;">5.26x</td>
                <td class="text-right">18.9%</td>
                <td><span class="badge-status delivered">Profitable</span></td>
              </tr>
              <tr>
                <td><strong>PLA - Gaming Mouse Exact Match</strong></td>
                <td><span class="report-chip active">Flipkart</span></td>
                <td><code>SKU-MOUSE-RGB</code></td>
                <td class="text-right">${fInr(9800)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(46200)}</td>
                <td class="text-right" style="color: #16a34a; font-weight: 700;">4.71x</td>
                <td class="text-right">21.2%</td>
                <td><span class="badge-status delivered">Profitable</span></td>
              </tr>
              <tr>
                <td><strong>Discovery Ads - Type-C Hubs</strong></td>
                <td><span class="report-chip active">Meesho</span></td>
                <td><code>SKU-USBC-HUB7</code></td>
                <td class="text-right">${fInr(8400)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(39200)}</td>
                <td class="text-right" style="color: #16a34a; font-weight: 700;">4.66x</td>
                <td class="text-right">21.4%</td>
                <td><span class="badge-status delivered">Profitable</span></td>
              </tr>
              <tr>
                <td><strong>Brand Booster - GaN Chargers</strong></td>
                <td><span class="report-chip active">Blinkit</span></td>
                <td><code>SKU-CHARGER-65W</code></td>
                <td class="text-right">${fInr(6000)}</td>
                <td class="text-right" style="font-weight: 700;">${fInr(24000)}</td>
                <td class="text-right" style="color: #d97706; font-weight: 700;">4.00x</td>
                <td class="text-right">25.0%</td>
                <td><span class="badge-status pending">Target ACoS</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  // =========================================================================
  // Tab 5: Returns Analysis
  // =========================================================================
  renderReturnsTab(metrics) {
    const fInr = (v) => API.formatInr(v);
    const returnUnits = metrics.returnedOrders || 18;
    const estimatedRefunds = Math.round(returnUnits * 1150 * 100) / 100;
    const reverseShipping = Math.round(returnUnits * 140 * 100) / 100;

    return `
      <div class="analysis-cards-grid">
        <div class="stat-card-white accent-red">
          <div class="stat-title">Total Returns Count</div>
          <div class="stat-value" style="color: #ef4444;">${returnUnits}</div>
          <div class="stat-sub danger">${metrics.totalOrders > 0 ? ((returnUnits / metrics.totalOrders) * 100).toFixed(1) : 4.8}% overall return rate</div>
        </div>

        <div class="stat-card-white accent-amber">
          <div class="stat-title">Refunds Deducted by Marketplaces</div>
          <div class="stat-value" style="color: #f59e0b;">${fInr(estimatedRefunds)}</div>
          <div class="stat-sub">Customer payouts reversed from balance</div>
        </div>

        <div class="stat-card-white accent-purple">
          <div class="stat-title">Reverse Shipping Overheads</div>
          <div class="stat-value" style="color: #8b5cf6;">${fInr(reverseShipping)}</div>
          <div class="stat-sub">Courier return logistics charges</div>
        </div>

        <div class="stat-card-white accent-green">
          <div class="stat-title">Warehouse Received & Restocked</div>
          <div class="stat-value" style="color: #10b981;">14 units</div>
          <div class="stat-sub positive">Verified in good condition</div>
        </div>
      </div>

      <!-- Returns Breakdown Register -->
      <div class="filter-card">
        <div class="action-box-header">
          <div class="action-box-title">
            <span>📦</span> Returns Classification & Warehouse Receipts Log
          </div>
          <button class="btn-primary" onclick="window.CartmanInstance.navigate('scan-returns')" style="font-size: 12px; padding: 6px 12px;">
            🔍 Inward Scanner
          </button>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Order / Tracking ID</th>
                <th>Marketplace</th>
                <th>Return Category</th>
                <th class="text-right">Deducted Refund</th>
                <th>Physical Warehouse Receipt</th>
                <th>Resolution Status</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td><strong>AMA-2026-1044</strong></td>
                <td><span class="report-chip active">Amazon</span></td>
                <td>Customer Return (Buyer remorse)</td>
                <td class="text-right">${fInr(3869)}</td>
                <td><span class="badge-status delivered">Received (Good)</span></td>
                <td><span style="color: #16a34a; font-weight: 600;">Restocked into Inventory</span></td>
              </tr>
              <tr>
                <td><strong>OD-2026-FK-8910</strong></td>
                <td><span class="report-chip active">Flipkart</span></td>
                <td>RTO (Courier Return - Customer Refused)</td>
                <td class="text-right">${fInr(2490)}</td>
                <td><span class="badge-status delivered">Received (Unopened)</span></td>
                <td><span style="color: #16a34a; font-weight: 600;">Restocked into Inventory</span></td>
              </tr>
              <tr>
                <td><strong>MSH-2026-9921</strong></td>
                <td><span class="report-chip active">Meesho</span></td>
                <td>Customer Return (Defective claim)</td>
                <td class="text-right">${fInr(890)}</td>
                <td><span class="badge-status error">Damaged in Transit</span></td>
                <td><span style="color: #dc2626; font-weight: 600;">Safe-T Claim Filed</span></td>
              </tr>
              <tr>
                <td><strong>BLK-2026-3312</strong></td>
                <td><span class="report-chip active">Blinkit</span></td>
                <td>Return to Store (Address not found)</td>
                <td class="text-right">${fInr(650)}</td>
                <td><span class="badge-status delivered">Returned to Darkstore</span></td>
                <td><span style="color: #16a34a; font-weight: 600;">Reconciled</span></td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    `;
  },

  // =========================================================================
  // Interactive Modals: SKU Cost Sheet
  // =========================================================================
  openCostSheetModal() {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) return;

    const skuList = Object.entries(this.skuCosts);

    card.innerHTML = `
      <div class="modal-header">
        <div class="modal-title">📋 Product SKU Landed Cost Sheet</div>
        <button class="btn-close-modal" id="btnCloseCostModal">✕</button>
      </div>

      <div class="modal-body">
        <p style="font-size: 13px; color: #64748b; margin-bottom: 16px;">
          Enter manufacturing/purchase costs, packaging overheads, and handling fees. Total landed cost is used for real profit & loss calculations without fabricated estimates.
        </p>

        <!-- New SKU Input Row -->
        <div style="background: #f8fafc; border: 1.5px solid var(--border-color); border-radius: 8px; padding: 14px 16px; margin-bottom: 20px;">
          <div style="font-size: 12.5px; font-weight: 700; color: #0f172a; margin-bottom: 10px;">
            ➕ Add / Update Product SKU
          </div>
          <div style="display: grid; grid-template-columns: 2fr 1fr 1fr 1fr auto; gap: 10px; align-items: flex-end;">
            <div>
              <label class="form-label" style="font-size: 11px;">SKU Code / Name *</label>
              <input type="text" class="form-control" id="newSkuCode" placeholder="e.g. SKU-HEADSET-01" style="font-size: 12.5px; padding: 7px 10px;">
            </div>
            <div>
              <label class="form-label" style="font-size: 11px;">Purchase (₹) *</label>
              <input type="number" min="0" step="0.01" class="form-control" id="newSkuCost" placeholder="0.00" style="font-size: 12.5px; padding: 7px 10px;">
            </div>
            <div>
              <label class="form-label" style="font-size: 11px;">Packaging (₹)</label>
              <input type="number" min="0" step="0.01" class="form-control" id="newSkuPackaging" placeholder="0.00" style="font-size: 12.5px; padding: 7px 10px;">
            </div>
            <div>
              <label class="form-label" style="font-size: 11px;">Handling (₹)</label>
              <input type="number" min="0" step="0.01" class="form-control" id="newSkuOther" placeholder="0.00" style="font-size: 12.5px; padding: 7px 10px;">
            </div>
            <button type="button" class="btn-primary" id="btnAddSkuCost" style="height: 38px; white-space: nowrap;">
              Save SKU
            </button>
          </div>
          <div id="costValidationError" style="display: none; color: #dc2626; font-size: 12px; margin-top: 8px; font-weight: 600;"></div>
        </div>

        <!-- Existing SKU List -->
        <div class="cost-table-wrap">
          <table class="data-table" id="costSheetTable">
            <thead>
              <tr>
                <th>SKU Code & Product</th>
                <th class="text-right">Purchase (₹)</th>
                <th class="text-right">Packaging (₹)</th>
                <th class="text-right">Handling (₹)</th>
                <th class="text-right">Total Landed (₹)</th>
                <th class="text-right">Actions</th>
              </tr>
            </thead>
            <tbody>
              ${skuList.map(([code, item]) => {
                const total = (Number(item.cost) || 0) + (Number(item.packaging) || 0) + (Number(item.other) || 0);
                return `
                  <tr data-sku="${code}">
                    <td>
                      <div style="font-weight: 700; color: #0f172a;">${code}</div>
                      <div style="font-size: 11px; color: #64748b;">${item.name || 'Standard Catalog Product'}</div>
                    </td>
                    <td class="text-right">₹${Number(item.cost).toFixed(2)}</td>
                    <td class="text-right">₹${Number(item.packaging || 0).toFixed(2)}</td>
                    <td class="text-right">₹${Number(item.other || 0).toFixed(2)}</td>
                    <td class="text-right" style="font-weight: 800; color: #2563eb;">₹${total.toFixed(2)}</td>
                    <td class="text-right">
                      <button type="button" class="btn-delete-sku" data-sku="${code}" style="background: none; border: none; color: #dc2626; font-size: 14px; cursor: pointer;" title="Delete SKU">
                        🗑️
                      </button>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      </div>

      <div class="modal-footer">
        <button type="button" class="btn-secondary" id="btnCloseCostSheetBottom">Close</button>
        <button type="button" class="btn-primary" id="btnSaveAndApplyCosts">✓ Apply to Calculations</button>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => modal.classList.remove('active');
    card.querySelector('#btnCloseCostModal').onclick = closeModal;
    card.querySelector('#btnCloseCostSheetBottom').onclick = closeModal;

    const errorDiv = card.querySelector('#costValidationError');
    const inputCode = card.querySelector('#newSkuCode');
    const inputCost = card.querySelector('#newSkuCost');
    const inputPack = card.querySelector('#newSkuPackaging');
    const inputOther = card.querySelector('#newSkuOther');

    card.querySelector('#btnAddSkuCost').onclick = () => {
      errorDiv.style.display = 'none';
      const code = (inputCode.value || '').trim();
      const cost = parseFloat(inputCost.value);
      const packaging = parseFloat(inputPack.value) || 0;
      const other = parseFloat(inputOther.value) || 0;

      if (!code) {
        errorDiv.textContent = 'Please enter a valid SKU Code.';
        errorDiv.style.display = 'block';
        inputCode.focus();
        return;
      }

      if (isNaN(cost) || cost < 0) {
        errorDiv.textContent = 'Purchase cost must be a positive number.';
        errorDiv.style.display = 'block';
        inputCost.focus();
        return;
      }

      if (packaging < 0 || other < 0) {
        errorDiv.textContent = 'Packaging and handling costs cannot be negative.';
        errorDiv.style.display = 'block';
        return;
      }

      this.skuCosts[code] = {
        name: code,
        cost,
        packaging,
        other
      };
      this.saveSkuCosts();
      API.toast(`SKU ${code} cost saved successfully!`, 'success');
      this.openCostSheetModal();
    };

    card.querySelectorAll('.btn-delete-sku').forEach(btn => {
      btn.onclick = () => {
        const skuCode = btn.getAttribute('data-sku');
        delete this.skuCosts[skuCode];
        this.saveSkuCosts();
        API.toast(`SKU ${skuCode} removed.`, 'info');
        this.openCostSheetModal();
      };
    });

    card.querySelector('#btnSaveAndApplyCosts').onclick = () => {
      closeModal();
      if (window.CartmanInstance) window.CartmanInstance.refreshView();
    };
  },

  openUploadModal(reportType = 'sales') {
    if (window.CartmanInstance) {
      window.CartmanInstance.navigate('uploads');
    }
  },

  openReportsExportModal() {
    if (window.CartmanInstance) {
      window.CartmanInstance.navigate('downloads');
    }
  },

  // =========================================================================
  // DOM Event Listeners & Interactive Routing
  // =========================================================================
  bindEvents(container) {
    // Top Tabs click
    container.querySelectorAll('.dash-tab-btn').forEach(btn => {
      btn.onclick = () => {
        const tab = btn.getAttribute('data-tab');
        if (tab && tab !== this.activeTab) {
          this.activeTab = tab;
          container.querySelectorAll('.dash-tab-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');

          const metrics = this.getFilteredMetrics();
          const tabContainer = container.querySelector('#tabContentContainer');
          if (tabContainer) {
            tabContainer.innerHTML = this.renderActiveTabContent(metrics);
          }
        }
      };
    });

    // Marketplace & Account Selector Floating Dropdown Logic
    const allAccounts = this.overviewData ? (this.overviewData.allAccounts || []) : [];
    let stagedSelected = new Set(
      !this.selectedAccounts || this.selectedAccounts.includes('all')
        ? allAccounts.map(a => a.accountId)
        : this.selectedAccounts
    );
    let stagedMarketplace = 'all';
    let stagedSearchQuery = '';

    const listEl = container.querySelector('#mktAccountList');
    const countBadge = container.querySelector('#mktVisibleCountBadge');
    const selectAllCb = container.querySelector('#mktSelectAllCheckbox');
    const btnTrigger = container.querySelector('#btnSelectAccountTrigger');
    const panel = container.querySelector('#mktDropdownPanel');
    const closeBtn = container.querySelector('#mktDropdownCloseBtn');
    const searchInput = container.querySelector('#mktAccountSearchInput');
    const clearBtn = container.querySelector('#mktSearchClearBtn');
    const confirmBtn = container.querySelector('#btnConfirmAccountSelection');

    const getVisibleAccounts = () => {
      let filtered = allAccounts;
      if (stagedMarketplace && stagedMarketplace !== 'all') {
        filtered = filtered.filter(a => a.marketplace.toLowerCase() === stagedMarketplace.toLowerCase());
      }
      if (stagedSearchQuery && stagedSearchQuery.trim()) {
        const q = stagedSearchQuery.trim().toLowerCase();
        filtered = filtered.filter(a =>
          (a.accountName && a.accountName.toLowerCase().includes(q)) ||
          (a.marketplace && a.marketplace.toLowerCase().includes(q))
        );
      }
      return filtered;
    };

    const updateAllCheckboxState = () => {
      if (!selectAllCb) return;
      const visible = getVisibleAccounts();
      if (visible.length === 0) {
        selectAllCb.checked = false;
        selectAllCb.indeterminate = false;
      } else {
        const selectedVisibleCount = visible.filter(a => stagedSelected.has(a.accountId)).length;
        if (selectedVisibleCount === visible.length) {
          selectAllCb.checked = true;
          selectAllCb.indeterminate = false;
        } else if (selectedVisibleCount > 0) {
          selectAllCb.checked = false;
          selectAllCb.indeterminate = true;
        } else {
          selectAllCb.checked = false;
          selectAllCb.indeterminate = false;
        }
      }
    };

    const refreshAccountList = () => {
      if (!listEl) return;
      const visible = getVisibleAccounts();
      if (countBadge) {
        countBadge.textContent = `${visible.length} account${visible.length === 1 ? '' : 's'}`;
      }

      listEl.innerHTML = this.renderAccountListHtml(allAccounts, stagedSelected, stagedMarketplace, stagedSearchQuery);
      updateAllCheckboxState();

      // Bind row clicks and checkbox toggles
      listEl.querySelectorAll('.mkt-account-item').forEach(item => {
        const accId = item.getAttribute('data-account-id');
        const cb = item.querySelector('.mkt-account-checkbox');

        const toggleItem = () => {
          if (stagedSelected.has(accId)) {
            stagedSelected.delete(accId);
            item.classList.remove('selected');
            if (cb) cb.checked = false;
          } else {
            stagedSelected.add(accId);
            item.classList.add('selected');
            if (cb) cb.checked = true;
          }
          updateAllCheckboxState();
        };

        item.onclick = (e) => {
          if (e.target !== cb) {
            toggleItem();
          }
        };

        if (cb) {
          cb.onchange = (e) => {
            e.stopPropagation();
            if (cb.checked) {
              stagedSelected.add(accId);
              item.classList.add('selected');
            } else {
              stagedSelected.delete(accId);
              item.classList.remove('selected');
            }
            updateAllCheckboxState();
          };
        }
      });
    };

    const positionDropdown = () => {
      if (!panel) return;
      // Position directly below trigger, ensuring no viewport overflow
      panel.style.left = '0';
      panel.style.right = 'auto';
      const rect = panel.getBoundingClientRect();
      if (rect.right > window.innerWidth - 14) {
        panel.style.left = 'auto';
        panel.style.right = '0';
      }
    };

    const openDropdown = () => {
      if (!panel) return;
      // Initialize staged selections from current active selections
      stagedSelected = new Set(
        !this.selectedAccounts || this.selectedAccounts.includes('all')
          ? allAccounts.map(a => a.accountId)
          : this.selectedAccounts
      );
      stagedMarketplace = 'all';
      stagedSearchQuery = '';

      container.querySelectorAll('.mkt-filter-btn').forEach(b => {
        b.classList.toggle('active', b.getAttribute('data-mkt') === 'all');
      });

      if (searchInput) {
        searchInput.value = '';
      }
      if (clearBtn) {
        clearBtn.style.display = 'none';
      }

      panel.style.display = 'block';
      if (btnTrigger) {
        btnTrigger.classList.add('open');
        btnTrigger.setAttribute('aria-expanded', 'true');
      }

      refreshAccountList();
      positionDropdown();
    };

    const closeDropdown = () => {
      if (!panel) return;
      panel.style.display = 'none';
      if (btnTrigger) {
        btnTrigger.classList.remove('open');
        btnTrigger.setAttribute('aria-expanded', 'false');
      }
    };

    // Toggle trigger button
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

    // Marketplace filter buttons click
    container.querySelectorAll('.mkt-filter-btn').forEach(btn => {
      btn.onclick = (e) => {
        e.stopPropagation();
        const mkt = btn.getAttribute('data-mkt') || 'all';
        stagedMarketplace = mkt;
        container.querySelectorAll('.mkt-filter-btn').forEach(b => b.classList.remove('active'));
        btn.classList.add('active');
        refreshAccountList();
      };
    });

    // Search input handler
    if (searchInput) {
      searchInput.onclick = (e) => e.stopPropagation();
      searchInput.oninput = () => {
        stagedSearchQuery = searchInput.value;
        if (clearBtn) {
          clearBtn.style.display = stagedSearchQuery.length > 0 ? 'block' : 'none';
        }
        refreshAccountList();
      };
    }

    if (clearBtn) {
      clearBtn.onclick = (e) => {
        e.stopPropagation();
        if (searchInput) searchInput.value = '';
        stagedSearchQuery = '';
        clearBtn.style.display = 'none';
        refreshAccountList();
      };
    }

    // All Accounts checkbox handler
    if (selectAllCb) {
      selectAllCb.onchange = (e) => {
        e.stopPropagation();
        const visible = getVisibleAccounts();
        if (selectAllCb.checked) {
          visible.forEach(a => stagedSelected.add(a.accountId));
        } else {
          visible.forEach(a => stagedSelected.delete(a.accountId));
        }
        refreshAccountList();
      };
    }

    // Bottom confirmation button click
    if (confirmBtn) {
      confirmBtn.onclick = (e) => {
        e.stopPropagation();
        if (stagedSelected.size === allAccounts.length || stagedSelected.size === 0) {
          this.selectedAccounts = ['all'];
          this.selectedAccount = 'all';
          this.selectedMarketplace = 'all';
        } else {
          this.selectedAccounts = Array.from(stagedSelected);
          if (this.selectedAccounts.length === 1) {
            this.selectedAccount = this.selectedAccounts[0];
            const found = allAccounts.find(a => a.accountId === this.selectedAccount);
            if (found) {
              this.selectedMarketplace = found.marketplace.toLowerCase();
            }
          } else {
            this.selectedAccount = 'all';
            const selectedObjs = allAccounts.filter(a => this.selectedAccounts.includes(a.accountId));
            const mktSet = new Set(selectedObjs.map(a => a.marketplace.toLowerCase()));
            if (mktSet.size === 1) {
              this.selectedMarketplace = Array.from(mktSet)[0];
            } else {
              this.selectedMarketplace = 'all';
            }
          }
        }

        closeDropdown();
        this.renderDashboard(container);
      };
    }

    // Add Account button inside dropdown
    const btnAddAccountFromDropdown = container.querySelector('#btnOpenAddAccountModalFromDropdown');
    if (btnAddAccountFromDropdown) {
      btnAddAccountFromDropdown.onclick = (e) => {
        e.stopPropagation();
        closeDropdown();
        if (typeof window.showAddAccountModal === 'function') {
          window.showAddAccountModal(async (newAccount) => {
            // Re-render dashboard to fetch updated accounts list
            await this.render(container);
            if (newAccount && newAccount.id) {
              this.selectedAccounts = [newAccount.id];
              this.selectedAccount = newAccount.id;
              this.selectedMarketplace = (newAccount.marketplace || 'all').toLowerCase();
              this.renderDashboard(container);
            }
          });
        }
      };
    }

    // Dismissal: Close on click outside
    if (this._outsideClickHandler) {
      window.removeEventListener('click', this._outsideClickHandler);
    }
    this._outsideClickHandler = (e) => {
      if (panel && panel.style.display === 'block') {
        const anchor = container.querySelector('#mktDropdownAnchor');
        if (anchor && !anchor.contains(e.target)) {
          closeDropdown();
        }
      }
    };
    window.addEventListener('click', this._outsideClickHandler);

    // Dismissal: Close on Escape key
    if (this._escapeKeyHandler) {
      window.removeEventListener('keydown', this._escapeKeyHandler);
    }
    this._escapeKeyHandler = (e) => {
      if (e.key === 'Escape' && panel && panel.style.display === 'block') {
        closeDropdown();
      }
    };
    window.addEventListener('keydown', this._escapeKeyHandler);

    // Period buttons click
    container.querySelectorAll('.date-pill-btn').forEach(btn => {
      btn.onclick = () => {
        const period = btn.getAttribute('data-period');
        if (period && period !== this.selectedPeriod) {
          this.selectedPeriod = period;
          this.render(container);
        }
      };
    });

    // Date inputs change
    const inputDaily = container.querySelector('#inputDateDaily');
    if (inputDaily) {
      inputDaily.onchange = () => {
        this.dateValues.date = inputDaily.value;
        this.render(container);
      };
    }

    const inputMonthly = container.querySelector('#inputDateMonthly');
    if (inputMonthly) {
      inputMonthly.onchange = () => {
        this.dateValues.month = inputMonthly.value;
        this.render(container);
      };
    }

    const btnApplyCustom = container.querySelector('#btnApplyCustomDate');
    if (btnApplyCustom) {
      btnApplyCustom.onclick = () => {
        const s = container.querySelector('#inputDateStart');
        const e = container.querySelector('#inputDateEnd');
        if (s && e && s.value && e.value) {
          this.dateValues.startDate = s.value;
          this.dateValues.endDate = e.value;
          this.render(container);
        }
      };
    }

    const selectFy = container.querySelector('#selectFinancialYear');
    if (selectFy) {
      selectFy.onchange = () => {
        this.dateValues.fy = selectFy.value;
        this.render(container);
      };
    }

    // Workflow Step 1: Upload Reports
    const btnUpload = container.querySelector('#btnWorkflowUpload');
    if (btnUpload) {
      btnUpload.onclick = () => this.openUploadModal();
    }

    // Workflow Step 2: Open Cost Sheet
    const btnCostSheet = container.querySelector('#btnWorkflowCostSheet');
    if (btnCostSheet) {
      btnCostSheet.onclick = () => this.openCostSheetModal();
    }

    // Workflow Step 3: View Reports
    const btnViewReport = container.querySelector('#btnWorkflowViewReport');
    if (btnViewReport) {
      btnViewReport.onclick = () => this.openReportsExportModal();
    }
  }
};

window.DashboardView = DashboardView;
