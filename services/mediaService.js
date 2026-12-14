'use strict';

const sharp = require('sharp');
const crypto = require('crypto');
const fs = require('fs/promises');
const path = require('path');

const UPLOADS_DIR = path.join(__dirname, '..', 'uploads');

function escapeXml(value) {
  return String(value).replace(/[&<>'"]/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&apos;', '"': '&quot;'
  })[character]);
}

function createWatermarkSvg(text, width, height) {
  const svgWidth = Math.max(1, Math.min(width, 400));
  const svgHeight = Math.max(1, Math.min(height, 48));
  const fontSize = Math.max(1, Math.min(18, Math.floor(svgHeight * 0.42)));
  const safeText = escapeXml(String(text).slice(0, 30));

  return Buffer.from(`<svg width="${svgWidth}" height="${svgHeight}" xmlns="http://www.w3.org/2000/svg">
    <rect width="${svgWidth}" height="${svgHeight}" rx="5" fill="rgba(0,0,0,0.48)"/>
    <text x="50%" y="54%" dominant-baseline="middle" text-anchor="middle"
      font-family="Arial,sans-serif" font-size="${fontSize}" fill="white">${safeText}</text>
  </svg>`);
}

async function processImage(buffer, options = {}) {
  const quality = options.quality === undefined || options.quality === ''
    ? 80 : Number(options.quality);
  if (!Number.isInteger(quality) || quality < 30 || quality > 95) {
    const error = new Error('Качество WebP должно быть целым числом от 30 до 95');
    error.status = 400;
    throw error;
  }

  const watermarkText = String(options.watermarkText || '').trim();
  if (watermarkText.length > 30) {
    const error = new Error('Текст водяного знака не должен превышать 30 символов');
    error.status = 400;
    throw error;
  }

  const id = crypto.randomUUID();
  const originalBytes = buffer.length;
  const thumbPath = path.join(UPLOADS_DIR, id + '-thumb.webp');
  const fullPath = path.join(UPLOADS_DIR, id + '-full.webp');

  try {
    const metadata = await sharp(buffer, { limitInputPixels: 40000000 }).rotate().metadata();
    if (!metadata.width || !metadata.height) throw new Error('Некорректные размеры изображения');

    await sharp(buffer, { limitInputPixels: 40000000 })
      .rotate()
      .resize(300, 300, { fit: 'cover', position: 'centre' })
      .webp({ quality: 75 })
      .toFile(thumbPath);

    let fullPipeline = sharp(buffer, { limitInputPixels: 40000000 })
      .rotate()
      .resize({ width: 1200, withoutEnlargement: true });

    if (watermarkText) {
      const resized = await fullPipeline.toBuffer({ resolveWithObject: true });
      const svg = createWatermarkSvg(watermarkText, resized.info.width, resized.info.height);
      const full = await sharp(resized.data)
        .composite([{ input: svg, gravity: 'southeast' }])
        .webp({ quality })
        .toBuffer({ resolveWithObject: true });
      await fs.writeFile(fullPath, full.data);

      const thumbStat = await fs.stat(thumbPath);
      const compressionPercent = Number(Math.max(0,
        (1 - full.info.size / originalBytes) * 100).toFixed(2));
      return makeResult(id, options, metadata, originalBytes, full.info.size,
        thumbStat.size, compressionPercent, full.info.width, full.info.height);
    }

    const full = await fullPipeline.webp({ quality }).toFile(fullPath);
    const thumbStat = await fs.stat(thumbPath);
    const compressionPercent = Number(Math.max(0,
      (1 - full.size / originalBytes) * 100).toFixed(2));

    return makeResult(id, options, metadata, originalBytes, full.size,
      thumbStat.size, compressionPercent, full.width, full.height);
  } catch (error) {
    await Promise.all([
      fs.rm(thumbPath, { force: true }),
      fs.rm(fullPath, { force: true })
    ]);
    if (error.status) throw error;
    const invalid = new Error('Файл не является корректным изображением или повреждён');
    invalid.status = 400;
    throw invalid;
  }
}

function makeResult(id, options, metadata, originalBytes, outputBytes,
  thumbBytes, compressionPercent, width, height) {
  return {
    id,
    format: options.sourceFormat || metadata.format || 'unknown',
    originalBytes,
    outputBytes,
    thumbBytes,
    compressionPercent,
    width,
    height,
    thumbUrl: '/uploads/' + id + '-thumb.webp',
    fullUrl: '/uploads/' + id + '-full.webp',
    createdAt: new Date().toISOString()
  };
}

module.exports = { processImage, UPLOADS_DIR };
