// P.453-14 §2.2, annual surface wet term of refractivity exceeded for 50% of time.
const { bilinear, getMap } = require('./ituMaps.js');

function getNwet(lat, lon) {
  return bilinear(getMap('p453_nwet.bin'), lat, lon);
}

// P.618-14 §2.4.2, step 2 (50). The P.453-14 digital 100 m gradient maps
// differ from the historic contour plots (Figs. 8–11) only available as figures.
function getPL(lat, lon) {
  const grid = getMap('p453_pl.bin');
  const months = Math.abs(lat) > 60 ? [5, 8] : [2, 5, 8, 11];
  return Math.max(...months.map(i => bilinear(grid, lat, lon, i - 1)));
}

// Separate comparison for SG3 ValEx Rev 8.3.0 low-angle examples.
// The recommendation's specified month selection remains the default.
function getPLAllMonths(lat, lon) {
  const grid = getMap('p453_pl.bin');
  return grid ? Math.max(...grid.months.map(m => bilinear(grid, lat, lon, m - 1))) : NaN;
}

module.exports = { getNwet, getPL, getPLAllMonths };
