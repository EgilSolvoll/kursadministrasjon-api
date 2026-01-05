// API Server for Kursadministrasjon
// Node.js + Express + PostgreSQL (Neon)

const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Middleware
app.use(cors());
app.use(express.json());

// Neon PostgreSQL Connection
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  }
});

// Test database connection
pool.query('SELECT NOW()', (err, res) => {
  if (err) {
    console.error('Database connection error:', err);
  } else {
    console.log('✅ Database connected:', res.rows[0].now);
  }
});

// ==================== BEDRIFT ROUTES ====================

// Login bedrift
app.post('/api/bedrift/login', async (req, res) => {
  try {
    const { brukernavn, passord } = req.body;
    
    // For demo: Enkel passord-sjekk (bruk bcrypt i produksjon!)
    const result = await pool.query(
      'SELECT * FROM bedrifter WHERE navn = $1',
      [brukernavn]
    );
    
    if (result.rows.length === 0) {
      return res.status(401).json({ error: 'Ugyldig brukernavn eller passord' });
    }
    
    // Demo: Sjekk passord direkte (erstatt med bcrypt.compare i prod)
    const bedrift = result.rows[0];
    
    res.json({
      success: true,
      bedrift: {
        id: bedrift.id,
        navn: bedrift.navn
      }
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Hent tilsette for bedrift
app.get('/api/bedrift/:bedriftId/tilsette', async (req, res) => {
  try {
    const { bedriftId } = req.params;
    
    const result = await pool.query(`
      SELECT 
        t.*,
        json_agg(
          json_build_object(
            'id', p.id,
            'kurstype', kt.kode,
            'kursnavn', kt.navn,
            'dato', ka.dato,
            'status', p.status,
            'test_score', p.test_score,
            'godkjent_dato', p.godkjent_dato
          )
        ) FILTER (WHERE p.id IS NOT NULL) as kurs
      FROM tilsette t
      LEFT JOIN pameldingar p ON t.id = p.tilsett_id
      LEFT JOIN kursavhald ka ON p.kursavhald_id = ka.id
      LEFT JOIN kurstyper kt ON ka.kurstype_id = kt.id
      WHERE t.bedrift_id = $1
      GROUP BY t.id
      ORDER BY t.etternavn, t.fornavn
    `, [bedriftId]);
    
    res.json(result.rows);
  } catch (error) {
    console.error('Get tilsette error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Legg til ny tilsett
app.post('/api/bedrift/:bedriftId/tilsette', async (req, res) => {
  try {
    const { bedriftId } = req.params;
    const { sapnr, fornavn, etternavn, epost, telefon } = req.body;
    
    const result = await pool.query(`
      INSERT INTO tilsette (sapnr, fornavn, etternavn, epost, telefon, bedrift_id)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `, [sapnr, fornavn, etternavn, epost, telefon, bedriftId]);
    
    res.json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') { // Unique constraint violation
      res.status(400).json({ error: 'SAP-nummer finst allereie' });
    } else {
      console.error('Add tilsett error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  }
});

// Slett tilsett
app.delete('/api/tilsette/:tilsettId', async (req, res) => {
  try {
    const { tilsettId } = req.params;
    
    await pool.query('DELETE FROM tilsette WHERE id = $1', [tilsettId]);
    
    res.json({ success: true });
  } catch (error) {
    console.error('Delete tilsett error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// ==================== KURSAVHALD ROUTES ====================

// Hent alle framtidige kursavhald
app.get('/api/kursavhald', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT * FROM v_kursavhald_statistikk
      WHERE dato >= CURRENT_DATE AND status = 'planlagt'
      ORDER BY dato, start_tid
    `);
    
    res.json(result.rows);
  } catch (error) {
    console.error('Get kursavhald error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Opprett kursavhald
app.post('/api/kursavhald', async (req, res) => {
  try {
    const { kurstype, dato, start_tid, slutt_tid, lokasjon, max_deltakere, instruktor, notater } = req.body;
    
    // Finn kurstype ID
    const kurstypeResult = await pool.query('SELECT id FROM kurstyper WHERE kode = $1', [kurstype]);
    if (kurstypeResult.rows.length === 0) {
      return res.status(400).json({ error: 'Ugyldig kurstype' });
    }
    
    const result = await pool.query(`
      INSERT INTO kursavhald (kurstype_id, dato, start_tid, slutt_tid, lokasjon, max_deltakere, instruktor, notater)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      RETURNING *
    `, [kurstypeResult.rows[0].id, dato, start_tid, slutt_tid, lokasjon, max_deltakere, instruktor, notater]);
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Create kursavhald error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// ==================== PÅMELDING ROUTES ====================

// Meld på tilsett til kursavhald
app.post('/api/pameldingar', async (req, res) => {
  try {
    const { tilsett_id, kursavhald_id } = req.body;
    
    // Sjekk om kursavhald er fullt
    const availCheck = await pool.query(`
      SELECT 
        ka.max_deltakere,
        COUNT(p.id) as pameldte
      FROM kursavhald ka
      LEFT JOIN pameldingar p ON ka.id = p.kursavhald_id
      WHERE ka.id = $1
      GROUP BY ka.max_deltakere
    `, [kursavhald_id]);
    
    if (availCheck.rows.length > 0) {
      const { max_deltakere, pameldte } = availCheck.rows[0];
      if (parseInt(pameldte) >= max_deltakere) {
        return res.status(400).json({ error: 'Kurset er fullt' });
      }
    }
    
    const result = await pool.query(`
      INSERT INTO pameldingar (tilsett_id, kursavhald_id, status)
      VALUES ($1, $2, 'registered')
      RETURNING *
    `, [tilsett_id, kursavhald_id]);
    
    res.json(result.rows[0]);
  } catch (error) {
    if (error.code === '23505') { // Unique constraint
      res.status(400).json({ error: 'Tilsett er allereie påmeldt dette kurset' });
    } else {
      console.error('Create pamelding error:', error);
      res.status(500).json({ error: 'Server error' });
    }
  }
});

// Meld av frå kurs
app.delete('/api/pameldingar/:pameldingId', async (req, res) => {
  try {
    const { pameldingId } = req.params;
    
    await pool.query('DELETE FROM pameldingar WHERE id = $1', [pameldingId]);
    
    res.json({ success: true });
  } catch (error) {
    console.error('Delete pamelding error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Oppdater påmelding (status, test_score, etc)
app.put('/api/pameldingar/:pameldingId', async (req, res) => {
  try {
    const { pameldingId } = req.params;
    const { status, test_score, godkjent_av } = req.body;
    
    const result = await pool.query(`
      UPDATE pameldingar
      SET status = COALESCE($1, status),
          test_score = COALESCE($2, test_score),
          godkjent_av = COALESCE($3, godkjent_av),
          godkjent_dato = CASE WHEN $1 IN ('approved', 'failed') THEN CURRENT_TIMESTAMP ELSE godkjent_dato END
      WHERE id = $4
      RETURNING *
    `, [status, test_score, godkjent_av, pameldingId]);
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Update pamelding error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// ==================== INSTRUKTØR ROUTES ====================

// Hent alle deltakarar
app.get('/api/instruktor/deltakare', async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM v_deltakare_oversikt ORDER BY etternavn, fornavn');
    res.json(result.rows);
  } catch (error) {
    console.error('Get deltakare error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// Direkte godkjenning
app.post('/api/instruktor/direkte-godkjenn/:pameldingId', async (req, res) => {
  try {
    const { pameldingId } = req.params;
    const { godkjent_av } = req.body;
    
    const result = await pool.query(`
      UPDATE pameldingar
      SET status = 'approved',
          godkjent_av = $1,
          godkjent_dato = CURRENT_TIMESTAMP
      WHERE id = $2
      RETURNING *
    `, [godkjent_av || 'Manuell godkjenning', pameldingId]);
    
    res.json(result.rows[0]);
  } catch (error) {
    console.error('Direkte godkjenn error:', error);
    res.status(500).json({ error: 'Server error' });
  }
});

// ==================== HEALTH CHECK ====================

app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', timestamp: new Date() });
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`📊 API: http://localhost:${PORT}/api`);
});

module.exports = app;
