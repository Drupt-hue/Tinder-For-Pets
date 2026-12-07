const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const db = require('./db');

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, '..', 'public');

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
};

const PRESET_QUERIES = [
  {
    id: 'q1',
    title: 'Q1: Available Pets Discovery View',
    sql: `SELECT pet_id, pet_name, species, breed_name, age_months, size_category, energy_level, adoption_fee, provider_name, provider_city, health_status, vaccinated
FROM vw_pet_discovery_cards
WHERE status = 'available'
ORDER BY pet_id;`,
  },
  {
    id: 'q2',
    title: 'Q2: Compatibility Match Engine (User #1)',
    sql: `SELECT p.pet_id, p.name AS pet_name, b.species, b.breed_name, b.size_category, b.energy_level, so.city AS pet_city,
  (40
   + CASE WHEN u.preferred_species = 'any' OR u.preferred_species = b.species THEN 20 ELSE 0 END
   + CASE WHEN u.preferred_size = 'any' OR u.preferred_size = b.size_category THEN 15 ELSE 0 END
   + CASE WHEN u.preferred_energy = 'any' OR u.preferred_energy = b.energy_level THEN 10 ELSE 0 END
   + CASE WHEN p.age_months <= u.max_age_months THEN 10 ELSE 0 END
   + CASE WHEN LOWER(u.city) = LOWER(so.city) THEN 5 ELSE 0 END
  ) AS compatibility_score
FROM users u
CROSS JOIN pets p
JOIN pet_breeds b ON p.breed_id = b.breed_id
JOIN shelters_owners so ON p.provider_id = so.provider_id
WHERE u.user_id = 1 AND p.status = 'available'
  AND NOT EXISTS (SELECT 1 FROM pet_likes pl WHERE pl.user_id = u.user_id AND pl.pet_id = p.pet_id)
ORDER BY compatibility_score DESC;`,
  },
  {
    id: 'q3',
    title: 'Q3: Likes & Match Outcomes',
    sql: `SELECT u.full_name AS adopter_name, p.name AS pet_name, b.species, pl.action, pl.interest_note,
  CASE WHEN m.match_id IS NOT NULL THEN 'Matched' ELSE 'Pending/No Match' END AS match_outcome,
  m.compatibility_score
FROM pet_likes pl
JOIN users u ON pl.user_id = u.user_id
JOIN pets p ON pl.pet_id = p.pet_id
JOIN pet_breeds b ON p.breed_id = b.breed_id
LEFT JOIN matches m ON m.user_id = pl.user_id AND m.pet_id = pl.pet_id
WHERE pl.action IN ('like', 'super_like')
ORDER BY pl.created_at DESC;`,
  },
  {
    id: 'q4',
    title: 'Q4: Pet Popularity Ranking (Window Function)',
    sql: `SELECT p.pet_id, p.name AS pet_name, b.species, b.breed_name,
  COUNT(CASE WHEN pl.action IN ('like', 'super_like') THEN 1 END) AS likes_count,
  COUNT(CASE WHEN pl.action = 'super_like' THEN 1 END) AS super_likes,
  RANK() OVER (ORDER BY COUNT(CASE WHEN pl.action IN ('like', 'super_like') THEN 1 END) DESC) AS popularity_rank
FROM pets p
JOIN pet_breeds b ON p.breed_id = b.breed_id
LEFT JOIN pet_likes pl ON pl.pet_id = p.pet_id
GROUP BY p.pet_id, p.name, b.species, b.breed_name
ORDER BY popularity_rank, p.pet_id;`,
  },
  {
    id: 'q5',
    title: 'Q5: Adoption Funnel View',
    sql: `SELECT * FROM vw_adoption_funnel ORDER BY total_likes DESC, pet_id;`,
  },
  {
    id: 'q6',
    title: 'Q6: Shelter Ratings & Completed Adoptions',
    sql: `SELECT * FROM vw_shelter_ratings ORDER BY total_adoptions DESC, avg_rating DESC;`,
  },
  {
    id: 'q7',
    title: 'Q7: Species Breakdown (CTE + Aggregation)',
    sql: `WITH species_stats AS (
  SELECT b.species, COUNT(*) AS total_pets,
    SUM(CASE WHEN p.status = 'available' THEN 1 ELSE 0 END) AS available_pets,
    SUM(CASE WHEN p.status = 'pending'   THEN 1 ELSE 0 END) AS pending_pets,
    SUM(CASE WHEN p.status = 'adopted'   THEN 1 ELSE 0 END) AS adopted_pets,
    ROUND(AVG(p.adoption_fee), 2) AS avg_fee
  FROM pets p JOIN pet_breeds b ON p.breed_id = b.breed_id
  GROUP BY b.species
)
SELECT species, total_pets, available_pets, pending_pets, adopted_pets, avg_fee,
  ROUND(100.0 * adopted_pets / total_pets, 1) AS adoption_rate_pct
FROM species_stats ORDER BY total_pets DESC;`,
  },
];

