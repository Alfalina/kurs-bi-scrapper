const express = require('express');
const cors = require('cors');
const axios = require('axios');
const cheerio = require('cheerio');
const fs = require('fs').promises;
const path = require('path');

const app = express();

// Rate limiting
const rateLimitMap = new Map();
const RATE_LIMIT = 5;
const RATE_WINDOW = 60000;

function rateLimit(req, res, next) {
  const ip = req.ip || req.connection.remoteAddress;
  const now = Date.now();

  if (!rateLimitMap.has(ip)) {
    rateLimitMap.set(ip, []);
  }

  const requests = rateLimitMap.get(ip).filter(time => now - time < RATE_WINDOW);

  if (requests.length >= RATE_LIMIT) {
    return res.status(429).json({
      success: false,
      error: 'Rate limit exceeded. Maksimal 5 request per menit.'
    });
  }

  requests.push(now);
  rateLimitMap.set(ip, requests);
  next();
}

// Normalisasi angka Indonesia ke float
function normalizeNumber(str) {
  if (!str || str === '-') return 0;
  return parseFloat(str.replace(/\./g, '').replace(',', '.'));
}

// Fungsi scraping
async function scrapeKursBI() {
  try {
    console.log(`[${new Date().toISOString()}] Scraping kurs BI...`);

    // GET HTML
    const response = await axios.get(
      'https://www.bi.go.id/id/statistik/informasi-kurs/transaksi-bi/Default.aspx',
      {
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        },
        timeout: 15000
      }
    );

    const $ = cheerio.load(response.data);

    // Ambil tanggal dari: <div class="search-box-wrapper text-left">Update Terakhir&nbsp;<span>21 November 2025</span></div>
    const updateDate = $('.search-box-wrapper span').first().text().trim() || new Date().toLocaleDateString('id-ID');

    // Ambil SEMUA <tr> dari <tbody> tabel
    const currencies = [];

    $('table.table-striped tbody tr').each((index, row) => {
      const cells = $(row).find('td');

      // Setiap row punya 5 td: Mata Uang, Nilai, Kurs Jual, Kurs Beli, Grafik
      if (cells.length >= 4) {
        const mataUang = $(cells[0]).text().trim();
        const unit = $(cells[1]).text().trim();
        const kursJual = $(cells[2]).text().trim();
        const kursBeli = $(cells[3]).text().trim();

        currencies.push({
          mataUang: mataUang,
          unit: normalizeNumber(unit),
          kursJual: normalizeNumber(kursJual),
          kursBeli: normalizeNumber(kursBeli),
          tanggalRilis: updateDate
        });
      }
    });

    if (currencies.length === 0) {
      throw new Error('Tidak ada data mata uang ditemukan. Website mungkin berubah struktur.');
    }

    const result = {
      lastUpdate: new Date().toISOString(),
      tanggalKurs: updateDate,
      totalCurrencies: currencies.length,
      data: currencies
    };

    // TIDAK SAVE FILE (Vercel read-only filesystem)
    console.log(`[${new Date().toISOString()}] Berhasil! ${currencies.length} mata uang.`);

    return result;

  } catch (error) {
    console.error(`[${new Date().toISOString()}] Error:`, error.message);
    throw new Error(error.message);
  }
}

// Middleware
app.use(cors());
app.use(express.json());

// Health check
app.get('/', (req, res) => {
  res.json({
    status: 'active',
    message: 'BI Kurs API - Simple Scraper',
    endpoints: {
      scrape: '/api/scrape (POST)',
      kurs: '/api/kurs (GET)'
    }
  });
});

// Endpoint scraping (return data langsung untuk Power Automate)
app.post('/api/scrape', rateLimit, async (req, res) => {
  try {
    const startTime = Date.now();
    const result = await scrapeKursBI();
    const duration = Date.now() - startTime;

    // Return data langsung ke Power Automate (no storage needed)
    res.json({
      success: true,
      message: 'Scraping berhasil',
      duration: `${duration}ms`,
      lastUpdate: result.lastUpdate,
      tanggalKurs: result.tanggalKurs,
      totalCurrencies: result.totalCurrencies,
      data: result.data // ← data langsung di-return
    });

  } catch (error) {
    res.status(500).json({
      success: false,
      error: 'Scraping gagal',
      message: error.message
    });
  }
});

// Endpoint get data (untuk backward compatibility, tapi sebaiknya pakai POST langsung)
app.get('/api/kurs', rateLimit, async (req, res) => {
  // Di Vercel, endpoint ini tidak berguna karena tidak ada file storage
  // Power Automate nanti langsung pakai response dari POST /api/scrape
  res.json({
    success: false,
    message: 'Endpoint ini tidak tersedia di Vercel. Gunakan POST /api/scrape untuk mendapatkan data langsung.'
  });
});

// Endpoint filter (disabled di Vercel)
app.get('/api/kurs/:currency', rateLimit, async (req, res) => {
  res.json({
    success: false,
    message: 'Endpoint ini tidak tersedia di Vercel. Gunakan POST /api/scrape untuk mendapatkan semua data.'
  });
});

module.exports = app;

if (require.main === module) {
  const PORT = process.env.PORT || 3000;
  app.listen(PORT, () => {
    console.log(`API di http://localhost:${PORT}`);
  });
}
