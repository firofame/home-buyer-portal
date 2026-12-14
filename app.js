// Firofame Home Buyer Portal — UI layer. Pure logic lives in lib.js (window.HBP).
const {
  computeEmi, enrichProject, escapeHtml, escapeCsv, formatINR, formatReraDate, normaliseMobile
} = window.HBP;

const PAGE_SIZE = 60;

// Global State
let allProjects = [];
let projectById = new Map();
let filteredProjects = [];
let renderedCount = 0;
let favoriteIds = new Set(readStorage('firofame_favs', []));
let buyerNotes = readStorage('firofame_notes', {});
let compareQueue = new Set();
let showingFavsOnly = false;
let lastFocusedBeforeModal = null;

function readStorage(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorage(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (e) {
    console.warn('Could not persist', key, e);
  }
}

const $ = (id) => document.getElementById(id);

// DOM Element References
const searchInput = $('search-input');
const filterDistrict = $('filter-district');
const filterVillage = $('filter-village');
const filterType = $('filter-type');
const filterReadiness = $('filter-readiness');
const sortBySelect = $('sort-by');
const projectsGrid = $('projects-grid');
const emptyState = $('empty-state');
const btnLoadMore = $('btn-load-more');

const displayedCountEl = $('displayed-count');
const totalCountEl = $('total-count');
const favCountEl = $('fav-count');
const navFavCountEl = $('nav-fav-count');

const btnShowAll = $('btn-show-all');
const btnShowFavs = $('btn-show-favs');

const compareDock = $('compare-dock');
const dockItems = $('dock-items');

const modalOverlay = $('modal-overlay');
const modalBody = $('modal-body');
const calcModalOverlay = $('calc-modal-overlay');
const compareModalOverlay = $('compare-modal-overlay');
const compareMatrixContainer = $('compare-matrix-container');
const checklistModalOverlay = $('checklist-modal-overlay');
const toastEl = $('toast');

const MODALS = [modalOverlay, calcModalOverlay, compareModalOverlay, checklistModalOverlay];

// Initialize Application
document.addEventListener('DOMContentLoaded', async () => {
  setupEventListeners();
  initEmiCalculator();

  let rawData;
  try {
    rawData = await loadData();
  } catch (err) {
    console.error('Critical: Could not load project data.', err);
    projectsGrid.innerHTML = '';
    emptyState.style.display = 'block';
    emptyState.querySelector('.empty-title').textContent = 'Could not load project data';
    emptyState.querySelector('.empty-desc').textContent = 'Please check your connection and reload the page.';
    return;
  }

  const now = new Date();
  allProjects = rawData.map((p, idx) => enrichProject(p, idx, now));
  projectById = new Map(allProjects.map(p => [p.uid, p]));

  // Drop stale bookmarks / notes for projects no longer in the dataset from the counters.
  favoriteIds = new Set([...favoriteIds].filter(id => projectById.has(id)));

  initFiltersAndStats();
  applyFilters();
  initCharts();
});

async function loadData() {
  for (const url of ['kerala_projects.json', 'data/kerala_projects.json']) {
    try {
      const res = await fetch(url);
      if (res.ok) return await res.json();
    } catch { /* try next */ }
  }
  throw new Error('No data source reachable');
}

// Populate Filters & Stats Ticker
function initFiltersAndStats() {
  const districtCounts = {};
  const villages = new Set();
  let totalUnits = 0;
  let totalArea = 0;

  allProjects.forEach(p => {
    districtCounts[p.district] = (districtCounts[p.district] || 0) + 1;
    if (p.village) villages.add(p.village.trim().toUpperCase());
    totalUnits += p.units;
    totalArea += p.area_sqm;
  });

  $('stat-total-projects').textContent = allProjects.length.toLocaleString('en-IN');
  $('stat-total-units').textContent = totalUnits.toLocaleString('en-IN');
  $('stat-total-area').textContent = `${Math.round(totalArea).toLocaleString('en-IN')} m²`;
  $('stat-total-villages').textContent = villages.size.toLocaleString('en-IN');
  updateFavCounts();

  const sortedDistricts = Object.entries(districtCounts).sort((a, b) => b[1] - a[1]);
  filterDistrict.innerHTML = `<option value="">All Districts (${sortedDistricts.length})</option>`;
  sortedDistricts.forEach(([dist, count]) => {
    const opt = document.createElement('option');
    opt.value = dist;
    opt.textContent = `${dist} (${count})`;
    filterDistrict.appendChild(opt);
  });

  populateVillageDropdown();
}

function populateVillageDropdown(selectedDistrict = '') {
  filterVillage.innerHTML = '<option value="">All Localities</option>';
  const villages = new Set();

  allProjects.forEach(p => {
    if (!selectedDistrict || p.district === selectedDistrict) {
      if (p.village) villages.add(p.village.trim().toUpperCase());
    }
  });

  const frag = document.createDocumentFragment();
  Array.from(villages).sort().forEach(v => {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = v;
    frag.appendChild(opt);
  });
  filterVillage.appendChild(frag);
}

// Main Filtering & Sorting Logic
function applyFilters() {
  const query = searchInput.value.toLowerCase().trim();
  const selectedDistrict = filterDistrict.value;
  const selectedVillage = filterVillage.value;
  const selectedType = filterType.value;
  const selectedReadiness = filterReadiness.value;
  const sortBy = sortBySelect.value;

  filteredProjects = allProjects.filter(p => {
    if (showingFavsOnly && !favoriteIds.has(p.uid)) return false;
    if (selectedDistrict && p.district !== selectedDistrict) return false;
    if (selectedVillage && (p.village || '').trim().toUpperCase() !== selectedVillage) return false;
    if (selectedType && p.prop_type !== selectedType) return false;
    if (selectedReadiness && p.readiness !== selectedReadiness) return false;

    if (query) {
      const haystack = [p.name, p.registration_number, p.promoter_name, p.village, p.pincode, p.district]
        .map(v => (v || '').toLowerCase());
      if (!haystack.some(v => v.includes(query))) return false;
    }
    return true;
  });

  // Missing values always sort last.
  const nullsLast = (a, b, cmp) => (a == null) - (b == null) || (a == null ? 0 : cmp(a, b));
  filteredProjects.sort((a, b) => {
    if (sortBy === 'units-desc') return b.units - a.units;
    if (sortBy === 'price-asc') return nullsLast(a.est_price_min, b.est_price_min, (x, y) => x - y);
    if (sortBy === 'price-desc') return nullsLast(a.est_price_min, b.est_price_min, (x, y) => y - x);
    if (sortBy === 'name-asc') return (a.name || '').localeCompare(b.name || '');
    if (sortBy === 'date-desc') return nullsLast(a.comp_time, b.comp_time, (x, y) => y - x);
    if (sortBy === 'area-desc') return b.area_sqm - a.area_sqm;
    return 0;
  });

  renderProjects();
}

// Re-render cards without losing the user's place (used after bookmark / compare toggles).
// Keeps keyboard focus on the same toggle button after the grid re-renders.
function refreshVisibleCards() {
  const keep = renderedCount;
  const active = document.activeElement;
  const focusSel = active && projectsGrid.contains(active) && active.dataset.id
    ? `.${active.classList.contains('btn-bookmark') ? 'btn-bookmark' : 'btn-compare-toggle'}[data-id="${CSS.escape(active.dataset.id)}"]`
    : null;
  applyFilters();
  if (keep > renderedCount) renderMore(keep - renderedCount);
  if (focusSel) projectsGrid.querySelector(focusSel)?.focus();
}

function debounce(fn, ms) {
  let t;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

const TYPE_LABELS = { apartment: 'Apartment', villa: 'Gated Villa', plot: 'Plot Layout' };

function readinessBadge(p) {
  switch (p.readiness) {
    case 'ready':
      return `<span class="rera-badge badge-ready">Target ${p.comp_year} (passed)</span>`;
    case 'nearing':
      return `<span class="rera-badge badge-nearing">Due ${p.comp_year}</span>`;
    case 'under_construction':
      return `<span class="rera-badge badge-uc">UC Target ${p.comp_year}</span>`;
    default:
      return `<span class="rera-badge badge-unknown">Date not provided</span>`;
  }
}

function cardHtml(p) {
  const isFav = favoriteIds.has(p.uid);
  const isCompared = compareQueue.has(p.uid);
  const uid = escapeHtml(p.uid);
  const name = escapeHtml(p.name);

  return `
    <article class="project-card" aria-labelledby="title-${uid}">
      <div>
        <div class="card-header-bar">
          <h3 class="project-title" id="title-${uid}">${name}</h3>
          <div class="badge-wrapper">
            <span class="type-badge">${TYPE_LABELS[p.prop_type]}</span>
          </div>
        </div>

        <div class="promoter-info">
          <i class="fa-solid fa-user-tie" style="color: var(--primary-light);" aria-hidden="true"></i> ${escapeHtml(p.promoter_name || 'Promoter not listed')}
        </div>

        <div class="price-estimate-banner">
          <div>
            <div class="price-title"><i class="fa-solid fa-tags" aria-hidden="true"></i> Est. Price Guide</div>
            <div class="price-val">${p.est_price_str}</div>
          </div>
          ${p.est_price_min != null ? `
          <button type="button" class="btn btn-secondary btn-quick-emi btn-sm" data-price="${p.est_price_min}" aria-label="Calculate EMI for ${name}">
            <i class="fa-solid fa-calculator" aria-hidden="true"></i> EMI
          </button>` : ''}
        </div>

        <div class="card-details-grid">
          <div class="detail-item">
            <span class="label">Est. Unit Area</span>
            <span class="val">${p.avg_unit_sqft ? `~${p.avg_unit_sqft.toLocaleString('en-IN')} sq.ft` : 'N/A'}</span>
          </div>
          <div class="detail-item">
            <span class="label">Total Units</span>
            <span class="val">${p.units ? `${p.units.toLocaleString('en-IN')} Units` : 'N/A'}</span>
          </div>
          <div class="detail-item">
            <span class="label">RERA Status</span>
            <span class="val" style="color: var(--emerald);"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> Registered</span>
          </div>
          <div class="detail-item">
            <span class="label">Completion Stage</span>
            <span class="val">${readinessBadge(p)}</span>
          </div>
        </div>
      </div>

      <div class="card-footer">
        <div class="location-tag">
          <i class="fa-solid fa-location-dot" style="color: var(--rose);" aria-hidden="true"></i> ${escapeHtml(p.village || 'Locality')}, ${escapeHtml(p.district)}
        </div>

        <div class="card-actions">
          <button type="button" class="action-icon-btn ${isFav ? 'active-fav' : ''} btn-bookmark" data-id="${uid}"
            aria-pressed="${isFav}" aria-label="${isFav ? 'Remove' : 'Add'} ${name} ${isFav ? 'from' : 'to'} shortlist" title="Save to shortlist">
            <i class="fa-${isFav ? 'solid' : 'regular'} fa-heart" aria-hidden="true"></i>
          </button>
          <button type="button" class="action-icon-btn ${isCompared ? 'active-compare' : ''} btn-compare-toggle" data-id="${uid}"
            aria-pressed="${isCompared}" aria-label="${isCompared ? 'Remove' : 'Add'} ${name} ${isCompared ? 'from' : 'to'} comparison" title="Add to side-by-side compare">
            <i class="fa-solid fa-code-compare" aria-hidden="true"></i>
          </button>
          <button type="button" class="btn btn-secondary btn-view-details btn-sm" data-id="${uid}" aria-label="View dossier for ${name}">
            Dossier <i class="fa-solid fa-chevron-right" aria-hidden="true"></i>
          </button>
        </div>
      </div>
    </article>`;
}

// Render project cards in pages so typing in search stays responsive.
function renderProjects() {
  displayedCountEl.textContent = filteredProjects.length.toLocaleString('en-IN');
  totalCountEl.textContent = allProjects.length.toLocaleString('en-IN');
  projectsGrid.innerHTML = '';
  renderedCount = 0;

  if (filteredProjects.length === 0) {
    projectsGrid.style.display = 'none';
    emptyState.style.display = 'block';
    btnLoadMore.hidden = true;
    return;
  }

  emptyState.style.display = 'none';
  projectsGrid.style.display = 'grid';
  renderMore(PAGE_SIZE);
}

function renderMore(n) {
  const next = filteredProjects.slice(renderedCount, renderedCount + n);
  projectsGrid.insertAdjacentHTML('beforeend', next.map(cardHtml).join(''));
  renderedCount += next.length;
  const remaining = filteredProjects.length - renderedCount;
  btnLoadMore.hidden = remaining <= 0;
  if (remaining > 0) {
    btnLoadMore.textContent = `Show ${Math.min(PAGE_SIZE, remaining)} more (${remaining.toLocaleString('en-IN')} remaining)`;
  }
}

// Visual Analytics (Chart.js). Optional: the app works if the CDN is unreachable.
function initCharts() {
  if (typeof Chart === 'undefined') {
    document.querySelector('.charts-grid')?.setAttribute('hidden', '');
    return;
  }

  const localityCounts = {};
  allProjects.forEach(p => {
    const loc = `${(p.village || 'Other').trim().toUpperCase()} (${p.district})`;
    localityCounts[loc] = (localityCounts[loc] || 0) + 1;
  });
  const sortedLocalities = Object.entries(localityCounts).sort((a, b) => b[1] - a[1]).slice(0, 8);

  const localityCanvas = $('localityChart');
  localityCanvas.setAttribute('aria-label',
    'Top localities by project count: ' + sortedLocalities.map(([l, c]) => `${l} ${c}`).join(', '));

  new Chart(localityCanvas.getContext('2d'), {
    type: 'bar',
    data: {
      labels: sortedLocalities.map(i => i[0]),
      datasets: [{
        label: 'Projects',
        data: sortedLocalities.map(i => i[1]),
        backgroundColor: 'rgba(99, 102, 241, 0.75)',
        borderColor: '#818cf8',
        borderWidth: 1,
        borderRadius: 8
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { display: false } },
      scales: {
        x: { ticks: { color: '#9ca3af', font: { size: 10 } }, grid: { display: false } },
        y: { ticks: { color: '#9ca3af', stepSize: 5 }, grid: { color: 'rgba(255,255,255,0.05)' } }
      }
    }
  });

  const counts = { ready: 0, nearing: 0, under_construction: 0, unknown: 0 };
  allProjects.forEach(p => { counts[p.readiness]++; });

  const labels = ['Target date passed', 'Due within 12 months', 'Due later', 'No date provided'];
  const values = [counts.ready, counts.nearing, counts.under_construction, counts.unknown];
  const timelineCanvas = $('timelineChart');
  timelineCanvas.setAttribute('aria-label',
    'Projects by proposed completion date: ' + labels.map((l, i) => `${l} ${values[i]}`).join(', '));

  new Chart(timelineCanvas.getContext('2d'), {
    type: 'doughnut',
    data: {
      labels,
      datasets: [{
        data: values,
        backgroundColor: ['#10b981', '#f59e0b', '#6366f1', '#6b7280'],
        borderWidth: 2,
        borderColor: '#111827'
      }]
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: { legend: { position: 'bottom', labels: { color: '#9ca3af', font: { size: 11 } } } }
    }
  });
}

// Modal helpers: focus management, Escape to close, return focus to opener.
function openModal(overlay) {
  MODALS.forEach(m => { if (m !== overlay) m.classList.remove('active'); });
  if (!MODALS.some(m => m.classList.contains('active'))) {
    lastFocusedBeforeModal = document.activeElement;
  }
  overlay.classList.add('active');
  overlay.setAttribute('aria-hidden', 'false');
  document.body.classList.add('modal-open');
  const focusTarget = overlay.querySelector('.modal-close');
  if (focusTarget) setTimeout(() => focusTarget.focus(), 0);
}

function closeModal(overlay) {
  overlay.classList.remove('active');
  overlay.setAttribute('aria-hidden', 'true');
  if (!MODALS.some(m => m.classList.contains('active'))) {
    document.body.classList.remove('modal-open');
    if (lastFocusedBeforeModal && document.contains(lastFocusedBeforeModal)) lastFocusedBeforeModal.focus();
    lastFocusedBeforeModal = null;
  }
}

function trapFocus(e) {
  const overlay = MODALS.find(m => m.classList.contains('active'));
  if (!overlay || e.key !== 'Tab') return;
  const focusables = overlay.querySelectorAll('a[href], button:not([disabled]), input, textarea, select, [tabindex]:not([tabindex="-1"])');
  if (!focusables.length) return;
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
}

let toastTimer;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('visible'), 2500);
}

// Detailed Project Dossier Modal View
function showProjectDetails(uid) {
  const p = projectById.get(uid);
  if (!p) return;

  const isFav = favoriteIds.has(p.uid);
  const noteText = buyerNotes[p.uid] || '';
  const mobile = normaliseMobile(p.promoter_mobile);
  const email = /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(p.promoter_email || '') ? p.promoter_email : null;
  const uidAttr = escapeHtml(p.uid);

  const inquiry = `Hello ${p.promoter_name || 'Developer'}, I found your RERA registered project "${p.name}" (Reg No: ${p.registration_number}) on Firofame Home Buyer Portal. I would like to inquire about unit availability and pricing.`;
  const waMsg = encodeURIComponent(inquiry);
  const location = [p.village, p.street].filter(Boolean).map(escapeHtml).join(', ');

  modalBody.innerHTML = `
    <div style="margin-bottom: 1.25rem;">
      <div style="display: flex; gap: 0.5rem; align-items: center; margin-bottom: 0.5rem; flex-wrap: wrap;">
        <span class="rera-badge"><i class="fa-solid fa-shield-halved" aria-hidden="true"></i> ${escapeHtml(p.registration_number || 'Reg No not listed')}</span>
        <span class="type-badge">${p.prop_type.toUpperCase()}</span>
      </div>
      <h2 class="modal-header-title" id="modal-title">${escapeHtml(p.name)}</h2>
      <p style="color: var(--text-muted); font-size: 0.9rem;">
        <i class="fa-solid fa-location-dot" style="color: var(--rose);" aria-hidden="true"></i> ${location ? location + ', ' : ''}${escapeHtml(p.district)} District (PIN: ${escapeHtml(p.pincode || 'N/A')})
      </p>
    </div>

    <div class="price-estimate-banner" style="padding: 1rem;">
      <div>
        <div class="price-title">Est. Price Bracket</div>
        <div class="price-val" style="font-size: 1.5rem;">${p.est_price_str}</div>
        <div style="font-size: 0.78rem; color: var(--text-muted);">
          ${p.avg_unit_sqft ? `Avg. Unit Size: ~${p.avg_unit_sqft.toLocaleString('en-IN')} sq.ft · ` : ''}Heuristic from district ₹/sq.ft benchmarks, not a quoted price.
        </div>
      </div>
      ${p.est_price_min != null ? `
      <button type="button" class="btn btn-emerald btn-open-emi" data-price="${p.est_price_min}">
        <i class="fa-solid fa-calculator" aria-hidden="true"></i> Calculate EMI
      </button>` : ''}
    </div>

    <div class="modal-section">
      <h3 class="modal-section-title"><i class="fa-solid fa-user-shield" aria-hidden="true"></i> Promoter & Developer Dossier</h3>
      <div class="card-details-grid" style="grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));">
        <div class="detail-item">
          <span class="label">Developer / Promoter</span>
          <span class="val">${escapeHtml(p.promoter_name || 'N/A')}</span>
        </div>
        <div class="detail-item">
          <span class="label">Contact Person</span>
          <span class="val">${escapeHtml(p.promoter_contact_person || 'N/A')}</span>
        </div>
        <div class="detail-item">
          <span class="label">Phone / Mobile</span>
          <span class="val">${mobile ? `<a href="tel:+91${mobile}" style="color: var(--emerald);">${mobile}</a>` : escapeHtml(p.promoter_mobile || 'N/A')}</span>
        </div>
        <div class="detail-item">
          <span class="label">Official Email</span>
          <span class="val">${email ? `<a href="mailto:${escapeHtml(email)}" style="color: var(--primary-light);">${escapeHtml(email)}</a>` : escapeHtml(p.promoter_email || 'N/A')}</span>
        </div>
      </div>

      <div style="display: flex; gap: 0.75rem; flex-wrap: wrap; margin-top: 1rem;">
        ${mobile ? `
          <a href="https://wa.me/91${mobile}?text=${waMsg}" target="_blank" rel="noopener noreferrer" class="btn btn-emerald btn-sm">
            <i class="fa-brands fa-whatsapp" aria-hidden="true"></i> Inquire on WhatsApp
          </a>
          <a href="tel:+91${mobile}" class="btn btn-secondary btn-sm">
            <i class="fa-solid fa-phone" aria-hidden="true"></i> Call Developer
          </a>
        ` : ''}
        ${email ? `
          <a href="mailto:${escapeHtml(email)}?subject=${encodeURIComponent('Inquiry regarding ' + p.name)}&body=${waMsg}" class="btn btn-secondary btn-sm">
            <i class="fa-solid fa-envelope" aria-hidden="true"></i> Send Email
          </a>
        ` : ''}
      </div>
    </div>

    <div class="modal-section">
      <h3 class="modal-section-title"><i class="fa-solid fa-layer-group" aria-hidden="true"></i> Project Development Specs</h3>
      <div class="card-details-grid" style="grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));">
        <div class="detail-item">
          <span class="label">Proposed Completion</span>
          <span class="val">${formatReraDate(p.proposed_completion_date)}</span>
        </div>
        <div class="detail-item">
          <span class="label">Project Start Date</span>
          <span class="val">${formatReraDate(p.project_start_date)}</span>
        </div>
        <div class="detail-item">
          <span class="label">Total Approved Units</span>
          <span class="val">${p.units ? `${p.units.toLocaleString('en-IN')} Units` : 'N/A'}</span>
        </div>
        <div class="detail-item">
          <span class="label">Total Floor Area</span>
          <span class="val">${p.area_sqm ? `${Math.round(p.area_sqm).toLocaleString('en-IN')} m²` : 'N/A'}</span>
        </div>
        <div class="detail-item">
          <span class="label">Buildings Count</span>
          <span class="val">${escapeHtml(p.buildings_count || 'N/A')}</span>
        </div>
      </div>
    </div>

    <div class="modal-section">
      <h3 class="modal-section-title"><label for="modal-note-input"><i class="fa-solid fa-pen-to-square" aria-hidden="true"></i> My Buyer Notes & Inspection Log</label></h3>
      <textarea id="modal-note-input" class="calc-input" style="height: 75px; font-size: 0.88rem;" placeholder="Add private notes (stored only in this browser)...">${escapeHtml(noteText)}</textarea>
      <button type="button" class="btn btn-secondary btn-save-note btn-sm" data-id="${uidAttr}" style="margin-top: 0.5rem;">
        <i class="fa-solid fa-floppy-disk" aria-hidden="true"></i> Save Personal Note
      </button>
    </div>

    <div style="margin-top: 1.5rem; display: flex; justify-content: space-between; align-items: center; flex-wrap: wrap; gap: 1rem;">
      <button type="button" class="btn btn-secondary modal-fav-toggle" data-id="${uidAttr}" aria-pressed="${isFav}">
        <i class="fa-${isFav ? 'solid' : 'regular'} fa-heart" style="color: var(--rose);" aria-hidden="true"></i> ${isFav ? 'Remove from Shortlist' : 'Add to Shortlist'}
      </button>
      ${p.registration_number ? `
      <button type="button" class="btn btn-secondary btn-copy-reg" data-reg="${escapeHtml(p.registration_number)}">
        <i class="fa-regular fa-copy" aria-hidden="true"></i> Copy Reg No
      </button>` : ''}
    </div>
  `;

  if (!modalOverlay.classList.contains('active')) openModal(modalOverlay);
}

function saveBuyerNote(uid) {
  const noteInput = $('modal-note-input');
  if (!noteInput) return;
  const text = noteInput.value.trim();
  if (text) buyerNotes[uid] = text;
  else delete buyerNotes[uid];
  writeStorage('firofame_notes', buyerNotes);
  showToast('Note saved in this browser.');
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast(`Copied ${text}`);
  } catch {
    showToast('Copy failed — select the text manually.');
  }
}

