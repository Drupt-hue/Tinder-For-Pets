const state = {
  users: [],
  activeUserId: 1,
  deck: [],
  matches: [],
  likes: [],
  activeMatchId: null,
  providers: [],
  activeProviderId: 1,
  breeds: [],
  dbmsOverview: null,
};

const $ = (sel) => document.querySelector(sel);

async function api(url, options = {}) {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json' },
    ...options,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || 'Request failed');
  return data;
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  $('#toast-container').appendChild(el);
  setTimeout(() => el.remove(), 3200);
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatAge(months) {
  if (months < 12) return `${months} mo${months === 1 ? '' : 's'}`;
  const yrs = Math.floor(months / 12);
  const rem = months % 12;
  return rem ? `${yrs} yr${yrs > 1 ? 's' : ''} ${rem} mo` : `${yrs} yr${yrs > 1 ? 's' : ''}`;
}

function openModal(html) {
  $('#modal-body').innerHTML = html;
  $('#modal-backdrop').classList.remove('hidden');
}

function closeModal() {
  $('#modal-backdrop').classList.add('hidden');
  $('#modal-body').innerHTML = '';
}

function activeUser() {
  return state.users.find((u) => u.user_id === state.activeUserId);
}

// ============================================================================
// Initialization & Navigation
// ============================================================================
async function init() {
  bindEvents();
  const [users, providers, breeds] = await Promise.all([
    api('/api/users'),
    api('/api/providers'),
    api('/api/breeds'),
  ]);
  state.users = users;
  state.providers = providers;
  state.breeds = breeds;

  const userSelect = $('#active-user-select');
  userSelect.innerHTML = users
    .map((u) => `<option value="${u.user_id}">${escapeHtml(u.full_name)} (${escapeHtml(u.city)})</option>`)
    .join('');
  state.activeUserId = users[0]?.user_id || 1;
  userSelect.value = String(state.activeUserId);

  const provSelect = $('#active-provider-select');
  provSelect.innerHTML = providers
    .map((p) => `<option value="${p.provider_id}">${escapeHtml(p.organization_name)} (${escapeHtml(p.city)})</option>`)
    .join('');
  state.activeProviderId = providers[0]?.provider_id || 1;
  provSelect.value = String(state.activeProviderId);

  await refreshAllForUser();
  await loadDbmsOverview();
}

async function refreshAllForUser() {
  renderUserPrefSummary();
  await Promise.all([loadDeck(), loadMatchesAndLikes(), loadApplicationsAndAdoptions()]);
}

function switchTab(tabName) {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.tab === tabName);
  });
  document.querySelectorAll('.tab-panel').forEach((panel) => {
    panel.classList.toggle('active', panel.id === `tab-${tabName}`);
  });
  if (tabName === 'shelter') loadProviderDashboard();
  if (tabName === 'dbms') loadDbmsOverview();
  if (tabName === 'applications') loadApplicationsAndAdoptions();
  if (tabName === 'matches') loadMatchesAndLikes();
}

function bindEvents() {
  document.querySelectorAll('.nav-tab').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('#active-user-select').addEventListener('change', async (e) => {
    state.activeUserId = Number(e.target.value);
    state.activeMatchId = null;
    await refreshAllForUser();
  });

  $('#active-provider-select').addEventListener('change', (e) => {
    state.activeProviderId = Number(e.target.value);
    loadProviderDashboard();
  });

  ['#filter-species', '#filter-size', '#filter-energy', '#filter-household'].forEach((sel) => {
    $(sel).addEventListener('change', loadDeck);
  });

  $('#btn-pass').addEventListener('click', () => handleSwipeButton('pass'));
  $('#btn-like').addEventListener('click', () => handleSwipeButton('like'));
  $('#btn-super').addEventListener('click', openSuperLikeModal);
  $('#btn-edit-prefs').addEventListener('click', openEditPreferencesModal);
  $('#btn-open-add-pet').addEventListener('click', openAddPetModal);
  $('#btn-run-sql').addEventListener('click', runCustomSql);
  $('#btn-reset-db').addEventListener('click', resetDemoDb);

  $('#modal-close').addEventListener('click', closeModal);
  $('#modal-backdrop').addEventListener('click', (e) => {
    if (e.target.id === 'modal-backdrop') closeModal();
  });

  document.addEventListener('keydown', (e) => {
    const discoverActive = $('#tab-discover').classList.contains('active');
    const modalOpen = !$('#modal-backdrop').classList.contains('hidden');
    if (!discoverActive || modalOpen || state.deck.length === 0) return;
    if (e.key === 'ArrowLeft') handleSwipeButton('pass');
    if (e.key === 'ArrowRight') handleSwipeButton('like');
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      openSuperLikeModal();
    }
  });
}

// ============================================================================
// Discover & Swipe Deck
// ============================================================================
function renderUserPrefSummary() {
  const u = activeUser();
  if (!u) return;
  $('#user-pref-summary').innerHTML = `
    <span class="pref-chip">📍 ${escapeHtml(u.city)}</span>
    <span class="pref-chip">🏠 ${escapeHtml(u.housing_type)}${u.has_yard ? ' + Yard' : ''}</span>
    <span class="pref-chip">🐾 Species: ${escapeHtml(u.preferred_species)}</span>
    <span class="pref-chip">📏 Size: ${escapeHtml(u.preferred_size)}</span>
    <span class="pref-chip">⚡ Energy: ${escapeHtml(u.preferred_energy)}</span>
    <span class="pref-chip">🎂 Max ${formatAge(u.max_age_months)}</span>
    ${u.has_kids ? '<span class="pref-chip">👶 Has Kids</span>' : ''}
    ${u.has_other_pets ? '<span class="pref-chip">🐶 Has Other Pets</span>' : ''}
  `;
}

