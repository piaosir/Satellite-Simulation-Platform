const { strictNum } = require('./strictNum.js');

// FEC 和帧效率允许十进制和分数。超过 1 只在输入区提示，预算使用原值。
function positiveRatio(text) {
  const parts = text.split('/');
  if (parts.length > 2) return NaN;
  const [n, d = 1] = parts.map(strictNum);
  const rate = n / d;
  return n > 0 && d > 0 && Number.isFinite(rate) && rate > 0 ? rate : NaN;
}

function validateAntenna(frequency, diameter, efficiency) {
  if (!Number.isFinite(frequency) || frequency <= 0) throw new RangeError('工作频率无效');
  if (!Number.isFinite(diameter) || !Number.isFinite(efficiency) || diameter <= 0 || efficiency <= 0) {
    throw new RangeError('天线口径或效率无效');
  }
}

function validateBandwidth(mhz) {
  if (!Number.isFinite(mhz) || mhz <= 0) throw new RangeError('转发器带宽无效');
}

module.exports = { positiveRatio, validateAntenna, validateBandwidth };