// Side-by-Side Property Comparison
function toggleCompare(uid) {
  if (compareQueue.has(uid)) {
    compareQueue.delete(uid);
  } else {
    if (compareQueue.size >= 3) {
      showToast('You can compare a maximum of 3 properties.');
      return;
    }
    compareQueue.add(uid);
  }
  updateCompareDock();
  refreshVisibleCards();
}

function updateCompareDock() {
  $('compare-count-dock').textContent = compareQueue.size;

  if (compareQueue.size === 0) {
    compareDock.classList.remove('visible');
    dockItems.innerHTML = '';
    return;
  }

  compareDock.classList.add('visible');
  dockItems.innerHTML = [...compareQueue].map(uid => {
    const p = projectById.get(uid);
    if (!p) return '';
    const name = p.name || '';
    const short = name.length > 18 ? name.slice(0, 18) + '…' : name;
    return `
      <div class="dock-item-chip">
        <span title="${escapeHtml(name)}">${escapeHtml(short)}</span>
        <button type="button" class="btn-dock-remove" data-id="${escapeHtml(uid)}" aria-label="Remove ${escapeHtml(name)} from comparison">
          <i class="fa-solid fa-xmark" aria-hidden="true"></i>
        </button>
      </div>`;
  }).join('');
}

function renderComparisonMatrix() {
  const items = [...compareQueue].map(uid => projectById.get(uid)).filter(Boolean);
  if (items.length === 0) return;

  const row = (label, fn) => `<tr><th scope="row">${label}</th>${items.map(p => `<td>${fn(p)}</td>`).join('')}</tr>`;

  compareMatrixContainer.innerHTML = `
    <table class="compare-table">
      <caption class="sr-only">Side-by-side comparison of ${items.length} projects</caption>
      <thead>
        <tr>
          <th scope="col">Metric / Feature</th>
          ${items.map(p => `<th scope="col">${escapeHtml(p.name)}</th>`).join('')}
        </tr>
      </thead>
      <tbody>
        ${row('Locality & District', p => `${escapeHtml(p.village || 'Locality')}, ${escapeHtml(p.district)}`)}
        ${row('Est. Price Guide', p => `<span style="color: var(--amber); font-weight: 700;">${p.est_price_str}</span>`)}
        ${row('Avg. Unit Size', p => p.avg_unit_sqft ? `~${p.avg_unit_sqft.toLocaleString('en-IN')} sq.ft` : 'N/A')}
        ${row('Total Units', p => p.units ? `${p.units.toLocaleString('en-IN')} Units` : 'N/A')}
        ${row('Proposed Completion', p => formatReraDate(p.proposed_completion_date))}
        ${row('Promoter / Developer', p => escapeHtml(p.promoter_name || 'N/A'))}
        ${row('RERA Registration', p => `<span class="rera-badge">${escapeHtml(p.registration_number || 'N/A')}</span>`)}
        ${row('Action', p => p.est_price_min != null ? `
          <button type="button" class="btn btn-emerald btn-open-emi btn-sm" data-price="${p.est_price_min}" aria-label="Calculate EMI for ${escapeHtml(p.name)}">
            <i class="fa-solid fa-calculator" aria-hidden="true"></i> EMI
          </button>` : '—')}
      </tbody>
    </table>
  `;

  openModal(compareModalOverlay);
}