async function loadDeck() {
  const params = new URLSearchParams({
    userId: String(state.activeUserId),
    species: $('#filter-species').value,
    size: $('#filter-size').value,
    energy: $('#filter-energy').value,
    respectHousehold: String($('#filter-household').checked),
  });
  state.deck = await api(`/api/discover?${params}`);
  renderDeck();
}

function renderDeck() {
  const container = $('#swipe-deck');
  const actions = $('#deck-actions');

  if (state.deck.length === 0) {
    actions.style.display = 'none';
    container.innerHTML = `
      <div class="deck-empty">
        <div style="font-size: 48px;">🐶</div>
        <h3>You've seen every matching pet!</h3>
        <p class="muted">Adjust your filters or restore pets you passed on to swipe again.</p>
        <button class="btn btn-primary" id="btn-reset-passes">Restore Passed Pets</button>
      </div>
    `;
    $('#btn-reset-passes').addEventListener('click', async () => {
      const res = await api(`/api/swipes/reset/${state.activeUserId}`, { method: 'POST' });
      toast(`Restored ${res.clearedPasses} passed pet(s).`);
      await loadDeck();
    });
    return;
  }

  actions.style.display = 'flex';
  container.innerHTML = '';

  const visibleCards = state.deck.slice(0, 2).reverse();
  visibleCards.forEach((pet, idx) => {
    const isTop = idx === visibleCards.length - 1;
    const card = document.createElement('div');
    card.className = `pet-card ${isTop ? '' : 'under-card'}`;
    card.dataset.petId = String(pet.pet_id);

    const tags = pet.personality_tags
      .split(',')
      .map((t) => `<span class="tag">${escapeHtml(t.trim())}</span>`)
      .join('');

    card.innerHTML = `
      <div class="pet-photo-wrap">
        <img src="${escapeHtml(pet.photo_url)}" alt="${escapeHtml(pet.pet_name)}" />
        <div class="compat-badge">${pet.compatibility_score}% Match</div>
        <div class="species-badge">${escapeHtml(pet.species)}</div>
        <div class="swipe-stamp stamp-like">LIKE</div>
        <div class="swipe-stamp stamp-pass">PASS</div>
      </div>
      <div class="pet-card-body">
        <div class="pet-title-row">
          <h2>${escapeHtml(pet.pet_name)}, ${formatAge(pet.age_months)}</h2>
          <span class="pet-fee">${pet.adoption_fee > 0 ? '₹' + pet.adoption_fee : 'Free'}</span>
        </div>
        <div class="pet-meta">${escapeHtml(pet.breed_name)} • ${escapeHtml(pet.gender)} • ${escapeHtml(pet.size_category)} • ${escapeHtml(pet.energy_level)} energy</div>
        <div class="tag-row">${tags}</div>
        <div class="med-row">
          ${pet.vaccinated ? '<span class="med-pill">✓ Vaccinated</span>' : ''}
          ${pet.spayed_neutered ? '<span class="med-pill">✓ Spayed/Neutered</span>' : ''}
          ${pet.microchipped ? '<span class="med-pill">✓ Microchipped</span>' : ''}
        </div>
        <p class="pet-bio">${escapeHtml(pet.bio)}</p>
        <div class="pet-card-footer">
          <span>🏡 ${escapeHtml(pet.provider_name)} (${escapeHtml(pet.provider_city)})</span>
          <button class="btn btn-ghost btn-sm btn-pet-details">Details</button>
        </div>
      </div>
    `;

    card.querySelector('.btn-pet-details').addEventListener('click', (e) => {
      e.stopPropagation();
      openPetDetailsModal(pet);
    });

    if (isTop) attachDragHandlers(card, pet);
    container.appendChild(card);
  });
}

function attachDragHandlers(card, pet) {
  let startX = 0;
  let currentX = 0;
  let dragging = false;
  const likeStamp = card.querySelector('.stamp-like');
  const passStamp = card.querySelector('.stamp-pass');

  card.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    dragging = true;
    startX = e.clientX;
    card.classList.add('dragging');
    card.setPointerCapture(e.pointerId);
  });

  card.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    currentX = e.clientX - startX;
    card.style.transform = `translateX(${currentX}px) rotate(${currentX * 0.04}deg)`;
    const ratio = Math.min(1, Math.abs(currentX) / 110);
    likeStamp.style.opacity = currentX > 0 ? String(ratio) : '0';
    passStamp.style.opacity = currentX < 0 ? String(ratio) : '0';
  });

  const endDrag = () => {
    if (!dragging) return;
    dragging = false;
    card.classList.remove('dragging');
    if (currentX > 105) {
      submitSwipe(pet.pet_id, 'like');
    } else if (currentX < -105) {
      submitSwipe(pet.pet_id, 'pass');
    } else {
      card.style.transform = '';
      likeStamp.style.opacity = '0';
      passStamp.style.opacity = '0';
    }
    currentX = 0;
  };

  card.addEventListener('pointerup', endDrag);
  card.addEventListener('pointercancel', endDrag);
}

