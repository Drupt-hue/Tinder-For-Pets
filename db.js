const fs = require('fs');
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const DB_PATH = path.join(DATA_DIR, 'pawmatch.db');
const SCHEMA_PATH = path.join(ROOT_DIR, 'sql', 'sqlite', '01_schema.sql');
const SEED_PATH = path.join(ROOT_DIR, 'sql', 'sqlite', '02_seed.sql');

let dbInstance = null;

function getDb() {
  if (!dbInstance) {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    dbInstance = new DatabaseSync(DB_PATH);
    dbInstance.exec('PRAGMA foreign_keys = ON;');
    ensureInitialized(dbInstance);
  }
  return dbInstance;
}

function ensureInitialized(db) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'users'")
    .get();
  if (!row) {
    const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
    const seedSql = fs.readFileSync(SEED_PATH, 'utf8');
    db.exec(schemaSql);
    db.exec(seedSql);
  }
}

function resetDatabase() {
  const db = getDb();
  const schemaSql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const seedSql = fs.readFileSync(SEED_PATH, 'utf8');
  db.exec(schemaSql);
  db.exec(seedSql);
}

function computeCompatibilityScore(user, pet) {
  let score = 40;
  if (user.preferred_species === 'any' || user.preferred_species === pet.species) score += 20;
  if (user.preferred_size === 'any' || user.preferred_size === pet.size_category) score += 15;
  if (user.preferred_energy === 'any' || user.preferred_energy === pet.energy_level) score += 10;
  if (pet.age_months <= user.max_age_months) score += 10;
  if (user.city && pet.provider_city && user.city.toLowerCase() === pet.provider_city.toLowerCase()) score += 5;
  return Math.min(100, Math.max(0, score));
}

function listUsers() {
  return getDb().prepare('SELECT * FROM users ORDER BY user_id').all();
}

function getUserById(userId) {
  return getDb().prepare('SELECT * FROM users WHERE user_id = ?').get(userId);
}

function updateUserPreferences(userId, payload) {
  const db = getDb();
  const stmt = db.prepare(`
    UPDATE users
    SET city = ?,
        housing_type = ?,
        has_yard = ?,
        has_kids = ?,
        has_other_pets = ?,
        preferred_species = ?,
        preferred_size = ?,
        max_age_months = ?,
        preferred_energy = ?,
        bio = ?
    WHERE user_id = ?
  `);
  stmt.run(
    payload.city,
    payload.housing_type,
    payload.has_yard ? 1 : 0,
    payload.has_kids ? 1 : 0,
    payload.has_other_pets ? 1 : 0,
    payload.preferred_species,
    payload.preferred_size,
    Number(payload.max_age_months),
    payload.preferred_energy,
    payload.bio || '',
    userId
  );
  return getUserById(userId);
}

function getDiscoveryDeck(userId, filters = {}) {
  const db = getDb();
  const user = getUserById(userId);
  if (!user) return [];

  let sql = `
    SELECT v.*
    FROM vw_pet_discovery_cards v
    WHERE v.status = 'available'
      AND NOT EXISTS (
        SELECT 1 FROM pet_likes pl
        WHERE pl.user_id = ? AND pl.pet_id = v.pet_id
      )
  `;
  const params = [userId];

  if (filters.species && filters.species !== 'any') {
    sql += ' AND v.species = ?';
    params.push(filters.species);
  }
  if (filters.size && filters.size !== 'any') {
    sql += ' AND v.size_category = ?';
    params.push(filters.size);
  }
  if (filters.energy && filters.energy !== 'any') {
    sql += ' AND v.energy_level = ?';
    params.push(filters.energy);
  }
  if (filters.respectHousehold !== 'false') {
    if (user.has_kids) {
      sql += ' AND v.good_with_kids = 1';
    }
    if (user.has_other_pets) {
      sql += ' AND v.good_with_pets = 1';
    }
  }

  const pets = db.prepare(sql).all(...params);
  return pets
    .map((pet) => ({
      ...pet,
      compatibility_score: computeCompatibilityScore(user, pet),
    }))
    .sort((a, b) => b.compatibility_score - a.compatibility_score || a.pet_id - b.pet_id);
}