// Loan EMI Calculator
const calcInputs = {
  price: $('calc-price'),
  downPaymentPct: $('calc-downpay-pct'),
  annualRatePct: $('calc-rate'),
  tenureYears: $('calc-tenure')
};

function updateEmi() {
  const r = computeEmi({
    price: calcInputs.price.value,
    downPaymentPct: calcInputs.downPaymentPct.value,
    annualRatePct: calcInputs.annualRatePct.value,
    tenureYears: calcInputs.tenureYears.value
  });
  $('calc-emi-display').textContent = `${formatINR(r.emi)} / mo`;
  $('calc-loan-amt').textContent = formatINR(r.loanAmount);
  $('calc-down-amt').textContent = formatINR(r.downPayment);
  $('calc-total-interest').textContent = formatINR(r.totalInterest);
  $('calc-total-payable').textContent = formatINR(r.totalPayable);
}

function initEmiCalculator() {
  Object.values(calcInputs).forEach(inp => inp.addEventListener('input', updateEmi));
  updateEmi();
}

function openEmiCalculatorWithPrice(price) {
  if (price > 0) {
    calcInputs.price.value = Math.round(price);
    updateEmi();
  }
  openModal(calcModalOverlay);
}

function setFavView(favOnly) {
  showingFavsOnly = favOnly;
  btnShowFavs.classList.toggle('btn-secondary', !favOnly);
  btnShowAll.classList.toggle('btn-secondary', favOnly);
  btnShowFavs.setAttribute('aria-pressed', String(favOnly));
  btnShowAll.setAttribute('aria-pressed', String(!favOnly));
  applyFilters();
}