async function handleSwipeButton(action) {
  if (state.deck.length === 0) return;
  const topPet = state.deck[0];
  await submitSwipe(topPet.pet_id, action);
}

function openSuperLikeModal() {
  if (state.deck.length === 0) return;
  const pet = state.deck[0];
  openModal(`
    <h2>★ Super-Like ${escapeHtml(pet.pet_name)}</h2>
    <p class="muted">Send a personal expression of interest to <strong>${escapeHtml(pet.provider_name)}</strong>.</p>
    <form id="form-super-like">
      <div class="form-field">
        <label for="super-note">Expression of Interest</label>
        <textarea id="super-note" rows="3" required placeholder="Tell the shelter why you'd be a great match for ${escapeHtml(pet.pet_name)}..."></textarea>
      </div>
      <div class="card-header-row mt-md">
        <button type="button" class="btn btn-ghost" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Send Super-Like ★</button>
      </div>
    </form>
  `);
  $('#form-super-like').addEventListener('submit', async (e) => {
    e.preventDefault();
    const note = $('#super-note').value.trim();
    closeModal();
    await submitSwipe(pet.pet_id, 'super_like', note);
  });
}

async function submitSwipe(petId, action, interestNote = null) {
  try {
    const res = await api('/api/swipes', {
      method: 'POST',
      body: JSON.stringify({
        userId: state.activeUserId,
        petId,
        action,
        interestNote,
      }),
    });
    state.deck = state.deck.filter((p) => p.pet_id !== petId);
    renderDeck();
    await loadMatchesAndLikes();

    if (res.matched) {
      showMatchCelebration(res.pet, res.match);
    } else if (res.pendingProviderApproval) {
      toast(`Interest sent to ${res.pet.provider_name}! Awaiting owner approval in Shelter Portal.`);
    }
  } catch (err) {
    toast(err.message);
  }
}

function showMatchCelebration(pet, match) {
  openModal(`
    <div style="text-align:center;">
      <div style="font-size:42px;">🎉🐾</div>
      <h2 style="margin:6px 0;">It's a Match!</h2>
      <p class="muted">You matched with <strong>${escapeHtml(pet.pet_name)}</strong> (${match.compatibility_score}% compatibility).</p>
      <img src="${escapeHtml(pet.photo_url)}" alt="${escapeHtml(pet.pet_name)}" style="width:170px;height:170px;border-radius:20px;object-fit:cover;margin:10px auto;display:block;" />
      <div class="card-header-row mt-md" style="justify-content:center;">
        <button class="btn btn-ghost" id="btn-keep-swiping">Keep Swiping</button>
        <button class="btn btn-primary" id="btn-go-chat">Chat &amp; Apply</button>
      </div>
    </div>
  `);
  $('#btn-keep-swiping').addEventListener('click', closeModal);
  $('#btn-go-chat').addEventListener('click', () => {
    closeModal();
    state.activeMatchId = match.match_id;
    switchTab('matches');
  });
}

async function openPetDetailsModal(pet) {
  const medRecords = await api(`/api/pets/${pet.pet_id}/medical`);
  const medHtml = medRecords
    .map(
      (r) => `
      <div class="item-card">
        <div class="item-card-row">
          <strong>Checkup: ${escapeHtml(r.last_checkup_date)}</strong>
          <span class="status-pill status-available">${escapeHtml(r.health_status)}</span>
        </div>
        <div class="small muted">Vet: ${escapeHtml(r.vet_name)}</div>
        <div class="small">Vaccinated: ${r.vaccinated ? 'Yes' : 'No'} • Spayed/Neutered: ${r.spayed_neutered ? 'Yes' : 'No'} • Microchipped: ${r.microchipped ? 'Yes' : 'No'}</div>
        <div class="small">${escapeHtml(r.medical_notes || '')}</div>
      </div>`
    )
    .join('');

  openModal(`
    <h2>${escapeHtml(pet.pet_name)} — ${escapeHtml(pet.breed_name)}</h2>
    <p class="muted">${escapeHtml(pet.temperament)} • Grooming: ${escapeHtml(pet.grooming_needs)} • Good with kids: ${pet.good_with_kids ? 'Yes' : 'No'} • Good with pets: ${pet.good_with_pets ? 'Yes' : 'No'}</p>
    <p>${escapeHtml(pet.bio)}</p>
    <h3 class="mt-md">Medical Records</h3>
    <div class="stack-list">${medHtml || '<p class="muted">No medical records.</p>'}</div>
  `);
}

