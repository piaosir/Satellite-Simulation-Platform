// ITU-R P.839-4, recommendations 1–2. Annual 0 °C isotherm height above MSL (km).
const { bilinear, getMap } = require('../data/ituMaps.js');

function getIsothermHeight(lat, lon) {
  return bilinear(getMap('p839_h0.bin'), lat, lon);
}

module.exports = { getIsothermHeight };
