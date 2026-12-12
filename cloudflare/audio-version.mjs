export const sha256Pattern = /^[a-f0-9]{64}$/;

export function versionKey(file, sha256) {
  return `catalog-audio/${sha256}/${file}`;
}

export function mediaUrl(file, asset) {
  return asset.key === file ? file : `${file}?v=${asset.sha256}`;
}
