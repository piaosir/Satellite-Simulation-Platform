// 随星下点移动的天线，持久量是用户在编辑时确定的相对偏置。
// boreLon / boreLat 仍保留当前时刻的地面指向，兼容原有设置和主进程采样接口。
export const isGroundTrack = st => st?.boreType === 'geo' && st.boreLock === false

function wrap(lon) {
  return lon >= -180 && lon < 180 ? lon : ((lon % 360) + 540) % 360 - 180
}

// 没有偏置的旧设置用与之成对存储的卫星位置初始化。经纬独立，极区只改经度不丢失原纬度偏置。
export function groundTrackOffset(st, meta) {
  return {
    boreDeltaLon: Number.isFinite(st.boreDeltaLon) ? st.boreDeltaLon : wrap((st.boreLon ?? meta.satLon) - meta.satLon),
    boreDeltaLat: Number.isFinite(st.boreDeltaLat) ? st.boreDeltaLat : (st.boreLat || 0) - (meta.satLat || 0)
  }
}

export function groundTrackAt(st, meta, pos) {
  const offset = groundTrackOffset(st, meta)
  return {
    ...offset,
    boreLon: wrap(pos.lon + offset.boreDeltaLon),
    boreLat: Math.max(-89.9, Math.min(89.9, (pos.lat || 0) + offset.boreDeltaLat))
  }
}