function setActivePill(key) {
  document.querySelectorAll('.quick-pills .pill').forEach(p => {
    const on = p.dataset.pill === key;
    p.classList.toggle('active', on);
    p.setAttribute('aria-pressed', String(on));
  });
}

// Event Listeners
function setupEventListeners() {
  const debouncedFilter = debounce(applyFilters, 150);
  searchInput.addEventListener('input', () => { setActivePill(null); debouncedFilter(); });

  filterDistrict.addEventListener('change', (e) => {
    setActivePill(null);
    populateVillageDropdown(e.target.value);
    applyFilters();
  });

  [filterVillage, filterType, filterReadiness].forEach(el => el.addEventListener('change', () => {
    setActivePill(null);
    applyFilters();
  }));
  sortBySelect.addEventListener('change', applyFilters);

  btnLoadMore.addEventListener('click', () => renderMore(PAGE_SIZE));

  const PILL_FILTERS = {
    tvm: { district: 'Thiruvananthapuram' },
    kochi: { district: 'Ernakulam' },
    thrissur: { district: 'Thrissur' },
    kozhikode: { district: 'Kozhikode' },
    ready: { readiness: 'ready' },
    villas: { type: 'villa' }
  };

  document.querySelectorAll('.quick-pills .pill').forEach(pill => {
    pill.addEventListener('click', () => {
      const f = PILL_FILTERS[pill.dataset.pill] || {};
      setActivePill(pill.dataset.pill);
      filterDistrict.value = f.district || '';
      filterType.value = f.type || '';
      filterReadiness.value = f.readiness || '';
      searchInput.value = '';
      populateVillageDropdown(filterDistrict.value);
      if (pill.dataset.pill === 'all') setFavView(false);
      else applyFilters();
    });
  });

  btnShowAll.addEventListener('click', () => setFavView(false));
  btnShowFavs.addEventListener('click', () => setFavView(true));
  [$('nav-btn-bookmarks'), $('tool-btn-shortlist')].forEach(btn => btn.addEventListener('click', () => {
    setFavView(true);
    $('results-heading').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }));

  // Card click delegation
  projectsGrid.addEventListener('click', e => {
    const btn = e.target.closest('button');
    if (!btn) return;
    if (btn.classList.contains('btn-view-details')) showProjectDetails(btn.dataset.id);
    else if (btn.classList.contains('btn-bookmark')) toggleFavorite(btn.dataset.id);
    else if (btn.classList.contains('btn-compare-toggle')) toggleCompare(btn.dataset.id);
    else if (btn.classList.contains('btn-quick-emi')) openEmiCalculatorWithPrice(parseFloat(btn.dataset.price));
  });

  dockItems.addEventListener('click', e => {
    const btn = e.target.closest('.btn-dock-remove');
    if (btn) toggleCompare(btn.dataset.id);
  });

  $('btn-launch-compare').addEventListener('click', renderComparisonMatrix);
  $('btn-clear-compare').addEventListener('click', () => {
    compareQueue.clear();
    updateCompareDock();
    refreshVisibleCards();
  });
  $('tool-btn-compare').addEventListener('click', () => {
    if (compareQueue.size === 0) {
      showToast('Select projects with the compare (⇄) button on cards first.');
      return;
    }
    renderComparisonMatrix();
  });

  [$('nav-btn-calc'), $('tool-btn-emi')].forEach(b => b.addEventListener('click', () => openModal(calcModalOverlay)));
  [$('nav-btn-checklist'), $('tool-btn-checklist')].forEach(b => b.addEventListener('click', () => openModal(checklistModalOverlay)));

  // Close buttons, backdrop click and in-modal actions for every modal
  MODALS.forEach(overlay => {
    overlay.setAttribute('aria-hidden', 'true');
    overlay.addEventListener('click', e => {
      if (e.target === overlay || e.target.closest('.modal-close')) {
        closeModal(overlay);
        return;
      }
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.classList.contains('btn-open-emi')) openEmiCalculatorWithPrice(parseFloat(btn.dataset.price));
      else if (btn.classList.contains('modal-fav-toggle')) {
        toggleFavorite(btn.dataset.id);
        showProjectDetails(btn.dataset.id);
        modalOverlay.querySelector('.modal-fav-toggle')?.focus();
      } else if (btn.classList.contains('btn-save-note')) saveBuyerNote(btn.dataset.id);
      else if (btn.classList.contains('btn-copy-reg')) copyText(btn.dataset.reg);
    });
  });

  document.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      const open = MODALS.find(m => m.classList.contains('active'));
      if (open) closeModal(open);
    }
    trapFocus(e);
  });

  // Exports
  $('btn-export-csv').addEventListener('click', () => {
    if (filteredProjects.length === 0) return showToast('No projects to export.');
    const fields = ['name', 'district', 'village', 'registration_number', 'promoter_name', 'units', 'est_price_str', 'comp_year', 'promoter_mobile', 'promoter_email'];
    const rows = [
      fields.join(','),
      ...filteredProjects.map(r => fields.map(h => escapeCsv(r[h])).join(','))
    ];
    // BOM so Excel renders ₹ correctly.
    downloadFile('﻿' + rows.join('\r\n'), 'kerala_rera_home_buyer_shortlist.csv', 'text/csv;charset=utf-8');
  });

  $('btn-export-json').addEventListener('click', () => {
    if (filteredProjects.length === 0) return showToast('No projects to export.');
    downloadFile(JSON.stringify(filteredProjects, null, 2), 'kerala_rera_home_buyer_shortlist.json', 'application/json');
  });
}

function updateFavCounts() {
  favCountEl.textContent = favoriteIds.size;
  navFavCountEl.textContent = favoriteIds.size;
}

function toggleFavorite(id) {
  if (favoriteIds.has(id)) favoriteIds.delete(id);
  else favoriteIds.add(id);
  writeStorage('firofame_favs', [...favoriteIds]);
  updateFavCounts();
  refreshVisibleCards();
}

function downloadFile(content, fileName, contentType) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([content], { type: contentType }));
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoking synchronously can cancel the download in some browsers.
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
