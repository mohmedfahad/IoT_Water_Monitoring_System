const express = require('express');
const mysql = require('mysql2');
const cors = require('cors');
const bodyParser = require('body-parser');
const moment = require('moment');

const app = express();
const port = 3000;

// Database configuration
const db = mysql.createPool({
  host: 'localhost',
  user: 'root',      // Changed to 'root' as default for local setup
  password: 'Fahad@123',      // User's specific local password
  database: 'water_monitor',
  waitForConnections: true,
  connectionLimit: 10,
  queueLimit: 0
});

app.use(cors());
app.use(bodyParser.json());
app.use(express.static('public')); // Serve the dashboard from static folder

// Ensure table exists (Updated to only store level)
db.query(`
  CREATE TABLE IF NOT EXISTS readings (
    id INT AUTO_INCREMENT PRIMARY KEY,
    level FLOAT NOT NULL,
    pump TINYINT NOT NULL DEFAULT 0,
    synthetic TINYINT NOT NULL DEFAULT 0,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error("Database initialization failed:", err);
  else {
    console.log("Readings table ready.");
    ['ADD COLUMN pump TINYINT NOT NULL DEFAULT 0', 'ADD COLUMN synthetic TINYINT NOT NULL DEFAULT 0'].forEach(sql => {
      db.query(`ALTER TABLE readings ${sql}`, (e) => {
        if (e && e.code !== 'ER_DUP_FIELDNAME' && e.errno !== 1060) console.error(e);
      });
    });
  }
});

db.query(`
  CREATE TABLE IF NOT EXISTS leak_events (
    id INT AUTO_INCREMENT PRIMARY KEY,
    reason VARCHAR(32) NOT NULL,
    rate FLOAT NOT NULL DEFAULT 0,
    level FLOAT NOT NULL DEFAULT 0,
    timestamp DATETIME DEFAULT CURRENT_TIMESTAMP
  )
`, (err) => {
  if (err) console.error("Leak events table failed:", err);
});

// Endpoint for ESP32 to send data
app.post('/api/log', (req, res) => {
  const { level, pump } = req.body;
  if (level === undefined) return res.status(400).send("Missing data");
  const pumpVal = pump ? 1 : 0;

  const query = 'INSERT INTO readings (level, pump) VALUES (?, ?)';
  db.query(query, [level, pumpVal], (err) => {
    if (err) return res.status(500).send(err);
    res.status(200).send({ success: true, message: "Logged" });
  });
});

// Endpoint to get historical stats
app.get('/api/stats', (req, res) => {
  const { range } = req.query; // 'weekly', 'monthly', 'yearly'
  let query = '';

  if (range === 'weekly') {
    // Last 7 days trend - Show dates
    query = `
      SELECT DATE_FORMAT(timestamp, '%b %d') as label, AVG(level) as avgLevel
      FROM readings
      WHERE timestamp >= DATE_SUB(NOW(), INTERVAL 7 DAY)
      GROUP BY DATE(timestamp), label
      ORDER BY MIN(timestamp) ASC
    `;
  } else if (range === 'monthly') {
    // Show data for all 12 months of 2026
    query = `
      SELECT m.month_name as label, IFNULL(AVG(r.level), 0) as avgLevel
      FROM (
        SELECT 1 as m, 'Jan' as month_name UNION SELECT 2, 'Feb' UNION SELECT 3, 'Mar' UNION 
        SELECT 4, 'Apr' UNION SELECT 5, 'May' UNION SELECT 6, 'Jun' UNION 
        SELECT 7, 'Jul' UNION SELECT 8, 'Aug' UNION SELECT 9, 'Sep' UNION 
        SELECT 10, 'Oct' UNION SELECT 11, 'Nov' UNION SELECT 12, 'Dec'
      ) m
      LEFT JOIN readings r ON MONTH(r.timestamp) = m.m AND YEAR(r.timestamp) = 2026
      GROUP BY m.m, m.month_name
      ORDER BY m.m ASC
    `;
  } else if (range === 'yearly') {
    // Show years 2026, 2027, 2028
    query = `
      SELECT y.year_label as label, IFNULL(AVG(r.level), 0) as avgLevel
      FROM (
        SELECT 2026 as year_label UNION SELECT 2027 UNION SELECT 2028
      ) y
      LEFT JOIN readings r ON YEAR(r.timestamp) = y.year_label
      GROUP BY y.year_label
      ORDER BY y.year_label ASC
    `;
  } else {
    // Default: Last 24 hours
    query = `
      SELECT DATE_FORMAT(timestamp, '%H:00') as label, AVG(level) as avgLevel
      FROM readings
      WHERE timestamp >= DATE_SUB(NOW(), INTERVAL 24 HOUR)
      GROUP BY HOUR(timestamp), label
      ORDER BY MIN(timestamp) ASC
    `;
  }

  db.query(query, (err, results) => {
    if (err) return res.status(500).send(err);
    res.json(results);
  });
});

// --- SEED DATA ENDPOINT ---
app.get('/api/seed', (req, res) => {
  const readings = [];
  
  // Seed Feb 2026 (28 days) - Popululated
  for(let d=1; d<=28; d++){
    let dateStr = `2026-02-${d.toString().padStart(2, '0')} 12:00:00`;
    let level = 55 + Math.random() * 10;
    readings.push([level, dateStr]);
  }

  // Seed March 2026 up to today - Populated
  for(let d=1; d<=30; d++){
    let dateStr = `2026-03-${d.toString().padStart(2, '0')} 12:00:00`;
    let level = 65 + Math.random() * 15;
    readings.push([level, dateStr]);
  }
  
  // Seed Weekly Filler (Last 7 days)
  for(let d=0; d<7; d++){
     let date = new Date();
     date.setDate(date.getDate() - d);
     let dateStr = date.toISOString().slice(0, 19).replace('T', ' ');
     let level = 40 + Math.random() * 40;
     readings.push([level, dateStr]);
  }

  const query = 'INSERT INTO readings (level, timestamp) VALUES ?';
  db.query(query, [readings], (err) => {
    if (err) return res.status(500).send(err);
    res.send({ success: true, message: "Data seeded! Only level stored." });
  });
});

let forecastCache = { ts: 0, data: null };

function median(arr) {
  if (!arr.length) return undefined;
  const s = arr.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

function fmtHHmm(ms) {
  const d = new Date(ms);
  return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
}

function computeForecast(cb) {
  if (forecastCache.data && Date.now() - forecastCache.ts < 60000) {
    return cb(null, forecastCache.data);
  }
  const q = `SELECT level, pump, timestamp FROM readings
             WHERE timestamp >= DATE_SUB(NOW(), INTERVAL 28 DAY)
             ORDER BY timestamp ASC`;
  db.query(q, (err, rows) => {
    if (err) return cb(err);
    if (!rows || rows.length < 2) {
      const out = { ready: false, message: "Not enough data yet (need 48h)" };
      forecastCache = { ts: Date.now(), data: out };
      return cb(null, out);
    }

    const firstTs = new Date(rows[0].timestamp).getTime();
    const lastTs = new Date(rows[rows.length - 1].timestamp).getTime();
    const hoursOfData = (lastTs - firstTs) / 3600000;

    const buckets = Array.from({ length: 168 }, () => []);
    const hodBuckets = Array.from({ length: 24 }, () => []);
    const allCons = [];
    const fillRates = [];

    for (let i = 1; i < rows.length; i++) {
      const prev = rows[i - 1], cur = rows[i];
      const dtMs = new Date(cur.timestamp).getTime() - new Date(prev.timestamp).getTime();
      if (dtMs <= 0) continue;
      const dtH = dtMs / 3600000;
      if (dtMs <= 15 * 60000 && !prev.pump && !cur.pump) {
        const rate = Math.max(0, (prev.level - cur.level) / dtH);
        const d = new Date(prev.timestamp);
        const h = d.getHours();
        buckets[d.getDay() * 24 + h].push(rate);
        hodBuckets[h].push(rate);
        allCons.push(rate);
      } else if (prev.pump && cur.pump && cur.level > prev.level) {
        fillRates.push((cur.level - prev.level) / dtH);
      }
    }

    const fillRate = median(fillRates);
    if (hoursOfData < 48 || fillRate === undefined) {
      const out = { ready: false, message: "Not enough data yet (need 48h)" };
      forecastCache = { ts: Date.now(), data: out };
      return cb(null, out);
    }

    const globalMean = allCons.length ? allCons.reduce((a, b) => a + b, 0) / allCons.length : 0;
    const hodMean = hodBuckets.map(a => a.length ? a.reduce((x, y) => x + y, 0) / a.length : globalMean);
    const cons = buckets.map((a, b) => a.length ? a.reduce((x, y) => x + y, 0) / a.length : hodMean[b % 24]);
    const meanCons = cons.reduce((a, b) => a + b, 0) / 168;

    const nowMs = Date.now();
    const latest = rows[rows.length - 1];
    const target = 80;
    const dt = 1 / 6;

    let peakStartMs = null;
    for (let h = 0; h < 24; h++) {
      const t = new Date(nowMs + h * 3600000);
      if (cons[t.getDay() * 24 + t.getHours()] >= 1.5 * meanCons) {
        peakStartMs = nowMs + h * 3600000;
        break;
      }
    }

    let prefill = null;
    let pfStartMs = null, pfEndMs = null;
    if (peakStartMs !== null) {
      let lvlAtPeak = latest.level;
      const stepsToPeak = Math.round((peakStartMs - nowMs) / 600000);
      for (let s = 0; s < stepsToPeak; s++) {
        const d = new Date(nowMs + s * 600000);
        lvlAtPeak = Math.max(0, lvlAtPeak - cons[d.getDay() * 24 + d.getHours()] * dt);
      }
      const needed = Math.max(0, target - lvlAtPeak);
      if (needed > 5) {
        pfStartMs = peakStartMs - (needed / fillRate) * 3600000 - 15 * 60000;
        pfEndMs = peakStartMs;
        prefill = {
          startAt: new Date(pfStartMs).toISOString(),
          endAt: new Date(pfEndMs).toISOString(),
          targetLevel: target,
          reason: "Pre-fill before peak demand"
        };
      }
    }

    let noPumpLvl = latest.level;
    let schedLvl = latest.level;
    let schedPump = false;
    let timeToLowH = noPumpLvl <= 20 ? 0 : null;
    let timeToEmptyH = noPumpLvl <= 0 ? 0 : null;
    const curve = [];

    for (let s = 0; s <= 144; s++) {
      const stepMs = nowMs + s * 600000;
      if (s % 3 === 0) {
        curve.push({ t: fmtHHmm(stepMs), noPump: +noPumpLvl.toFixed(1), scheduled: +schedLvl.toFixed(1) });
      }
      if (s === 144) break;
      const d = new Date(stepMs);
      const c = cons[d.getDay() * 24 + d.getHours()];

      noPumpLvl = Math.max(0, noPumpLvl - c * dt);
      if (timeToLowH === null && noPumpLvl <= 20) timeToLowH = +((s + 1) * dt).toFixed(2);
      if (timeToEmptyH === null && noPumpLvl <= 0) timeToEmptyH = +((s + 1) * dt).toFixed(2);

      const inPrefill = prefill && stepMs >= pfStartMs && stepMs <= pfEndMs;
      if (schedLvl <= 20 || (inPrefill && schedLvl < target)) schedPump = true;
      if (schedLvl >= target) schedPump = false;
      schedLvl = Math.min(100, Math.max(0, schedLvl + (schedPump ? fillRate : 0) * dt - c * dt));
    }

    const emptyAt = timeToEmptyH !== null ? new Date(nowMs + timeToEmptyH * 3600000).toISOString() : null;
    const out = {
      ready: true,
      now: { level: latest.level, ts: latest.timestamp },
      model: { samples: allCons.length, fillRatePctPerHour: +fillRate.toFixed(2), hoursOfData: +hoursOfData.toFixed(1) },
      timeToLowH,
      timeToEmptyH,
      emptyAt,
      curve,
      prefill
    };
    forecastCache = { ts: Date.now(), data: out };
    cb(null, out);
  });
}

app.get('/api/forecast', (req, res) => {
  computeForecast((err, data) => {
    if (err) return res.status(500).send(err);
    res.json(data);
  });
});

app.get('/api/schedule', (req, res) => {
  computeForecast((err, data) => {
    if (err) return res.status(500).send(err);
    const now = Date.now();
    const active = !!(data.ready && data.prefill &&
      now >= new Date(data.prefill.startAt).getTime() &&
      now <= new Date(data.prefill.endAt).getTime());
    res.json({ prefill: active, target: 80 });
  });
});

app.get('/api/seed-usage', (req, res) => {
  db.query('DELETE FROM readings WHERE synthetic = 1', (delErr) => {
    if (delErr) return res.status(500).send(delErr);
    const rows = [];
    const nowMs = Date.now();
    const totalSteps = 14 * 24 * 6;
    const dt = 1 / 6;
    let level = 65;
    let pump = 0;

    for (let i = totalSteps; i >= 0; i--) {
      const t = new Date(nowMs - i * 600000);
      const h = t.getHours();
      const dow = t.getDay();
      const isWknd = (dow === 0 || dow === 6);
      let rate = 0.3;
      if ((!isWknd && h >= 6 && h < 9) || (isWknd && h >= 7 && h < 10)) rate += 4.0;
      if (h >= 18 && h < 22) rate += 3.5;
      rate *= (0.8 + Math.random() * 0.4);

      if (level <= 20) pump = 1;
      else if (level >= 80) pump = 0;

      level = Math.min(100, Math.max(0, level + (pump ? 15 : 0) * dt - rate * dt));
      const pad = n => String(n).padStart(2, '0');
      const ts = `${t.getFullYear()}-${pad(t.getMonth() + 1)}-${pad(t.getDate())} ${pad(h)}:${pad(t.getMinutes())}:${pad(t.getSeconds())}`;
      rows.push([+level.toFixed(2), pump, 1, ts]);
    }

    const insertChunk = (idx) => {
      if (idx >= rows.length) return res.json({ success: true, inserted: rows.length });
      const chunk = rows.slice(idx, idx + 500);
      db.query('INSERT INTO readings (level, pump, synthetic, timestamp) VALUES ?', [chunk], (insErr) => {
        if (insErr) return res.status(500).send(insErr);
        insertChunk(idx + 500);
      });
    };
    forecastCache = { ts: 0, data: null };
    insertChunk(0);
  });
});

app.post('/api/leak', (req, res) => {
  const { reason, rate, level } = req.body;
  if (!reason) return res.status(400).send("Missing reason");
  db.query(
    'INSERT INTO leak_events (reason, rate, level) VALUES (?, ?, ?)',
    [String(reason), Number(rate) || 0, Number(level) || 0],
    (err) => {
      if (err) return res.status(500).send(err);
      res.status(200).json({ success: true });
    }
  );
});

app.get('/api/leaks', (req, res) => {
  db.query('SELECT * FROM leak_events ORDER BY timestamp DESC LIMIT 50', (err, rows) => {
    if (err) return res.status(500).send(err);
    res.json(rows);
  });
});

app.listen(port, () => {
  console.log(`Waterwise Backend running at http://localhost:${port}`);
  console.log(`Ensure you have created the database 'water_monitor' in MySQL.`);
});
