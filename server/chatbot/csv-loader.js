const fs = require('fs');
const path = require('path');
const Papa = require('papaparse');

const CSV_PATH = path.join(__dirname, '..', '..', 'Tabla de promociones para CLAUDIO - V5_6-26_Promociones_POSPAGO_limpio.csv.csv');

let cache = { data: [], lastLoaded: null };

function load() {
  if (!fs.existsSync(CSV_PATH)) {
    console.warn('CSV not found at:', CSV_PATH);
    cache = { data: [], lastLoaded: null };
    return [];
  }

  const content = fs.readFileSync(CSV_PATH, 'utf-8');
  const result = Papa.parse(content, { header: true });
  cache = { data: result.data, lastLoaded: new Date().toISOString() };
  console.log(`CSV loaded: ${result.data.length} rows`);
  return result.data;
}

function getPromotions() {
  if (!cache.lastLoaded) load();
  return cache.data;
}

function reload() {
  return load();
}

function getInfo() {
  return { rows: cache.data.length, lastLoaded: cache.lastLoaded, path: CSV_PATH };
}

module.exports = { getPromotions, reload, getInfo };