function openEditPreferencesModal() {
  const u = activeUser();
  if (!u) return;
  openModal(`
    <h2>Edit Adopter Profile &amp; Preferences</h2>
    <form id="form-edit-prefs" class="form-grid mt-md">
      <div class="form-field">
        <label>City</label>
        <input name="city" value="${escapeHtml(u.city)}" required />
      </div>
      <div class="form-field">
        <label>Housing Type</label>
        <select name="housing_type">
          ${['house', 'apartment', 'condo', 'farm'].map((h) => `<option value="${h}" ${u.housing_type === h ? 'selected' : ''}>${h}</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Preferred Species</label>
        <select name="preferred_species">
          ${['any', 'dog', 'cat', 'rabbit', 'bird'].map((s) => `<option value="${s}" ${u.preferred_species === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Preferred Size</label>
        <select name="preferred_size">
          ${['any', 'small', 'medium', 'large'].map((s) => `<option value="${s}" ${u.preferred_size === s ? 'selected' : ''}>${s}</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Preferred Energy</label>
        <select name="preferred_energy">
          ${['any', 'low', 'medium', 'high'].map((e) => `<option value="${e}" ${u.preferred_energy === e ? 'selected' : ''}>${e}</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Max Age (Months)</label>
        <input type="number" name="max_age_months" min="1" max="240" value="${u.max_age_months}" required />
      </div>
      <label class="checkbox-row"><input type="checkbox" name="has_yard" ${u.has_yard ? 'checked' : ''} /> Has Yard</label>
      <label class="checkbox-row"><input type="checkbox" name="has_kids" ${u.has_kids ? 'checked' : ''} /> Has Kids</label>
      <label class="checkbox-row"><input type="checkbox" name="has_other_pets" ${u.has_other_pets ? 'checked' : ''} /> Has Other Pets</label>
      <div class="form-field full">
        <label>Bio</label>
        <textarea name="bio" rows="2">${escapeHtml(u.bio || '')}</textarea>
      </div>
      <div class="form-field full card-header-row mt-sm">
        <button type="button" class="btn btn-ghost" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Save Preferences</button>
      </div>
    </form>
  `);
  $('#form-edit-prefs').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    const updated = await api(`/api/users/${u.user_id}/preferences`, {
      method: 'PUT',
      body: JSON.stringify({
        city: fd.get('city'),
        housing_type: fd.get('housing_type'),
        preferred_species: fd.get('preferred_species'),
        preferred_size: fd.get('preferred_size'),
        preferred_energy: fd.get('preferred_energy'),
        max_age_months: Number(fd.get('max_age_months')),
        has_yard: fd.get('has_yard') === 'on',
        has_kids: fd.get('has_kids') === 'on',
        has_other_pets: fd.get('has_other_pets') === 'on',
        bio: fd.get('bio'),
      }),
    });
    state.users = state.users.map((item) => (item.user_id === updated.user_id ? updated : item));
    closeModal();
    toast('Preferences updated! Compatibility scores recalculated.');
    await refreshAllForUser();
  });
}

// ============================================================================
// Matches & Chat
// ============================================================================
async function loadMatchesAndLikes() {
  const [matches, likes] = await Promise.all([
    api(`/api/users/${state.activeUserId}/matches`),
    api(`/api/users/${state.activeUserId}/likes`),
  ]);
  state.matches = matches;
  state.likes = likes;
  $('#badge-matches').textContent = String(matches.length);

  const matchesList = $('#matches-list');
  matchesList.innerHTML =
    matches.length === 0
      ? '<p class="muted small">No matches yet. Swipe right on pets in Discover!</p>'
      : matches
          .map(
            (m) => `
          <div class="match-item ${m.match_id === state.activeMatchId ? 'active' : ''}" data-match-id="${m.match_id}">
            <img class="match-avatar" src="${escapeHtml(m.photo_url)}" alt="${escapeHtml(m.pet_name)}" />
            <div style="min-width:0;flex:1;">
              <div class="item-card-row">
                <strong>${escapeHtml(m.pet_name)}</strong>
                <span class="status-pill status-${escapeHtml(m.match_status)}">${escapeHtml(m.match_status)}</span>
              </div>
              <div class="small muted">${escapeHtml(m.provider_name)} • ${m.compatibility_score}%</div>
              <div class="small muted" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escapeHtml(m.last_message || 'Say hello!')}</div>
            </div>
          </div>`
          )
          .join('');

  matchesList.querySelectorAll('.match-item').forEach((el) => {
    el.addEventListener('click', () => {
      state.activeMatchId = Number(el.dataset.matchId);
      loadMatchesAndLikes();
    });
  });

  const pendingLikes = likes.filter((l) => l.action !== 'pass' && !l.match_id);
  $('#likes-list').innerHTML =
    pendingLikes.length === 0
      ? '<p class="muted small">All liked pets have matched or are awaiting action.</p>'
      : pendingLikes
          .map(
            (l) => `
          <div class="item-card">
            <div class="item-card-row">
              <strong>${escapeHtml(l.pet_name)} (${escapeHtml(l.breed_name)})</strong>
              <span class="badge">${escapeHtml(l.action)}</span>
            </div>
            <div class="small muted">Waiting for ${escapeHtml(l.provider_name)} to approve match</div>
          </div>`
          )
          .join('');

  if (!state.activeMatchId && matches.length > 0) {
    state.activeMatchId = matches[0].match_id;
    const first = matchesList.querySelector('.match-item');
    if (first) first.classList.add('active');
  }

  if (state.activeMatchId) {
    await renderChatWorkspace(state.activeMatchId);
  } else {
    $('#chat-workspace').innerHTML = '<div class="empty-state"><p>Select a matched pet to start chatting or apply for adoption.</p></div>';
  }
}

async function renderChatWorkspace(matchId) {
  const match = state.matches.find((m) => m.match_id === matchId);
  if (!match) return;
  const messages = await api(`/api/matches/${matchId}/messages`);

  const appBtnHtml = match.application_id
    ? `<span class="status-pill status-${escapeHtml(match.application_status)}">Application: ${escapeHtml(match.application_status)}</span>`
    : `<button class="btn btn-secondary btn-sm" id="btn-apply-adopt">Apply to Adopt</button>`;

  $('#chat-workspace').innerHTML = `
    <div class="chat-header">
      <div style="display:flex;align-items:center;gap:12px;">
        <img class="match-avatar" src="${escapeHtml(match.photo_url)}" alt="${escapeHtml(match.pet_name)}" />
        <div>
          <strong>${escapeHtml(match.pet_name)} (${escapeHtml(match.breed_name)})</strong>
          <div class="small muted">${escapeHtml(match.provider_name)} • ${escapeHtml(match.provider_city)} • Fee: ₹${match.adoption_fee}</div>
        </div>
      </div>
      <div style="display:flex;align-items:center;gap:8px;">
        ${appBtnHtml}
      </div>
    </div>
    <div class="chat-messages" id="chat-messages">
      ${messages
        .map(
          (msg) => `
          <div class="msg-bubble ${msg.sender_role === 'user' ? 'msg-user' : 'msg-provider'}">
            <div>${escapeHtml(msg.body)}</div>
            <div class="msg-meta">${escapeHtml(msg.sender_name)} • ${escapeHtml(msg.sent_at)}</div>
          </div>`
        )
        .join('')}
    </div>
    <form class="chat-input-bar" id="form-chat-send">
      <input id="chat-input" placeholder="Message ${escapeHtml(match.provider_name)} about ${escapeHtml(match.pet_name)}..." required />
      <button class="btn btn-primary" type="submit">Send</button>
    </form>
  `;

  const msgBox = $('#chat-messages');
  msgBox.scrollTop = msgBox.scrollHeight;

  if ($('#btn-apply-adopt')) {
    $('#btn-apply-adopt').addEventListener('click', () => openApplicationModal(match));
  }

  $('#form-chat-send').addEventListener('submit', async (e) => {
    e.preventDefault();
    const input = $('#chat-input');
    const body = input.value.trim();
    if (!body) return;
    await api(`/api/matches/${matchId}/messages`, {
      method: 'POST',
      body: JSON.stringify({ senderRole: 'user', body }),
    });
    input.value = '';
    await loadMatchesAndLikes();
  });
}

function openApplicationModal(match) {
  const u = activeUser();
  openModal(`
    <h2>Adoption Application for ${escapeHtml(match.pet_name)}</h2>
    <p class="muted">Submitted to <strong>${escapeHtml(match.provider_name)}</strong></p>
    <form id="form-apply-adopt" class="form-grid mt-md">
      <div class="form-field full">
        <label>Living Situation</label>
        <input name="livingSituation" required value="${escapeHtml(u.housing_type + (u.has_yard ? ' with yard' : '') + ' in ' + u.city)}" />
      </div>
      <div class="form-field full">
        <label>Pet Care Experience &amp; Daily Routine</label>
        <textarea name="experienceNotes" rows="3" required placeholder="Share your schedule, previous pet experience, and home prep..."></textarea>
      </div>
      <div class="form-field full card-header-row mt-sm">
        <button type="button" class="btn btn-ghost" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Submit Application</button>
      </div>
    </form>
  `);
  $('#form-apply-adopt').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/applications', {
      method: 'POST',
      body: JSON.stringify({
        matchId: match.match_id,
        userId: state.activeUserId,
        livingSituation: fd.get('livingSituation'),
        experienceNotes: fd.get('experienceNotes'),
      }),
    });
    closeModal();
    toast('Adoption application submitted!');
    await refreshAllForUser();
  });
}