function sendJson(res, statusCode, data) {
  const payload = JSON.stringify(data);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
  });
  res.end(payload);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk;
      if (body.length > 1e6) {
        reject(new Error('Request body too large.'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!body.trim()) return resolve({});
      try {
        resolve(JSON.parse(body));
      } catch {
        reject(new Error('Invalid JSON payload.'));
      }
    });
    req.on('error', reject);
  });
}

function serveStaticFile(reqPath, res) {
  const safePath = path.normalize(reqPath).replace(/^(\.\.[/\\])+/, '');
  let filePath = path.join(PUBLIC_DIR, safePath === '/' ? 'index.html' : safePath);
  if (!filePath.startsWith(PUBLIC_DIR)) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    filePath = path.join(PUBLIC_DIR, 'index.html');
  }
  const ext = path.extname(filePath).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  fs.readFile(filePath, (err, content) => {
    if (err) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    res.writeHead(200, { 'Content-Type': mime });
    res.end(content);
  });
}

async function handleApi(req, res, urlObj) {
  const pathname = urlObj.pathname;
  const method = req.method;

  try {
    if (pathname === '/api/health' && method === 'GET') {
      return sendJson(res, 200, { status: 'ok', database: 'sqlite (node:sqlite)' });
    }

    if (pathname === '/api/users' && method === 'GET') {
      return sendJson(res, 200, db.listUsers());
    }

    const userPrefMatch = pathname.match(/^\/api\/users\/(\d+)\/preferences$/);
    if (userPrefMatch && method === 'PUT') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, db.updateUserPreferences(Number(userPrefMatch[1]), body));
    }

    if (pathname === '/api/breeds' && method === 'GET') {
      return sendJson(res, 200, db.getBreeds());
    }

    if (pathname === '/api/providers' && method === 'GET') {
      return sendJson(res, 200, db.getProviders());
    }

    const providerDashMatch = pathname.match(/^\/api\/providers\/(\d+)\/dashboard$/);
    if (providerDashMatch && method === 'GET') {
      return sendJson(res, 200, db.getProviderDashboard(Number(providerDashMatch[1])));
    }

    if (pathname === '/api/discover' && method === 'GET') {
      const userId = Number(urlObj.searchParams.get('userId') || 1);
      const filters = {
        species: urlObj.searchParams.get('species') || 'any',
        size: urlObj.searchParams.get('size') || 'any',
        energy: urlObj.searchParams.get('energy') || 'any',
        respectHousehold: urlObj.searchParams.get('respectHousehold') || 'true',
      };
      return sendJson(res, 200, db.getDiscoveryDeck(userId, filters));
    }

    if (pathname === '/api/pets' && method === 'GET') {
      const filters = {
        status: urlObj.searchParams.get('status') || 'all',
        species: urlObj.searchParams.get('species') || 'any',
      };
      return sendJson(res, 200, db.getAllPets(filters));
    }

    if (pathname === '/api/pets' && method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 201, db.createPetWithMedical(body));
    }

    const petMedMatch = pathname.match(/^\/api\/pets\/(\d+)\/medical$/);
    if (petMedMatch && method === 'GET') {
      return sendJson(res, 200, db.getPetMedicalHistory(Number(petMedMatch[1])));
    }

    if (pathname === '/api/swipes' && method === 'POST') {
      const body = await readJsonBody(req);
      const result = db.recordSwipe(
        Number(body.userId),
        Number(body.petId),
        body.action,
        body.interestNote
      );
      return sendJson(res, 201, result);
    }

    const resetSwipeMatch = pathname.match(/^\/api\/swipes\/reset\/(\d+)$/);
    if (resetSwipeMatch && method === 'POST') {
      return sendJson(res, 200, db.resetUserSwipes(Number(resetSwipeMatch[1])));
    }

    const userLikesMatch = pathname.match(/^\/api\/users\/(\d+)\/likes$/);
    if (userLikesMatch && method === 'GET') {
      return sendJson(res, 200, db.getUserLikes(Number(userLikesMatch[1])));
    }

    const approveLikeMatch = pathname.match(/^\/api\/likes\/(\d+)\/approve$/);
    if (approveLikeMatch && method === 'POST') {
      return sendJson(res, 201, db.approveLikeToMatch(Number(approveLikeMatch[1])));
    }

    const userMatchesMatch = pathname.match(/^\/api\/users\/(\d+)\/matches$/);
    if (userMatchesMatch && method === 'GET') {
      return sendJson(res, 200, db.getMatchesForUser(Number(userMatchesMatch[1])));
    }

    const matchMsgsMatch = pathname.match(/^\/api\/matches\/(\d+)\/messages$/);
    if (matchMsgsMatch && method === 'GET') {
      return sendJson(res, 200, db.getMessages(Number(matchMsgsMatch[1])));
    }
    if (matchMsgsMatch && method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(
        res,
        201,
        db.sendMessage(Number(matchMsgsMatch[1]), body.senderRole || 'user', body.body)
      );
    }

    if (pathname === '/api/applications' && method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(
        res,
        201,
        db.submitApplication(
          Number(body.matchId),
          Number(body.userId),
          body.livingSituation,
          body.experienceNotes
        )
      );
    }

    const userAppsMatch = pathname.match(/^\/api\/users\/(\d+)\/applications$/);
    if (userAppsMatch && method === 'GET') {
      return sendJson(res, 200, db.getApplicationsForUser(Number(userAppsMatch[1])));
    }

    const appStatusMatch = pathname.match(/^\/api\/applications\/(\d+)\/status$/);
    if (appStatusMatch && method === 'PATCH') {
      const body = await readJsonBody(req);
      return sendJson(
        res,
        200,
        db.updateApplicationStatus(Number(appStatusMatch[1]), body.status, body.reviewerNotes || '')
      );
    }

    const appFinalizeMatch = pathname.match(/^\/api\/applications\/(\d+)\/finalize$/);
    if (appFinalizeMatch && method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(
        res,
        201,
        db.finalizeAdoption(Number(appFinalizeMatch[1]), body.feePaid)
      );
    }

    if (pathname === '/api/adoptions' && method === 'GET') {
      const userId = urlObj.searchParams.get('userId');
      return sendJson(res, 200, db.getAdoptionsAndReviews(userId ? Number(userId) : null));
    }

    if (pathname === '/api/reviews' && method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(
        res,
        201,
        db.submitReview(
          Number(body.adoptionId),
          Number(body.userId),
          Number(body.rating),
          body.reviewTitle,
          body.reviewComment
        )
      );
    }

    if (pathname === '/api/dbms/overview' && method === 'GET') {
      return sendJson(res, 200, { ...db.getDbmsOverview(), presets: PRESET_QUERIES });
    }

    const tableRowsMatch = pathname.match(/^\/api\/dbms\/table\/([a-zA-Z0-9_]+)$/);
    if (tableRowsMatch && method === 'GET') {
      return sendJson(res, 200, db.getTableRows(tableRowsMatch[1]));
    }

    if (pathname === '/api/dbms/query' && method === 'POST') {
      const body = await readJsonBody(req);
      return sendJson(res, 200, db.runReadOnlySql(body.sql));
    }

    if (pathname === '/api/dbms/reset' && method === 'POST') {
      db.resetDatabase();
      return sendJson(res, 200, { reset: true });
    }

    return sendJson(res, 404, { error: 'Endpoint not found.' });
  } catch (err) {
    return sendJson(res, 400, { error: err.message || 'Bad request.' });
  }
}

db.getDb();

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  if (urlObj.pathname.startsWith('/api/')) {
    handleApi(req, res, urlObj);
  } else {
    serveStaticFile(urlObj.pathname, res);
  }
});

server.listen(PORT, () => {
  console.log(`PawMatch DBMS Server running at http://localhost:${PORT}`);
});
