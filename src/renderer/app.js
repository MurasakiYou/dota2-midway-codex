/* ==========================================================================
   MIDWAY OF MADNESS — ANTIQUE CODEX RENDERER LOGIC
   ========================================================================== */

(function () {
  const DATA = globalThis.MIDWAY_CODEX_DATA;
  const bridge = globalThis.codexBridge;

  // Application State
  const state = {
    activeTab: 'tracker',
    selectedHeroId: 'hoodwink',
    unlockedSet: new Set(),
    autoUnlockFromGsi: true,
    startWithDota: true,
    closeWithDota: true,
    loginItemStatus: { supported: true, openAtLogin: false },
    showBonusTrident: true,
    overlayOpacity: 0.94,

    // Filters
    heroSearch: '',
    heroAttrFilter: 'ALL',
    heroAtkFilter: null, // 'Melee' | 'Ranged' | null
    trackerPoolFilter: 'missing', // 'missing' | 'unlocked' | 'all_pool' | 'excluded'
    compendiumSearch: '',
    compendiumFilter: 'all', // 'all' | 'ach_missing' | 'unlocked'

    // Expanded intermediate sub-recipes per card: Set of `${cardKey}::${compId}`
    expandedSubRecipes: new Set(),

    // Window & GSI status
    isOverlayMode: false,
    isClickThrough: false,
    gsiStatus: { dotaFound: false, cfgInstalled: false, port: 43821, dotaPath: null, cfgPath: null },
    liveGsi: {
      connected: false,
      dotaProcessRunning: false,
      heroId: null,
      gold: null,
      inventory: [],
      isSimulated: false,
    },

    // Simulator state
    simOpen: false,
    simTimer: null,
    simPick: null,

    // VAC-Safe Live Shop Scanner state
    scannerOpen: false,
    scannerRunning: false,
    scannerDisplays: [],
    scannerDisplayId: null,
    scannerThreshold: 0.90,
    scannerHits: [],
  };

  const shopScanner = globalThis.ShopVisionScanner ? new globalThis.ShopVisionScanner() : null;

  // Asset Helpers
  function getItemIcon(itemId) {
    if (!itemId || itemId.startsWith('item_recipe')) {
      return '../../assets/items/item_recipe.png';
    }
    return `../../assets/items/${itemId}.png`;
  }

  function getHeroPortrait(heroId) {
    return `../../assets/heroes/${heroId}.png`;
  }

  function getHeroMiniIcon(heroId) {
    return `../../assets/heroes_icons/${heroId}.png`;
  }

  function escapeHtml(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // =========================================================================
  // LIVE INVENTORY READINESS ANALYZER (Multiset & Sub-Component Aware)
  // =========================================================================
  function buildInventoryCounts() {
    const counts = new Map();
    if (!state.liveGsi.connected || state.liveGsi.heroId !== state.selectedHeroId) return counts;
    for (const slot of (state.liveGsi.inventory || [])) {
      let id = slot.name;
      if (id.startsWith('item_treads_of_ermacor')) id = 'item_treads_of_ermacor';
      if (id.startsWith('item_vambrace') || id.startsWith('item_dc_vambrace')) id = 'item_dc_vambrace';
      counts.set(id, (counts.get(id) || 0) + 1);
      // Also alias non-dc <-> dc names so live Dota GSI item names always match!
      if (id.startsWith('item_dc_')) {
        const plain = id.replace(/^item_dc_/, 'item_');
        counts.set(plain, (counts.get(plain) || 0) + 1);
      } else if (id.startsWith('item_')) {
        const dc = id.replace(/^item_/, 'item_dc_');
        counts.set(dc, (counts.get(dc) || 0) + 1);
      }
    }
    return counts;
  }

  function analyzeAntiqueReadiness(antique) {
    const invCounts = buildInventoryCounts();
    const sets = (antique.altComponentSets && antique.altComponentSets.length > 0)
      ? antique.altComponentSets
      : [antique.components || []];

    let bestResult = null;

    for (const compList of sets) {
      if (!compList || compList.length === 0) continue;
      const pool = new Map(invCounts);
      let heldCount = 0;
      let subHeldCount = 0;
      const compStatuses = [];

      for (const compId of compList) {
        const avail = pool.get(compId) || 0;
        if (avail > 0) {
          pool.set(compId, avail - 1);
          heldCount++;
          compStatuses.push({ id: compId, held: true, subHeld: false });
        } else {
          // Check if player holds any sub-component of an intermediate component
          const cat = DATA.itemsCatalog[compId];
          let hasSub = false;
          if (cat && cat.components && cat.components.length > 0) {
            hasSub = cat.components.some(sc => (pool.get(sc) || 0) > 0);
          }
          if (hasSub) subHeldCount++;
          compStatuses.push({ id: compId, held: false, subHeld: hasSub });
        }
      }

      const ratio = compList.length > 0 ? heldCount / compList.length : 0;
      const score = ratio * 100 + subHeldCount * 5;
      if (!bestResult || score > bestResult.score) {
        bestResult = {
          components: compStatuses,
          heldCount,
          totalCount: compList.length,
          subHeldCount,
          readyToRoll: compList.length > 0 && heldCount === compList.length,
          score,
        };
      }
    }

    return bestResult || {
      components: [],
      heldCount: 0,
      totalCount: 0,
      subHeldCount: 0,
      readyToRoll: false,
      score: 0,
    };
  }

  // =========================================================================
  // PERSISTENCE & TOAST NOTIFICATIONS
  // =========================================================================
  async function toggleAntiqueUnlocked(antiqueId) {
    const wasUnlocked = state.unlockedSet.has(antiqueId);
    if (wasUnlocked) state.unlockedSet.delete(antiqueId);
    else state.unlockedSet.add(antiqueId);

    if (bridge) {
      await bridge.updateUnlocked(Array.from(state.unlockedSet));
    }
    if (!wasUnlocked) {
      const ant = DATA.antiques[antiqueId];
      if (ant) showDiscoveryToast(ant, 'Marked as Discovered');
    }
    renderAll();
  }

  function showDiscoveryToast(antique, subtitle) {
    const container = document.getElementById('toastContainer');
    if (!container) return;
    const el = document.createElement('div');
    el.className = 'carnival-toast';
    el.innerHTML = `
      <img src="${getItemIcon(antique.id)}" alt="${escapeHtml(antique.name)}" />
      <div>
        <div class="toast-title">✦ ${escapeHtml(antique.name)} Unlocked!</div>
        <div class="toast-sub">${escapeHtml(subtitle || 'Added to your Midway Codex')}</div>
      </div>
    `;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transition = 'opacity 0.3s ease';
      setTimeout(() => el.remove(), 320);
    }, 3400);
  }

  // =========================================================================
  // RENDER: GLOBAL HEADER, GSI PILL, & ACHIEVEMENT PROGRESS
  // =========================================================================
  function getAchievementProgress() {
    let unlockedAch = 0;
    let totalAch = 0;
    for (const id of DATA.antiqueOrder) {
      const a = DATA.antiques[id];
      if (a.isAchievement) {
        totalAch++;
        if (state.unlockedSet.has(id)) unlockedAch++;
      }
    }
    return { unlockedAch, totalAch };
  }

  function renderGlobalHeader() {
    const { unlockedAch, totalAch } = getAchievementProgress();
    const pct = totalAch > 0 ? Math.round((unlockedAch / totalAch) * 100) : 0;

    document.getElementById('gpNumbers').textContent = `${unlockedAch} / ${totalAch} Discovered (${pct}%)`;
    document.getElementById('gpBarFill').style.width = `${pct}%`;
    document.getElementById('overlayAchText').textContent = `${unlockedAch} / ${totalAch}`;
    const totalHeroCount = Object.keys(DATA.heroes).length;
    const totalAntCount = DATA.antiqueOrder.length;
    const hs = document.getElementById('inputHeroSearch');
    if (hs) hs.placeholder = `Search ${totalHeroCount} Midway heroes...`;
    const tabComp = document.getElementById('tabBadgeCompendium');
    if (tabComp) tabComp.textContent = String(totalAntCount);
    const btnCompAll = document.getElementById('btnCompFilterAll');
    if (btnCompAll) btnCompAll.textContent = `All (${totalAntCount})`;

    // GSI status pill
    const dot = document.getElementById('gsiDot');
    const lbl = document.getElementById('gsiStatusLabel');
    dot.className = 'gsi-dot';

    if (state.liveGsi.connected && state.liveGsi.isSimulated) {
      dot.classList.add('sim');
      const hName = DATA.heroes[state.liveGsi.heroId]?.name || 'In Match';
      lbl.textContent = `Demo Sim · ${hName}`;
    } else if (state.liveGsi.connected) {
      dot.classList.add('live');
      const hName = DATA.heroes[state.liveGsi.heroId]?.name || 'Connected';
      lbl.textContent = `GSI Live · ${hName}`;
    } else if (!state.gsiStatus.cfgInstalled) {
      dot.classList.add('warn');
      lbl.textContent = 'Enable Dota 2 GSI (1-Click)';
    } else if (state.liveGsi.dotaProcessRunning) {
      dot.classList.add('live');
      lbl.textContent = 'Dota 2 Open · Waiting for Run';
    } else {
      lbl.textContent = `GSI Ready · Port ${state.gsiStatus.port}`;
    }

    // Window mode & Pin UI
    const root = document.getElementById('appRoot');
    root.classList.toggle('mode-overlay', state.isOverlayMode);
    root.classList.toggle('mode-companion', !state.isOverlayMode);
    document.getElementById('modeBtnLabel').textContent = state.isOverlayMode ? 'Full Codex' : 'Compact View';
    const pinBtn = document.getElementById('btnPinTop');
    if (pinBtn) {
      pinBtn.style.borderColor = state.isAlwaysOnTop ? 'var(--shop-gold-top)' : '';
      document.getElementById('pinTopLabel').textContent = state.isAlwaysOnTop ? 'Pinned' : 'Pin';
    }
  }

  // =========================================================================
  // RENDER: HERO SIDEBAR & COMPACT OVERLAY SELECTOR
  // =========================================================================
  function getHeroMissingAntiques(hero) {
    return hero.antiques.filter(aid => {
      const a = DATA.antiques[aid];
      if (!a) return false;
      if (!state.showBonusTrident && !a.isAchievement) return false;
      return !state.unlockedSet.has(aid);
    });
  }

  function renderHeroRoster() {
    const listEl = document.getElementById('heroRosterList');
    const selectEl = document.getElementById('overlayHeroSelect');
    const q = state.heroSearch.trim().toLowerCase();

    const allHeroes = Object.values(DATA.heroes).sort((a, b) => {
      // Put active GSI live hero first, otherwise sort by most remaining unlockables then alphabetically
      if (state.liveGsi.heroId === a.id) return -1;
      if (state.liveGsi.heroId === b.id) return 1;
      const remDiff = getHeroMissingAntiques(b).length - getHeroMissingAntiques(a).length;
      if (remDiff !== 0) return remDiff;
      return a.name.localeCompare(b.name);
    });

    // Populate compact overlay dropdown
    selectEl.innerHTML = allHeroes
      .map(h => {
        const rem = getHeroMissingAntiques(h).length;
        const sel = h.id === state.selectedHeroId ? 'selected' : '';
        return `<option value="${h.id}" ${sel}>${escapeHtml(h.name)} (${rem} left)</option>`;
      })
      .join('');

    const filtered = allHeroes.filter(h => {
      if (q && !h.name.toLowerCase().includes(q) && !h.id.includes(q)) return false;
      if (state.heroAttrFilter !== 'ALL' && h.attribute !== state.heroAttrFilter) return false;
      if (state.heroAtkFilter && h.attackType !== state.heroAtkFilter) return false;
      return true;
    });

    listEl.innerHTML = filtered
      .map(h => {
        const rem = getHeroMissingAntiques(h).length;
        const total = h.antiques.filter(aid => state.showBonusTrident || DATA.antiques[aid]?.isAchievement).length;
        const isActive = h.id === state.selectedHeroId;
        const isLive = state.liveGsi.connected && state.liveGsi.heroId === h.id;
        return `
          <div class="hero-row ${isActive ? 'active' : ''}" data-hero-id="${h.id}">
            <img class="hero-row-avatar" src="${getHeroPortrait(h.id)}" alt="${escapeHtml(h.name)}" />
            <div class="hero-row-meta">
              <div class="hero-row-name">${escapeHtml(h.name)} ${isLive ? '⚡' : ''}</div>
              <div class="hero-row-sub">
                <span class="attr-dot ${h.attribute}"></span>
                <span>${h.attribute} · ${h.attackType}</span>
                <span>· Pool ${total}</span>
              </div>
            </div>
            <span class="hero-rem-badge ${rem === 0 ? 'done' : ''}">
              ${rem === 0 ? '✓ Clear' : `${rem} Left`}
            </span>
          </div>
        `;
      })
      .join('');

    listEl.querySelectorAll('.hero-row').forEach(row => {
      row.addEventListener('click', () => {
        state.selectedHeroId = row.dataset.heroId;
        if (bridge) bridge.updateSettings({ lastSelectedHero: state.selectedHeroId });
        renderAll();
      });
    });
  }

  // =========================================================================
  // RENDER: ACTIVE HERO TRACKER & ANTIQUE CRAFTING CARDS
  // =========================================================================
  function renderAntiqueCard(antique, contextHero, cardScope) {
    const isUnlocked = state.unlockedSet.has(antique.id);
    const inHeroPool = contextHero ? contextHero.antiques.includes(antique.id) : true;
    const isViaSub = contextHero && inHeroPool && !contextHero.directAntiques.includes(antique.id);
    const readiness = (!isUnlocked && inHeroPool) ? analyzeAntiqueReadiness(antique) : analyzeAntiqueReadiness(antique);

    const cardClasses = ['antique-card'];
    if (isUnlocked) cardClasses.push('is-unlocked');
    else if (!inHeroPool) cardClasses.push('is-excluded');
    else if (readiness.readyToRoll) cardClasses.push('ready-to-roll');
    else if (readiness.heldCount > 0 || readiness.subHeldCount > 0) cardClasses.push('partial-held');

    let readyBannerHtml = '';
    if (!isUnlocked && inHeroPool && readiness.readyToRoll) {
      const goldNow = state.liveGsi.gold;
      let goldNote = antique.recipeCost === 0 ? 'Auto-Combines (0g Recipe)' : `${antique.recipeCost}g Recipe Scroll`;
      if (typeof goldNow === 'number' && antique.recipeCost > 0) {
        goldNote = goldNow >= antique.recipeCost
          ? `${antique.recipeCost}g Recipe · Gold Ready!`
          : `Need ${antique.recipeCost - goldNow}g more for Recipe`;
      }
      readyBannerHtml = `
        <div class="ready-banner">
          <span>✦ COMPONENTS HELD — RECIPE CAN NOW ROLL IN SHOP!</span>
          <span>${escapeHtml(goldNote)}</span>
        </div>
      `;
    }

    // Build component chips + expandable intermediate sub-recipes
    const compChips = [];
    const expandedDrawers = [];

    readiness.components.forEach((cStatus, idx) => {
      if (idx > 0) compChips.push('<span class="plus-sep">+</span>');
      const cat = DATA.itemsCatalog[cStatus.id] || { id: cStatus.id, name: cStatus.id, cost: 0, components: [] };
      const hasSub = cat.components && cat.components.length > 0;
      const expandKey = `${cardScope}:${antique.id}:${cStatus.id}`;
      const isExpanded = state.expandedSubRecipes.has(expandKey);

      const chipCls = [
        'comp-chip',
        hasSub ? 'expandable' : '',
        cStatus.held ? 'held' : (cStatus.subHeld ? 'sub-held' : ''),
      ].filter(Boolean).join(' ');

      compChips.push(`
        <span class="${chipCls}" ${hasSub ? `data-expand-key="${expandKey}" title="Click to view ${escapeHtml(cat.name)} sub-recipe"` : ''}>
          <img src="${getItemIcon(cStatus.id)}" alt="${escapeHtml(cat.name)}" />
          <span>${escapeHtml(cat.name)}</span>
          ${cat.cost ? `<span class="comp-cost">${cat.cost}g</span>` : ''}
          ${cStatus.held ? '<span class="comp-held-check">✓</span>' : ''}
          ${hasSub ? `<span class="comp-cost">${isExpanded ? '▾' : '▸'}</span>` : ''}
        </span>
      `);

      if (hasSub && isExpanded) {
        const subParts = cat.components.map(scId => {
          const scCat = DATA.itemsCatalog[scId] || { id: scId, name: scId, cost: 0 };
          return `
            <span class="comp-chip">
              <img src="${getItemIcon(scId)}" alt="${escapeHtml(scCat.name)}" />
              <span>${escapeHtml(scCat.name)}</span>
              ${scCat.cost ? `<span class="comp-cost">${scCat.cost}g</span>` : ''}
            </span>
          `;
        });
        if (cat.recipeCost > 0) {
          subParts.push(`
            <span class="comp-chip">
              <img src="${getItemIcon('item_recipe')}" alt="Recipe" />
              <span>Recipe</span>
              <span class="comp-cost">${cat.recipeCost}g</span>
            </span>
          `);
        }
        expandedDrawers.push(`
          <div class="sub-recipe-line">
            <span class="sub-recipe-label">↳ ${escapeHtml(cat.name)}:</span>
            ${subParts.join('<span class="plus-sep">+</span>')}
          </div>
        `);
      }
    });

    // Recipe scroll chip at end of chain
    if (antique.recipeCost > 0) {
      compChips.push('<span class="plus-sep">+</span>');
      compChips.push(`
        <span class="comp-chip">
          <img src="${getItemIcon('item_recipe')}" alt="Recipe" />
          <span>Recipe</span>
          <span class="comp-cost">${antique.recipeCost}g</span>
        </span>
      `);
    } else {
      compChips.push('<span class="comp-cost" style="margin-left:4px;">(No Recipe Scroll)</span>');
    }

    // Compendium hero mini-icons strip
    let heroIconsHtml = '';
    if (cardScope === 'compendium') {
      const hBtns = antique.heroes.map(hid => {
        const h = DATA.heroes[hid];
        if (!h) return '';
        return `
          <button class="hero-mini-btn" data-jump-hero="${hid}" title="${escapeHtml(h.name)} (${h.attribute} · ${h.attackType})">
            <img src="${getHeroMiniIcon(hid)}" alt="${escapeHtml(h.name)}" />
          </button>
        `;
      }).join('');
      const totalHeroCount = Object.keys(DATA.heroes).length;
      heroIconsHtml = `
        <div class="sub-recipe-drawer">
          <div class="sub-recipe-line">
            <span class="sub-recipe-label">Eligible Heroes (${antique.heroes.length}/${totalHeroCount}):</span>
          </div>
          <div class="hero-icons-strip">${hBtns}</div>
        </div>
      `;
    }

    const statsText = (antique.stats && antique.stats.length > 0)
      ? antique.stats.join(' · ')
      : antique.description;

    return `
      <article class="${cardClasses.join(' ')}" data-antique-id="${antique.id}">
        ${readyBannerHtml}
        <div class="card-top">
          <div class="antique-icon-wrap">
            <img src="${getItemIcon(antique.id)}" alt="${escapeHtml(antique.name)}" />
            ${antique.cost ? `<span class="antique-cost-tag">${antique.cost}g</span>` : ''}
          </div>
          <div class="card-title-area">
            <div class="card-title-line">
              <span class="antique-name">${escapeHtml(antique.name)}</span>
              ${antique.isAchievement
                ? '<span class="badge-tag badge-ach">Achievement</span>'
                : '<span class="badge-tag badge-bonus">Bonus</span>'}
              ${isViaSub ? '<span class="badge-tag badge-subvia">Via Treads of Ermacor</span>' : ''}
              ${!inHeroPool ? '<span class="badge-tag badge-excluded">Never Rolls on Hero</span>' : ''}
            </div>
            ${statsText ? `<div class="antique-stats-line">${escapeHtml(statsText)}</div>` : ''}
          </div>
          <button class="unlock-toggle-btn ${isUnlocked ? 'unlocked' : ''}" data-toggle-unlock="${antique.id}">
            ${isUnlocked ? '✓ Unlocked' : 'Mark Unlocked'}
          </button>
        </div>

        <div class="recipe-chain-box">
          <div class="recipe-row">${compChips.join('')}</div>
          ${expandedDrawers.length > 0 ? `<div class="sub-recipe-drawer">${expandedDrawers.join('')}</div>` : ''}
          ${heroIconsHtml}
        </div>
      </article>
    `;
  }

  function wireCardInteractions(container) {
    container.querySelectorAll('[data-toggle-unlock]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        toggleAntiqueUnlocked(btn.dataset.toggleUnlock);
      });
    });

    container.querySelectorAll('[data-expand-key]').forEach(chip => {
      chip.addEventListener('click', () => {
        const key = chip.dataset.expandKey;
        if (state.expandedSubRecipes.has(key)) state.expandedSubRecipes.delete(key);
        else state.expandedSubRecipes.add(key);
        renderAll();
      });
    });

    container.querySelectorAll('[data-jump-hero]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedHeroId = btn.dataset.jumpHero;
        state.activeTab = 'tracker';
        renderAll();
      });
    });
  }

  function renderActiveHeroTracker() {
    const hero = DATA.heroes[state.selectedHeroId] || Object.values(DATA.heroes)[0];
    if (!hero) return;

    document.getElementById('activeHeroPortrait').src = getHeroPortrait(hero.id);
    document.getElementById('activeHeroName').textContent = hero.name;

    const attrBadge = document.getElementById('activeHeroAttrBadge');
    attrBadge.textContent = `${hero.attribute} · ${hero.attackType}`;
    attrBadge.className = `attr-pill attr-${hero.attribute.toLowerCase()}`;

    const isLiveHero = state.liveGsi.connected && state.liveGsi.heroId === hero.id;
    document.getElementById('activeHeroLiveTag').classList.toggle('hidden', !isLiveHero);
    const liveHero = state.liveGsi.connected && DATA.heroes[state.liveGsi.heroId];
    const backButton = document.getElementById('btnBackToLiveHero');
    backButton.classList.toggle('hidden', !liveHero || isLiveHero);
    if (liveHero) backButton.textContent = `↺ Back to my hero (${liveHero.name})`;

    // Live inventory strip
    const invBar = document.getElementById('liveInventoryBar');
    if (isLiveHero && (state.liveGsi.gold !== null || state.liveGsi.inventory.length > 0)) {
      invBar.classList.remove('hidden');
      document.getElementById('liveGoldValue').textContent = state.liveGsi.gold ?? 0;
      const slotsHtml = (state.liveGsi.inventory || []).slice(0, 9).map(s => {
        const cat = DATA.itemsCatalog[s.name];
        const label = cat ? cat.name : s.name.replace(/^item_(dc_)?/, '');
        return `<img class="live-inv-thumb" src="${getItemIcon(s.name)}" title="${escapeHtml(label)}" onerror="this.src='../../assets/items/item_dc_unknown_antique.png'" />`;
      }).join('');
      document.getElementById('liveInvSlots').innerHTML = slotsHtml || '<span class="comp-cost">Empty inventory</span>';
    } else {
      invBar.classList.add('hidden');
    }

    // Filter Antiques for this hero
    const relevantIds = DATA.antiqueOrder.filter(id => state.showBonusTrident || DATA.antiques[id].isAchievement);
    const poolIds = relevantIds.filter(id => hero.antiques.includes(id));
    const missingPoolIds = poolIds.filter(id => !state.unlockedSet.has(id));
    const unlockedPoolIds = poolIds.filter(id => state.unlockedSet.has(id));
    const excludedIds = relevantIds.filter(id => !hero.antiques.includes(id));

    document.getElementById('heroMissingCount').textContent = String(missingPoolIds.length);
    document.getElementById('heroPoolUnlockedNum').textContent = String(unlockedPoolIds.length);
    document.getElementById('heroPoolTotalNum').textContent = String(poolIds.length);
    document.getElementById('tabBadgeRemaining').textContent = String(missingPoolIds.length);

    document.getElementById('pillCountMissing').textContent = String(missingPoolIds.length);
    document.getElementById('pillCountUnlocked').textContent = String(unlockedPoolIds.length);
    document.getElementById('pillCountAllPool').textContent = String(poolIds.length);
    document.getElementById('pillCountExcluded').textContent = String(excludedIds.length);

    let displayIds = missingPoolIds;
    if (state.trackerPoolFilter === 'unlocked') displayIds = unlockedPoolIds;
    else if (state.trackerPoolFilter === 'all_pool') displayIds = poolIds;
    else if (state.trackerPoolFilter === 'excluded') displayIds = excludedIds;

    // Sort by: unlocked last -> readyToRoll first -> highest held component ratio -> lowest gold cost -> alphabetical
    const sorted = [...displayIds].sort((aId, bId) => {
      const aU = state.unlockedSet.has(aId) ? 1 : 0;
      const bU = state.unlockedSet.has(bId) ? 1 : 0;
      if (aU !== bU) return aU - bU;

      const aAnt = DATA.antiques[aId];
      const bAnt = DATA.antiques[bId];
      const aR = analyzeAntiqueReadiness(aAnt);
      const bR = analyzeAntiqueReadiness(bAnt);
      if (aR.readyToRoll !== bR.readyToRoll) return aR.readyToRoll ? -1 : 1;
      if (bR.score !== aR.score) return bR.score - aR.score;
      if (aAnt.isAchievement !== bAnt.isAchievement) return aAnt.isAchievement ? -1 : 1;
      if ((aAnt.cost || 99999) !== (bAnt.cost || 99999)) return (aAnt.cost || 99999) - (bAnt.cost || 99999);
      return aAnt.name.localeCompare(bAnt.name);
    });

    const container = document.getElementById('trackerCardsContainer');
    if (sorted.length === 0) {
      container.innerHTML = `
        <div class="plan-card" style="grid-column: 1 / -1; text-align: center; padding: 28px;">
          <div class="gold-title lg">✦ All Antiques in ${escapeHtml(hero.name)}’s Pool Discovered!</div>
          <p class="section-desc" style="margin-top: 6px;">
            You’ve unlocked every Antique ${escapeHtml(hero.name)} can roll. Open the <strong>Optimal Run Planner</strong> tab to pick your next hero!
          </p>
        </div>
      `;
      return;
    }

    container.innerHTML = sorted
      .map(id => renderAntiqueCard(DATA.antiques[id], hero, 'tracker'))
      .join('');
    wireCardInteractions(container);
  }

  // =========================================================================
  // RENDER: OPTIMAL RUN PLANNER (Exact Dynamic Set-Cover Solver)
  // =========================================================================
  function solveMinimumHeroSets(missingIds) {
    if (missingIds.length === 0) return { minSize: 0, combos: [] };

    const missingSet = new Set(missingIds);
    const heroList = Object.values(DATA.heroes).map(h => ({
      hero: h,
      cov: h.antiques.filter(id => missingSet.has(id)),
      covSet: new Set(h.antiques.filter(id => missingSet.has(id))),
      hasTrident: h.antiques.includes('item_dc_trident'),
    })).filter(x => x.cov.length > 0);

    heroList.sort((a, b) => b.cov.length - a.cov.length);

    const popularBonus = new Set(['hoodwink', 'legion_commander', 'crystal_maiden', 'lina', 'arc_warden', 'axe', 'snapfire']);
    const scoreCombo = (entries) => {
      let s = 0;
      for (const e of entries) {
        s += e.cov.length * 3;
        if (popularBonus.has(e.hero.id)) s += 8;
        if (e.hasTrident && !state.unlockedSet.has('item_dc_trident')) s += 4;
      }
      return s;
    };

    // 1-hero check
    const c1 = heroList.filter(e => e.cov.length === missingSet.size);
    if (c1.length > 0) {
      c1.sort((a, b) => scoreCombo([b]) - scoreCombo([a]));
      return { minSize: 1, combos: c1.slice(0, 5).map(x => [x]) };
    }

    // 2-hero check
    const c2 = [];
    for (let i = 0; i < heroList.length; i++) {
      for (let j = i + 1; j < heroList.length; j++) {
        if (heroList[i].cov.length + heroList[j].cov.length < missingSet.size) continue;
        const union = new Set([...heroList[i].cov, ...heroList[j].cov]);
        if (union.size === missingSet.size) c2.push([heroList[i], heroList[j]]);
      }
    }
    if (c2.length > 0) {
      c2.sort((a, b) => scoreCombo(b) - scoreCombo(a));
      return { minSize: 2, combos: c2.slice(0, 5) };
    }

    // 3-hero check (guaranteed to cover all 21)
    const c3 = [];
    for (let i = 0; i < heroList.length; i++) {
      for (let j = i + 1; j < heroList.length; j++) {
        const u2 = new Set([...heroList[i].cov, ...heroList[j].cov]);
        for (let k = j + 1; k < heroList.length; k++) {
          if (u2.size + heroList[k].cov.length < missingSet.size) continue;
          let ok = true;
          for (const m of missingSet) {
            if (!u2.has(m) && !heroList[k].covSet.has(m)) { ok = false; break; }
          }
          if (ok) c3.push([heroList[i], heroList[j], heroList[k]]);
        }
      }
    }
    c3.sort((a, b) => scoreCombo(b) - scoreCombo(a));
    return { minSize: 3, combos: c3.slice(0, 5) };
  }

  function renderPlanner() {
    const missingAch = DATA.antiqueOrder.filter(id => DATA.antiques[id].isAchievement && !state.unlockedSet.has(id));
    const { minSize, combos } = solveMinimumHeroSets(missingAch);

    document.getElementById('plannerMinHeroesNum').textContent = String(minSize);
    document.getElementById('tabBadgeRuns').textContent = minSize === 0 ? 'Done!' : `${minSize} Hero${minSize > 1 ? 'es' : ''}`;

    const sub = document.getElementById('plannerSubtitle');
    const container = document.getElementById('plannerRecommendations');

    const totalAch = DATA.achievementTarget || DATA.antiqueOrder.filter(id => DATA.antiques[id].isAchievement).length;
    if (missingAch.length === 0) {
      sub.textContent = `Congratulations! All ${totalAch} Achievement Antiques have been discovered.`;
      container.innerHTML = `
        <div class="plan-card recommended">
          <div class="gold-title lg">✦ Master of the Midway — ${totalAch} / ${totalAch} Antiques Unlocked!</div>
          <p class="section-desc">Every single Antique in Dark Carnival Act II has been discovered!</p>
        </div>
      `;
      return;
    }

    sub.textContent = `You have ${missingAch.length} of ${totalAch} Achievement Antiques remaining. Every lineup below covers 100% of your missing items in the fewest possible heroes (${minSize}).`;

    container.innerHTML = combos.map((combo, idx) => {
      // Partition missingAch cleanly across the heroes in the combo so each item is assigned once
      const remaining = new Set(missingAch);
      const assignments = combo.map(entry => {
        // Assign items exclusive to this hero in the combo first, then balance
        const otherSets = combo.filter(o => o !== entry).map(o => o.covSet);
        const exclusive = entry.cov.filter(id => remaining.has(id) && otherSets.every(s => !s.has(id)));
        exclusive.forEach(id => remaining.delete(id));
        return { hero: entry.hero, items: [...exclusive] };
      });
      for (const id of Array.from(remaining)) {
        // Assign shared items to the hero in the combo with fewest assigned items so far
        const eligible = assignments.filter(a => a.hero.antiques.includes(id));
        eligible.sort((a, b) => a.items.length - b.items.length);
        if (eligible[0]) {
          eligible[0].items.push(id);
          remaining.delete(id);
        }
      }

      const heroNames = combo.map(c => c.hero.name).join('  +  ');
      const coversTrident = combo.some(c => c.hero.antiques.includes('item_dc_trident'));

      const stepsHtml = assignments.map(asg => {
        const miniItems = asg.items.map(aid => {
          const ant = DATA.antiques[aid];
          return `
            <span class="plan-mini-item">
              <img src="${getItemIcon(aid)}" alt="${escapeHtml(ant.name)}" />
              <span>${escapeHtml(ant.name)}</span>
            </span>
          `;
        }).join('');

        return `
          <div class="plan-hero-step">
            <div class="plan-step-head">
              <div class="plan-step-hero">
                <img src="${getHeroPortrait(asg.hero.id)}" alt="${escapeHtml(asg.hero.name)}" />
                <div>
                  <div class="hero-row-name">${escapeHtml(asg.hero.name)}</div>
                  <div class="hero-row-sub">${asg.hero.attribute} · ${asg.hero.attackType} · Target ${asg.items.length}</div>
                </div>
              </div>
              <button class="carnival-btn sm" data-plan-pick="${asg.hero.id}">Load Hero →</button>
            </div>
            <div class="plan-step-items">${miniItems}</div>
          </div>
        `;
      }).join('');

      return `
        <div class="plan-card ${idx === 0 ? 'recommended' : ''}">
          <div class="plan-card-header">
            <div class="plan-card-title">
              ${idx === 0 ? '★ Recommended Route: ' : `Option ${idx + 1}: `} ${escapeHtml(heroNames)}
            </div>
            <div style="display:flex; gap:6px;">
              <span class="badge-tag badge-ach">Covers All ${missingAch.length} Missing</span>
              ${coversTrident ? '<span class="badge-tag badge-bonus">+ Bonus Trident</span>' : ''}
            </div>
          </div>
          <div class="plan-steps-grid">${stepsHtml}</div>
        </div>
      `;
    }).join('');

    container.querySelectorAll('[data-plan-pick]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.selectedHeroId = btn.dataset.planPick;
        state.activeTab = 'tracker';
        renderAll();
      });
    });
  }

  // =========================================================================
  // RENDER: MASTER COMPENDIUM
  // =========================================================================
  function renderCompendium() {
    const q = state.compendiumSearch.trim().toLowerCase();
    const filtered = DATA.antiqueOrder.map(id => DATA.antiques[id]).filter(ant => {
      if (state.compendiumFilter === 'ach_missing' && (!ant.isAchievement || state.unlockedSet.has(ant.id))) return false;
      if (state.compendiumFilter === 'unlocked' && !state.unlockedSet.has(ant.id)) return false;
      if (q) {
        const inName = ant.name.toLowerCase().includes(q);
        const inComps = (ant.components || []).some(cid => (DATA.itemsCatalog[cid]?.name || cid).toLowerCase().includes(q));
        const inHeroes = (ant.heroes || []).some(hid => (DATA.heroes[hid]?.name || hid).toLowerCase().includes(q));
        if (!inName && !inComps && !inHeroes) return false;
      }
      return true;
    });

    const grid = document.getElementById('compendiumGrid');
    grid.innerHTML = filtered.map(ant => renderAntiqueCard(ant, null, 'compendium')).join('');
    wireCardInteractions(grid);
  }

  // =========================================================================
  // RENDER: SETTINGS MODAL & Tabs
  // =========================================================================
  function renderTabs() {
    document.querySelectorAll('.nav-tab').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.tab === state.activeTab);
    });
    document.getElementById('viewTracker').classList.toggle('active', state.activeTab === 'tracker');
    document.getElementById('viewPlanner').classList.toggle('active', state.activeTab === 'planner');
    document.getElementById('viewCompendium').classList.toggle('active', state.activeTab === 'compendium');
  }

  function renderSettingsModal() {
    const badge = document.getElementById('modalGsiBadge');
    const pathEl = document.getElementById('modalDotaPath');
    pathEl.textContent = state.gsiStatus.dotaPath
      ? `${state.gsiStatus.dotaPath}\\cfg\\gamestate_integration\\gamestate_integration_midway_codex.cfg`
      : 'Dota 2 folder not detected automatically';

    if (state.gsiStatus.cfgInstalled) {
      badge.textContent = '✓ GSI Config Installed';
      badge.className = 'status-tag ok';
    } else {
      badge.textContent = 'Not Installed Yet';
      badge.className = 'status-tag';
    }
    document.getElementById('chkAutoUnlockGsi').checked = Boolean(state.autoUnlockFromGsi);
    const chkStart = document.getElementById('chkStartWithDota');
    const chkClose = document.getElementById('chkCloseWithDota');
    const lifeStatus = document.getElementById('dotaLifecycleStatus');
    if (chkStart) chkStart.checked = Boolean(state.startWithDota);
    if (chkClose) chkClose.checked = Boolean(state.closeWithDota);
    if (lifeStatus) {
      if (state.startWithDota && state.loginItemStatus?.openAtLogin) {
        lifeStatus.textContent = '✓ Background Dota 2 watcher active — Codex stays closed until dota2.exe launches and quits when Dota 2 closes.';
      } else if (state.startWithDota) {
        lifeStatus.textContent = 'Auto-start enabled (watcher registration pending or unsupported).';
      } else {
        lifeStatus.textContent = 'Auto-start disabled. Codex will only run when launched manually.';
      }
    }
  }

  function renderAll() {
    renderGlobalHeader();
    renderTabs();
    renderHeroRoster();
    renderActiveHeroTracker();
    if (state.activeTab === 'planner') renderPlanner();
    else {
      // Keep planner badge count fresh even when on Tracker tab
      const missingAch = DATA.antiqueOrder.filter(id => DATA.antiques[id].isAchievement && !state.unlockedSet.has(id));
      const { minSize } = solveMinimumHeroSets(missingAch);
      document.getElementById('tabBadgeRuns').textContent = minSize === 0 ? 'Done!' : `${minSize} Hero${minSize > 1 ? 'es' : ''}`;
    }
    if (state.activeTab === 'compendium') renderCompendium();
    renderSettingsModal();
  }

  // =========================================================================
  // VAC-SAFE LIVE SHOP SCANNER WATCHLIST & CONTROLS
  // =========================================================================
  function buildShopWatchlistForActiveHero() {
    const hero = DATA.heroes[state.selectedHeroId];
    if (!hero) return [];

    const invCounts = buildInventoryCounts();
    const watchMap = new Map(); // itemId -> { itemId, itemName, iconUrl, forAntiques: Set, isRecipeScroll, isReadyAntique }

    const addWatch = (itemId, antiqueName, opts = {}) => {
      const cat = DATA.itemsCatalog[itemId];
      if (!watchMap.has(itemId)) {
        watchMap.set(itemId, {
          itemId,
          itemName: cat ? cat.name : itemId,
          iconUrl: getItemIcon(itemId),
          forAntiques: new Set(),
          isRecipeScroll: Boolean(opts.isRecipeScroll),
          isReadyAntique: Boolean(opts.isReadyAntique),
        });
      }
      const entry = watchMap.get(itemId);
      entry.forAntiques.add(antiqueName);
      if (opts.isRecipeScroll) entry.isRecipeScroll = true;
      if (opts.isReadyAntique) entry.isReadyAntique = true;
    };

    const targetIds = hero.antiques.filter(aid => {
      const a = DATA.antiques[aid];
      if (!a) return false;
      if (!state.showBonusTrident && !a.isAchievement) return false;
      return !state.unlockedSet.has(aid);
    });

    for (const aid of targetIds) {
      const ant = DATA.antiques[aid];
      const readiness = analyzeAntiqueReadiness(ant);

      // Watch the final Antique icon itself (if offered directly / ready to craft)
      addWatch(aid, ant.name, { isReadyAntique: readiness.readyToRoll });

      // If all components are held & it needs a recipe scroll, watch the Recipe Scroll too!
      if (readiness.readyToRoll && ant.recipeCost > 0) {
        addWatch('item_recipe', `${ant.name} Recipe`, { isRecipeScroll: true, isReadyAntique: true });
      }

      // Watch every un-held prerequisite component (and intermediate sub-components!)
      for (const cs of readiness.components) {
        if (cs.held) continue;
        addWatch(cs.id, ant.name);

        // If this component is an intermediate Antique (e.g. Keen Optic, Fairy's Trinket, Enchanted Quiver),
        // also watch its un-held sub-components so you know to buy them in the shop!
        const cat = DATA.itemsCatalog[cs.id];
        if (cat && cat.components && cat.components.length > 0) {
          for (const subId of cat.components) {
            if ((invCounts.get(subId) || 0) > 0) continue;
            addWatch(subId, `${ant.name} (${cat.name})`);
          }
        }
      }
    }

    return Array.from(watchMap.values()).map(w => ({
      ...w,
      forAntiques: Array.from(w.forAntiques),
    }));
  }

  function renderScannerHits(hits) {
    state.scannerHits = hits || [];
    const bar = document.getElementById('scannerHitsBar');
    const list = document.getElementById('scannerHitsList');
    if (!bar || !list) return;

    if (!hits || hits.length === 0) {
      bar.classList.add('hidden');
      list.innerHTML = '';
      return;
    }

    bar.classList.remove('hidden');
    list.innerHTML = hits.map(h => {
      const targetStr = (h.forAntiques || []).slice(0, 2).join(', ');
      return `
        <span class="scanner-hit-chip">
          <img src="${getItemIcon(h.itemId)}" alt="${escapeHtml(h.itemName)}" />
          <strong>${escapeHtml(h.itemName)}</strong>
          <span>→ ${escapeHtml(targetStr)}</span>
        </span>
      `;
    }).join('');
  }

  async function refreshScannerDisplays() {
    if (!bridge?.getScannerDisplays) return;
    const displays = await bridge.getScannerDisplays();
    state.scannerDisplays = displays || [];
    const sel = document.getElementById('selectScannerDisplay');
    if (!sel) return;
    if (!state.scannerDisplayId && displays.length > 0) {
      const prim = displays.find(d => d.isPrimary) || displays[0];
      state.scannerDisplayId = prim.id;
    }
    sel.innerHTML = displays.map(d => {
      const selected = String(d.id) === String(state.scannerDisplayId) ? 'selected' : '';
      return `<option value="${d.id}" ${selected}>${escapeHtml(d.label)}</option>`;
    }).join('');
  }

  async function toggleShopScannerRunning(forceState) {
    if (!shopScanner || !bridge) return;
    const nextRun = typeof forceState === 'boolean' ? forceState : !state.scannerRunning;
    const btnMain = document.getElementById('btnScannerStartStop');
    const topBtn = document.getElementById('btnShopScanner');
    const statsEl = document.getElementById('scannerStatsText');

    if (!nextRun) {
      shopScanner.stop();
      state.scannerRunning = false;
      await bridge.setScannerOverlay({ enabled: false });
      renderScannerHits([]);
      if (btnMain) btnMain.textContent = '◎ Start Shop Highlights';
      if (topBtn) topBtn.classList.remove('scanning');
      if (statsEl) statsEl.textContent = 'Stopped · Click Start when playing in Borderless Window';
      return;
    }

    await refreshScannerDisplays();
    const disp = state.scannerDisplays.find(d => String(d.id) === String(state.scannerDisplayId)) || state.scannerDisplays[0];
    if (!disp || !disp.sourceId) {
      if (statsEl) statsEl.textContent = 'Could not access screen capture source on this display.';
      return;
    }

    try {
      await bridge.setScannerOverlay({ enabled: true, displayId: disp.id });
      shopScanner.getWatchlist = buildShopWatchlistForActiveHero;
      shopScanner.onMatches = (hits) => {
        bridge.pushScannerHits(hits);
        renderScannerHits(hits);
      };
      shopScanner.onStats = ({ elapsedMs, watchedCount, hitCount }) => {
        if (statsEl && state.scannerRunning) {
          statsEl.textContent = `Live Scanning ${watchedCount} needed items (${elapsedMs}ms) · ${hitCount} in shop`;
        }
      };

      await shopScanner.start(disp.sourceId, disp.bounds, { threshold: state.scannerThreshold });
      state.scannerRunning = true;
      if (btnMain) btnMain.textContent = '■ Stop Shop Highlights';
      if (topBtn) topBtn.classList.add('scanning');
    } catch (err) {
      console.error('Failed to start Shop Scanner:', err);
      if (statsEl) statsEl.textContent = `Screen capture failed: ${err.message}`;
      await bridge.setScannerOverlay({ enabled: false });
    }
  }

  // =========================================================================
  // CONFERENCE / SHOWCASE LIVE GSI SIMULATOR
  // =========================================================================
  function pickSimTarget() {
    const hero = DATA.heroes[state.selectedHeroId] || DATA.heroes.hoodwink;
    const missingWithComps = hero.antiques
      .map(id => DATA.antiques[id])
      .filter(a => a && !state.unlockedSet.has(a.id) && a.components && a.components.length >= 2);
    const fallback = hero.antiques.map(id => DATA.antiques[id]).filter(a => a && a.components && a.components.length >= 1);
    const target = missingWithComps[0] || fallback[0] || DATA.antiques.item_dc_ballista;
    return { hero, target };
  }

  async function sendSimStage(stageNum) {
    if (stageNum === 1 || !state.simPick) state.simPick = pickSimTarget();
    const { hero, target } = state.simPick;
    const comps = target.components || [];
    const stageText = document.getElementById('simStageText');

    if (stageNum === 1) {
      stageText.textContent = `Stage 1/4: Picked ${hero.name} (${hero.npcName}_dc) in Midway of Madness — 850g`;
      await bridge.simulatePayload({
        map: { name: 'dark_carnival', customgamename: 'dark_carnival', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
        player: { gold: 850 },
        hero: { name: `${hero.npcName}_dc`, level: 3 },
        items: { slot0: { name: 'item_boots' } },
      });
    } else if (stageNum === 2) {
      const firstComp = comps[0];
      const cName = DATA.itemsCatalog[firstComp]?.name || firstComp;
      stageText.textContent = `Stage 2/4: Bought ${cName} (1/${comps.length} prerequisite components held)`;
      await bridge.simulatePayload({
        map: { name: 'dark_carnival', customgamename: 'dark_carnival', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
        player: { gold: 1650 },
        hero: { name: `${hero.npcName}_dc`, level: 9 },
        items: { slot0: { name: 'item_boots' }, slot1: { name: firstComp } },
      });
    } else if (stageNum === 3) {
      const itemsObj = { slot0: { name: 'item_boots' } };
      comps.forEach((cid, i) => { itemsObj[`slot${i + 1}`] = { name: cid }; });
      stageText.textContent = `Stage 3/4: Holding all ${target.name} components — "${target.name}" lights up READY TO ROLL!`;
      await bridge.simulatePayload({
        map: { name: 'dark_carnival', customgamename: 'dark_carnival', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
        player: { gold: Math.max(2400, (target.recipeCost || 0) + 450) },
        hero: { name: `${hero.npcName}_dc`, level: 15 },
        items: itemsObj,
      });
    } else if (stageNum === 4) {
      stageText.textContent = `Stage 4/4: Crafted ${target.name}! Auto-detected & unlocked in your Codex!`;
      await bridge.simulatePayload({
        map: { name: 'dark_carnival', customgamename: 'dark_carnival', game_state: 'DOTA_GAMERULES_STATE_GAME_IN_PROGRESS' },
        player: { gold: 620 },
        hero: { name: `${hero.npcName}_dc`, level: 16 },
        items: { slot0: { name: 'item_boots' }, slot1: { name: target.id } },
      });
    }
  }

  function stopAutoSim() {
    if (state.simTimer) {
      clearInterval(state.simTimer);
      state.simTimer = null;
    }
    const btn = document.getElementById('btnSimAutoPlay');
    if (btn) btn.textContent = '▶ Auto-Play Run';
  }

  // =========================================================================
  // INITIALIZATION & EVENT LISTENERS
  // =========================================================================
  function applyLiveGsi(liveGsi) {
    const previous = state.liveGsi;
    state.liveGsi = liveGsi;
    // Repeated inventory updates should preserve the hero being browsed.
    if (liveGsi.connected && DATA.heroes[liveGsi.heroId] &&
        (!previous.connected || previous.heroId !== liveGsi.heroId || previous.isSimulated !== liveGsi.isSimulated)) {
      state.selectedHeroId = liveGsi.heroId;
    }
  }

  async function init() {
    if (bridge) {
      const initData = await bridge.getInitState();
      state.unlockedSet = new Set(initData.persistedState.unlockedAntiques || []);
      state.autoUnlockFromGsi = initData.persistedState.autoUnlockFromGsi !== false;
      state.startWithDota = initData.persistedState.startWithDota !== false;
      state.closeWithDota = initData.persistedState.closeWithDota !== false;
      state.loginItemStatus = initData.loginItemStatus || { supported: false, openAtLogin: false };
      state.overlayOpacity = initData.persistedState.overlayOpacity || 0.94;
      state.selectedHeroId = initData.persistedState.lastSelectedHero || 'hoodwink';
      state.gsiStatus = initData.gsiStatus;
      applyLiveGsi(initData.liveGsi);
      state.isOverlayMode = initData.windowState.isOverlayMode;
      state.isAlwaysOnTop = Boolean(initData.windowState.isAlwaysOnTop);

      bridge.onGsiUpdate(({ liveGsi, newlyUnlocked, unlockedAntiques }) => {
        applyLiveGsi(liveGsi);
        state.unlockedSet = new Set(unlockedAntiques || []);
        if (Array.isArray(newlyUnlocked)) {
          for (const id of newlyUnlocked) {
            if (DATA.antiques[id]) {
              showDiscoveryToast(DATA.antiques[id], 'Crafted in Dota 2 — Auto-Unlocked via GSI!');
            }
          }
        }
        renderAll();
      });

      bridge.onProcessUpdate(({ dotaProcessRunning, connected }) => {
        state.liveGsi.dotaProcessRunning = dotaProcessRunning;
        state.liveGsi.connected = connected;
        renderAll();
      });

      bridge.onModeChanged(({ isOverlayMode, isClickThrough }) => {
        state.isOverlayMode = isOverlayMode;
        state.isClickThrough = isClickThrough;
        if (isOverlayMode) state.activeTab = 'tracker';
        renderAll();
      });

      bridge.onClickThroughChanged(({ isClickThrough }) => {
        state.isClickThrough = isClickThrough;
        renderGlobalHeader();
      });

      bridge.onSettingsUpdated?.(({ persistedState, loginItemStatus }) => {
        if (persistedState) {
          state.startWithDota = persistedState.startWithDota !== false;
          state.closeWithDota = persistedState.closeWithDota !== false;
          state.autoUnlockFromGsi = persistedState.autoUnlockFromGsi !== false;
        }
        if (loginItemStatus) state.loginItemStatus = loginItemStatus;
        renderSettingsModal();
      });
    }

    // Window buttons
    document.getElementById('btnMin').addEventListener('click', () => bridge?.minimize());
    document.getElementById('btnMax').addEventListener('click', () => bridge?.maximizeToggle());
    document.getElementById('btnClose').addEventListener('click', () => bridge?.close());

    document.getElementById('btnToggleOverlay').addEventListener('click', async () => {
      if (bridge) {
        await bridge.setWindowMode(!state.isOverlayMode);
      } else {
        state.isOverlayMode = !state.isOverlayMode;
        renderAll();
      }
    });

    document.getElementById('btnPinTop')?.addEventListener('click', async () => {
      state.isAlwaysOnTop = !state.isAlwaysOnTop;
      if (bridge) await bridge.setAlwaysOnTop(state.isAlwaysOnTop);
      renderGlobalHeader();
    });

    // Tabs
    document.querySelectorAll('.nav-tab').forEach(tab => {
      tab.addEventListener('click', () => {
        state.activeTab = tab.dataset.tab;
        renderAll();
      });
    });

    // Hero Sidebar Filters
    document.getElementById('inputHeroSearch').addEventListener('input', (e) => {
      state.heroSearch = e.target.value;
      renderHeroRoster();
    });

    document.querySelectorAll('#heroAttrFilters .filter-chip[data-attr]').forEach(btn => {
      btn.addEventListener('click', () => {
        state.heroAttrFilter = btn.dataset.attr;
        document.querySelectorAll('#heroAttrFilters .filter-chip[data-attr]').forEach(b => {
          b.classList.toggle('active', b.dataset.attr === state.heroAttrFilter);
        });
        renderHeroRoster();
      });
    });

    document.querySelectorAll('#heroAttrFilters .filter-chip[data-atk]').forEach(btn => {
      btn.addEventListener('click', () => {
        const atk = btn.dataset.atk;
        state.heroAtkFilter = state.heroAtkFilter === atk ? null : atk;
        document.querySelectorAll('#heroAttrFilters .filter-chip[data-atk]').forEach(b => {
          b.classList.toggle('active', b.dataset.atk === state.heroAtkFilter);
        });
        renderHeroRoster();
      });
    });

    document.getElementById('btnBackToLiveHero').addEventListener('click', () => {
      state.selectedHeroId = state.liveGsi.heroId;
      renderAll();
    });

    document.getElementById('overlayHeroSelect').addEventListener('change', (e) => {
      state.selectedHeroId = e.target.value;
      bridge?.updateSettings({ lastSelectedHero: state.selectedHeroId });
      renderAll();
    });

    // Tracker Pool Filter Pills
    document.querySelectorAll('#trackerFilterPills .pool-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        state.trackerPoolFilter = btn.dataset.filter;
        document.querySelectorAll('#trackerFilterPills .pool-pill').forEach(b => {
          b.classList.toggle('active', b.dataset.filter === state.trackerPoolFilter);
        });
        renderActiveHeroTracker();
      });
    });

    document.getElementById('chkShowBonus').addEventListener('change', (e) => {
      state.showBonusTrident = e.target.checked;
      renderAll();
    });

    // Compendium Controls
    document.getElementById('inputCompendiumSearch').addEventListener('input', (e) => {
      state.compendiumSearch = e.target.value;
      renderCompendium();
    });

    document.querySelectorAll('#compendiumFilterPills .pool-pill').forEach(btn => {
      btn.addEventListener('click', () => {
        state.compendiumFilter = btn.dataset.cfilter;
        document.querySelectorAll('#compendiumFilterPills .pool-pill').forEach(b => {
          b.classList.toggle('active', b.dataset.cfilter === state.compendiumFilter);
        });
        renderCompendium();
      });
    });

    document.getElementById('btnExportProgress').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({
        exportedAt: new Date().toISOString(),
        unlockedAntiques: Array.from(state.unlockedSet),
      }, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'midway-antique-codex-progress.json';
      a.click();
      URL.revokeObjectURL(url);
    });

    const fileInput = document.getElementById('hiddenFileInput');
    document.getElementById('btnImportProgress').addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file) return;
      try {
        const txt = await file.text();
        const parsed = JSON.parse(txt);
        if (Array.isArray(parsed.unlockedAntiques)) {
          state.unlockedSet = new Set(parsed.unlockedAntiques.filter(id => DATA.antiques[id]));
          await bridge?.updateUnlocked(Array.from(state.unlockedSet));
          renderAll();
        }
      } catch (_) {}
      fileInput.value = '';
    });

    document.getElementById('btnResetProgress').addEventListener('click', async () => {
      if (state.unlockedSet.size === 0) return;
      if (window.confirm('Reset all unlocked Antiques back to 0 / 21?')) {
        state.unlockedSet.clear();
        await bridge?.updateUnlocked([]);
        renderAll();
      }
    });

    // Settings & GSI Modal
    const modal = document.getElementById('settingsModal');
    const openSettings = async () => {
      if (bridge) state.gsiStatus = await bridge.getGsiStatus();
      renderSettingsModal();
      modal.classList.remove('hidden');
    };
    document.getElementById('btnSettings').addEventListener('click', openSettings);
    document.getElementById('btnGsiStatus').addEventListener('click', openSettings);
    document.getElementById('btnCloseModal').addEventListener('click', () => modal.classList.add('hidden'));
    modal.addEventListener('click', (e) => {
      if (e.target === modal) modal.classList.add('hidden');
    });

    document.getElementById('btnInstallGsi').addEventListener('click', async () => {
      if (!bridge) return;
      const res = await bridge.installGsiConfig();
      const fb = document.getElementById('gsiActionFeedback');
      if (res.ok) {
        state.gsiStatus = res.status;
        fb.textContent = '✓ Installed gamestate_integration_midway_codex.cfg! Start or restart Dota 2 to stream live match data.';
        renderAll();
      } else {
        fb.textContent = `Could not write config: ${res.error}`;
      }
    });

    document.getElementById('btnRemoveGsi').addEventListener('click', async () => {
      if (!bridge) return;
      const res = await bridge.removeGsiConfig();
      if (res.ok) {
        state.gsiStatus = res.status;
        document.getElementById('gsiActionFeedback').textContent = 'Removed GSI config file.';
        renderAll();
      }
    });

    document.getElementById('btnShowGsiFolder').addEventListener('click', () => {
      const p = state.gsiStatus.cfgPath || state.gsiStatus.dotaPath;
      if (p) bridge?.showInFolder(p);
    });

    document.getElementById('chkAutoUnlockGsi').addEventListener('change', (e) => {
      state.autoUnlockFromGsi = e.target.checked;
      bridge?.updateSettings({ autoUnlockFromGsi: state.autoUnlockFromGsi });
    });

    document.getElementById('chkStartWithDota')?.addEventListener('change', async (e) => {
      state.startWithDota = e.target.checked;
      const res = await bridge?.updateSettings({ startWithDota: state.startWithDota });
      if (res?.loginItemStatus) state.loginItemStatus = res.loginItemStatus;
      renderSettingsModal();
    });

    document.getElementById('chkCloseWithDota')?.addEventListener('change', async (e) => {
      state.closeWithDota = e.target.checked;
      const res = await bridge?.updateSettings({ closeWithDota: state.closeWithDota });
      if (res?.loginItemStatus) state.loginItemStatus = res.loginItemStatus;
      renderSettingsModal();
    });

    // VAC-Safe Live Shop Scanner UI Events
    const scannerDrawer = document.getElementById('scannerDrawer');
    const btnShopScanner = document.getElementById('btnShopScanner');
    btnShopScanner?.addEventListener('click', async () => {
      state.scannerOpen = !state.scannerOpen;
      scannerDrawer.classList.toggle('hidden', !state.scannerOpen);
      btnShopScanner.classList.toggle('active', state.scannerOpen);
      if (state.scannerOpen) await refreshScannerDisplays();
    });

    document.getElementById('selectScannerDisplay')?.addEventListener('change', async (e) => {
      state.scannerDisplayId = e.target.value;
      if (state.scannerRunning) {
        await toggleShopScannerRunning(false);
        await toggleShopScannerRunning(true);
      }
    });

    document.getElementById('selectScannerSens')?.addEventListener('change', (e) => {
      state.scannerThreshold = Number(e.target.value);
      shopScanner?.setThreshold(state.scannerThreshold);
    });

    document.getElementById('btnScannerStartStop')?.addEventListener('click', () => {
      toggleShopScannerRunning();
    });

    document.getElementById('btnScannerTest')?.addEventListener('click', async () => {
      if (!bridge) return;
      await refreshScannerDisplays();
      const disp = state.scannerDisplays.find(d => String(d.id) === String(state.scannerDisplayId)) || state.scannerDisplays[0];
      const wasRunning = state.scannerRunning;
      await bridge.setScannerOverlay({ enabled: true, displayId: disp?.id });
      const sampleHits = [
        {
          itemId: 'item_mystic_staff',
          itemName: 'Mystic Staff',
          forAntiques: ['Timeless Relic', 'Wand of the Brine'],
          isReadyAntique: false,
          isRecipeScroll: false,
          nx: 0.34, ny: 0.34, nw: 0.042, nh: 0.054,
        },
        {
          itemId: 'item_recipe',
          itemName: 'Ballista Recipe',
          forAntiques: ['Ballista'],
          isReadyAntique: true,
          isRecipeScroll: true,
          nx: 0.56, ny: 0.68, nw: 0.032, nh: 0.040,
        },
      ];
      setTimeout(() => {
        bridge.pushScannerHits(sampleHits);
        renderScannerHits(sampleHits);
      }, 250);
      setTimeout(async () => {
        if (!wasRunning) {
          bridge.pushScannerHits([]);
          renderScannerHits([]);
          await bridge.setScannerOverlay({ enabled: false });
        }
      }, 3600);
    });

    // Demo Simulator Drawer
    const simDrawer = document.getElementById('simDrawer');
    const btnDemoSim = document.getElementById('btnDemoSim');
    btnDemoSim.addEventListener('click', () => {
      state.simOpen = !state.simOpen;
      simDrawer.classList.toggle('hidden', !state.simOpen);
      btnDemoSim.classList.toggle('active', state.simOpen);
    });

    document.getElementById('btnSimStepPick').addEventListener('click', () => { stopAutoSim(); sendSimStage(1); });
    document.getElementById('btnSimStepPartial').addEventListener('click', () => { stopAutoSim(); sendSimStage(2); });
    document.getElementById('btnSimStepReady').addEventListener('click', () => { stopAutoSim(); sendSimStage(3); });
    document.getElementById('btnSimStepCraft').addEventListener('click', () => { stopAutoSim(); sendSimStage(4); });
    document.getElementById('btnSimStop').addEventListener('click', async () => {
      stopAutoSim();
      await bridge?.clearSimulation();
      state.simPick = null;
      state.simOpen = false;
      simDrawer.classList.add('hidden');
      btnDemoSim.classList.remove('active');
      renderAll();
    });

    document.getElementById('btnSimAutoPlay').addEventListener('click', () => {
      if (state.simTimer) {
        stopAutoSim();
        return;
      }
      state.activeTab = 'tracker';
      state.trackerPoolFilter = 'missing';
      document.querySelectorAll('#trackerFilterPills .pool-pill').forEach(b => {
        b.classList.toggle('active', b.dataset.filter === 'missing');
      });
      let step = 1;
      document.getElementById('btnSimAutoPlay').textContent = '⏸ Pause Sim';
      sendSimStage(step);
      state.simTimer = setInterval(() => {
        step++;
        if (step <= 4) {
          sendSimStage(step);
        } else {
          stopAutoSim();
        }
      }, 2200);
    });

    renderAll();
  }

  document.addEventListener('DOMContentLoaded', init);
})();