function getAllPets(filters = {}) {
  const db = getDb();
  let sql = 'SELECT * FROM vw_pet_discovery_cards WHERE 1=1';
  const params = [];
  if (filters.status && filters.status !== 'all') {
    sql += ' AND status = ?';
    params.push(filters.status);
  }
  if (filters.species && filters.species !== 'any') {
    sql += ' AND species = ?';
    params.push(filters.species);
  }
  sql += ' ORDER BY pet_id DESC';
  return db.prepare(sql).all(...params);
}

function getPetMedicalHistory(petId) {
  return getDb()
    .prepare('SELECT * FROM medical_records WHERE pet_id = ? ORDER BY last_checkup_date DESC, record_id DESC')
    .all(petId);
}

function recordSwipe(userId, petId, action, interestNote = null) {
  const db = getDb();
  const user = getUserById(userId);
  const pet = db
    .prepare(`
      SELECT v.*, so.auto_match_enabled
      FROM vw_pet_discovery_cards v
      JOIN shelters_owners so ON so.provider_id = v.provider_id
      WHERE v.pet_id = ?
    `)
    .get(petId);

  if (!user || !pet) {
    throw new Error('User or pet not found.');
  }

  db.exec('BEGIN');
  try {
    db.prepare(`
      INSERT INTO pet_likes (user_id, pet_id, action, interest_note)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, pet_id) DO UPDATE SET
        action = excluded.action,
        interest_note = COALESCE(excluded.interest_note, pet_likes.interest_note),
        created_at = datetime('now')
    `).run(userId, petId, action, interestNote || null);

    let match = null;
    let matchedNow = false;

    if ((action === 'like' || action === 'super_like') && (pet.auto_match_enabled === 1 || action === 'super_like')) {
      const existingMatch = db
        .prepare('SELECT * FROM matches WHERE user_id = ? AND pet_id = ?')
        .get(userId, petId);

      if (!existingMatch) {
        const score = computeCompatibilityScore(user, pet);
        const info = db
          .prepare('INSERT INTO matches (user_id, pet_id, compatibility_score, match_status) VALUES (?, ?, ?, ?)')
          .run(userId, petId, score, 'active');

        const matchId = Number(info.lastInsertRowid);
        const greeting =
          action === 'super_like'
            ? `Hi ${user.full_name}! Thanks for super-liking ${pet.pet_name}. We'd love to answer your questions or schedule a meet-and-greet!`
            : `Hi ${user.full_name}! You matched with ${pet.pet_name} (${pet.breed_name}). Feel free to ask about ${pet.pet_name}'s routine or apply to adopt!`;

        db.prepare(
          'INSERT INTO messages (match_id, sender_role, sender_name, body) VALUES (?, ?, ?, ?)'
        ).run(matchId, 'provider', pet.provider_name, greeting);

        match = db.prepare('SELECT * FROM matches WHERE match_id = ?').get(matchId);
        matchedNow = true;
      } else {
        match = existingMatch;
      }
    }

    db.exec('COMMIT');
    return {
      action,
      matched: matchedNow,
      pendingProviderApproval: (action === 'like' || action === 'super_like') && !matchedNow && !match,
      match,
      pet,
    };
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function resetUserSwipes(userId) {
  const db = getDb();
  const result = db
    .prepare("DELETE FROM pet_likes WHERE user_id = ? AND action = 'pass'")
    .run(userId);
  return { clearedPasses: result.changes };
}

function getUserLikes(userId) {
  return getDb()
    .prepare(`
      SELECT
        pl.*,
        v.pet_name,
        v.species,
        v.breed_name,
        v.photo_url,
        v.status AS pet_status,
        v.provider_name,
        m.match_id,
        m.match_status
      FROM pet_likes pl
      JOIN vw_pet_discovery_cards v ON v.pet_id = pl.pet_id
      LEFT JOIN matches m ON m.user_id = pl.user_id AND m.pet_id = pl.pet_id
      WHERE pl.user_id = ?
      ORDER BY pl.created_at DESC
    `)
    .all(userId);
}

function getMatchesForUser(userId) {
  return getDb()
    .prepare(`
      SELECT
        m.*,
        v.pet_name,
        v.species,
        v.breed_name,
        v.age_months,
        v.gender,
        v.adoption_fee,
        v.status AS pet_status,
        v.photo_url,
        v.provider_id,
        v.provider_name,
        v.provider_type,
        v.provider_city,
        (
          SELECT msg.body FROM messages msg
          WHERE msg.match_id = m.match_id
          ORDER BY msg.sent_at DESC, msg.message_id DESC
          LIMIT 1
        ) AS last_message,
        (
          SELECT msg.sent_at FROM messages msg
          WHERE msg.match_id = m.match_id
          ORDER BY msg.sent_at DESC, msg.message_id DESC
          LIMIT 1
        ) AS last_message_at,
        aa.application_id,
        aa.status AS application_status
      FROM matches m
      JOIN vw_pet_discovery_cards v ON v.pet_id = m.pet_id
      LEFT JOIN adoption_applications aa ON aa.match_id = m.match_id
      WHERE m.user_id = ?
      ORDER BY m.matched_at DESC
    `)
    .all(userId);
}

function getMessages(matchId) {
  return getDb()
    .prepare('SELECT * FROM messages WHERE match_id = ? ORDER BY sent_at ASC, message_id ASC')
    .all(matchId);
}

function sendMessage(matchId, senderRole, body) {
  const db = getDb();
  const match = db
    .prepare(`
      SELECT m.*, u.full_name, so.organization_name
      FROM matches m
      JOIN users u ON u.user_id = m.user_id
      JOIN pets p ON p.pet_id = m.pet_id
      JOIN shelters_owners so ON so.provider_id = p.provider_id
      WHERE m.match_id = ?
    `)
    .get(matchId);

  if (!match) {
    throw new Error('Match not found.');
  }

  const senderName = senderRole === 'provider' ? match.organization_name : match.full_name;
  const info = db
    .prepare('INSERT INTO messages (match_id, sender_role, sender_name, body) VALUES (?, ?, ?, ?)')
    .run(matchId, senderRole, senderName, body.trim());

  return db.prepare('SELECT * FROM messages WHERE message_id = ?').get(Number(info.lastInsertRowid));
}

function submitApplication(matchId, userId, livingSituation, experienceNotes) {
  const db = getDb();
  const match = db.prepare('SELECT * FROM matches WHERE match_id = ? AND user_id = ?').get(matchId, userId);
  if (!match) {
    throw new Error('Match not found for user.');
  }
  const existing = db
    .prepare("SELECT * FROM adoption_applications WHERE match_id = ? AND status != 'rejected'")
    .get(matchId);
  if (existing) {
    throw new Error('An active adoption application already exists for this match.');
  }

  const info = db
    .prepare(`
      INSERT INTO adoption_applications (match_id, user_id, pet_id, living_situation, experience_notes, status)
      VALUES (?, ?, ?, ?, ?, 'pending')
    `)
    .run(matchId, userId, match.pet_id, livingSituation.trim(), experienceNotes.trim());

  return db
    .prepare('SELECT * FROM adoption_applications WHERE application_id = ?')
    .get(Number(info.lastInsertRowid));
}

function getApplicationsForUser(userId) {
  return getDb()
    .prepare(`
      SELECT
        aa.*,
        v.pet_name,
        v.species,
        v.breed_name,
        v.photo_url,
        v.adoption_fee,
        v.provider_name,
        v.provider_city,
        a.adoption_id,
        a.contract_code,
        a.adoption_date,
        a.fee_paid,
        r.review_id,
        r.rating AS review_rating
      FROM adoption_applications aa
      JOIN vw_pet_discovery_cards v ON v.pet_id = aa.pet_id
      LEFT JOIN adoptions a ON a.application_id = aa.application_id
      LEFT JOIN reviews r ON r.adoption_id = a.adoption_id
      WHERE aa.user_id = ?
      ORDER BY aa.applied_at DESC
    `)
    .all(userId);
}

function getAdoptionsAndReviews(userId = null) {
  const db = getDb();
  let sql = `
    SELECT
      a.*,
      u.full_name AS adopter_name,
      u.city AS adopter_city,
      p.name AS pet_name,
      p.photo_url,
      b.species,
      b.breed_name,
      so.organization_name AS provider_name,
      so.provider_type,
      r.review_id,
      r.rating,
      r.review_title,
      r.review_comment,
      r.created_at AS reviewed_at
    FROM adoptions a
    JOIN users u            ON u.user_id = a.user_id
    JOIN pets p             ON p.pet_id = a.pet_id
    JOIN pet_breeds b       ON b.breed_id = p.breed_id
    JOIN shelters_owners so ON so.provider_id = a.provider_id
    LEFT JOIN reviews r     ON r.adoption_id = a.adoption_id
  `;
  const params = [];
  if (userId) {
    sql += ' WHERE a.user_id = ?';
    params.push(userId);
  }
  sql += ' ORDER BY a.adoption_date DESC, a.adoption_id DESC';
  return db.prepare(sql).all(...params);
}

function submitReview(adoptionId, userId, rating, reviewTitle, reviewComment) {
  const db = getDb();
  const adoption = db
    .prepare('SELECT * FROM adoptions WHERE adoption_id = ? AND user_id = ?')
    .get(adoptionId, userId);

  if (!adoption) {
    throw new Error('Adoption record not found for user.');
  }

  const info = db
    .prepare(`
      INSERT INTO reviews (adoption_id, user_id, provider_id, rating, review_title, review_comment)
      VALUES (?, ?, ?, ?, ?, ?)
    `)
    .run(adoptionId, userId, adoption.provider_id, Number(rating), reviewTitle.trim(), reviewComment.trim());

  return db.prepare('SELECT * FROM reviews WHERE review_id = ?').get(Number(info.lastInsertRowid));
}

function getProviders() {
  return getDb().prepare('SELECT * FROM vw_shelter_ratings ORDER BY total_adoptions DESC, provider_id ASC').all();
}

function getBreeds() {
  return getDb().prepare('SELECT * FROM pet_breeds ORDER BY species, breed_name').all();
}

function getProviderDashboard(providerId) {
  const db = getDb();
  const provider = db.prepare('SELECT * FROM shelters_owners WHERE provider_id = ?').get(providerId);
  if (!provider) throw new Error('Provider not found.');

  const pets = db
    .prepare('SELECT * FROM vw_pet_discovery_cards WHERE provider_id = ? ORDER BY pet_id DESC')
    .all(providerId);

  const incomingLikes = db
    .prepare(`
      SELECT
        pl.*,
        u.full_name AS adopter_name,
        u.city AS adopter_city,
        u.housing_type,
        u.has_yard,
        p.name AS pet_name,
        b.breed_name
      FROM pet_likes pl
      JOIN users u      ON u.user_id = pl.user_id
      JOIN pets p       ON p.pet_id = pl.pet_id
      JOIN pet_breeds b ON b.breed_id = p.breed_id
      WHERE p.provider_id = ?
        AND pl.action IN ('like', 'super_like')
        AND NOT EXISTS (
          SELECT 1 FROM matches m WHERE m.user_id = pl.user_id AND m.pet_id = pl.pet_id
        )
      ORDER BY pl.created_at DESC
    `)
    .all(providerId);

  const applications = db
    .prepare(`
      SELECT
        aa.*,
        u.full_name AS adopter_name,
        u.email AS adopter_email,
        u.city AS adopter_city,
        u.housing_type,
        p.name AS pet_name,
        p.adoption_fee,
        p.status AS pet_status,
        b.breed_name
      FROM adoption_applications aa
      JOIN users u      ON u.user_id = aa.user_id
      JOIN pets p       ON p.pet_id = aa.pet_id
      JOIN pet_breeds b ON b.breed_id = p.breed_id
      WHERE p.provider_id = ?
      ORDER BY aa.applied_at DESC
    `)
    .all(providerId);

  const matches = db
    .prepare(`
      SELECT
        m.*,
        u.full_name AS adopter_name,
        u.city AS adopter_city,
        p.name AS pet_name,
        b.breed_name
      FROM matches m
      JOIN users u      ON u.user_id = m.user_id
      JOIN pets p       ON p.pet_id = m.pet_id
      JOIN pet_breeds b ON b.breed_id = p.breed_id
      WHERE p.provider_id = ?
      ORDER BY m.matched_at DESC
    `)
    .all(providerId);

  return { provider, pets, incomingLikes, applications, matches };
}

function approveLikeToMatch(likeId) {
  const db = getDb();
  const likeRow = db
    .prepare(`
      SELECT pl.*, u.*, v.*
      FROM pet_likes pl
      JOIN users u ON u.user_id = pl.user_id
      JOIN vw_pet_discovery_cards v ON v.pet_id = pl.pet_id
      WHERE pl.like_id = ?
    `)
    .get(likeId);

  if (!likeRow) throw new Error('Like record not found.');

  const score = computeCompatibilityScore(likeRow, likeRow);
  db.exec('BEGIN');
  try {
    const info = db
      .prepare('INSERT INTO matches (user_id, pet_id, compatibility_score, match_status) VALUES (?, ?, ?, ?)')
      .run(likeRow.user_id, likeRow.pet_id, score, 'active');

    const matchId = Number(info.lastInsertRowid);
    db.prepare('INSERT INTO messages (match_id, sender_role, sender_name, body) VALUES (?, ?, ?, ?)').run(
      matchId,
      'provider',
      likeRow.provider_name,
      `Hi ${likeRow.full_name}! We approved your interest in ${likeRow.pet_name}. Let's chat about next steps!`
    );
    db.exec('COMMIT');
    return db.prepare('SELECT * FROM matches WHERE match_id = ?').get(matchId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function updateApplicationStatus(applicationId, status, reviewerNotes = '') {
  const db = getDb();
  const allowed = new Set(['pending', 'under_review', 'approved', 'rejected']);
  if (!allowed.has(status)) {
    throw new Error('Invalid application status transition.');
  }
  db.prepare(`
    UPDATE adoption_applications
    SET status = ?,
        reviewer_notes = ?,
        reviewed_at = datetime('now')
    WHERE application_id = ?
  `).run(status, reviewerNotes, applicationId);

  return db.prepare('SELECT * FROM adoption_applications WHERE application_id = ?').get(applicationId);
}

function finalizeAdoption(applicationId, feePaid = null) {
  const db = getDb();
  const app = db
    .prepare(`
      SELECT aa.*, p.provider_id, p.adoption_fee
      FROM adoption_applications aa
      JOIN pets p ON p.pet_id = aa.pet_id
      WHERE aa.application_id = ?
    `)
    .get(applicationId);

  if (!app) throw new Error('Application not found.');
  if (app.status === 'completed') throw new Error('Adoption already finalized.');
  if (app.status === 'rejected') throw new Error('Cannot finalize a rejected application.');

  const countRow = db.prepare('SELECT COUNT(*) AS cnt FROM adoptions').get();
  const nextSeq = String(countRow.cnt + 1).padStart(4, '0');
  const contractCode = `PAW-${new Date().getFullYear()}-${nextSeq}-${applicationId}`;
  const finalFee = feePaid !== null && feePaid !== undefined ? Number(feePaid) : Number(app.adoption_fee);

  db.exec('BEGIN');
  try {
    const info = db
      .prepare(`
        INSERT INTO adoptions (application_id, user_id, pet_id, provider_id, fee_paid, contract_code, followup_status)
        VALUES (?, ?, ?, ?, ?, ?, 'scheduled')
      `)
      .run(applicationId, app.user_id, app.pet_id, app.provider_id, finalFee, contractCode);

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM adoptions WHERE adoption_id = ?').get(Number(info.lastInsertRowid));
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function createPetWithMedical(payload) {
  const db = getDb();
  db.exec('BEGIN');
  try {
    const petInfo = db
      .prepare(`
        INSERT INTO pets (provider_id, breed_id, name, age_months, gender, color, weight_kg, adoption_fee, status, personality_tags, bio, photo_url)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'available', ?, ?, ?)
      `)
      .run(
        Number(payload.provider_id),
        Number(payload.breed_id),
        payload.name.trim(),
        Number(payload.age_months),
        payload.gender,
        payload.color.trim(),
        Number(payload.weight_kg),
        Number(payload.adoption_fee || 0),
        payload.personality_tags.trim(),
        payload.bio.trim(),
        payload.photo_url || '/assets/pets/indie.svg'
      );

    const petId = Number(petInfo.lastInsertRowid);
    db.prepare(`
      INSERT INTO medical_records (pet_id, vaccinated, spayed_neutered, microchipped, health_status, last_checkup_date, vet_name, medical_notes)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      petId,
      payload.vaccinated ? 1 : 0,
      payload.spayed_neutered ? 1 : 0,
      payload.microchipped ? 1 : 0,
      payload.health_status || 'excellent',
      payload.last_checkup_date || new Date().toISOString().slice(0, 10),
      payload.vet_name || 'Dr. Priya Nair',
      payload.medical_notes || 'Initial shelter wellness clearance.'
    );

    db.exec('COMMIT');
    return db.prepare('SELECT * FROM vw_pet_discovery_cards WHERE pet_id = ?').get(petId);
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function getDbmsOverview() {
  const db = getDb();
  const objects = db
    .prepare(`
      SELECT name, type
      FROM sqlite_master
      WHERE type IN ('table', 'view', 'trigger')
        AND name NOT LIKE 'sqlite_%'
      ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'view' THEN 2 ELSE 3 END, name
    `)
    .all();

  const tables = objects
    .filter((o) => o.type === 'table')
    .map((t) => {
      const cnt = db.prepare(`SELECT COUNT(*) AS count FROM "${t.name}"`).get().count;
      const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all();
      return { name: t.name, rowCount: cnt, columns: cols };
    });

  return {
    tables,
    views: objects.filter((o) => o.type === 'view').map((v) => v.name),
    triggers: objects.filter((o) => o.type === 'trigger').map((tr) => tr.name),
  };
}

function getTableRows(tableName, limit = 50) {
  const db = getDb();
  const valid = db
    .prepare("SELECT name FROM sqlite_master WHERE type IN ('table', 'view') AND name = ?")
    .get(tableName);
  if (!valid) {
    throw new Error('Table or view not found.');
  }
  return db.prepare(`SELECT * FROM "${tableName}" LIMIT ?`).all(Number(limit));
}

function runReadOnlySql(rawSql) {
  const cleaned = String(rawSql || '').trim().replace(/;+\s*$/, '');
  if (!cleaned) throw new Error('SQL query cannot be empty.');
  if (cleaned.includes(';')) {
    throw new Error('Only single read-only SQL statements are permitted in the explorer.');
  }
  const upper = cleaned.toUpperCase();
  if (!upper.startsWith('SELECT') && !upper.startsWith('WITH') && !upper.startsWith('PRAGMA')) {
    throw new Error('Only SELECT, WITH (CTE), and PRAGMA read-only queries are allowed.');
  }
  const forbidden = /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|ATTACH|DETACH|VACUUM)\b/i;
  if (forbidden.test(cleaned)) {
    throw new Error('Write or DDL keywords are not allowed in the read-only SQL runner.');
  }
  const db = getDb();
  const rows = db.prepare(cleaned).all();
  return {
    rowCount: rows.length,
    columns: rows.length > 0 ? Object.keys(rows[0]) : [],
    rows,
  };
}

module.exports = {
  getDb,
  resetDatabase,
  listUsers,
  getUserById,
  updateUserPreferences,
  getDiscoveryDeck,
  getAllPets,
  getPetMedicalHistory,
  recordSwipe,
  resetUserSwipes,
  getUserLikes,
  getMatchesForUser,
  getMessages,
  sendMessage,
  submitApplication,
  getApplicationsForUser,
  getAdoptionsAndReviews,
  submitReview,
  getProviders,
  getBreeds,
  getProviderDashboard,
  approveLikeToMatch,
  updateApplicationStatus,
  finalizeAdoption,
  createPetWithMedical,
  getDbmsOverview,
  getTableRows,
  runReadOnlySql,
};
