/**
 * Cartman Complete Stock Management View Component
 *
 * Implements:
 * 1. Stock Dashboard / Overview (KPI summary cards, Stock In vs Out comparison, top products, critical alerts)
 * 2. Stock List (Inventory table with search, status filters, sorting, pagination, add/edit product, details modal, export)
 * 3. Stock In / Stock Out & Adjustments (Stock In, Stock Out with negative prevention, Damage/Lost/Audit adjustments)
 * 4. Low Stock Alerts (threshold warnings, suggested reorders, estimated reorder capital)
 * 5. Stock Movement History (traceable ledger with date filters, type filters, export)
 * 6. Exceptions (unmatched Amazon Order SKUs and unclear return dispositions with mapping / creation)
 */

function escapeHtml(str) {
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const StockView = {
  activeTab: 'overview', // 'overview' | 'list' | 'in_out' | 'low_stock' | 'movements' | 'exceptions'
  productsFilter: {
    search: '',
    status: 'all',
    category: 'all',
    sortBy: 'name',
    sortOrder: 'asc',
    page: 1,
    limit: 10
  },
  movementsFilter: {
    search: '',
    type: 'all',
    source: 'all',
    startDate: '',
    endDate: '',
    page: 1,
    limit: 15
  },
  alertsFilter: {
    search: '',
    status: 'all'
  },
  accountReportFilter: {
    marketplace: 'all',
    accountId: 'all',
    search: '',
    productSearch: '',
    startDate: '',
    endDate: '',
    sortBy: 'netAllocated',
    sortOrder: 'desc',
    page: 1,
    limit: 15
  },
  selectedReportAccountId: null,
  inOutSubTab: 'in', // 'in' | 'out' | 'adjust'
  cachedProducts: [],
  cachedAccounts: null,

  formatMarketplace(m) {
    if (!m) return '';
    const str = String(m).trim().toLowerCase();
    return str.charAt(0).toUpperCase() + str.slice(1);
  },

  getMarketplaceBadgeStyle(mkt) {
    const m = (mkt || '').toLowerCase();
    if (m === 'amazon') return 'background: #fffbeb; color: #b45309; border: 1px solid #fde68a;';
    if (m === 'flipkart') return 'background: #eff6ff; color: #1d4ed8; border: 1px solid #bfdbfe;';
    if (m === 'meesho') return 'background: #fdf2f8; color: #be185d; border: 1px solid #fbcfe8;';
    return 'background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1;';
  },

  async loadActiveAccounts(forceRefresh = false) {
    if (this.cachedAccounts && !forceRefresh) {
      return this.cachedAccounts;
    }
    try {
      const res = await API.accounts.getAll({ includeInactive: 'false' }).catch(() => ({ data: [] }));
      const accounts = (res && res.data) || [];
      const activeOnly = accounts.filter(a => a.isActive !== false && a.connectionStatus !== 'disabled');
      this.cachedAccounts = activeOnly;
      return activeOnly;
    } catch (err) {
      console.error('[StockView] Failed to load active marketplace accounts:', err);
      return this.cachedAccounts || [];
    }
  },

  groupAccountsByMarketplace(accounts = []) {
    const groups = {};
    for (const a of accounts) {
      const mktKey = (a.marketplace || 'other').toLowerCase();
      if (!groups[mktKey]) groups[mktKey] = [];
      groups[mktKey].push(a);
    }
    const order = ['amazon', 'flipkart', 'meesho', 'blinkit'];
    const sortedKeys = Object.keys(groups).sort((a, b) => {
      const idxA = order.indexOf(a);
      const idxB = order.indexOf(b);
      if (idxA !== -1 && idxB !== -1) return idxA - idxB;
      if (idxA !== -1) return -1;
      if (idxB !== -1) return 1;
      return a.localeCompare(b);
    });

    const result = {};
    for (const k of sortedKeys) {
      result[k] = groups[k].sort((x, y) => (x.accountName || '').localeCompare(y.accountName || ''));
    }
    return result;
  },

  renderSendToAccountOptions(accounts = [], searchQuery = '', selectedId = '') {
    const q = (searchQuery || '').trim().toLowerCase();
    let filtered = accounts;
    if (q) {
      filtered = accounts.filter(a =>
        (a.accountName && a.accountName.toLowerCase().includes(q)) ||
        (a.marketplace && a.marketplace.toLowerCase().includes(q)) ||
        (a.id && a.id.toLowerCase().includes(q)) ||
        (a.sellerId && a.sellerId.toLowerCase().includes(q))
      );
    }

    if (filtered.length === 0) {
      return `<option value="" disabled selected>⚠️ No active marketplace accounts match "${escapeHtml(searchQuery)}"</option>`;
    }

    const grouped = this.groupAccountsByMarketplace(filtered);
    let html = `<option value="">-- Select Destination Marketplace Account * --</option>`;

    for (const [mkt, accList] of Object.entries(grouped)) {
      const mktTitle = this.formatMarketplace(mkt);
      html += `<optgroup label="${escapeHtml(mktTitle)} (${accList.length})">`;
      for (const a of accList) {
        const isSelected = selectedId && (a.id === selectedId || a.accountId === selectedId);
        const displayName = `${mktTitle} – ${escapeHtml(a.accountName)}`;
        html += `
          <option value="${escapeHtml(a.id)}" 
                  data-marketplace="${escapeHtml(a.marketplace)}" 
                  data-name="${escapeHtml(a.accountName)}"
                  data-sellerid="${escapeHtml(a.sellerId || '')}"
                  ${isSelected ? 'selected' : ''}>
            ${displayName}
          </option>
        `;
      }
      html += `</optgroup>`;
    }

    return html;
  },

  async render(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 60px 20px; color: #64748b;">
        <div style="font-size: 36px; margin-bottom: 12px; animation: spin 1s infinite linear;">🔄</div>
        <div style="font-size: 15px; font-weight: 600;">Loading Stock Management Analytics...</div>
      </div>
    `;

    try {
      const [overviewRes, productsRes] = await Promise.all([
        API.stock.getOverview().catch(() => ({ summary: {}, analytics: {} })),
        API.stock.getProducts({ limit: 1000 }).catch(() => ({ products: [] })),
        this.loadActiveAccounts(false).catch(() => [])
      ]);

      this.cachedProducts = (productsRes && productsRes.products) || [];
      this.renderModule(container, overviewRes);
    } catch (err) {
      container.innerHTML = `
        <div class="stock-page-container">
          <div class="upload-confirm-banner error">
            <div>
              <div style="font-weight: 700; font-size: 15px;">Failed to load Stock Management</div>
              <div style="font-size: 13px; margin-top: 4px;">${escapeHtml(err.message)}</div>
            </div>
            <button class="btn-primary" onclick="window.StockView.render(document.getElementById('viewContainer'))" style="margin-left: auto;">Retry</button>
          </div>
        </div>
      `;
    }
  },

  renderModule(container, overviewData) {
    const summary = overviewData.summary || {};
    const pendingExceptionsCount = summary.pendingExceptionsCount || 0;

    container.innerHTML = `
      <div class="stock-page-container">
        <!-- Top Sub-Navigation Tabs -->
        <nav class="stock-tabs-nav">
          <button type="button" class="stock-tab-btn ${this.activeTab === 'overview' ? 'active' : ''}" data-tab="overview">
            <span>📊</span>
            <span>Overview</span>
          </button>
          <button type="button" class="stock-tab-btn ${this.activeTab === 'list' ? 'active' : ''}" data-tab="list">
            <span>📋</span>
            <span>Stock List</span>
          </button>
          <button type="button" class="stock-tab-btn ${this.activeTab === 'in_out' ? 'active' : ''}" data-tab="in_out">
            <span>🔄</span>
            <span>Stock In / Out</span>
          </button>
          <button type="button" class="stock-tab-btn ${this.activeTab === 'account_report' ? 'active' : ''}" data-tab="account_report">
            <span>🏢</span>
            <span>Account-wise Stock Report</span>
          </button>
          <button type="button" class="stock-tab-btn ${this.activeTab === 'low_stock' ? 'active' : ''}" data-tab="low_stock">
            <span>⚠️</span>
            <span>Low Stock Alerts</span>
            ${summary.lowStockProducts + summary.outOfStockProducts > 0 ? `
              <span class="stock-tab-badge">${summary.lowStockProducts + summary.outOfStockProducts}</span>
            ` : ''}
          </button>
          <button type="button" class="stock-tab-btn ${this.activeTab === 'movements' ? 'active' : ''}" data-tab="movements">
            <span>📜</span>
            <span>Movement History</span>
          </button>
          <button type="button" class="stock-tab-btn ${this.activeTab === 'exceptions' ? 'active' : ''}" data-tab="exceptions">
            <span>⚠️</span>
            <span>Exceptions</span>
            ${pendingExceptionsCount > 0 ? `
              <span class="stock-tab-badge">${pendingExceptionsCount}</span>
            ` : ''}
          </button>
        </nav>

        <!-- Dynamic Content Container -->
        <div id="stockTabContent">
          <!-- Rendered dynamically by activeTab -->
        </div>
      </div>
    `;

    this.bindTabEvents(container);
    this.renderActiveTab(container, overviewData);
  },

  bindTabEvents(container) {
    container.querySelectorAll('.stock-tab-btn').forEach(btn => {
      btn.onclick = () => {
        const tab = btn.getAttribute('data-tab');
        if (tab && tab !== this.activeTab) {
          this.activeTab = tab;
          container.querySelectorAll('.stock-tab-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          this.renderActiveTab(container);
        }
      };
    });

    const tabContent = container.querySelector('#stockTabContent');
    if (tabContent && !tabContent._exportBound) {
      tabContent._exportBound = true;
      tabContent.addEventListener('click', (e) => {
        const exportAnchor = e.target.closest('a[href*="/api/stock/"]');
        if (exportAnchor) {
          e.preventDefault();
          const url = exportAnchor.getAttribute('href');
          const fallback = url.includes('format=csv') ? 'cartman-stock-export.csv' : 'cartman-stock-export.xlsx';
          API.download(url, fallback);
        }
      });
    }
  },

  async renderActiveTab(container, initialOverview) {
    const tabContainer = container.querySelector('#stockTabContent');
    if (!tabContainer) return;

    if (this.activeTab === 'overview') {
      this.renderOverviewTab(tabContainer, initialOverview);
    } else if (this.activeTab === 'list') {
      await this.renderStockListTab(tabContainer);
    } else if (this.activeTab === 'in_out') {
      if (!this.cachedAccounts) {
        await this.loadActiveAccounts(true);
      }
      this.renderStockInOutTab(tabContainer);
    } else if (this.activeTab === 'account_report') {
      await this.renderAccountReportTab(tabContainer);
    } else if (this.activeTab === 'low_stock') {
      await this.renderLowStockTab(tabContainer);
    } else if (this.activeTab === 'movements') {
      await this.renderMovementsTab(tabContainer);
    } else if (this.activeTab === 'exceptions') {
      await this.renderExceptionsTab(tabContainer);
    }
  },

  // =========================================================================
  // 1. Stock Dashboard / Overview Tab
  // =========================================================================
  renderOverviewTab(container, overviewData) {
    const fInr = (v) => API.formatInr(v);
    const summary = (overviewData && overviewData.summary) || {};
    const analytics = (overviewData && overviewData.analytics) || {};
    const topProducts = analytics.topStockProducts || [];
    const criticalProducts = analytics.criticalProducts || [];
    const stockIn = analytics.stockInTotal || 0;
    const stockOut = analytics.stockOutTotal || 0;
    const netUnits = stockIn - stockOut;

    container.innerHTML = `
      <!-- 7 Summary KPI Cards -->
      <div class="stock-summary-grid">
        <div class="stock-stat-card accent-blue">
          <div class="stock-stat-title">
            <span>Total Products</span>
            <span>🏷️</span>
          </div>
          <div class="stock-stat-val">${summary.totalProducts || 0}</div>
          <div class="stock-stat-sub">Active SKU master catalog</div>
        </div>

        <div class="stock-stat-card accent-emerald">
          <div class="stock-stat-title">
            <span>Total Stock Quantity</span>
            <span>📦</span>
          </div>
          <div class="stock-stat-val">${summary.totalStockQuantity || 0}</div>
          <div class="stock-stat-sub">Total units on-hand</div>
        </div>

        <div class="stock-stat-card accent-emerald">
          <div class="stock-stat-title">
            <span>Available Stock</span>
            <span>✅</span>
          </div>
          <div class="stock-stat-val" style="color: #059669;">${summary.availableStock || 0}</div>
          <div class="stock-stat-sub">Current minus reserved</div>
        </div>

        <div class="stock-stat-card accent-purple">
          <div class="stock-stat-title">
            <span>Reserved Stock</span>
            <span>🔒</span>
          </div>
          <div class="stock-stat-val">${summary.reservedStock || 0}</div>
          <div class="stock-stat-sub">Allocated for dispatches</div>
        </div>

        <div class="stock-stat-card accent-amber">
          <div class="stock-stat-title">
            <span>Low Stock Products</span>
            <span>⚠️</span>
          </div>
          <div class="stock-stat-val" style="color: #d97706;">${summary.lowStockProducts || 0}</div>
          <div class="stock-stat-sub">At or below minimum level</div>
        </div>

        <div class="stock-stat-card accent-red">
          <div class="stock-stat-title">
            <span>Out of Stock</span>
            <span>🚫</span>
          </div>
          <div class="stock-stat-val" style="color: #dc2626;">${summary.outOfStockProducts || 0}</div>
          <div class="stock-stat-sub">Zero available inventory</div>
        </div>

        <div class="stock-stat-card accent-indigo">
          <div class="stock-stat-title">
            <span>Total Inventory Value</span>
            <span>₹</span>
          </div>
          <div class="stock-stat-val" style="font-size: 20px;">${fInr(summary.totalInventoryValue || 0)}</div>
          <div class="stock-stat-sub">Based on purchase costs</div>
        </div>
      </div>

      <!-- Analytics Grid: Stock In vs Out & Movement Distribution -->
      <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 20px; margin-bottom: 24px;">
        <!-- Card 1: Stock In vs Stock Out Comparison -->
        <div class="filter-card" style="padding: 22px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 16px;">
            <div style="font-size: 15px; font-weight: 700; color: #0f172a;">📊 Stock In vs Stock Out Movement</div>
            <span style="font-size: 12px; color: #64748b; font-weight: 600;">Lifetime Transactions</span>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin-bottom: 16px; text-align: center;">
            <div style="background: #f0fdf4; border: 1px solid #bbf7d0; border-radius: 8px; padding: 12px 10px;">
              <div style="font-size: 11.5px; color: #166534; font-weight: 600;">Total In</div>
              <div style="font-size: 20px; font-weight: 800; color: #15803d; margin-top: 2px;">+${stockIn}</div>
            </div>
            <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px 10px;">
              <div style="font-size: 11.5px; color: #1e40af; font-weight: 600;">Total Out</div>
              <div style="font-size: 20px; font-weight: 800; color: #2563eb; margin-top: 2px;">-${stockOut}</div>
            </div>
            <div style="background: #f8fafc; border: 1px solid var(--border-color); border-radius: 8px; padding: 12px 10px;">
              <div style="font-size: 11.5px; color: var(--text-muted); font-weight: 600;">Net Balance</div>
              <div style="font-size: 20px; font-weight: 800; color: ${netUnits >= 0 ? '#059669' : '#dc2626'}; margin-top: 2px;">
                ${netUnits >= 0 ? '+' : ''}${netUnits}
              </div>
            </div>
          </div>

          <!-- Progress Bar Representation -->
          <div style="font-size: 12px; color: var(--text-muted); margin-bottom: 6px; display: flex; justify-content: space-between;">
            <span>Stock Movement Ratio</span>
            <span><strong>${stockIn + stockOut > 0 ? Math.round((stockIn / (stockIn + stockOut)) * 100) : 50}% In</strong> / <strong>${stockIn + stockOut > 0 ? Math.round((stockOut / (stockIn + stockOut)) * 100) : 50}% Out</strong></span>
          </div>
          <div style="height: 10px; background: #e2e8f0; border-radius: 6px; overflow: hidden; display: flex;">
            <div style="width: ${stockIn + stockOut > 0 ? (stockIn / (stockIn + stockOut)) * 100 : 50}%; background: #10b981;"></div>
            <div style="width: ${stockIn + stockOut > 0 ? (stockOut / (stockIn + stockOut)) * 100 : 50}%; background: #3b82f6;"></div>
          </div>
        </div>

        <!-- Card 2: Top Products by Stock Quantity -->
        <div class="filter-card" style="padding: 22px;">
          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px;">
            <div style="font-size: 15px; font-weight: 700; color: #0f172a;">🏆 Top Products by Stock Quantity</div>
            <button class="btn-period" onclick="window.StockView.activeTab='list'; window.StockView.renderActiveTab(document.querySelector('.stock-page-container'));">View All →</button>
          </div>

          <div style="display: flex; flex-direction: column; gap: 10px;">
            ${topProducts.length === 0 ? `
              <div style="text-align: center; color: var(--text-dim); padding: 20px;">No product stock data available.</div>
            ` : topProducts.map((p, idx) => `
              <div style="display: flex; align-items: center; justify-content: space-between; padding: 8px 12px; background: #f8fafc; border-radius: 6px; border: 1px solid var(--border-color);">
                <div style="display: flex; align-items: center; gap: 10px; min-width: 0;">
                  <span style="font-weight: 700; color: #64748b; font-size: 12px; width: 16px;">#${idx + 1}</span>
                  <div style="overflow: hidden; text-overflow: ellipsis; white-space: nowrap;">
                    <div style="font-size: 13px; font-weight: 600; color: #0f172a; text-overflow: ellipsis; overflow: hidden;">${escapeHtml(p.name)}</div>
                    <div style="font-size: 11px; color: #64748b;">SKU: <code>${escapeHtml(p.sku)}</code></div>
                  </div>
                </div>
                <div style="text-align: right; flex-shrink: 0; margin-left: 12px;">
                  <div style="font-weight: 700; font-size: 14px; color: #059669;">${p.currentStock} units</div>
                  <div style="font-size: 11px; color: #64748b;">${fInr(p.totalStockValue)}</div>
                </div>
              </div>
            `).join('')}
          </div>
        </div>
      </div>

      <!-- Critical Attention / Low Stock Banner Table -->
      <div class="filter-card" style="padding: 22px;">
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 14px;">
          <div>
            <div style="font-size: 15px; font-weight: 700; color: #0f172a;">⚠️ Critical Stock Attention Required</div>
            <div style="font-size: 12px; color: #64748b; margin-top: 2px;">Items that have reached zero stock or fallen below the configured minimum threshold</div>
          </div>
          <button class="btn-primary" onclick="window.StockView.activeTab='low_stock'; window.StockView.renderActiveTab(document.querySelector('.stock-page-container'));" style="font-size: 12px; padding: 6px 14px;">
            View All Alerts (${criticalProducts.length}) →
          </button>
        </div>

        ${criticalProducts.length === 0 ? `
          <div style="text-align: center; padding: 30px; color: #059669; font-weight: 600; background: #ecfdf5; border-radius: 8px;">
            🎉 All products have healthy available inventory above their minimum stock thresholds!
          </div>
        ` : `
          <div class="data-table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Product</th>
                  <th>SKU</th>
                  <th>Available Stock</th>
                  <th>Minimum Level</th>
                  <th>Shortfall</th>
                  <th>Suggested Reorder</th>
                  <th>Action</th>
                </tr>
              </thead>
              <tbody>
                ${criticalProducts.map(p => `
                  <tr>
                    <td><strong>${escapeHtml(p.name)}</strong></td>
                    <td><code>${escapeHtml(p.sku)}</code></td>
                    <td>
                      <span class="stock-badge ${p.stockStatus}">
                        ${p.availableStock} units (${p.stockStatus === 'out_of_stock' ? 'Out of Stock' : 'Low Stock'})
                      </span>
                    </td>
                    <td>${p.minStockLevel}</td>
                    <td style="color: #dc2626; font-weight: 600;">-${p.shortfall}</td>
                    <td style="font-weight: 700; color: #2563eb;">+${p.suggestedReorder} units</td>
                    <td>
                      <button class="btn-primary" onclick="window.StockView.openQuickStockIn('${escapeHtml(p.sku)}', ${p.suggestedReorder})" style="font-size: 11px; padding: 4px 10px;">
                        📥 Restock
                      </button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        `}
      </div>
    `;
  },

  // =========================================================================
  // 2. Stock List (Inventory Table) Tab
  // =========================================================================
  async renderStockListTab(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #64748b;">
        <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Loading inventory records...</div>
      </div>
    `;

    try {
      const res = await API.stock.getProducts(this.productsFilter);
      const { products = [], total = 0, page = 1, totalPages = 1, summary = {} } = res;
      const fInr = (v) => API.formatInr(v);

      container.innerHTML = `
        <!-- Filter and Action Bar -->
        <div class="stock-action-bar">
          <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap; flex: 1 1 380px;">
            <!-- Search Box -->
            <div style="position: relative; min-width: 240px; flex: 1;">
              <input type="text" class="form-control" id="stockListSearch" placeholder="Search by Product Name, SKU, ASIN..." value="${escapeHtml(this.productsFilter.search)}" style="font-size: 13px; padding-left: 32px;">
              <span style="position: absolute; left: 10px; top: 50%; transform: translateY(-50%); font-size: 14px; color: #94a3b8;">🔍</span>
            </div>

            <!-- Category Filter -->
            <select class="form-control" id="stockListCategory" style="width: auto; font-size: 13px;">
              <option value="all">All Categories</option>
              <option value="Audio" ${this.productsFilter.category === 'Audio' ? 'selected' : ''}>Audio</option>
              <option value="Computer Accessories" ${this.productsFilter.category === 'Computer Accessories' ? 'selected' : ''}>Computer Accessories</option>
              <option value="Cables & Hubs" ${this.productsFilter.category === 'Cables & Hubs' ? 'selected' : ''}>Cables & Hubs</option>
              <option value="Power & Adapters" ${this.productsFilter.category === 'Power & Adapters' ? 'selected' : ''}>Power & Adapters</option>
              <option value="General" ${this.productsFilter.category === 'General' ? 'selected' : ''}>General</option>
            </select>
          </div>

          <!-- Buttons: Add Product & Exports -->
          <div style="display: flex; align-items: center; gap: 8px;">
            <a href="${API.stock.getExportUrl('products', 'xlsx')}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📥 Export Excel (.xlsx)
            </a>
            <a href="${API.stock.getExportUrl('products', 'csv')}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📄 Export CSV
            </a>
            <button class="btn-primary" id="btnOpenAddProductModal" style="font-size: 13px; font-weight: 600; padding: 7px 16px;">
              ➕ Add Product
            </button>
          </div>
        </div>

        <!-- Filter Status Capsules -->
        <div class="stock-action-bar" style="margin-top: -6px; margin-bottom: 14px;">
          <div class="stock-filter-capsules">
            <button class="stock-filter-pill ${this.productsFilter.status === 'all' ? 'active' : ''}" data-status="all">
              All Products (${summary.totalProducts || total})
            </button>
            <button class="stock-filter-pill ${this.productsFilter.status === 'in_stock' ? 'active' : ''}" data-status="in_stock">
              In Stock (${summary.inStockCount || 0})
            </button>
            <button class="stock-filter-pill ${this.productsFilter.status === 'low_stock' ? 'active' : ''}" data-status="low_stock">
              Low Stock (${summary.lowStockCount || 0})
            </button>
            <button class="stock-filter-pill ${this.productsFilter.status === 'out_of_stock' ? 'active' : ''}" data-status="out_of_stock">
              Out of Stock (${summary.outOfStockCount || 0})
            </button>
            <button class="stock-filter-pill ${this.productsFilter.status === 'damaged' ? 'active' : ''}" data-status="damaged">
              Damaged (${summary.damagedCount || 0})
            </button>
          </div>

          <div style="font-size: 12px; color: #64748b;">
            Total Stock Value: <strong>${fInr(summary.totalValue || 0)}</strong>
          </div>
        </div>

        <!-- Inventory Data Table -->
        <div class="data-table-container" style="margin-bottom: 0;">
          <table class="data-table">
            <thead>
              <tr>
                <th style="cursor: pointer;" id="thSortName">Product Name ↕</th>
                <th style="cursor: pointer;" id="thSortSku">SKU ↕</th>
                <th>ASIN</th>
                <th class="text-right">Opening</th>
                <th class="text-right" style="cursor: pointer;" id="thSortCurrent">Current ↕</th>
                <th class="text-right">Reserved</th>
                <th class="text-right" style="cursor: pointer;" id="thSortAvailable">Available ↕</th>
                <th class="text-right">Damaged</th>
                <th class="text-right">Min Level</th>
                <th class="text-right">Unit Cost</th>
                <th class="text-right" style="cursor: pointer;" id="thSortValue">Total Value ↕</th>
                <th>Status</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${products.length === 0 ? `
                <tr>
                  <td colspan="13" style="text-align: center; padding: 40px; color: var(--text-dim);">
                    No products matched the current search or filter criteria.
                  </td>
                </tr>
              ` : products.map(p => `
                <tr>
                  <td>
                    <div style="font-weight: 600; color: #0f172a;">${escapeHtml(p.name)}</div>
                    <div style="font-size: 11px; color: #64748b;">${escapeHtml(p.category || 'General')}</div>
                  </td>
                  <td><code>${escapeHtml(p.sku)}</code></td>
                  <td>${p.asin ? `<code>${escapeHtml(p.asin)}</code>` : '<span style="color:#94a3b8;">—</span>'}</td>
                  <td class="text-right" style="color: #64748b;">${p.openingStock}</td>
                  <td class="text-right" style="font-weight: 700;">${p.currentStock}</td>
                  <td class="text-right" style="color: #8b5cf6;">${p.reservedStock}</td>
                  <td class="text-right">
                    <strong style="color: ${p.availableStock <= 0 ? '#dc2626' : (p.availableStock <= p.minStockLevel ? '#d97706' : '#059669')};">
                      ${p.availableStock}
                    </strong>
                  </td>
                  <td class="text-right" style="color: ${p.damagedStock > 0 ? '#dc2626' : '#64748b'}; font-weight: ${p.damagedStock > 0 ? '600' : '400'};">
                    ${p.damagedStock}
                  </td>
                  <td class="text-right" style="color: #64748b;">${p.minStockLevel}</td>
                  <td class="text-right">${fInr(p.costPerUnit)}</td>
                  <td class="text-right" style="font-weight: 700; color: #0f172a;">${fInr(p.totalStockValue)}</td>
                  <td>
                    <span class="stock-badge ${p.stockStatus}">
                      ${p.stockStatus === 'in_stock' ? 'In Stock' : (p.stockStatus === 'low_stock' ? 'Low Stock' : 'Out of Stock')}
                    </span>
                  </td>
                  <td>
                    <div style="display: flex; gap: 6px;">
                      <button class="btn-period" onclick="window.StockView.openProductDetailsModal('${p.id}')" title="View stock ledger and details" style="padding: 4px 8px; font-size: 11px;">
                        👁️
                      </button>
                      <button class="btn-period" onclick="window.StockView.openEditProductModal('${p.id}')" title="Edit product information" style="padding: 4px 8px; font-size: 11px;">
                        ✏️
                      </button>
                      <button class="btn-period" onclick="window.StockView.openQuickStockIn('${escapeHtml(p.sku)}', 10)" title="Quick Stock In" style="padding: 4px 8px; font-size: 11px;">
                        📥
                      </button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>

        <!-- Pagination Controls -->
        <div class="stock-pagination">
          <div>
            Showing <strong>${products.length > 0 ? (page - 1) * this.productsFilter.limit + 1 : 0}</strong>
            to <strong>${Math.min(page * this.productsFilter.limit, total)}</strong> of <strong>${total}</strong> products
          </div>

          <div class="stock-page-btns">
            <button class="btn-page" id="btnStockPagePrev" ${page <= 1 ? 'disabled' : ''}>← Previous</button>
            <span style="font-size: 12px; font-weight: 600; padding: 0 4px;">Page ${page} of ${totalPages}</span>
            <button class="btn-page" id="btnStockPageNext" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
          </div>
        </div>
      `;

      this.bindStockListEvents(container);
    } catch (err) {
      container.innerHTML = `<div class="upload-confirm-banner error">${escapeHtml(err.message)}</div>`;
    }
  },

  bindStockListEvents(container) {
    // Search input with debounce
    const searchInput = container.querySelector('#stockListSearch');
    if (searchInput) {
      let timer;
      searchInput.oninput = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          this.productsFilter.search = searchInput.value;
          this.productsFilter.page = 1;
          this.renderStockListTab(container);
        }, 300);
      };
    }

    // Category select
    const catSelect = container.querySelector('#stockListCategory');
    if (catSelect) {
      catSelect.onchange = () => {
        this.productsFilter.category = catSelect.value;
        this.productsFilter.page = 1;
        this.renderStockListTab(container);
      };
    }

    // Status filter capsules
    container.querySelectorAll('.stock-filter-pill').forEach(btn => {
      btn.onclick = () => {
        this.productsFilter.status = btn.getAttribute('data-status');
        this.productsFilter.page = 1;
        this.renderStockListTab(container);
      };
    });

    // Pagination buttons
    const btnPrev = container.querySelector('#btnStockPagePrev');
    const btnNext = container.querySelector('#btnStockPageNext');
    if (btnPrev) {
      btnPrev.onclick = () => {
        if (this.productsFilter.page > 1) {
          this.productsFilter.page--;
          this.renderStockListTab(container);
        }
      };
    }
    if (btnNext) {
      btnNext.onclick = () => {
        this.productsFilter.page++;
        this.renderStockListTab(container);
      };
    }

    // Sorting headers
    const bindSort = (elemId, field) => {
      const el = container.querySelector(elemId);
      if (el) {
        el.onclick = () => {
          if (this.productsFilter.sortBy === field) {
            this.productsFilter.sortOrder = this.productsFilter.sortOrder === 'asc' ? 'desc' : 'asc';
          } else {
            this.productsFilter.sortBy = field;
            this.productsFilter.sortOrder = 'asc';
          }
          this.renderStockListTab(container);
        };
      }
    };
    bindSort('#thSortName', 'name');
    bindSort('#thSortSku', 'sku');
    bindSort('#thSortCurrent', 'currentStock');
    bindSort('#thSortAvailable', 'availableStock');
    bindSort('#thSortValue', 'totalStockValue');

    // Add Product Modal Button
    const btnAddProd = container.querySelector('#btnOpenAddProductModal');
    if (btnAddProd) {
      btnAddProd.onclick = () => this.openAddProductModal();
    }
  },

  // =========================================================================
  // 3. Stock In / Out & Adjustments Tab
  // =========================================================================
  renderStockInOutTab(container) {
    const products = this.cachedProducts;
    const accounts = this.cachedAccounts || [];

    container.innerHTML = `
      <div style="max-width: 820px; margin: 0 auto;">
        <!-- Sub-Tabs: Stock In, Stock Out, Adjustments -->
        <div style="display: flex; gap: 10px; margin-bottom: 20px;">
          <button type="button" class="btn-secondary ${this.inOutSubTab === 'in' ? 'active' : ''}" id="tabSubStockIn" style="flex: 1; justify-content: center; padding: 10px; font-weight: 600;">
            📥 Stock In (Purchase / Restock)
          </button>
          <button type="button" class="btn-secondary ${this.inOutSubTab === 'out' ? 'active' : ''}" id="tabSubStockOut" style="flex: 1; justify-content: center; padding: 10px; font-weight: 600;">
            📤 Stock Out (Direct Dispatch / Sale)
          </button>
          <button type="button" class="btn-secondary ${this.inOutSubTab === 'adjust' ? 'active' : ''}" id="tabSubStockAdjust" style="flex: 1; justify-content: center; padding: 10px; font-weight: 600;">
            ⚙️ Adjustments (Damage / Loss / Recount)
          </button>
        </div>

        <div class="filter-card" style="padding: 28px;">
          <!-- 1. Stock In Form -->
          <div id="sectionStockInForm" style="${this.inOutSubTab === 'in' ? '' : 'display: none;'}">
            <div style="margin-bottom: 18px;">
              <h3 style="font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 4px;">📥 Add Stock (Inward Movement)</h3>
              <p style="font-size: 13px; color: #64748b;">Record purchase shipments, factory inward deliveries, or supplier restocking into sellable warehouse inventory.</p>
            </div>

            <form id="formStockIn" onsubmit="return false;">
              <div class="form-group" style="margin-bottom: 14px;">
                <label class="form-label">Select Target Product *</label>
                <select class="form-control" id="inProductSelect" required style="font-size: 13.5px;">
                  <option value="">-- Choose a Product / SKU --</option>
                  ${products.map(p => `
                    <option value="${p.id}" data-sku="${escapeHtml(p.sku)}" data-cost="${p.costPerUnit}">
                      ${escapeHtml(p.name)} [SKU: ${escapeHtml(p.sku)}] (Current: ${p.currentStock})
                    </option>
                  `).join('')}
                </select>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
                <div class="form-group">
                  <label class="form-label">Quantity to Add (Units) *</label>
                  <input type="number" min="1" step="1" class="form-control" id="inQuantity" placeholder="e.g. 50" required>
                </div>
                <div class="form-group">
                  <label class="form-label">Purchase Unit Cost (₹)</label>
                  <input type="number" min="0" step="0.01" class="form-control" id="inUnitCost" placeholder="0.00">
                </div>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
                <div class="form-group">
                  <label class="form-label">Supplier / Vendor</label>
                  <input type="text" class="form-control" id="inSupplier" placeholder="e.g. Apex Electronics Manufacturing">
                </div>
                <div class="form-group">
                  <label class="form-label">Movement Date *</label>
                  <input type="date" class="form-control" id="inDate" value="${new Date().toISOString().split('T')[0]}" required>
                </div>
              </div>

              <div class="form-group" style="margin-bottom: 14px;">
                <label class="form-label">Reference Number (PO / Bill / Inward No.)</label>
                <input type="text" class="form-control" id="inReference" placeholder="e.g. PO-2026-091">
              </div>

              <div class="form-group" style="margin-bottom: 20px;">
                <label class="form-label">Audit Notes</label>
                <textarea class="form-control" id="inNotes" rows="2" placeholder="Optional supplier notes, batch numbers, or warehouse bin location..."></textarea>
              </div>

              <button type="submit" class="btn-primary" id="btnSubmitStockIn" style="width: 100%; justify-content: center; padding: 11px; font-weight: 600; font-size: 14px;">
                📥 Confirm & Add Stock to Warehouse
              </button>
            </form>
          </div>

          <!-- 2. Stock Out Form -->
          <div id="sectionStockOutForm" style="${this.inOutSubTab === 'out' ? '' : 'display: none;'}">
            <div style="margin-bottom: 18px;">
              <h3 style="font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 4px;">📤 Reduce Stock (Outward Movement)</h3>
              <p style="font-size: 13px; color: #64748b;">Record manual dispatches, direct B2B shipments, marketing samples, or stock removals. Negative stock is protected automatically.</p>
            </div>

            <form id="formStockOut" onsubmit="return false;">
              <div class="form-group" style="margin-bottom: 14px;">
                <label class="form-label">Select Target Product *</label>
                <select class="form-control" id="outProductSelect" required style="font-size: 13.5px;">
                  <option value="">-- Choose a Product / SKU --</option>
                  ${products.map(p => `
                    <option value="${p.id}" data-sku="${escapeHtml(p.sku)}" data-avail="${p.availableStock}" data-current="${p.currentStock}">
                      ${escapeHtml(p.name)} [SKU: ${escapeHtml(p.sku)}] (Available: ${p.availableStock} | Total: ${p.currentStock})
                    </option>
                  `).join('')}
                </select>
              </div>

              <div id="outStockAvailabilityNotice" style="display: none; background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 6px; padding: 8px 12px; margin-bottom: 14px; font-size: 12.5px; color: #065f46;">
                Currently Available: <strong id="outAvailUnits">0</strong> units.
              </div>

              <!-- Dynamic Send To Marketplace Account Dropdown -->
              <div class="form-group" style="margin-bottom: 16px; background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                  <label class="form-label" for="outSendToAccountSelect" style="margin-bottom: 0; font-weight: 700; color: #0f172a; display: flex; align-items: center; gap: 6px;">
                    <span>🏷️ Send To (Marketplace Account) *</span>
                  </label>
                  <button type="button" id="btnRefreshOutAccounts" class="btn-period" title="Fetch latest active accounts" style="font-size: 11px; padding: 3px 8px; height: auto;">
                    🔄 Refresh Accounts
                  </button>
                </div>
                <div style="font-size: 12px; color: #64748b; margin-bottom: 8px;">
                  Select the destination marketplace account (Amazon, Flipkart, Meesho) for this outward dispatch.
                </div>

                <!-- Account quick search input -->
                <div style="margin-bottom: 8px;">
                  <input type="text" class="form-control" id="outAccountSearchInput" 
                         placeholder="🔍 Quick search accounts (e.g. Amazon, Cartman, Nestly)..." 
                         style="font-size: 12.5px; padding: 7px 10px; background: #ffffff;">
                </div>

                <!-- Dropdown with grouped optgroups -->
                <select class="form-control" id="outSendToAccountSelect" required style="font-size: 13.5px; background: #ffffff; font-weight: 500;">
                  ${this.renderSendToAccountOptions(accounts, '', '')}
                </select>

                <!-- Search count feedback -->
                <div id="outAccountSearchFeedback" style="font-size: 11.5px; color: #0284c7; margin-top: 5px; display: none;"></div>

                <!-- Selected Account Confirmation Badge -->
                <div id="outSelectedAccountBadge" style="display: none; margin-top: 10px; background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 6px; padding: 8px 12px; font-size: 12.5px; color: #1e40af;">
                  <span style="font-size: 14px; margin-right: 4px;">🎯</span>
                  <strong>Destination:</strong> <span id="outBadgeAccountLabel" style="font-weight: 700;"></span>
                  <span id="outBadgeAccountId" style="color: #64748b; font-size: 11.5px; margin-left: 6px;"></span>
                </div>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
                <div class="form-group">
                  <label class="form-label">Quantity to Deduct *</label>
                  <input type="number" min="1" step="1" class="form-control" id="outQuantity" placeholder="e.g. 10" required>
                </div>
                <div class="form-group">
                  <label class="form-label">Outward Reason *</label>
                  <select class="form-control" id="outReason" required>
                    <option value="Direct B2B Sale">Direct B2B Dispatch</option>
                    <option value="Offline Counter Sale">Offline Customer Delivery</option>
                    <option value="Marketing Sample">Marketing / Influencer Sample</option>
                    <option value="Internal Transfer">Internal Office / R&D Transfer</option>
                    <option value="Disposal">Scrapped / Obsolete Disposal</option>
                    <option value="Other">Other Removal</option>
                  </select>
                </div>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
                <div class="form-group">
                  <label class="form-label">Movement Date *</label>
                  <input type="date" class="form-control" id="outDate" value="${new Date().toISOString().split('T')[0]}" required>
                </div>
                <div class="form-group">
                  <label class="form-label">Reference Number (Invoice / Dispatch ID)</label>
                  <input type="text" class="form-control" id="outReference" placeholder="e.g. DISP-2026-441">
                </div>
              </div>

              <div class="form-group" style="margin-bottom: 14px;">
                <label class="form-label">Audit Notes</label>
                <textarea class="form-control" id="outNotes" rows="2" placeholder="Recipient details, courier reference, or justification..."></textarea>
              </div>

              <!-- Negative stock protection override check -->
              <div id="outNegativeWarningBox" style="display: none; background: #fef2f2; border: 1.5px solid #fecaca; border-radius: 6px; padding: 12px; margin-bottom: 16px;">
                <div style="font-weight: 700; color: #dc2626; font-size: 13px; margin-bottom: 4px;">⚠️ Insufficient Available Stock Warning</div>
                <div style="font-size: 12px; color: #991b1b; line-height: 1.4; margin-bottom: 8px;">
                  The requested deduction exceeds the available stock. To prevent accounting discrepancies, negative stock deductions are prevented by default.
                </div>
                <label style="display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 600; color: #991b1b; cursor: pointer;">
                  <input type="checkbox" id="cbAuthorizeNegativeOut"> Authorize negative stock adjustment for this operation
                </label>
              </div>

              <button type="submit" class="btn-primary" id="btnSubmitStockOut" style="width: 100%; justify-content: center; padding: 11px; font-weight: 600; font-size: 14px; background: #2563eb;">
                📤 Confirm & Deduct Stock
              </button>
            </form>
          </div>

          <!-- 3. Adjustments Form -->
          <div id="sectionStockAdjustForm" style="${this.inOutSubTab === 'adjust' ? '' : 'display: none;'}">
            <div style="margin-bottom: 18px;">
              <h3 style="font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 4px;">⚙️ Inventory Adjustments & Audit Reconciliation</h3>
              <p style="font-size: 13px; color: #64748b;">Record warehouse damage, shrinkage/lost items, or physical stocktake recount corrections.</p>
            </div>

            <form id="formStockAdjust" onsubmit="return false;">
              <div class="form-group" style="margin-bottom: 14px;">
                <label class="form-label">Select Target Product *</label>
                <select class="form-control" id="adjProductSelect" required style="font-size: 13.5px;">
                  <option value="">-- Choose a Product / SKU --</option>
                  ${products.map(p => `
                    <option value="${p.id}" data-sku="${escapeHtml(p.sku)}" data-current="${p.currentStock}" data-damaged="${p.damagedStock}">
                      ${escapeHtml(p.name)} [SKU: ${escapeHtml(p.sku)}] (Current: ${p.currentStock} | Damaged: ${p.damagedStock})
                    </option>
                  `).join('')}
                </select>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
                <div class="form-group">
                  <label class="form-label">Adjustment Type *</label>
                  <select class="form-control" id="adjTypeSelect" required>
                    <option value="DAMAGED">Move to Damaged Stock (Warehouse Damage)</option>
                    <option value="LOST">Lost / Unaccounted Shrinkage</option>
                    <option value="MANUAL_ADJUSTMENT">Physical Recount (Set Exact Total)</option>
                    <option value="RETURNED">Manual Return Inward</option>
                  </select>
                </div>
                <div class="form-group">
                  <label class="form-label" id="lblAdjQuantity">Quantity *</label>
                  <input type="number" class="form-control" id="adjQuantity" placeholder="e.g. 5" required>
                </div>
              </div>

              <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
                <div class="form-group">
                  <label class="form-label">Adjustment Reason *</label>
                  <input type="text" class="form-control" id="adjReason" placeholder="e.g. Annual stock audit variance / water damage" required>
                </div>
                <div class="form-group">
                  <label class="form-label">Reference ID</label>
                  <input type="text" class="form-control" id="adjReference" placeholder="e.g. AUDIT-2026-Q1">
                </div>
              </div>

              <div class="form-group" style="margin-bottom: 16px;">
                <label class="form-label">Auditor / Manager Notes</label>
                <textarea class="form-control" id="adjNotes" rows="2" placeholder="Audit justification, location, inspection sign-off..."></textarea>
              </div>

              <label style="display: flex; align-items: center; gap: 8px; font-size: 12.5px; font-weight: 500; color: #475569; margin-bottom: 18px; cursor: pointer;">
                <input type="checkbox" id="cbAuthorizeAdj"> Authorize adjustment override
              </label>

              <button type="submit" class="btn-primary" id="btnSubmitStockAdjust" style="width: 100%; justify-content: center; padding: 11px; font-weight: 600; font-size: 14px; background: #64748b;">
                ⚙️ Apply Inventory Adjustment
              </button>
            </form>
          </div>
        </div>
      </div>
    `;

    this.bindStockInOutEvents(container);
  },

  bindStockInOutEvents(container) {
    const tabIn = container.querySelector('#tabSubStockIn');
    const tabOut = container.querySelector('#tabSubStockOut');
    const tabAdjust = container.querySelector('#tabSubStockAdjust');

    const secIn = container.querySelector('#sectionStockInForm');
    const secOut = container.querySelector('#sectionStockOutForm');
    const secAdjust = container.querySelector('#sectionStockAdjustForm');

    tabIn.onclick = () => {
      this.inOutSubTab = 'in';
      tabIn.classList.add('active');
      tabOut.classList.remove('active');
      tabAdjust.classList.remove('active');
      secIn.style.display = 'block';
      secOut.style.display = 'none';
      secAdjust.style.display = 'none';
    };

    tabOut.onclick = () => {
      this.inOutSubTab = 'out';
      tabOut.classList.add('active');
      tabIn.classList.remove('active');
      tabAdjust.classList.remove('active');
      secOut.style.display = 'block';
      secIn.style.display = 'none';
      secAdjust.style.display = 'none';
    };

    tabAdjust.onclick = () => {
      this.inOutSubTab = 'adjust';
      tabAdjust.classList.add('active');
      tabIn.classList.remove('active');
      tabOut.classList.remove('active');
      secAdjust.style.display = 'block';
      secIn.style.display = 'none';
      secOut.style.display = 'none';
    };

    // Auto-fill unit cost on product select in Stock In
    const inSelect = container.querySelector('#inProductSelect');
    const inCost = container.querySelector('#inUnitCost');
    if (inSelect && inCost) {
      inSelect.onchange = () => {
        const opt = inSelect.selectedOptions[0];
        if (opt && opt.getAttribute('data-cost')) {
          inCost.value = opt.getAttribute('data-cost');
        }
      };
    }

    // Availability tracking on Stock Out
    const outSelect = container.querySelector('#outProductSelect');
    const outNotice = container.querySelector('#outStockAvailabilityNotice');
    const outAvailUnits = container.querySelector('#outAvailUnits');
    const outQty = container.querySelector('#outQuantity');
    const negWarning = container.querySelector('#outNegativeWarningBox');

    const checkOutAvailability = () => {
      if (!outSelect) return;
      const opt = outSelect.selectedOptions[0];
      if (opt && opt.value) {
        const avail = parseInt(opt.getAttribute('data-avail'), 10) || 0;
        outNotice.style.display = 'block';
        outAvailUnits.textContent = avail;

        const reqQty = parseInt(outQty.value, 10) || 0;
        if (reqQty > avail) {
          negWarning.style.display = 'block';
        } else {
          negWarning.style.display = 'none';
        }
      } else {
        outNotice.style.display = 'none';
        negWarning.style.display = 'none';
      }
    };

    if (outSelect) outSelect.onchange = checkOutAvailability;
    if (outQty) outQty.oninput = checkOutAvailability;

    // Adjustment label toggling for Recount vs Quantity
    const adjTypeSelect = container.querySelector('#adjTypeSelect');
    const lblAdjQty = container.querySelector('#lblAdjQuantity');
    const adjQty = container.querySelector('#adjQuantity');
    if (adjTypeSelect && lblAdjQty) {
      adjTypeSelect.onchange = () => {
        if (adjTypeSelect.value === 'MANUAL_ADJUSTMENT') {
          lblAdjQty.textContent = 'Actual Physical Stock Count (Total On-Hand) *';
          adjQty.placeholder = 'e.g. 110';
        } else {
          lblAdjQty.textContent = 'Quantity *';
          adjQty.placeholder = 'e.g. 5';
        }
      };
    }

    // Send To Account dropdown, search filter, and badge update
    const accountSelect = container.querySelector('#outSendToAccountSelect');
    const accountSearchInput = container.querySelector('#outAccountSearchInput');
    const accountFeedback = container.querySelector('#outAccountSearchFeedback');
    const badgeContainer = container.querySelector('#outSelectedAccountBadge');
    const badgeLabel = container.querySelector('#outBadgeAccountLabel');
    const badgeId = container.querySelector('#outBadgeAccountId');
    const btnRefreshAccounts = container.querySelector('#btnRefreshOutAccounts');

    const updateAccountBadge = () => {
      if (!accountSelect) return;
      const opt = accountSelect.selectedOptions[0];
      if (opt && opt.value) {
        const mkt = opt.getAttribute('data-marketplace') || '';
        const name = opt.getAttribute('data-name') || '';
        const mktFormatted = this.formatMarketplace(mkt);
        if (badgeLabel) badgeLabel.textContent = `${mktFormatted} – ${name}`;
        if (badgeId) badgeId.textContent = `[ID: ${opt.value}]`;
        if (badgeContainer) badgeContainer.style.display = 'block';
      } else {
        if (badgeContainer) badgeContainer.style.display = 'none';
      }
    };

    if (accountSelect) {
      accountSelect.onchange = updateAccountBadge;
    }

    if (accountSearchInput && accountSelect) {
      accountSearchInput.oninput = () => {
        const query = accountSearchInput.value.trim().toLowerCase();
        const currentVal = accountSelect.value;
        const accounts = this.cachedAccounts || [];

        accountSelect.innerHTML = this.renderSendToAccountOptions(accounts, query, currentVal);

        if (query) {
          const matchingCount = accounts.filter(a =>
            (a.accountName && a.accountName.toLowerCase().includes(query)) ||
            (a.marketplace && a.marketplace.toLowerCase().includes(query)) ||
            (a.id && a.id.toLowerCase().includes(query)) ||
            (a.sellerId && a.sellerId.toLowerCase().includes(query))
          ).length;

          if (accountFeedback) {
            accountFeedback.style.display = 'block';
            if (matchingCount > 0) {
              accountFeedback.style.color = '#0284c7';
              accountFeedback.textContent = `Found ${matchingCount} matching account${matchingCount === 1 ? '' : 's'}.`;
            } else {
              accountFeedback.style.color = '#dc2626';
              accountFeedback.textContent = `No active accounts match "${accountSearchInput.value}".`;
            }
          }
        } else {
          if (accountFeedback) accountFeedback.style.display = 'none';
        }
        updateAccountBadge();
      };

      accountSearchInput.onkeydown = (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          const accounts = this.cachedAccounts || [];
          const query = accountSearchInput.value.trim().toLowerCase();
          const matches = accounts.filter(a =>
            (a.accountName && a.accountName.toLowerCase().includes(query)) ||
            (a.marketplace && a.marketplace.toLowerCase().includes(query)) ||
            (a.id && a.id.toLowerCase().includes(query)) ||
            (a.sellerId && a.sellerId.toLowerCase().includes(query))
          );
          if (matches.length === 1) {
            accountSelect.value = matches[0].id;
            updateAccountBadge();
            accountSearchInput.blur();
          }
        }
      };
    }

    if (btnRefreshAccounts) {
      btnRefreshAccounts.onclick = async () => {
        btnRefreshAccounts.disabled = true;
        btnRefreshAccounts.textContent = '⏳ Refreshing...';
        try {
          const fresh = await this.loadActiveAccounts(true);
          const currentVal = accountSelect ? accountSelect.value : '';
          const currentSearch = accountSearchInput ? accountSearchInput.value : '';
          if (accountSelect) {
            accountSelect.innerHTML = this.renderSendToAccountOptions(fresh, currentSearch, currentVal);
            updateAccountBadge();
          }
          API.toast(`Refreshed ${fresh.length} active marketplace accounts.`, 'info');
        } catch (err) {
          API.toast('Failed to refresh accounts: ' + err.message, 'error');
        } finally {
          btnRefreshAccounts.disabled = false;
          btnRefreshAccounts.textContent = '🔄 Refresh Accounts';
        }
      };
    }

    // Submit Stock In
    const formIn = container.querySelector('#formStockIn');
    if (formIn) {
      formIn.onsubmit = async () => {
        const btn = container.querySelector('#btnSubmitStockIn');
        const prodId = container.querySelector('#inProductSelect').value;
        const qty = container.querySelector('#inQuantity').value;
        const cost = container.querySelector('#inUnitCost').value;
        const supplier = container.querySelector('#inSupplier').value;
        const date = container.querySelector('#inDate').value;
        const ref = container.querySelector('#inReference').value;
        const notes = container.querySelector('#inNotes').value;

        btn.disabled = true;
        btn.textContent = '⏳ Adding Stock...';

        try {
          await API.stock.recordMovement({
            productId: prodId,
            type: 'STOCK_IN',
            quantity: qty,
            unitCost: cost,
            supplier,
            date,
            referenceId: ref,
            notes
          });
          API.toast('Stock added successfully!', 'success');
          // Refresh products cache and view
          await this.render(document.getElementById('viewContainer'));
        } catch (err) {
          API.toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = '📥 Confirm & Add Stock to Warehouse';
        }
      };
    }

    // Submit Stock Out
    const formOut = container.querySelector('#formStockOut');
    if (formOut) {
      formOut.onsubmit = async () => {
        const btn = container.querySelector('#btnSubmitStockOut');
        const prodId = container.querySelector('#outProductSelect').value;
        const targetAccountId = container.querySelector('#outSendToAccountSelect') ? container.querySelector('#outSendToAccountSelect').value : '';
        const qty = container.querySelector('#outQuantity').value;
        const reason = container.querySelector('#outReason').value;
        const date = container.querySelector('#outDate').value;
        const ref = container.querySelector('#outReference').value;
        const notes = container.querySelector('#outNotes').value;
        const cbAuth = container.querySelector('#cbAuthorizeNegativeOut').checked;

        if (!targetAccountId) {
          API.toast('Please select a destination "Send To" marketplace account.', 'error');
          if (container.querySelector('#outSendToAccountSelect')) {
            container.querySelector('#outSendToAccountSelect').focus();
          }
          return;
        }

        const opt = container.querySelector('#outSendToAccountSelect').selectedOptions[0];
        const targetMarketplace = opt ? opt.getAttribute('data-marketplace') : '';
        const targetAccountName = opt ? opt.getAttribute('data-name') : '';

        btn.disabled = true;
        btn.textContent = '⏳ Deducting Stock...';

        try {
          await API.stock.recordMovement({
            productId: prodId,
            type: 'STOCK_OUT',
            quantity: qty,
            reason,
            date,
            referenceId: ref,
            notes,
            targetAccountId,
            targetMarketplace,
            targetAccountName,
            isAuthorizedAdjustment: cbAuth
          });
          API.toast('Stock deducted successfully!', 'success');
          await this.render(document.getElementById('viewContainer'));
        } catch (err) {
          API.toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = '📤 Confirm & Deduct Stock';
        }
      };
    }

    // Submit Adjustment
    const formAdjust = container.querySelector('#formStockAdjust');
    if (formAdjust) {
      formAdjust.onsubmit = async () => {
        const btn = container.querySelector('#btnSubmitStockAdjust');
        const prodId = container.querySelector('#adjProductSelect').value;
        const type = container.querySelector('#adjTypeSelect').value;
        const qty = container.querySelector('#adjQuantity').value;
        const reason = container.querySelector('#adjReason').value;
        const ref = container.querySelector('#adjReference').value;
        const notes = container.querySelector('#adjNotes').value;
        const cbAuth = container.querySelector('#cbAuthorizeAdj').checked;

        btn.disabled = true;
        btn.textContent = '⏳ Applying Adjustment...';

        try {
          await API.stock.recordMovement({
            productId: prodId,
            type,
            quantity: qty,
            newCount: type === 'MANUAL_ADJUSTMENT' ? qty : undefined,
            reason,
            referenceId: ref,
            notes,
            isAuthorizedAdjustment: cbAuth
          });
          API.toast('Adjustment applied successfully!', 'success');
          await this.render(document.getElementById('viewContainer'));
        } catch (err) {
          API.toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = '⚙️ Apply Inventory Adjustment';
        }
      };
    }
  },

  // =========================================================================
  // 4. Account-wise Stock Report Tab
  // =========================================================================
  async renderAccountReportTab(container) {
    if (this.selectedReportAccountId) {
      await this.renderAccountDetailView(container, this.selectedReportAccountId);
    } else {
      await this.renderAccountSummaryView(container);
    }
  },

  async renderAccountSummaryView(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: var(--text-muted);">
        <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Calculating account-wise stock allocation...</div>
      </div>
    `;

    try {
      const [reportRes, activeAccounts] = await Promise.all([
        API.stock.getAccountReports(this.accountReportFilter).catch(() => ({ summary: {}, accounts: [] })),
        this.loadActiveAccounts(false)
      ]);

      const summary = reportRes.summary || {};
      const accounts = reportRes.accounts || [];
      const total = reportRes.total || 0;
      const page = reportRes.page || 1;
      const totalPages = reportRes.totalPages || 1;

      container.innerHTML = `
        <!-- KPI Summary Cards -->
        <div class="stock-summary-grid" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); margin-bottom: 20px;">
          <div class="stock-stat-card accent-blue">
            <div class="stock-stat-title">
              <span>Connected Accounts</span>
              <span>🏢</span>
            </div>
            <div class="stock-stat-val">${summary.totalAccounts || accounts.length}</div>
            <div class="stock-stat-sub">${summary.allocatedAccountsCount || 0} accounts with allocated stock</div>
          </div>

          <div class="stock-stat-card accent-indigo">
            <div class="stock-stat-title">
              <span>Total Stock Sent</span>
              <span>📤</span>
            </div>
            <div class="stock-stat-val" style="color: #2563eb;">${summary.totalStockSent || 0}</div>
            <div class="stock-stat-sub">Units dispatched across channels</div>
          </div>

          <div class="stock-stat-card accent-amber">
            <div class="stock-stat-title">
              <span>Total Stock Returned</span>
              <span>📥</span>
            </div>
            <div class="stock-stat-val" style="color: #d97706;">${summary.totalStockReturned || 0}</div>
            <div class="stock-stat-sub">Physical returned units received</div>
          </div>

          <div class="stock-stat-card accent-emerald">
            <div class="stock-stat-title">
              <span>Net Stock Allocated</span>
              <span>📦</span>
            </div>
            <div class="stock-stat-val" style="color: #059669;">${summary.netStockAllocated || 0}</div>
            <div class="stock-stat-sub">Sent − Physical Returns</div>
          </div>
        </div>

        <!-- Filter Controls Bar -->
        <div class="stock-action-bar" style="margin-bottom: 16px;">
          <div style="display: flex; gap: 10px; flex-wrap: wrap; flex: 1 1 500px;">
            <!-- Search -->
            <input type="text" class="form-control" id="accRepSearchInput" 
                   placeholder="Search account, product, SKU..." 
                   value="${escapeHtml(this.accountReportFilter.search)}" 
                   style="font-size: 13px; min-width: 200px; flex: 1;">

            <!-- Marketplace Filter -->
            <select class="form-control" id="accRepMarketplaceSelect" style="width: auto; font-size: 13px;">
              <option value="all" ${this.accountReportFilter.marketplace === 'all' ? 'selected' : ''}>All Marketplaces</option>
              <option value="amazon" ${this.accountReportFilter.marketplace === 'amazon' ? 'selected' : ''}>Amazon</option>
              <option value="flipkart" ${this.accountReportFilter.marketplace === 'flipkart' ? 'selected' : ''}>Flipkart</option>
              <option value="meesho" ${this.accountReportFilter.marketplace === 'meesho' ? 'selected' : ''}>Meesho</option>
            </select>

            <!-- Individual Account Filter -->
            <select class="form-control" id="accRepAccountSelect" style="width: auto; font-size: 13px; max-width: 220px;">
              <option value="all">All Accounts</option>
              ${activeAccounts.map(a => `
                <option value="${escapeHtml(a.id)}" ${this.accountReportFilter.accountId === a.id ? 'selected' : ''}>
                  ${this.formatMarketplace(a.marketplace)} – ${escapeHtml(a.accountName)}
                </option>
              `).join('')}
            </select>

            <!-- Date Range Filters -->
            <input type="date" class="form-control" id="accRepStartDate" 
                   value="${escapeHtml(this.accountReportFilter.startDate)}" 
                   title="Start Date" style="width: auto; font-size: 12.5px;">
            <input type="date" class="form-control" id="accRepEndDate" 
                   value="${escapeHtml(this.accountReportFilter.endDate)}" 
                   title="End Date" style="width: auto; font-size: 12.5px;">

            <!-- Sort By -->
            <select class="form-control" id="accRepSortSelect" style="width: auto; font-size: 13px;">
              <option value="netAllocated:desc" ${this.accountReportFilter.sortBy === 'netAllocated' && this.accountReportFilter.sortOrder === 'desc' ? 'selected' : ''}>Sort: Net Stock (High → Low)</option>
              <option value="netAllocated:asc" ${this.accountReportFilter.sortBy === 'netAllocated' && this.accountReportFilter.sortOrder === 'asc' ? 'selected' : ''}>Sort: Net Stock (Low → High)</option>
              <option value="totalSent:desc" ${this.accountReportFilter.sortBy === 'totalSent' && this.accountReportFilter.sortOrder === 'desc' ? 'selected' : ''}>Sort: Total Sent (High → Low)</option>
              <option value="totalReturned:desc" ${this.accountReportFilter.sortBy === 'totalReturned' && this.accountReportFilter.sortOrder === 'desc' ? 'selected' : ''}>Sort: Total Returned (High → Low)</option>
              <option value="accountName:asc" ${this.accountReportFilter.sortBy === 'accountName' && this.accountReportFilter.sortOrder === 'asc' ? 'selected' : ''}>Sort: Account Name (A → Z)</option>
            </select>
          </div>

          <!-- Export Buttons -->
          <div style="display: flex; gap: 8px;">
            <a href="${API.stock.getAccountReportExportUrl('xlsx', this.accountReportFilter)}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📥 Export Excel (.xlsx)
            </a>
            <a href="${API.stock.getAccountReportExportUrl('csv', this.accountReportFilter)}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📄 Export CSV
            </a>
          </div>
        </div>

        <!-- Account Summary Table -->
        <div class="data-table-container" style="margin-bottom: 0;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Marketplace</th>
                <th>Account Name</th>
                <th class="text-right">Total Stock Sent</th>
                <th class="text-right">Total Stock Returned</th>
                <th class="text-right">Net Stock Allocated</th>
                <th class="text-center">Products</th>
                <th>Last Stock Out Date</th>
                <th class="text-center">Action</th>
              </tr>
            </thead>
            <tbody>
              ${accounts.length === 0 ? `
                <tr>
                  <td colspan="8" style="text-align: center; padding: 40px; color: var(--text-dim);">
                    No accounts match the selected filter criteria.
                  </td>
                </tr>
              ` : accounts.map(a => {
        const badgeStyle = this.getMarketplaceBadgeStyle(a.marketplace);
        const lastDate = a.lastStockOutDate ? a.lastStockOutDate.replace('T', ' ').substring(0, 16) : '—';
        return `
                  <tr style="cursor: pointer;" class="acc-summary-row" data-account-id="${escapeHtml(a.id)}">
                    <td>
                      <span style="font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 4px; text-transform: uppercase; ${badgeStyle}">
                        ${escapeHtml(this.formatMarketplace(a.marketplace))}
                      </span>
                    </td>
                    <td>
                      <div style="font-weight: 700; color: #0f172a; font-size: 13.5px;">${escapeHtml(a.accountName)}</div>
                      <div style="font-size: 11px; color: #64748b;">ID: <code>${escapeHtml(a.id)}</code> ${a.sellerId ? `| Seller: ${escapeHtml(a.sellerId)}` : ''}</div>
                    </td>
                    <td class="text-right" style="font-weight: 700; color: #2563eb; font-size: 13px;">
                      ${a.totalSent} <span style="font-size: 11px; font-weight: 400; color: #64748b;">units</span>
                    </td>
                    <td class="text-right" style="font-weight: 600; color: #d97706; font-size: 13px;">
                      ${a.totalReturned} <span style="font-size: 11px; font-weight: 400; color: #64748b;">units</span>
                    </td>
                    <td class="text-right">
                      <span style="display: inline-block; padding: 3px 10px; border-radius: 12px; font-weight: 800; font-size: 13px; ${a.netAllocated > 0 ? 'background: #ecfdf5; color: #065f46; border: 1px solid #a7f3d0;' : 'background: #f1f5f9; color: #64748b;'}">
                        ${a.netAllocated} units
                      </span>
                    </td>
                    <td class="text-center">
                      <span style="display: inline-block; padding: 2px 8px; border-radius: 10px; background: #eff6ff; color: #1d4ed8; font-size: 11.5px; font-weight: 600;">
                        ${a.productCount} ${a.productCount === 1 ? 'product' : 'products'}
                      </span>
                    </td>
                    <td style="font-size: 12px; color: #64748b; white-space: nowrap;">
                      ${lastDate}
                    </td>
                    <td class="text-center" style="white-space: nowrap;">
                      <button type="button" class="btn-secondary btn-view-acc-report" data-account-id="${escapeHtml(a.id)}" style="font-size: 12px; padding: 5px 12px;">
                        📊 View Details →
                      </button>
                    </td>
                  </tr>
                `;
      }).join('')}
            </tbody>
          </table>
        </div>

        <!-- Pagination -->
        <div class="stock-pagination">
          <div>
            Showing <strong>${accounts.length > 0 ? (page - 1) * this.accountReportFilter.limit + 1 : 0}</strong>
            to <strong>${Math.min(page * this.accountReportFilter.limit, total)}</strong> of <strong>${total}</strong> accounts
          </div>

          <div class="stock-page-btns">
            <button class="btn-page" id="btnAccPagePrev" ${page <= 1 ? 'disabled' : ''}>← Previous</button>
            <span style="font-size: 12px; font-weight: 600; padding: 0 4px;">Page ${page} of ${totalPages}</span>
            <button class="btn-page" id="btnAccPageNext" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
          </div>
        </div>
      `;

      // Bind events for Account Summary View
      this.bindAccountSummaryEvents(container);
    } catch (err) {
      container.innerHTML = `
        <div class="upload-confirm-banner error">
          <div>
            <div style="font-weight: 700; font-size: 15px;">Failed to load Account-wise Stock Report</div>
            <div style="font-size: 13px; margin-top: 4px;">${escapeHtml(err.message)}</div>
          </div>
          <button class="btn-primary" onclick="window.StockView.renderAccountReportTab(document.getElementById('stockTabContent'))" style="margin-left: auto;">Retry</button>
        </div>
      `;
    }
  },

  bindAccountSummaryEvents(container) {
    const sInput = container.querySelector('#accRepSearchInput');
    if (sInput) {
      let t;
      sInput.oninput = () => {
        clearTimeout(t);
        t = setTimeout(() => {
          this.accountReportFilter.search = sInput.value;
          this.accountReportFilter.page = 1;
          this.renderAccountSummaryView(container);
        }, 300);
      };
    }

    const mktSelect = container.querySelector('#accRepMarketplaceSelect');
    if (mktSelect) {
      mktSelect.onchange = () => {
        this.accountReportFilter.marketplace = mktSelect.value;
        this.accountReportFilter.page = 1;
        this.renderAccountSummaryView(container);
      };
    }

    const accSelect = container.querySelector('#accRepAccountSelect');
    if (accSelect) {
      accSelect.onchange = () => {
        this.accountReportFilter.accountId = accSelect.value;
        this.accountReportFilter.page = 1;
        this.renderAccountSummaryView(container);
      };
    }

    const dStart = container.querySelector('#accRepStartDate');
    if (dStart) {
      dStart.onchange = () => {
        this.accountReportFilter.startDate = dStart.value;
        this.accountReportFilter.page = 1;
        this.renderAccountSummaryView(container);
      };
    }

    const dEnd = container.querySelector('#accRepEndDate');
    if (dEnd) {
      dEnd.onchange = () => {
        this.accountReportFilter.endDate = dEnd.value;
        this.accountReportFilter.page = 1;
        this.renderAccountSummaryView(container);
      };
    }

    const sortSelect = container.querySelector('#accRepSortSelect');
    if (sortSelect) {
      sortSelect.onchange = () => {
        const [field, order] = sortSelect.value.split(':');
        this.accountReportFilter.sortBy = field;
        this.accountReportFilter.sortOrder = order;
        this.renderAccountSummaryView(container);
      };
    }

    // Row clicks & View Details button clicks
    container.querySelectorAll('.acc-summary-row, .btn-view-acc-report').forEach(el => {
      el.onclick = (e) => {
        const accId = el.getAttribute('data-account-id');
        if (accId) {
          this.selectedReportAccountId = accId;
          this.renderAccountReportTab(container);
        }
      };
    });

    const prevBtn = container.querySelector('#btnAccPagePrev');
    if (prevBtn) {
      prevBtn.onclick = () => {
        if (this.accountReportFilter.page > 1) {
          this.accountReportFilter.page--;
          this.renderAccountSummaryView(container);
        }
      };
    }

    const nextBtn = container.querySelector('#btnAccPageNext');
    if (nextBtn) {
      nextBtn.onclick = () => {
        this.accountReportFilter.page++;
        this.renderAccountSummaryView(container);
      };
    }
  },

  async renderAccountDetailView(container, accountId) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: var(--text-muted);">
        <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Loading account stock breakdown...</div>
      </div>
    `;

    try {
      const res = await API.stock.getAccountReportDetails(accountId, {
        productSearch: this.accountReportFilter.productSearch || '',
        startDate: this.accountReportFilter.startDate || '',
        endDate: this.accountReportFilter.endDate || ''
      });

      const acc = res.account || {};
      const products = res.products || [];
      const badgeStyle = this.getMarketplaceBadgeStyle(acc.marketplace);

      container.innerHTML = `
        <!-- Breadcrumb / Header Bar -->
        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 20px; flex-wrap: wrap; gap: 12px;">
          <div style="display: flex; align-items: center; gap: 12px;">
            <button type="button" class="btn-secondary" id="btnBackToAccountsSummary" style="font-size: 12.5px; padding: 7px 12px; display: inline-flex; align-items: center; gap: 6px;">
              <span>←</span>
              <span>Back to All Accounts Summary</span>
            </button>
            <div>
              <div style="display: flex; align-items: center; gap: 8px;">
                <span style="font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 4px; text-transform: uppercase; ${badgeStyle}">
                  ${escapeHtml(this.formatMarketplace(acc.marketplace))}
                </span>
                <h2 style="font-size: 18px; font-weight: 800; color: #0f172a; margin: 0;">${escapeHtml(acc.accountName)}</h2>
              </div>
              <div style="font-size: 12px; color: #64748b; margin-top: 2px;">
                Account ID: <code>${escapeHtml(acc.id)}</code> ${acc.sellerId ? `| Seller ID: <code>${escapeHtml(acc.sellerId)}</code>` : ''}
              </div>
            </div>
          </div>

          <div style="display: flex; gap: 8px;">
            <a href="${API.stock.getAccountReportExportUrl('xlsx', { ...this.accountReportFilter, accountId })}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📥 Export Account Report (.xlsx)
            </a>
          </div>
        </div>

        <!-- 4 Stat Cards for this Account -->
        <div class="stock-summary-grid" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; margin-bottom: 20px;">
          <div class="stock-stat-card accent-blue">
            <div class="stock-stat-title"><span>Total Dispatched</span><span>📤</span></div>
            <div class="stock-stat-val" style="color: #2563eb;">${acc.totalSent || 0}</div>
            <div class="stock-stat-sub">Stock sent to this account</div>
          </div>
          <div class="stock-stat-card accent-amber">
            <div class="stock-stat-title"><span>Total Returned</span><span>📥</span></div>
            <div class="stock-stat-val" style="color: #d97706;">${acc.totalReturned || 0}</div>
            <div class="stock-stat-sub">Confirmed physical returns</div>
          </div>
          <div class="stock-stat-card accent-emerald">
            <div class="stock-stat-title"><span>Net Stock Allocated</span><span>📦</span></div>
            <div class="stock-stat-val" style="color: #059669;">${acc.netAllocated || 0}</div>
            <div class="stock-stat-sub">Held in marketplace inventory</div>
          </div>
          <div class="stock-stat-card accent-purple">
            <div class="stock-stat-title"><span>Allocated SKUs</span><span>🏷️</span></div>
            <div class="stock-stat-val">${acc.productCount || products.length}</div>
            <div class="stock-stat-sub">Products with allocation history</div>
          </div>
        </div>

        <!-- Product Filter & Search Input -->
        <div class="stock-action-bar" style="margin-bottom: 16px;">
          <input type="text" class="form-control" id="accDetailProdSearchInput" 
                 placeholder="Search product name, SKU, ASIN in this account..." 
                 value="${escapeHtml(this.accountReportFilter.productSearch || '')}" 
                 style="font-size: 13px; max-width: 400px; flex: 1;">
        </div>

        <!-- Products Table -->
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Product Name</th>
                <th>SKU</th>
                <th>ASIN</th>
                <th class="text-right">Qty Sent</th>
                <th class="text-right">Qty Returned</th>
                <th class="text-right">Net Allocated</th>
                <th>Last Stock Out</th>
                <th>Reference</th>
                <th>Notes</th>
                <th class="text-center">Movements</th>
              </tr>
            </thead>
            <tbody>
              ${products.length === 0 ? `
                <tr>
                  <td colspan="10" style="text-align: center; padding: 40px; color: var(--text-dim);">
                    No products have been allocated or returned for this account yet.
                  </td>
                </tr>
              ` : products.map(p => {
        const lastDate = p.lastStockOutDate ? p.lastStockOutDate.replace('T', ' ').substring(0, 16) : '—';
        return `
                  <tr>
                    <td>
                      <div style="font-weight: 700; color: #0f172a; font-size: 13px;">${escapeHtml(p.productName)}</div>
                    </td>
                    <td><code>${escapeHtml(p.sku)}</code></td>
                    <td><code style="color: #64748b;">${escapeHtml(p.asin || '—')}</code></td>
                    <td class="text-right" style="font-weight: 700; color: #2563eb;">${p.totalSent}</td>
                    <td class="text-right" style="font-weight: 600; color: #d97706;">${p.totalReturned}</td>
                    <td class="text-right">
                      <span style="display: inline-block; padding: 2px 8px; border-radius: 10px; font-weight: 700; font-size: 12.5px; ${p.netAllocated > 0 ? 'background: #ecfdf5; color: #065f46;' : 'background: #f1f5f9; color: #64748b;'}">
                        ${p.netAllocated}
                      </span>
                    </td>
                    <td style="font-size: 12px; color: #64748b; white-space: nowrap;">${lastDate}</td>
                    <td style="font-size: 12px;"><code>${escapeHtml(p.lastReference || '—')}</code></td>
                    <td style="font-size: 11.5px; max-width: 180px; text-overflow: ellipsis; overflow: hidden; white-space: nowrap; color: #64748b;">
                      ${escapeHtml(p.lastNotes || '—')}
                    </td>
                    <td class="text-center" style="white-space: nowrap;">
                      <button type="button" class="btn-period btn-view-prod-movs" data-sku="${escapeHtml(p.sku)}" style="font-size: 11.5px; padding: 4px 10px;">
                        📜 Movements (${p.movements.length})
                      </button>
                    </td>
                  </tr>
                `;
      }).join('')}
            </tbody>
          </table>
        </div>
      `;

      // Bind events for Account Details View
      const btnBack = container.querySelector('#btnBackToAccountsSummary');
      if (btnBack) {
        btnBack.onclick = () => {
          this.selectedReportAccountId = null;
          this.accountReportFilter.productSearch = '';
          this.renderAccountReportTab(container);
        };
      }

      const prodSearch = container.querySelector('#accDetailProdSearchInput');
      if (prodSearch) {
        let t;
        prodSearch.oninput = () => {
          clearTimeout(t);
          t = setTimeout(() => {
            this.accountReportFilter.productSearch = prodSearch.value;
            this.renderAccountDetailView(container, accountId);
          }, 300);
        };
      }

      container.querySelectorAll('.btn-view-prod-movs').forEach(btn => {
        btn.onclick = () => {
          const sku = btn.getAttribute('data-sku');
          const targetProd = products.find(p => p.sku === sku);
          if (targetProd) {
            this.showAccountProductMovementsModal(acc, targetProd);
          }
        };
      });
    } catch (err) {
      container.innerHTML = `
        <div class="upload-confirm-banner error">
          <div>
            <div style="font-weight: 700; font-size: 15px;">Failed to load account details</div>
            <div style="font-size: 13px; margin-top: 4px;">${escapeHtml(err.message)}</div>
          </div>
          <button class="btn-primary" onclick="window.StockView.renderAccountDetailView(document.getElementById('stockTabContent'), '${escapeHtml(accountId)}')" style="margin-left: auto;">Retry</button>
        </div>
      `;
    }
  },

  showAccountProductMovementsModal(account, product) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) return;

    const movements = product.movements || [];
    const badgeStyle = this.getMarketplaceBadgeStyle(account.marketplace);

    card.innerHTML = `
      <div class="modal-header">
        <div>
          <div style="display: flex; align-items: center; gap: 8px;">
            <span style="font-size: 10px; font-weight: 700; padding: 2px 6px; border-radius: 4px; text-transform: uppercase; ${badgeStyle}">
              ${escapeHtml(this.formatMarketplace(account.marketplace))}
            </span>
            <div class="modal-title" style="font-size: 16px;">📜 Movement History: ${escapeHtml(product.productName)}</div>
          </div>
          <div style="font-size: 12px; color: #64748b; margin-top: 2px;">
            Account: <strong>${escapeHtml(account.accountName)}</strong> | SKU: <code>${escapeHtml(product.sku)}</code> ${product.asin ? `| ASIN: <code>${escapeHtml(product.asin)}</code>` : ''}
          </div>
        </div>
        <button class="btn-close-modal" id="btnCloseAccMovModal">✕</button>
      </div>

      <div class="modal-body" style="max-height: 80vh; overflow-y: auto;">
        <!-- 3 Mini Summary Pills -->
        <div style="display: flex; gap: 10px; margin-bottom: 16px; background: #f8fafc; padding: 12px; border-radius: 8px; border: 1px solid #e2e8f0;">
          <div style="flex: 1; text-align: center;">
            <div style="font-size: 11px; color: #64748b; font-weight: 600;">Total Sent</div>
            <div style="font-size: 18px; font-weight: 800; color: #2563eb;">${product.totalSent}</div>
          </div>
          <div style="flex: 1; text-align: center;">
            <div style="font-size: 11px; color: #64748b; font-weight: 600;">Total Returned</div>
            <div style="font-size: 18px; font-weight: 800; color: #d97706;">${product.totalReturned}</div>
          </div>
          <div style="flex: 1; text-align: center;">
            <div style="font-size: 11px; color: #065f46; font-weight: 600;">Net Allocated</div>
            <div style="font-size: 18px; font-weight: 800; color: #059669;">${product.netAllocated}</div>
          </div>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Date & Time</th>
                <th>Type</th>
                <th class="text-right">Qty In</th>
                <th class="text-right">Qty Out</th>
                <th class="text-right">Prev → New</th>
                <th>Reference ID</th>
                <th>Reason / Audit Notes</th>
              </tr>
            </thead>
            <tbody>
              ${movements.length === 0 ? `
                <tr><td colspan="7" style="text-align: center; color: var(--text-dim); padding: 30px;">No movements logged for this product.</td></tr>
              ` : movements.map(m => {
      const dateStr = (m.createdAt || '').replace('T', ' ').substring(0, 19);
      const pillClass = (m.type || '').toLowerCase();
      return `
                  <tr>
                    <td style="font-size: 11.5px; color: #64748b; white-space: nowrap;">${dateStr}</td>
                    <td><span class="movement-pill ${pillClass}">${escapeHtml(m.type)}</span></td>
                    <td class="text-right" style="color: #059669; font-weight: ${m.quantityIn > 0 ? '700' : '400'};">
                      ${m.quantityIn > 0 ? `+${m.quantityIn}` : '—'}
                    </td>
                    <td class="text-right" style="color: #2563eb; font-weight: ${m.quantityOut > 0 ? '700' : '400'};">
                      ${m.quantityOut > 0 ? `-${m.quantityOut}` : '—'}
                    </td>
                    <td class="text-right" style="font-size: 12px; white-space: nowrap;">
                      <span style="color: #64748b;">${m.previousStock}</span> → <strong>${m.newStock}</strong>
                    </td>
                    <td><code>${escapeHtml(m.referenceId || '—')}</code></td>
                    <td style="font-size: 12px; max-width: 220px;">
                      <div style="font-weight: 600; color: #0f172a;">${escapeHtml(m.reason || '—')}</div>
                      ${m.notes ? `<div style="font-size: 11px; color: #64748b;">${escapeHtml(m.notes)}</div>` : ''}
                    </td>
                  </tr>
                `;
    }).join('')}
            </tbody>
          </table>
        </div>
      </div>
    `;

    modal.classList.add('active');
    card.querySelector('#btnCloseAccMovModal').onclick = () => modal.classList.remove('active');
  },

  // =========================================================================
  // 5. Low Stock Alerts Tab
  // =========================================================================
  async renderLowStockTab(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #64748b;">
        <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Auditing low stock thresholds...</div>
      </div>
    `;

    try {
      const res = await API.stock.getLowStock(this.alertsFilter);
      const { alerts = [], summary = {} } = res;
      const fInr = (v) => API.formatInr(v);

      container.innerHTML = `
        <!-- Alert Summary Header Cards -->
        <div class="stock-summary-grid" style="grid-template-columns: repeat(auto-fit, minmax(220px, 1fr));">
          <div class="stock-stat-card accent-amber">
            <div class="stock-stat-title">
              <span>Total Reorder Alerts</span>
              <span>⚠️</span>
            </div>
            <div class="stock-stat-val" style="color: #d97706;">${summary.totalAlerts || 0}</div>
            <div class="stock-stat-sub">Products requiring restock attention</div>
          </div>

          <div class="stock-stat-card accent-red">
            <div class="stock-stat-title">
              <span>Out of Stock</span>
              <span>🚫</span>
            </div>
            <div class="stock-stat-val" style="color: #dc2626;">${summary.outOfStockCount || 0}</div>
            <div class="stock-stat-sub">Zero available inventory</div>
          </div>

          <div class="stock-stat-card accent-amber">
            <div class="stock-stat-title">
              <span>Low Stock Warning</span>
              <span>📉</span>
            </div>
            <div class="stock-stat-val" style="color: #f59e0b;">${summary.lowStockCount || 0}</div>
            <div class="stock-stat-sub">Below minimum safe threshold</div>
          </div>

          <div class="stock-stat-card accent-indigo">
            <div class="stock-stat-title">
              <span>Estimated Reorder Value</span>
              <span>₹</span>
            </div>
            <div class="stock-stat-val" style="font-size: 20px;">${fInr(summary.totalReorderInvestment || 0)}</div>
            <div class="stock-stat-sub">Capital to restock 2x minimum level</div>
          </div>
        </div>

        <!-- Filter Pill Capsules and Search -->
        <div class="stock-action-bar">
          <div class="stock-filter-capsules">
            <button class="stock-filter-pill ${this.alertsFilter.status === 'all' ? 'active' : ''}" data-alert-status="all">
              All Alerts (${summary.totalAlerts || 0})
            </button>
            <button class="stock-filter-pill ${this.alertsFilter.status === 'out_of_stock' ? 'active' : ''}" data-alert-status="out_of_stock">
              Out of Stock (${summary.outOfStockCount || 0})
            </button>
            <button class="stock-filter-pill ${this.alertsFilter.status === 'low_stock' ? 'active' : ''}" data-alert-status="low_stock">
              Low Stock (${summary.lowStockCount || 0})
            </button>
          </div>

          <div style="min-width: 240px;">
            <input type="text" class="form-control" id="alertSearchInput" placeholder="Filter alerts by SKU or Name..." value="${escapeHtml(this.alertsFilter.search)}" style="font-size: 13px;">
          </div>
        </div>

        <!-- Alerts Table -->
        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Product</th>
                <th>SKU</th>
                <th>Condition</th>
                <th class="text-right">Available</th>
                <th class="text-right">Minimum Level</th>
                <th class="text-right">Shortfall</th>
                <th class="text-right">Suggested Reorder</th>
                <th class="text-right">Unit Cost</th>
                <th class="text-right">Estimated Investment</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${alerts.length === 0 ? `
                <tr>
                  <td colspan="10" style="text-align: center; padding: 40px; color: #059669; font-weight: 600;">
                    🎉 No products have breached minimum stock levels. All inventory is healthy.
                  </td>
                </tr>
              ` : alerts.map(a => `
                <tr>
                  <td>
                    <div style="font-weight: 600; color: #0f172a;">${escapeHtml(a.name)}</div>
                    <div style="font-size: 11px; color: #64748b;">${escapeHtml(a.category || 'General')}</div>
                  </td>
                  <td><code>${escapeHtml(a.sku)}</code></td>
                  <td>
                    <span class="stock-badge ${a.alertType}">
                      ${a.alertType === 'out_of_stock' ? '🚫 Out of Stock' : '⚠️ Low Stock'}
                    </span>
                  </td>
                  <td class="text-right">
                    <strong style="color: ${a.availableStock <= 0 ? '#dc2626' : '#d97706'};">
                      ${a.availableStock}
                    </strong>
                  </td>
                  <td class="text-right">${a.minStockLevel}</td>
                  <td class="text-right" style="color: #dc2626; font-weight: 600;">-${a.shortfall}</td>
                  <td class="text-right" style="font-weight: 700; color: #2563eb;">+${a.suggestedReorder} units</td>
                  <td class="text-right">${fInr(a.costPerUnit)}</td>
                  <td class="text-right" style="font-weight: 700;">${fInr(a.estimatedCost)}</td>
                  <td>
                    <button class="btn-primary" onclick="window.StockView.openQuickStockIn('${escapeHtml(a.sku)}', ${a.suggestedReorder})" style="font-size: 11px; padding: 5px 12px; white-space: nowrap;">
                      📥 Restock Now
                    </button>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;

      // Filter events
      container.querySelectorAll('.stock-filter-pill').forEach(btn => {
        btn.onclick = () => {
          this.alertsFilter.status = btn.getAttribute('data-alert-status');
          this.renderLowStockTab(container);
        };
      });

      const searchEl = container.querySelector('#alertSearchInput');
      if (searchEl) {
        let t;
        searchEl.oninput = () => {
          clearTimeout(t);
          t = setTimeout(() => {
            this.alertsFilter.search = searchEl.value;
            this.renderLowStockTab(container);
          }, 300);
        };
      }
    } catch (err) {
      container.innerHTML = `<div class="upload-confirm-banner error">${escapeHtml(err.message)}</div>`;
    }
  },

  // =========================================================================
  // 5. Movement History Ledger Tab
  // =========================================================================
  async renderMovementsTab(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #64748b;">
        <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Loading stock movement ledger...</div>
      </div>
    `;

    try {
      const res = await API.stock.getMovements(this.movementsFilter);
      const { movements = [], total = 0, page = 1, totalPages = 1 } = res;
      const fInr = (v) => API.formatInr(v);

      container.innerHTML = `
        <!-- Filter Controls Bar -->
        <div class="stock-action-bar">
          <div style="display: flex; gap: 10px; flex-wrap: wrap; flex: 1 1 500px;">
            <input type="text" class="form-control" id="movSearchInput" placeholder="Search SKU, reference, reason..." value="${escapeHtml(this.movementsFilter.search)}" style="font-size: 13px; min-width: 220px; flex: 1;">

            <select class="form-control" id="movTypeSelect" style="width: auto; font-size: 13px;">
              <option value="all">All Movement Types</option>
              <option value="STOCK_IN" ${this.movementsFilter.type === 'STOCK_IN' ? 'selected' : ''}>Stock In (Manual)</option>
              <option value="STOCK_OUT" ${this.movementsFilter.type === 'STOCK_OUT' ? 'selected' : ''}>Stock Out (Manual)</option>
              <option value="AMAZON_ORDER" ${this.movementsFilter.type === 'AMAZON_ORDER' ? 'selected' : ''}>Amazon Order Deductions</option>
              <option value="CANCEL_RESTORE" ${this.movementsFilter.type === 'CANCEL_RESTORE' ? 'selected' : ''}>Cancelled Order Restores</option>
              <option value="RETURN_RESTOCK" ${this.movementsFilter.type === 'RETURN_RESTOCK' ? 'selected' : ''}>Amazon Return Restocked</option>
              <option value="RETURN_DAMAGED" ${this.movementsFilter.type === 'RETURN_DAMAGED' ? 'selected' : ''}>Amazon Return Damaged</option>
              <option value="DAMAGED" ${this.movementsFilter.type === 'DAMAGED' ? 'selected' : ''}>Warehouse Damage</option>
              <option value="MANUAL_ADJUSTMENT" ${this.movementsFilter.type === 'MANUAL_ADJUSTMENT' ? 'selected' : ''}>Manual Adjustment</option>
            </select>

            <select class="form-control" id="movSourceSelect" style="width: auto; font-size: 13px;">
              <option value="all">All Sources</option>
              <option value="manual" ${this.movementsFilter.source === 'manual' ? 'selected' : ''}>Manual Action</option>
              <option value="Amazon Order" ${this.movementsFilter.source === 'Amazon Order' ? 'selected' : ''}>Amazon Orders</option>
              <option value="Amazon Return" ${this.movementsFilter.source === 'Amazon Return' ? 'selected' : ''}>Amazon Returns</option>
            </select>
          </div>

          <div style="display: flex; gap: 8px;">
            <a href="${API.stock.getExportUrl('movements', 'xlsx')}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📥 Export Ledger (.xlsx)
            </a>
            <a href="${API.stock.getExportUrl('movements', 'csv')}" class="btn-secondary" style="font-size: 12.5px; padding: 7px 12px; text-decoration: none;" download>
              📄 Export CSV
            </a>
          </div>
        </div>

        <!-- Ledger Table -->
        <div class="data-table-container" style="margin-bottom: 0;">
          <table class="data-table">
            <thead>
              <tr>
                <th>Date & Time</th>
                <th>Product & SKU</th>
                <th>Type</th>
                <th class="text-right">Qty In</th>
                <th class="text-right">Qty Out</th>
                <th class="text-right">Prev → New</th>
                <th>Source</th>
                <th>Send To / Account</th>
                <th>Reference ID</th>
                <th>Reason / Audit Notes</th>
              </tr>
            </thead>
            <tbody>
              ${movements.length === 0 ? `
                <tr>
                  <td colspan="10" style="text-align: center; padding: 40px; color: var(--text-dim);">
                    No stock movements matched the selected filter criteria.
                  </td>
                </tr>
              ` : movements.map(m => {
        const dateStr = (m.createdAt || '').replace('T', ' ').substring(0, 19);
        const pillClass = (m.type || '').toLowerCase();
        return `
                  <tr>
                    <td style="font-size: 11.5px; color: #64748b; white-space: nowrap;">${dateStr}</td>
                    <td>
                      <div style="font-weight: 600; color: #0f172a;">${escapeHtml(m.productName || m.sku)}</div>
                      <div style="font-size: 11px; color: #64748b;"><code>${escapeHtml(m.sku)}</code></div>
                    </td>
                    <td>
                      <span class="movement-pill ${pillClass}">
                        ${escapeHtml(m.type)}
                      </span>
                    </td>
                    <td class="text-right" style="color: #059669; font-weight: ${m.quantityIn > 0 ? '700' : '400'};">
                      ${m.quantityIn > 0 ? `+${m.quantityIn}` : '—'}
                    </td>
                    <td class="text-right" style="color: #2563eb; font-weight: ${m.quantityOut > 0 ? '700' : '400'};">
                      ${m.quantityOut > 0 ? `-${m.quantityOut}` : '—'}
                    </td>
                    <td class="text-right" style="white-space: nowrap; font-size: 12px;">
                      <span style="color: #64748b;">${m.previousStock}</span> → <strong>${m.newStock}</strong>
                    </td>
                    <td><span style="font-size: 11.5px; font-weight: 500;">${escapeHtml(m.source || 'manual')}</span></td>
                    <td>
                      ${(m.targetAccountName || m.targetAccountId) ? `
                        <span style="display: inline-flex; align-items: center; gap: 4px; font-size: 11.5px; font-weight: 600; background: #eff6ff; color: #1e40af; border: 1px solid #bfdbfe; padding: 2px 7px; border-radius: 4px; white-space: nowrap;">
                          <span>🏷️</span>
                          <span>${m.targetMarketplace ? escapeHtml(this.formatMarketplace(m.targetMarketplace)) + ' – ' : ''}${escapeHtml(m.targetAccountName || m.targetAccountId)}</span>
                        </span>
                      ` : `
                        <span style="color: #94a3b8; font-size: 12px;">—</span>
                      `}
                    </td>
                    <td><code>${escapeHtml(m.referenceId || '—')}</code></td>
                    <td style="max-width: 260px;">
                      <div style="font-size: 12px; font-weight: 500; color: #0f172a;">${escapeHtml(m.reason || '—')}</div>
                      ${m.notes ? `<div style="font-size: 11px; color: #64748b; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${escapeHtml(m.notes)}</div>` : ''}
                    </td>
                  </tr>
                `;
      }).join('')}
            </tbody>
          </table>
        </div>

        <!-- Pagination Controls -->
        <div class="stock-pagination">
          <div>
            Showing <strong>${movements.length > 0 ? (page - 1) * this.movementsFilter.limit + 1 : 0}</strong>
            to <strong>${Math.min(page * this.movementsFilter.limit, total)}</strong> of <strong>${total}</strong> transactions
          </div>

          <div class="stock-page-btns">
            <button class="btn-page" id="btnMovPagePrev" ${page <= 1 ? 'disabled' : ''}>← Previous</button>
            <span style="font-size: 12px; font-weight: 600; padding: 0 4px;">Page ${page} of ${totalPages}</span>
            <button class="btn-page" id="btnMovPageNext" ${page >= totalPages ? 'disabled' : ''}>Next →</button>
          </div>
        </div>
      `;

      // Event bindings
      const sInput = container.querySelector('#movSearchInput');
      if (sInput) {
        let t;
        sInput.oninput = () => {
          clearTimeout(t);
          t = setTimeout(() => {
            this.movementsFilter.search = sInput.value;
            this.movementsFilter.page = 1;
            this.renderMovementsTab(container);
          }, 300);
        };
      }

      const tSelect = container.querySelector('#movTypeSelect');
      if (tSelect) {
        tSelect.onchange = () => {
          this.movementsFilter.type = tSelect.value;
          this.movementsFilter.page = 1;
          this.renderMovementsTab(container);
        };
      }

      const srcSelect = container.querySelector('#movSourceSelect');
      if (srcSelect) {
        srcSelect.onchange = () => {
          this.movementsFilter.source = srcSelect.value;
          this.movementsFilter.page = 1;
          this.renderMovementsTab(container);
        };
      }

      const pPrev = container.querySelector('#btnMovPagePrev');
      const pNext = container.querySelector('#btnMovPageNext');
      if (pPrev) {
        pPrev.onclick = () => {
          if (this.movementsFilter.page > 1) {
            this.movementsFilter.page--;
            this.renderMovementsTab(container);
          }
        };
      }
      if (pNext) {
        pNext.onclick = () => {
          this.movementsFilter.page++;
          this.renderMovementsTab(container);
        };
      }
    } catch (err) {
      container.innerHTML = `<div class="upload-confirm-banner error">${escapeHtml(err.message)}</div>`;
    }
  },

  // =========================================================================
  // 6. Exceptions Tab (Unmatched Order SKUs & Unclear Return Dispositions)
  // =========================================================================
  async renderExceptionsTab(container) {
    container.innerHTML = `
      <div style="text-align: center; padding: 40px; color: #64748b;">
        <div style="font-size: 28px; animation: spin 1s infinite linear; margin-bottom: 8px;">🔄</div>
        <div>Loading stock reconciliation exceptions...</div>
      </div>
    `;

    try {
      const res = await API.stock.getExceptions({ status: 'pending' });
      const exceptions = res.exceptions || [];

      container.innerHTML = `
        <div class="filter-card" style="padding: 24px; margin-bottom: 20px;">
          <div style="display: flex; justify-content: space-between; align-items: center;">
            <div>
              <h3 style="font-size: 16px; font-weight: 700; color: #0f172a; margin-bottom: 4px;">⚠️ Unmatched Order Items & Return Exceptions</h3>
              <p style="font-size: 13px; color: #64748b; margin: 0;">
                When an imported Amazon Order or Customer Return has an unknown SKU or unclear return disposition, it is safely isolated here. Stock for other products is never modified silently.
              </p>
            </div>
            <span class="stock-badge ${exceptions.length > 0 ? 'low_stock' : 'in_stock'}" style="font-size: 12.5px; padding: 6px 12px;">
              ${exceptions.length} Pending Exception${exceptions.length === 1 ? '' : 's'}
            </span>
          </div>
        </div>

        <div class="data-table-container">
          <table class="data-table">
            <thead>
              <tr>
                <th>Source</th>
                <th>Reference ID</th>
                <th>Raw SKU</th>
                <th>ASIN</th>
                <th>Item / Title</th>
                <th class="text-right">Qty</th>
                <th>Reason</th>
                <th>Disposition</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>
              ${exceptions.length === 0 ? `
                <tr>
                  <td colspan="9" style="text-align: center; padding: 40px; color: #059669; font-weight: 600;">
                    🎉 All imported order SKUs and returns have been mapped successfully. Zero pending exceptions!
                  </td>
                </tr>
              ` : exceptions.map(e => `
                <tr>
                  <td>
                    <span class="movement-pill ${e.source === 'amazon_order' ? 'amazon_order' : 'return_restock'}">
                      ${e.source === 'amazon_order' ? 'Amazon Order' : 'Amazon Return'}
                    </span>
                  </td>
                  <td><code>${escapeHtml(e.referenceId)}</code></td>
                  <td><strong style="color: #dc2626;">${escapeHtml(e.rawSku)}</strong></td>
                  <td>${e.rawAsin ? `<code>${escapeHtml(e.rawAsin)}</code>` : '—'}</td>
                  <td style="max-width: 200px; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">
                    ${escapeHtml(e.rawTitle || '—')}
                  </td>
                  <td class="text-right" style="font-weight: 700;">${e.quantity}</td>
                  <td><span class="stock-badge low_stock">${escapeHtml(e.reason)}</span></td>
                  <td>${e.disposition ? `<code>${escapeHtml(e.disposition)}</code>` : '—'}</td>
                  <td>
                    <div style="display: flex; gap: 6px;">
                      <button class="btn-primary" onclick="window.StockView.openResolveExceptionModal('${e.id}')" style="font-size: 11px; padding: 5px 10px;">
                        Resolve & Map →
                      </button>
                      <button class="btn-secondary" onclick="window.StockView.ignoreException('${e.id}')" style="font-size: 11px; padding: 5px 8px;">
                        Dismiss
                      </button>
                    </div>
                  </td>
                </tr>
              `).join('')}
            </tbody>
          </table>
        </div>
      `;
    } catch (err) {
      container.innerHTML = `<div class="upload-confirm-banner error">${escapeHtml(err.message)}</div>`;
    }
  },

  async ignoreException(id) {
    if (!confirm('Are you sure you want to dismiss this exception without updating stock?')) return;
    try {
      await API.stock.resolveException(id, { action: 'ignore' });
      API.toast('Exception dismissed.', 'info');
      await this.render(document.getElementById('viewContainer'));
    } catch (err) {
      API.toast(err.message, 'error');
    }
  },

  // =========================================================================
  // Interactive Modals
  // =========================================================================
  openAddProductModal() {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) return;

    card.innerHTML = `
      <div class="modal-header">
        <div class="modal-title">➕ Add New Product to Stock Master</div>
        <button class="btn-close-modal" id="btnCloseAddProdModal">✕</button>
      </div>

      <div class="modal-body">
        <form id="formAddProduct" onsubmit="return false;">
          <div class="form-group" style="margin-bottom: 14px;">
            <label class="form-label">Product Name *</label>
            <input type="text" class="form-control" id="addProdName" placeholder="e.g. Premium Noise Cancelling Headphones" required>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
            <div class="form-group">
              <label class="form-label">SKU (Primary Key) *</label>
              <input type="text" class="form-control" id="addProdSku" placeholder="e.g. SKU-HEADSET-PRO" required style="font-family: monospace; text-transform: uppercase;">
            </div>
            <div class="form-group">
              <label class="form-label">ASIN (Amazon Identifier)</label>
              <input type="text" class="form-control" id="addProdAsin" placeholder="e.g. B09XYZ7890" style="font-family: monospace; text-transform: uppercase;">
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
            <div class="form-group">
              <label class="form-label">Category</label>
              <input type="text" class="form-control" id="addProdCategory" placeholder="e.g. Audio / Accessories" value="Electronics">
            </div>
            <div class="form-group">
              <label class="form-label">Minimum Stock Alert Level</label>
              <input type="number" min="0" class="form-control" id="addProdMinLevel" placeholder="10" value="15">
            </div>
          </div>

          <div style="display: grid; grid-template-columns: 1fr 1fr 1fr; gap: 12px; margin-bottom: 16px;">
            <div class="form-group">
              <label class="form-label">Initial Opening Stock</label>
              <input type="number" min="0" class="form-control" id="addProdOpening" placeholder="0" value="0">
            </div>
            <div class="form-group">
              <label class="form-label">Unit Cost (₹) *</label>
              <input type="number" min="0" step="0.01" class="form-control" id="addProdCost" placeholder="0.00" required>
            </div>
            <div class="form-group">
              <label class="form-label">Packaging Cost (₹)</label>
              <input type="number" min="0" step="0.01" class="form-control" id="addProdPackaging" placeholder="0.00" value="0.00">
            </div>
          </div>

          <div style="display: flex; gap: 10px; margin-top: 20px;">
            <button type="button" class="btn-secondary" id="btnCancelAddProd" style="flex: 1; justify-content: center;">Cancel</button>
            <button type="submit" class="btn-primary" id="btnSubmitAddProd" style="flex: 2; justify-content: center; font-weight: 600;">Save Product to Master</button>
          </div>
        </form>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => modal.classList.remove('active');
    card.querySelector('#btnCloseAddProdModal').onclick = closeModal;
    card.querySelector('#btnCancelAddProd').onclick = closeModal;

    card.querySelector('#formAddProduct').onsubmit = async () => {
      const btn = card.querySelector('#btnSubmitAddProd');
      const name = card.querySelector('#addProdName').value;
      const sku = card.querySelector('#addProdSku').value;
      const asin = card.querySelector('#addProdAsin').value;
      const category = card.querySelector('#addProdCategory').value;
      const minStockLevel = card.querySelector('#addProdMinLevel').value;
      const openingStock = card.querySelector('#addProdOpening').value;
      const costPerUnit = card.querySelector('#addProdCost').value;
      const packagingCost = card.querySelector('#addProdPackaging').value;

      btn.disabled = true;
      btn.textContent = 'Saving...';

      try {
        await API.stock.createProduct({
          name,
          sku,
          asin,
          category,
          minStockLevel,
          openingStock,
          costPerUnit,
          packagingCost
        });
        API.toast(`Product '${sku}' registered successfully!`, 'success');
        closeModal();
        await this.render(document.getElementById('viewContainer'));
      } catch (err) {
        API.toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Save Product to Master';
      }
    };
  },

  async openEditProductModal(id) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) return;

    card.innerHTML = `<div style="padding: 40px; text-align: center;">Loading product details...</div>`;
    modal.classList.add('active');

    try {
      const res = await API.stock.getProduct(id);
      const p = res.product;

      card.innerHTML = `
        <div class="modal-header">
          <div class="modal-title">✏️ Edit Product: ${escapeHtml(p.name)}</div>
          <button class="btn-close-modal" id="btnCloseEditProdModal">✕</button>
        </div>

        <div class="modal-body">
          <form id="formEditProduct" onsubmit="return false;">
            <div class="form-group" style="margin-bottom: 14px;">
              <label class="form-label">Product Name *</label>
              <input type="text" class="form-control" id="editProdName" value="${escapeHtml(p.name)}" required>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
              <div class="form-group">
                <label class="form-label">SKU (Locked)</label>
                <input type="text" class="form-control" value="${escapeHtml(p.sku)}" readonly style="background: #f1f5f9; font-family: monospace;">
              </div>
              <div class="form-group">
                <label class="form-label">ASIN</label>
                <input type="text" class="form-control" id="editProdAsin" value="${escapeHtml(p.asin || '')}" style="font-family: monospace; text-transform: uppercase;">
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 14px;">
              <div class="form-group">
                <label class="form-label">Category</label>
                <input type="text" class="form-control" id="editProdCategory" value="${escapeHtml(p.category || 'General')}">
              </div>
              <div class="form-group">
                <label class="form-label">Minimum Stock Alert Level</label>
                <input type="number" min="0" class="form-control" id="editProdMinLevel" value="${p.minStockLevel}">
              </div>
            </div>

            <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-bottom: 18px;">
              <div class="form-group">
                <label class="form-label">Unit Cost (₹)</label>
                <input type="number" min="0" step="0.01" class="form-control" id="editProdCost" value="${p.costPerUnit}">
              </div>
              <div class="form-group">
                <label class="form-label">Packaging Cost (₹)</label>
                <input type="number" min="0" step="0.01" class="form-control" id="editProdPackaging" value="${p.packagingCost || 0}">
              </div>
            </div>

            <div style="display: flex; gap: 10px;">
              <button type="button" class="btn-secondary" id="btnCancelEditProd" style="flex: 1; justify-content: center;">Cancel</button>
              <button type="submit" class="btn-primary" id="btnSubmitEditProd" style="flex: 2; justify-content: center; font-weight: 600;">Update Product</button>
            </div>
          </form>
        </div>
      `;

      const closeModal = () => modal.classList.remove('active');
      card.querySelector('#btnCloseEditProdModal').onclick = closeModal;
      card.querySelector('#btnCancelEditProd').onclick = closeModal;

      card.querySelector('#formEditProduct').onsubmit = async () => {
        const btn = card.querySelector('#btnSubmitEditProd');
        const name = card.querySelector('#editProdName').value;
        const asin = card.querySelector('#editProdAsin').value;
        const category = card.querySelector('#editProdCategory').value;
        const minStockLevel = card.querySelector('#editProdMinLevel').value;
        const costPerUnit = card.querySelector('#editProdCost').value;
        const packagingCost = card.querySelector('#editProdPackaging').value;

        btn.disabled = true;
        btn.textContent = 'Updating...';

        try {
          await API.stock.updateProduct(id, {
            name,
            asin,
            category,
            minStockLevel,
            costPerUnit,
            packagingCost
          });
          API.toast(`Product '${p.sku}' updated successfully!`, 'success');
          closeModal();
          await this.render(document.getElementById('viewContainer'));
        } catch (err) {
          API.toast(err.message, 'error');
          btn.disabled = false;
          btn.textContent = 'Update Product';
        }
      };
    } catch (err) {
      card.innerHTML = `<div style="padding: 24px; color: #dc2626;">Error: ${escapeHtml(err.message)}</div>`;
    }
  },

  async openProductDetailsModal(id) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) return;

    card.innerHTML = `<div style="padding: 40px; text-align: center;">Loading product details...</div>`;
    modal.classList.add('active');

    try {
      const res = await API.stock.getProduct(id);
      const p = res.product;
      const movements = res.movements || [];
      const fInr = (v) => API.formatInr(v);

      card.innerHTML = `
        <div class="modal-header">
          <div>
            <div class="modal-title">${escapeHtml(p.name)}</div>
            <div style="font-size: 12px; color: #64748b; margin-top: 2px;">SKU: <code>${escapeHtml(p.sku)}</code> | ASIN: <code>${escapeHtml(p.asin || 'None')}</code></div>
          </div>
          <button class="btn-close-modal" id="btnCloseDetailsModal">✕</button>
        </div>

        <div class="modal-body" style="max-height: 80vh; overflow-y: auto;">
          <!-- 4 Mini Metric Cards -->
          <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 10px; margin-bottom: 20px;">
            <div style="background: #f8fafc; border: 1px solid var(--border-color); border-radius: 8px; padding: 12px; text-align: center;">
              <div style="font-size: 11px; color: #64748b; font-weight: 600;">Current Stock</div>
              <div style="font-size: 20px; font-weight: 800; color: #0f172a; margin-top: 2px;">${p.currentStock}</div>
            </div>
            <div style="background: #ecfdf5; border: 1px solid #a7f3d0; border-radius: 8px; padding: 12px; text-align: center;">
              <div style="font-size: 11px; color: #065f46; font-weight: 600;">Available Stock</div>
              <div style="font-size: 20px; font-weight: 800; color: #059669; margin-top: 2px;">${p.availableStock}</div>
            </div>
            <div style="background: #eff6ff; border: 1px solid #bfdbfe; border-radius: 8px; padding: 12px; text-align: center;">
              <div style="font-size: 11px; color: #1e40af; font-weight: 600;">Reserved Stock</div>
              <div style="font-size: 20px; font-weight: 800; color: #2563eb; margin-top: 2px;">${p.reservedStock}</div>
            </div>
            <div style="background: #fdf2f8; border: 1px solid #fbcfe8; border-radius: 8px; padding: 12px; text-align: center;">
              <div style="font-size: 11px; color: #9d174d; font-weight: 600;">Damaged Stock</div>
              <div style="font-size: 20px; font-weight: 800; color: #db2777; margin-top: 2px;">${p.damagedStock}</div>
            </div>
          </div>

          <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 12px;">
            <div style="font-size: 14px; font-weight: 700; color: #0f172a;">📜 Recent Stock Ledger Movements (${movements.length})</div>
            <button class="btn-primary" onclick="window.StockView.openQuickStockIn('${escapeHtml(p.sku)}', 20)" style="font-size: 11px; padding: 5px 12px;">
              📥 Restock Product
            </button>
          </div>

          <div class="data-table-container">
            <table class="data-table">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Type</th>
                  <th class="text-right">In</th>
                  <th class="text-right">Out</th>
                  <th class="text-right">Prev → New</th>
                  <th>Source</th>
                  <th>Send To / Account</th>
                  <th>Reference</th>
                  <th>Reason</th>
                </tr>
              </thead>
              <tbody>
                ${movements.length === 0 ? `
                  <tr><td colspan="9" style="text-align: center; color: var(--text-dim); padding: 20px;">No movements logged yet.</td></tr>
                ` : movements.map(m => `
                  <tr>
                    <td style="font-size: 11px; color: #64748b; white-space: nowrap;">${(m.createdAt || '').substring(0, 10)}</td>
                    <td><span class="movement-pill ${(m.type || '').toLowerCase()}">${m.type}</span></td>
                    <td class="text-right" style="color: #059669; font-weight: 600;">${m.quantityIn > 0 ? `+${m.quantityIn}` : '—'}</td>
                    <td class="text-right" style="color: #2563eb; font-weight: 600;">${m.quantityOut > 0 ? `-${m.quantityOut}` : '—'}</td>
                    <td class="text-right">${m.previousStock} → <strong>${m.newStock}</strong></td>
                    <td style="font-size: 11px;">${m.source}</td>
                    <td style="font-size: 11px;">
                      ${(m.targetAccountName || m.targetAccountId) ? `
                        <span style="font-weight: 600; color: #1e40af; background: #eff6ff; padding: 2px 6px; border-radius: 4px; border: 1px solid #bfdbfe; font-size: 10.5px; white-space: nowrap;">
                          🏷️ ${m.targetMarketplace ? escapeHtml(this.formatMarketplace(m.targetMarketplace)) + ' – ' : ''}${escapeHtml(m.targetAccountName || m.targetAccountId)}
                        </span>
                      ` : '<span style="color: #94a3b8;">—</span>'}
                    </td>
                    <td><code>${m.referenceId || '—'}</code></td>
                    <td style="font-size: 11.5px; max-width: 150px; text-overflow: ellipsis; overflow: hidden; white-space: nowrap;">${escapeHtml(m.reason || '—')}</td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `;

      card.querySelector('#btnCloseDetailsModal').onclick = () => modal.classList.remove('active');
    } catch (err) {
      card.innerHTML = `<div style="padding: 24px; color: #dc2626;">Error: ${escapeHtml(err.message)}</div>`;
    }
  },

  openQuickStockIn(sku, suggestedQty = 25) {
    this.activeTab = 'in_out';
    this.inOutSubTab = 'in';
    this.render(document.getElementById('viewContainer')).then(() => {
      const select = document.getElementById('inProductSelect');
      const inQty = document.getElementById('inQuantity');
      if (select) {
        for (let i = 0; i < select.options.length; i++) {
          if (select.options[i].getAttribute('data-sku') === sku) {
            select.selectedIndex = i;
            select.dispatchEvent(new Event('change'));
            break;
          }
        }
      }
      if (inQty) {
        inQty.value = suggestedQty;
      }
    });
  },

  openResolveExceptionModal(exceptionId) {
    const modal = document.getElementById('appModal');
    const card = document.getElementById('modalCard');
    if (!modal || !card) return;

    const products = this.cachedProducts;

    card.innerHTML = `
      <div class="modal-header">
        <div class="modal-title">⚠️ Resolve Stock Exception</div>
        <button class="btn-close-modal" id="btnCloseExModal">✕</button>
      </div>

      <div class="modal-body">
        <p style="font-size: 13px; color: #64748b; margin-bottom: 16px;">
          Select how you want to resolve this unmatched record. You can map it to an existing product or create a new SKU in the stock master.
        </p>

        <div style="display: flex; gap: 8px; margin-bottom: 16px;">
          <button type="button" class="btn-secondary active" id="tabExMap" style="flex: 1; justify-content: center; font-weight: 600;">
            🔗 Map to Existing Product
          </button>
          <button type="button" class="btn-secondary" id="tabExCreate" style="flex: 1; justify-content: center; font-weight: 600;">
            ➕ Create New SKU
          </button>
        </div>

        <!-- 1. Map to Existing Form -->
        <div id="secExMap">
          <div class="form-group" style="margin-bottom: 16px;">
            <label class="form-label">Select Master Product *</label>
            <select class="form-control" id="exTargetProduct">
              <option value="">-- Choose Existing Product --</option>
              ${products.map(p => `
                <option value="${p.id}">${escapeHtml(p.name)} [SKU: ${escapeHtml(p.sku)}] (Available: ${p.availableStock})</option>
              `).join('')}
            </select>
          </div>
          <button type="button" class="btn-primary" id="btnConfirmMap" style="width: 100%; justify-content: center; font-weight: 600;">
            🔗 Map & Apply Stock Movement
          </button>
        </div>

        <!-- 2. Create New Form -->
        <div id="secExCreate" style="display: none;">
          <div class="form-group" style="margin-bottom: 12px;">
            <label class="form-label">Product Name *</label>
            <input type="text" class="form-control" id="exNewName" placeholder="Product Title">
          </div>
          <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 12px; margin-bottom: 12px;">
            <div class="form-group">
              <label class="form-label">SKU *</label>
              <input type="text" class="form-control" id="exNewSku" placeholder="SKU-CODE" style="text-transform: uppercase;">
            </div>
            <div class="form-group">
              <label class="form-label">ASIN</label>
              <input type="text" class="form-control" id="exNewAsin" placeholder="ASIN">
            </div>
          </div>
          <div class="form-group" style="margin-bottom: 16px;">
            <label class="form-label">Unit Cost (₹) *</label>
            <input type="number" min="0" step="0.01" class="form-control" id="exNewCost" placeholder="0.00" value="100.00">
          </div>
          <button type="button" class="btn-primary" id="btnConfirmCreate" style="width: 100%; justify-content: center; font-weight: 600;">
            ➕ Create & Apply Movement
          </button>
        </div>
      </div>
    `;

    modal.classList.add('active');

    const closeModal = () => modal.classList.remove('active');
    card.querySelector('#btnCloseExModal').onclick = closeModal;

    const tabMap = card.querySelector('#tabExMap');
    const tabCreate = card.querySelector('#tabExCreate');
    const secMap = card.querySelector('#secExMap');
    const secCreate = card.querySelector('#secExCreate');

    tabMap.onclick = () => {
      tabMap.classList.add('active');
      tabCreate.classList.remove('active');
      secMap.style.display = 'block';
      secCreate.style.display = 'none';
    };

    tabCreate.onclick = () => {
      tabCreate.classList.add('active');
      tabMap.classList.remove('active');
      secCreate.style.display = 'block';
      secMap.style.display = 'none';
    };

    // Confirm Map
    card.querySelector('#btnConfirmMap').onclick = async () => {
      const targetProductId = card.querySelector('#exTargetProduct').value;
      if (!targetProductId) {
        API.toast('Please select an existing product.', 'error');
        return;
      }
      try {
        await API.stock.resolveException(exceptionId, {
          action: 'map',
          targetProductId
        });
        API.toast('Exception resolved and stock updated!', 'success');
        closeModal();
        await this.render(document.getElementById('viewContainer'));
      } catch (err) {
        API.toast(err.message, 'error');
      }
    };

    // Confirm Create
    card.querySelector('#btnConfirmCreate').onclick = async () => {
      const name = card.querySelector('#exNewName').value.trim();
      const sku = card.querySelector('#exNewSku').value.trim();
      const asin = card.querySelector('#exNewAsin').value.trim();
      const costPerUnit = card.querySelector('#exNewCost').value;

      if (!name || !sku) {
        API.toast('Product Name and SKU are required.', 'error');
        return;
      }

      try {
        await API.stock.resolveException(exceptionId, {
          action: 'create',
          newProductData: {
            name,
            sku,
            asin,
            costPerUnit
          }
        });
        API.toast('Product created and stock updated!', 'success');
        closeModal();
        await this.render(document.getElementById('viewContainer'));
      } catch (err) {
        API.toast(err.message, 'error');
      }
    };
  }
};

if (typeof window !== 'undefined') {
  window.StockView = StockView;
}