// ============================================================================
// Applications, Completed Adoptions & Reviews
// ============================================================================
async function loadApplicationsAndAdoptions() {
  const [apps, adoptions, providers] = await Promise.all([
    api(`/api/users/${state.activeUserId}/applications`),
    api(`/api/adoptions?userId=${state.activeUserId}`),
    api('/api/providers'),
  ]);

  $('#applications-list').innerHTML =
    apps.length === 0
      ? '<p class="muted small">No adoption applications yet.</p>'
      : apps
          .map(
            (a) => `
          <div class="item-card">
            <div class="item-card-row">
              <strong>${escapeHtml(a.pet_name)} (${escapeHtml(a.breed_name)})</strong>
              <span class="status-pill status-${escapeHtml(a.status)}">${escapeHtml(a.status.replace('_', ' '))}</span>
            </div>
            <div class="small muted">${escapeHtml(a.provider_name)} • Applied ${escapeHtml(a.applied_at)}</div>
            <div class="small">${escapeHtml(a.living_situation)}</div>
            ${a.reviewer_notes ? `<div class="small"><strong>Shelter Note:</strong> ${escapeHtml(a.reviewer_notes)}</div>` : ''}
          </div>`
          )
          .join('');

  $('#adoptions-list').innerHTML =
    adoptions.length === 0
      ? '<p class="muted small">No completed adoptions yet for this user.</p>'
      : adoptions
          .map(
            (ad) => `
          <div class="item-card">
            <div class="item-card-row">
              <strong>${escapeHtml(ad.pet_name)} (${escapeHtml(ad.breed_name)})</strong>
              <span class="badge">${escapeHtml(ad.contract_code)}</span>
            </div>
            <div class="small muted">Adopted ${escapeHtml(ad.adoption_date)} • Fee Paid: ₹${ad.fee_paid} • Follow-up: ${escapeHtml(ad.followup_status)}</div>
            ${
              ad.review_id
                ? `<div class="small"><strong>Your Review (${ad.rating}/5 ★):</strong> ${escapeHtml(ad.review_title)} — ${escapeHtml(ad.review_comment)}</div>`
                : `<button class="btn btn-secondary btn-sm btn-write-review" data-adoption-id="${ad.adoption_id}" data-pet-name="${escapeHtml(ad.pet_name)}">Write Review</button>`
            }
          </div>`
          )
          .join('');

  document.querySelectorAll('.btn-write-review').forEach((btn) => {
    btn.addEventListener('click', () =>
      openReviewModal(Number(btn.dataset.adoptionId), btn.dataset.petName)
    );
  });

  $('#shelter-leaderboard').innerHTML = `
    <table>
      <thead>
        <tr><th>Shelter / Owner</th><th>Type</th><th>City</th><th>Completed Adoptions</th><th>Reviews</th><th>Avg Rating</th></tr>
      </thead>
      <tbody>
        ${providers
          .map(
            (p) => `
            <tr>
              <td><strong>${escapeHtml(p.organization_name)}</strong></td>
              <td>${escapeHtml(p.provider_type)}</td>
              <td>${escapeHtml(p.city)}</td>
              <td>${p.total_adoptions}</td>
              <td>${p.review_count}</td>
              <td>${p.review_count > 0 ? p.avg_rating + ' / 5 ★' : 'No reviews'}</td>
            </tr>`
          )
          .join('')}
      </tbody>
    </table>
  `;
}

