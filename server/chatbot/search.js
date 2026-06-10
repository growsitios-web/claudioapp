function parsePrice(val) {
  if (!val || val === 'INCLUIDO') return 0;
  let numStr = val.replace(/[$,]/g, '');
  let num = parseFloat(numStr);
  if (num < 100 && numStr.includes('.')) {
    num = num * 1000;
  }
  return isNaN(num) ? 0 : num;
}

function parseLanzamiento(dateStr) {
  if (!dateStr) return 0;
  let parts = String(dateStr).split('/');
  if (parts.length === 3) {
    return new Date(parts[2], parts[1] - 1, parts[0]).getTime();
  }
  return 0;
}

function cleanModelName(name) {
  if (!name) return '';
  let cleaned = name.toUpperCase()
    .replace(/\b(LTE|5G|4G)\b/gi, '')
    .replace(/\bSM-[A-Z0-9]+\b/gi, '')
    .replace(/\bXT[A-Z0-9-]+\b/gi, '')
    .replace(/\b[A-Z0-9]{4,5}-[A-Z0-9]+\b/gi, '')
    .replace(/\bV[0-9]{4}\b/gi, '')
    .replace(/\s+/g, ' ').trim();

  return cleaned.toLowerCase().split(' ').map(word => {
    if (word.match(/^[0-9]+(gb|mb|tb)$/i)) return word.toUpperCase();
    if (word === 'iphone') return 'iPhone';
    return word.charAt(0).toUpperCase() + word.slice(1);
  }).join(' ');
}

function searchPromotions(promotions, query, limit = 5) {
  const q = query.toLowerCase();
  // Match against MODELO *and* the Marca column. The CSV lists Apple phones as
  // "IPHONE ..." (no "apple" in the model string) but with Marca = "APPLE", so a
  // search for "apple" only works when we also look at the brand column.
  let results = promotions.filter(row => {
    const modelo = (row.MODELO || '').toLowerCase();
    const marca = (row.Marca || '').toLowerCase();
    return modelo.includes(q) || marca.includes(q);
  });

  if (results.length === 0) return [];

  results.sort((a, b) => parseLanzamiento(b.Lanzamiento) - parseLanzamiento(a.Lanzamiento));
  return results.slice(0, limit);
}

const PLAN_GROUPS = {
  low: [
    { nombre: 'LIBRE 2 ($319)', col: 'LIBRE2_$319' },
    { nombre: 'LIBRE 3 ($399)', col: 'LIBRE3_$399' },
    { nombre: 'LIBRE 4 ($499)', col: 'LIBRE4_$499' },
  ],
  medium: [
    { nombre: 'LIBRE 5 ($599)', col: 'LIBRE5_$599' },
    { nombre: 'LIBRE 6 ($699)', col: 'LIBRE6_$699' },
    { nombre: 'LIBRE 7 ($799)', col: 'LIBRE7_$799' },
  ],
  high: [
    { nombre: 'LIBRE 9 ($999)', col: 'LIBRE9_$999' },
    { nombre: 'LIBRE 12 ($1299)', col: 'LIBRE12_$1299' },
    { nombre: 'ILIMITADO ($1349)', col: 'ILIMITADO_$1349' },
    { nombre: 'VIP ($1499)', col: 'VIP_$1499' },
  ],
};

module.exports = { searchPromotions, cleanModelName, parsePrice, PLAN_GROUPS };