function openReviewModal(adoptionId, petName) {
  openModal(`
    <h2>Review Adoption of ${escapeHtml(petName)}</h2>
    <form id="form-review" class="form-grid mt-md">
      <div class="form-field">
        <label>Rating (1 to 5)</label>
        <select name="rating">
          <option value="5">5 - Excellent</option>
          <option value="4">4 - Very Good</option>
          <option value="3">3 - Good</option>
          <option value="2">2 - Fair</option>
          <option value="1">1 - Poor</option>
        </select>
      </div>
      <div class="form-field">
        <label>Headline</label>
        <input name="reviewTitle" required placeholder="e.g. Wonderful rescue team!" />
      </div>
      <div class="form-field full">
        <label>Review Comment</label>
        <textarea name="reviewComment" rows="3" required placeholder="Share how the adoption and medical handover went..."></textarea>
      </div>
      <div class="form-field full card-header-row mt-sm">
        <button type="button" class="btn btn-ghost" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Submit Review</button>
      </div>
    </form>
  `);
  $('#form-review').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/reviews', {
      method: 'POST',
      body: JSON.stringify({
        adoptionId,
        userId: state.activeUserId,
        rating: Number(fd.get('rating')),
        reviewTitle: fd.get('reviewTitle'),
        reviewComment: fd.get('reviewComment'),
      }),
    });
    closeModal();
    toast('Review saved!');
    await loadApplicationsAndAdoptions();
  });
}

// ============================================================================
// Shelter & Owner Portal
// ============================================================================
async function loadProviderDashboard() {
  const data = await api(`/api/providers/${state.activeProviderId}/dashboard`);

  $('#provider-likes').innerHTML =
    data.incomingLikes.length === 0
      ? '<p class="muted small">No pending likes awaiting manual approval.</p>'
      : data.incomingLikes
          .map(
            (l) => `
          <div class="item-card">
            <div class="item-card-row">
              <strong>${escapeHtml(l.adopter_name)} → ${escapeHtml(l.pet_name)}</strong>
              <span class="badge">${escapeHtml(l.action)}</span>
            </div>
            <div class="small muted">${escapeHtml(l.adopter_city)} • ${escapeHtml(l.housing_type)}${l.has_yard ? ' + Yard' : ''}</div>
            ${l.interest_note ? `<div class="small">"${escapeHtml(l.interest_note)}"</div>` : ''}
            <button class="btn btn-primary btn-sm btn-approve-like" data-like-id="${l.like_id}">Approve Match</button>
          </div>`
          )
          .join('');

  document.querySelectorAll('.btn-approve-like').forEach((btn) => {
    btn.addEventListener('click', async () => {
      await api(`/api/likes/${btn.dataset.likeId}/approve`, { method: 'POST' });
      toast('Match approved! Adopter can now chat and apply.');
      await loadProviderDashboard();
      await loadMatchesAndLikes();
    });
  });

  $('#provider-applications').innerHTML =
    data.applications.length === 0
      ? '<p class="muted small">No adoption applications yet.</p>'
      : data.applications
          .map(
            (app) => `
          <div class="item-card">
            <div class="item-card-row">
              <strong>${escapeHtml(app.adopter_name)} for ${escapeHtml(app.pet_name)}</strong>
              <span class="status-pill status-${escapeHtml(app.status)}">${escapeHtml(app.status.replace('_', ' '))}</span>
            </div>
            <div class="small muted">${escapeHtml(app.living_situation)}</div>
            <div class="small">${escapeHtml(app.experience_notes)}</div>
            <div class="item-card-row mt-sm">
              ${
                app.status !== 'completed' && app.status !== 'rejected'
                  ? `
                  <div style="display:flex;gap:6px;flex-wrap:wrap;">
                    <button class="btn btn-ghost btn-sm btn-app-status" data-id="${app.application_id}" data-status="under_review">Review</button>
                    <button class="btn btn-secondary btn-sm btn-app-status" data-id="${app.application_id}" data-status="approved">Approve</button>
                    <button class="btn btn-danger btn-sm btn-app-status" data-id="${app.application_id}" data-status="rejected">Reject</button>
                    <button class="btn btn-primary btn-sm btn-finalize-adopt" data-id="${app.application_id}" data-fee="${app.adoption_fee}">Finalize Adoption</button>
                  </div>`
                  : ''
              }
            </div>
          </div>`
          )
          .join('');

  document.querySelectorAll('.btn-app-status').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const notes =
        btn.dataset.status === 'approved'
          ? 'Approved by shelter coordinator!'
          : btn.dataset.status === 'rejected'
          ? 'Not a fit at this time.'
          : 'Application currently under review.';
      await api(`/api/applications/${btn.dataset.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status: btn.dataset.status, reviewerNotes: notes }),
      });
      toast(`Application updated to ${btn.dataset.status}.`);
      await loadProviderDashboard();
      await refreshAllForUser();
    });
  });

  document.querySelectorAll('.btn-finalize-adopt').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const adoption = await api(`/api/applications/${btn.dataset.id}/finalize`, {
        method: 'POST',
        body: JSON.stringify({ feePaid: Number(btn.dataset.fee) }),
      });
      toast(`Adoption finalized! Contract ${adoption.contract_code} issued.`);
      await loadProviderDashboard();
      await refreshAllForUser();
    });
  });

  $('#provider-pets').innerHTML = data.pets
    .map(
      (p) => `
      <div class="mini-pet-card">
        <img src="${escapeHtml(p.photo_url)}" alt="${escapeHtml(p.pet_name)}" />
        <div class="mini-pet-body">
          <div class="item-card-row">
            <strong>${escapeHtml(p.pet_name)}</strong>
            <span class="status-pill status-${escapeHtml(p.status)}">${escapeHtml(p.status)}</span>
          </div>
          <div class="small muted">${escapeHtml(p.breed_name)} • ${formatAge(p.age_months)}</div>
          <div class="small">Health: ${escapeHtml(p.health_status || 'N/A')} • ₹${p.adoption_fee}</div>
        </div>
      </div>`
    )
    .join('');
}

function openAddPetModal() {
  openModal(`
    <h2>List a New Pet + Medical Record</h2>
    <form id="form-add-pet" class="form-grid mt-md">
      <div class="form-field">
        <label>Pet Name</label>
        <input name="name" required placeholder="e.g. Daisy" />
      </div>
      <div class="form-field">
        <label>Breed</label>
        <select name="breed_id">
          ${state.breeds.map((b) => `<option value="${b.breed_id}">${escapeHtml(b.breed_name)} (${escapeHtml(b.species)})</option>`).join('')}
        </select>
      </div>
      <div class="form-field">
        <label>Age (Months)</label>
        <input type="number" name="age_months" min="1" value="12" required />
      </div>
      <div class="form-field">
        <label>Gender</label>
        <select name="gender">
          <option value="female">female</option>
          <option value="male">male</option>
        </select>
      </div>
      <div class="form-field">
        <label>Color</label>
        <input name="color" required value="Golden & White" />
      </div>
      <div class="form-field">
        <label>Weight (kg)</label>
        <input type="number" step="0.1" name="weight_kg" min="0.1" value="8.5" required />
      </div>
      <div class="form-field">
        <label>Adoption Fee (₹)</label>
        <input type="number" name="adoption_fee" min="0" value="1200" required />
      </div>
      <div class="form-field">
        <label>Portrait Preset</label>
        <select name="photo_url">
          <option value="/assets/pets/beagle.svg">Beagle</option>
          <option value="/assets/pets/golden.svg">Golden Retriever</option>
          <option value="/assets/pets/corgi.svg">Corgi</option>
          <option value="/assets/pets/husky.svg">Husky</option>
          <option value="/assets/pets/frenchie.svg">Frenchie</option>
          <option value="/assets/pets/indie.svg">Indie Dog</option>
          <option value="/assets/pets/ragdoll.svg">Ragdoll Cat</option>
          <option value="/assets/pets/tuxedo.svg">Tuxedo Cat</option>
          <option value="/assets/pets/tabby.svg">Tabby Cat</option>
          <option value="/assets/pets/bunny.svg">Holland Lop Bunny</option>
          <option value="/assets/pets/cockatiel.svg">Cockatiel</option>
        </select>
      </div>
      <div class="form-field full">
        <label>Personality Tags (comma-separated)</label>
        <input name="personality_tags" required value="Affectionate, Leash Trained, Gentle" />
      </div>
      <div class="form-field full">
        <label>Bio</label>
        <textarea name="bio" rows="2" required>Sweet companion looking for a loving forever home.</textarea>
      </div>
      <div class="form-field">
        <label>Vet Name</label>
        <input name="vet_name" value="Dr. Priya Nair" required />
      </div>
      <div class="form-field">
        <label>Health Status</label>
        <select name="health_status">
          <option value="excellent">excellent</option>
          <option value="good">good</option>
          <option value="special_needs">special_needs</option>
          <option value="recovering">recovering</option>
        </select>
      </div>
      <label class="checkbox-row"><input type="checkbox" name="vaccinated" checked /> Vaccinated</label>
      <label class="checkbox-row"><input type="checkbox" name="spayed_neutered" checked /> Spayed / Neutered</label>
      <label class="checkbox-row"><input type="checkbox" name="microchipped" checked /> Microchipped</label>
      <div class="form-field full card-header-row mt-sm">
        <button type="button" class="btn btn-ghost" onclick="closeModal()">Cancel</button>
        <button type="submit" class="btn btn-primary">Create Pet Listing</button>
      </div>
    </form>
  `);

  $('#form-add-pet').addEventListener('submit', async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await api('/api/pets', {
      method: 'POST',
      body: JSON.stringify({
        provider_id: state.activeProviderId,
        breed_id: Number(fd.get('breed_id')),
        name: fd.get('name'),
        age_months: Number(fd.get('age_months')),
        gender: fd.get('gender'),
        color: fd.get('color'),
        weight_kg: Number(fd.get('weight_kg')),
        adoption_fee: Number(fd.get('adoption_fee')),
        photo_url: fd.get('photo_url'),
        personality_tags: fd.get('personality_tags'),
        bio: fd.get('bio'),
        vet_name: fd.get('vet_name'),
        health_status: fd.get('health_status'),
        vaccinated: fd.get('vaccinated') === 'on',
        spayed_neutered: fd.get('spayed_neutered') === 'on',
        microchipped: fd.get('microchipped') === 'on',
      }),
    });
    closeModal();
    toast('New pet + medical record added to database!');
    await loadProviderDashboard();
    await loadDeck();
  });
}

// ============================================================================
// DBMS Explorer
// ============================================================================
async function loadDbmsOverview() {
  const overview = await api('/api/dbms/overview');
  state.dbmsOverview = overview;

  $('#dbms-tables-list').innerHTML = overview.tables
    .map(
      (t) => `
      <button class="dbms-obj-btn" data-obj="${escapeHtml(t.name)}">
        <span>${escapeHtml(t.name)}</span>
        <span class="badge">${t.rowCount}</span>
      </button>`
    )
    .join('');

  $('#dbms-views-list').innerHTML = overview.views
    .map(
      (v) => `
      <button class="dbms-obj-btn" data-obj="${escapeHtml(v)}">
        <span>${escapeHtml(v)}</span>
        <span class="badge">view</span>
      </button>`
    )
    .join('');

  $('#dbms-triggers-list').innerHTML = overview.triggers
    .map((tr) => `<div>⚡ ${escapeHtml(tr)}</div>`)
    .join('');

  document.querySelectorAll('.dbms-obj-btn').forEach((btn) => {
    btn.addEventListener('click', () => inspectTableOrView(btn.dataset.obj));
  });

  $('#sql-presets').innerHTML = overview.presets
    .map((p) => `<button class="preset-pill" data-id="${p.id}">${escapeHtml(p.title)}</button>`)
    .join('');

  document.querySelectorAll('.preset-pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      const preset = overview.presets.find((p) => p.id === pill.dataset.id);
      if (!preset) return;
      $('#sql-editor').value = preset.sql;
      runCustomSql(preset.title);
    });
  });

  if (!$('#sql-editor').value && overview.presets[0]) {
    $('#sql-editor').value = overview.presets[0].sql;
    await inspectTableOrView('pets');
  }
}

async function inspectTableOrView(name) {
  const rows = await api(`/api/dbms/table/${name}`);
  const cols = rows.length > 0 ? Object.keys(rows[0]) : [];
  renderSqlTable(rows, cols, `Table / View: ${name}`);
}

async function runCustomSql(customTitle = null) {
  const sql = $('#sql-editor').value;
  try {
    const res = await api('/api/dbms/query', {
      method: 'POST',
      body: JSON.stringify({ sql }),
    });
    $('#sql-status').textContent = `Executed successfully (${res.rowCount} rows).`;
    renderSqlTable(res.rows, res.columns, typeof customTitle === 'string' ? customTitle : 'Custom SQL Result');
  } catch (err) {
    $('#sql-status').textContent = `Error: ${err.message}`;
  }
}

function renderSqlTable(rows, columns, title) {
  $('#dbms-result-title').textContent = title;
  $('#dbms-row-count').textContent = `${rows.length} rows`;
  if (rows.length === 0) {
    $('#dbms-result-table').innerHTML = '<p class="muted small">Query returned 0 rows.</p>';
    return;
  }
  $('#dbms-result-table').innerHTML = `
    <table>
      <thead>
        <tr>${columns.map((c) => `<th>${escapeHtml(c)}</th>`).join('')}</tr>
      </thead>
      <tbody>
        ${rows
          .map(
            (r) => `<tr>${columns.map((c) => `<td>${escapeHtml(r[c])}</td>`).join('')}</tr>`
          )
          .join('')}
      </tbody>
    </table>
  `;
}

async function resetDemoDb() {
  await api('/api/dbms/reset', { method: 'POST' });
  toast('Database reset to clean initial seed state.');
  await init();
}

window.closeModal = closeModal;
init().catch((err) => {
  console.error(err);
  toast(err.message);
});
